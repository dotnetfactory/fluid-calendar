import { NextRequest } from "next/server";

import { POST as requestReset } from "@/app/api/auth/reset-password/request/route";

const mockResetMails = jest.fn();
const mockFindUser = jest.fn();

jest.mock("@/lib/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));
jest.mock("@/lib/email/password-reset", () => ({
  sendPasswordResetEmail: async (mail: unknown) => mockResetMails(mail),
}));
// Every lowercase address belongs to an account with a password, and the
// lookup matches an address exactly, as the database does
jest.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: async ({ where }: { where: { email?: string } }) => {
        mockFindUser(where);
        if (
          where.email !== undefined &&
          where.email !== where.email.toLowerCase().trim()
        )
          return null;
        return {
          id: "user",
          name: "User",
          email: where.email,
          accounts: [{ provider: "credentials" }],
        };
      },
    },
    passwordReset: { create: async () => ({}) },
  },
}));

const HOUR = 60 * 60 * 1000;
let now = Date.parse("2026-06-01T12:00:00Z");
beforeEach(() => {
  mockResetMails.mockClear();
  mockFindUser.mockClear();
  jest.spyOn(Date, "now").mockImplementation(() => now);
});

const post = (url: string, client: string, body: object) =>
  new NextRequest(url, {
    method: "POST",
    headers: { "x-real-ip": client },
    body: JSON.stringify(body),
  });

const reset = (client: string, email: unknown) =>
  requestReset(
    post("http://localhost/api/auth/reset-password/request", client, {
      email,
    })
  );

// The status of each call, in order
async function statuses(calls: (() => Promise<Response>)[]) {
  const result: number[] = [];
  for (const call of calls) result.push((await call()).status);
  return result;
}

const times = <T>(count: number, make: (index: number) => T) =>
  Array.from({ length: count }, (_, index) => make(index));

describe("password reset requests", () => {
  it("send at most 5 mails an hour to one address", async () => {
    const result = await statuses(
      times(7, (i) => () => reset(`10.0.0.${i}`, "reset@example.com"))
    );
    expect(result).toEqual([200, 200, 200, 200, 200, 429, 429]);
    expect(mockResetMails).toHaveBeenCalledTimes(5);
  });

  it.each([
    ["case", "Spelled@Example.com", "spelled@example.com"],
    ["spaces", " padded@example.com ", "padded@example.com"],
  ])(
    "for another spelling of an address (%s), which finds no account, leave that address's allowance alone",
    async (_, variant, address) => {
      const result = await statuses([
        ...times(5, (i) => () => reset(`10.0.7.${i}`, variant)),
        ...times(5, (i) => () => reset(`10.0.8.${i}`, address)),
      ]);
      expect(result).toEqual(times(10, () => 200));
      expect(mockResetMails).toHaveBeenCalledTimes(5);
    }
  );

  it("refuse an address that is not text or is longer than 254 characters, before counting or looking it up", async () => {
    const long = `${"a".repeat(243)}@example.com`;
    const result = await statuses(
      [long, 123, ["a@example.com"], { email: "a@example.com" }].map(
        (email) => () => reset("10.0.9.1", email)
      )
    );
    expect(result).toEqual([400, 400, 400, 400]);
    expect(mockFindUser).not.toHaveBeenCalled();
    // Nothing was counted for this client
    const allowed = await statuses(
      times(20, (i) => () => reset("10.0.9.1", `fresh${i}@example.com`))
    );
    expect(allowed).toEqual(times(20, () => 200));
  });

  it("take at most 20 an hour from one client", async () => {
    const result = await statuses(
      times(22, (i) => () => reset("10.0.1.1", `person${i}@example.com`))
    );
    expect(result.slice(0, 20)).toEqual(times(20, () => 200));
    expect(result.slice(20)).toEqual([429, 429]);
    expect(mockResetMails).toHaveBeenCalledTimes(20);
  });

  it("are taken again an hour later", async () => {
    await statuses(
      times(5, () => () => reset("10.0.2.1", "later@example.com"))
    );
    expect((await reset("10.0.2.1", "later@example.com")).status).toBe(429);
    now += HOUR;
    expect((await reset("10.0.2.1", "later@example.com")).status).toBe(200);
  });
});

import { NextRequest } from "next/server";

import { randomUUID } from "crypto";

import { logger } from "@/lib/logger";

import { POST as testConnection } from "../calendar/caldav/test/route";
import {
  createCalDAVClient,
  fetchCalDAVCalendars,
  loginToCalDAVServer,
} from "../calendar/caldav/utils";

jest.mock("@/lib/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));
jest.mock("next-auth/jwt", () => ({ getToken: async () => ({ sub: "user" }) }));
jest.mock("../calendar/caldav/utils", () => ({
  createCalDAVClient: jest.fn(() => ({})),
  loginToCalDAVServer: jest.fn(async () => {
    throw new Error("401 Unauthorized");
  }),
  fetchCalDAVCalendars: jest.fn(async () => []),
  formatAbsoluteUrl: jest.requireActual("../calendar/caldav/utils")
    .formatAbsoluteUrl,
  handleFastmailPath: (_url: string, path?: string) => path,
  classifyCalDAVError: () => ({
    kind: "auth",
    details: "401 Unauthorized",
    message: "Sign-in failed",
  }),
}));

const password = randomUUID();
const token = randomUUID();

function connect(fields: Record<string, string>) {
  return testConnection(
    new NextRequest("http://localhost/api/calendar/caldav/test", {
      method: "POST",
      body: JSON.stringify({
        serverUrl: "https://caldav.example.com",
        username: "someone",
        password: randomUUID(),
        ...fields,
      }),
    })
  );
}

function logged() {
  return JSON.stringify(
    Object.values(logger).flatMap((log) => (log as jest.Mock).mock.calls)
  );
}

beforeEach(() => jest.clearAllMocks());

it("logs a CalDAV server address without the credentials it can carry", async () => {
  await connect({
    serverUrl: `https://someone:${password}@caldav.example.com/dav/?token=${token}#${token}`,
    path: "/calendars/",
  });

  expect(logged()).not.toContain(password);
  expect(logged()).not.toContain(token);
  expect(logged()).toContain("https://caldav.example.com/dav/");
});

it.each([
  [
    `https://someone:${password}@caldav.example.com/dav/calendars/?token=${token}#${token}`,
    "https://caldav.example.com/dav/calendars/",
  ],
  [`/dav/calendars/?token=${token}#${token}`, "/dav/calendars/"],
])(
  "logs the CalDAV path %#, also after sign-in, without the credentials it can carry",
  async (path, shown) => {
    jest.mocked(loginToCalDAVServer).mockResolvedValueOnce(true);
    jest
      .mocked(fetchCalDAVCalendars)
      .mockRejectedValueOnce(new Error("404 Not Found"));

    await connect({ path });

    expect(logged()).not.toContain(password);
    expect(logged()).not.toContain(token);
    expect(logged()).toContain(shown);
    expect(logged()).toContain("Failed to validate CalDAV path");
  }
);

it("logs no token from a CalDAV path that cannot be joined to the server URL", async () => {
  jest.mocked(loginToCalDAVServer).mockResolvedValueOnce(true);

  const response = await connect({
    serverUrl: "https://caldav.example.com ",
    path: `/dav/calendars/?token=${token}`,
  });

  expect(response.status).toBe(400);
  expect(logged()).not.toContain(token);
  expect(logged()).toContain("/dav/calendars/");
});

it("logs discovered principal and home URLs without the tokens they can carry", async () => {
  jest.mocked(loginToCalDAVServer).mockResolvedValueOnce(true);
  jest.mocked(createCalDAVClient).mockReturnValueOnce({
    account: {
      principalUrl: `https://caldav.example.com/principals/me/?token=${token}`,
      homeUrl: `https://caldav.example.com/calendars/me/?token=${token}#${token}`,
    },
  } as never);
  jest
    .mocked(fetchCalDAVCalendars)
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error("403 Forbidden"))
    .mockRejectedValueOnce(new Error("403 Forbidden"));

  await connect({});

  expect(logged()).not.toContain(token);
  expect(logged()).toContain("https://caldav.example.com/principals/me/");
  expect(logged()).toContain("https://caldav.example.com/calendars/me/");
});

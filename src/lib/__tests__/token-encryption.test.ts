import { register } from "@/instrumentation";
import type { PrismaClient } from "@prisma/client";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { prisma } from "@/lib/prisma";
import { decryptToken, encryptToken } from "@/lib/token-encryption";

const KEY = "0123456789abcdef".repeat(4);
const OTHER_KEY = "fedcba9876543210".repeat(4);

beforeEach(() => {
  process.env.TOKEN_ENCRYPTION_KEY = KEY;
});
afterAll(() => {
  delete process.env.TOKEN_ENCRYPTION_KEY;
});

describe("token encryption", () => {
  it("gives back what was encrypted, and encrypts the same value differently each time", () => {
    for (const plain of [
      "",
      "abcd-efgh-ijkl-mnop",
      "pässwörd 🔑",
      "enc:v1:x",
    ]) {
      const stored = encryptToken(plain);
      expect(stored).toMatch(/^enc:v1:[A-Za-z0-9+/]+=*$/);
      if (plain) expect(stored).not.toContain(plain);
      expect(decryptToken(stored)).toBe(plain);
      expect(encryptToken(plain)).not.toBe(stored);
    }
  });

  it("reads a value stored before encryption as it is, also without a key", () => {
    delete process.env.TOKEN_ENCRYPTION_KEY;
    expect(decryptToken("ya29.plain")).toBe("ya29.plain");
  });

  it("refuses a changed value, another key, a missing key and a malformed key", () => {
    const stored = encryptToken("secret");
    const bytes = Buffer.from(stored.slice("enc:v1:".length), "base64");
    bytes[bytes.length - 1] ^= 1;
    expect(() => decryptToken(`enc:v1:${bytes.toString("base64")}`)).toThrow();
    expect(() => decryptToken("enc:v1:")).toThrow();

    process.env.TOKEN_ENCRYPTION_KEY = OTHER_KEY;
    expect(() => decryptToken(stored)).toThrow();

    for (const bad of [undefined, "", "short", `"${KEY}"`]) {
      if (bad === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
      else process.env.TOKEN_ENCRYPTION_KEY = bad;
      expect(() => decryptToken(stored)).toThrow(/TOKEN_ENCRYPTION_KEY/);
      expect(() => encryptToken("secret")).toThrow(/TOKEN_ENCRYPTION_KEY/);
    }
  });

  it("stops the server at startup when the key is malformed", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    const exit = jest
      .spyOn(process, "exit")
      .mockReturnValue(undefined as never);
    const error = jest.spyOn(console, "error").mockReturnValue();
    try {
      await register();
      delete process.env.TOKEN_ENCRYPTION_KEY;
      await register();
      expect(exit).not.toHaveBeenCalled();

      process.env.TOKEN_ENCRYPTION_KEY = "short";
      await register();
      expect(exit).toHaveBeenCalledWith(1);
      expect(error.mock.lastCall).toEqual([
        expect.stringContaining("TOKEN_ENCRYPTION_KEY must be"),
      ]);
    } finally {
      delete process.env.NEXT_RUNTIME;
      jest.restoreAllMocks();
    }
  });
});

// The app's own client over a fake database that returns `answer` and keeps what it was sent
function clientOver(answer: unknown, sent: unknown[] = []) {
  return prisma.$extends({
    query: {
      $allOperations: async ({ args }) => {
        sent.push(args);
        return structuredClone(answer);
      },
    },
  });
}

describe("the database client", () => {
  // as the routes send it: JSON reads every field
  const json = (value: unknown) => JSON.parse(JSON.stringify(value));

  it("reads encrypted and plain accounts, directly and through another record", async () => {
    const read = { accessToken: "access", refreshToken: "refresh" };
    const stored = {
      accessToken: encryptToken(read.accessToken),
      refreshToken: encryptToken(read.refreshToken),
    };
    const plain = { accessToken: "password", refreshToken: null };

    const db = clientOver([stored, plain]);
    expect(json(await db.connectedAccount.findMany())).toEqual([read, plain]);

    const feed = await clientOver({
      id: "feed",
      account: stored,
    }).calendarFeed.findFirst({ include: { account: true } });
    expect(json(feed)).toEqual({ id: "feed", account: read });
  });

  const row = {
    userId: "user",
    provider: "CALDAV",
    email: "user@example.com",
    accessToken: "password",
    refreshToken: "refresh",
    expiresAt: new Date(0),
  };
  const where = { id: "account" };
  const writes = async (db: PrismaClient) => {
    const accounts = db.connectedAccount;
    await accounts.create({ data: row });
    await accounts.createMany({ data: [row, row] });
    await accounts.update({ where, data: row });
    await accounts.update({
      where,
      data: { accessToken: { set: "password" }, refreshToken: null },
    });
    await accounts.updateMany({ where, data: { userId: "user" } });
    await accounts.upsert({ where, create: row, update: row });
  };

  it("stores the tokens encrypted, however an account is written", async () => {
    const sent: unknown[] = [];
    await writes(clientOver({}, sent) as unknown as PrismaClient);

    const text = JSON.stringify(sent);
    expect(text).not.toMatch(/"(password|refresh)"/);
    expect(text.match(/"enc:v1:/g)).toHaveLength(13);
    // decrypted, it is what the app wrote
    const decrypted = JSON.parse(text, (_, value) =>
      typeof value === "string" ? decryptToken(value) : value
    );
    expect(decrypted).toEqual(
      json([
        { data: row },
        { data: [row, row] },
        { where, data: row },
        { where, data: { accessToken: "password", refreshToken: null } },
        { where, data: { userId: "user" } },
        { where, create: row, update: row },
      ])
    );
    // and what the app holds is not changed
    expect(row.accessToken).toBe("password");
  });

  it("stores the tokens as given when no key is set", async () => {
    delete process.env.TOKEN_ENCRYPTION_KEY;
    const sent: unknown[] = [];
    await writes(clientOver({}, sent) as unknown as PrismaClient);
    expect(JSON.stringify(sent)).not.toContain("enc:v1:");
    expect(sent[0]).toEqual({ data: row });
  });

  it("is used wherever the app makes a database client", () => {
    const src = join(__dirname, "../..");
    const makers = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !file.includes("__tests__"))
      .filter((file) =>
        readFileSync(join(src, file), "utf8").includes("new PrismaClient(")
      );
    expect(makers).toEqual(["lib/prisma.ts"]);
    expect(readFileSync(join(src, "lib/prisma.ts"), "utf8")).toContain(
      "return withEncryptedTokens(client);"
    );
  });
});

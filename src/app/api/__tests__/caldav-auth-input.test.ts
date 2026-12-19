import { NextRequest } from "next/server";

import { randomUUID } from "crypto";

import { POST as signIn } from "../calendar/caldav/auth/route";
import { createCalDAVClient } from "../calendar/caldav/utils";

jest.mock("@/lib/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));
jest.mock("next-auth/jwt", () => ({ getToken: async () => ({ sub: "user" }) }));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: async () => ({ id: "user" }) },
  },
}));
jest.mock("../calendar/caldav/utils", () => ({
  createCalDAVClient: jest.fn(() => ({})),
  loginToCalDAVServer: jest.fn(async () => true),
  fetchCalDAVCalendars: jest.fn(async () => []),
  formatAbsoluteUrl: (url: string) => url,
  normalizeCalDAVServerUrl: (url: string) => url,
  handleFastmailPath: (_url: string, path?: string) => path,
}));

beforeEach(() => jest.clearAllMocks());

// a database error on a value of the wrong type prints the whole query, the password included
it.each([
  ["password", { password: 123456 }],
  ["username", { username: { name: "someone" } }],
  ["server URL", { serverUrl: ["https://caldav.example.com"] }],
  ["path", { path: 42 }],
])(
  "refuses a %s that is not text before it reaches the server or the database",
  async (_field, fields) => {
    const response = await signIn(
      new NextRequest("http://localhost/api/calendar/caldav/auth", {
        method: "POST",
        body: JSON.stringify({
          serverUrl: "https://caldav.example.com",
          username: "someone",
          password: randomUUID(),
          ...fields,
        }),
      })
    );

    expect(response?.status).toBe(400);
    expect(createCalDAVClient).not.toHaveBeenCalled();
  }
);

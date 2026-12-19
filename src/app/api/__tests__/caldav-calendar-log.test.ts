import { NextRequest } from "next/server";

import { randomUUID } from "crypto";

import { CalDAVCalendarService } from "@/lib/caldav-calendar";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

import { POST as addCalendar } from "../calendar/caldav/route";
import {
  POST as addAndSync,
  PUT as syncCalendar,
} from "../calendar/caldav/sync/route";
import { fetchCalDAVCalendars } from "../calendar/caldav/utils";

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
    connectedAccount: { findUnique: jest.fn() },
    calendarFeed: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
  },
}));
jest.mock("@/lib/caldav-calendar", () => ({
  CalDAVCalendarService: jest.fn(),
}));
jest.mock("../calendar/caldav/utils", () => ({
  createCalDAVClient: jest.fn(() => ({})),
  loginToCalDAVServer: jest.fn(async () => true),
  fetchCalDAVCalendars: jest.fn(async () => []),
}));

const token = randomUUID();
// servers list calendars by a URL relative to the server
const calendarId = `/dav/calendars/me/work/?token=${token}#${token}`;

function call(
  handler: (request: NextRequest) => Promise<Response | undefined>,
  method: string,
  body: object
) {
  return handler(
    new NextRequest("http://localhost/api/calendar/caldav", {
      method,
      body: JSON.stringify(body),
    })
  );
}

function logged() {
  return JSON.stringify(
    Object.values(logger).flatMap((log) => (log as jest.Mock).mock.calls)
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(prisma.connectedAccount.findUnique).mockResolvedValue({
    id: "account",
    provider: "CALDAV",
    caldavUrl: "https://caldav.example.com/dav/",
    caldavUsername: "someone",
    accessToken: randomUUID(),
  } as never);
  jest.mocked(prisma.calendarFeed.findFirst).mockResolvedValue(null);
  jest
    .mocked(prisma.calendarFeed.create)
    .mockResolvedValue({ id: "feed" } as never);
  jest.mocked(CalDAVCalendarService).mockImplementation(
    () =>
      ({
        syncCalendar: async () => {
          throw new Error("503 Service Unavailable");
        },
      }) as never
  );
});

it("logs no credentials of a feed's account when the feed is not a CalDAV calendar", async () => {
  const accessToken = randomUUID();
  const refreshToken = randomUUID();
  jest.mocked(prisma.calendarFeed.findUnique).mockResolvedValueOnce({
    id: "feed",
    type: "GOOGLE",
    url: "primary",
    account: { id: "account", provider: "GOOGLE", accessToken, refreshToken },
  } as never);

  const response = await call(syncCalendar, "PUT", { feedId: "feed" });

  expect(response?.status).toBe(400);
  expect(logged()).toContain("Invalid CalDAV calendar");
  expect(logged()).not.toContain(accessToken);
  expect(logged()).not.toContain(refreshToken);
});

it.each([
  ["the server does not list", () => {}],
  [
    "was added before",
    () => {
      jest
        .mocked(fetchCalDAVCalendars)
        .mockResolvedValueOnce([{ url: calendarId }] as never);
      jest
        .mocked(prisma.calendarFeed.findFirst)
        .mockResolvedValueOnce({ id: "feed" } as never);
    },
  ],
  [
    "fails its first sync",
    () =>
      jest
        .mocked(fetchCalDAVCalendars)
        .mockResolvedValueOnce([{ url: calendarId }] as never),
  ],
])(
  "logs a calendar URL that %s without its query or fragment",
  async (_case, arrange) => {
    arrange();

    await call(addCalendar, "POST", { accountId: "account", calendarId });

    expect(logged()).not.toContain(token);
    expect(logged()).toContain("/dav/calendars/me/work/");
  }
);

it("logs a calendar URL whose first sync fails without its query or fragment, also when added by the sync route", async () => {
  await call(addAndSync, "POST", {
    accountId: "account",
    calendarId,
    name: "Work",
  });

  expect(logged()).toContain("Failed to perform initial sync");
  expect(logged()).not.toContain(token);
  expect(logged()).toContain("/dav/calendars/me/work/");
});

// a database error on a value of the wrong type, or a missing one, prints the whole query, URL included
it.each([
  ["calendar URL", { calendarId: { url: calendarId } }],
  ["name", { name: undefined }],
  ["color", { color: 42 }],
])(
  "refuses a sync request whose %s is not text before it reaches the database",
  async (_field, fields) => {
    const response = await call(addAndSync, "POST", {
      accountId: "account",
      calendarId,
      name: "Work",
      ...fields,
    });

    expect(response?.status).toBe(400);
    expect(prisma.calendarFeed.create).not.toHaveBeenCalled();
  }
);

it("answers a calendar URL sent as a list with 404 and logs no token", async () => {
  const response = await call(addCalendar, "POST", {
    accountId: "account",
    calendarId: [calendarId],
  });

  expect(response?.status).toBe(404);
  expect(logged()).not.toContain(token);
});

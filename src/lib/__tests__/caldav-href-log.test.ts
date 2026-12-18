import { ConnectedAccount } from "@prisma/client";
import { randomUUID } from "crypto";

import { CalDAVCalendarService } from "@/lib/caldav-calendar";
import { logger } from "@/lib/logger";

jest.mock("@/lib/prisma", () => ({
  prisma: { calendarFeed: { findFirst: async () => null } },
}));
jest.mock("@/lib/logger", () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

// the private methods tested here need no network
type Service = {
  processCalendarObjects(objects: unknown[]): Promise<unknown[]>;
  getEvents(start: Date, end: Date, calendarPath: string): Promise<unknown[]>;
  syncCalendar(
    feedId: string,
    calendarPath: string,
    userId: string
  ): Promise<unknown>;
};

function logged() {
  return JSON.stringify(
    Object.values(logger).flatMap((log) => (log as jest.Mock).mock.calls)
  );
}

beforeEach(() => jest.clearAllMocks());

it("logs a calendar object's server-relative URL without its query or fragment", async () => {
  const token = randomUUID();
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  const service = new CalDAVCalendarService(
    {} as ConnectedAccount
  ) as unknown as Service;

  await service.processCalendarObjects([
    { href: `/dav/calendars/me/empty.ics?token=${token}`, props: {} },
    {
      href: `/dav/calendars/me/broken.ics?token=${token}#${token}`,
      props: { "calendar-data": "not a calendar" },
    },
    {
      href: `/dav/calendars/me/odd.ics?token=${token}`,
      props: { "calendar-data": circular },
    },
  ]);

  expect(logged()).not.toContain(token);
  expect(logged()).toContain("/dav/calendars/me/empty.ics");
  expect(logged()).toContain("/dav/calendars/me/broken.ics");
  expect(logged()).toContain("/dav/calendars/me/odd.ics");
});

it("logs and throws a calendar's server-relative path without its query or fragment", async () => {
  const token = randomUUID();
  const calendarPath = `/dav/calendars/me/work/?token=${token}#${token}`;
  // with no server URL the client cannot be made, so fetching events fails
  const service = new CalDAVCalendarService({
    id: "account",
  } as ConnectedAccount) as unknown as Service;

  await service.getEvents(new Date(), new Date(), calendarPath);
  const thrown = await service
    .syncCalendar("feed", calendarPath, "user")
    .catch((error: Error) => error.message);

  expect(logged()).toContain("Failed to fetch CalDAV events");
  expect(logged()).not.toContain(token);
  expect(thrown).toContain("/dav/calendars/me/work/");
  expect(thrown).not.toContain(token);
});

import { randomUUID } from "crypto";

import { logger } from "@/lib/logger";
import { ServerLogger } from "@/lib/logger/server";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    systemSettings: { findFirst: async () => ({ logLevel: "debug" }) },
    log: {
      create: jest.fn(async () => ({})),
      createMany: jest.fn(async () => ({ count: 1 })),
    },
  },
}));

const secret = randomUUID();
const token = randomUUID();
const message = `Request to https://some'one:it's@${secret}@caldav.example.com/dav/?token=${token}#${token} failed`;
const metadata = {
  error: `request to "https://caldav.example.com/dav/?token=${token}" failed`,
  discovered: [`https://caldav.example.com/principals/me/?sig=${token}`],
  databaseUrl: `postgresql://fluid:${secret}@db:5432/fluid_calendar`,
};

let consoleLog: jest.SpyInstance;

// what reaches the database and the console
function written() {
  return JSON.stringify([
    jest.mocked(prisma.log.create).mock.calls,
    jest.mocked(prisma.log.createMany).mock.calls,
    consoleLog.mock.calls,
  ]);
}

beforeEach(() => {
  jest.clearAllMocks();
  consoleLog = jest.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => consoleLog.mockRestore());

it("logs no URL credentials, query or fragment", async () => {
  await logger.error(message, metadata, "Test");

  expect(prisma.log.create).toHaveBeenCalled();
  expect(written()).not.toContain(secret);
  expect(written()).not.toContain(token);
  expect(written()).toContain(
    "Request to https://caldav.example.com/dav/ failed"
  );
  expect(written()).toContain("https://caldav.example.com/principals/me/");
  expect(written()).toContain("postgresql://db:5432/fluid_calendar");
});

it("stores a batch of browser logs without URL credentials, query or fragment", async () => {
  await new ServerLogger().writeBatch([
    { level: "error", message, metadata, timestamp: new Date() },
  ]);

  expect(prisma.log.createMany).toHaveBeenCalled();
  expect(written()).not.toContain(secret);
  expect(written()).not.toContain(token);
  expect(written()).toContain("https://caldav.example.com/principals/me/");
});

it("logs no URL query after a backtick or quote, and no query or fragment of a server-relative path", async () => {
  await logger.error(
    `Request to https://caldav.example.com/dav/?a=\`&token=${token} failed`,
    {
      error: `GET https://caldav.example.com/dav/?q="&token=${token} failed`,
      calendarPath: `/dav/calendars/me/?token=${token}#${token}`,
      hrefs: [`/dav/calendars/me/a.ics?token=${token}`],
    },
    "Test"
  );

  expect(written()).not.toContain(token);
  expect(written()).toContain(
    "Request to https://caldav.example.com/dav/ failed"
  );
  expect(written()).toContain("/dav/calendars/me/a.ics");
});

it("logs no credentials of a URL that follows another without a space", async () => {
  const twoUrls = `https://a.example.com/dav,https://someone:${secret}@b.example.com/dav`;
  const body = JSON.stringify({
    a: "https://a.example.com/x",
    b: `https://someone:${secret}@b.example.com/y`,
  });

  await logger.error(`Requests to ${twoUrls} failed`, { body }, "Test");
  await new ServerLogger().writeBatch([
    {
      level: "error",
      message: twoUrls,
      metadata: { body },
      timestamp: new Date(),
    },
  ]);

  expect(prisma.log.create).toHaveBeenCalled();
  expect(prisma.log.createMany).toHaveBeenCalled();
  expect(written()).not.toContain(secret);
  expect(written()).toContain("https://b.example.com/dav failed");
  expect(written()).toContain("https://b.example.com/y");
});

it("logs no password of a URL written with extra slashes or backslashes, or inside a server path", async () => {
  // fetch repeats a URL as it was written
  const refused =
    "Request cannot be constructed from a URL that includes credentials:";

  await logger.error(
    `${refused} https:///someone:${secret}@caldav.example.com/dav/`,
    {
      error: `${refused} https:\\\\someone:${secret}@caldav.example.com/dav/`,
      href: `/proxy/https://someone:${secret}@caldav.example.com/dav/?a=1`,
    },
    "Test"
  );

  expect(written()).not.toContain(secret);
  expect(written()).toContain("caldav.example.com/dav/");
});

it("logs no token or password from a path or a URL without its scheme inside a longer text, such as fetch's error", async () => {
  const failure = await fetch(`/dav/calendars/me/work/?token=${token}`).catch(
    (error: Error) => error
  );
  const schemeless = await fetch(
    `//someone:${secret}@caldav.example.com/dav/`
  ).catch((error: Error) => error);

  await logger.error(
    `Failed to fetch CalDAV events: ${(failure as Error).message}`,
    {
      stack: (failure as Error).stack ?? null,
      cause: (schemeless as Error).message,
      description: `Join at //meet.example.com/j/1?pwd=${token} today`,
    },
    "Test"
  );

  expect(written()).not.toContain(token);
  expect(written()).not.toContain(secret);
  expect(written()).toContain("/dav/calendars/me/work/");
  expect(written()).toContain("//caldav.example.com/dav/");
  expect(written()).toContain("//meet.example.com/j/1 today");
});

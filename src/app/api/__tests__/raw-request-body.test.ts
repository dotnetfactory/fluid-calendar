import { NextRequest } from "next/server";

import { randomUUID } from "crypto";

import { logger } from "@/lib/logger";

import { PATCH as patchAutoSchedule } from "../auto-schedule-settings/route";
import { PATCH as patchCalendarSettings } from "../calendar-settings/route";
import { PATCH as patchDataSettings } from "../data-settings/route";
import { PATCH as patchEvent } from "../events/[id]/route";
import { PATCH as patchFeed } from "../feeds/[id]/route";
import { POST as postFeed, PUT as putFeeds } from "../feeds/route";
import { PATCH as patchIntegrations } from "../integration-settings/route";
import { PUT as putTask } from "../tasks/[id]/route";
import { POST as postTask } from "../tasks/route";
import { PATCH as patchUserSettings } from "../user-settings/route";

const mockWrites: unknown[] = [];

jest.mock("@/lib/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));
jest.mock("@/lib/auth/api-auth", () => ({
  authenticateRequest: async () => ({ userId: "member" }),
}));
jest.mock("@/lib/prisma", () => {
  const date = new Date();
  const row = {
    id: "own",
    feed: { userId: "member" },
    tags: [],
    createdAt: date,
    updatedAt: date,
  };
  const model = new Proxy(
    {},
    {
      get: (_, operation: string) => async (args: unknown) => {
        if (/^(create|update|upsert)$/.test(operation)) mockWrites.push(args);
        return operation === "findUnique" || mockWrites.length ? row : null;
      },
    }
  );
  return {
    prisma: new Proxy(
      {},
      {
        get: (_, name) =>
          name === "$transaction"
            ? (all: unknown[]) => Promise.all(all)
            : model,
      }
    ),
  };
});

// Keys a body can hold that are not the model's own plain columns; none of them is saved
const extra = { name: "extra" };
const notColumns = {
  userId: "someone-else",
  user: { update: extra },
  feed: { update: { user: { update: extra } } },
  account: { update: { user: { update: extra } } },
  project: { create: { name: "extra", user: { create: extra } } },
  tags: { create: { name: "extra", user: { create: extra } } },
  events: { create: { title: "extra" } },
  status: { set: "completed" },
  duration: { increment: 1 },
};

type Handler = (
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) => Promise<Response>;

const cases: [string, unknown, Record<string, unknown>][] = [
  ["PATCH feeds/[id]", patchFeed, { name: "kept" }],
  ["POST feeds", postFeed, { name: "kept", type: "LOCAL" }],
  ["PUT feeds", putFeeds, { id: "own", color: "kept" }],
  ["PATCH events/[id]", patchEvent, { title: "kept" }],
  ["PUT tasks/[id]", putTask, { title: "kept" }],
  ["POST tasks", postTask, { title: "kept", status: "todo" }],
  ["PATCH user-settings", patchUserSettings, { theme: "kept" }],
  ["PATCH calendar-settings", patchCalendarSettings, { defaultColor: "kept" }],
  ["PATCH data-settings", patchDataSettings, { backupInterval: "kept" }],
  [
    "PATCH integration-settings",
    patchIntegrations,
    { googleCalendarInterval: "kept" },
  ],
  ["PATCH auto-schedule-settings", patchAutoSchedule, { workDays: "kept" }],
];

describe("request bodies that reach the database", () => {
  beforeEach(() => {
    mockWrites.length = 0;
  });

  it.each(cases)("%s saves its own columns only", async (_, handler, own) => {
    const body = { ...notColumns, ...own };
    const response = await (handler as Handler)(
      new NextRequest("http://localhost/api/test", {
        method: "POST",
        body: JSON.stringify({ ...body, feeds: [body] }),
      }),
      { params: Promise.resolve({ id: "own" }) }
    );

    expect(response.status).toBe(200);
    const saved = JSON.stringify(mockWrites);
    expect(saved).toContain("kept");
    expect(saved).not.toContain("extra");
    expect(saved).not.toContain("someone-else");
    expect(saved).not.toMatch(/"(set|increment)"/);
  });
});

describe("the task update log", () => {
  it("leaves out the request's fields", async () => {
    const token = randomUUID();
    const response = await putTask(
      new NextRequest("http://localhost/api/tasks/own", {
        method: "PUT",
        body: JSON.stringify({
          title: "kept",
          description: `Join at //meet.example.com/j/1?pwd=${token}`,
        }),
      }),
      { params: Promise.resolve({ id: "own" }) }
    );

    expect(response?.status).toBe(200);
    const logged = JSON.stringify(
      Object.values(logger).flatMap((log) => (log as jest.Mock).mock.calls)
    );
    expect(logged).toContain("Updating task own");
    expect(logged).not.toContain(token);
  });
});

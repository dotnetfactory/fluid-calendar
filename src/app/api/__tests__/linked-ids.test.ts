import { NextRequest } from "next/server";

import { PATCH as patchAutoSchedule } from "../auto-schedule-settings/route";
import { POST as syncFeed } from "../feeds/[id]/sync/route";
import { PATCH as patchMapping } from "../task-sync/mappings/[id]/route";
import { PATCH as patchProvider } from "../task-sync/providers/[id]/route";
import { POST as postProvider } from "../task-sync/providers/route";
import { PUT as putTask } from "../tasks/[id]/route";
import { POST as postTask } from "../tasks/route";

const mockWrites: unknown[] = [];

// The member's own rows have ids starting with 1, another member's with 2
const mine = "11111111-1111-4111-8111-111111111111";
const theirs = "22222222-2222-4222-8222-222222222222";
// A calendar the member deleted, still selected in a stale tab
const gone = "44444444-4444-4444-8444-444444444444";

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
    userId: "member",
    username: "member",
    slug: "old",
    name: "kept",
    status: "todo",
    tags: [],
    provider: { userId: "member" },
    createdAt: date,
    updatedAt: date,
  };
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get:
          (_, operation: string) =>
          async (args: {
            where?: { id?: { in?: string[] }; userId?: string; slug?: string };
          }) => {
            if (
              /^(create|createMany|update|updateMany|upsert)$/.test(operation)
            )
              mockWrites.push(args);
            if (operation === "count")
              return args?.where?.userId === "member"
                ? (args.where.id?.in ?? []).filter((id) => id.startsWith("1"))
                    .length
                : 0;
            if (operation === "findMany")
              return name === "calendarFeed" && args?.where?.userId === "member"
                ? (args.where.id?.in ?? [])
                    .filter((id) => id.startsWith("1"))
                    .map((id) => ({ id }))
                : [];
            if (operation === "deleteMany") return { count: 0 };
            if (operation === "findFirst")
              return name === "taskListMapping" ? row : null;
            return row;
          },
      }
    );
  const prisma: unknown = new Proxy(
    {},
    {
      get: (_, name: string) =>
        name === "$transaction"
          ? (all: unknown) =>
              typeof all === "function"
                ? all(prisma)
                : Promise.all(all as unknown[])
          : model(name),
    }
  );
  return { prisma };
});

type Handler = (
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) => Promise<Response>;

const call = (handler: unknown, body: unknown) =>
  (handler as Handler)(
    new NextRequest("http://localhost/api/test", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: "own" }) }
  );

// Each request links a record by id: the member's own is saved, another member's is refused
const cases: [string, unknown, (id: string) => unknown][] = [
  [
    "POST task-sync/providers defaultProjectId",
    postProvider,
    (id) => ({ name: "p", type: "OUTLOOK", defaultProjectId: id }),
  ],
  [
    "PATCH task-sync/providers/[id] defaultProjectId",
    patchProvider,
    (id) => ({ defaultProjectId: id }),
  ],
  [
    "PATCH task-sync/mappings/[id] projectId",
    patchMapping,
    (id) => ({ projectId: id }),
  ],
  [
    "POST tasks projectId",
    postTask,
    (id) => ({ title: "kept", projectId: id }),
  ],
  [
    "POST tasks tagIds",
    postTask,
    (id) => ({ title: "kept", tagIds: [mine, id] }),
  ],
  [
    "PUT tasks/[id] projectId",
    putTask,
    (id) => ({ title: "kept", projectId: id }),
  ],
  [
    "PUT tasks/[id] tagIds",
    putTask,
    (id) => ({ title: "kept", tagIds: [mine, id] }),
  ],
];

describe("ids a request links to", () => {
  beforeEach(() => {
    mockWrites.length = 0;
  });

  it.each(cases)("%s: the member's own is saved", async (_, handler, body) => {
    const response = await call(handler, body(mine));
    expect(response.status).toBeLessThan(300);
    expect(JSON.stringify(mockWrites)).toContain(mine);
  });

  it.each(cases)(
    "%s: another member's is refused",
    async (_, handler, body) => {
      const response = await call(handler, body(theirs));
      expect(response.status).toBe(404);
      expect(mockWrites).toHaveLength(0);
    }
  );

  it("PATCH auto-schedule-settings saves only the member's own calendars", async () => {
    // A calendar deleted in another tab is dropped too, and the other settings still save
    const response = await call(patchAutoSchedule, {
      selectedCalendars: JSON.stringify([mine, theirs, gone]),
      workHourStart: 8,
    });
    expect(response.status).toBeLessThan(300);
    const saved = JSON.stringify(mockWrites);
    expect(saved).toContain(mine);
    expect(saved).toContain('"workHourStart":8');
    expect(saved).not.toContain(theirs);
    expect(saved).not.toContain(gone);
  });

  it("PATCH auto-schedule-settings saves no calendar from a value that is not a list", async () => {
    const response = await call(patchAutoSchedule, {
      selectedCalendars: JSON.stringify(mine),
    });
    expect(response.status).toBeLessThan(300);
    expect(JSON.stringify(mockWrites)).not.toContain(mine);
  });

  it("POST feeds/[id]/sync keeps an event's links to other events out", async () => {
    const start = new Date().toISOString();
    const response = await call(syncFeed, {
      events: [
        { title: "kept", start, end: start, id: theirs, masterEventId: theirs },
      ],
    });
    expect(response.status).toBe(200);
    const saved = JSON.stringify(mockWrites);
    expect(saved).toContain("kept");
    expect(saved).not.toContain(theirs);
  });
});

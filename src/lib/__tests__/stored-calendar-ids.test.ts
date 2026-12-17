import { CalendarServiceImpl } from "@/services/scheduling/CalendarServiceImpl";

// A calendar of the member and one of another member
const mine = "11111111-1111-4111-8111-111111111111";
const theirs = "22222222-2222-4222-8222-222222222222";

jest.mock("@/lib/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));
jest.mock("@/lib/prisma", () => {
  const owners: Record<string, string> = {
    "11111111-1111-4111-8111-111111111111": "member",
    "22222222-2222-4222-8222-222222222222": "other",
  };
  type Where = { feedId?: { in: string[] }; feed?: { userId: string } };
  const model = (name: string) => ({
    findMany: async ({ where }: { where: Where }) =>
      name !== "calendarEvent"
        ? []
        : // Each calendar holds one event that covers the whole test week
          Object.keys(owners)
            .filter(
              (feedId) =>
                where.feedId?.in.includes(feedId) &&
                (!where.feed || owners[feedId] === where.feed.userId)
            )
            .map((feedId) => ({
              id: `event-${feedId}`,
              feedId,
              title: "busy",
              start: new Date("2026-05-31T00:00:00Z"),
              end: new Date("2026-06-07T00:00:00Z"),
            })),
  });
  return { prisma: new Proxy({}, { get: (_, name: string) => model(name) }) };
});

const start = new Date("2026-06-01T15:00:00Z");
const end = new Date("2026-06-01T15:30:00Z");

describe("calendar ids stored in auto-schedule settings", () => {
  const slot = { start, end } as never;

  it("count the owner's own calendar as busy", async () => {
    const conflicts = await new CalendarServiceImpl().findConflicts(
      slot,
      [mine],
      "member"
    );
    expect(conflicts).toHaveLength(1);
  });

  it("leave another member's calendar out", async () => {
    const conflicts = await new CalendarServiceImpl().findConflicts(
      slot,
      [theirs],
      "member"
    );
    expect(conflicts).toHaveLength(0);
  });
});

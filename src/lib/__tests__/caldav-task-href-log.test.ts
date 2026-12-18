import { ConnectedAccount } from "@prisma/client";
import { randomUUID } from "crypto";

import { logger } from "@/lib/logger";
import { CalDAVTaskProvider } from "@/lib/task-sync/providers/caldav-provider";

jest.mock("@/lib/prisma", () => ({ prisma: {} }));
jest.mock("@/lib/logger", () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

it("logs a task object's server-relative URL without its query or fragment", async () => {
  const token = randomUUID();
  const provider = new CalDAVTaskProvider(
    {} as ConnectedAccount,
    {
      calendarQuery: async () => [
        {
          href: `/dav/tasks/broken.ics?token=${token}#${token}`,
          props: { "calendar-data": "not a calendar" },
        },
      ],
    } as never
  );

  await provider.getTasks("https://caldav.example.com/dav/tasks/");

  const logged = JSON.stringify(
    Object.values(logger).flatMap((log) => (log as jest.Mock).mock.calls)
  );
  expect(logged).not.toContain(token);
  expect(logged).toContain("/dav/tasks/broken.ics");
});

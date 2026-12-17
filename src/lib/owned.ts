import { prisma } from "@/lib/prisma";

type Where = { id: { in: string[] }; userId: string };

const count = {
  calendarFeed: (where: Where) => prisma.calendarFeed.count({ where }),
  connectedAccount: (where: Where) => prisma.connectedAccount.count({ where }),
  project: (where: Where) => prisma.project.count({ where }),
  tag: (where: Where) => prisma.tag.count({ where }),
};

/**
 * True when every id names a row this user owns. Call it before saving a link to an id
 * that came in a request body, such as a task's project and tags or a booking link's calendars.
 */
export async function ownsAll(
  model: keyof typeof count,
  userId: string,
  ids: unknown[]
): Promise<boolean> {
  const unique = [...new Set(ids)];
  if (!unique.every((id): id is string => typeof id === "string")) return false;
  return (await count[model]({ id: { in: unique }, userId })) === unique.length;
}

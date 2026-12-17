// Prisma reads these keys as an operation on a column, not as its value
const operations = new Set([
  "set",
  "increment",
  "decrement",
  "multiply",
  "divide",
  "push",
  "unset",
]);

const isOperation = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).some((key) => operations.has(key));

/**
 * The plain columns of a request body, without the record's owner.
 *
 * Prisma's `data` also accepts writes to linked records, so a raw body like
 * `{ user: { update: { role: "admin" } } }` must never reach it. Column
 * operations such as `{ status: { set: "completed" } }` are dropped too, so a
 * route's own checks see the value that gets saved.
 *
 * @param columns The model's scalar fields, e.g. `Prisma.TaskScalarFieldEnum`
 * @param blocked More columns a request may not set, e.g. links to other records
 */
export function plainColumns<T extends object>(
  body: T,
  columns: object,
  ...blocked: string[]
) {
  return Object.fromEntries(
    Object.entries(body).filter(
      ([name, value]) =>
        Object.hasOwn(columns, name) &&
        !["userId", ...blocked].includes(name) &&
        !isOperation(value)
    )
  ) as T;
}

// The provider keys in the system settings never go back to the browser. A reply leaves them out
// and names the keys that are set in its SAVED_KEYS_HEADER header, and only a save of keys alone
// writes a key (fieldsToWrite).
export const KEY_FIELDS = [
  "googleClientSecret",
  "outlookClientSecret",
  "resendApiKey",
] as const;
export type KeyField = (typeof KEY_FIELDS)[number];
export const SAVED_KEYS_HEADER = "X-Saved-Keys";

// the settings without the keys
export function withoutKeys(settings: object) {
  const rest = { ...settings } as Record<string, unknown>;
  for (const field of KEY_FIELDS) delete rest[field];
  return rest;
}

// the fields of a save to write: a key only when the save sends keys alone, as the page does when
// one is typed, because a page that sends its whole settings object back may hold a key from before
// another tab or admin changed it
export function fieldsToWrite<T extends object>(updates: T): T {
  const keysAlone = Object.keys(updates).every((field) =>
    (KEY_FIELDS as readonly string[]).includes(field)
  );
  return (keysAlone ? updates : withoutKeys(updates)) as T;
}

// the names of the keys that are set, as SAVED_KEYS_HEADER holds them: a JSON list, never empty
export function savedKeysHeader(settings: object) {
  const stored = settings as Record<string, unknown>;
  return JSON.stringify(KEY_FIELDS.filter((field) => stored[field]));
}

// the names of the keys a reply says are set, or null for a reply from a server without this change
export function savedKeysIn(response: Response): string[] | null {
  const header = response.headers.get(SAVED_KEYS_HEADER);
  return header === null ? null : JSON.parse(header);
}

// a key's input: a key typed here shows as typed; a saved key shows empty, with a placeholder
// saying it is saved
export function keyInputProps(
  value: string | undefined,
  saved: boolean,
  placeholder: string
) {
  return {
    value: value || "",
    placeholder: saved ? "Saved; type a new one to replace it" : placeholder,
  };
}

// A URL can carry credentials (user:password@, a token in its query or fragment), so logs get it without them

// Each match starts at a ":" and the slashes or backslashes after it (URL parsers take extra ones, and fetch
// repeats a URL as written), and its host and path stop before the next such ":", so a scan takes linear time
// however long the text and finds every URL in it. A query or fragment runs to the next whitespace, as a
// quote or backtick can be part of one.
// shortcut: a raw "/", "\", "?", "#" or space in a password ends the match early, and a URL written with no
// slash after its scheme is not matched; a serialized URL percent-encodes them and writes "//"
const URL_IN_TEXT =
  /:([/\\]+)(?:[^\s/\\?#]*@)?((?:(?!:[/\\])[^\s?#])*)(?:[?#]\S*)?/g;
// a URL written without its scheme ("//user:password@host/...") loses its user:password@ part as well; a try
// stops at the next "/", so a scan takes linear time
const USERINFO_AFTER_SLASHES = /\/\/[^\s/\\?#]*@/g;
// the query and fragment of any path, such as a server path fetch repeats in its error or a link written
// without its scheme; a try starts at a "/" and stops at the next one, so a scan takes linear time
const QUERY_AFTER_PATH = /(\/[^\s/?#]*)[?#]\S*/g;

// every URL in a text without its user:password@ part, and every URL or path without its query and fragment
export function redactUrls(text: string): string {
  return text
    .replace(URL_IN_TEXT, ":$1$2")
    .replace(USERINFO_AFTER_SLASHES, "//")
    .replace(QUERY_AFTER_PATH, "$1");
}

// a JSON value with the URLs and paths in each of its strings redacted
export function redactUrlsIn<T>(value: T): T {
  return value === undefined
    ? value
    : JSON.parse(
        JSON.stringify(value, (_key, item) =>
          typeof item === "string" ? redactUrls(item) : item
        )
      );
}

// a URL field: an absolute URL keeps its scheme, host and path, a path only its path, and a URL inside
// either loses its user:password@ part
export function redactUrl(value: unknown): string | null {
  if (typeof value !== "string") return value == null ? null : "(not a URL)";
  if (!value) return value;
  try {
    const url = new URL(value);
    if (url.host)
      return redactUrls(`${url.protocol}//${url.host}${url.pathname}`);
  } catch {
    if (/^\/(?!\/)/.test(value))
      return redactUrls(value.replace(/[?#][\s\S]*/, ""));
  }
  return "(not a URL)";
}

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { register } from "@/instrumentation";
import { getGoogleCredentials } from "@/lib/auth";
import { getAuthOptions } from "@/lib/auth/auth-options";

jest.mock("@/lib/auth", () => ({
  getGoogleCredentials: jest.fn(async () => ({ clientId: "g", clientSecret: "g" })),
  getOutlookCredentials: jest.fn(async () => ({ clientId: "o", clientSecret: "o", tenantId: "t" })),
}));
jest.mock("@/lib/auth/credentials-provider", () => ({ authenticateUser: jest.fn() }));
jest.mock("@/lib/logger", () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock("@/lib/outlook", () => ({ MICROSOFT_GRAPH_SCOPES: [] }));

const names = ["NEXTAUTH_SECRET", "AUTH_SECRET", "NODE_ENV", "NEXT_RUNTIME"];
const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
const setEnv = (name: string, value: string) => {
  process.env[name] = value;
};

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  jest.clearAllMocks();
});

// keys made for this run, so the tests carry no fixed key
const ownKey = randomBytes(32).toString("base64");
const otherKey = randomBytes(32).toString("base64");

const repoFile = (path: string) => readFileSync(join(__dirname, "../../..", path), "utf8");

describe("the session signing key", () => {
  it("is the configured NEXTAUTH_SECRET", async () => {
    process.env.NEXTAUTH_SECRET = ownKey;
    const options = await getAuthOptions();
    expect(options.secret).toBe(ownKey);
    expect(options.jwt?.secret).toBeUndefined(); // it would override the key for NextAuth's own cookies
  });

  it("falls back only to NextAuth's own AUTH_SECRET, as NextAuth and getToken do", async () => {
    delete process.env.NEXTAUTH_SECRET;
    process.env.AUTH_SECRET = otherKey;
    const options = await getAuthOptions();
    expect(options.secret).toBe(otherKey);
    expect(options.jwt?.secret).toBeUndefined();
  });

  it("is the key it checked, even when the environment changes while the credentials load", async () => {
    process.env.NEXTAUTH_SECRET = ownKey;
    jest.mocked(getGoogleCredentials).mockImplementationOnce(async () => {
      delete process.env.NEXTAUTH_SECRET; // as a development server reloading .env can
      return { clientId: "g", clientSecret: "g" };
    });
    expect((await getAuthOptions()).secret).toBe(ownKey);
  });

  it("has no built-in default: outside production, neither set is an error", async () => {
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.AUTH_SECRET;
    await expect(getAuthOptions()).rejects.toThrow("NEXTAUTH_SECRET");
  });

  it("takes an empty NEXTAUTH_SECRET as no key, as NextAuth and getToken do, even with AUTH_SECRET set", async () => {
    setEnv("NEXTAUTH_SECRET", "");
    process.env.AUTH_SECRET = otherKey;
    await expect(getAuthOptions()).rejects.toThrow("NEXTAUTH_SECRET");
  });

  it("leaves the refusal to NextAuth in production, so a production build needs no key", async () => {
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.AUTH_SECRET;
    setEnv("NODE_ENV", "production");
    const options = await getAuthOptions();
    expect(options.secret).toBeUndefined();
    expect(options.jwt?.secret).toBeUndefined();
  });

  it("is never given a fallback in the source", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
      });
    const fallbacks = files(join(__dirname, "../.."))
      .filter((path) => {
        const source = readFileSync(path, "utf8");
        // NEXTAUTH_SECRET may fall back to AUTH_SECRET only, and AUTH_SECRET to nothing
        return (
          /NEXTAUTH_SECRET\s*(\|\||\?\?)(?!\s*process\.env\.AUTH_SECRET\b)/.test(source) ||
          /\bAUTH_SECRET\s*(\|\||\?\?)/.test(source)
        );
      });
    expect(fallbacks).toEqual([]);
  });

  it("is not set to a fixed value in the example env", () => {
    // left commented out: an empty value would count as a key that is set
    expect(repoFile(".env.example")).not.toMatch(/^\s*NEXTAUTH_SECRET\s*=/m);
    expect(repoFile(".env.example")).toMatch(/^# NEXTAUTH_SECRET=$/m);
  });
});

describe("the server start", () => {
  // key values from this project's examples, docs and tests; its old built-in default is kept by hash only
  const exampleKeys = [
    "$(openssl rand -base64 32)",
    "...",
    "dev-secret-key",
    "development_secret",
    "disposable-container-startup-test-secret",
    "test-secret",
    "test-secret-at-least-32-characters",
    "your-nextauth-secret-at-least-32-chars-long",
    "your-random-secret-key",
    "your-secret",
    "your-secret-key",
    "your-secret-key-min-32-chars",
  ];
  const OLD_DEFAULT_SHA256 = "841ddef8e533ede7afae6bc5852e122ffea646ebae6559387bb4c7f54c2dc270";
  // the key a published deployment guide for this image carried, also kept by hash only
  const GUIDE_KEY_SHA256 = "87f78a86eafe17e274ef91efeaca9c4831fedd392884c4b77810711bf6f116e3";
  let exit: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    setEnv("NEXT_RUNTIME", "nodejs");
    exit = jest.spyOn(process, "exit").mockImplementation(() => undefined as never);
    error = jest.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    exit.mockRestore();
    error.mockRestore();
  });

  // the values, under either name, that the start let through
  const notStopped = async (values: string[]) => {
    const through: string[] = [];
    for (const value of values) {
      for (const name of ["NEXTAUTH_SECRET", "AUTH_SECRET"]) {
        delete process.env.NEXTAUTH_SECRET;
        delete process.env.AUTH_SECRET;
        process.env[name] = value;
        exit.mockClear();
        await register();
        if (!exit.mock.calls.some(([code]) => code === 1)) through.push(`${name}=${JSON.stringify(value)}`);
      }
    }
    return through;
  };

  it.each(exampleKeys)("stops on the example key %s in every form, under either name", async (key) => {
    // as written, in the quotes of its line (docker run --env-file keeps them, and .env.example quoted its key),
    // or with the byte-order mark and line ending of a file (a secret made from a file keeps them), also inside
    // the quotes
    const forms = [
      key,
      `"${key}"`,
      `'${key}'`,
      `${key}\n`,
      `${key}\r\n`,
      ` "${key}"\n`,
      `\uFEFF${key}\r\n`,
      `"\uFEFF${key}"`,
      `'\uFEFF${key}'`,
      `\uFEFF"\uFEFF ${key} "\r\n`,
    ];
    expect(await notStopped(forms)).toEqual([]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("NEXTAUTH_SECRET is a key from an example"));
  });

  it("refuses exactly what the Docker entrypoint refuses, whatever the shell's locale", async () => {
    // the entrypoint's check, from its list of hashes to the end of the check, run by sh under a UTF-8 locale
    const check = repoFile("entrypoint.sh").match(/^example_key_sha256s="[\s\S]*?^fi$/m)?.[0] ?? "";
    const key = exampleKeys[0];
    // both trim ASCII spaces and byte-order marks, not the Unicode spaces a UTF-8 locale counts as spaces
    const values = [key, ` "\uFEFF${key}"\r\n`, `\u2003${key}\u2003`, `\u00a0${key}\u00a0`, `\u3000${key}`, '""', ownKey];
    const shellLetThrough = values.flatMap((value) =>
      ["NEXTAUTH_SECRET", "AUTH_SECRET"].flatMap((name) => {
        const env = { NODE_ENV: "test" as const, PATH: process.env.PATH, LC_ALL: "en_US.UTF-8", [name]: value };
        return spawnSync("sh", ["-c", check], { env }).status === 1 ? [] : [`${name}=${JSON.stringify(value)}`];
      })
    );
    expect(check).toContain("exit 1");
    expect(shellLetThrough).toEqual(await notStopped(values));
    expect(shellLetThrough).toContain(`AUTH_SECRET=${JSON.stringify(`\u2003${key}\u2003`)}`);
  });

  it("stops on a key of only quotes or spaces, which NextAuth would use as given", async () => {
    expect(await notStopped(['""', "''", " ", '" "', "\n"])).toEqual([]);
  });

  it("refuses exactly those keys, the old built-in default and the guide's key, by SHA-256", () => {
    const listed = [...repoFile("src/instrumentation.ts").matchAll(/"([0-9a-f]{64})"/g)].map((m) => m[1]);
    const sha256 = (key: string) => createHash("sha256").update(key).digest("hex");
    expect(listed.sort()).toEqual([...exampleKeys.map(sha256), OLD_DEFAULT_SHA256, GUIDE_KEY_SHA256].sort());
  });

  it("checks the same list in the Docker entrypoint, before it migrates the database", () => {
    const hashes = (file: string) => [...repoFile(file).matchAll(/\b([0-9a-f]{64})\b/g)].map((m) => m[1]).sort();
    expect(hashes("entrypoint.sh")).toEqual(hashes("src/instrumentation.ts"));
  });

  it("goes ahead with a key of its own, or with none (NextAuth then refuses sessions itself)", async () => {
    process.env.NEXTAUTH_SECRET = ownKey;
    process.env.AUTH_SECRET = exampleKeys[0]; // not read while NEXTAUTH_SECRET is set
    await register();
    process.env.NEXTAUTH_SECRET = `"${ownKey}"\n`;
    await register();
    process.env.NEXTAUTH_SECRET = ""; // NextAuth cannot sign with an empty key
    await register();
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.AUTH_SECRET;
    await register();
    expect(exit).not.toHaveBeenCalled();
  });
});

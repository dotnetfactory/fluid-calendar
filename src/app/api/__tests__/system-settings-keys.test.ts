import { NextRequest } from "next/server";

import { randomUUID } from "crypto";

import {
  KEY_FIELDS,
  SAVED_KEYS_HEADER,
  keyInputProps,
  savedKeysIn,
} from "@/lib/system-settings-keys";

import { GET, PATCH } from "../system-settings/route";

jest.mock("@/lib/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));
jest.mock("@/lib/auth/api-auth", () => ({ requireAdmin: async () => null }));
jest.mock("@/lib/email/resend", () => ({ clearResendInstance: jest.fn() }));

const mockStored: Record<string, unknown> = {};
jest.mock("@/lib/prisma", () => {
  const systemSettings = {
    findFirst: async () => ({ ...mockStored }),
    update: async ({ data }: { data: Record<string, unknown> }) =>
      Object.assign(mockStored, data) && { ...mockStored },
    create: async ({ data }: { data: Record<string, unknown> }) => data,
  };
  return {
    prisma: {
      $transaction: (run: (tx: unknown) => unknown) => run({ systemSettings }),
    },
  };
});

const keys = {
  googleClientSecret: randomUUID(),
  outlookClientSecret: randomUUID(),
  resendApiKey: randomUUID(),
};

beforeEach(() => {
  for (const field of Object.keys(mockStored)) delete mockStored[field];
  Object.assign(mockStored, {
    id: "default",
    googleClientId: "google-client",
    outlookClientId: "outlook-client",
    outlookTenantId: "common",
    publicSignup: false,
    disableHomepage: false,
    ...keys,
  });
});

const get = () => GET(new NextRequest("http://localhost/api/system-settings"));
const patch = (body: unknown) =>
  PATCH(
    new NextRequest("http://localhost/api/system-settings", {
      method: "PATCH",
      body: JSON.stringify(body),
    })
  );

describe("the system settings API", () => {
  it("sends no key, and names the keys that are set, in both replies", async () => {
    for (const response of [
      await get(),
      await patch({ disableHomepage: true }),
    ]) {
      const text = await response.text();
      const headers = JSON.stringify([...response.headers]);
      for (const key of Object.values(keys)) {
        expect(text).not.toContain(key);
        expect(headers).not.toContain(key);
      }
      for (const field of KEY_FIELDS) {
        expect(JSON.parse(text)).not.toHaveProperty(field);
      }
      expect(JSON.parse(text).googleClientId).toBe("google-client");
      expect(savedKeysIn(response)).toEqual([...KEY_FIELDS]);
    }
  });

  it("does not name a key that is null or empty", async () => {
    Object.assign(mockStored, {
      googleClientSecret: null,
      outlookClientSecret: "",
    });

    for (const response of [await get(), await patch({})]) {
      expect(savedKeysIn(response)).toEqual(["resendApiKey"]);
    }

    // with no key set, the header is there (not empty, which a proxy may drop) and names none
    mockStored.resendApiKey = null;
    const none = await get();
    expect(none.headers.get(SAVED_KEYS_HEADER)).toBeTruthy();
    expect(savedKeysIn(none)).toEqual([]);
  });

  it("keeps the stored keys when a page sends back what it got", async () => {
    const got = await (await get()).json();

    // a page from before this change copies each field it shows, so a key it was not sent is undefined
    const response = await patch({
      ...got,
      googleClientSecret: got.googleClientSecret,
      outlookClientSecret: got.outlookClientSecret,
      resendApiKey: got.resendApiKey,
      disableHomepage: true,
    });

    expect(response.status).toBe(200);
    expect(mockStored).toMatchObject({ ...keys, disableHomepage: true });
  });

  it("saves a new key, and clears one sent empty, without sending either back", async () => {
    const replacement = randomUUID();

    const response = await patch({
      googleClientSecret: replacement,
      resendApiKey: "",
    });

    expect(mockStored).toMatchObject({
      googleClientSecret: replacement,
      resendApiKey: "",
    });
    const text = await response.text();
    expect(text).not.toContain(replacement);
    expect(JSON.stringify([...response.headers])).not.toContain(replacement);
    for (const field of KEY_FIELDS) {
      expect(JSON.parse(text)).not.toHaveProperty(field);
    }
    expect(savedKeysIn(response)).toEqual([
      "googleClientSecret",
      "outlookClientSecret",
    ]);
  });

  it("writes no key from a save that also sends other settings, such as a tab holding an older key", async () => {
    const got = await (await get()).json();
    const newer = randomUUID();
    // another tab replaces the Google key and clears the Resend key
    await patch({ googleClientSecret: newer });
    await patch({ resendApiKey: "" });

    // this tab sends its whole settings object back, with keys that differ from every stored one
    await patch({
      ...got,
      googleClientSecret: randomUUID(),
      outlookClientSecret: randomUUID(),
      resendApiKey: randomUUID(),
      disableHomepage: true,
    });

    expect(mockStored).toMatchObject({
      googleClientSecret: newer,
      outlookClientSecret: keys.outlookClientSecret,
      resendApiKey: "",
      disableHomepage: true,
    });
  });
});

it("shows a key typed on the page as typed, and a saved key as an empty input that says it is saved", () => {
  expect(keyInputProps(undefined, true, "Enter a key")).toEqual({
    value: "",
    placeholder: "Saved; type a new one to replace it",
  });
  expect(keyInputProps(undefined, false, "Enter a key")).toEqual({
    value: "",
    placeholder: "Enter a key",
  });
  expect(keyInputProps("typed", true, "Enter a key").value).toBe("typed");
  // a reply from a server without this change says nothing about the keys
  expect(savedKeysIn(new Response("{}"))).toBeNull();
});

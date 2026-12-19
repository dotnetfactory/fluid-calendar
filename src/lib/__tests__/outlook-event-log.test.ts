import { Client } from "@microsoft/microsoft-graph-client";
import { randomUUID } from "crypto";

import { createOutlookEvent } from "@/lib/outlook-calendar";

jest.mock("@microsoft/microsoft-graph-client", () => {
  const post = jest.fn(async () => ({ id: "event" }));
  const api = jest.fn(() => ({ post }));
  return { Client: { init: jest.fn(() => ({ api })) } };
});
jest.mock("@/lib/token-manager", () => ({
  TokenManager: {
    getInstance: () => ({
      getTokens: async () => ({
        accessToken: "access",
        refreshToken: "refresh",
        expiresAt: new Date(Date.now() + 3_600_000),
      }),
    }),
  },
}));
jest.mock("@/store/settings", () => ({
  useSettingsStore: { getState: () => ({ user: { timeZone: "UTC" } }) },
}));
jest.mock("@/lib/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

it("sends a description's link to Outlook and prints no event data", async () => {
  const token = randomUUID();
  const post = (Client.init as jest.Mock)().api().post as jest.Mock;
  const consoleLog = jest.spyOn(console, "log").mockImplementation(() => {});
  try {
    await createOutlookEvent("account", "user", "calendar", {
      title: "Sync meeting",
      description: `Join at https://meet.example.com/j/1?pwd=${token}`,
      start: new Date("2026-06-18T14:00:00Z"),
      end: new Date("2026-06-18T15:00:00Z"),
    });

    expect(post.mock.calls[0][0].body.content).toContain(token);
    expect(JSON.stringify(consoleLog.mock.calls)).not.toContain(token);
  } finally {
    consoleLog.mockRestore();
  }
});

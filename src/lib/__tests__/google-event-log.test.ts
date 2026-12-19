import { randomUUID } from "crypto";
import { google } from "googleapis";

import { updateGoogleEvent } from "@/lib/google-calendar";

jest.mock("googleapis", () => {
  const events = { get: jest.fn(), patch: jest.fn() };
  return {
    calendar_v3: {},
    google: { calendar: jest.fn(() => ({ events })) },
  };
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
jest.mock("@/lib/google", () => ({
  createGoogleOAuthClient: jest.fn(async () => ({ setCredentials: jest.fn() })),
}));
jest.mock("@/store/settings", () => ({
  useSettingsStore: { getState: () => ({ user: { timeZone: "UTC" } }) },
}));

const events = (google.calendar as jest.Mock)().events;

const timedEvent = {
  title: "Sync meeting",
  start: new Date("2026-06-18T14:00:00Z"),
  end: new Date("2026-06-18T15:00:00Z"),
};

it("prints no event data when Google rejects an update", async () => {
  const token = randomUUID();
  const description = `Join at https://meet.example.com/j/1?pwd=${token}`;
  const get = events.get as jest.Mock;
  const patch = events.patch as jest.Mock;
  get.mockReset().mockResolvedValue({ data: {} });
  // a client error keeps the request it sent
  patch.mockReset().mockRejectedValue(
    Object.assign(new Error("Bad Request"), {
      status: 400,
      config: { data: { description } },
    })
  );
  const consoleError = jest
    .spyOn(console, "error")
    .mockImplementation(() => {});
  const consoleLog = jest.spyOn(console, "log").mockImplementation(() => {});
  try {
    await expect(
      updateGoogleEvent("acc", "user-1", "cal", "event", {
        ...timedEvent,
        description,
      })
    ).rejects.toThrow("Bad Request");

    expect(patch.mock.calls[0][0].requestBody.description).toBe(description);
    expect(
      JSON.stringify([consoleError.mock.calls, consoleLog.mock.calls])
    ).not.toContain(token);
  } finally {
    consoleError.mockRestore();
    consoleLog.mockRestore();
  }
});

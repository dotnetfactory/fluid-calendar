import { getGoogleCalendarClient } from "@/lib/google-calendar";

const HOUR = 60 * 60 * 1000;
const mockSetCredentials = jest.fn();
const mockRefresh = jest.fn();
let mockExpiresAt: Date;

jest.mock("googleapis", () => ({
  calendar_v3: {},
  google: { calendar: jest.fn(() => ({})) },
}));
jest.mock("@/lib/token-manager", () => ({
  TokenManager: {
    getInstance: () => ({
      getTokens: async () => ({
        accessToken: "stored",
        refreshToken: "refresh",
        expiresAt: mockExpiresAt,
      }),
      refreshGoogleTokens: mockRefresh,
    }),
  },
}));
jest.mock("@/lib/google", () => ({
  createGoogleOAuthClient: async () => ({ setCredentials: mockSetCredentials }),
}));
jest.mock("@/store/settings", () => ({
  useSettingsStore: { getState: () => ({ user: { timeZone: "UTC" } }) },
}));

const stored = { access_token: "stored", refresh_token: "refresh" };

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "log").mockImplementation(() => {});
});

describe("Google Calendar client token", () => {
  it("is refreshed when its stored expiry is more than a day ahead: Google tokens last an hour", async () => {
    mockExpiresAt = new Date(Date.now() + 50 * 365 * 24 * HOUR);
    mockRefresh.mockResolvedValue({
      accessToken: "new",
      refreshToken: "refresh",
      expiresAt: new Date(Date.now() + HOUR),
    });
    await getGoogleCalendarClient("acc", "user-1");
    expect(mockSetCredentials).toHaveBeenCalledWith({
      access_token: "new",
      refresh_token: "refresh",
    });
  });

  it("is sent as stored when that refresh fails", async () => {
    mockExpiresAt = new Date(Date.now() + 50 * 365 * 24 * HOUR);
    mockRefresh.mockResolvedValue(null);
    await getGoogleCalendarClient("acc", "user-1");
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(mockSetCredentials).toHaveBeenCalledWith(stored);
  });

  it("within 5 minutes of expiry still needs a working refresh", async () => {
    mockExpiresAt = new Date(Date.now() + 4 * 60 * 1000);
    mockRefresh.mockResolvedValue(null);
    await expect(getGoogleCalendarClient("acc", "user-1")).rejects.toThrow(
      "Failed to refresh tokens"
    );
  });

  it("is used as stored while it is valid", async () => {
    mockExpiresAt = new Date(Date.now() + 30 * 60 * 1000);
    await getGoogleCalendarClient("acc", "user-1");
    expect(mockRefresh).not.toHaveBeenCalled();
    expect(mockSetCredentials).toHaveBeenCalledWith(stored);
  });
});

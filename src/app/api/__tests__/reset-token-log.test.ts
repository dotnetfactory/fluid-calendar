import { NextRequest } from "next/server";

import { randomUUID } from "crypto";

import { logger } from "@/lib/logger";

import { POST as resetPassword } from "../auth/reset-password/reset/route";

jest.mock("@/lib/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));
let mockReset: unknown = null;
jest.mock("@/lib/prisma", () => ({
  prisma: { passwordReset: { findFirst: async () => mockReset } },
}));

describe("a password reset link that cannot be used", () => {
  afterEach(() => jest.clearAllMocks());

  it.each([
    ["unknown, used or expired", null],
    ["for a user without a password", { id: "reset", user: { accounts: [] } }],
  ])("writes no reset token to the log when it is %s", async (_, reset) => {
    mockReset = reset;
    const token = randomUUID();
    const response = await resetPassword(
      new NextRequest("http://localhost/api/auth/reset-password/reset", {
        method: "POST",
        body: JSON.stringify({ token, password: `${randomUUID()}Aa1` }),
      })
    );

    expect(response.status).toBe(400);
    const logged = JSON.stringify(
      Object.values(logger).flatMap((log) => (log as jest.Mock).mock.calls)
    );
    expect(logged).not.toBe("[]");
    expect(logged).not.toContain(token);
  });
});

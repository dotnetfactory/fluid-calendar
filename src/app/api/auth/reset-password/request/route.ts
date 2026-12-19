import { NextRequest, NextResponse } from "next/server";

import crypto from "crypto";

import { sendPasswordResetEmail } from "@/lib/email/password-reset";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { allowRequest, clientAddress } from "@/lib/rate-limit";

const LOG_SOURCE = "ResetPasswordRequestAPI";
const HOUR = 60 * 60 * 1000;

/**
 * POST /api/auth/reset-password/request
 * Request a password reset token
 */
export async function POST(request: NextRequest) {
  try {
    const { email } = await request.json();

    // A real address is text of at most 254 characters; anything else is refused before it is counted
    if (typeof email !== "string" || !email || email.length > 254) {
      logger.warn("Missing email in password reset request", {}, LOG_SOURCE);
      return NextResponse.json({ error: "Email is required" }, { status: 400 });
    }

    // At most 20 requests an hour from one client and 5 for one address.
    // The address is counted as typed: the account lookup below matches it exactly.
    if (
      !allowRequest(`reset-client:${clientAddress(request)}`, 20, HOUR) ||
      !allowRequest(`reset-email:${email}`, 5, HOUR)
    ) {
      return NextResponse.json(
        { error: "Too many requests. Try again later." },
        { status: 429 }
      );
    }

    // Find the user
    const user = await prisma.user.findUnique({
      where: { email },
      include: {
        accounts: {
          where: {
            provider: "credentials",
          },
        },
      },
    });

    // Don't reveal if the user exists or not
    if (!user || !user.accounts || user.accounts.length === 0) {
      logger.info(
        "Password reset requested for non-existent user",
        { email },
        LOG_SOURCE
      );
      return NextResponse.json({
        message:
          "If an account exists, you will receive a password reset email",
      });
    }

    // Generate a reset token
    const resetToken = crypto.randomBytes(32).toString("hex");
    const resetTokenExpiry = new Date(Date.now() + 3600000); // 1 hour from now

    // Store the reset token
    await prisma.passwordReset.create({
      data: {
        userId: user.id,
        token: resetToken,
        expiresAt: resetTokenExpiry,
      },
    });

    // Send the password reset email
    await sendPasswordResetEmail({
      email: user.email!,
      name: user.name || "there",
      resetToken,
      expirationDate: resetTokenExpiry,
    });

    return NextResponse.json({
      message: "If an account exists, you will receive a password reset email",
    });
  } catch (error) {
    logger.error(
      "Error in password reset request",
      { error: error instanceof Error ? error.message : "Unknown error" },
      LOG_SOURCE
    );

    return NextResponse.json(
      { error: "An error occurred processing your request" },
      { status: 500 }
    );
  }
}

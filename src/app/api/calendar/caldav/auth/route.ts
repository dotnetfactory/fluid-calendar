import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";

import { authenticateRequest } from "@/lib/auth/api-auth";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { redactUrl } from "@/lib/redact-url";

import {
  classifyCalDAVError,
  createCalDAVClient,
  fetchCalDAVCalendars,
  formatAbsoluteUrl,
  handleFastmailPath,
  loginToCalDAVServer,
  normalizeCalDAVServerUrl,
} from "../utils";

const LOG_SOURCE = "CalDAVAuth";

/**
 * API route for authenticating and adding a CalDAV account
 * POST /api/calendar/caldav/auth
 * Body: { serverUrl, username, password, path }
 */
export async function POST(request: NextRequest) {
  try {
    const auth = await authenticateRequest(request, LOG_SOURCE);
    if ("response" in auth) {
      return auth.response;
    }

    const userId = auth.userId;

    const { serverUrl, username, password, path } = await request.json();

    // Validate required fields, as text: a database error on a value of another type prints the whole
    // query, the password included
    if (
      !serverUrl ||
      !username ||
      !password ||
      [serverUrl, username, password, path ?? ""].some(
        (field) => typeof field !== "string"
      )
    ) {
      logger.error(
        "Missing required fields for CalDAV auth",
        { serverUrl: !!serverUrl, username: !!username, password: !!password },
        LOG_SOURCE
      );
      return NextResponse.json(
        { error: "Server URL, username, and password are required" },
        { status: 400 }
      );
    }

    logger.info(
      `Attempting to connect to CalDAV server: ${redactUrl(serverUrl)}`,
      { path: redactUrl(path) || "none", username },
      LOG_SOURCE
    );

    try {
      // Create a DAVClient instance
      const client = createCalDAVClient(serverUrl, username, password);

      // Try to login to verify credentials
      try {
        await loginToCalDAVServer(client, serverUrl, username);
      } catch (loginError) {
        const classified = classifyCalDAVError(loginError);
        logger.error(
          "Failed to login to CalDAV server",
          {
            kind: classified.kind,
            error: classified.details,
            serverUrl: redactUrl(serverUrl),
            username,
          },
          LOG_SOURCE
        );
        return NextResponse.json(
          {
            error: classified.message,
            details: classified.details,
          },
          { status: classified.status }
        );
      }

      // Handle Fastmail-specific path formatting
      const caldavPath = handleFastmailPath(serverUrl, path, username);

      // If path is provided, try to fetch calendars to verify the path
      if (caldavPath) {
        // Build the absolute URL outside the network try so a malformed path
        // (a local construction error) stays a 400 bad-path response and is not
        // misclassified as an upstream connection failure.
        let fullUrl: string;
        try {
          fullUrl = formatAbsoluteUrl(serverUrl, caldavPath);
        } catch (urlError) {
          logger.error(
            "Invalid CalDAV path",
            {
              error:
                urlError instanceof Error ? urlError.message : String(urlError),
              caldavPath: redactUrl(caldavPath),
              serverUrl: redactUrl(serverUrl),
              username,
            },
            LOG_SOURCE
          );
          return NextResponse.json(
            {
              error:
                "Failed to validate the CalDAV path. Please check the path and try again.",
              details:
                urlError instanceof Error ? urlError.message : String(urlError),
            },
            { status: 400 }
          );
        }

        try {
          logger.info(
            `Verifying CalDAV path: ${redactUrl(caldavPath)}`,
            { fullUrl: redactUrl(fullUrl), username },
            LOG_SOURCE
          );

          await fetchCalDAVCalendars(client);
        } catch (pathError) {
          // Path validation runs another CalDAV network call after login; a
          // connection/TLS failure here must be reported as a connection error,
          // not a bad-path error. Non-connection failures keep the 400 path
          // message.
          const classified = classifyCalDAVError(pathError);
          logger.error(
            "Failed to validate CalDAV path",
            {
              kind: classified.kind,
              error: classified.details,
              caldavPath: redactUrl(caldavPath),
              serverUrl: redactUrl(serverUrl),
              username,
            },
            LOG_SOURCE
          );
          if (classified.kind === "connection") {
            return NextResponse.json(
              { error: classified.message, details: classified.details },
              { status: classified.status }
            );
          }
          return NextResponse.json(
            {
              error:
                "Failed to validate the CalDAV path. Please check the path and try again.",
              details: classified.details,
            },
            { status: 400 }
          );
        }
      }

      // Successfully connected, add the account to the database. Canonicalize
      // the stored URL so trivial textual variants of the same server collapse
      // to one value - this URL is part of the account uniqueness key, so it
      // keeps the duplicate guard from being bypassed by e.g. a trailing slash.
      const fullUrl = normalizeCalDAVServerUrl(
        caldavPath ? formatAbsoluteUrl(serverUrl, caldavPath) : serverUrl
      );

      const account = await prisma.connectedAccount.create({
        data: {
          provider: "CALDAV",
          email: username,
          caldavUrl: fullUrl,
          caldavUsername: username,
          accessToken: password, // Store password as access token
          userId, // Associate with the current user
          expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000), // Set expiry to 1 year from now
        },
      });

      logger.info(
        "Successfully added CalDAV account",
        { id: account.id, username },
        LOG_SOURCE
      );

      return NextResponse.json({ success: true, accountId: account.id });
    } catch (error) {
      // A unique-constraint violation here means this exact CalDAV server +
      // username is already connected for this user (a genuine duplicate).
      // Surface a clear conflict instead of a misleading "credentials" error.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        logger.warn(
          "CalDAV server already connected for this user",
          { serverUrl: redactUrl(serverUrl), username },
          LOG_SOURCE
        );
        return NextResponse.json(
          {
            error:
              "This CalDAV server is already connected for this account.",
          },
          { status: 409 }
        );
      }

      logger.error(
        "Error connecting to CalDAV server",
        {
          error: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack || null : null,
          serverUrl: redactUrl(serverUrl),
          username,
        },
        LOG_SOURCE
      );
      return NextResponse.json(
        {
          error:
            "Failed to connect to CalDAV server. Please check your credentials.",
          details: error instanceof Error ? error.message : String(error),
        },
        { status: 500 }
      );
    }
  } catch (error) {
    logger.error(
      "Error in CalDAV auth route",
      {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack || null : null,
      },
      LOG_SOURCE
    );
    return NextResponse.json(
      {
        error: "An unexpected error occurred",
        details: error instanceof Error ? error.message : String(error),
      },
      { status: 500 }
    );
  }
}

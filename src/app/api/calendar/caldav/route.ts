import { NextRequest, NextResponse } from "next/server";

import { formatISO } from "date-fns";

import { authenticateRequest } from "@/lib/auth/api-auth";
import { CalDAVCalendarService } from "@/lib/caldav-calendar";
import { newDate } from "@/lib/date-utils";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { redactUrl } from "@/lib/redact-url";

import {
  classifyCalDAVError,
  createCalDAVClient,
  fetchCalDAVCalendars,
  loginToCalDAVServer,
} from "./utils";

const LOG_SOURCE = "CalDAVCalendar";

/**
 * API route for adding a selected CalDAV calendar
 * POST /api/calendar/caldav
 * Body: { accountId, calendarUrl, name, color }
 */
export async function POST(request: NextRequest) {
  try {
    const auth = await authenticateRequest(request, LOG_SOURCE);
    if ("response" in auth) {
      return auth.response;
    }

    const userId = auth.userId;

    const json = await request.json();
    const { accountId, calendarId } = json;

    // Validate required fields
    if (!accountId) {
      logger.error(
        "Missing required fields for adding CalDAV calendar",
        { accountId: !!accountId },
        LOG_SOURCE
      );
      return NextResponse.json(
        { error: "Account ID and calendar URL are required" },
        { status: 400 }
      );
    }

    // Get the account from the database and ensure it belongs to the current user
    const account = await prisma.connectedAccount.findUnique({
      where: {
        id: accountId,
        userId,
      },
    });

    if (!account) {
      logger.error(`Account not found: ${accountId}`, {}, LOG_SOURCE);
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    if (account.provider !== "CALDAV") {
      logger.error(
        `Account is not a CalDAV account: ${accountId}`,
        { type: account.provider },
        LOG_SOURCE
      );
      return NextResponse.json(
        { error: "Account is not a CalDAV account" },
        { status: 400 }
      );
    }

    // Ensure we have the required CalDAV fields
    if (!account.caldavUrl || !account.caldavUsername || !account.accessToken) {
      logger.error(
        `Missing required CalDAV fields for account: ${accountId}`,
        {
          hasUrl: !!account.caldavUrl,
          hasUsername: !!account.caldavUsername,
          hasPassword: !!account.accessToken,
        },
        LOG_SOURCE
      );
      return NextResponse.json(
        { error: "Account is missing required CalDAV fields" },
        { status: 400 }
      );
    }

    logger.info(
      `Adding CalDAV calendar for account: ${accountId}`,
      { caldavUrl: redactUrl(account.caldavUrl) },
      LOG_SOURCE
    );

    try {
      // Create a CalDAV client
      const client = createCalDAVClient(
        account.caldavUrl,
        account.caldavUsername,
        account.accessToken
      );

      // Login to the CalDAV server
      try {
        await loginToCalDAVServer(
          client,
          account.caldavUrl,
          account.caldavUsername
        );
      } catch (loginError) {
        const classified = classifyCalDAVError(loginError);
        logger.error(
          `Failed to login to CalDAV server for account: ${accountId}`,
          {
            kind: classified.kind,
            error: classified.details,
            url: redactUrl(account.caldavUrl),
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

      // Fetch calendars to verify the calendar URL exists. A connection/TLS
      // failure can occur here (after login succeeds); classify it so the user
      // gets the connection message rather than a generic 500. Scoped to the
      // CalDAV call only so a later DB error is not mistaken for one.
      let calendars;
      try {
        calendars = await fetchCalDAVCalendars(client);
      } catch (fetchError) {
        const classified = classifyCalDAVError(fetchError);
        if (classified.kind === "connection") {
          logger.error(
            `Failed to fetch CalDAV calendars for account: ${accountId}`,
            { kind: classified.kind, error: classified.details },
            LOG_SOURCE
          );
          return NextResponse.json(
            { error: classified.message, details: classified.details },
            { status: classified.status }
          );
        }
        throw fetchError;
      }

      const calendar = calendars.find((cal) => cal.url === calendarId);
      if (!calendar) {
        logger.error(
          `Calendar not found: ${redactUrl(calendarId)}`,
          { accountId },
          LOG_SOURCE
        );
        return NextResponse.json(
          { error: "Calendar not found on the CalDAV server" },
          { status: 404 }
        );
      }

      // Scope the existing-feed lookup to this account. CalDAV calendar
      // URLs/hrefs are account-local server data, so two CalDAV accounts can
      // return the same calendar URL; without the accountId filter, adding a
      // calendar for the second account would return the first account's feed
      // instead of creating one under the selected account (see #145).
      const existingCalendar = await prisma.calendarFeed.findFirst({
        where: {
          type: "CALDAV",
          url: calendarId,
          accountId,
          userId,
        },
      });

      if (existingCalendar) {
        logger.info(
          `Calendar already exists: ${redactUrl(calendarId)}`,
          { accountId },
          LOG_SOURCE
        );
        return NextResponse.json({
          success: true,
          calendar: {
            id: existingCalendar.id,
            name: existingCalendar.name,
            color: existingCalendar.color,
            url: existingCalendar.url,
          },
        });
      }
      // Add the calendar to the database
      let calendarColor = calendar.calendarColor || "#4285F4";
      if (typeof calendarColor !== "string") {
        calendarColor = "#4285F4";
      }
      let calendarName = calendar.displayName || "Unnamed Calendar";
      if (typeof calendarName !== "string") {
        calendarName = "Unnamed Calendar";
      }
      const newCalendar = await prisma.calendarFeed.create({
        data: {
          name: calendarName,
          color: calendarColor,
          type: "CALDAV",
          url: calendarId,
          accountId,
          userId,
          enabled: true,
          lastSync: formatISO(new Date()),
          syncToken: calendar.syncToken ? String(calendar.syncToken) : null,
        },
      });

      logger.info(
        `Successfully added CalDAV calendar: ${newCalendar.id}`,
        { name: newCalendar.name, accountId },
        LOG_SOURCE
      );

      // Perform initial sync of events
      try {
        logger.info(
          `Performing initial sync of CalDAV calendar: ${newCalendar.id}`,
          { calendarId: redactUrl(calendarId) },
          LOG_SOURCE
        );

        const caldavService = new CalDAVCalendarService(account);
        await caldavService.syncCalendar(newCalendar.id, calendarId, userId);

        // Update the last sync time
        await prisma.calendarFeed.update({
          where: { id: newCalendar.id, userId },
          data: {
            lastSync: newDate(),
          },
        });

        logger.info(
          `Initial sync completed for CalDAV calendar: ${newCalendar.id}`,
          { calendarId: redactUrl(calendarId) },
          LOG_SOURCE
        );
      } catch (syncError) {
        logger.error(
          `Failed to perform initial sync of CalDAV calendar: ${newCalendar.id}`,
          {
            error:
              syncError instanceof Error
                ? syncError.message
                : String(syncError),
            calendarId: redactUrl(calendarId),
          },
          LOG_SOURCE
        );
        // Don't return an error here, as we've already created the calendar
      }

      return NextResponse.json({
        success: true,
        calendar: {
          id: newCalendar.id,
          name: newCalendar.name,
          color: newCalendar.color,
          url: newCalendar.url,
        },
      });
    } catch (error) {
      logger.error(
        `Error adding CalDAV calendar for account: ${accountId}`,
        {
          error: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack || null : null,
          calendarId: redactUrl(calendarId),
        },
        LOG_SOURCE
      );
      return NextResponse.json(
        {
          error: "Failed to add CalDAV calendar",
          details: error instanceof Error ? error.message : String(error),
        },
        { status: 500 }
      );
    }
  } catch (error) {
    logger.error(
      "Error in CalDAV calendar route",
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

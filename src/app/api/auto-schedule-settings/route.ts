import { NextRequest, NextResponse } from "next/server";

import { Prisma } from "@prisma/client";

import { authenticateRequest } from "@/lib/auth/api-auth";
import { logger } from "@/lib/logger";
import { plainColumns } from "@/lib/plain-columns";
import { prisma } from "@/lib/prisma";
import { removeAllTaskBlocks } from "@/lib/task-block-push";

const LOG_SOURCE = "AutoScheduleSettingsAPI";

export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateRequest(request, LOG_SOURCE);
    if ("response" in auth) {
      return auth.response;
    }

    const userId = auth.userId;

    // Get the auto schedule settings or create default ones if they don't exist
    const settings = await prisma.autoScheduleSettings.upsert({
      where: { userId },
      update: {},
      create: {
        userId,
        workDays: JSON.stringify([1, 2, 3, 4, 5]), // Monday to Friday
        workHourStart: 9, // 9 AM
        workHourEnd: 17, // 5 PM
      },
    });

    return NextResponse.json(settings);
  } catch (error) {
    logger.error(
      "Failed to fetch auto schedule settings",
      { error: error instanceof Error ? error.message : "Unknown error" },
      LOG_SOURCE
    );
    return NextResponse.json(
      { error: "Failed to fetch auto schedule settings" },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const auth = await authenticateRequest(request, LOG_SOURCE);
    if ("response" in auth) {
      return auth.response;
    }

    const userId = auth.userId;

    const updates = plainColumns(
      await request.json(),
      Prisma.AutoScheduleSettingsScalarFieldEnum
    );

    // Load existing settings to detect push disable transition
    const existingSettings = await prisma.autoScheduleSettings.findUnique({
      where: { userId },
    });

    const settings = await prisma.autoScheduleSettings.upsert({
      where: { userId },
      update: updates,
      create: {
        userId,
        workDays: JSON.stringify([1, 2, 3, 4, 5]), // Monday to Friday
        workHourStart: 9, // 9 AM
        workHourEnd: 17, // 5 PM
        ...updates,
      },
    });

    // If push transitions from enabled to disabled, remove all pushed events
    if (
      existingSettings?.pushTasksToCalendar === true &&
      updates.pushTasksToCalendar === false
    ) {
      logger.info(
        `Push disabled; removing all task blocks for user`,
        { userId },
        LOG_SOURCE
      );
      removeAllTaskBlocks(userId).catch((error) => {
        logger.error(
          `Failed to remove task blocks on push disable`,
          {
            userId,
            error: error instanceof Error ? error.message : String(error),
          },
          LOG_SOURCE
        );
      });
    }

    return NextResponse.json(settings);
  } catch (error) {
    logger.error(
      "Failed to update auto schedule settings",
      { error: error instanceof Error ? error.message : "Unknown error" },
      LOG_SOURCE
    );
    return NextResponse.json(
      { error: "Failed to update auto schedule settings" },
      { status: 500 }
    );
  }
}

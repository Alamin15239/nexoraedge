/* Shared deployment-logging context for deploy-pipeline.ts and remote-build.ts.
   Remote-build logging never sleeps: it runs inside status-endpoint polls. */

import type { PrismaClient } from "@prisma/client";

export interface RemoteCtx {
  db: PrismaClient;
  deploymentId: string;
}

export async function deployLog(
  ctx: RemoteCtx,
  level: "info" | "warn" | "error" | "step" | "debug",
  message: string
): Promise<void> {
  await ctx.db.deploymentLog.create({
    data: { deploymentId: ctx.deploymentId, level, message: message.slice(0, 500) },
  });
}

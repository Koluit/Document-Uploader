import { eq } from "drizzle-orm";
import { appSettings } from "@shared/schema";
import { recordAudit, type Actor } from "./audit";
import type { Database } from "./db";

/** Off until an admin turns it on, so a new copy can be published before two-step is set up. */
export async function isMfaRequired(db: Database): Promise<boolean> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.id, 1));
  return row?.requireMfa ?? false;
}

export async function setMfaRequired(db: Database, actor: Actor, requireMfa: boolean) {
  await db.transaction(async (tx) => {
    await tx.insert(appSettings).values({ id: 1, requireMfa })
      .onConflictDoUpdate({ target: appSettings.id, set: { requireMfa } });
    await recordAudit(tx, actor, "settings.mfa_changed", "success", { requireMfa });
  });
}

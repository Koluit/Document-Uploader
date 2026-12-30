import { and, desc, eq, lt } from "drizzle-orm";
import { auditEvents, type AuditEntry } from "@shared/schema";
import type { Database } from "./db";

export interface Actor {
  id: string;
  email: string | null;
}

export type Executor = Pick<Database, "insert" | "update" | "select" | "delete" | "execute">;

/** Details must never include secrets, tokens, document content or raw response bodies. */
export async function recordAudit(
  db: Executor,
  actor: Actor,
  action: string,
  outcome: string,
  details: Record<string, unknown> = {},
): Promise<number> {
  const [row] = await db.insert(auditEvents)
    .values({ actorId: actor.id, actorEmail: actor.email, action, outcome, details })
    .returning({ id: auditEvents.id });
  return row.id;
}

export async function finishAudit(db: Executor, id: number, outcome: string, details: Record<string, unknown>) {
  await db.update(auditEvents).set({ outcome, details }).where(eq(auditEvents.id, id));
}

export async function listAudit(db: Executor, options: { before?: number; action?: string; limit: number }): Promise<AuditEntry[]> {
  const rows = await db.select().from(auditEvents)
    .where(and(
      options.before ? lt(auditEvents.id, options.before) : undefined,
      options.action ? eq(auditEvents.action, options.action) : undefined,
    ))
    .orderBy(desc(auditEvents.id))
    .limit(options.limit);
  return rows.map((row) => ({
    id: row.id,
    at: row.at.toISOString(),
    actor: row.actorEmail || row.actorId,
    action: row.action,
    outcome: row.outcome,
    details: row.details,
  }));
}

import { asc, eq, sql } from "drizzle-orm";
import { appUsers, type CurrentUser, type ManagedUser, type UserRole } from "@shared/schema";
import { recordAudit, type Actor } from "./audit";
import type { Database } from "./db";
import { HttpError } from "./errors";

export interface Identity {
  /** Verified primary email, or null. */
  email: string | null;
  /** Every email address the identity provider reports as verified. */
  verifiedEmails: string[];
}

export type LookupIdentity = (userId: string) => Promise<Identity>;

// Serialises role changes and first-admin setup across server instances.
const roleLock = sql`select pg_advisory_xact_lock(727001)`;

/**
 * Returns the local record for a signed-in user, creating it with no access.
 * The configured address becomes admin only while no admin exists at all.
 */
export async function resolveUser(
  db: Database,
  userId: string,
  lookupIdentity: LookupIdentity,
  initialAdminEmail: string | undefined,
): Promise<CurrentUser> {
  let [user] = await db.select().from(appUsers).where(eq(appUsers.id, userId));
  const adminEmail = initialAdminEmail?.trim().toLowerCase();
  const couldBootstrap = !!adminEmail && !user?.role && !(await hasAdmin(db));

  if (user && !couldBootstrap && user.email) return user;

  const identity = await lookupIdentity(userId);
  if (!user) {
    await db.insert(appUsers).values({ id: userId, email: identity.email }).onConflictDoNothing();
  } else if (identity.email !== user.email) {
    await db.update(appUsers).set({ email: identity.email }).where(eq(appUsers.id, userId));
  }

  if (couldBootstrap && identity.verifiedEmails.some((email) => email.toLowerCase() === adminEmail)) {
    await db.transaction(async (tx) => {
      await tx.execute(roleLock);
      if (await hasAdmin(tx)) return;
      await tx.update(appUsers).set({ role: "admin" }).where(eq(appUsers.id, userId));
      await recordAudit(tx, { id: userId, email: identity.email }, "access.first_admin", "success", {
        user: identity.email, role: "admin",
      });
    });
  }

  [user] = await db.select().from(appUsers).where(eq(appUsers.id, userId));
  return user;
}

async function hasAdmin(db: Pick<Database, "select">) {
  const rows = await db.select({ id: appUsers.id }).from(appUsers).where(eq(appUsers.role, "admin")).limit(1);
  return rows.length > 0;
}

export async function listUsers(db: Database): Promise<ManagedUser[]> {
  const rows = await db.select().from(appUsers).orderBy(asc(appUsers.createdAt));
  return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
}

export async function setUserRole(db: Database, actor: Actor, userId: string, role: UserRole | null) {
  await db.transaction(async (tx) => {
    await tx.execute(roleLock);
    // Re-check inside the lock: the actor may have been demoted by a concurrent request.
    const [acting] = await tx.select().from(appUsers).where(eq(appUsers.id, actor.id));
    if (acting?.role !== "admin") throw new HttpError(403, "Admin access is required.");

    const [target] = await tx.select().from(appUsers).where(eq(appUsers.id, userId));
    if (!target) throw new HttpError(404, "User not found.");
    if (target.role === role) return;
    if (role && !target.email) {
      throw new HttpError(409, "This person does not have a verified email address yet.");
    }
    if (target.role === "admin") {
      const admins = await tx.select({ id: appUsers.id }).from(appUsers).where(eq(appUsers.role, "admin"));
      if (admins.length <= 1) throw new HttpError(409, "The last admin cannot be removed. Make someone else an admin first.");
    }
    await tx.update(appUsers).set({ role }).where(eq(appUsers.id, userId));
    await recordAudit(tx, actor, "access.changed", "success", {
      user: target.email || target.id, from: target.role ?? "none", to: role ?? "none",
    });
  });
}

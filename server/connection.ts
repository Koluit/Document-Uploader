import { and, eq, sql } from "drizzle-orm";
import { workdayConnection, type ConnectionInput, type ConnectionView, type WorkdayAuthType } from "@shared/schema";
import { recordAudit, type Actor } from "./audit";
import { decryptSecret, encryptSecret, loadKeyring, SecretStorageError, type EncryptedSecret } from "./crypto";
import type { Database } from "./db";
import { HttpError } from "./errors";
import { normalizeTenantUrl, type WorkdayConnection } from "./workday";

type Row = typeof workdayConnection.$inferSelect;

/** Fields a stored secret is bound to. Changing any of them requires the secret again. */
function secretContext(row: Pick<Row, "authType" | "tenantUrl" | "tenantName" | "username" | "clientId">): string {
  return JSON.stringify([row.authType, row.tenantUrl, row.tenantName, row.username, row.clientId]);
}

function encryptedPart(row: Row): EncryptedSecret | null {
  const { secretCiphertext, secretIv, secretTag, keyVersion } = row;
  return secretCiphertext && secretIv && secretTag && keyVersion
    ? { secretCiphertext, secretIv, secretTag, keyVersion }
    : null;
}

export class ConnectionStore {
  constructor(private db: Database, private getKey: () => string | undefined, private allowLocalhost: boolean) {}

  private async row(): Promise<Row | undefined> {
    const [row] = await this.db.select().from(workdayConnection).where(eq(workdayConnection.id, 1));
    return row;
  }

  /** Decrypts the secrets, moving it to the newest key if needed. Throws if it cannot. */
  private async decrypt(row: Row, secret: EncryptedSecret, actor: Actor): Promise<string> {
    const keyring = loadKeyring(this.getKey());
    const plaintext = decryptSecret(keyring, secret, secretContext(row));
    if (secret.keyVersion !== keyring.primary) {
      await this.db.transaction(async (tx) => {
        // Matching the old ciphertext avoids overwriting a secret replaced in the meantime.
        const updated = await tx.update(workdayConnection)
          .set(encryptSecret(keyring, plaintext, secretContext(row)))
          .where(and(eq(workdayConnection.id, 1), eq(workdayConnection.secretCiphertext, secret.secretCiphertext)))
          .returning({ id: workdayConnection.id });
        if (updated.length) {
          await recordAudit(tx, actor, "connection.key_rotated", "success", {
            from: secret.keyVersion, to: keyring.primary,
          });
        }
      });
    }
    return plaintext;
  }

  /** The encrypted value holds the password / client secret and, for OAuth, the refresh token. */
  private async decryptFields(row: Row, secret: EncryptedSecret, actor: Actor) {
    return JSON.parse(await this.decrypt(row, secret, actor)) as { secret: string; refreshToken?: string };
  }

  async view(actor: Actor): Promise<ConnectionView | null> {
    const row = await this.row();
    if (!row) return null;
    const secret = encryptedPart(row);
    let secretProblem: string | null = null;
    if (secret) {
      try {
        await this.decrypt(row, secret, actor);
      } catch (error) {
        if (!(error instanceof SecretStorageError)) throw error;
        secretProblem = error.message;
      }
    }
    return {
      authType: row.authType,
      tenantUrl: row.tenantUrl,
      tenantName: row.tenantName,
      apiVersion: row.apiVersion,
      username: row.username,
      clientId: row.clientId,
      secretSet: !!secret,
      secretProblem,
      updatedAt: row.updatedAt.toISOString(),
      updatedBy: row.updatedBy,
    };
  }

  async isConfigured(): Promise<boolean> {
    const row = await this.row();
    return !!row && !!encryptedPart(row);
  }

  /** The connection used for outbound requests, including the decrypted secret. */
  async load(actor: Actor): Promise<WorkdayConnection> {
    const row = await this.row();
    const secret = row && encryptedPart(row);
    if (!row || !secret) {
      throw new HttpError(409, "The Workday connection is not set up. An admin needs to save it first.");
    }
    return {
      authType: row.authType,
      // Re-validated so a value edited directly in the database cannot redirect the secret.
      tenantUrl: normalizeTenantUrl(row.tenantUrl, this.allowLocalhost),
      tenantName: row.tenantName,
      apiVersion: row.apiVersion,
      username: row.username,
      clientId: row.clientId,
      ...await this.decryptFields(row, secret, actor),
    };
  }

  async save(actor: Actor, input: ConnectionInput): Promise<void> {
    const next = {
      authType: input.authType as WorkdayAuthType,
      tenantUrl: normalizeTenantUrl(input.tenantUrl, this.allowLocalhost),
      tenantName: input.tenantName,
      apiVersion: input.apiVersion,
      username: input.authType === "basic" ? input.username : "",
      clientId: input.authType === "oauth" ? input.clientId : "",
    };

    await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(727002)`);
      const [current] = await tx.select().from(workdayConnection).where(eq(workdayConnection.id, 1));
      const identityChanged = !current || secretContext(current) !== secretContext(next);

      const oauth = next.authType === "oauth";
      const replaced = {
        secret: input.secret,
        refreshToken: oauth ? input.refreshToken : undefined,
      };
      const reusable = current && !identityChanged ? encryptedPart(current) : null;
      let secretFields: Partial<EncryptedSecret> = {};
      if (replaced.secret !== undefined || replaced.refreshToken !== undefined || !reusable) {
        // Replacing one of the two OAuth secrets keeps the other, if it can still be read.
        let stored: { secret?: string; refreshToken?: string } = {};
        if (reusable && oauth && (replaced.secret === undefined || replaced.refreshToken === undefined)) {
          stored = await this.decryptFields(current!, reusable, actor);
        }
        const secret = replaced.secret ?? stored.secret;
        const refreshToken = oauth ? replaced.refreshToken ?? stored.refreshToken : undefined;
        if (!secret || (oauth && !refreshToken)) {
          throw new HttpError(400, oauth
            ? "Enter the client secret and refresh token again. Both are required when the tenant URL, tenant name, authentication method or client ID changes."
            : "Enter the password again. It is required when the tenant URL, tenant name, authentication method or username changes.");
        }
        secretFields = encryptSecret(loadKeyring(this.getKey()), JSON.stringify({ secret, refreshToken }), secretContext(next));
      }

      const values = { ...next, ...secretFields, updatedAt: new Date(), updatedBy: actor.email || actor.id };
      await tx.insert(workdayConnection).values({ id: 1, ...values })
        .onConflictDoUpdate({ target: workdayConnection.id, set: values });

      const changed = (Object.keys(next) as (keyof typeof next)[]).filter((field) => current?.[field] !== next[field]);
      await recordAudit(tx, actor, "connection.saved", "success", {
        ...next,
        changed,
        secretReplaced: replaced.secret !== undefined,
        refreshTokenReplaced: replaced.refreshToken !== undefined,
      });
    });
  }

  async deleteSecret(actor: Actor): Promise<void> {
    await this.db.transaction(async (tx) => {
      const updated = await tx.update(workdayConnection)
        .set({
          secretCiphertext: null, secretIv: null, secretTag: null, keyVersion: null,
          updatedAt: new Date(), updatedBy: actor.email || actor.id,
        })
        .where(eq(workdayConnection.id, 1))
        .returning({ id: workdayConnection.id });
      if (updated.length) await recordAudit(tx, actor, "connection.secret_deleted", "success");
    });
  }
}

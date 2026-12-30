import { asc, sql } from "drizzle-orm";
import { documentCategories, DEFAULT_CATEGORIES, type CategoryMapping } from "@shared/schema";
import { recordAudit, type Actor } from "./audit";
import type { Database } from "./db";

export async function getCategories(db: Database): Promise<{ categories: CategoryMapping[]; isCustom: boolean }> {
  const rows = await db.select().from(documentCategories).orderBy(asc(documentCategories.position));
  if (!rows.length) return { categories: DEFAULT_CATEGORIES, isCustom: false };
  return {
    isCustom: true,
    categories: rows.map((row) => ({
      name: row.name,
      id: row.categoryId,
      idType: row.idType,
      description: row.description,
      inactive: row.inactive,
      usage: row.usage,
    })),
  };
}

/** Replaces the shared list; an empty list restores the defaults. */
export async function replaceCategories(db: Database, actor: Actor, categories: Required<CategoryMapping>[]) {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(727003)`);
    await tx.delete(documentCategories);
    for (let start = 0; start < categories.length; start += 500) {
      await tx.insert(documentCategories).values(
        categories.slice(start, start + 500).map(({ id, ...category }, i) => ({
          ...category, categoryId: id, position: start + i,
        })),
      );
    }
    await recordAudit(tx, actor, categories.length ? "categories.updated" : "categories.reset", "success", {
      count: categories.length,
    });
  });
}

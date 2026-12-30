import type { CategoryMapping } from "@shared/schema";

/** Deletes credentials and the upload log that earlier versions kept in this browser. */
export function removeLegacyBrowserData() {
  try {
    localStorage.removeItem("workday-uploader-admin-config");
    localStorage.removeItem("workday-uploader-log");
  } catch {}
}

export function buildEndpointUrl(config: { tenantUrl: string; tenantName: string; apiVersion: string }): string {
  if (!config.tenantUrl || !config.tenantName) return "";
  return `${config.tenantUrl.replace(/\/$/, "")}/ccx/service/${config.tenantName}/Staffing/${config.apiVersion}`;
}

export function getActiveCategories(categories: CategoryMapping[]): CategoryMapping[] {
  return categories.filter((c) => !c.inactive);
}

function deduplicateCategories(categories: CategoryMapping[]): CategoryMapping[] {
  const seen = new Set<string>();
  return categories.filter((c) => {
    if (seen.has(c.id)) return false;
    seen.add(c.id);
    return true;
  });
}

export const MAX_CATEGORY_FILE_BYTES = 5 * 1024 * 1024;
const PARSE_TIMEOUT_MS = 10_000;

/** Parses in a worker, so that a hostile file can be abandoned without freezing the page. */
export async function readCategoryFile(file: File): Promise<CategoryMapping[]> {
  // Checked before any of the file is read into memory.
  if (file.size > MAX_CATEGORY_FILE_BYTES) {
    throw new Error("The file is larger than 5 MB. Keep only the category columns and try again.");
  }
  const data = await file.arrayBuffer();
  const worker = new Worker(new URL("./category-file.worker.ts", import.meta.url), { type: "module" });
  let timer: number | undefined;
  try {
    return await new Promise<CategoryMapping[]>((resolve, reject) => {
      timer = window.setTimeout(
        () => reject(new Error("The file took too long to read. Save it as CSV and try again.")),
        PARSE_TIMEOUT_MS,
      );
      worker.onmessage = (event: MessageEvent<{ categories?: CategoryMapping[]; error?: string }>) => {
        if (event.data.categories) resolve(event.data.categories);
        else reject(new Error(event.data.error));
      };
      worker.onerror = () => reject(new Error("The file could not be read."));
      worker.postMessage({ data, filename: file.name }, [data]);
    });
  } finally {
    window.clearTimeout(timer);
    worker.terminate();
  }
}

// Workday is authoritative for names and ID types. Description, inactive and usage are not
// returned by Workday, so they are kept for IDs that already exist here.
function nameFromId(id: string): string {
  return id.replace(/_+/g, " ").trim().toLowerCase().replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function syncCategories(existing: CategoryMapping[], incoming: CategoryMapping[], mode: "replace" | "append"): CategoryMapping[] {
  const fromWorkday = new Map(deduplicateCategories(incoming).map((c) => [c.id, c]));
  const current = new Map(existing.map((c) => [c.id, c]));
  if (mode === "replace") {
    return Array.from(fromWorkday.values()).map((c) => {
      const local = current.get(c.id);
      return local
        ? { ...local, name: c.name || local.name, idType: c.idType }
        : { ...c, name: c.name || nameFromId(c.id) };
    });
  }
  const updated = existing.map((c) => {
    const match = fromWorkday.get(c.id);
    return match ? { ...c, idType: match.idType } : c;
  });
  const added = Array.from(fromWorkday.values()).map((c) => ({ ...c, name: c.name || nameFromId(c.id) }));
  return deduplicateCategories([...updated, ...added]);
}

export function mergeCategories(existing: CategoryMapping[], incoming: CategoryMapping[], mode: "replace" | "append"): CategoryMapping[] {
  if (mode === "replace") {
    return deduplicateCategories(incoming);
  }
  const combined = [...existing, ...incoming];
  return deduplicateCategories(combined);
}

export function buildCategoryLookup(categories: CategoryMapping[]): Record<string, string> {
  const lookup: Record<string, string> = {};
  categories.forEach((c) => { lookup[c.id] = c.name; });
  return lookup;
}

export function buildCategoryIdTypeLookup(categories: CategoryMapping[]): Record<string, string> {
  const lookup: Record<string, string> = {};
  categories.forEach((c) => { lookup[c.id] = c.idType || "Document_Category_ID"; });
  return lookup;
}

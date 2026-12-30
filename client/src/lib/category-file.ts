// Parsing of admin-selected category files. Runs inside category-file.worker.ts, because a
// hostile file can keep a parser busy however small it is.
import type { CategoryMapping } from "@shared/schema";
import * as XLSX from "xlsx";

export const MAX_EXPANDED_BYTES = 50 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 1000;
export const MAX_SHEET_ROWS = 20_000;
export const MAX_COLUMNS = 100;
/** Matches the most the server will save. */
export const MAX_CATEGORIES = 5000;

/** A problem with the file, worded for the person who selected it. */
export class CategoryFileError extends Error {}

const tooManyRows = () => new CategoryFileError(
  `The file has more than ${MAX_SHEET_ROWS.toLocaleString("en-US")} rows. Delete unused rows and save it again.`,
);

const unreadableZip = () => new CategoryFileError("The workbook could not be read safely. Open it in Excel and save it again.");

/** True if a ZIP extra field holds ZIP64 sizes, which would override the sizes checked here. */
function hasZip64Sizes(view: DataView, start: number, length: number): boolean {
  for (let at = start; at <= start + length - 4; at += 4 + view.getUint16(at + 2, true)) {
    if (view.getUint16(at, true) === 1) return true;
  }
  return false;
}

/**
 * Excel files are ZIP archives that the spreadsheet library unpacks whole. It sizes each
 * output buffer from the entry's local header, and grows without limit if that says zero.
 * So bound the declared total, and make each local header agree with what was counted.
 * Walks the archive the same way the library does.
 */
function checkZipExpansion(data: ArrayBuffer) {
  const view = new DataView(data);
  if (data.byteLength < 4 || view.getUint16(0) !== 0x504b) return;

  let end = data.byteLength - 4;
  while (end >= 0 && view.getUint32(end) !== 0x504b0506) end--;
  if (end < 0) throw unreadableZip();

  const count = view.getUint16(end + 8, true);
  if (count > MAX_ZIP_ENTRIES) throw unreadableZip();
  let at = view.getUint32(end + 16, true);
  let total = 0;
  const offsets: number[] = [];

  for (let i = 0; i < count; i++) {
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const offset = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(data, at + 46, nameLength));

    total += size;
    if (total > MAX_EXPANDED_BYTES) {
      throw new CategoryFileError("The workbook is too large once unpacked. Keep only the category sheet and try again.");
    }
    // Archives inside the archive (Apple Numbers) would be unpacked without these checks.
    if (/\.(zip|iwa)$/i.test(name)) throw unreadableZip();

    const flags = view.getUint16(offset + 6, true);
    const method = view.getUint16(offset + 8, true);
    const localSize = view.getUint32(offset + 22, true);
    const localNameLength = view.getUint16(offset + 26, true);
    const localExtraLength = view.getUint16(offset + 28, true);
    if (
      hasZip64Sizes(view, at + 46 + nameLength, extraLength) ||
      hasZip64Sizes(view, offset + 30 + localNameLength, localExtraLength)
    ) throw unreadableZip();

    if (method === 8 && size === 0) {
      const start = offset + 30 + localNameLength + localExtraLength;
      const isEmptyStream = view.getUint8(start) === 3 && (view.getUint8(start + 1) & 3) === 0;
      if (!isEmptyStream) throw unreadableZip();
    }
    // Streamed archives leave the local size blank and record it after the data instead.
    if (flags & 8) view.setUint32(offset + 22, size, true);
    else if (localSize !== size) throw unreadableZip();

    offsets.push(offset);
    at += 46 + nameLength + extraLength + commentLength;
  }

  // Overlapping headers could undo the size written above.
  offsets.sort((a, b) => a - b);
  if (offsets.some((offset, i) => i > 0 && offset - offsets[i - 1] < 30)) throw unreadableZip();
}

function normalizeColumnName(col: string): string {
  return col.toLowerCase().replace(/[^a-z]/g, "");
}

function matchColumn(normalized: string, candidates: string[]): boolean {
  return candidates.some((c) => normalized === c || normalized.includes(c));
}

interface ColumnIndices {
  name: number;
  id: number;
  idType: number;
  description: number;
  inactive: number;
  usage: number;
}

function detectColumns(headers: string[]): ColumnIndices | null {
  const normalized = headers.map(normalizeColumnName);
  let nameIdx = -1, idIdx = -1, idTypeIdx = -1, descIdx = -1, inactiveIdx = -1, usageIdx = -1;

  for (let i = 0; i < normalized.length; i++) {
    const n = normalized[i];
    if (nameIdx === -1 && matchColumn(n, ["documentcategoryname", "categoryname", "name", "category", "documentcategory"])) {
      nameIdx = i;
    } else if (idTypeIdx === -1 && matchColumn(n, ["idtype", "categoryidtype", "documentcategoryidtype", "typeid", "referenceidtype"])) {
      idTypeIdx = i;
    } else if (idIdx === -1 && matchColumn(n, ["id", "categoryid", "documentcategoryid", "workdayid"])) {
      idIdx = i;
    } else if (descIdx === -1 && matchColumn(n, ["description", "desc"])) {
      descIdx = i;
    } else if (inactiveIdx === -1 && matchColumn(n, ["inactive", "disabled", "active"])) {
      inactiveIdx = i;
    } else if (usageIdx === -1 && matchColumn(n, ["usage", "use", "usedfor"])) {
      usageIdx = i;
    }
  }

  if (nameIdx === -1 || idIdx === -1) return null;
  return { name: nameIdx, id: idIdx, idType: idTypeIdx, description: descIdx, inactive: inactiveIdx, usage: usageIdx };
}

function parseInactiveValue(val: any): boolean {
  if (val === undefined || val === null || val === "") return false;
  const s = String(val).toLowerCase().trim();
  return s === "true" || s === "yes" || s === "1" || s === "x" || s === "inactive";
}

const VALID_ID_TYPES = ["Document_Category_ID", "Document_Category__Workday_Owned__ID", "WID"];

function parseIdType(val: any): CategoryMapping["idType"] {
  if (val === undefined || val === null || val === "") return "Document_Category_ID";
  const s = String(val).trim();
  if (VALID_ID_TYPES.includes(s)) return s as CategoryMapping["idType"];
  const lower = s.toLowerCase().replace(/[^a-z]/g, "");
  if (lower.includes("workdayowned") || lower.includes("wdowned")) return "Document_Category__Workday_Owned__ID";
  if (lower === "wid") return "WID";
  return "Document_Category_ID";
}

function rowToCategory(row: any[], cols: ColumnIndices): CategoryMapping | null {
  const name = row[cols.name] != null ? String(row[cols.name]).trim() : "";
  const id = row[cols.id] != null ? String(row[cols.id]).trim() : "";
  if (!name || !id) return null;

  return {
    name,
    id,
    idType: cols.idType >= 0 ? parseIdType(row[cols.idType]) : "Document_Category_ID",
    description: cols.description >= 0 && row[cols.description] != null ? String(row[cols.description]).trim() : "",
    inactive: cols.inactive >= 0 ? parseInactiveValue(row[cols.inactive]) : false,
    usage: cols.usage >= 0 && row[cols.usage] != null ? String(row[cols.usage]).trim() : "",
  };
}

function deduplicateCategories(categories: CategoryMapping[]): CategoryMapping[] {
  const seen = new Set<string>();
  return categories.filter((c) => {
    if (seen.has(c.id)) return false;
    seen.add(c.id);
    return true;
  });
}

/** Collects categories one row at a time, stopping as soon as there are too many. */
function categoryCollector() {
  const byId = new Map<string, CategoryMapping>();
  return {
    add(category: CategoryMapping | null) {
      if (!category || byId.has(category.id)) return;
      if (byId.size >= MAX_CATEGORIES) {
        throw new CategoryFileError(`The file has more than ${MAX_CATEGORIES.toLocaleString("en-US")} categories.`);
      }
      byId.set(category.id, category);
    },
    list: () => Array.from(byId.values()),
  };
}

export function parseCategoryFile(data: ArrayBuffer, filename: string): CategoryMapping[] {
  const ext = filename.toLowerCase().split(".").pop() || "";

  if (ext === "csv" || ext === "txt" || ext === "tsv") {
    const text = new TextDecoder().decode(data);
    return parseCategoryCsvText(text, ext === "tsv" ? "\t" : undefined);
  }

  checkZipExpansion(data);
  // Only the first sheet is used. One row over the limit is read so that longer sheets can be refused.
  const workbook = XLSX.read(data, { type: "array", sheets: 0, sheetRows: MAX_SHEET_ROWS + 1 });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) return [];
  const sheet = workbook.Sheets[sheetName];
  if (!sheet?.["!ref"]) return [];
  const range = XLSX.utils.decode_range(sheet["!ref"]);
  const fullRange = XLSX.utils.decode_range(sheet["!fullref"] || sheet["!ref"]);
  if (Math.max(range.e.r, fullRange.e.r) >= MAX_SHEET_ROWS) throw tooManyRows();
  // Stray formatting can stretch a sheet to thousands of columns; never materialise those.
  range.e.c = Math.min(range.e.c, range.s.c + MAX_COLUMNS - 1);
  const rows: any[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", range });

  if (rows.length < 2) return [];

  const headerRow = rows[0].map((h: any) => String(h));
  const cols = detectColumns(headerRow);
  if (!cols) return [];

  const results = categoryCollector();
  for (let i = 1; i < rows.length; i++) results.add(rowToCategory(rows[i], cols));
  return results.list();
}

function parseCsvLine(line: string, delimiter: string = ","): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && i + 1 < line.length && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        if (fields.length >= MAX_COLUMNS - 1) {
          throw new CategoryFileError(`A row has more than ${MAX_COLUMNS} columns.`);
        }
        fields.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
  }
  fields.push(current.trim());
  return fields;
}

function parseCategoryCsvText(text: string, delimiter?: string): CategoryMapping[] {
  // The split is capped, so a file of millions of short lines is never fully expanded.
  const allLines = text.split(/\r?\n/, MAX_SHEET_ROWS + 1);
  if (allLines.length > MAX_SHEET_ROWS) throw tooManyRows();
  const lines = allLines.filter((l) => l.trim().length > 0);
  if (lines.length < 1) return [];

  const sep = delimiter || (lines[0].includes("\t") ? "\t" : ",");
  const headerFields = parseCsvLine(lines[0], sep);
  const cols = detectColumns(headerFields);

  if (cols) {
    const results = categoryCollector();
    for (let i = 1; i < lines.length; i++) results.add(rowToCategory(parseCsvLine(lines[i], sep), cols));
    return results.list();
  }

  const firstLine = parseCsvLine(lines[0], sep);
  if (firstLine.length >= 2) {
    const results = categoryCollector();
    for (const line of lines) {
      const parts = parseCsvLine(line, sep);
      if (parts.length >= 2 && parts[0] && parts[1]) {
        results.add({
          name: parts[0],
          id: parts[1],
          idType: "Document_Category_ID",
          description: parts[2] || "",
          inactive: parts[3] ? parseInactiveValue(parts[3]) : false,
          usage: parts[4] || "",
        });
      }
    }
    return results.list();
  }

  return [];
}

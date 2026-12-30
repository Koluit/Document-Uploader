import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as XLSX from "xlsx";
import {
  CategoryFileError, MAX_CATEGORIES, MAX_COLUMNS, MAX_EXPANDED_BYTES, MAX_SHEET_ROWS, parseCategoryFile,
} from "../client/src/lib/category-file";

const csv = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
const header = ["Name", "ID"];
const rows = (count: number) => Array.from({ length: count }, (_, i) => [`Category ${i}`, `DC_${i}`]);

function workbook(cells: string[][], bookType: XLSX.BookType = "xlsx", compression = true): ArrayBuffer {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(cells), "Categories");
  return XLSX.write(book, { type: "array", bookType, compression });
}

/** Offsets of each entry's central directory record. */
function centralEntries(view: DataView): number[] {
  const found: number[] = [];
  for (let i = 0; i < view.byteLength - 4; i++) if (view.getUint32(i) === 0x504b0102) found.push(i);
  return found;
}

const refused = (data: ArrayBuffer, name: string, message: RegExp) => assert.throws(
  () => parseCategoryFile(data, name),
  (error) => error instanceof CategoryFileError && message.test(error.message),
);

describe("category files", () => {
  it("reads ordinary CSV and Excel files", () => {
    const expected = ["DC_0", "DC_1"];
    const text = [header, ...rows(2)].map((r) => r.join(",")).join("\n") + "\n";
    assert.deepEqual(parseCategoryFile(csv(text), "a.csv").map((c) => c.id), expected);
    for (const bookType of ["xlsx", "xls"] as const) {
      for (const compression of [true, false]) {
        const data = workbook([header, ...rows(2)], bookType, compression);
        assert.deepEqual(parseCategoryFile(data, `a.${bookType}`).map((c) => c.id), expected);
      }
    }
  });

  it("accepts the largest list the server saves and refuses a longer one", () => {
    const full = [header, ...rows(MAX_CATEGORIES)];
    assert.equal(parseCategoryFile(workbook(full), "a.xlsx").length, MAX_CATEGORIES);
    const over = [header, ...rows(MAX_CATEGORIES + 1)];
    refused(workbook(over), "a.xlsx", /categories/);
    refused(csv(over.map((r) => r.join(",")).join("\n")), "a.csv", /categories/);
    refused(csv(rows(MAX_CATEGORIES + 1).map((r) => r.join(",")).join("\n")), "a.csv", /categories/);
  });

  it("refuses too many rows or columns", () => {
    refused(csv("Name,ID\n" + "x\n".repeat(MAX_SHEET_ROWS)), "a.csv", /rows/);
    refused(csv("Name,ID\n" + ",".repeat(MAX_COLUMNS)), "a.csv", /columns/);
    const long = [header, ...Array.from({ length: MAX_SHEET_ROWS }, () => ["Same", "DC_SAME"])];
    refused(workbook(long), "a.xlsx", /rows/);
  });

  it("ignores spreadsheet columns beyond the limit", () => {
    const wide = [[...header, ...Array(MAX_COLUMNS * 2).fill("x")], ...rows(1)];
    assert.equal(parseCategoryFile(workbook(wide), "a.xlsx").length, 1);
  });

  it("refuses a workbook that would unpack to too much", () => {
    const data = workbook([header, ...rows(1)]);
    const view = new DataView(data);
    view.setUint32(centralEntries(view)[0] + 24, MAX_EXPANDED_BYTES + 1, true);
    refused(data, "a.xlsx", /unpacked/);
  });

  it("does not trust a local header that disagrees about an entry's size", () => {
    const data = workbook([header, ...rows(1)]);
    const view = new DataView(data);
    view.setUint32(view.getUint32(centralEntries(view)[0] + 42, true) + 22, 0, true);
    refused(data, "a.xlsx", /safely/);
  });
});

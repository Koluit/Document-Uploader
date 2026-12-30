import { CategoryFileError, parseCategoryFile } from "./category-file";

self.onmessage = (event: MessageEvent<{ data: ArrayBuffer; filename: string }>) => {
  try {
    self.postMessage({ categories: parseCategoryFile(event.data.data, event.data.filename) });
  } catch (error) {
    self.postMessage({
      error: error instanceof CategoryFileError ? error.message : "The file could not be read as a CSV or Excel file.",
    });
  }
};

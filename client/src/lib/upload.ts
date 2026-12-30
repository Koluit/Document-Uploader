import { MAX_UPLOAD_BYTES, MAX_UPLOAD_FILES, type UploadFilePayload, type UploadResponse, type UploadResult } from "@shared/schema";
import { apiRequest, RequestError } from "./queryClient";

/** Groups files, in order, into requests the server will accept. */
function toBatches<T extends { size: number }>(files: T[]): T[][] {
  const batches: T[][] = [];
  let bytes = 0;
  for (const file of files) {
    const current = batches[batches.length - 1];
    if (!current || current.length >= MAX_UPLOAD_FILES || bytes + file.size > MAX_UPLOAD_BYTES) {
      batches.push([file]);
      bytes = file.size;
    } else {
      current.push(file);
      bytes += file.size;
    }
  }
  return batches;
}

/** Waits and tries again when the server says it is busy; nothing was sent in that case. */
async function postBatch(files: UploadFilePayload[]): Promise<UploadResponse> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await apiRequest("POST", "/api/upload", { files });
      return await res.json();
    } catch (error) {
      if (!(error instanceof RequestError) || error.status !== 429 || attempt >= 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, (error.retryAfterSeconds || 15) * 1000));
    }
  }
}

/**
 * Uploads one batch at a time and returns a result for every file, in order. If a request
 * fails, results from earlier batches are kept and the remaining files are not sent.
 */
export async function uploadInBatches<T extends { name: string; size: number }>(
  files: T[],
  toPayload: (file: T) => UploadFilePayload,
): Promise<UploadResponse> {
  const results: UploadResult[] = [];
  let failure = "";
  for (const batch of toBatches(files)) {
    const fail = (message: string) => batch.map((f) => ({ filename: f.name, success: false, message }));
    if (failure) {
      results.push(...fail(`Not sent: an earlier batch failed (${failure})`));
      continue;
    }
    try {
      results.push(...(await postBatch(batch.map(toPayload))).results);
    } catch (error) {
      failure = error instanceof Error ? error.message : "Network error";
      // A refusal (4xx) means nothing reached Workday; otherwise some files may have.
      const refused = error instanceof RequestError && error.status < 500;
      results.push(...fail(refused ? failure : `${failure} Check Workday before uploading this file again.`));
    }
  }
  const totalSuccess = results.filter((r) => r.success).length;
  return { results, totalSuccess, totalFailed: results.length - totalSuccess };
}

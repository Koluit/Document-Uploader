// Import this before @clerk/express, which captures the global fetch when it loads.
// A token with an unknown key ID makes Clerk call its API before the request is rejected,
// and it retries failures, so each attempt needs a short time limit.
const clerkApi = new URL(process.env.CLERK_API_URL || "https://api.clerk.com").origin;
const originalFetch = globalThis.fetch;

globalThis.fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.startsWith(`${clerkApi}/`) || init?.signal) return originalFetch(input, init);
  return originalFetch(input, { ...init, signal: AbortSignal.timeout(5_000) });
};

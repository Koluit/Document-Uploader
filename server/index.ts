import "./env"; // must stay first
import "./clerkTimeout"; // must stay before Clerk
import { clerkClient, clerkMiddleware, getAuth } from "@clerk/express";
import { publishableKeyFromHost } from "@clerk/shared/keys";
import { createServer } from "http";
import { createApp, errorHandler } from "./app";
import { createDatabase } from "./db";
import { log } from "./log";
import { hasSecondFactor } from "./security";
import { CLERK_PROXY_PATH, clerkProxyMiddleware, getClerkProxyHost } from "./middlewares/clerkProxyMiddleware";
import { guardSignIn } from "./security";
import { serveStatic } from "./static";

(async () => {
  const production = process.env.NODE_ENV === "production";
  const { db } = createDatabase();

  const app = createApp(
    {
      db,
      production,
      fetchImpl: fetch,
      getEnv: (name) => process.env[name],
      authenticate: (req) => {
        const { userId, factorVerificationAge } = getAuth(req);
        return userId ? { userId, secondFactorVerified: hasSecondFactor(factorVerificationAge) } : null;
      },
      lookupIdentity: async (userId) => {
        const user = await clerkClient.users.getUser(userId);
        const verified = user.emailAddresses.filter((e) => e.verification?.status === "verified");
        return {
          email: verified.find((e) => e.id === user.primaryEmailAddressId)?.emailAddress ?? null,
          verifiedEmails: verified.map((e) => e.emailAddress),
        };
      },
    },
    (app) => {
      app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());
      // Limits come first: Clerk can make outbound calls for tokens it has not verified yet.
      app.use(
        "/api",
        ...guardSignIn(clerkMiddleware((req) => ({
          publishableKey: publishableKeyFromHost(getClerkProxyHost(req) ?? "", process.env.CLERK_PUBLISHABLE_KEY),
        }))),
      );
    },
  );

  app.use(errorHandler);
  const httpServer = createServer(app);

  // Vite / static files go after the API so the catch-all route doesn't interfere.
  if (production) {
    serveStatic(app);
  } else {
    const { setupVite } = await import("./vite");
    await setupVite(httpServer, app);
  }
  app.use(errorHandler);

  // The only port that is not firewalled; serves both the API and the client.
  const port = parseInt(process.env.PORT || "5000", 10);
  // Only Linux supports sharing the port; macOS and Windows refuse to start with it.
  httpServer.listen({ port, host: "0.0.0.0", reusePort: process.platform === "linux" }, () => {
    log(`serving on port ${port}`);
  });
})();

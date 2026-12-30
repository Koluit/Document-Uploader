import express, { type ErrorRequestHandler } from "express";
import { SecretStorageError } from "./crypto";
import { HttpError } from "./errors";
import { log } from "./log";
import { registerRoutes, type AppDependencies } from "./routes";
import { applySecurityHeaders } from "./security";

/** Builds the API. `beforeRoutes` mounts the sign-in provider's middleware. */
export function createApp(deps: AppDependencies, beforeRoutes?: (app: express.Express) => void) {
  const app = express();
  app.set("trust proxy", 1);
  applySecurityHeaders(app, deps.production);
  beforeRoutes?.(app);

  // Method, path and status only: never bodies or query strings.
  app.use((req, res, next) => {
    const start = Date.now();
    const path = req.path;
    res.on("finish", () => {
      if (path.startsWith("/api")) log(`${req.method} ${path} ${res.statusCode} in ${Date.now() - start}ms`);
    });
    next();
  });

  registerRoutes(app, deps);
  return app;
}

export const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);

  if (error instanceof HttpError) {
    return res.status(error.status).json({ message: error.message });
  }
  if (error instanceof SecretStorageError) {
    return res.status(503).json({ message: error.message });
  }
  // Body parser and database errors can quote request data, so only the type is logged.
  const status = typeof error?.status === "number" && error.status >= 400 && error.status < 500 ? error.status : 500;
  if (status === 500) console.error(`Internal error: ${error?.name ?? "Error"} ${error?.code ?? ""}`);
  return res.status(status).json({
    message: status === 413 ? "The upload is too large. Send fewer or smaller files."
      : status === 500 ? "Something went wrong." : "The request could not be read.",
  });
};

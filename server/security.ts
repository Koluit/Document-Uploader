import type { Express, Request, RequestHandler, Response } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import helmet from "helmet";

/** Clerk's Frontend API host is encoded in the publishable key. */
function clerkHost(publishableKey: string | undefined): string[] {
  const encoded = publishableKey?.split("_")[2];
  if (!encoded) return [];
  const host = Buffer.from(encoded, "base64").toString("utf8").replace(/\$$/, "");
  return /^[a-z0-9.-]+$/i.test(host) ? [`https://${host}`] : [];
}

export function applySecurityHeaders(app: Express, production: boolean) {
  app.disable("x-powered-by");
  const clerk = clerkHost(process.env.CLERK_PUBLISHABLE_KEY);
  app.use(helmet({
    // Vite's dev server needs inline scripts, and the workspace preview frames the app.
    contentSecurityPolicy: production ? {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "https://challenges.cloudflare.com", ...clerk],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"],
        imgSrc: ["'self'", "data:", "https://img.clerk.com"],
        connectSrc: ["'self'", "https://clerk-telemetry.com", ...clerk],
        workerSrc: ["'self'", "blob:"],
        frameSrc: ["'self'", "https://challenges.cloudflare.com"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    } : false,
    frameguard: production ? { action: "deny" } : false,
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
  }));
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
}

/**
 * Reads Clerk's `fva` claim: minutes since the first and second factor were verified,
 * where -1 means never. A missing or malformed claim counts as no second factor.
 */
export function hasSecondFactor(factorVerificationAge: readonly number[] | null | undefined): boolean {
  const age = factorVerificationAge?.[1];
  return typeof age === "number" && age >= 0;
}

export const CSRF_HEADER = "x-requested-with";
export const CSRF_VALUE = "document-uploader";

/**
 * Sessions are cookie based, so state-changing requests must carry a custom header
 * (cross-origin pages cannot set it without CORS, which is not enabled) and, when
 * the browser sends an Origin, it must be this site.
 */
export const csrfProtection: RequestHandler = (req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.get("origin");
  if (req.get(CSRF_HEADER) !== CSRF_VALUE || (origin && !sameHost(req, origin))) {
    res.status(403).json({ message: "Request blocked. Reload the page and try again." });
    return;
  }
  next();
};

function sameHost(req: Request, origin: string): boolean {
  const forwarded = req.get("x-forwarded-host")?.split(",")[0].trim();
  try {
    const { host } = new URL(origin);
    return host === req.get("host") || host === forwarded;
  } catch {
    return false;
  }
}

/** IPv6 addresses are grouped by subnet, so rotating within one does not reset a limit. */
const clientKey = (req: Request) => ipKeyGenerator(req.ip ?? "unknown");

/**
 * Wraps the sign-in provider's middleware, which runs before anyone is known to be signed in:
 * a per-IP rate limit, a cap on checks in progress, and a deadline for each check.
 */
export function guardSignIn(
  signIn: RequestHandler,
  { perMinute = 600, perIp = 20, total = 100, timeoutMs = 10_000, holdMs = 30_000 } = {},
): RequestHandler[] {
  let active = 0;
  const activeByIp = new Map<string, number>();

  const gate: RequestHandler = (req, res, next) => {
    const ip = clientKey(req);
    if (active >= total || (activeByIp.get(ip) ?? 0) >= perIp) {
      res.setHeader("Retry-After", "5");
      res.status(429).json({ message: "The server is busy. Try again shortly." });
      return;
    }
    active++;
    activeByIp.set(ip, (activeByIp.get(ip) ?? 0) + 1);

    let held = true;
    let timedOut = false;
    const release = () => {
      if (!held) return;
      held = false;
      clearTimeout(hold);
      clearTimeout(deadline);
      active--;
      const remaining = activeByIp.get(ip)! - 1;
      if (remaining) activeByIp.set(ip, remaining);
      else activeByIp.delete(ip);
    };
    const deadline = setTimeout(() => {
      timedOut = true;
      if (!res.headersSent) res.status(503).json({ message: "Sign-in could not be checked. Try again." });
    }, timeoutMs);
    // The slot stays taken while the check is still working, even if the caller has gone.
    const hold = setTimeout(release, holdMs);
    res.once("finish", () => { if (!timedOut) release(); });

    signIn(req, res, (error?: unknown) => {
      release();
      if (!res.headersSent) next(error);
    });
  };

  return [limiter(perMinute), gate];
}

/**
 * Caps how many of a costly request run at once, in total and per user. Mount it before the
 * body parser. The handler does its work inside `run` so that the slot
 * is held until the work ends, even if the caller disconnects.
 */
export function concurrencyLimit(total: number, perUser: number) {
  let active = 0;
  const activeByUser = new Map<string, number>();

  const gate: RequestHandler = (_req, res, next) => {
    // The caller left during an earlier step: "close" has already fired, so a slot would never be freed.
    if (res.closed || res.destroyed) return;
    const user: string = res.locals.user.id;
    if (active >= total || (activeByUser.get(user) ?? 0) >= perUser) {
      res.setHeader("Retry-After", "15");
      res.status(429).json({ message: "Other uploads are still running. Try again shortly." });
      return;
    }
    active++;
    activeByUser.set(user, (activeByUser.get(user) ?? 0) + 1);
    let held = true;
    res.locals.release = () => {
      if (!held) return;
      held = false;
      active--;
      const remaining = activeByUser.get(user)! - 1;
      if (remaining) activeByUser.set(user, remaining);
      else activeByUser.delete(user);
    };
    // Covers requests that never reach the handler, such as an unreadable or abandoned body.
    res.once("close", () => { if (!res.locals.running) res.locals.release(); });
    next();
  };

  const run = async (res: Response, work: () => Promise<void>) => {
    res.locals.running = true;
    try {
      // Nothing is sent for a caller who left before the handler started.
      if (res.closed) return;
      await work();
    } finally {
      res.locals.release();
    }
  };

  return { gate, run };
}

/** Counters are per server instance. Keyed by user once signed in, otherwise by IP. */
export function limiter(perMinute: number): RequestHandler {
  return rateLimit({
    windowMs: 60_000,
    limit: perMinute,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: (req, res) => res.locals.user?.id ?? clientKey(req),
    message: { message: "Too many requests. Wait a minute and try again." },
    validate: { keyGeneratorIpFallback: false },
  });
}

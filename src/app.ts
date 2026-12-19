import express from "express";
import { createMetrics } from "./operations/metrics.ts";
import { resetRoutes } from "./auth/reset.ts";
import type { ResetDelivery } from "./auth/reset.ts";
import { authStore } from "./auth/store.ts";
import {
  authRoutes,
  requestSession,
  requireSession,
  trustedOrigin,
} from "./auth/routes.ts";
import { ipLimit } from "./security/limits.ts";
import { validateId } from "./http.ts";
import { maxTargetBytes } from "./config.ts";
import type { Config } from "./config.ts";
import { openDatabase } from "./db/database.ts";
import { createRepository } from "./db/repository.ts";
import { createRequestEvents } from "./events/request-events.ts";
import { handleError, HttpError, notFound, securityHeaders } from "./http.ts";
import { debugRoutes, localManagement } from "./debug/routes.ts";
import type { createReplay } from "./debug/replay.ts";
import { endpointRoutes } from "./routes/endpoints.ts";
import { webhookRoutes } from "./routes/webhooks.ts";

export function createApp(
  config: Config,
  replay?: ReturnType<typeof createReplay>,
  resetDelivery?: ResetDelivery,
) {
  const db = openDatabase(config.databasePath, config.databaseStorageBytes);
  try {
    const repository = createRepository(db, config);
    const events = createRequestEvents();
    const sessions = authStore(db, config);
    const metrics = createMetrics(db, config);
    const app = express();
    if (config.trustedProxies.length)
      app.set("trust proxy", config.trustedProxies);
    app.disable("x-powered-by");
    app.disable("query parser");
    app.use(securityHeaders);
    app.use((req, _res, next) => {
      if (Buffer.byteLength(req.originalUrl, "latin1") > maxTargetBytes) {
        throw new HttpError(
          414,
          "url_too_long",
          "Request target exceeds the limit",
        );
      }
      next();
    });
    app.use((req, res, next) => {
      const family = req.path.startsWith("/w/") ? "receiver" : "api";
      const started = Date.now();
      res.once("close", () =>
        metrics.request(
          family,
          res.writableFinished ? res.statusCode : null,
          Date.now() - started,
        ),
      );
      next();
    });
    app.get("/api/metrics", (req, res) => {
      const peer = req.socket.remoteAddress;
      if (peer !== "127.0.0.1" && peer !== "::1" && peer !== "::ffff:127.0.0.1")
        throw notFound();
      res.json(metrics.snapshot());
    });
    app.get("/api/health", (_req, res) => {
      res.json({
        status: "ok",
        timestamp: new Date().toISOString(),
        uptimeSeconds: metrics.uptime(),
      });
    });
    app.get("/api/ready", (_req, res) => {
      try {
        db.prepare("SELECT 1").get();
        res.json({ status: "ready" });
      } catch {
        res.status(503).json({ status: "unavailable" });
      }
    });
    app.use((req, res, next) => {
      if (config.production) {
        if (
          !req.secure ||
          req.get("host") !== new URL(config.apiBaseUrl).host
        ) {
          throw new HttpError(
            403,
            "https_required",
            "Use the configured HTTPS origin",
          );
        }
        res.set("Strict-Transport-Security", "max-age=31536000");
      }
      next();
    });
    if (!config.production) app.use("/api", localManagement);
    app.use("/api", ipLimit(600), trustedOrigin(config));
    if (resetDelivery)
      app.use("/api/auth", resetRoutes(db, sessions, resetDelivery));
    app.use("/api/auth", authRoutes(sessions, config, events.revoke));
    const signedIn = requireSession(sessions, config);
    app.get("/api/activity", signedIn, (_req, res) => {
      res.json(repository.activity(requestSession(res).userId));
    });
    // Both routers below only see endpoint-specific operations after this owner check.
    app.use("/api/endpoints", signedIn);
    app.use("/api/endpoints/:id", (req, res, next) => {
      if (
        !repository.getEndpoint(
          validateId(req.params.id, "endpoint ID"),
          requestSession(res).userId,
        )
      )
        throw notFound();
      next();
    });
    app.use(
      "/api/endpoints",
      debugRoutes(repository, config, replay, metrics.replay),
      endpointRoutes(repository, config, events, sessions),
    );
    app.use("/w", webhookRoutes(repository, config, events));
    app.use(() => {
      throw notFound();
    });
    app.use(handleError);
    const cleanup = setInterval(() => {
      try {
        sessions.cleanup();
        repository.cleanup();
        if (config.production) metrics.warn();
      } catch {
        console.error(JSON.stringify({ event: "maintenance_failed" }));
      }
    }, 60_000);
    cleanup.unref();
    return {
      app,
      closeStreams: events.close,
      close: () => {
        clearInterval(cleanup);
        events.close();
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

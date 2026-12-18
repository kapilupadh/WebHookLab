import express from "express";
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
) {
  const db = openDatabase(config.databasePath);
  try {
    const repository = createRepository(db, config);
    const events = createRequestEvents();
    const app = express();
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
    app.get("/api/health", (_req, res) => {
      res.json({ status: "ok", timestamp: new Date().toISOString() });
    });
    app.get("/api/activity", localManagement, (_req, res) => {
      res.json(repository.activity());
    });
    app.use(
      "/api/endpoints",
      localManagement,
      debugRoutes(repository, config, replay),
      endpointRoutes(repository, config, events),
    );
    app.use("/w", webhookRoutes(repository, config, events));
    app.use(() => {
      throw notFound();
    });
    app.use(handleError);
    return {
      app,
      closeStreams: events.close,
      close: () => {
        events.close();
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

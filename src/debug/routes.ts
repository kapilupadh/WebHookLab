import { json, Router } from "express";
import type { Request, RequestHandler, Response } from "express";
import { createHash, timingSafeEqual } from "node:crypto";
import { requestSession } from "../auth/routes.ts";
import { createLimiter } from "../security/limits.ts";
import { z } from "zod";
import type { Config } from "../config.ts";
import type { Repository } from "../db/repository.ts";
import { HttpError, notFound, validateId } from "../http.ts";
import {
  headerPair,
  parseInput,
  requestFilters,
  responseConfig,
} from "./contracts.ts";
import { headerPairs, replayHeaders } from "./headers.ts";
import {
  allowedReplayOrigins,
  createReplay,
  validateReplay,
} from "./replay.ts";

export const localManagement: RequestHandler = (req, _res, next) => {
  const address = req.socket.remoteAddress ?? "";
  const host = req.get("host") ?? "";
  if (
    !/^(?:::1|(?:::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.test(address) ||
    !/^(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])(?::\d{1,5})?$/i.test(
      host,
    )
  ) {
    throw new HttpError(
      403,
      "local_management_only",
      "The management API is only available on loopback",
    );
  }
  next();
};

const replayInput = z.strictObject({
  destination: z.string().min(1).max(2048),
  confirmed: z.literal(true),
  headers: z.array(headerPair).max(32).optional(),
});
const hash = (value: string) => createHash("sha256").update(value).digest();

export function debugRoutes(
  repository: Repository,
  config: Config,
  replay = createReplay(),
  observeReplay: (failed: boolean) => void = () => {},
) {
  const router = Router();
  const origins = allowedReplayOrigins(config.replayOrigins ?? "");
  const expected = config.replayToken ? hash(config.replayToken) : null;
  const enabled = Boolean(expected && origins.size);
  let active = 0;
  const replayLimit = createLimiter(10, 60_000);
  const jsonInput: RequestHandler = (req, res, next) => {
    if (!req.is("application/json"))
      throw new HttpError(415, "json_required", "Use application/json");
    json({ limit: "32kb", inflate: false })(req, res, next);
  };
  const trustedWrite: RequestHandler = (req, _res, next) => {
    const origin = req.get("origin");
    if (
      origin &&
      origin !== config.apiBaseUrl &&
      origin !== config.dashboardOrigin
    ) {
      throw new HttpError(403, "origin_not_allowed", "Origin is not allowed");
    }
    next();
  };
  const endpoint = (req: Request, res: Response) => {
    const id = validateId(req.params.id, "endpoint ID");
    if (!repository.getEndpoint(id, requestSession(res).userId))
      throw notFound();
    return id;
  };

  router.get("/:id/response", (req, res) => {
    res.json({ response: repository.response(endpoint(req, res)) });
  });
  router.put("/:id/response", trustedWrite, jsonInput, (req, res) => {
    const id = endpoint(req, res);
    const response = parseInput(responseConfig, req.body);
    repository.saveResponse(id, response);
    res.json({ response });
  });
  router.delete("/:id/response", trustedWrite, (req, res) => {
    repository.resetResponse(endpoint(req, res));
    res.json({ response: null });
  });

  router.get("/:id/export", (req, res) => {
    const id = endpoint(req, res);
    const { limit, offset, filters } = requestFilters(req.originalUrl);
    const rows = repository.listRequests(id, limit + 1, offset, filters);
    res.json({
      endpointId: id,
      requests: rows.slice(0, limit),
      nextOffset: rows.length > limit ? offset + limit : null,
    });
  });

  router.get("/:id/requests/:requestId/replays", (req, res) => {
    const id = endpoint(req, res);
    const requestId = validateId(req.params.requestId, "request ID");
    res.json({ enabled, attempts: repository.listReplays(id, requestId) });
  });

  router.post(
    "/:id/requests/:requestId/replays",
    trustedWrite,
    (req, _res, next) => {
      if (!enabled || !expected)
        throw new HttpError(403, "replay_disabled", "Replay is disabled");
      const auth = req.get("authorization") ?? "";
      if (
        !auth.startsWith("Bearer ") ||
        !timingSafeEqual(hash(auth.slice(7)), expected)
      ) {
        throw new HttpError(
          401,
          "replay_unauthorized",
          "A valid operator token is required",
        );
      }
      next();
    },
    jsonInput,
    async (req, res) => {
      const id = endpoint(req, res);
      const requestId = validateId(req.params.requestId, "request ID");
      const capture = repository.getRequest(id, requestId);
      if (!capture) throw notFound();
      const input = parseInput(replayInput, req.body);
      const url = validateReplay(
        input.destination,
        capture.method,
        capture.body,
        origins,
        config.apiBaseUrl,
      );
      const headers = replayHeaders(
        headerPairs(JSON.parse(capture.headers)),
        input.headers,
      );
      if (active >= 2)
        throw new HttpError(
          429,
          "replay_busy",
          "Wait for a current replay to finish",
        );
      replayLimit(requestSession(res).userId);
      active += 1;
      const attemptedAt = new Date().toISOString();
      try {
        const result = await replay(url, capture.method, headers, capture.body);
        observeReplay(
          result.error !== null ||
            result.status === null ||
            result.status >= 400,
        );
        const attempt = repository.addReplay(
          id,
          requestId,
          url.origin,
          capture.method,
          attemptedAt,
          result,
        );
        if (!res.destroyed) res.status(201).json(attempt);
      } finally {
        active -= 1;
      }
    },
  );
  return router;
}

import { Router } from "express";
import { createUploadSlots, readUpload } from "../security/uploads.ts";
import { maxHeaderBytes } from "../config.ts";
import type { Config } from "../config.ts";
import type { Repository } from "../db/repository.ts";
import type { RequestEvents } from "../events/request-events.ts";
import { captureHeaders } from "../security/capture-headers.ts";
import { createLimiter, ipLimit } from "../security/limits.ts";
import { HttpError, notFound } from "../http.ts";

export function webhookRoutes(
  repository: Repository,
  config: Config,
  events: RequestEvents,
) {
  const router = Router({ strict: true, caseSensitive: true });

  const perEndpoint = createLimiter(config.ingestPerMinute, 60_000);
  const global = createLimiter(1200, 60_000);
  const slots = createUploadSlots(
    config.uploads.global,
    config.uploads.perEndpoint,
  );
  router.use(ipLimit(300));
  router.all("/:id", async (req, res) => {
    if (req.method === "TRACE" || req.method === "CONNECT") {
      throw new HttpError(405, "method_not_allowed", "Method not allowed");
    }
    const receiverId = req.params.id;
    const receiver =
      receiverId && /^[a-f0-9]{48}$/.test(receiverId)
        ? repository.getReceiver(receiverId)
        : undefined;
    if (!receiver) throw notFound();
    const endpointId = receiver.id;
    perEndpoint(endpointId);
    global("ingest");
    const receivedAt = new Date().toISOString();
    const target = req.originalUrl;
    const queryStart = target.indexOf("?");
    const path = queryStart < 0 ? target : target.slice(0, queryStart);
    const rawQuery = queryStart < 0 ? null : target.slice(queryStart + 1);
    const release = slots.acquire(endpointId);
    let body: Buffer;
    try {
      body = await readUpload(req, config.maxBodyBytes, config.uploads);
    } finally {
      release();
    }
    if (!repository.getReceiver(receiverId ?? "")) throw notFound();
    const metadataBytes = [...req.rawHeaders, ...req.rawTrailers].reduce(
      (size, field) => size + Buffer.byteLength(field, "latin1") + 2,
      0,
    );
    if (metadataBytes > maxHeaderBytes) {
      throw new HttpError(
        431,
        "headers_too_large",
        "Request headers or trailers exceed the limit",
      );
    }

    const requestId = repository.capture({
      endpointId,
      receivedAt,
      method: req.method,
      path,
      rawQuery,
      headers: captureHeaders(req.rawHeaders),
      trailers: captureHeaders(req.rawTrailers),
      contentType: req.headers["content-type"] ?? null,
      body,
    });
    const response = repository.response(endpointId);
    if (response) {
      for (const [name, value] of response.headers) res.set(name, value);
      if (response.contentType) res.set("Content-Type", response.contentType);
      res.status(response.status).end(Buffer.from(response.body, "utf8"));
    } else {
      res.status(204).end();
    }
    events.publish({ endpointId, requestId });
  });

  return router;
}

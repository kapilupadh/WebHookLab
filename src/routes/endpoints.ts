import { requestFilters } from "../debug/contracts.ts";
import { createHash } from "node:crypto";
import { Router } from "express";
import type { Config } from "../config.ts";
import type { Repository } from "../db/repository.ts";
import type { RequestEvents } from "../events/request-events.ts";
import { HttpError, notFound, pagination, validateId } from "../http.ts";

export function endpointRoutes(
  repository: Repository,
  config: Config,
  events: RequestEvents,
) {
  const router = Router();
  const metadata = (endpoint: { id: string; createdAt: string }) => ({
    ...endpoint,
    receiverUrl: `${config.apiBaseUrl}/w/${endpoint.id}`,
  });

  router.post("/", (req, res) => {
    const origin = req.get("origin");
    if (
      origin !== undefined &&
      origin !== config.apiBaseUrl &&
      origin !== config.dashboardOrigin
    ) {
      throw new HttpError(
        403,
        "origin_not_allowed",
        "Endpoint creation requires a same-origin browser request",
      );
    }
    const endpoint = repository.createEndpoint();
    if (!endpoint)
      throw new HttpError(
        409,
        "endpoint_capacity",
        "Endpoint capacity reached",
      );
    res
      .location(`/api/endpoints/${endpoint.id}`)
      .status(201)
      .json(metadata(endpoint));
  });

  router.get("/", (req, res) => {
    const { limit, offset } = pagination(req.originalUrl);
    const rows = repository.listEndpoints(limit + 1, offset);
    res.json({
      endpoints: rows.slice(0, limit).map(metadata),
      nextOffset: rows.length > limit ? offset + limit : null,
    });
  });

  router.get("/:id", (req, res) => {
    const endpoint = repository.getEndpoint(
      validateId(req.params.id, "endpoint ID"),
    );
    if (!endpoint) throw notFound();
    res.json(metadata(endpoint));
  });

  router.head("/:id/events", (_req, res) => {
    res.set("Allow", "GET").status(405).end();
  });
  router.get("/:id/events", (req, res) => {
    const id = validateId(req.params.id, "endpoint ID");
    if (!repository.getEndpoint(id)) throw notFound();
    events.subscribe(id, res);
  });

  router.get("/:id/requests", (req, res) => {
    const id = validateId(req.params.id, "endpoint ID");
    const { limit, offset, filters } = requestFilters(req.originalUrl);
    if (!repository.getEndpoint(id)) throw notFound();
    const rows = repository.listRequests(id, limit + 1, offset, filters);
    res.json({
      requests: rows.slice(0, limit),
      nextOffset: rows.length > limit ? offset + limit : null,
    });
  });

  router.get("/:id/requests/:requestId", (req, res) => {
    const id = validateId(req.params.id, "endpoint ID");
    const requestId = validateId(req.params.requestId, "request ID");
    const request = repository.getRequest(id, requestId);
    if (!request) throw notFound();
    const { body, headers, trailers, ...summary } = request;
    const rawHeaders: string[] = JSON.parse(headers);
    const contentEncoded = rawHeaders.some(
      (value, index) =>
        index % 2 === 0 &&
        value.toLowerCase() === "content-encoding" &&
        rawHeaders[index + 1]?.trim().toLowerCase() !== "identity",
    );
    const mediaType =
      summary.contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
    const charset = /;\s*charset\s*=\s*(?:"([^"]*)"|([^;\s]+))/i.exec(
      summary.contentType ?? "",
    );
    const encoding = (charset?.[1] ?? charset?.[2] ?? "utf-8").toLowerCase();
    const readable =
      mediaType.startsWith("text/") ||
      mediaType.endsWith("+json") ||
      mediaType === "application/json" ||
      mediaType === "application/x-www-form-urlencoded";
    let bodyText: string | null = null;
    if (readable && !contentEncoded && ["utf-8", "utf8"].includes(encoding)) {
      try {
        bodyText = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(body);
      } catch {
        // Invalid UTF-8 remains available through the lossless Base64 field.
      }
    }
    res.json({
      ...summary,
      query: [...new URLSearchParams(`?${summary.rawQuery ?? ""}`)],
      rawHeaders,
      rawTrailers: JSON.parse(trailers),
      bodySha256: createHash("sha256").update(body).digest("hex"),
      bodyBase64: Buffer.from(body).toString("base64"),
      bodyText,
    });
  });

  return router;
}

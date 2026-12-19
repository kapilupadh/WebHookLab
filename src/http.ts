import type { ErrorRequestHandler, RequestHandler } from "express";
import { z } from "zod";

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const idSchema = z.string().regex(/^[a-f0-9]{48}$/);

export function validateId(value: unknown, name: string) {
  const result = idSchema.safeParse(value);
  if (!result.success)
    throw new HttpError(400, "invalid_id", `Invalid ${name}`);
  return result.data;
}

const paginationSchema = z.strictObject({
  limit: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.number().int().max(100))
    .optional(),
  offset: z
    .string()
    .regex(/^(0|[1-9]\d*)$/)
    .transform(Number)
    .pipe(z.number().int().max(999))
    .optional(),
});

export function pagination(target: string) {
  const start = target.indexOf("?");
  const query = new URLSearchParams(start < 0 ? "" : target.slice(start));
  const result = paginationSchema.safeParse({
    limit:
      query.getAll("limit").length > 1
        ? query.getAll("limit")
        : (query.get("limit") ?? undefined),
    offset:
      query.getAll("offset").length > 1
        ? query.getAll("offset")
        : (query.get("offset") ?? undefined),
  });
  if (
    !result.success ||
    [...query.keys()].some((key) => key !== "limit" && key !== "offset")
  )
    throw new HttpError(
      400,
      "invalid_pagination",
      "Use limit 1–100 and offset 0–999",
    );
  return { limit: result.data.limit ?? 25, offset: result.data.offset ?? 0 };
}

export const notFound = () =>
  new HttpError(404, "not_found", "Resource not found");

export const securityHeaders: RequestHandler = (_req, res, next) => {
  res.set({
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
  });
  next();
};

export const handleError: ErrorRequestHandler = (
  error: unknown,
  req,
  res,
  next,
) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  if (req.aborted || res.destroyed) return;

  let failure: HttpError;
  if (error instanceof HttpError) {
    failure = error;
  } else if (error instanceof URIError) {
    failure = new HttpError(400, "invalid_url", "Invalid URL encoding");
  } else if (
    error instanceof SyntaxError &&
    "type" in error &&
    error.type === "entity.parse.failed"
  ) {
    failure = new HttpError(400, "invalid_json", "Malformed JSON input");
  } else if (
    typeof error === "object" &&
    error !== null &&
    "type" in error &&
    error.type === "encoding.unsupported"
  ) {
    failure = new HttpError(
      415,
      "unsupported_encoding",
      "Compressed configuration bodies are not supported",
    );
  } else if (
    typeof error === "object" &&
    error !== null &&
    "type" in error &&
    error.type === "entity.too.large"
  ) {
    failure = new HttpError(
      413,
      "body_too_large",
      "Request body exceeds the configured limit",
    );
  } else if (
    typeof error === "object" &&
    error !== null &&
    "type" in error &&
    error.type === "request.size.invalid"
  ) {
    failure = new HttpError(
      400,
      "invalid_body",
      "Request body size does not match Content-Length",
    );
  } else if (
    typeof error === "object" &&
    error !== null &&
    "errcode" in error &&
    error.errcode === 13
  ) {
    failure = new HttpError(507, "storage_full", "Storage limit reached");
  } else {
    console.error("WebhookLab could not complete a request.");
    failure = new HttpError(500, "internal_error", "Internal server error");
  }
  if (failure.code === "receiver_busy") res.set("Retry-After", "1");
  if (!req.readableEnded) {
    res.set("Connection", "close");
    req.resume();
  }
  res
    .status(failure.status)
    .json({ error: { code: failure.code, message: failure.message } });
};

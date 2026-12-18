import type { RequestHandler } from "express";
import { HttpError } from "../http.ts";

export function createLimiter(
  limit: number,
  windowMs: number,
  capacity = 10_000,
) {
  const entries = new Map<string, { until: number; count: number }>();
  let sweepAt = 0;

  return function take(key: string) {
    const now = Date.now();
    if (now >= sweepAt) {
      for (const [id, entry] of entries)
        if (entry.until <= now) entries.delete(id);
      sweepAt = now + windowMs;
    }
    let entry = entries.get(key);
    if (!entry || entry.until <= now) {
      if (!entry && entries.size >= capacity) {
        throw new HttpError(
          429,
          "rate_limited",
          "Too many requests. Try again later.",
        );
      }
      entry = { until: now + windowMs, count: 0 };
      entries.set(key, entry);
    }
    if (entry.count >= limit)
      throw new HttpError(
        429,
        "rate_limited",
        "Too many requests. Try again later.",
      );
    entry.count += 1;
  };
}

export function ipLimit(limit: number, windowMs = 60_000): RequestHandler {
  const take = createLimiter(limit, windowMs);
  return (req, _res, next) => {
    take(req.ip ?? "unknown");
    next();
  };
}

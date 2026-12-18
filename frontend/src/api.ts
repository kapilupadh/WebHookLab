import { z } from "zod";

const id = z.string().regex(/^[a-f0-9]{48}$/);
const instant = z.iso.datetime();
const endpoint = z.object({
  id,
  receiverUrl: z.url({ protocol: /^https?$/ }),
  createdAt: instant,
});
const summary = z.object({
  id,
  endpointId: id,
  method: z.string(),
  path: z.string(),
  rawQuery: z.string().nullable(),
  contentType: z.string().nullable(),
  receivedAt: instant,
  bodyBytes: z.number().int().nonnegative(),
});
const fields = z.array(z.string()).refine((values) => values.length % 2 === 0);
const details = summary.extend({
  query: z.array(z.tuple([z.string(), z.string()])),
  rawHeaders: fields,
  rawTrailers: fields,
  bodyBase64: z.base64().or(z.literal("")),
  bodyText: z.string().nullable(),
});
const nextOffset = z.number().int().min(1).max(999).nullable();
const activity = z.object({
  totalEndpoints: z.number().int().nonnegative(),
  recentRequests: z.array(summary),
});
export const noticeSchema = z.object({ endpointId: id, requestId: id });
export type Endpoint = z.infer<typeof endpoint>;
export type RequestSummary = z.infer<typeof summary>;
export type RequestDetails = z.infer<typeof details>;

const base = (import.meta.env.VITE_API_BASE || "/api").replace(/\/+$/, "");
export const isId = (value: unknown): value is string =>
  id.safeParse(value).success;
export const endpointKey = (id: string) => ["endpoint", id] as const;
export const historyKey = (id: string) => ["history", id] as const;
const endpointPath = (id: string) => `/endpoints/${encodeURIComponent(id)}`;
const page = (offset: number) => `?limit=20&offset=${offset}`;
export const eventsUrl = (id: string) => `${base}${endpointPath(id)}/events`;

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
  }
}

async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  options: RequestInit = {},
) {
  let response: Response;
  try {
    response = await fetch(base + path, {
      ...options,
      headers: { Accept: "application/json" },
      credentials: "same-origin",
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ApiError(
      "Could not reach the WebhookLab API. Check that the backend is running.",
    );
  }
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const error = z
      .object({ error: z.object({ message: z.string() }) })
      .safeParse(payload);
    throw new ApiError(
      error.success
        ? error.data.error.message
        : `API request failed (HTTP ${response.status}).`,
      response.status,
    );
  }
  const result = schema.safeParse(payload);
  if (!result.success)
    throw new ApiError("The API returned an unexpected response.");
  return result.data;
}

export const api = {
  activity: (signal?: AbortSignal) =>
    request("/activity", activity, { signal }),
  create: () => request("/endpoints", endpoint, { method: "POST" }),
  endpoint: (id: string, signal?: AbortSignal) =>
    request(endpointPath(id), endpoint, { signal }),
  endpoints: (offset: number, signal?: AbortSignal) =>
    request(
      "/endpoints" + page(offset),
      z.object({ endpoints: z.array(endpoint), nextOffset }),
      { signal },
    ),
  history: (id: string, offset: number, signal?: AbortSignal) =>
    request(
      endpointPath(id) + "/requests" + page(offset),
      z.object({ requests: z.array(summary), nextOffset }),
      { signal },
    ),
  details: (id: string, requestId: string, signal?: AbortSignal) =>
    request(
      endpointPath(id) + `/requests/${encodeURIComponent(requestId)}`,
      details,
      { signal },
    ),
};

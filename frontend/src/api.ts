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
  bodySha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  bodyBase64: z.base64().or(z.literal("")),
  bodyText: z.string().nullable(),
});
const headerPairs = z.array(z.tuple([z.string(), z.string()]));
const responseConfig = z.object({
  status: z.number(),
  contentType: z.string().nullable(),
  body: z.string(),
  headers: headerPairs,
});
const responseEnvelope = z.object({ response: responseConfig.nullable() });
const attempt = z.object({
  id,
  requestId: id,
  destinationOrigin: z.url(),
  attemptedAt: instant,
  method: z.string(),
  status: z.number().nullable(),
  elapsedMs: z.number(),
  responseBytes: z.number(),
  error: z.string().nullable(),
});
export type ResponseConfig = z.infer<typeof responseConfig>;
export type Filters = Partial<
  Record<"method" | "from" | "to" | "contentType" | "q", string>
>;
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
function page(offset: number, filters: Filters = {}, limit = 20) {
  const query = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  for (const [key, value] of Object.entries(filters))
    if (value) query.set(key, value);
  return `?${query}`;
}
export const eventsUrl = (id: string) => `${base}${endpointPath(id)}/events`;

const sessionSchema = z.object({
  user: z.object({ id: z.string(), email: z.email(), createdAt: instant }),
  csrfToken: z.string().regex(/^[a-f0-9]{64}$/),
  expiresAt: z.number().int(),
});
export type Session = z.infer<typeof sessionSchema>;
let csrf: string | undefined;
export const authEvents = new EventTarget();
export function setSessionToken(session?: Session) {
  csrf = session?.csrfToken;
}
function jsonBody(value: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  };
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly code?: string,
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
      headers: {
        Accept: "application/json",
        ...(csrf && path !== "/auth/me" && { "X-CSRF-Token": csrf }),
        ...options.headers,
      },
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
      .object({
        error: z.object({ message: z.string(), code: z.string().optional() }),
      })
      .safeParse(payload);
    const code = error.success ? error.data.error.code : undefined;
    if (path !== "/auth/me" && code === "authentication_required")
      authEvents.dispatchEvent(new Event("expired"));
    throw new ApiError(
      error.success
        ? error.data.error.message
        : `API request failed (HTTP ${response.status}).`,
      response.status,
      code,
    );
  }
  const result = schema.safeParse(payload);
  if (!result.success)
    throw new ApiError("The API returned an unexpected response.");
  return result.data;
}

export const api = {
  me: (signal?: AbortSignal) => request("/auth/me", sessionSchema, { signal }),
  signIn: (email: string, password: string) =>
    request("/auth/login", sessionSchema, jsonBody({ email, password })),
  register: (email: string, password: string) =>
    request("/auth/register", sessionSchema, jsonBody({ email, password })),
  logout: () =>
    request("/auth/logout", z.object({ ok: z.literal(true) }), {
      method: "POST",
    }),
  changePassword: (currentPassword: string, password: string) =>
    request(
      "/auth/password",
      sessionSchema,
      jsonBody({ currentPassword, password }),
    ),
  rotate: (id: string) =>
    request(endpointPath(id) + "/rotate", endpoint, { method: "POST" }),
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
  history: (
    id: string,
    offset: number,
    signal?: AbortSignal,
    filters?: Filters,
  ) =>
    request(
      endpointPath(id) + "/requests" + page(offset, filters),
      z.object({ requests: z.array(summary), nextOffset }),
      { signal },
    ),
  response: (id: string, signal?: AbortSignal) =>
    request(endpointPath(id) + "/response", responseEnvelope, { signal }),
  saveResponse: (id: string, response: ResponseConfig | null) =>
    request(
      endpointPath(id) + "/response",
      responseEnvelope,
      response
        ? {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(response),
          }
        : { method: "DELETE" },
    ),
  exportHistory: (id: string, filters: Filters) =>
    request(
      endpointPath(id) + "/export" + page(0, filters, 100),
      z.object({
        endpointId: z.string(),
        requests: z.array(summary),
        nextOffset,
      }),
    ),
  replays: (id: string, requestId: string, signal?: AbortSignal) =>
    request(
      endpointPath(id) + `/requests/${requestId}/replays`,
      z.object({ enabled: z.boolean(), attempts: z.array(attempt) }),
      { signal },
    ),
  replay: (
    id: string,
    requestId: string,
    token: string,
    destination: string,
    headers: [string, string][],
  ) =>
    request(endpointPath(id) + `/requests/${requestId}/replays`, attempt, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ destination, headers, confirmed: true }),
    }),
  details: (id: string, requestId: string, signal?: AbortSignal) =>
    request(
      endpointPath(id) + `/requests/${encodeURIComponent(requestId)}`,
      details,
      { signal },
    ),
};

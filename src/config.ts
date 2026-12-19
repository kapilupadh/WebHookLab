import { isIP } from "node:net";
import { z } from "zod";

const positiveInteger = (max: number, fallback: number) =>
  z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.number().int().max(max))
    .optional()
    .transform((value) => value ?? fallback);

const httpOrigin = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = new URL(value);
  return (
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    url.pathname === "/"
  );
}, "Expected an HTTP(S) origin without credentials, path, query or fragment");

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).optional(),
  ALLOW_REGISTRATION: z.enum(["true", "false"]).optional(),
  TRUSTED_PROXY_CIDRS: z.string().max(512).optional(),
  MAX_USERS: positiveInteger(1000, 8),
  ENDPOINTS_PER_USER: positiveInteger(1000, 4),
  SESSION_HOURS: positiveInteger(168, 12),
  RETENTION_DAYS: z
    .string()
    .regex(/^(0|[1-9]\d*)$/)
    .transform(Number)
    .pipe(z.number().int().max(365))
    .optional()
    .transform((value) => value ?? 0),
  ENDPOINT_STORAGE_MIB: positiveInteger(256, 16),
  DATABASE_STORAGE_MIB: positiveInteger(16384, 1024),
  UPLOAD_CONCURRENCY: positiveInteger(32, 8),
  UPLOADS_PER_ENDPOINT: positiveInteger(32, 2),
  UPLOAD_IDLE_MS: positiveInteger(25000, 5000),
  UPLOAD_DEADLINE_MS: positiveInteger(29000, 20000),
  UPLOAD_MIN_BYTES_PER_SECOND: z
    .string()
    .regex(/^(0|[1-9]\d*)$/)
    .transform(Number)
    .pipe(z.number().int().max(1048576))
    .optional()
    .transform((value) => value ?? 1024),
  INGEST_PER_MINUTE: positiveInteger(6000, 120),
  HOST: z.string().trim().min(1).default("127.0.0.1"),
  PORT: positiveInteger(65535, 3000),
  API_BASE_URL: httpOrigin.optional(),
  DASHBOARD_ORIGIN: httpOrigin.optional(),
  REPLAY_TOKEN: z
    .string()
    .regex(/^[A-Za-z0-9_-]{32,256}$/)
    .optional(),
  REPLAY_ALLOWED_ORIGINS: z.string().max(2048).optional(),
  DATABASE_PATH: z.string().trim().min(1).default("./data/webhooklab.sqlite"),
  MAX_BODY_BYTES: positiveInteger(10 * 1024 * 1024, 1024 * 1024),
  MAX_ENDPOINTS: positiveInteger(1000, 32),
  REQUESTS_PER_ENDPOINT: positiveInteger(1000, 100),
});

export const maxHeaderBytes = 16 * 1024;
export const maxTargetBytes = 8 * 1024;

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const result = schema.safeParse(env);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join("."));
    throw new Error(
      `Invalid configuration: ${[...new Set(fields)].join(", ")}`,
    );
  }
  const values = result.data;
  const production = values.NODE_ENV === "production";
  const apiBaseUrl = new URL(
    values.API_BASE_URL ?? `http://127.0.0.1:${values.PORT}`,
  ).origin;
  const dashboardOrigin = values.DASHBOARD_ORIGIN
    ? new URL(values.DASHBOARD_ORIGIN).origin
    : undefined;
  const trustedProxies = (values.TRUSTED_PROXY_CIDRS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  for (const entry of trustedProxies) {
    const [ip, bits, extra] = entry.split("/");
    const family = isIP(ip ?? "");
    if (
      !family ||
      extra !== undefined ||
      (bits !== undefined &&
        (!/^[1-9]\d*$/.test(bits) || Number(bits) > (family === 4 ? 32 : 128)))
    ) {
      throw new Error("Invalid configuration: TRUSTED_PROXY_CIDRS");
    }
  }
  if (
    production &&
    (!apiBaseUrl.startsWith("https://") ||
      !trustedProxies.length ||
      (dashboardOrigin && dashboardOrigin !== apiBaseUrl) ||
      values.DATABASE_PATH === ":memory:")
  ) {
    throw new Error(
      "Invalid configuration: production requires an HTTPS API_BASE_URL, explicit trusted proxies, same-origin dashboard and persistent SQLite",
    );
  }
  if (!production && !["127.0.0.1", "::1", "localhost"].includes(values.HOST)) {
    throw new Error("Invalid configuration: development HOST must be loopback");
  }
  if (
    values.ENDPOINT_STORAGE_MIB * 1024 * 1024 <
    values.MAX_BODY_BYTES + 128 * 1024
  ) {
    throw new Error(
      "Invalid configuration: ENDPOINT_STORAGE_MIB must cover MAX_BODY_BYTES plus metadata",
    );
  }
  // Development can use a smaller shared endpoint pool for local testing.
  if (
    production &&
    values.MAX_USERS * values.ENDPOINTS_PER_USER > values.MAX_ENDPOINTS
  ) {
    throw new Error(
      "Invalid configuration: MAX_ENDPOINTS must cover MAX_USERS × ENDPOINTS_PER_USER in production",
    );
  }
  if (
    values.MAX_ENDPOINTS * values.ENDPOINT_STORAGE_MIB >
    values.DATABASE_STORAGE_MIB * 0.75
  ) {
    throw new Error(
      "Invalid configuration: endpoint storage budgets must leave at least 25% of database capacity unallocated",
    );
  }
  if (
    values.UPLOADS_PER_ENDPOINT > values.UPLOAD_CONCURRENCY ||
    values.UPLOAD_IDLE_MS >= values.UPLOAD_DEADLINE_MS ||
    values.UPLOAD_CONCURRENCY * values.MAX_BODY_BYTES > 64 * 1024 * 1024
  ) {
    throw new Error(
      "Invalid configuration: inconsistent upload concurrency, timeouts or memory budget",
    );
  }
  return {
    host: values.HOST,
    port: values.PORT,
    apiBaseUrl,
    dashboardOrigin,
    production,
    trustedProxies,
    registration:
      values.ALLOW_REGISTRATION === undefined
        ? !production
        : values.ALLOW_REGISTRATION === "true",
    maxUsers: values.MAX_USERS,
    endpointsPerUser: values.ENDPOINTS_PER_USER,
    sessionHours: values.SESSION_HOURS,
    retentionDays: values.RETENTION_DAYS,
    endpointStorageBytes: values.ENDPOINT_STORAGE_MIB * 1024 * 1024,
    databaseStorageBytes: values.DATABASE_STORAGE_MIB * 1024 * 1024,
    uploads: {
      global: values.UPLOAD_CONCURRENCY,
      perEndpoint: values.UPLOADS_PER_ENDPOINT,
      idleMs: values.UPLOAD_IDLE_MS,
      deadlineMs: values.UPLOAD_DEADLINE_MS,
      minBytesPerSecond: values.UPLOAD_MIN_BYTES_PER_SECOND,
    },
    ingestPerMinute: values.INGEST_PER_MINUTE,
    replayToken: production ? undefined : values.REPLAY_TOKEN,
    replayOrigins: production ? undefined : values.REPLAY_ALLOWED_ORIGINS,
    databasePath: values.DATABASE_PATH,
    maxBodyBytes: values.MAX_BODY_BYTES,
    maxEndpoints: values.MAX_ENDPOINTS,
    requestsPerEndpoint: values.REQUESTS_PER_ENDPOINT,
  };
}

export type Config = ReturnType<typeof readConfig>;

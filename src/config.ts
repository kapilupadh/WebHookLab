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
  MAX_ENDPOINTS: positiveInteger(1000, 100),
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
  return {
    host: values.HOST,
    port: values.PORT,
    apiBaseUrl: new URL(
      values.API_BASE_URL ?? `http://127.0.0.1:${values.PORT}`,
    ).origin,
    dashboardOrigin:
      values.DASHBOARD_ORIGIN === undefined
        ? undefined
        : new URL(values.DASHBOARD_ORIGIN).origin,
    replayToken:
      env.NODE_ENV === "production" ? undefined : values.REPLAY_TOKEN,
    replayOrigins:
      env.NODE_ENV === "production" ? undefined : values.REPLAY_ALLOWED_ORIGINS,
    databasePath: values.DATABASE_PATH,
    maxBodyBytes: values.MAX_BODY_BYTES,
    maxEndpoints: values.MAX_ENDPOINTS,
    requestsPerEndpoint: values.REQUESTS_PER_ENDPOINT,
  };
}

export type Config = ReturnType<typeof readConfig>;

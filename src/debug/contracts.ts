import { validateHeaderName, validateHeaderValue } from "node:http";
import { z } from "zod";
import { HttpError, pagination } from "../http.ts";

export const headerPair = z
  .tuple([z.string().min(1).max(128), z.string().max(2048)])
  .refine(([name, value]) => {
    try {
      validateHeaderName(name);
      validateHeaderValue(name, value);
      return true;
    } catch {
      return false;
    }
  }, "Invalid header name or value");

export const bodylessStatus = (status: number) =>
  [204, 205, 304].includes(status);
export const responseConfig = z
  .strictObject({
    status: z.number().int().min(200).max(599),
    contentType: z
      .string()
      .max(128)
      .regex(
        /^(text\/plain|application\/(?:json|[a-z0-9.+-]+\+json))(?:; charset=utf-8)?$/i,
      )
      .nullable(),
    body: z
      .string()
      .refine(
        (value) => Buffer.byteLength(value) <= 16_384,
        "Response body exceeds 16 KiB",
      ),
    headers: z.array(headerPair).max(12),
  })
  .superRefine((config, context) => {
    if (config.body && (bodylessStatus(config.status) || !config.contentType)) {
      context.addIssue({
        code: "custom",
        path: ["body"],
        message:
          "This response needs an allowed content type and a status that permits a body",
      });
    }
    const names = new Set<string>();
    for (const [name] of config.headers) {
      const key = name.toLowerCase();
      if (
        !/^x-(?!accel-|forwarded-|webhooklab-|content-type-options$|frame-options$|xss-protection$)[a-z0-9-]+$/.test(
          key,
        ) ||
        names.has(key)
      ) {
        context.addIssue({
          code: "custom",
          path: ["headers"],
          message: "Use unique X-* headers outside reserved namespaces",
        });
      }
      names.add(key);
    }
  });
export type ResponseConfig = z.infer<typeof responseConfig>;

const filtersSchema = z.strictObject({
  method: z
    .string()
    .regex(/^[A-Z-]{1,24}$/)
    .optional(),
  from: z.iso.datetime({ precision: 3 }).optional(),
  to: z.iso.datetime({ precision: 3 }).optional(),
  contentType: z
    .string()
    .max(128)
    .regex(/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i)
    .optional(),
  q: z.string().trim().min(1).max(160).optional(),
});
export type Filters = z.infer<typeof filtersSchema>;

export function requestFilters(target: string) {
  const index = target.indexOf("?");
  const query = new URLSearchParams(index < 0 ? "" : target.slice(index));
  const page = new URLSearchParams();
  const filters = new URLSearchParams();
  for (const [key, value] of query) {
    if (key === "limit" || key === "offset") page.append(key, value);
    else {
      if (
        filters.has(key) ||
        !["method", "from", "to", "contentType", "q"].includes(key)
      )
        throw new HttpError(
          400,
          "invalid_filters",
          "Unknown or duplicate request filter",
        );
      filters.append(key, value);
    }
  }
  const result = filtersSchema.safeParse(Object.fromEntries(filters));
  if (
    !result.success ||
    (result.data.from && result.data.to && result.data.from > result.data.to)
  ) {
    throw new HttpError(
      400,
      "invalid_filters",
      "Invalid method, media type, search term or UTC date range",
    );
  }
  return { filters: result.data, ...pagination(`?${page}`) };
}

export function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new HttpError(
      400,
      "invalid_configuration",
      issue
        ? `${issue.path.join(".") || "Input"}: ${issue.message}`
        : "Invalid input",
    );
  }
  return result.data;
}

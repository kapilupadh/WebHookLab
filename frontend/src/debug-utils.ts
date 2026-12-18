import type { RequestDetails } from "./api";

const defaultHeaders = new Set([
  "accept",
  "content-type",
  "content-encoding",
  "content-language",
]);

export function pairs(raw: string[]): [string, string][] {
  return raw.flatMap((key, index) =>
    index % 2 === 0 ? [[key, raw[index + 1] ?? ""]] : [],
  );
}

export function selectedHeaders(raw: string[], includeSecrets = false) {
  return pairs(raw).filter(
    ([name]) => includeSecrets || defaultHeaders.has(name.toLowerCase()),
  );
}

export function exportRequest(request: RequestDetails, includeSecrets = false) {
  return {
    ...request,
    rawHeaders: selectedHeaders(request.rawHeaders, includeSecrets).flat(),
    rawTrailers: selectedHeaders(request.rawTrailers, includeSecrets).flat(),
  };
}

export function downloadJson(name: string, value: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function parseHeaders(text: string): [string, string][] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => {
      const colon = line.indexOf(":");
      if (colon < 1)
        throw new Error("Enter one header per line in Name: value format.");
      const key = line.slice(0, colon).trim();
      const value = line.slice(colon + 1).trim();
      if (
        !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key) ||
        /[^\t\x20-\x7e\xa0-\xff]/.test(value)
      ) {
        throw new Error(
          "A header name or value contains an invalid character.",
        );
      }
      return [key, value];
    });
}

const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";

export function curlCommand(
  request: RequestDetails,
  destination: string,
  includeSecrets = false,
) {
  const url = new URL(destination);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    !/^[A-Z-]{1,24}$/.test(request.method)
  )
    throw new Error(
      "Use an HTTP(S) destination without credentials or a fragment.",
    );
  const connectionOptions = pairs(request.rawHeaders)
    .filter(([name]) => name.toLowerCase() === "connection")
    .flatMap(([, value]) =>
      value
        .toLowerCase()
        .split(",")
        .map((part) => part.trim()),
    );
  const headers = selectedHeaders(request.rawHeaders, includeSecrets).filter(
    ([name, value]) =>
      /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) &&
      !/[\r\n\0]/.test(value) &&
      !connectionOptions.includes(name.toLowerCase()) &&
      !/^(?:host|content-length|expect|te|trailer|connection|keep-alive|proxy-.*|transfer-encoding|upgrade|forwarded|x-forwarded-.*|x-webhooklab-.*)$/i.test(
        name,
      ),
  );
  if (request.method === "HEAD" && request.bodyBytes)
    throw new Error(
      "cURL export does not support captured HEAD requests with a body.",
    );
  const args = [
    "curl",
    "--disable",
    "--globoff",
    "--proto",
    quote("=http,https"),
    "--request",
    quote(request.method),
  ];
  if (request.method === "HEAD") args.push("--head");
  for (const [key, value] of headers)
    args.push("--header", quote(value ? `${key}: ${value}` : `${key};`));
  if (request.bodyBytes) {
    if (!headers.some(([name]) => name.toLowerCase() === "content-type"))
      args.push("--header", quote("Content-Type:"));
    args.push("--data-binary", quote(`@webhook-${request.id}.bin`));
  }
  args.push("--url", quote(url.href));
  return args.join(" ");
}

export function previewPayload(text: string | null) {
  if (text === null) return null;
  const max = 12_000;
  let preview = text.slice(0, max);
  if (text.length <= max) {
    try {
      preview = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      /* Show original text. */
    }
  }
  return preview.length > max || text.length > max
    ? preview.slice(0, max) + "\n[Preview truncated]"
    : preview;
}

export async function digestBody(base64: string) {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

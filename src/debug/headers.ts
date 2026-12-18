// Allow only ordinary representation headers by default. Unknown names may
// carry secrets even when they do not resemble credential headers.
export const defaultHeaderNames = new Set([
  "accept",
  "content-type",
  "content-encoding",
  "content-language",
]);

export function headerPairs(raw: string[]): [string, string][] {
  return raw.flatMap((name, index) =>
    index % 2 === 0 ? [[name, raw[index + 1] ?? ""]] : [],
  );
}

export function sendableHeader(name: string) {
  const key = name.toLowerCase();
  return !/^(?:host|content-length|expect|te|trailer|connection|keep-alive|proxy-.*|transfer-encoding|upgrade|forwarded|x-forwarded-.*|x-webhooklab-.*)$/i.test(
    key,
  );
}

export function replayHeaders(
  original: [string, string][],
  edited?: [string, string][],
) {
  const connectionOptions = new Set(
    [...original, ...(edited ?? [])]
      .filter(([name]) => name.toLowerCase() === "connection")
      .flatMap(([, value]) =>
        value
          .toLowerCase()
          .split(",")
          .map((part) => part.trim()),
      ),
  );
  const headers =
    edited ??
    original.filter(([name]) => defaultHeaderNames.has(name.toLowerCase()));
  return headers.filter(
    ([name]) =>
      sendableHeader(name) && !connectionOptions.has(name.toLowerCase()),
  );
}

import { describe, expect, it } from "vitest";
import { readConfig } from "../src/config.ts";
import { requestFilters, responseConfig } from "../src/debug/contracts.ts";
import { replayHeaders } from "../src/debug/headers.ts";
import {
  allowedReplayOrigins,
  replayBodyLimit,
  validateReplay,
} from "../src/debug/replay.ts";

describe("Phase 3 request boundaries", () => {
  it("rejects inverted dates, imprecise date strings, unknown filters and invalid pagination", () => {
    for (const query of [
      "from=2026-12-18T00:00:00.000Z&to=2026-12-17T23:59:59.999Z",
      "from=2026-12-18T00:00:00Z",
      "from=2026-12-18T00:00:00.000%2B01:00",
      "method=POST&method=GET",
      "__proto__=x",
      "limit=100&limit=99",
      "offset=1000",
      "limit=101",
    ])
      expect(() => requestFilters(`/requests?${query}`)).toThrow();
    expect(
      requestFilters(
        "/requests?limit=100&offset=999&method=POST&contentType=APPLICATION%2FJSON&q=%25_",
      ),
    ).toEqual({
      limit: 100,
      offset: 999,
      filters: { method: "POST", contentType: "APPLICATION/JSON", q: "%_" },
    });
  });

  it("measures response body limits in UTF-8 bytes and validates bodyless responses and unique header names", () => {
    const base = {
      status: 200,
      contentType: "text/plain",
      body: "é".repeat(8192),
      headers: [["X-Trace", "ok"]],
    };
    expect(responseConfig.safeParse(base).success).toBe(true);
    for (const invalid of [
      { ...base, body: base.body + "é" },
      { ...base, contentType: null },
      {
        ...base,
        headers: [
          ["X-Trace", "a"],
          ["x-trace", "b"],
        ],
      },
      { ...base, headers: [["X-Accel-Redirect", "/internal"]] },
      { ...base, status: 205 },
      { ...base, status: 304 },
    ])
      expect(responseConfig.safeParse(invalid).success).toBe(false);
    expect(
      responseConfig.safeParse({
        ...base,
        status: 205,
        body: "",
        contentType: null,
      }).success,
    ).toBe(true);
  });

  it("disables production replay and blocks illegal methods, bodies and connection-nominated headers", () => {
    expect(
      readConfig({
        NODE_ENV: "production",
        API_BASE_URL: "https://webhooks.example.com",
        TRUSTED_PROXY_CIDRS: "127.0.0.1",
        REPLAY_TOKEN: "x".repeat(40),
        REPLAY_ALLOWED_ORIGINS: "https://allowed.example.com",
      }),
    ).toMatchObject({ replayToken: undefined, replayOrigins: undefined });
    const url = "https://allowed.example.com/target";
    const origins = allowedReplayOrigins("https://allowed.example.com");
    const validate = (method: string, size: number) =>
      validateReplay(
        url,
        method,
        Buffer.alloc(size),
        origins,
        "http://127.0.0.1",
      );
    expect(() => validate("TRACE", 0)).toThrow();
    expect(() => validate("HEAD", 1)).toThrow();
    expect(() => validate("POST", replayBodyLimit + 1)).toThrow();
    expect(validate("POST", replayBodyLimit).href).toBe(url);
    expect(
      replayHeaders(
        [["Connection", " x-nominated "]],
        [
          ["X-Nominated", "drop"],
          ["Host", "other"],
          ["Transfer-Encoding", "chunked"],
          ["Content-Length", "123"],
          ["Connection", "x-other"],
          ["X-Other", "drop"],
          ["X-Trace", "keep"],
        ],
      ),
    ).toEqual([["X-Trace", "keep"]]);
  });
});

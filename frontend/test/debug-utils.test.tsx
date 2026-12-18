import { describe, expect, it } from "vitest";
import type { RequestDetails } from "../src/api";
import {
  curlCommand,
  exportRequest,
  parseHeaders,
  previewPayload,
} from "../src/debug-utils";

const capture: RequestDetails = {
  id: "a".repeat(48),
  endpointId: "b".repeat(48),
  method: "PATCH",
  path: "/w/test",
  receivedAt: "2026-12-18T08:00:00.000Z",
  query: [["a", "b"]],
  rawQuery: "a=b",
  contentType: "application/octet-stream",
  bodyBytes: 3,
  bodyBase64: "AP9V",
  bodyText: null,
  rawHeaders: [
    "Content-Type",
    "application/octet-stream",
    "Cookie",
    "private",
    "Authorization",
    "Bearer secret",
    "X-Custom",
    "some'$(literal)",
    "Host",
    "original.invalid",
  ],
  rawTrailers: ["X-Secret", "private trailer"],
};

describe("safe request exports", () => {
  it("preserves body bytes in exported JSON and removes sensitive headers and trailers by default", () => {
    const exported = JSON.parse(JSON.stringify(exportRequest(capture)));
    expect(exported.bodyBase64).toBe(capture.bodyBase64);
    expect(exported.rawHeaders).toEqual([
      "Content-Type",
      "application/octet-stream",
    ]);
    expect(exported.rawTrailers).toEqual([]);
    expect(exportRequest(capture, true).rawHeaders).toContain("Bearer secret");
  });
  it("generates binary-safe POSIX cURL with shell quoting and strips routing headers", () => {
    const command = curlCommand(
      capture,
      "https://receiver.example.com/path?x=a&y=b",
      true,
    );
    expect(command).toContain("--request 'PATCH'");
    expect(command).toContain(`--data-binary '@webhook-${capture.id}.bin'`);
    expect(command).toContain(
      "--url 'https://receiver.example.com/path?x=a&y=b'",
    );
    expect(command).toContain("'X-Custom: some'\"'\"'$(literal)'");
    expect(command).not.toContain("original.invalid");
    expect(curlCommand(capture, "https://receiver.example.com")).not.toMatch(
      /Bearer secret|Cookie/,
    );
    expect(() => curlCommand(capture, "file:///etc/passwd")).toThrow();
  });
  it("formats JSON as plain text, caps previews, and rejects invalid header syntax", () => {
    expect(previewPayload('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(previewPayload("x".repeat(13_000))).toContain("[Preview truncated]");
    expect(() => parseHeaders("Bad Header: value")).toThrow();
  });
});

it("uses cURL HEAD mode only for bodyless HEAD requests and strips nominated headers", () => {
  const destination = "https://receiver.example.com/capture";
  expect(() =>
    curlCommand({ ...capture, method: "HEAD" }, destination),
  ).toThrow(/HEAD requests with a body/);
  const head = curlCommand(
    {
      ...capture,
      method: "HEAD",
      bodyBytes: 0,
      bodyBase64: "",
      rawHeaders: [
        "Connection",
        "X-Trace",
        "X-Trace",
        "drop-this",
        "X-Other",
        "keep-this",
      ],
    },
    destination,
    true,
  );
  expect(head).toContain("--head");
  expect(head).not.toContain("--data-binary");
  expect(head).not.toContain("drop-this");
  expect(head).toContain("keep-this");
});

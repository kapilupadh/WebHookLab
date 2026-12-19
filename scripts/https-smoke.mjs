import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline/promises";

const url = new URL(process.env.SMOKE_ORIGIN ?? "https://localhost:8443");
assert.equal(url.protocol, "https:");
assert.ok(
  ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname),
  "Use only a disposable loopback HTTPS deployment",
);
const origin = url.origin;

async function send(route, options = {}) {
  return fetch(origin + route, {
    signal: AbortSignal.timeout(5000),
    redirect: "error",
    ...options,
  });
}

async function register() {
  const suffix = randomBytes(8).toString("hex");
  const result = await send("/api/auth/register", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      email: `smoke-${suffix}@example.test`,
      password: randomBytes(24).toString("hex"),
    }),
  });
  assert.equal(result.status, 201);
  const cookie = result.headers.getSetCookie()[0];
  assert.ok(
    /^__Host-webhooklab=.*; Path=\/;.*HttpOnly; Secure; SameSite=Lax/i.test(
      cookie ?? "",
    ),
    "Session cookie lacks the expected flags",
  );
  return {
    Cookie: cookie.split(";")[0],
    Origin: origin,
    "X-CSRF-Token": (await result.json()).csrfToken,
  };
}

const pauseForRestart = process.argv.slice(2).includes("--pause-for-restart");
if (pauseForRestart && !process.stdin.isTTY) {
  throw new Error("--pause-for-restart requires an interactive terminal");
}

const alice = await register();
const bob = await register();
assert.equal((await send("/api/health")).status, 200);
assert.equal((await send("/api/ready")).status, 200);
assert.equal((await send("/api/metrics")).status, 404);
assert.equal(
  (
    await send("/api/endpoints", {
      method: "POST",
      headers: { Origin: origin, Cookie: alice.Cookie },
    })
  ).status,
  403,
);
assert.equal(
  (
    await send("/api/endpoints", {
      method: "POST",
      headers: { ...alice, Origin: "https://foreign.example.test" },
    })
  ).status,
  403,
);
const created = await send("/api/endpoints", {
  method: "POST",
  headers: alice,
});
assert.equal(created.status, 201);
const { id, receiverUrl } = await created.json();
assert.equal(new URL(receiverUrl).origin, origin);
const endpoint = `/api/endpoints/${id}`;
assert.equal((await send(endpoint, { headers: bob })).status, 404);
assert.equal((await send(endpoint + "/events", { headers: bob })).status, 404);

const custom = {
  status: 202,
  contentType: "text/plain",
  body: "smoke response",
  headers: [["X-Smoke-Response", "configured"]],
};
const configured = await send(endpoint + "/response", {
  method: "PUT",
  headers: { ...alice, "Content-Type": "application/json" },
  body: JSON.stringify(custom),
});
assert.equal(configured.status, 200);

const close = new AbortController();
let requestId;
try {
  const stream = await send(endpoint + "/events", {
    headers: alice,
    signal: AbortSignal.any([close.signal, AbortSignal.timeout(5000)]),
  });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get("content-type") ?? "", /text\/event-stream/);
  const bytes = new Uint8Array([0, 255, 34, 128]);
  const delivered = await send(new URL(receiverUrl).pathname, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Hub-Signature-256": "smoke-example",
    },
    body: bytes,
  });
  assert.equal(delivered.status, custom.status);
  assert.equal(delivered.headers.get("x-smoke-response"), "configured");
  assert.equal(await delivered.text(), custom.body);
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let events = "";
  let notice;
  while (!notice) {
    const { value, done } = await reader.read();
    assert.ok(!done, "Live stream ended before capture notification");
    events += decoder.decode(value, { stream: true });
    assert.ok(
      events.length < 16_384,
      "No notification found in the bounded stream",
    );
    notice = /event: request\.received\ndata: (.*)\n\n/.exec(events);
  }
  requestId = JSON.parse(notice[1]).requestId;
  const history = await send(endpoint + "/requests", { headers: alice });
  assert.equal(history.status, 200);
  assert.ok(
    (await history.json()).requests.some((item) => item.id === requestId),
    "Capture missing from history",
  );
  assert.equal(
    (await send(endpoint + "/requests/" + requestId, { headers: bob })).status,
    404,
  );
  const detail = await send(endpoint + "/requests/" + requestId, {
    headers: alice,
  });
  assert.equal(detail.status, 200);
  const data = await detail.json();
  assert.equal(data.bodyBase64, Buffer.from(bytes).toString("base64"));
  assert.ok(data.rawHeaders.includes("smoke-example"));

  // Verify JSON webhook capture through the live HTTPS proxy.
  const json = '{ "value": "π", "value": 3 }\n';
  const rawQuery = "x=a%2Bb&x=two+words&__proto__=ok&flag";

  const jsonDelivered = await send(
    new URL(receiverUrl).pathname + "?" + rawQuery,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Event": "json-smoke",
      },
      body: json,
    },
  );

  assert.equal(jsonDelivered.status, custom.status);

  const jsonHistory = await send(endpoint + "/requests", {
    headers: alice,
  });
  assert.equal(jsonHistory.status, 200);

  const jsonRequest = (await jsonHistory.json()).requests.find(
    (item) => item.rawQuery === rawQuery,
  );
  assert.ok(jsonRequest, "JSON webhook missing from history");

  const jsonDetail = await send(endpoint + "/requests/" + jsonRequest.id, {
    headers: alice,
  });
  assert.equal(jsonDetail.status, 200);

  const capturedJson = await jsonDetail.json();

  assert.equal(capturedJson.method, "POST");
  assert.equal(capturedJson.rawQuery, rawQuery);
  assert.equal(capturedJson.contentType, "application/json");
  assert.equal(capturedJson.bodyText, json);
  assert.equal(capturedJson.bodyBase64, Buffer.from(json).toString("base64"));
  const replay = await send(endpoint + "/requests/" + requestId + "/replays", {
    headers: alice,
  });
  assert.equal((await replay.json()).enabled, false);
  const rotated = await send(endpoint + "/rotate", {
    method: "POST",
    headers: alice,
  });
  assert.equal(rotated.status, 200);
  assert.ok(
    (await rotated.json()).receiverUrl !== receiverUrl,
    "Receiver URL did not rotate",
  );
  assert.equal(
    (await send(new URL(receiverUrl).pathname, { method: "POST" })).status,
    404,
  );
} finally {
  close.abort();
}
if (pauseForRestart) {
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    await terminal.question(
      "Restart the disposable Compose app, wait for readiness, then press Enter. ",
    );
  } finally {
    terminal.close();
  }
  assert.equal((await send("/api/ready")).status, 200);
  const history = await send(endpoint + "/requests", { headers: alice });
  assert.equal(history.status, 200);
  assert.ok(
    (await history.json()).requests.some((item) => item.id === requestId),
    "Capture missing after restart",
  );
  const response = await send(endpoint + "/response", { headers: alice });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).response, custom);
}

assert.equal(
  (await send("/api/auth/logout", { method: "POST", headers: alice })).status,
  200,
);
assert.equal((await send(endpoint, { headers: alice })).status, 401);
console.log("Loopback HTTPS smoke passed");

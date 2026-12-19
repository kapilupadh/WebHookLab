import { expect, it } from "vitest";
import { openDatabase } from "../src/db/database.ts";
import { readConfig } from "../src/config.ts";
import { createMetrics } from "../src/operations/metrics.ts";
import { createApp } from "../src/app.ts";
import { createServer } from "node:http";
import { exchangeWire } from "./wire.ts";

it("reports bounded aggregate counters and database usage without paths or credentials", async () => {
  const config = readConfig({ DATABASE_PATH: ":memory:" });
  const db = openDatabase(":memory:", config.databaseStorageBytes);
  try {
    const metrics = createMetrics(db, config);
    metrics.request("receiver", 408, 10);
    metrics.request("receiver", null, 2);
    metrics.request("api", 500, 1);
    metrics.replay(true);
    expect(metrics.snapshot()).toMatchObject({
      counters: {
        receiver: { requests: 2, errors: 1, serverErrors: 0, disconnected: 1 },
        api: { requests: 1, errors: 1, serverErrors: 1, disconnected: 0 },
        replay: { attempts: 1, failures: 1 },
      },
      storage: {
        allocatedBytes: expect.any(Number),
        configuredLimitBytes: config.databaseStorageBytes,
      },
    });
    expect(JSON.stringify(metrics.snapshot())).not.toContain(":memory:");
  } finally {
    db.close();
  }
  const instance = createApp(config);
  const server = createServer(instance.app);
  try {
    expect(
      (await exchangeWire(server, "GET /api/metrics HTTP/1.1")).status,
    ).toBe(200);
    expect(
      (
        await exchangeWire(
          server,
          "GET /api/metrics HTTP/1.1",
          Buffer.alloc(0),
          { address: "203.0.113.10" },
        )
      ).status,
    ).toBe(404);
  } finally {
    instance.close();
  }
});

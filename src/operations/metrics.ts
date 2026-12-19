import { statfsSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Config } from "../config.ts";

export function createMetrics(db: DatabaseSync, config: Config) {
  const started = Date.now();
  const counters = {
    api: { requests: 0, errors: 0, serverErrors: 0, disconnected: 0 },
    receiver: { requests: 0, errors: 0, serverErrors: 0, disconnected: 0 },
    replay: { attempts: 0, failures: 0 },
  };
  function storage() {
    const pages = Number(db.prepare("PRAGMA page_count").get()?.page_count);
    const pageSize = Number(db.prepare("PRAGMA page_size").get()?.page_size);
    const limit = Number(
      db.prepare("PRAGMA max_page_count").get()?.max_page_count,
    );
    const free = Number(
      db.prepare("PRAGMA freelist_count").get()?.freelist_count,
    );
    let diskFreeBytes: number | null = null;
    let walBytes: number | null = null;
    if (config.databasePath !== ":memory:") {
      try {
        const stats = statfsSync(dirname(config.databasePath));
        diskFreeBytes = stats.bavail * stats.bsize;
      } catch {
        /* Optional filesystem measurement. */
      }
      try {
        walBytes =
          statSync(config.databasePath + "-wal", { throwIfNoEntry: false })
            ?.size ?? 0;
      } catch {
        /* Optional filesystem measurement. */
      }
    }
    return {
      allocatedBytes: pages * pageSize,
      usedPageBytes: (pages - free) * pageSize,
      pageLimitBytes: limit * pageSize,
      configuredLimitBytes: config.databaseStorageBytes,
      walBytes,
      diskFreeBytes,
    };
  }
  return {
    uptime() {
      return Math.floor((Date.now() - started) / 1000);
    },
    request(
      family: "receiver" | "api",
      status: number | null,
      elapsedMs: number,
    ) {
      const count = counters[family];
      count.requests += 1;
      if (status === null) count.disconnected += 1;
      else if (status >= 400) {
        count.errors += 1;
        if (status >= 500) count.serverErrors += 1;
      }
      if (config.production)
        console.info(
          JSON.stringify({ event: "http_request", family, status, elapsedMs }),
        );
    },
    replay(failed: boolean) {
      counters.replay.attempts += 1;
      if (failed) counters.replay.failures += 1;
    },
    snapshot() {
      return { uptimeSeconds: this.uptime(), counters, storage: storage() };
    },
    warn() {
      const current = storage();
      if (
        (current.diskFreeBytes !== null &&
          current.diskFreeBytes < 128 * 1024 * 1024) ||
        current.usedPageBytes >= config.databaseStorageBytes * 0.85
      ) {
        console.warn(JSON.stringify({ event: "storage_pressure", ...current }));
      }
    },
  };
}

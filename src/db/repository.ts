import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Config } from "../config.ts";

import type { Filters, ResponseConfig } from "../debug/contracts.ts";

export type ReplayResult = {
  status: number | null;
  elapsedMs: number;
  responseBytes: number;
  error: string | null;
};

type Endpoint = { id: string; createdAt: string; receiverId: string };
type Capture = {
  endpointId: string;
  receivedAt: string;
  method: string;
  path: string;
  rawQuery: string | null;
  headers: string[];
  trailers: string[];
  contentType: string | null;
  body: Buffer;
};

type RequestSummary = Omit<Capture, "headers" | "trailers" | "body"> & {
  id: string;
  bodyBytes: number;
};

type RequestRow = RequestSummary & {
  headers: string;
  trailers: string;
  body: Uint8Array;
};

export function createRepository(db: DatabaseSync, config: Config) {
  const endpointColumns =
    "id, created_at AS createdAt, receiver_id AS receiverId";
  const insertEndpoint = db.prepare(`
    INSERT INTO endpoints (id, created_at, owner_id, receiver_id)
    SELECT ?, ?, ?, ? WHERE (SELECT count(*) FROM endpoints) < ?
    AND (SELECT count(*) FROM endpoints WHERE owner_id IS ?) < ?
  `);
  const listEndpoints = db.prepare(`
    SELECT ${endpointColumns} FROM endpoints WHERE owner_id = ?
    ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?
  `);
  const getEndpoint = db.prepare(
    `SELECT ${endpointColumns} FROM endpoints WHERE id = ? AND owner_id = ?`,
  );
  const getReceiver = db.prepare(
    `SELECT ${endpointColumns} FROM endpoints WHERE receiver_id = ?`,
  );
  const rotate = db.prepare(
    `UPDATE endpoints SET receiver_id=? WHERE id=? AND owner_id=? RETURNING ${endpointColumns}`,
  );
  const insertRequest = db.prepare(`
    INSERT INTO requests (id, endpoint_id, received_at, method, path, raw_query, headers, trailers, content_type, body)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const pruneRequests = db.prepare(`
    DELETE FROM requests WHERE endpoint_id = ? AND sequence <= (
      SELECT sequence FROM requests WHERE endpoint_id = ? ORDER BY sequence DESC LIMIT 1 OFFSET ?
    )
  `);
  const summaryColumns = `
    id, endpoint_id AS endpointId, received_at AS receivedAt, method, path,
    raw_query AS rawQuery, content_type AS contentType, length(body) AS bodyBytes
  `;
  const countEndpoints = db.prepare(
    "SELECT count(*) AS total FROM endpoints WHERE owner_id = ?",
  );
  const recentRequests = db.prepare(`
    SELECT ${summaryColumns} FROM requests WHERE endpoint_id IN (SELECT id FROM endpoints WHERE owner_id=?) ORDER BY sequence DESC LIMIT 12
  `);
  const pruneBytes = db.prepare(`
    DELETE FROM requests WHERE endpoint_id=? AND sequence IN (
      SELECT sequence FROM (
        SELECT sequence, sum(length(body) + length(CAST(headers AS BLOB)) + length(CAST(trailers AS BLOB)) +
          length(CAST(path AS BLOB)) + coalesce(length(CAST(raw_query AS BLOB)),0) + 512) OVER (ORDER BY sequence DESC) AS used
        FROM requests WHERE endpoint_id=?
      ) WHERE used > ?
    )
  `);
  const expireRequests = db.prepare(
    "DELETE FROM requests WHERE received_at < ? AND endpoint_id IN (SELECT id FROM endpoints WHERE owner_id IS NOT NULL)",
  );
  const expireReplays = db.prepare(
    "DELETE FROM replay_attempts WHERE attempted_at < ? AND endpoint_id IN (SELECT id FROM endpoints WHERE owner_id IS NOT NULL)",
  );
  const response = db.prepare(
    "SELECT configuration FROM endpoint_responses WHERE endpoint_id = ?",
  );
  const upsertResponse = db.prepare(`
    INSERT INTO endpoint_responses VALUES (?, ?)
    ON CONFLICT(endpoint_id) DO UPDATE SET configuration = excluded.configuration
  `);
  const deleteResponse = db.prepare(
    "DELETE FROM endpoint_responses WHERE endpoint_id = ?",
  );
  const addReplay = db.prepare(`
    INSERT INTO replay_attempts (id,endpoint_id,request_id,destination_origin,method,attempted_at,
      elapsed_ms,status,response_bytes,error) VALUES (?,?,?,?,?,?,?,?,?,?)
  `);
  const pruneReplays = db.prepare(`
    DELETE FROM replay_attempts WHERE endpoint_id = ? AND sequence <= (
      SELECT sequence FROM replay_attempts WHERE endpoint_id = ? ORDER BY sequence DESC LIMIT 1 OFFSET 100
    )
  `);
  const listReplays = db.prepare(`
    SELECT id, request_id AS requestId, destination_origin AS destinationOrigin, method,
      attempted_at AS attemptedAt, elapsed_ms AS elapsedMs, status, response_bytes AS responseBytes, error
    FROM replay_attempts WHERE endpoint_id = ? AND request_id = ? ORDER BY sequence DESC LIMIT 25
  `);
  const getRequest = db.prepare(`
    SELECT ${summaryColumns}, headers, trailers, body FROM requests WHERE endpoint_id = ? AND id = ?
  `);

  return {
    activity(ownerId: string) {
      return {
        totalEndpoints: Number(countEndpoints.get(ownerId)?.total),
        recentRequests: recentRequests.all(ownerId) as RequestSummary[],
      };
    },
    createEndpoint(ownerId: string | null = null) {
      const id = randomBytes(24).toString("hex");
      const endpoint = {
        id,
        receiverId: id,
        createdAt: new Date().toISOString(),
      };
      return insertEndpoint.run(
        id,
        endpoint.createdAt,
        ownerId,
        id,
        config.maxEndpoints,
        ownerId,
        ownerId ? config.endpointsPerUser : config.maxEndpoints,
      ).changes
        ? endpoint
        : undefined;
    },
    listEndpoints(ownerId: string, limit: number, offset: number) {
      return listEndpoints.all(ownerId, limit, offset) as Endpoint[];
    },
    getEndpoint(id: string, ownerId: string) {
      return getEndpoint.get(id, ownerId) as Endpoint | undefined;
    },
    getReceiver(receiverId: string) {
      return getReceiver.get(receiverId) as Endpoint | undefined;
    },
    rotateReceiver(id: string, ownerId: string) {
      return rotate.get(randomBytes(24).toString("hex"), id, ownerId) as
        Endpoint | undefined;
    },
    cleanup() {
      if (!config.retentionDays) return;
      const before = new Date(
        Date.now() - config.retentionDays * 86400_000,
      ).toISOString();
      expireRequests.run(before);
      expireReplays.run(before);
    },
    capture(request: Capture) {
      const id = randomBytes(24).toString("hex");
      db.exec("BEGIN IMMEDIATE");
      try {
        insertRequest.run(
          id,
          request.endpointId,
          request.receivedAt,
          request.method,
          request.path,
          request.rawQuery,
          JSON.stringify(request.headers),
          JSON.stringify(request.trailers),
          request.contentType,
          request.body,
        );
        pruneRequests.run(
          request.endpointId,
          request.endpointId,
          config.requestsPerEndpoint,
        );
        pruneBytes.run(
          request.endpointId,
          request.endpointId,
          config.endpointStorageBytes,
        );
        db.exec("COMMIT");
        return id;
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
    },
    listRequests(
      id: string,
      limit: number,
      offset: number,
      filters: Filters = {},
    ) {
      const conditions = ["endpoint_id = ?"];
      const values: (string | number)[] = [id];
      function filter(value: string | undefined, clause: string) {
        if (value !== undefined) {
          conditions.push(clause);
          values.push(value);
        }
      }
      filter(filters.method, "method = ?");
      filter(filters.from, "received_at >= ?");
      filter(filters.to, "received_at <= ?");
      filter(
        filters.contentType?.toLowerCase(),
        "lower(trim(CASE WHEN instr(content_type, ';') > 0 THEN substr(content_type, 1, instr(content_type, ';') - 1) ELSE content_type END)) = ?",
      );
      filter(filters.q?.toLowerCase(), "instr(lower(path), ?) > 0");
      return db
        .prepare(
          `SELECT ${summaryColumns} FROM requests WHERE ${conditions.join(" AND ")}
        ORDER BY sequence DESC LIMIT ? OFFSET ?`,
        )
        .all(...values, limit, offset) as RequestSummary[];
    },
    response(id: string): ResponseConfig | null {
      const row = response.get(id);
      return row ? JSON.parse(String(row.configuration)) : null;
    },
    saveResponse(id: string, config: ResponseConfig) {
      upsertResponse.run(id, JSON.stringify(config));
    },
    resetResponse(id: string) {
      deleteResponse.run(id);
    },
    addReplay(
      endpointId: string,
      requestId: string,
      destinationOrigin: string,
      method: string,
      attemptedAt: string,
      result: ReplayResult,
    ) {
      const id = randomBytes(24).toString("hex");
      db.exec("BEGIN IMMEDIATE");
      try {
        addReplay.run(
          id,
          endpointId,
          requestId,
          destinationOrigin,
          method,
          attemptedAt,
          result.elapsedMs,
          result.status,
          result.responseBytes,
          result.error,
        );
        pruneReplays.run(endpointId, endpointId);
        db.exec("COMMIT");
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
      return {
        id,
        requestId,
        destinationOrigin,
        method,
        attemptedAt,
        ...result,
      };
    },
    listReplays(endpointId: string, requestId: string) {
      return listReplays.all(endpointId, requestId);
    },
    getRequest(id: string, requestId: string) {
      return getRequest.get(id, requestId) as RequestRow | undefined;
    },
  };
}

export type Repository = ReturnType<typeof createRepository>;

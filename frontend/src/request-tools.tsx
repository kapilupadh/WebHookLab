import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type { RequestDetails, RequestSummary } from "./api";
import { Dialog } from "./debug-controls";
import {
  curlCommand,
  digestBody,
  downloadJson,
  exportRequest,
  pairs,
  parseHeaders,
  previewPayload,
  selectedHeaders,
} from "./debug-utils";
import { formatBytes, QueryError, State, timestamp } from "./ui";

function ReplayDialog({
  request,
  close,
}: {
  request: RequestDetails;
  close: () => void;
}) {
  const client = useQueryClient();
  const queryKey = ["replays", request.endpointId, request.id];
  const [destination, setDestination] = useState("");
  const [token, setToken] = useState("");
  const [headers, setHeaders] = useState(
    selectedHeaders(request.rawHeaders)
      .map((pair) => pair.join(": "))
      .join("\n"),
  );
  const [confirmed, setConfirmed] = useState(false);
  const history = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      api.replays(request.endpointId, request.id, signal),
  });
  const replay = useMutation({
    mutationFn: () =>
      api.replay(
        request.endpointId,
        request.id,
        token,
        destination,
        parseHeaders(headers),
      ),
    onSettled: () => {
      setToken("");
      setConfirmed(false);
      void client.invalidateQueries({ queryKey });
    },
  });
  return (
    <Dialog title="Replay captured request" close={close}>
      <p>
        <strong>{request.method}</strong> <code>{request.path}</code> ·{" "}
        {formatBytes(request.bodyBytes)} ·{" "}
        {request.contentType || "No content type"}
      </p>
      {history.isPending ? (
        <State title="Loading replay availability" kind="loading" />
      ) : history.error ? (
        <QueryError
          error={history.error}
          retry={() => void history.refetch()}
        />
      ) : !history.data.enabled ? (
        <p className="notice">
          Sending is disabled. A local operator must configure a token and HTTPS
          allowlist.
        </p>
      ) : (
        <form
          className="debug-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (confirmed && !replay.isPending) replay.mutate();
          }}
        >
          <label>
            Destination URL
            <input
              type="url"
              value={destination}
              required
              maxLength={2048}
              onChange={(e) => {
                setDestination(e.target.value);
                setConfirmed(false);
              }}
              placeholder="https://your-allowlisted-host/path"
            />
          </label>
          <label>
            Outbound headers
            <textarea
              rows={4}
              value={headers}
              onChange={(e) => {
                setHeaders(e.target.value);
                setConfirmed(false);
              }}
            />
          </label>
          <p className="muted">
            Only ordinary content headers are prefilled. Review your edits
            before sending. The captured body is sent unchanged.
          </p>
          <label>
            Operator token
            <input
              type="password"
              autoComplete="off"
              required
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </label>
          <label className="debug-check">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />{" "}
            I authorize one outbound request to this destination.
          </label>
          <button
            type="submit"
            className="button primary"
            disabled={!confirmed || replay.isPending}
          >
            {replay.isPending ? "Sending…" : "Confirm and send"}
          </button>
        </form>
      )}
      {replay.error && (
        <p role="alert" className="notice">
          {replay.error.message}
        </p>
      )}
      {replay.data && (
        <p role="status" className="notice">
          {replay.data.status
            ? `HTTP ${replay.data.status}`
            : "No HTTP response"}{" "}
          · {replay.data.elapsedMs} ms
          {replay.data.error ? ` · ${replay.data.error}` : ""}
        </p>
      )}
      <h3>Replay attempts</h3>
      {history.data?.attempts.length ? (
        <ul className="attempts">
          {history.data.attempts.map((attempt) => (
            <li key={attempt.id}>
              <strong>
                {attempt.method} {attempt.destinationOrigin}
              </strong>
              <p className="muted">
                {timestamp(attempt.attemptedAt)} ·{" "}
                {attempt.status ? `HTTP ${attempt.status}` : "No HTTP response"}{" "}
                · {attempt.elapsedMs} ms · {formatBytes(attempt.responseBytes)}
              </p>
              {attempt.error && <p>{attempt.error}</p>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No replay attempts recorded.</p>
      )}
    </Dialog>
  );
}

function ExportDialog({
  request,
  close,
}: {
  request: RequestDetails;
  close: () => void;
}) {
  const [secrets, setSecrets] = useState(false);
  const [destination, setDestination] = useState("");
  const [command, setCommand] = useState("");
  const [message, setMessage] = useState("");
  return (
    <Dialog title="Export request" close={close}>
      <p>
        JSON includes the exact Base64 body and captured query. These fields can
        contain secrets.
      </p>
      <label className="debug-check">
        <input
          type="checkbox"
          checked={secrets}
          onChange={(e) => {
            setSecrets(e.target.checked);
            setCommand("");
            setMessage("");
          }}
        />{" "}
        Include sensitive and custom headers
      </label>
      <div className="debug-actions">
        <button
          className="button secondary"
          onClick={() => {
            downloadJson(
              `webhook-${request.id}.json`,
              exportRequest(request, secrets),
            );
            setMessage("Request JSON ready.");
          }}
        >
          Download request JSON
        </button>
      </div>
      <h3>Generate a cURL command</h3>
      <p className="muted">
        For POSIX shells such as bash and zsh. For requests with a body, put the
        exact-byte download from Body or Raw beside your terminal before running
        the command.
      </p>
      <form
        className="debug-form"
        onSubmit={(event) => {
          event.preventDefault();
          try {
            setCommand(curlCommand(request, destination, secrets));
            setMessage("");
          } catch (error) {
            setCommand("");
            setMessage(
              error instanceof Error
                ? error.message
                : "Could not build the command.",
            );
          }
        }}
      >
        <label>
          Destination URL
          <input
            type="url"
            value={destination}
            required
            onChange={(e) => {
              setDestination(e.target.value);
              setCommand("");
            }}
          />
        </label>
        <button type="submit" className="button secondary">
          Generate command
        </button>
      </form>
      {command && (
        <>
          <pre className="payload">
            <code>{command}</code>
          </pre>
          <button
            className="button secondary"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(command);
                setMessage("Command copied.");
              } catch {
                setMessage(
                  "Clipboard unavailable. Select and copy the command.",
                );
              }
            }}
          >
            Copy command
          </button>
        </>
      )}
      {message && (
        <p role="status" className="notice">
          {message}
        </p>
      )}
    </Dialog>
  );
}

type FieldPair = [string, string];
type Difference = {
  key: string;
  left: string | undefined;
  right: string | undefined;
};
function compareFields(
  left: FieldPair[],
  right: FieldPair[],
  caseInsensitive = false,
): Difference[] {
  function group(fields: FieldPair[]) {
    const grouped = new Map<string, string[]>();
    for (const [key, value] of fields) {
      const name = caseInsensitive ? key.toLowerCase() : key;
      grouped.set(name, [...(grouped.get(name) ?? []), value]);
    }
    return grouped;
  }
  const a = group(left);
  const b = group(right);
  return [...new Set([...a.keys(), ...b.keys()])].flatMap((name) => {
    const old = a.get(name) ?? [];
    const next = b.get(name) ?? [];
    return Array.from(
      { length: Math.max(old.length, next.length) },
      (_, index) => ({
        key:
          old.length > 1 || next.length > 1 ? `${name} [${index + 1}]` : name,
        left: old[index],
        right: next[index],
      }),
    );
  });
}

function DifferenceRows({ rows }: { rows: Difference[] }) {
  if (!rows.length) return <p className="muted">No fields.</p>;
  return (
    <dl className="differences">
      {rows.map(({ key, left, right }, index) => {
        const state =
          left === right
            ? "Same"
            : left === undefined
              ? "+ Added"
              : right === undefined
                ? "− Removed"
                : "≠ Changed";
        return (
          <div key={index} className={left === right ? "" : "difference"}>
            <dt>
              {key} <small>{state}</small>
            </dt>
            <dd>
              <span className="muted">Selected</span>
              <pre>{left ?? "—"}</pre>
            </dd>
            <dd>
              <span className="muted">Compared</span>
              <pre>{right ?? "—"}</pre>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function ComparisonResult({
  left,
  right,
}: {
  left: RequestDetails;
  right: RequestDetails;
}) {
  const binary = left.bodyText === null || right.bodyText === null;
  const hashes = useQuery({
    queryKey: ["compare-hashes", left.id, right.id],
    enabled: binary,
    queryFn: () =>
      Promise.all([
        left.bodySha256 ?? digestBody(left.bodyBase64),
        right.bodySha256 ?? digestBody(right.bodyBase64),
      ]),
    retry: false,
  });
  const payload = (request: RequestDetails, index: number) =>
    binary
      ? `${formatBytes(request.bodyBytes)} · SHA-256 ${hashes.data?.[index] ?? (hashes.isError ? "unavailable" : "calculating…")}`
      : previewPayload(request.bodyText) || "(empty body)";
  return (
    <>
      <h3>Request metadata</h3>
      <DifferenceRows
        rows={compareFields(
          [
            ["Method", left.method],
            ["Path", left.path],
            ["Content type", left.contentType ?? ""],
          ],
          [
            ["Method", right.method],
            ["Path", right.path],
            ["Content type", right.contentType ?? ""],
          ],
        )}
      />
      <h3>Query parameters</h3>
      <DifferenceRows rows={compareFields(left.query, right.query)} />
      <h3>Headers</h3>
      <DifferenceRows
        rows={compareFields(
          pairs(left.rawHeaders),
          pairs(right.rawHeaders),
          true,
        )}
      />
      <h3>Payload</h3>
      <p className="muted">
        {left.bodyBase64 === right.bodyBase64
          ? "Exact bytes match."
          : "Exact bytes differ."}
        {binary && " At least one body has no UTF-8 preview."}
      </p>
      <div className="payload-comparison">
        <pre className="payload">{payload(left, 0)}</pre>
        <pre className="payload">{payload(right, 1)}</pre>
      </div>
    </>
  );
}

function CompareDialog({
  request,
  rows,
  close,
}: {
  request: RequestDetails;
  rows: RequestSummary[];
  close: () => void;
}) {
  const [other, setOther] = useState("");
  const select = useId();
  const options = rows.filter(
    (row) => row.endpointId === request.endpointId && row.id !== request.id,
  );
  const detail = useQuery({
    queryKey: ["request", request.endpointId, other],
    enabled: Boolean(other),
    queryFn: ({ signal }) => api.details(request.endpointId, other, signal),
  });
  return (
    <Dialog title="Compare requests" close={close}>
      <label htmlFor={select}>
        Compare with a request from the current history page
      </label>
      <select
        id={select}
        value={other}
        onChange={(e) => setOther(e.target.value)}
      >
        <option value="">
          {options.length
            ? "Choose a captured request"
            : "No other requests on this page"}
        </option>
        {options.map((row) => (
          <option key={row.id} value={row.id}>
            {row.method} {row.path} · {timestamp(row.receivedAt)}
          </option>
        ))}
      </select>
      {other &&
        (detail.isPending ? (
          <State title="Loading comparison" kind="loading" />
        ) : detail.error ? (
          <QueryError
            error={detail.error}
            retry={() => void detail.refetch()}
          />
        ) : (
          <ComparisonResult left={request} right={detail.data} />
        ))}
    </Dialog>
  );
}

export function RequestTools({
  request,
  rows,
}: {
  request: RequestDetails;
  rows: RequestSummary[];
}) {
  const [active, setActive] = useState<"replay" | "compare" | "export" | null>(
    null,
  );
  const close = () => setActive(null);
  return (
    <div className="request-tools">
      <button
        className="button secondary small"
        onClick={() => setActive("replay")}
      >
        Replay
      </button>
      <button
        className="button secondary small"
        onClick={() => setActive("compare")}
      >
        Compare
      </button>
      <button
        className="button secondary small"
        onClick={() => setActive("export")}
      >
        Export / cURL
      </button>
      {active === "replay" && <ReplayDialog request={request} close={close} />}
      {active === "compare" && (
        <CompareDialog request={request} rows={rows} close={close} />
      )}
      {active === "export" && <ExportDialog request={request} close={close} />}
    </div>
  );
}

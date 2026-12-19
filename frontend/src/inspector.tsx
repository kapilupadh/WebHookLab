import { useQuery } from "@tanstack/react-query";
import { Copy, Download, FileCode2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, ApiError } from "./api";
import type { RequestDetails, RequestSummary } from "./api";
import { RequestTools } from "./request-tools";
import { pairs } from "./debug-utils";
import { formatBytes, Method, QueryError, State, timestamp } from "./ui";

const previewLimit = 32_000;
const jsonToken =
  /("(?:\\.|[^"\\])*"\s*:)|("(?:\\.|[^"\\])*")|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

function Fields({ rows, empty }: { rows: [string, string][]; empty: string }) {
  if (!rows.length) return <p className="muted">{empty}</p>;
  return (
    <dl className="fields">
      {rows.map(([key, value], index) => (
        <div key={index}>
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function HighlightedJson({ value }: { value: string }) {
  const tokens = [];
  let cursor = 0;
  for (const match of value.matchAll(jsonToken)) {
    tokens.push(value.slice(cursor, match.index));
    const color = match[1]
      ? "json-key"
      : match[2]
        ? "json-string"
        : match[3]
          ? "json-literal"
          : "json-number";
    tokens.push(
      <span className={color} key={match.index}>
        {match[0]}
      </span>,
    );
    cursor = match.index + match[0].length;
  }
  tokens.push(value.slice(cursor));
  return <>{tokens}</>;
}

function Body({ request, raw }: { request: RequestDetails; raw: boolean }) {
  const [wrap, setWrap] = useState(true);
  const [copy, setCopy] = useState("");
  if (!request.bodyBytes)
    return (
      <State title="Empty body">This request did not include a payload.</State>
    );
  const text = request.bodyText;
  let shown = raw || text === null ? request.bodyBase64 : text;
  let label = raw
    ? "Base64 · exact bytes"
    : text === null
      ? "Non-text payload · Base64"
      : "UTF-8 text";
  let json = false;
  if (!raw && text !== null && text.length <= previewLimit) {
    try {
      shown = JSON.stringify(JSON.parse(text), null, 2);
      label = "Formatted JSON";
      json = true;
    } catch {
      // A malformed or non-JSON body remains readable as text.
    }
  }
  const clipped = shown.length > previewLimit;
  function download() {
    const blob = new Blob(
      [
        Uint8Array.from(atob(request.bodyBase64), (character) =>
          character.charCodeAt(0),
        ),
      ],
      { type: "application/octet-stream" },
    );
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `webhook-${request.id}.bin`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <>
      <div className="code-toolbar">
        <span>{label}</span>
        <div className="code-actions">
          <button
            className="button secondary small"
            aria-pressed={wrap}
            onClick={() => setWrap((value) => !value)}
          >
            Wrap lines
          </button>
          <button
            className="button secondary small"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(
                  shown.slice(0, previewLimit),
                );
                setCopy("Preview copied.");
              } catch {
                setCopy(
                  "Clipboard unavailable. Select and copy the preview manually.",
                );
              }
            }}
          >
            <Copy size={14} aria-hidden /> Copy preview
          </button>
          <button className="button secondary small" onClick={download}>
            <Download size={14} /> Download exact bytes
          </button>
        </div>
      </div>
      {copy && (
        <p className="copy-note" role="status">
          {copy}
        </p>
      )}
      {clipped && (
        <p className="notice">
          Preview truncated to {previewLimit.toLocaleString()} characters. The
          download contains the full body.
        </p>
      )}
      <pre
        className={wrap ? "payload" : "payload no-wrap"}
        tabIndex={0}
        aria-label="Payload preview"
      >
        <code>
          {json && !clipped ? (
            <HighlightedJson value={shown} />
          ) : (
            shown.slice(0, previewLimit)
          )}
        </code>
      </pre>
    </>
  );
}

const tabs = ["Overview", "Headers", "Query", "Body", "Raw"] as const;
type Tab = (typeof tabs)[number];

function Details({ request }: { request: RequestDetails }) {
  const [tab, setTab] = useState<Tab>("Overview");
  const id = useId();
  return (
    <>
      <div className="inspector-meta">
        <div className="inline">
          <Method value={request.method} />
          <code>{request.path}</code>
        </div>
      </div>
      <div className="tabs" role="tablist" aria-label="Request detail views">
        {tabs.map((item, index) => (
          <button
            key={item}
            className={tab === item ? "active" : ""}
            id={`${id}-${item}`}
            type="button"
            role="tab"
            tabIndex={tab === item ? 0 : -1}
            aria-selected={tab === item}
            aria-controls={tab === item ? `${id}-panel` : undefined}
            onKeyDown={(event) => {
              const next = {
                ArrowRight: (index + 1) % tabs.length,
                ArrowLeft: (index + tabs.length - 1) % tabs.length,
                Home: 0,
                End: tabs.length - 1,
              }[event.key];
              const selected = next === undefined ? undefined : tabs[next];
              if (!selected) return;
              event.preventDefault();
              setTab(selected);
              document.getElementById(`${id}-${selected}`)?.focus();
            }}
            onClick={() => setTab(item)}
          >
            {item}
          </button>
        ))}
      </div>
      <div
        className="inspector-content"
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-${tab}`}
      >
        {tab === "Overview" && (
          <Fields
            empty="No request metadata."
            rows={[
              ["Received", timestamp(request.receivedAt)],
              ["Content type", request.contentType || "Not supplied"],
              ["Body size", formatBytes(request.bodyBytes)],
              ["Request ID", request.id],
            ]}
          />
        )}
        {(tab === "Body" || tab === "Raw") && (
          <Body key={tab} request={request} raw={tab === "Raw"} />
        )}
        {tab === "Headers" && (
          <>
            <Fields
              rows={pairs(request.rawHeaders)}
              empty="No request headers."
            />
            {request.rawTrailers.length > 0 && (
              <>
                <h3>Trailers</h3>
                <Fields
                  rows={pairs(request.rawTrailers)}
                  empty="No trailers."
                />
              </>
            )}
          </>
        )}
        {tab === "Query" && (
          <>
            {request.rawQuery !== null && (
              <pre className="raw-query">
                <code>?{request.rawQuery}</code>
              </pre>
            )}
            <Fields rows={request.query} empty="No query parameters." />
          </>
        )}
      </div>
    </>
  );
}

export function Inspector({
  endpointId,
  requestId,
  rows,
}: {
  endpointId: string;
  requestId?: string;
  rows: RequestSummary[];
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (requestId && window.matchMedia?.("(max-width: 870px)").matches) {
      heading.current?.focus();
    }
  }, [requestId]);

  const detail = useQuery({
    queryKey: ["request", endpointId, requestId],
    queryFn: ({ signal }) => api.details(endpointId, requestId ?? "", signal),
    enabled: requestId !== undefined,
  });
  return (
    <section className="panel inspector" aria-labelledby="inspector-title">
      <div className="panel-heading">
        <h2 id="inspector-title" ref={heading} tabIndex={-1}>
          <FileCode2 size={17} /> Request inspector
        </h2>
      </div>
      {!requestId ? (
        <State title="Select a request">
          Headers, query parameters, and the payload will appear here.
        </State>
      ) : detail.isPending ? (
        <State title="Loading request" kind="loading" />
      ) : detail.error instanceof ApiError && detail.error.status === 404 ? (
        <State title="Request unavailable" kind="error">
          It may have reached the retention limit.{" "}
          <Link to={`/endpoints/${endpointId}`}>Back to history</Link>
        </State>
      ) : detail.error ? (
        <QueryError error={detail.error} retry={() => void detail.refetch()} />
      ) : (
        <div key={requestId}>
          <RequestTools request={detail.data} rows={rows} />
          <Details request={detail.data} />
        </div>
      )}
    </section>
  );
}

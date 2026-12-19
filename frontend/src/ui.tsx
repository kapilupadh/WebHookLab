import {
  AlertCircle,
  ArrowRight,
  Check,
  Copy,
  Inbox,
  LoaderCircle,
} from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { RequestSummary } from "./api";

export const timestamp = (value: string) =>
  new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "medium",
  }).format(new Date(value));
export const formatBytes = (bytes: number) =>
  bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${bytes} B`;

export function State({
  title,
  children,
  kind = "empty",
  retry,
}: {
  title: string;
  children?: ReactNode;
  kind?: "empty" | "loading" | "error";
  retry?: () => void;
}) {
  const Icon =
    kind === "loading" ? LoaderCircle : kind === "error" ? AlertCircle : Inbox;
  return (
    <div
      className={`state state-${kind}`}
      role={kind === "error" ? "alert" : "status"}
    >
      <Icon
        aria-hidden
        size={22}
        className={kind === "loading" ? "animate-spin" : ""}
      />
      <strong>{title}</strong>
      {children && <div className="muted">{children}</div>}
      {retry && (
        <button className="button secondary" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function QueryError({
  error,
  retry,
}: {
  error: Error;
  retry: () => void;
}) {
  return (
    <State title="Could not load this view" kind="error" retry={retry}>
      {error.message}
    </State>
  );
}

export function CopyButton({
  value,
  label = "Copy receiver URL",
}: {
  value: string;
  label?: string;
}) {
  const [message, setMessage] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setMessage("Copied!");
    } catch {
      setMessage("Clipboard unavailable. Select and copy the URL manually.");
    }
  }
  const copied = message === "Copied!";
  return (
    <div className="copy-control">
      <button
        className="button secondary"
        onClick={() => void copy()}
        aria-label={label}
      >
        {copied ? <Check size={15} /> : <Copy size={15} />}{" "}
        {copied ? "Copied" : "Copy URL"}
      </button>
      <span className={copied ? "sr-only" : "copy-note"} role="status">
        {message}
      </span>
    </div>
  );
}

export function Method({ value }: { value: string }) {
  return <span className="method">{value}</span>;
}

export function RequestList({
  rows,
  selected,
  showEndpoint = false,
  recent = [],
}: {
  rows: RequestSummary[];
  selected?: string;
  showEndpoint?: boolean;
  recent?: string[];
}) {
  return (
    <ul className="request-list">
      {rows.map((row) => (
        <li
          key={row.id}
          className={recent.includes(row.id) ? "request-arrival" : undefined}
        >
          <Link
            to={`/endpoints/${row.endpointId}/requests/${row.id}`}
            aria-current={row.id === selected ? "page" : undefined}
            className={
              row.id === selected ? "request-row selected" : "request-row"
            }
          >
            <Method value={row.method} />
            <span className="request-path">
              <strong title={row.path}>{row.path}</strong>
              <small>
                {row.contentType?.split(";")[0] || "No content type"} ·{" "}
                {formatBytes(row.bodyBytes)}
                {showEndpoint && (
                  <>
                    {" "}
                    ·{" "}
                    <code title={row.endpointId}>
                      {row.endpointId.slice(0, 10)}…
                    </code>
                  </>
                )}
              </small>
            </span>
            <time dateTime={row.receivedAt}>{timestamp(row.receivedAt)}</time>
            <ArrowRight size={15} aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function SkeletonRows({ title }: { title: string }) {
  return (
    <div className="workspace-skeleton" role="status">
      <span className="sr-only">{title}</span>
      {[1, 2, 3, 4].map((line) => (
        <div key={line} aria-hidden>
          <span />
          <span />
          <span />
        </div>
      ))}
    </div>
  );
}

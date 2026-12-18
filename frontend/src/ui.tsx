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

export function CopyButton({ value }: { value: string }) {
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
        aria-label="Copy receiver URL"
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
  const tone =
    value === "GET" || value === "HEAD"
      ? "get"
      : value === "POST"
        ? "post"
        : value === "DELETE"
          ? "delete"
          : "other";
  return <span className={`method method-${tone}`}>{value}</span>;
}

export function RequestList({
  rows,
  selected,
}: {
  rows: RequestSummary[];
  selected?: string;
}) {
  return (
    <ul className="request-list">
      {rows.map((row) => (
        <li key={row.id}>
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

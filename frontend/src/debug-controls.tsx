import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type { Filters, ResponseConfig } from "./api";
import { downloadJson, parseHeaders } from "./debug-utils";
import { QueryError, State } from "./ui";

export function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [closing, setClosing] = useState(false);
  function dismiss() {
    if (closing) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
      close();
      return;
    }
    setClosing(true);
    timer.current = setTimeout(close, 145);
  }
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const previous = document.activeElement;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    return () => {
      clearTimeout(timer.current);
      if (typeof dialog.close === "function") dialog.close();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);
  return (
    <dialog
      className="debug-dialog"
      data-closing={closing}
      ref={ref}
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <div className="panel-heading">
        <h2 id={heading}>{title}</h2>
        <button
          type="button"
          className="button secondary small"
          onClick={dismiss}
        >
          Close
        </button>
      </div>
      <div className="debug-content">{children}</div>
    </dialog>
  );
}

type Draft = {
  q: string;
  method: string;
  contentType: string;
  from: string;
  to: string;
};
const blank: Draft = { q: "", method: "", contentType: "", from: "", to: "" };

function toFilters(draft: Draft): Filters {
  return {
    ...(draft.q.trim() && { q: draft.q.trim() }),
    ...(draft.method && { method: draft.method }),
    ...(draft.contentType.trim() && { contentType: draft.contentType.trim() }),
    ...(draft.from && { from: draft.from + "T00:00:00.000Z" }),
    ...(draft.to && { to: draft.to + "T23:59:59.999Z" }),
  };
}

export function HistoryFilters({
  endpointId,
  filters,
  change,
}: {
  endpointId: string;
  filters: Filters;
  change: (filters: Filters) => void;
}) {
  const [draft, setDraft] = useState(blank);
  useEffect(() => {
    const timer = setTimeout(() => change(toFilters(draft)), 300);
    return () => clearTimeout(timer);
  }, [draft, change]);
  const exportHistory = useMutation({
    mutationFn: () => api.exportHistory(endpointId, filters),
    onSuccess: (data) =>
      downloadJson(`webhook-${endpointId}-history.json`, data),
  });
  function update(key: keyof Draft, value: string) {
    setDraft((current) => ({ ...current, [key]: value }));
  }
  return (
    <div className="debug-content filters">
      <label className="span-all">
        Search request paths
        <input
          type="search"
          value={draft.q}
          maxLength={160}
          onChange={(e) => update("q", e.target.value)}
        />
      </label>
      <label>
        Method
        <input
          value={draft.method}
          maxLength={24}
          placeholder="All methods"
          onChange={(e) =>
            update("method", e.target.value.toUpperCase().trim())
          }
        />
      </label>
      <label>
        Content type
        <input
          placeholder="application/json"
          maxLength={128}
          value={draft.contentType}
          onChange={(e) => update("contentType", e.target.value)}
        />
      </label>
      <label>
        From (UTC)
        <input
          type="date"
          value={draft.from}
          onChange={(e) => update("from", e.target.value)}
        />
      </label>
      <label>
        Through (UTC)
        <input
          type="date"
          value={draft.to}
          onChange={(e) => update("to", e.target.value)}
        />
      </label>
      <div className="debug-actions span-all">
        <button
          className="button secondary small"
          onClick={() => {
            setDraft(blank);
            change({});
          }}
        >
          Clear filters
        </button>
        <button
          className="button secondary small"
          disabled={exportHistory.isPending}
          onClick={() => exportHistory.mutate()}
        >
          Export history JSON
        </button>
      </div>
      {exportHistory.error && (
        <p className="notice span-all" role="alert">
          {exportHistory.error.message}
        </p>
      )}
      {exportHistory.data && (
        <p className="muted span-all" role="status">
          Exported {exportHistory.data.requests.length} summaries
          {exportHistory.data.nextOffset ? " (first 100)" : ""}.
        </p>
      )}
    </div>
  );
}

const defaultResponse: ResponseConfig = {
  status: 204,
  contentType: null,
  body: "",
  headers: [],
};

function ResponseForm({
  endpointId,
  initial,
}: {
  endpointId: string;
  initial: ResponseConfig | null;
}) {
  const client = useQueryClient();
  const [draft, setDraft] = useState(initial ?? defaultResponse);
  const [headers, setHeaders] = useState(
    initial?.headers.map((pair) => pair.join(": ")).join("\n") ?? "",
  );
  const [preview, setPreview] = useState(false);
  const save = useMutation({
    mutationFn: (reset: boolean) =>
      api.saveResponse(
        endpointId,
        reset ? null : { ...draft, headers: parseHeaders(headers) },
      ),
    onSuccess: (data) => {
      client.setQueryData(["response", endpointId], data);
      setDraft(data.response ?? defaultResponse);
      setHeaders(
        data.response?.headers.map((pair) => pair.join(": ")).join("\n") ?? "",
      );
    },
  });
  return (
    <form
      className="debug-form"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(false);
      }}
    >
      <label>
        Status
        <input
          type="number"
          required
          min={200}
          max={599}
          value={draft.status}
          onChange={(e) =>
            setDraft({ ...draft, status: Number(e.target.value) })
          }
        />
      </label>
      <label>
        Response Content-Type
        <input
          value={draft.contentType ?? ""}
          placeholder="text/plain or application/json"
          onChange={(e) =>
            setDraft({ ...draft, contentType: e.target.value || null })
          }
        />
      </label>
      <label>
        Response body
        <textarea
          rows={4}
          maxLength={16_384}
          value={draft.body}
          onChange={(e) => setDraft({ ...draft, body: e.target.value })}
        />
      </label>
      <label>
        Custom X-* headers
        <textarea
          rows={3}
          value={headers}
          onChange={(e) => setHeaders(e.target.value)}
          placeholder="X-Debug: received"
        />
      </label>
      <div className="debug-actions">
        <button className="button primary" disabled={save.isPending}>
          Save response
        </button>
        <button
          className="button secondary"
          type="button"
          aria-expanded={preview}
          onClick={() => setPreview(!preview)}
        >
          Preview
        </button>
        <button
          className="button secondary"
          type="button"
          disabled={save.isPending}
          onClick={() => save.mutate(true)}
        >
          Reset to 204
        </button>
      </div>
      {preview && (
        <pre className="payload">
          {[
            String(draft.status),
            draft.contentType || "",
            headers,
            "",
            draft.body,
          ].join("\n")}
        </pre>
      )}
      {save.error && (
        <p role="alert" className="notice">
          {save.error.message}
        </p>
      )}
      {save.isSuccess && <p role="status">Response settings saved.</p>}
    </form>
  );
}

export function ResponseSettings({
  endpointId,
  close,
}: {
  endpointId: string;
  close: () => void;
}) {
  const current = useQuery({
    queryKey: ["response", endpointId],
    queryFn: ({ signal }) => api.response(endpointId, signal),
  });
  return (
    <Dialog title="Webhook response" close={close}>
      {current.isPending ? (
        <State title="Loading response settings" kind="loading" />
      ) : current.error ? (
        <QueryError
          error={current.error}
          retry={() => void current.refetch()}
        />
      ) : (
        <ResponseForm endpointId={endpointId} initial={current.data.response} />
      )}
    </Dialog>
  );
}

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { eventsUrl, historyKey, noticeSchema } from "./api";

export function useLiveRequests(endpointId: string) {
  const client = useQueryClient();
  const [status, setStatus] = useState<
    "Connecting" | "Live" | "Reconnecting" | "Polling"
  >("Connecting");

  const [recent, setRecent] = useState<string[]>([]);

  useEffect(() => {
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let highlightTimer: ReturnType<typeof setTimeout> | undefined;
    const seen = new Set<string>();
    function refresh() {
      refreshTimer = undefined;
      void client.invalidateQueries({ queryKey: historyKey(endpointId) });
      void client.invalidateQueries({ queryKey: ["activity"] });
    }
    function notify(event: MessageEvent<string>) {
      try {
        const notice = noticeSchema.safeParse(JSON.parse(event.data));
        if (
          !notice.success ||
          notice.data.endpointId !== endpointId ||
          seen.has(notice.data.requestId)
        )
          return;
        if (seen.size >= 128) seen.clear();
        seen.add(notice.data.requestId);
        const requestId = notice.data.requestId;
        setRecent((previous) => [requestId, ...previous].slice(0, 8));
        clearTimeout(highlightTimer);
        highlightTimer = setTimeout(() => setRecent([]), 2200);
        // A trailing refresh captures bursts without refetching once per event.
        refreshTimer ??= setTimeout(refresh, 180);
      } catch {
        // Ignore malformed notifications and keep the authoritative history.
      }
    }
    if (typeof EventSource === "undefined") {
      setStatus("Polling");
      const interval = setInterval(refresh, 10_000);
      return () => clearInterval(interval);
    }
    let source: EventSource;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    function connect() {
      source = new EventSource(eventsUrl(endpointId));
      source.onopen = () => {
        setStatus("Live");
        refreshTimer ??= setTimeout(refresh, 180);
      };
      source.onerror = () => {
        setStatus("Reconnecting");
        // Native EventSource retries interrupted connections. A terminal HTTP
        // error closes it, so retry that case on a bounded interval.
        if (source.readyState === EventSource.CLOSED) {
          disposeSource();
          reconnect ??= setTimeout(() => {
            reconnect = undefined;
            connect();
          }, 10_000);
        }
      };
      source.addEventListener("request.received", notify);
    }
    function disposeSource() {
      source.removeEventListener("request.received", notify);
      source.onopen = null;
      source.onerror = null;
      source.close();
    }
    connect();
    // Also reconcile during an outage or when a notification falls between fetch and subscribe.
    const interval = setInterval(() => {
      if (document.visibilityState !== "hidden")
        refreshTimer ??= setTimeout(refresh, 180);
    }, 15_000);
    return () => {
      clearInterval(interval);
      clearTimeout(refreshTimer);
      clearTimeout(reconnect);
      clearTimeout(highlightTimer);
      disposeSource();
    };
  }, [client, endpointId]);

  return { status, recent };
}

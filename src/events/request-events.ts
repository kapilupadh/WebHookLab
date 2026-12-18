import type { Response } from "express";
import { HttpError } from "../http.ts";

type Notice = { endpointId: string; requestId: string };
const heartbeatMs = 15_000;
const maxStreams = 64;

export function createRequestEvents() {
  const streams = new Map<
    Response,
    { endpointId: string; close: () => void }
  >();

  return {
    subscribe(endpointId: string, response: Response) {
      if (streams.size >= maxStreams) {
        throw new HttpError(
          503,
          "stream_capacity",
          "Too many live connections",
        );
      }
      response.set({
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-store, no-transform",
        "X-Accel-Buffering": "no",
      });
      response.flushHeaders();
      function write(message: string) {
        if (
          !response.destroyed &&
          !response.writableEnded &&
          !response.write(message)
        ) {
          // A stalled browser can reconnect and refresh from the authoritative history.
          response.destroy();
        }
      }
      function cleanup() {
        clearInterval(heartbeat);
        streams.delete(response);
        response.off("close", cleanup);
        response.off("finish", cleanup);
      }
      const heartbeat = setInterval(
        () => write(": heartbeat\n\n"),
        heartbeatMs,
      );
      heartbeat.unref();
      response.once("close", cleanup);
      response.once("finish", cleanup);
      streams.set(response, {
        endpointId,
        close: () => {
          cleanup();
          response.end();
        },
      });
      write("retry: 3000\n: connected\n\n");
    },
    publish(notice: Notice) {
      const message = `event: request.received\ndata: ${JSON.stringify(notice)}\n\n`;
      for (const [response, stream] of streams) {
        if (
          stream.endpointId === notice.endpointId &&
          !response.destroyed &&
          !response.writableEnded &&
          !response.write(message)
        )
          response.destroy();
      }
    },
    close() {
      for (const stream of streams.values()) stream.close();
    },
  };
}

export type RequestEvents = ReturnType<typeof createRequestEvents>;

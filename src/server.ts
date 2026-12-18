import { createServer } from "node:http";
import { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { createApp } from "./app.ts";
import { maxHeaderBytes, readConfig } from "./config.ts";

function protocolError(
  socket: Duplex,
  status: string,
  code: string,
  message: string,
) {
  if (!socket.writable) {
    socket.destroy();
    return;
  }

  const body = JSON.stringify({ error: { code, message } });
  socket.end(
    `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Type: application/json\r\n` +
      `Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

function start() {
  const config = readConfig();
  const { app, closeStreams, close } = createApp(config);
  const server = createServer(
    {
      maxHeaderSize: maxHeaderBytes,
      requestTimeout: 30_000,
      headersTimeout: 10_000,
      connectionsCheckingInterval: 1_000,
    },
    app,
  );
  // Preserve every header within the byte limit, including duplicates.
  server.maxHeadersCount = 0;
  server.on("clientError", (error, socket) => {
    const code = "code" in error ? error.code : undefined;
    // Node may already be writing a response on this connection.
    if (
      (socket instanceof Socket && socket.bytesWritten > 0) ||
      code === "ECONNRESET"
    ) {
      socket.destroy();
      return;
    }
    if (code === "HPE_HEADER_OVERFLOW") {
      protocolError(
        socket,
        "431 Request Header Fields Too Large",
        "headers_too_large",
        "HTTP headers exceed the limit",
      );
    } else if (code === "ERR_HTTP_REQUEST_TIMEOUT") {
      protocolError(
        socket,
        "408 Request Timeout",
        "request_timeout",
        "Request timed out",
      );
    } else {
      protocolError(
        socket,
        "400 Bad Request",
        "invalid_http",
        "Malformed HTTP request",
      );
    }
  });
  server.on("connect", (_req, socket) => {
    protocolError(
      socket,
      "405 Method Not Allowed",
      "method_not_allowed",
      "Method not allowed",
    );
  });

  let stopping = false;
  function shutdown() {
    if (stopping) return;
    stopping = true;
    closeStreams();
    const deadline = setTimeout(() => server.closeAllConnections(), 5_000);
    deadline.unref();
    server.close(() => {
      clearTimeout(deadline);
      close();
    });
  }

  server.on("error", (error) => {
    console.error(
      `HTTP server error (${"code" in error ? error.code : "unknown"})`,
    );
    process.exitCode = 1;
    shutdown();
  });
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  server.listen(config.port, config.host, () => {
    console.info(`WebhookLab listening on ${config.host}:${config.port}`);
  });
}

try {
  start();
} catch (error) {
  console.error(
    error instanceof Error && error.message.startsWith("Invalid configuration:")
      ? error.message
      : "WebhookLab could not initialize its database or server.",
  );
  process.exitCode = 1;
}

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/app";

const endpointId = "a".repeat(48);
const requestId = "b".repeat(48);
const endpointPath = `/api/endpoints/${endpointId}`;
const endpoint = {
  id: endpointId,
  receiverUrl: `http://127.0.0.1:3000/w/${endpointId}`,
  createdAt: "2026-12-18T08:00:00.000Z",
};
const row = {
  id: requestId,
  endpointId,
  method: "POST",
  path: "/w/captured-event",
  rawQuery: "tag=one&tag=two",
  receivedAt: "2026-12-18T08:10:00.000Z",
  contentType: "text/html",
  bodyBytes: 29,
};
let history = [row];
const payload = "<img src=x onerror=alert(1)>";
const details = {
  ...row,
  query: [
    ["tag", "one"],
    ["tag", "two"],
  ],
  rawHeaders: ["X-Test", "value"],
  rawTrailers: [],
  bodyText: payload,
  bodyBase64: btoa(payload),
};

class MockEventSource extends EventTarget {
  static instances: MockEventSource[] = [];
  static CLOSED = 2;
  readyState = 1;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  constructor(readonly url: string) {
    super();
    MockEventSource.instances.push(this);
  }
  notify(value: unknown) {
    this.dispatchEvent(
      new MessageEvent("request.received", { data: JSON.stringify(value) }),
    );
  }
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const fetchMock =
  vi.fn<(path: string, options?: RequestInit) => Promise<Response>>();

function mount(path = "/") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  history = [row];
  MockEventSource.instances = [];
  vi.stubGlobal("EventSource", MockEventSource);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset().mockImplementation(async (path, options) => {
    if (path === "/api/activity")
      return json({ totalEndpoints: 1, recentRequests: history });
    if (path === "/api/endpoints" && options?.method === "POST")
      return json(endpoint, 201);
    if (path.startsWith("/api/endpoints?"))
      return json({ endpoints: [endpoint], nextOffset: null });
    if (path === endpointPath) return json(endpoint);
    if (path.startsWith(endpointPath + "/requests?"))
      return json({ requests: history, nextOffset: null });
    if (path === endpointPath + "/requests/" + requestId) return json(details);
    return json({ error: { message: "Resource not found" } }, 404);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("dashboard", () => {
  it("creates an endpoint and opens its details", async () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Create endpoint" }));
    await screen.findByRole("heading", { name: "Endpoint details" });
    await screen.findByText(endpoint.receiverUrl);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/endpoints",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("lists endpoints and copies the full receiver URL", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    mount("/endpoints");
    fireEvent.click(
      await screen.findByRole("link", { name: new RegExp(endpointId) }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Copy receiver URL" }),
    );
    await screen.findByText("Copied!");
    expect(writeText).toHaveBeenCalledWith(endpoint.receiverUrl);
  });

  it("renders loading, empty history and failed or malformed responses", async () => {
    history = [];
    const view = mount(`/endpoints/${endpointId}`);
    expect(screen.getByText("Loading endpoint")).toBeTruthy();
    await screen.findByText("Waiting for webhooks");
    view.unmount();
    fetchMock.mockResolvedValueOnce(
      json({ error: { message: "Missing route" } }, 404),
    );
    const missing = mount(`/endpoints/${endpointId}`);
    await screen.findByText("Endpoint not found");
    missing.unmount();
    fetchMock.mockResolvedValueOnce(json({ invalid: true }));
    mount();
    await screen.findByText("The API returned an unexpected response.");
  });

  it("selects requests and displays text, headers, duplicate queries, and raw bytes safely", async () => {
    const view = mount(`/endpoints/${endpointId}`);
    fireEvent.click(
      await screen.findByRole("link", { name: /captured-event/ }),
    );
    await screen.findByText(payload);
    expect(view.container.querySelector("img")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Headers" }));
    expect(screen.getByText("X-Test")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Query" }));
    expect(screen.getAllByText("tag")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Raw" }));
    expect(screen.getByText(details.bodyBase64)).toBeTruthy();
  });

  it("refreshes history from a scoped SSE notification, deduplicates and closes on navigation", async () => {
    history = [];
    mount(`/endpoints/${endpointId}`);
    await screen.findByText("Waiting for webhooks");
    const stream = MockEventSource.instances[0];
    if (!stream) throw new Error("Missing stream");
    expect(stream.url).toBe(endpointPath + "/events");
    const historyCalls = () =>
      fetchMock.mock.calls.filter(([path]) =>
        path.startsWith(endpointPath + "/requests?"),
      ).length;
    expect(historyCalls()).toBe(1);
    history = [row];
    stream.notify({ endpointId: "c".repeat(48), requestId });
    stream.notify({ endpointId, requestId });
    stream.notify({ endpointId, requestId });
    await screen.findByRole("link", { name: /captured-event/ });
    expect(historyCalls()).toBe(2);
    const navigation = screen.getByRole("navigation", {
      name: "Main navigation",
    });
    fireEvent.click(
      within(navigation).getByRole("link", { name: "Dashboard" }),
    );
    await waitFor(() => expect(stream.close).toHaveBeenCalledOnce());
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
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
  const themeStorage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => themeStorage.get(key) ?? null,
    setItem: (key: string, value: string) => themeStorage.set(key, value),
  });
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
  delete document.documentElement.dataset.theme;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("dashboard", () => {
  it("defaults to light, saves the selected theme, and tracks the system theme", async () => {
    const preference = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => preference),
    );
    const initial = mount();
    await screen.findByRole("heading", { name: "Webhook Workspace" });
    expect(document.documentElement.dataset.theme).toBe("light");

    fireEvent.click(screen.getByRole("button", { name: "Appearance" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Dark" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    initial.unmount();

    mount();
    fireEvent.click(screen.getByRole("button", { name: "Appearance" }));
    expect(
      screen
        .getByRole("menuitemradio", { name: "Dark" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "System" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    act(() => {
      preference.matches = false;
      preference.dispatchEvent(new Event("change"));
    });
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(window.localStorage.getItem("webhooklab-theme")).toBe("system");
  });

  it("opens the compact navigation, follows a link and closes the menu", async () => {
    mount();
    const open = screen.getByRole("button", { name: "Open navigation" });
    expect(open.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(open);
    expect(
      screen
        .getByRole("button", { name: "Close navigation" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    const navigation = screen.getByRole("navigation", {
      name: "Main navigation",
    });
    fireEvent.click(
      within(navigation).getByRole("link", { name: "Endpoints" }),
    );
    await screen.findByRole("heading", { name: "Endpoints" });
    expect(
      screen
        .getByRole("button", { name: "Open navigation" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
  });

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
    const normal = fetchMock.getMockImplementation();
    if (!normal) throw new Error("Missing fixture API");
    fetchMock.mockImplementation((path, options) =>
      path === endpointPath
        ? Promise.resolve(json({ error: { message: "Missing route" } }, 404))
        : normal(path, options),
    );
    const missing = mount(`/endpoints/${endpointId}`);
    await screen.findByText("Endpoint not found");
    missing.unmount();
    fetchMock.mockImplementation((path, options) =>
      path === "/api/activity"
        ? Promise.resolve(json({ invalid: true }))
        : normal(path, options),
    );
    mount();
    await screen.findByText("The API returned an unexpected response.");
  });

  it("focuses the compact inspector and displays text, headers, duplicate queries, and raw bytes safely", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({ matches: query === "(max-width: 870px)" })),
    );
    const view = mount(`/endpoints/${endpointId}`);
    fireEvent.click(
      await screen.findByRole("link", { name: /captured-event/ }),
    );
    await screen.findByText("Request ID");
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Request inspector" }),
    );
    fireEvent.click(screen.getByRole("tab", { name: "Body" }));
    await screen.findByText(payload);
    expect(view.container.querySelector("img")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Headers" }));
    expect(screen.getByText("X-Test")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Query" }));
    expect(screen.getAllByText("tag")).toHaveLength(2);
    fireEvent.click(screen.getByRole("tab", { name: "Raw" }));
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

it("requires a separate replay confirmation and sends edited headers only on submit", async () => {
  const defaults = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, options) => {
    if (path.endsWith("/replays")) {
      if (!options?.method) return json({ enabled: true, attempts: [] });
      return json(
        {
          id: "f".repeat(48),
          requestId,
          destinationOrigin: "https://receiver.example.com",
          attemptedAt: row.receivedAt,
          method: "POST",
          status: 202,
          elapsedMs: 31,
          responseBytes: 0,
          error: null,
        },
        201,
      );
    }
    if (!defaults) throw new Error("Missing API mock");
    return defaults(path, options);
  });
  mount(`/endpoints/${endpointId}/requests/${requestId}`);
  fireEvent.click(await screen.findByRole("button", { name: "Replay" }));
  const dialog = await screen.findByRole("dialog", {
    name: "Replay captured request",
  });
  const send = await within(dialog).findByRole("button", {
    name: "Confirm and send",
  });
  expect(send).toHaveProperty("disabled", true);
  expect(
    fetchMock.mock.calls.some(([, options]) => options?.method === "POST"),
  ).toBe(false);
  fireEvent.change(within(dialog).getByLabelText("Destination URL"), {
    target: { value: "https://receiver.example.com/receive" },
  });
  fireEvent.change(within(dialog).getByLabelText("Operator token"), {
    target: { value: "my-test-token" },
  });
  fireEvent.change(within(dialog).getByLabelText("Outbound headers"), {
    target: { value: "X-Edited: allowed" },
  });
  fireEvent.click(within(dialog).getByRole("checkbox"));
  fireEvent.click(send);
  await within(dialog).findByText("HTTP 202 · 31 ms");
  const mutation = fetchMock.mock.calls.find(
    ([path, options]) =>
      path.endsWith("/replays") && options?.method === "POST",
  );
  expect(JSON.parse(String(mutation?.[1]?.body))).toEqual({
    destination: "https://receiver.example.com/receive",
    confirmed: true,
    headers: [["X-Edited", "allowed"]],
  });
});

it("compares two requests from the same history and renders changed text as data", async () => {
  const other = {
    ...row,
    id: "e".repeat(48),
    method: "PATCH",
    path: "/different",
  };
  history = [row, other];
  const defaults = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, options) => {
    if (path.endsWith(other.id))
      return json({
        ...details,
        ...other,
        bodyText: "different",
        bodyBase64: btoa("different"),
      });
    if (!defaults) throw new Error("Missing API mock");
    return defaults(path, options);
  });
  const view = mount(`/endpoints/${endpointId}/requests/${requestId}`);
  fireEvent.click(await screen.findByRole("button", { name: "Compare" }));
  const dialog = await screen.findByRole("dialog", {
    name: "Compare requests",
  });
  fireEvent.change(within(dialog).getByRole("combobox"), {
    target: { value: other.id },
  });
  expect(await within(dialog).findByText("Exact bytes differ.")).toBeTruthy();
  expect(within(dialog).getAllByText("≠ Changed").length).toBeGreaterThan(0);
  expect(within(dialog).getByText(payload)).toBeTruthy();
  expect(view.container.querySelector("img")).toBeNull();
});

it("debounces path search and clears filters", async () => {
  mount(`/endpoints/${endpointId}`);
  await screen.findByRole("link", { name: /captured-event/ });
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search request paths" }),
    { target: { value: "captured" } },
  );
  expect(
    fetchMock.mock.calls.some(([path]) => path.includes("q=captured")),
  ).toBe(false);
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some(([path]) => path.includes("q=captured")),
    ).toBe(true),
  );
  const calls = fetchMock.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  await waitFor(() =>
    expect(
      fetchMock.mock.calls
        .slice(calls)
        .some(
          ([path]) => path === endpointPath + "/requests?limit=20&offset=0",
        ),
    ).toBe(true),
  );
});

it("previews, saves, and resets endpoint response settings", async () => {
  const defaults = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, options) => {
    if (path.endsWith("/response")) {
      return json({
        response:
          options?.method === "PUT" ? JSON.parse(String(options.body)) : null,
      });
    }
    if (!defaults) throw new Error("Missing API mock");
    return defaults(path, options);
  });
  mount(`/endpoints/${endpointId}`);
  fireEvent.click(
    await screen.findByRole("button", { name: "Configure response" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Webhook response",
  });
  fireEvent.change(await within(dialog).findByLabelText("Status"), {
    target: { value: "202" },
  });
  fireEvent.change(within(dialog).getByLabelText("Response Content-Type"), {
    target: { value: "text/plain" },
  });
  fireEvent.change(within(dialog).getByLabelText("Response body"), {
    target: { value: "<em>literal</em>" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Preview" }));
  expect(dialog.querySelector("pre")?.textContent).toContain(
    "<em>literal</em>",
  );
  expect(dialog.querySelector("em")).toBeNull();
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Save response" }),
  );
  await within(dialog).findByRole("status");
  expect(fetchMock).toHaveBeenCalledWith(
    endpointPath + "/response",
    expect.objectContaining({ method: "PUT" }),
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Reset to 204" }));
  await waitFor(() =>
    expect(
      (within(dialog).getByLabelText("Status") as HTMLInputElement).value,
    ).toBe("204"),
  );
});

it("filters the loaded endpoint page without making an unsupported API request", async () => {
  mount("/endpoints");
  const table = await screen.findByRole("table");
  expect(within(table).getByText(endpoint.receiverUrl)).toBeTruthy();
  const search = screen.getByRole("searchbox", {
    name: "Search endpoints on this page",
  });
  fireEvent.change(search, { target: { value: "not-on-this-page" } });
  expect(screen.getByText("No matching endpoints on this page")).toBeTruthy();
  expect(
    fetchMock.mock.calls.some(([path]) => path.includes("not-on-this-page")),
  ).toBe(false);
  fireEvent.change(search, { target: { value: endpointId.slice(0, 5) } });
  expect(await screen.findByRole("table")).toBeTruthy();
});

it("navigates inspector tabs by keyboard and copies the displayed payload preview", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  mount(`/endpoints/${endpointId}/requests/${requestId}`);
  const overview = await screen.findByRole("tab", { name: "Overview" });
  fireEvent.keyDown(overview, { key: "ArrowRight" });
  const headers = screen.getByRole("tab", { name: "Headers" });
  expect(headers.getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(headers);
  fireEvent.keyDown(headers, { key: "End" });
  expect(
    screen.getByRole("tab", { name: "Raw" }).getAttribute("aria-selected"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Wrap lines" }));
  expect(
    screen.getByLabelText("Payload preview").classList.contains("no-wrap"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Copy preview" }));
  await screen.findByText("Preview copied.");
  expect(writeText).toHaveBeenCalledWith(details.bodyBase64);
});

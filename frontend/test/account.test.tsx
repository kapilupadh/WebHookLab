import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { AccountSettings, SessionGate } from "../src/account";
import { api, authEvents, setSessionToken } from "../src/api";

function fakeSession() {
  return {
    user: {
      id: "user-a",
      email: "alice@example.com",
      createdAt: "2026-12-18T08:00:00.000Z",
    },
    csrfToken: "a".repeat(64),
    expiresAt: Date.now() + 60_000,
  };
}

function response(value: unknown, status = 200) {
  return Response.json(value, { status });
}

function mount(route: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <SessionGate>
          <Routes>
            <Route
              path="/"
              element={
                <>
                  <h1>Private dashboard</h1>
                  <button onClick={() => void api.create()}>
                    Create a test endpoint
                  </button>
                </>
              }
            />
            <Route path="/account" element={<AccountSettings />} />
          </Routes>
        </SessionGate>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

afterEach(() => {
  cleanup();
  setSessionToken();
  vi.unstubAllGlobals();
});

it("gates the dashboard, signs in, sends CSRF on mutations, and clears private cache on expiration", async () => {
  const session = fakeSession();
  let signedIn = false;
  const fetcher = vi.fn(async (path: string) => {
    if (path.endsWith("/me"))
      return signedIn
        ? response(session)
        : response({ error: { code: "authentication_required" } }, 401);
    if (path.endsWith("/login")) {
      signedIn = true;
      return response(session);
    }
    return response(
      {
        id: "b".repeat(48),
        receiverUrl: "http://localhost/w/fixture",
        createdAt: session.user.createdAt,
      },
      201,
    );
  });
  vi.stubGlobal("fetch", fetcher);
  const client = mount("/");
  await screen.findByRole("heading", { name: "Sign in" });
  expect(screen.queryByText("Private dashboard")).toBeNull();
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: session.user.email },
  });
  fireEvent.change(screen.getByLabelText("Password"), {
    target: { value: "the fixture password" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("heading", { name: "Private dashboard" });
  fireEvent.click(
    screen.getByRole("button", { name: "Create a test endpoint" }),
  );
  await waitFor(() =>
    expect(fetcher).toHaveBeenCalledWith(
      "/api/endpoints",
      expect.objectContaining({
        credentials: "same-origin",
        headers: expect.objectContaining({ "X-CSRF-Token": session.csrfToken }),
      }),
    ),
  );
  client.setQueryData(["history", "private"], ["sensitive"]);
  signedIn = false;
  act(() => {
    authEvents.dispatchEvent(new Event("expired"));
  });
  await screen.findByText("Your session ended. Sign in to continue.");
  expect(client.getQueryData(["history", "private"])).toBeUndefined();
});

it("registers using the dedicated page, and signs out through account settings", async () => {
  const session = fakeSession();
  const register = vi.fn(async (path: string) =>
    path.endsWith("/register")
      ? response(session, 201)
      : response({ error: { code: "authentication_required" } }, 401),
  );
  vi.stubGlobal("fetch", register);
  mount("/register");
  fireEvent.change(await screen.findByLabelText("Email"), {
    target: { value: session.user.email },
  });
  fireEvent.change(screen.getByLabelText("Password"), {
    target: { value: "a long registration password" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Register" }));
  await screen.findByRole("heading", { name: "Private dashboard" });
  expect(register).toHaveBeenCalledWith(
    "/api/auth/register",
    expect.objectContaining({ method: "POST" }),
  );
  cleanup();
  const logout = vi.fn(async (path: string) =>
    path.endsWith("/logout") ? response({ ok: true }) : response(session),
  );
  vi.stubGlobal("fetch", logout);
  mount("/account");
  await screen.findByRole("heading", { name: "Account settings" });
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await screen.findByRole("heading", { name: "Sign in" });
  expect(logout).toHaveBeenCalledWith(
    "/api/auth/logout",
    expect.objectContaining({
      method: "POST",
      headers: expect.objectContaining({ "X-CSRF-Token": session.csrfToken }),
    }),
  );
});

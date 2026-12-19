import { createContext, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { api, ApiError, authEvents, setSessionToken } from "./api";
import type { Session } from "./api";
import { Appearance } from "./auth/appearance";
import { AuthView } from "./auth/auth-view";
import { QueryError, State, timestamp } from "./ui";

const sessionKey = ["auth-session"] as const;

const AuthClient = createContext<QueryClient | null>(null);

function useAuthClient() {
  const fallback = useQueryClient();
  return useContext(AuthClient) ?? fallback;
}

// Never share cached captures or in-flight mutation callbacks across accounts.
function Workspace({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 5_000 } },
      }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function useAcceptSession() {
  const client = useAuthClient();
  return async (session: Session) => {
    await client.cancelQueries();
    client.removeQueries({
      predicate: (query) => query.queryKey[0] !== sessionKey[0],
    });
    setSessionToken(session);
    client.setQueryData(sessionKey, session);
  };
}

function Credentials({
  register,
  expired,
}: {
  register: boolean;
  expired: boolean;
}) {
  const navigate = useNavigate();
  const accept = useAcceptSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const login = useMutation({
    mutationFn: () => (register ? api.register : api.signIn)(email, password),
    onSuccess: async (session) => {
      await accept(session);
      navigate("/", { replace: true });
    },
  });
  return (
    <AuthView
      register={register}
      expired={expired}
      email={email}
      password={password}
      setEmail={setEmail}
      setPassword={setPassword}
      pending={login.isPending}
      error={login.error?.message}
      submit={() => login.mutate()}
    />
  );
}

export function SessionGate({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const location = useLocation();
  const [expired, setExpired] = useState(false);
  const [applied, setApplied] = useState<string>();
  const session = useQuery({
    queryKey: sessionKey,
    staleTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      try {
        return await api.me(signal);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
  });
  const current = session.data;
  useEffect(() => {
    function clear() {
      setExpired(true);
      setSessionToken();
      void client.cancelQueries();
      client.removeQueries({
        predicate: (query) => query.queryKey[0] !== sessionKey[0],
      });
      client.setQueryData(sessionKey, null);
    }
    authEvents.addEventListener("expired", clear);
    const timer = current
      ? setTimeout(clear, Math.max(0, current.expiresAt - Date.now()))
      : undefined;
    return () => {
      authEvents.removeEventListener("expired", clear);
      clearTimeout(timer);
    };
  }, [client, current]);
  useEffect(() => {
    if (current?.user.id !== applied) {
      client.removeQueries({
        predicate: (query) => query.queryKey[0] !== sessionKey[0],
      });
      setApplied(current?.user.id);
    }
    setSessionToken(current ?? undefined);
  }, [client, current, applied]);

  if (session.isPending || (current && applied !== current.user.id))
    return <State title="Checking session" kind="loading" />;
  if (session.error && !current)
    return (
      <QueryError error={session.error} retry={() => void session.refetch()} />
    );
  const register = location.pathname === "/register";
  const authPage = register || location.pathname === "/login";
  if (!current) {
    return authPage ? (
      <Credentials
        key={location.pathname}
        register={register}
        expired={expired}
      />
    ) : (
      <Navigate to="/login" replace />
    );
  }
  return authPage ? (
    <Navigate to="/" replace />
  ) : (
    <AuthClient.Provider value={client}>
      <Workspace key={current.user.id}>{children}</Workspace>
    </AuthClient.Provider>
  );
}

export function useAccountSession() {
  return useAuthClient().getQueryData<Session>(sessionKey);
}

export function useSignOut() {
  const client = useAuthClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: api.logout,
    onSuccess: async () => {
      setSessionToken();
      await client.cancelQueries();
      client.removeQueries({
        predicate: (query) => query.queryKey[0] !== sessionKey[0],
      });
      client.setQueryData(sessionKey, null);
      navigate("/login", { replace: true });
    },
  });
}

export function AccountSettings() {
  const accept = useAcceptSession();
  const session = useAccountSession();
  const activity = useQuery({
    queryKey: ["activity"],
    queryFn: ({ signal }) => api.activity(signal),
    enabled: !!session,
  });
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const logout = useSignOut();
  const change = useMutation({
    mutationFn: () => api.changePassword(current, password),
    onSuccess: async (data) => {
      setCurrent("");
      setPassword("");
      await accept(data);
    },
  });
  if (!session) return <Navigate to="/login" replace />;
  return (
    <div className="settings-layout">
      <header className="page-heading settings-heading">
        <div>
          <h1>Account settings</h1>
          <p>Manage your identity, session, and workspace appearance.</p>
        </div>
      </header>
      <aside className="settings-sidebar">
        <div className="settings-identity">
          <strong title={session.user.email}>{session.user.email}</strong>
          <span>Private workspace</span>
        </div>
        <nav aria-label="Settings sections">
          <a href="#profile">Profile</a>
          <a href="#security">Security</a>
          <a href="#appearance">Appearance</a>
          <a href="#workspace-usage">Workspace</a>
        </nav>
      </aside>
      <div className="settings-main">
        <section id="profile" aria-labelledby="profile-title">
          <h2 id="profile-title">Profile</h2>
          <dl className="settings-data">
            <div>
              <dt>Email address</dt>
              <dd>{session.user.email}</dd>
            </div>
            <div>
              <dt>Member since</dt>
              <dd>{timestamp(session.user.createdAt)}</dd>
            </div>
          </dl>
        </section>
        <section id="security" aria-labelledby="security-title">
          <h2 id="security-title">Security</h2>
          <p className="muted">
            Changing your password signs out other sessions.
          </p>
          <form
            className="debug-form settings-form"
            onSubmit={(event) => {
              event.preventDefault();
              change.mutate();
            }}
          >
            <label>
              Current password
              <input
                type="password"
                autoComplete="current-password"
                required
                maxLength={128}
                value={current}
                onChange={(event) => setCurrent(event.target.value)}
              />
            </label>
            <label>
              New password
              <input
                type="password"
                autoComplete="new-password"
                required
                minLength={15}
                maxLength={128}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <button className="button primary" disabled={change.isPending}>
              Update password
            </button>
          </form>
          {change.isSuccess && <p role="status">Password updated.</p>}
          {change.error && (
            <p role="alert" className="notice">
              {change.error.message}
            </p>
          )}
          <div className="settings-line">
            <div>
              <strong>Current session</strong>
              <p className="muted">
                Expires {timestamp(new Date(session.expiresAt).toISOString())}
              </p>
            </div>
            <button
              className="button secondary"
              disabled={logout.isPending}
              onClick={() => logout.mutate()}
            >
              Sign out
            </button>
          </div>
          {logout.error && (
            <p role="alert" className="notice">
              {logout.error.message}
            </p>
          )}
        </section>
        <section id="appearance" aria-labelledby="appearance-title">
          <div className="settings-line">
            <div>
              <h2 id="appearance-title">Appearance</h2>
              <p className="muted">Choose a theme or follow your system.</p>
            </div>
            <Appearance />
          </div>
        </section>
        <section id="workspace-usage" aria-labelledby="workspace-usage-title">
          <div className="settings-line">
            <div>
              <h2 id="workspace-usage-title">Workspace</h2>
              <p className="muted">
                {activity.data
                  ? `${activity.data.totalEndpoints} ${activity.data.totalEndpoints === 1 ? "endpoint" : "endpoints"}`
                  : activity.isPending
                    ? "Loading endpoint usage…"
                    : "Endpoint usage unavailable."}
              </p>
            </div>
            <Link className="button secondary" to="/endpoints">
              Manage endpoints
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}

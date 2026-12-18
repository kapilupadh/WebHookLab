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
import { Webhook } from "lucide-react";
import { api, ApiError, authEvents, setSessionToken } from "./api";
import type { Session } from "./api";
import { ThemeSwitcher } from "./theme";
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
    <main className="account-entry">
      <div className="account-brand">
        <span className="brand-icon">
          <Webhook size={21} aria-hidden />
        </span>{" "}
        WebhookLab
      </div>
      <section className="panel debug-content">
        <h1>{register ? "Create an account" : "Sign in"}</h1>
        {expired && (
          <p className="notice" role="status">
            Your session ended. Sign in to continue.
          </p>
        )}
        <form
          className="debug-form"
          onSubmit={(event) => {
            event.preventDefault();
            login.mutate();
          }}
        >
          <label>
            Email
            <input
              type="email"
              autoComplete="username"
              required
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete={register ? "new-password" : "current-password"}
              required
              minLength={register ? 15 : undefined}
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {register && (
            <p className="muted">
              Use at least 15 characters. A passphrase works well.
            </p>
          )}
          <button className="button primary" disabled={login.isPending}>
            {register ? "Register" : "Sign in"}
          </button>
          {login.error && (
            <p role="alert" className="notice">
              {login.error.message}
            </p>
          )}
        </form>
        <Link className="subtle-link" to={register ? "/login" : "/register"}>
          {register ? "Back to sign in" : "Create an account"}
        </Link>
      </section>
      <ThemeSwitcher />
    </main>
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

export function AccountSettings() {
  const client = useAuthClient();
  const navigate = useNavigate();
  const accept = useAcceptSession();
  const session = client.getQueryData<Session>(sessionKey);
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const logout = useMutation({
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
    <>
      <div className="page-heading">
        <div>
          <h1>Account settings</h1>
          <p>{session.user.email}</p>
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
      <section className="panel debug-content account-settings">
        <h2>Change password</h2>
        <p className="muted">
          Changing your password signs out other sessions. This session expires
          at {timestamp(new Date(session.expiresAt).toISOString())}.
        </p>
        <form
          className="debug-form"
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
              onChange={(e) => setCurrent(e.target.value)}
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
              onChange={(e) => setPassword(e.target.value)}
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
      </section>
    </>
  );
}

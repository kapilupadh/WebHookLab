import { useCallback, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  CircleDot,
  Clock3,
  LayoutDashboard,
  Menu,
  Link2,
  Plus,
  Radio,
  Webhook,
  UserCircle,
  X,
} from "lucide-react";
import {
  Link,
  NavLink,
  Route,
  Routes,
  useNavigate,
  useLocation,
  useParams,
} from "react-router-dom";
import heroImage from "./assets/workspace-landscape.jpg";
import { ThemeSwitcher } from "./theme";
import { AccountSettings } from "./account";
import { api, ApiError, endpointKey, historyKey, isId } from "./api";
import type { Filters } from "./api";
import { Dialog, HistoryFilters, ResponseSettings } from "./debug-controls";
import { Inspector } from "./inspector";
import { useLiveRequests } from "./use-live";
import {
  CopyButton,
  Method,
  QueryError,
  RequestList,
  State,
  timestamp,
} from "./ui";

function CreateEndpoint() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: api.create,
    onSuccess(endpoint) {
      client.setQueryData(endpointKey(endpoint.id), endpoint);
      void client.invalidateQueries({ queryKey: ["endpoints"] });
      void client.invalidateQueries({ queryKey: ["activity"] });
      navigate(`/endpoints/${endpoint.id}`);
    },
  });
  return (
    <div className="create-action">
      <button
        className="button primary"
        onClick={() => create.mutate()}
        disabled={create.isPending}
      >
        <Plus size={17} aria-hidden />{" "}
        {create.isPending ? "Creating…" : "Create endpoint"}
      </button>
      {create.error && (
        <p role="alert" className="error-text">
          {create.error.message}
        </p>
      )}
    </div>
  );
}

function Dashboard() {
  const [imageFailed, setImageFailed] = useState(false);
  const query = useQuery({
    queryKey: ["activity"],
    queryFn: ({ signal }) => api.activity(signal),
    refetchInterval: 15_000,
  });
  const rows = query.data?.recentRequests ?? [];
  const methods = new Map<string, number>();
  for (const row of rows)
    methods.set(row.method, (methods.get(row.method) ?? 0) + 1);
  return (
    <>
      <section className="dashboard-hero" aria-labelledby="workspace-title">
        <div className="hero-copy">
          <h1 id="workspace-title">Webhook Workspace</h1>
          <p>
            Create a receiver URL, then see exactly what your webhooks send.
          </p>
          <CreateEndpoint />
        </div>
        {!imageFailed && (
          <img
            className="hero-image"
            src={heroImage}
            alt=""
            onError={() => setImageFailed(true)}
          />
        )}
      </section>
      {query.isPending ? (
        <State title="Loading dashboard" kind="loading" />
      ) : query.error && !query.data ? (
        <QueryError error={query.error} retry={() => void query.refetch()} />
      ) : (
        <>
          {query.error && (
            <p role="alert" className="notice">
              {query.error.message} Showing the last loaded activity.
            </p>
          )}
          <section className="stats" aria-label="Workspace activity">
            <div className="panel stat">
              <span className="tile-icon">
                <Link2 size={19} />
              </span>
              <div>
                <span className="muted">Total endpoints</span>
                <strong>{query.data?.totalEndpoints ?? 0}</strong>
              </div>
            </div>
            <div className="panel stat">
              <span className="tile-icon">
                <Activity size={19} />
              </span>
              <div>
                <span className="muted">Recent captures</span>
                <strong>
                  {rows.length}
                  <small> / latest 12</small>
                </strong>
              </div>
            </div>
            <div className="panel stat">
              <span className="tile-icon">
                <Clock3 size={19} />
              </span>
              <div>
                <span className="muted">Latest capture</span>
                <strong className="last-capture">
                  {rows[0] ? timestamp(rows[0].receivedAt) : "No captures yet"}
                </strong>
              </div>
            </div>
          </section>
          <div className="dashboard-grid">
            <section className="panel" aria-labelledby="recent-title">
              <div className="panel-heading">
                <h2 id="recent-title">
                  <Activity size={17} /> Recent requests
                </h2>
                <Link className="subtle-link" to="/endpoints">
                  View endpoints <ArrowUpRight size={14} />
                </Link>
              </div>
              {rows.length ? (
                <RequestList rows={rows} />
              ) : (
                <State title="No requests yet">
                  Create an endpoint and send a request to its receiver URL.
                </State>
              )}
            </section>
            <section
              className="panel methods-panel"
              aria-labelledby="activity-title"
            >
              <div className="panel-heading">
                <h2 id="activity-title">
                  <Radio size={17} /> Request activity
                </h2>
              </div>
              <p className="panel-caption">
                HTTP methods in the latest 12 retained requests.
              </p>
              {methods.size ? (
                <ul
                  className="method-chart"
                  aria-label="Requests by HTTP method"
                >
                  {[...methods]
                    .sort((a, b) => b[1] - a[1])
                    .map(([method, count]) => (
                      <li key={method}>
                        <div>
                          <Method value={method} />
                          <span>{count}</span>
                        </div>
                        <meter
                          min={0}
                          max={rows.length}
                          value={count}
                          aria-label={`${method} requests`}
                        />
                      </li>
                    ))}
                </ul>
              ) : (
                <p className="muted small-empty">
                  Activity will appear when a request is captured.
                </p>
              )}
            </section>
          </div>
        </>
      )}
    </>
  );
}

function Pager({
  offset,
  next,
  change,
}: {
  offset: number;
  next: number | null;
  change: (offset: number) => void;
}) {
  if (!offset && next === null) return null;
  return (
    <nav className="pager" aria-label="Pagination">
      <button
        className="button secondary small"
        disabled={!offset}
        onClick={() => change(Math.max(0, offset - 20))}
      >
        <ArrowLeft size={14} /> Previous
      </button>
      <span className="muted">Page {offset / 20 + 1}</span>
      <button
        className="button secondary small"
        disabled={next === null}
        onClick={() => {
          if (next !== null) change(next);
        }}
      >
        Next <ArrowRight size={14} />
      </button>
    </nav>
  );
}

function Endpoints() {
  const [offset, setOffset] = useState(0);
  const query = useQuery({
    queryKey: ["endpoints", offset],
    queryFn: ({ signal }) => api.endpoints(offset, signal),
  });
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Endpoints</h1>
          <p>Manage receiver URLs and open their request histories.</p>
        </div>
        <CreateEndpoint />
      </div>
      <section className="panel" aria-labelledby="endpoint-list-title">
        <div className="panel-heading">
          <h2 id="endpoint-list-title">
            <Link2 size={17} /> Receiver endpoints
          </h2>
        </div>
        {query.isPending ? (
          <State title="Loading endpoints" kind="loading" />
        ) : query.error ? (
          <QueryError error={query.error} retry={() => void query.refetch()} />
        ) : (
          <>
            {query.data.endpoints.length ? (
              <ul className="endpoint-list">
                {query.data.endpoints.map((endpoint) => (
                  <li key={endpoint.id}>
                    <Link
                      to={`/endpoints/${endpoint.id}`}
                      className="endpoint-row"
                    >
                      <span className="tile-icon">
                        <Link2 size={17} />
                      </span>
                      <span className="endpoint-address">
                        <strong>{endpoint.receiverUrl}</strong>
                        <small>
                          Created{" "}
                          <time dateTime={endpoint.createdAt}>
                            {timestamp(endpoint.createdAt)}
                          </time>
                        </small>
                      </span>
                      <ArrowRight size={16} />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <State title="No endpoints yet">
                Create your first endpoint to start receiving webhooks.
              </State>
            )}
            <Pager
              offset={offset}
              next={query.data.nextOffset}
              change={setOffset}
            />
          </>
        )}
      </section>
    </>
  );
}

function EndpointHistory({
  id,
  requestId,
}: {
  id: string;
  requestId?: string;
}) {
  const [{ offset, filters }, setPage] = useState<{
    offset: number;
    filters: Filters;
  }>({ offset: 0, filters: {} });
  const changeFilters = useCallback((next: Filters) => {
    setPage((previous) =>
      JSON.stringify(previous.filters) === JSON.stringify(next)
        ? previous
        : { offset: 0, filters: next },
    );
  }, []);
  const status = useLiveRequests(id);
  const history = useQuery({
    queryKey: [...historyKey(id), offset, filters],
    queryFn: ({ signal }) => api.history(id, offset, signal, filters),
  });
  return (
    <div className="inspection-grid">
      <section className="panel" aria-labelledby="history-title">
        <div className="panel-heading">
          <h2 id="history-title">
            <Activity size={17} /> Request history
          </h2>
          <span
            className={`live ${status === "Live" ? "is-live" : ""}`}
            role="status"
          >
            <CircleDot size={13} /> {status}
          </span>
        </div>
        <HistoryFilters
          endpointId={id}
          filters={filters}
          change={changeFilters}
        />
        {history.isPending ? (
          <State title="Loading history" kind="loading" />
        ) : history.error && !history.data ? (
          <QueryError
            error={history.error}
            retry={() => void history.refetch()}
          />
        ) : (
          <>
            {history.error && (
              <p className="notice" role="alert">
                {history.error.message}
              </p>
            )}
            {history.data?.requests.length ? (
              <RequestList rows={history.data.requests} selected={requestId} />
            ) : (
              <State
                title={
                  Object.keys(filters).length
                    ? "No matching requests"
                    : offset
                      ? "No requests on this page"
                      : "Waiting for webhooks"
                }
              >
                {Object.keys(filters).length
                  ? "Adjust or clear filters to find captured requests."
                  : "Send an HTTP request to the receiver URL above. Captured requests will appear here automatically."}
              </State>
            )}
            <Pager
              offset={offset}
              next={history.data?.nextOffset ?? null}
              change={(next) =>
                setPage((previous) => ({ ...previous, offset: next }))
              }
            />
          </>
        )}
      </section>
      {requestId && !isId(requestId) ? (
        <State title="Invalid request ID" kind="error">
          Select a request from the history.
        </State>
      ) : (
        <Inspector
          endpointId={id}
          requestId={requestId}
          rows={history.data?.requests ?? []}
        />
      )}
    </div>
  );
}

function EndpointPage() {
  const [settings, setSettings] = useState(false);
  const [rotation, setRotation] = useState(false);
  const client = useQueryClient();
  const { id, requestId } = useParams();
  const valid = isId(id);
  const endpoint = useQuery({
    queryKey: endpointKey(id ?? ""),
    queryFn: ({ signal }) => api.endpoint(id ?? "", signal),
    enabled: valid,
  });
  const rotate = useMutation({
    mutationFn: () => api.rotate(id ?? ""),
    onSuccess: (item) => {
      client.setQueryData(endpointKey(item.id), item);
      void client.invalidateQueries({ queryKey: ["endpoints"] });
      setRotation(false);
    },
  });
  return (
    <>
      <Link className="back-link" to="/endpoints">
        <ArrowLeft size={15} /> Endpoints
      </Link>
      <div className="page-heading">
        <div>
          <h1>Endpoint details</h1>
          <p>Receive webhooks and inspect what arrived.</p>
        </div>
      </div>
      {!valid ? (
        <State title="Invalid endpoint ID" kind="error">
          Open an endpoint from the list.
        </State>
      ) : endpoint.isPending ? (
        <State title="Loading endpoint" kind="loading" />
      ) : endpoint.error instanceof ApiError &&
        endpoint.error.status === 404 ? (
        <State title="Endpoint not found" kind="error">
          This receiver does not exist.
        </State>
      ) : endpoint.error ? (
        <QueryError
          error={endpoint.error}
          retry={() => void endpoint.refetch()}
        />
      ) : (
        <>
          <section className="panel receiver" aria-labelledby="receiver-title">
            <div className="tile-icon">
              <Link2 size={20} />
            </div>
            <div>
              <h2 id="receiver-title">Receiver URL</h2>
              <code className="receiver-url">{endpoint.data.receiverUrl}</code>
            </div>
            <CopyButton key={id} value={endpoint.data.receiverUrl} />
          </section>
          <div className="endpoint-tools">
            <button
              className="button secondary"
              onClick={() => setSettings(true)}
            >
              Configure response
            </button>
          </div>
          <button
            className="button secondary small endpoint-tools"
            onClick={() => {
              rotate.reset();
              setRotation(true);
            }}
          >
            Rotate receiver URL
          </button>
          {rotation && (
            <Dialog
              title="Rotate receiver URL"
              close={() => setRotation(false)}
            >
              <p>
                The old URL stops accepting webhooks immediately. Existing
                request history and response settings stay on this endpoint.
              </p>
              <button
                className="button primary"
                disabled={rotate.isPending}
                onClick={() => rotate.mutate()}
              >
                Confirm rotation
              </button>
              {rotate.error && (
                <p role="alert" className="notice">
                  {rotate.error.message}
                </p>
              )}
            </Dialog>
          )}
          {settings && (
            <ResponseSettings
              endpointId={id}
              close={() => setSettings(false)}
            />
          )}
          <EndpointHistory key={id} id={id} requestId={requestId} />
        </>
      )}
    </>
  );
}

export function App() {
  const location = useLocation();
  const [openPath, setOpenPath] = useState<string | null>(null);
  const menuOpen = openPath === location.key;
  const isDashboard = location.pathname === "/";
  const isAccount = location.pathname === "/account";
  return (
    <div className="shell">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <aside className="sidebar">
        <div className="sidebar-top">
          <Link
            className="brand"
            to="/"
            aria-label="WebhookLab home"
            onClick={() => setOpenPath(null)}
          >
            <span className="brand-icon">
              <Webhook size={21} aria-hidden />
            </span>
            WebhookLab
          </Link>
          <button
            type="button"
            className="mobile-toggle button secondary"
            aria-expanded={menuOpen}
            aria-controls="sidebar-controls"
            aria-label={menuOpen ? "Close navigation" : "Open navigation"}
            onClick={() => setOpenPath(menuOpen ? null : location.key)}
          >
            {menuOpen ? (
              <X size={18} aria-hidden />
            ) : (
              <Menu size={18} aria-hidden />
            )}
          </button>
        </div>
        <div
          id="sidebar-controls"
          className={menuOpen ? "sidebar-controls is-open" : "sidebar-controls"}
        >
          <nav aria-label="Main navigation">
            <NavLink to="/" end onClick={() => setOpenPath(null)}>
              <LayoutDashboard size={16} aria-hidden /> Dashboard
            </NavLink>
            <NavLink to="/endpoints" onClick={() => setOpenPath(null)}>
              <Link2 size={16} aria-hidden /> Endpoints
            </NavLink>
            <NavLink to="/account" onClick={() => setOpenPath(null)}>
              <UserCircle size={16} aria-hidden /> Account
            </NavLink>
          </nav>
          <div className="sidebar-bottom">
            <ThemeSwitcher />
          </div>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <span className="section-label">
            {isDashboard ? (
              <LayoutDashboard size={14} aria-hidden />
            ) : (
              <Link2 size={14} aria-hidden />
            )}
            {isDashboard ? "Dashboard" : isAccount ? "Account" : "Endpoints"}
          </span>
          <span className="workspace-tag">
            <span aria-hidden /> Private workspace
          </span>
        </header>
        <main id="main" tabIndex={-1} className="content">
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/endpoints" element={<Endpoints />} />
            <Route path="/account" element={<AccountSettings />} />
            <Route
              path="/endpoints/:id/requests/:requestId?"
              element={<EndpointPage />}
            />
            <Route path="/endpoints/:id" element={<EndpointPage />} />
            <Route
              path="*"
              element={
                <State title="Page not found" kind="error">
                  <Link to="/">Go to dashboard</Link>
                </State>
              }
            />
          </Routes>
        </main>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  CircleDot,
  Link2,
  Plus,
  RefreshCw,
  Search,
} from "lucide-react";
import {
  Link,
  Route,
  Routes,
  useNavigate,
  useLocation,
  useParams,
} from "react-router-dom";
import heroImage from "./assets/workspace-landscape.jpg";
import { WorkspaceShell, useRecentEndpoints } from "./workspace-shell";
import { AccountSettings } from "./account";
import { api, ApiError, endpointKey, historyKey, isId } from "./api";
import type { Filters, RequestSummary } from "./api";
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
  SkeletonRows,
} from "./ui";

function CreateEndpoint({ shortcut = false }: { shortcut?: boolean }) {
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
        className={
          shortcut ? "button secondary sidebar-create" : "button primary"
        }
        aria-label={shortcut ? "Create endpoint shortcut" : undefined}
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

function CaptureTimeline({ rows }: { rows: RequestSummary[] }) {
  const times = rows.map((row) => Date.parse(row.receivedAt));
  const start = Math.min(...times);
  const end = Math.max(...times);
  const counts = Array.from({ length: 8 }, () => 0);
  for (const time of times) {
    const index =
      end === start
        ? 7
        : Math.min(7, Math.floor(((time - start) / (end - start)) * 8));
    counts[index] = (counts[index] ?? 0) + 1;
  }
  const scale = Math.max(...counts, 1);
  return (
    <figure className="capture-timeline">
      <figcaption>
        Capture timing <span>Observed window</span>
      </figcaption>
      <svg
        viewBox="0 0 240 41"
        preserveAspectRatio="none"
        role="img"
        aria-label={`${rows.length} captures across eight time bins, from oldest to newest: ${counts.join(", ")}`}
      >
        <path d="M0 40.5h240M0 20.5h240" className="capture-axis" />
        {counts.map(
          (count, index) =>
            count > 0 && (
              <rect
                key={index}
                className="capture-bar"
                x={index * 30 + 4}
                y={39 - (count / scale) * 32}
                width="22"
                height={(count / scale) * 32}
                rx="2"
              />
            ),
        )}
      </svg>
    </figure>
  );
}

function Dashboard() {
  const [imageFailed, setImageFailed] = useState(false);
  const location = useLocation();
  const endpoints = useRecentEndpoints();
  const query = useQuery({
    queryKey: ["activity"],
    queryFn: ({ signal }) => api.activity(signal),
    refetchInterval: 15_000,
  });
  useEffect(() => {
    if (!query.isPending && location.hash === "#recent-requests") {
      const target = document.getElementById("recent-requests");
      target?.focus();
    }
  }, [location.hash, query.isPending]);

  const rows = query.data?.recentRequests ?? [];
  const latest = rows[0];
  const methods = new Map<string, number>();
  for (const row of rows)
    methods.set(row.method, (methods.get(row.method) ?? 0) + 1);

  return (
    <div className="workspace-page dashboard-page">
      <section className="dashboard-hero" aria-labelledby="workspace-title">
        <div className="hero-copy">
          <h1 id="workspace-title">Webhook Workspace</h1>
          <p>
            Receive webhooks, trace incoming requests, and inspect their
            payloads.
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
        <SkeletonRows title="Loading dashboard" />
      ) : query.error && !query.data ? (
        <QueryError error={query.error} retry={() => void query.refetch()} />
      ) : (
        <>
          {query.error && (
            <p role="alert" className="notice">
              {query.error.message} Showing the last loaded activity.
            </p>
          )}
          <section className="overview-strip" aria-label="Workspace activity">
            <div>
              <span>Endpoints</span>
              <strong>{query.data?.totalEndpoints ?? 0}</strong>
            </div>
            <div>
              <span>Recent captures</span>
              <strong>
                {rows.length}
                <small> / latest 12</small>
              </strong>
            </div>
            <div>
              <span>Latest capture</span>
              <strong className="overview-time">
                {latest ? (
                  <time dateTime={latest.receivedAt}>
                    {timestamp(latest.receivedAt)}
                  </time>
                ) : (
                  "No captures yet"
                )}
              </strong>
            </div>
          </section>
          <div className="dashboard-grid">
            <section
              className="panel activity-feed"
              aria-labelledby="recent-requests"
            >
              <div className="panel-heading">
                <h2 id="recent-requests" tabIndex={-1}>
                  Recent requests
                </h2>
                <Link to="/endpoints" className="subtle-link">
                  View endpoints <ArrowRight size={14} />
                </Link>
              </div>
              {rows.length ? (
                <>
                  <div className="feed-columns" aria-hidden="true">
                    <span>Method</span>
                    <span>Request / endpoint</span>
                    <span>Received</span>
                  </div>
                  <RequestList rows={rows} showEndpoint />
                </>
              ) : (
                <State title="No requests yet">
                  {query.data?.totalEndpoints
                    ? "Send an HTTP request to an existing receiver URL to see it here."
                    : "Create an endpoint and send an HTTP request to its receiver URL."}
                </State>
              )}
            </section>
            <aside className="dashboard-aside">
              <section
                className="panel methods-panel"
                aria-labelledby="method-title"
              >
                <div className="panel-heading">
                  <h2 id="method-title">Method breakdown</h2>
                </div>
                {rows.length > 0 && (
                  <>
                    <p className="panel-caption">
                      Latest {rows.length} retained{" "}
                      {rows.length === 1 ? "capture" : "captures"}
                    </p>
                    <CaptureTimeline rows={rows} />
                  </>
                )}
                {methods.size ? (
                  <ul className="method-chart">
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
                  <p className="small-empty">
                    Method counts appear after the first capture.
                  </p>
                )}
              </section>
              <section
                className="panel dashboard-shortcuts"
                aria-labelledby="shortcut-title"
              >
                <div className="panel-heading">
                  <h2 id="shortcut-title">Recent endpoints</h2>
                </div>
                {endpoints.data?.endpoints.length ? (
                  <ul>
                    {endpoints.data.endpoints.slice(0, 4).map((item) => (
                      <li key={item.id}>
                        <Link to={`/endpoints/${item.id}`}>
                          <code>{item.id.slice(0, 12)}…</code>
                          <ArrowRight size={14} aria-hidden />
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="small-empty">
                    {endpoints.isPending
                      ? "Loading endpoints…"
                      : endpoints.isError
                        ? "Endpoints unavailable."
                        : "New endpoints appear here."}
                  </p>
                )}
              </section>
            </aside>
          </div>
        </>
      )}
    </div>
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
  const [search, setSearch] = useState("");
  const [order, setOrder] = useState("newest");
  const total = useQuery({
    queryKey: ["activity"],
    queryFn: ({ signal }) => api.activity(signal),
  });
  const query = useQuery({
    queryKey: ["endpoints", offset],
    queryFn: ({ signal }) => api.endpoints(offset, signal),
  });
  const term = search.trim().toLowerCase();
  const rows =
    query.data?.endpoints.filter((item) =>
      `${item.id} ${item.receiverUrl}`.toLowerCase().includes(term),
    ) ?? [];
  if (order === "oldest") rows.reverse();
  return (
    <div className="workspace-page">
      <div className="page-heading">
        <div>
          <h1>
            Endpoints{" "}
            {total.data && (
              <span className="page-count">{total.data.totalEndpoints}</span>
            )}
          </h1>
          <p>Manage receiver URLs and open their request histories.</p>
        </div>
        <CreateEndpoint />
      </div>
      <section
        className="panel endpoint-browser"
        aria-labelledby="endpoint-list-title"
      >
        <h2 id="endpoint-list-title" className="sr-only">
          Receiver endpoints
        </h2>
        <div className="endpoint-utility">
          <label className="workspace-search">
            <Search size={16} aria-hidden />
            <input
              type="search"
              aria-label="Search endpoints on this page"
              placeholder="Search this page"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <label className="endpoint-sort">
            <span className="sr-only">Sort this page</span>
            <select
              value={order}
              onChange={(event) => setOrder(event.target.value)}
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest on page</option>
            </select>
            <ChevronDown size={14} aria-hidden />
          </label>
          <button
            className="button secondary small"
            onClick={() => {
              void query.refetch();
              void total.refetch();
            }}
            disabled={query.isFetching}
          >
            <RefreshCw size={14} aria-hidden /> Refresh
          </button>
        </div>
        {query.isPending ? (
          <SkeletonRows title="Loading endpoints" />
        ) : query.error ? (
          <QueryError error={query.error} retry={() => void query.refetch()} />
        ) : (
          <>
            {rows.length ? (
              <div className="endpoint-table-scroll">
                <table className="endpoint-table">
                  <thead>
                    <tr>
                      <th scope="col">Receiver</th>
                      <th scope="col">Created</th>
                      <th scope="col">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((item) => (
                      <tr key={item.id}>
                        <td>
                          <Link
                            className="endpoint-record"
                            to={`/endpoints/${item.id}`}
                          >
                            <code>{item.id.slice(0, 12)}…</code>
                            <span>{item.receiverUrl}</span>
                            <time
                              className="endpoint-inline-date"
                              dateTime={item.createdAt}
                            >
                              {timestamp(item.createdAt)}
                            </time>
                          </Link>
                        </td>
                        <td>
                          <time dateTime={item.createdAt}>
                            {timestamp(item.createdAt)}
                          </time>
                        </td>
                        <td>
                          <div className="endpoint-row-actions">
                            <CopyButton
                              value={item.receiverUrl}
                              label={`Copy URL for endpoint ${item.id.slice(0, 12)}`}
                            />
                            <Link
                              className="button secondary small"
                              to={`/endpoints/${item.id}`}
                              aria-label={`Open inspector for endpoint ${item.id.slice(0, 12)}`}
                            >
                              <ArrowRight size={15} aria-hidden />
                            </Link>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <State
                title={
                  term
                    ? "No matching endpoints on this page"
                    : "No endpoints yet"
                }
              >
                {term
                  ? "Clear your search or check another page."
                  : "Create an endpoint to start receiving webhooks."}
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
    </div>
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
  const { status, recent } = useLiveRequests(id);
  const history = useQuery({
    queryKey: [...historyKey(id), offset, filters],
    queryFn: ({ signal }) => api.history(id, offset, signal, filters),
  });
  return (
    <div className="inspection-grid">
      <section className="panel history-panel" aria-labelledby="history-title">
        <div className="panel-heading">
          <h2 id="history-title">
            <Activity size={17} /> Request history
            {history.data && (
              <span className="history-count">
                {history.data.requests.length} shown
              </span>
            )}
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
          <SkeletonRows title="Loading history" />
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
              <RequestList
                rows={history.data.requests}
                selected={requestId}
                recent={recent}
              />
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
              <p className="receiver-meta">
                <code>{endpoint.data.id.slice(0, 12)}…</code>
                <time dateTime={endpoint.data.createdAt}>
                  Created {timestamp(endpoint.data.createdAt)}
                </time>
              </p>
              <code className="receiver-url">{endpoint.data.receiverUrl}</code>
            </div>
            <CopyButton
              key={endpoint.data.receiverUrl}
              value={endpoint.data.receiverUrl}
            />
          </section>
          <div className="endpoint-tools">
            <button
              className="button secondary"
              onClick={() => setSettings(true)}
            >
              Configure response
            </button>
            <button
              className="button secondary small"
              onClick={() => {
                rotate.reset();
                setRotation(true);
              }}
            >
              Rotate receiver URL
            </button>
          </div>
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
  return (
    <WorkspaceShell create={<CreateEndpoint shortcut />}>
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
    </WorkspaceShell>
  );
}

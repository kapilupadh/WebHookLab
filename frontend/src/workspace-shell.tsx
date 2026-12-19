import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ChevronRight,
  ChevronDown,
  PanelsTopLeft,
  Link2,
  LogOut,
  Menu,
  Settings,
  X,
} from "lucide-react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { api } from "./api";
import { Brand } from "./auth/auth-view";
import { Appearance } from "./auth/appearance";
import { useAccountSession, useSignOut } from "./account";

const compact = "(max-width: 1100px)";

export function useRecentEndpoints() {
  return useQuery({
    queryKey: ["endpoints", 0],
    queryFn: ({ signal }) => api.endpoints(0, signal),
  });
}

export function WorkspaceShell({
  children,
  create,
}: {
  children: ReactNode;
  create: ReactNode;
}) {
  const location = useLocation();
  const [openPath, setOpenPath] = useState<string | null>(null);
  const open = openPath === location.key;
  const [narrow, setNarrow] = useState(
    () => window.matchMedia?.(compact)?.matches ?? false,
  );
  const modal = open && narrow;
  useEffect(() => {
    const media = window.matchMedia?.(compact);
    if (!media) return;
    const update = () => setNarrow(media.matches);
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);
  const isAccount = location.pathname === "/account";
  const title =
    location.pathname === "/"
      ? "Overview"
      : isAccount
        ? "Account"
        : "Endpoints";
  const session = useAccountSession();
  const logout = useSignOut();
  const endpoints = useRecentEndpoints();
  const drawer = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const accountMenu = useRef<HTMLDetailsElement>(null);
  const close = () => setOpenPath(null);

  useEffect(() => {
    if (accountMenu.current) accountMenu.current.open = false;
  }, [location.key]);

  useEffect(() => {
    if (!modal) return;
    const panel = drawer.current;
    const menu = trigger.current;
    const pageOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel?.querySelector<HTMLElement>(".sidebar-close")?.focus();
    function keyboard(event: KeyboardEvent) {
      if (
        event.key === "Escape" &&
        event.target instanceof Element &&
        event.target.closest(".auth-appearance-menu")
      )
        return;
      if (event.key === "Escape") {
        setOpenPath(null);
        return;
      }
      if (event.key !== "Tab") return;
      const list = Array.from(
        panel?.querySelectorAll<HTMLElement>(
          "a[href], button:not(:disabled), summary",
        ) ?? [],
      ).filter(
        (item) => item.tabIndex >= 0 && item.getClientRects().length > 0,
      );
      const first = list[0],
        last = list.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      }
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
    document.addEventListener("keydown", keyboard);
    return () => {
      document.removeEventListener("keydown", keyboard);
      document.body.style.overflow = pageOverflow;
      if (menu?.getClientRects().length) menu.focus();
    };
  }, [modal]);

  return (
    <div className="shell">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      {open && (
        <button
          className="drawer-scrim"
          type="button"
          tabIndex={-1}
          aria-label="Dismiss navigation"
          onClick={close}
        />
      )}
      <aside
        id="workspace-sidebar"
        role={modal ? "dialog" : undefined}
        aria-modal={modal || undefined}
        aria-label="Workspace navigation"
        ref={drawer}
        className={`sidebar ${open ? "drawer-open" : ""}`}
      >
        <div className="sidebar-top">
          <Link to="/" aria-label="WebhookLab home" onClick={close}>
            <Brand />
          </Link>
          <button
            className="button secondary sidebar-close"
            aria-label="Dismiss workspace drawer"
            onClick={close}
          >
            <X size={16} />
          </button>
          <p className="sidebar-workspace">Private workspace</p>
        </div>
        <div className="sidebar-controls">
          <div className="sidebar-main">
            <nav aria-label="Main navigation">
              <NavLink to="/" end onClick={close}>
                <PanelsTopLeft size={16} aria-hidden /> Dashboard
              </NavLink>
              <NavLink to="/endpoints" onClick={close}>
                <Link2 size={16} aria-hidden /> Endpoints
              </NavLink>
              <Link to="/#recent-requests" onClick={close}>
                <Activity size={16} aria-hidden /> Recent requests
              </Link>
              <NavLink to="/account" onClick={close}>
                <Settings size={16} aria-hidden /> Account
              </NavLink>
            </nav>
            {create}
            <section
              className="sidebar-recent"
              aria-labelledby="sidebar-recent-title"
            >
              <h2 id="sidebar-recent-title">Recent endpoints</h2>
              {(endpoints.data?.endpoints ?? []).slice(0, 5).map((item) => (
                <NavLink
                  key={item.id}
                  to={`/endpoints/${item.id}`}
                  onClick={close}
                  title={item.id}
                >
                  <Link2 size={13} aria-hidden />
                  <code>{item.id.slice(0, 10)}…</code>
                  <ChevronRight size={12} aria-hidden />
                </NavLink>
              ))}
              {!endpoints.data?.endpoints.length && (
                <p>
                  {endpoints.isPending
                    ? "Loading endpoints…"
                    : endpoints.isError
                      ? "Could not load endpoints."
                      : "No endpoints yet."}
                </p>
              )}
            </section>
          </div>
          <div className="sidebar-bottom">
            {session && (
              <details className="workspace-account" ref={accountMenu}>
                <summary>
                  <span>
                    <strong>{session.user.email}</strong>
                    <small>Account</small>
                  </span>
                  <ChevronDown size={14} aria-hidden />
                </summary>
                <div className="workspace-account-actions">
                  <Link to="/account" onClick={close}>
                    <Settings size={15} /> Account settings
                  </Link>
                  <button
                    disabled={logout.isPending}
                    onClick={() => logout.mutate()}
                  >
                    <LogOut size={15} /> Sign out
                  </button>
                </div>
                {logout.error && (
                  <p role="alert" className="notice">
                    {logout.error.message}
                  </p>
                )}
              </details>
            )}
            {isAccount ? (
              <a className="subtle-link" href="#appearance" onClick={close}>
                Appearance
              </a>
            ) : (
              <Appearance side="up" />
            )}
          </div>
        </div>
      </aside>
      <div className="workspace" inert={modal}>
        <header className="topbar">
          <button
            ref={trigger}
            type="button"
            className="mobile-toggle button secondary"
            aria-controls="workspace-sidebar"
            aria-expanded={open}
            aria-label={open ? "Close navigation" : "Open navigation"}
            onClick={() => setOpenPath(open ? null : location.key)}
          >
            {open ? <X size={17} /> : <Menu size={17} />}
          </button>
          <nav aria-label="Breadcrumb" className="workspace-crumb">
            <Link to="/" aria-label="WebhookLab home">
              <Brand />
            </Link>
            <span aria-hidden>/</span>
            <span aria-current="page">{title}</span>
          </nav>
        </header>
        <main id="main" tabIndex={-1} className="content">
          {children}
        </main>
      </div>
    </div>
  );
}

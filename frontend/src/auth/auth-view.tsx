import { useId, useState } from "react";
import {
  ArrowRight,
  CircleAlert,
  Eye,
  EyeOff,
  LoaderCircle,
} from "lucide-react";
import { Link } from "react-router-dom";
import { Appearance } from "./appearance";
import "./auth.css";

export function Brand() {
  return (
    <div className="auth-brand">
      <svg
        viewBox="0 0 32 32"
        width="32"
        height="32"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M8 16h7a4 4 0 0 0 4-4v-2m-8 6h4a4 4 0 0 1 4 4v2"
          stroke="currentColor"
          strokeWidth="2.25"
          strokeLinecap="round"
        />
        <circle cx="7" cy="16" r="3.35" fill="currentColor" />
        <circle
          cx="21"
          cy="7"
          r="3.35"
          stroke="currentColor"
          strokeWidth="2.25"
        />
        <path
          d="m18.1 23.4 2.9 3 3-3"
          stroke="currentColor"
          strokeWidth="2.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span>WebhookLab</span>
    </div>
  );
}

function SignalArt() {
  const grid = useId();
  const trace =
    "M34 170h100c27 0 39-11 39-39V88c0-23 13-35 36-35h84c24 0 35 12 35 35v51c0 21 11 31 33 31h159";
  const returnTrace =
    "M34 170h166c18 0 28 10 28 29v5c0 16 9 24 26 24h120c19 0 28-9 28-28v-4c0-17 9-26 28-26h90";
  return (
    <svg
      className="auth-signal"
      viewBox="0 0 554 278"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <pattern id={grid} width="23" height="23" patternUnits="userSpaceOnUse">
          <path d="M23 0H0v23" stroke="#292929" strokeWidth="1" />
        </pattern>
      </defs>
      <rect x="0" y="0" width="554" height="278" fill={`url(#${grid})`} />
      <g stroke="#373737" strokeDasharray="3 6">
        <path d="M34 10v247m486-247v247M0 170h554M0 53h554M0 228h554" />
      </g>
      <g stroke="#727272" strokeWidth="1.25">
        <path d={returnTrace} />
        <path d="M127 170v-48c0-17-9-26-27-26H58m375 74v-37q0-24 24-24h42" />
      </g>
      <path d={trace} stroke="#888" strokeWidth="1.5" />
      <g strokeWidth="2.5" strokeLinecap="round" className="auth-pulses">
        <path
          className="auth-pulse auth-pulse-blue"
          d={trace}
          pathLength="100"
        />
        <path
          className="auth-pulse auth-pulse-red"
          d={trace}
          pathLength="100"
        />
        <path
          className="auth-pulse auth-pulse-green"
          d={returnTrace}
          pathLength="100"
        />
        <path
          className="auth-pulse auth-pulse-yellow"
          d={returnTrace}
          pathLength="100"
        />
      </g>
      <g fill="#141414" stroke="#9b9b9b">
        <circle cx="58" cy="96" r="4" />
        <circle cx="499" cy="109" r="4" />
        <circle cx="127" cy="170" r="5" />
        <circle cx="433" cy="170" r="5" />
        <circle cx="266" cy="228" r="4" />
        <circle cx="34" cy="170" r="10" />
        <circle cx="520" cy="170" r="10" />
      </g>
      <circle cx="34" cy="170" r="3" fill="#f4f4f4" />
      <path
        d="m517 167 4 3-4 3"
        stroke="#f4f4f4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="235" y="38" width="30" height="30" rx="6" fill="#e9e9e9" />
      <path
        d="M242 54h5l2-6 3 10 2-4h4"
        stroke="#171717"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

type AuthViewProps = {
  register: boolean;
  expired: boolean;
  email: string;
  password: string;
  setEmail: (value: string) => void;
  setPassword: (value: string) => void;
  pending: boolean;
  error?: string;
  submit: () => void;
};

export function AuthView({
  register,
  expired,
  email,
  password,
  setEmail,
  setPassword,
  pending,
  error,
  submit,
}: AuthViewProps) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const [checked, setChecked] = useState(false);
  const problem =
    password.length < 15
      ? "Enter at least 15 characters."
      : password.length > 128 || new TextEncoder().encode(password).length > 256
        ? "Use no more than 128 characters or 256 UTF-8 bytes."
        : undefined;
  const passError = register && checked ? problem : undefined;

  return (
    <main className="auth-layout">
      <aside className="auth-editorial" aria-label="WebhookLab">
        <Brand />
        <div className="auth-editorial-body">
          <p className="auth-display">
            Every request
            <br /> tells a story.
          </p>
          <p className="auth-tagline">Capture. Inspect. Understand.</p>
          <SignalArt />
        </div>
      </aside>
      <section className="auth-panel" aria-labelledby={`${id}-title`}>
        <header className="auth-top">
          <div className="auth-mobile-brand">
            <Brand />
          </div>
          <Appearance />
        </header>
        <div className="auth-content">
          <div className="auth-intro">
            <h1 id={`${id}-title`}>
              {register ? "Create an account." : "Welcome back."}
            </h1>
            <p>
              {register
                ? "Set up your workspace to capture and inspect webhooks."
                : "Sign in to inspect the requests coming into your workspace."}
            </p>
          </div>
          {expired && (
            <p className="auth-notice" role="status">
              Your session ended. Sign in to continue.
            </p>
          )}
          <form
            className="auth-form"
            aria-busy={pending}
            onSubmit={(event) => {
              event.preventDefault();
              if (pending) return;
              if (register && problem) {
                setChecked(true);
                return;
              }
              submit();
            }}
          >
            <div className="auth-field" data-slot="field">
              <label htmlFor={`${id}-email`}>Email</label>
              <input
                data-slot="input"
                id={`${id}-email`}
                name="email"
                type="email"
                autoComplete="username"
                autoCapitalize="none"
                placeholder="you@example.com"
                required
                maxLength={254}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>
            <div className="auth-field" data-slot="field">
              <label htmlFor={`${id}-password`}>Password</label>
              <div className="auth-password">
                <input
                  data-slot="input"
                  id={`${id}-password`}
                  name="password"
                  type={visible ? "text" : "password"}
                  autoComplete={register ? "new-password" : "current-password"}
                  spellCheck={false}
                  autoCapitalize="none"
                  required
                  maxLength={128}
                  value={password}
                  onBlur={() => {
                    if (password) setChecked(true);
                  }}
                  onChange={(event) => setPassword(event.target.value)}
                  aria-invalid={passError ? true : undefined}
                  aria-describedby={register ? `${id}-hint` : undefined}
                />
                <button
                  type="button"
                  className="auth-reveal"
                  aria-label={visible ? "Hide password" : "Show password"}
                  onClick={() => setVisible(!visible)}
                >
                  {visible ? (
                    <EyeOff className="auth-eye-icon" size={18} aria-hidden />
                  ) : (
                    <Eye className="auth-eye-icon" size={18} aria-hidden />
                  )}
                </button>
              </div>
              {register && (
                <p className="auth-hint" id={`${id}-hint`} aria-live="polite">
                  {passError ??
                    (!problem
                      ? "Password meets the length requirements."
                      : "Use at least 15 characters. A passphrase works well.")}
                </p>
              )}
            </div>
            {error && (
              <p className="auth-notice" role="alert">
                <CircleAlert size={17} aria-hidden /> <span>{error}</span>
              </p>
            )}
            <button type="submit" className="auth-submit" disabled={pending}>
              <span className="auth-submit-label">
                {pending
                  ? register
                    ? "Creating account…"
                    : "Signing in…"
                  : register
                    ? "Register"
                    : "Sign in"}
              </span>
              {pending ? (
                <LoaderCircle size={17} className="auth-spinner" aria-hidden />
              ) : (
                <ArrowRight
                  className="auth-submit-arrow"
                  size={17}
                  aria-hidden
                />
              )}
            </button>
          </form>
          <div className="auth-secondary">
            {register ? "Already have an account?" : "New to WebhookLab?"}{" "}
            <Link to={register ? "/login" : "/register"}>
              {register ? "Back to sign in" : "Create an account"}
            </Link>
          </div>
        </div>
      </section>
    </main>
  );
}

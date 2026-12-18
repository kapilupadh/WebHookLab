import { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

const preferenceKey = "webhooklab-theme";
const choices = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
  { value: "system", label: "System", Icon: Monitor },
] as const;

type Theme = (typeof choices)[number]["value"];

function readPreference(): Theme {
  try {
    const value = window.localStorage.getItem(preferenceKey);
    if (value === "dark" || value === "system") return value;
  } catch {
    // Theme selection still works when browser storage is disabled.
  }
  return "light";
}

export function ThemeSwitcher() {
  const [theme, setTheme] = useState(readPreference);

  useEffect(() => {
    const media =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : undefined;
    function apply() {
      const resolved =
        theme === "dark" || (theme === "system" && media?.matches)
          ? "dark"
          : "light";
      document.documentElement.dataset.theme = resolved;
    }
    apply();
    if (theme === "system") media?.addEventListener("change", apply);
    return () => {
      if (theme === "system") media?.removeEventListener("change", apply);
    };
  }, [theme]);

  function select(value: Theme) {
    setTheme(value);
    try {
      window.localStorage.setItem(preferenceKey, value);
    } catch {
      // The active session retains the preference in React state.
    }
  }

  return (
    <div className="theme-switcher" role="group" aria-label="Appearance">
      {choices.map(({ value, label, Icon }) => (
        <button
          key={value}
          type="button"
          aria-pressed={theme === value}
          onClick={() => select(value)}
        >
          <Icon size={13} aria-hidden /> {label}
        </button>
      ))}
    </div>
  );
}

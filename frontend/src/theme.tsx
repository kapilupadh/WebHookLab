import { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

const preferenceKey = "webhooklab-theme";
export const themeChoices = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
  { value: "system", label: "System", Icon: Monitor },
] as const;

type Theme = (typeof themeChoices)[number]["value"];

function readPreference(): Theme {
  try {
    const value = window.localStorage.getItem(preferenceKey);
    if (value === "dark" || value === "system") return value;
  } catch {
    // Theme selection still works when browser storage is disabled.
  }
  return "light";
}

function setDocumentTheme(theme: "light" | "dark") {
  document.documentElement.dataset.theme = theme;
}

export function useThemePreference(applyTheme = setDocumentTheme) {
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
      applyTheme(resolved);
    }
    apply();
    if (theme === "system") media?.addEventListener("change", apply);
    return () => {
      if (theme === "system") media?.removeEventListener("change", apply);
    };
  }, [theme, applyTheme]);

  function select(value: Theme) {
    setTheme(value);
    try {
      window.localStorage.setItem(preferenceKey, value);
    } catch {
      // The active session retains the preference in React state.
    }
  }

  return { theme, select };
}

export function ThemeSwitcher() {
  const { theme, select } = useThemePreference();
  return (
    <div className="theme-switcher" role="group" aria-label="Appearance">
      {themeChoices.map(({ value, label, Icon }) => (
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

import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { Check, ChevronDown } from "lucide-react";
import { themeChoices, useThemePreference } from "../theme";

function useAuthTheme() {
  const first = useRef(true);
  const active = useRef<ViewTransition | null>(null);
  const revision = useRef(0);
  const apply = useCallback((theme: "light" | "dark") => {
    const root = document.documentElement;
    const initial = first.current;
    first.current = false;
    if (!active.current && root.dataset.theme === theme) return;
    const generation = ++revision.current;
    active.current?.skipTransition();
    active.current = null;

    function update() {
      if (generation === revision.current) root.dataset.theme = theme;
    }
    if (
      initial ||
      root.dataset.theme === theme ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ||
      typeof document.startViewTransition !== "function"
    ) {
      delete root.dataset.authThemeTransition;
      update();
      return;
    }

    root.dataset.authThemeTransition = theme;
    try {
      const transition = document.startViewTransition(update);
      active.current = transition;
      function finish() {
        if (generation !== revision.current) return;
        active.current = null;
        delete root.dataset.authThemeTransition;
      }
      void transition.ready.catch(() => {});
      void transition.finished.then(finish, finish);
    } catch {
      delete root.dataset.authThemeTransition;
      update();
    }
  }, []);

  useEffect(
    () => () => {
      revision.current += 1;
      active.current?.skipTransition();
      active.current = null;
      delete document.documentElement.dataset.authThemeTransition;
    },
    [],
  );

  return useThemePreference(apply);
}

export function Appearance({ side = "down" }: { side?: "up" | "down" } = {}) {
  const { theme, select } = useAuthTheme();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const initial = useRef(0);
  const id = useId();
  const SelectedIcon = themeChoices.find(
    (choice) => choice.value === theme,
  )?.Icon;

  useEffect(() => {
    if (!open) return;
    items.current[initial.current]?.focus();
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function close() {
    trigger.current?.focus();
    setOpen(false);
  }

  function navigate(event: KeyboardEvent, index: number) {
    const last = themeChoices.length - 1;
    const next = {
      ArrowDown: index === last ? 0 : index + 1,
      ArrowUp: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (next !== undefined) {
      event.preventDefault();
      items.current[next]?.focus();
    }
  }

  return (
    <div
      className="auth-appearance"
      data-side={side}
      ref={root}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        className="auth-appearance-trigger"
        type="button"
        ref={trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          initial.current = 0;
          setOpen(!open);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            initial.current =
              event.key === "ArrowUp" ? themeChoices.length - 1 : 0;
            if (open) items.current[initial.current]?.focus();
            else setOpen(true);
          }
        }}
      >
        {SelectedIcon && (
          <SelectedIcon
            key={theme}
            className="auth-theme-icon"
            size={15}
            aria-hidden
          />
        )}{" "}
        Appearance{" "}
        <ChevronDown
          className="auth-appearance-chevron"
          size={13}
          aria-hidden
        />
      </button>
      <div
        className="auth-appearance-menu"
        data-open={open}
        inert={!open}
        aria-hidden={!open}
        role="menu"
        id={id}
        aria-label="Appearance"
      >
        {themeChoices.map(({ value, label, Icon }, index) => (
          <button
            type="button"
            key={value}
            role="menuitemradio"
            aria-checked={value === theme}
            tabIndex={-1}
            ref={(element) => {
              items.current[index] = element;
            }}
            onKeyDown={(event) => navigate(event, index)}
            onClick={() => {
              select(value);
              close();
            }}
          >
            <Icon size={15} aria-hidden /> <span>{label}</span>
            <Check className="auth-theme-check" size={15} aria-hidden />
          </button>
        ))}
      </div>
    </div>
  );
}

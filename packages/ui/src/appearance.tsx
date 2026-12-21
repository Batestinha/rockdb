import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";

import { IconTooltips } from './components/icon-tooltips.js';
import { installRovingFocus } from './components/roving-focus.js';

import { THEMES, resolvedTheme, type Appearance, type AppearanceDevice, type AppearancePatch,
  type DesktopDensity, type ThemeChoice } from "./appearance-profiles.js";
import { useSyncedAppearance, type AppearanceSync } from "./use-synced-appearance.js";

export * from "./appearance-profiles.js";
export type { AppearanceSync } from "./use-synced-appearance.js";

function readAppearance(app: string, fallback: Appearance = { theme: "dark" }): Appearance {
  try {
    const theme = localStorage.getItem(app + "-theme") as ThemeChoice;
    if (THEMES.includes(theme)) return { theme };
  } catch { /* Storage is optional. */ }
  return fallback;
}

type AppearanceSettings = Appearance & {
  device?: AppearanceDevice | undefined;
  density?: DesktopDensity | undefined;
  editable: boolean;
  error?: boolean | undefined;
  retry?: (() => Promise<void>) | undefined;
  setAppearance: (next: AppearancePatch) => void;
};
type AppearanceState = AppearanceSettings & { resolvedTheme: "dark" | "light" };
const AppearanceContext = createContext<AppearanceState>({ theme: "dark", resolvedTheme: "dark", editable: true, setAppearance: () => {} });

type AppearanceProviderProps = { app: string; fallback?: Appearance; theme?: ThemeChoice; sync?: AppearanceSync; children: ReactNode };
export function AppearanceProvider(props: AppearanceProviderProps) {
  if (props.sync) return <SyncedAppearanceProvider app={props.app} sync={props.sync}>{props.children}</SyncedAppearanceProvider>;
  return <LocalAppearanceProvider {...props} />;
}

function SyncedAppearanceProvider({ app, sync, children }: { app: string; sync: AppearanceSync; children: ReactNode }) {
  const { appearance, ...settings } = useSyncedAppearance(app, sync);
  return <AppearanceRoot settings={{ ...appearance, ...settings }}>{children}</AppearanceRoot>;
}

function LocalAppearanceProvider(props: AppearanceProviderProps) {
  const [saved, setState] = useState<Appearance>(() => readAppearance(props.app, props.fallback));
  const appearance = useMemo(() => ({ theme: props.theme ?? saved.theme }), [saved, props.theme]);
  const setAppearance = useCallback((next: Partial<Appearance>) => {
    setState((current) => {
      const merged = { ...current, ...next };
      try { localStorage.setItem(props.app + "-theme", merged.theme); } catch { /* storage blocked */ }
      return merged;
    });
  }, [props.app]);
  return <AppearanceRoot settings={{ ...appearance, setAppearance, editable: true }}>{props.children}</AppearanceRoot>;
}

function AppearanceRoot({ settings, children }: { settings: AppearanceSettings; children: ReactNode }) {
  useEffect(() => installRovingFocus(document), []);
  const [system, setSystem] = useState(() => resolvedTheme("system"));
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const query = matchMedia("(prefers-color-scheme: light)");
    const changed = () => setSystem(query.matches ? "light" : "dark");
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);
  const { theme, density } = settings;
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = resolvedTheme(theme);
    root.style.colorScheme = root.dataset.theme;
    if (density) root.dataset.appearanceDensity = density;
    else delete root.dataset.appearanceDensity;
  }, [theme, density, system]);
  const value = { ...settings, resolvedTheme: theme === "system" ? system : theme };
  return <AppearanceContext.Provider value={value}>{children}<IconTooltips /></AppearanceContext.Provider>;
}

export function useAppearance() {
  return useContext(AppearanceContext);
}

export type ThemeChoice = "dark" | "light" | "system";
export type Appearance = { theme: ThemeChoice };
export type DesktopDensity = "comfortable" | "compact";
export type AppearanceDevice = "phone" | "desktop";
export type DesktopAppearance = Appearance & { density: DesktopDensity };
export type AppearanceProfiles = { phone: Appearance; desktop: DesktopAppearance };
export type AppearancePatch = Partial<DesktopAppearance>;

export const THEMES: readonly ThemeChoice[] = ["dark", "light", "system"];
const DENSITIES: readonly DesktopDensity[] = ["comfortable", "compact"];
export const APPEARANCE_DESKTOP_QUERY = "(min-width: 840px)";
export const defaultAppearanceProfiles: AppearanceProfiles = {
  phone: { theme: "system" }, desktop: { theme: "system", density: "compact" },
};

export function resolvedTheme(choice: ThemeChoice): "dark" | "light" {
  if (choice !== "system") return choice;
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

export function appearanceDevice(): AppearanceDevice {
  return typeof matchMedia === "function" && matchMedia(APPEARANCE_DESKTOP_QUERY).matches ? "desktop" : "phone";
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function readProfile(value: unknown): Appearance | undefined {
  const profile = record(value);
  if (!profile || !THEMES.includes(profile.theme as ThemeChoice)) return undefined;
  return { theme: profile.theme as ThemeChoice };
}

export function parseAppearanceProfiles(value: unknown): AppearanceProfiles | undefined {
  const profiles = record(value);
  const phone = readProfile(profiles?.phone);
  const desktop = readProfile(profiles?.desktop);
  const density = record(profiles?.desktop)?.density as DesktopDensity;
  return phone && desktop && DENSITIES.includes(density) ? { phone, desktop: { ...desktop, density } } : undefined;
}

const cacheKey = (app: string) => `${app}-appearance-profiles-v2`;
const signedOutPath = /^\/(?:login|signed-out)(?:\/|$)/u;
const sessionCookie = /(?:^|;\s*)(?:__Host-topomare-csrf|topomare_csrf|__Host-wabp-csrf|wabp-csrf)=/u;

export function readAppearanceCache(app: string): { owner: string; profiles: AppearanceProfiles } | undefined {
  try {
    if (signedOutPath.test(location.pathname) || !sessionCookie.test(document.cookie)) return undefined;
    const cached = record(JSON.parse(localStorage.getItem(cacheKey(app)) ?? "null"));
    const profiles = parseAppearanceProfiles(cached?.profiles);
    if (typeof cached?.owner === "string" && profiles) return { owner: cached.owner, profiles };
  } catch { /* Optional display cache. */ }
  return undefined;
}

export function writeAppearanceCache(app: string, owner: string | null, profiles?: AppearanceProfiles) {
  try {
    if (owner && profiles) localStorage.setItem(cacheKey(app), JSON.stringify({ owner, profiles }));
    else localStorage.removeItem(cacheKey(app));
  } catch { /* Optional display cache. */ }
}

/** Inline boot script shared by the hosts' Vite configurations. The server remains the source of truth. */
export function appearanceProfilesBootScript(app: string): string {
  return `(() => {
    const root = document.documentElement;
    const match = query => typeof matchMedia === "function" && matchMedia(query).matches;
    const device = match(${JSON.stringify(APPEARANCE_DESKTOP_QUERY)}) ? "desktop" : "phone";
    let profile;
    try {
      if (!${signedOutPath}.test(location.pathname) && ${sessionCookie}.test(document.cookie)) {
        const cache = JSON.parse(localStorage.getItem(${JSON.stringify(cacheKey(app))}) || "null");
        if (typeof cache?.owner === "string") profile = cache.profiles?.[device];
      }
    } catch { /* Optional display cache. */ }
    const theme = ${JSON.stringify(THEMES)}.includes(profile?.theme) ? profile.theme : "system";
    root.dataset.theme = theme === "system" ? (match("(prefers-color-scheme: light)") ? "light" : "dark") : theme;
    root.style.colorScheme = root.dataset.theme;
    if (device === "desktop") root.dataset.appearanceDensity = ${JSON.stringify(DENSITIES)}.includes(profile?.density) ? profile.density : "compact";
  })();`;
}

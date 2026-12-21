import { useCallback, useEffect, useRef, useState } from "react";
import { APPEARANCE_DESKTOP_QUERY, appearanceDevice, defaultAppearanceProfiles, parseAppearanceProfiles,
  readAppearanceCache, writeAppearanceCache, type AppearanceDevice, type AppearancePatch, type AppearanceProfiles } from "./appearance-profiles.js";

export interface AppearanceSync {
  /** Undefined during session verification, null after sign-out. */
  owner: string | null | undefined;
  load(signal: AbortSignal): Promise<unknown>;
  patch(profile: AppearanceDevice, fields: AppearancePatch, signal: AbortSignal): Promise<unknown>;
}

type View = { owner: string | null; profiles: AppearanceProfiles; ready: boolean; saving: boolean; error: boolean };
const emptyView: View = { owner: null, profiles: defaultAppearanceProfiles, ready: false, saving: false, error: false };

export function useSyncedAppearance(app: string, { owner, load, patch }: AppearanceSync) {
  const [device, setDevice] = useState(appearanceDevice);
  const [view, setView] = useState<View>(() => ({ ...emptyView, ...readAppearanceCache(app) }));
  const active = useRef<{ owner: string; abort: AbortController; version: number; reading: boolean; writing: boolean } | null>(null);
  const current = useRef(view);
  const show = useCallback((next: View) => { current.current = next; setView(next); }, []);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const media = matchMedia(APPEARANCE_DESKTOP_QUERY);
    const changed = () => setDevice(appearanceDevice());
    media.addEventListener("change", changed);
    changed();
    return () => media.removeEventListener("change", changed);
  }, []);

  const refresh = useCallback(async () => {
    const request = active.current;
    if (!request || request.reading || request.writing) return;
    request.reading = true;
    const version = request.version;
    try {
      const profiles = parseAppearanceProfiles(await load(request.abort.signal));
      if (!profiles) throw new Error("Invalid appearance profiles.");
      if (active.current !== request || request.version !== version) return;
      writeAppearanceCache(app, request.owner, profiles);
      show({ owner: request.owner, profiles, ready: true, saving: false, error: false });
    } catch {
      if (active.current === request && request.version === version) show({ ...current.current, error: true });
    } finally { request.reading = false; }
  }, [app, load, show]);

  useEffect(() => {
    if (owner === undefined) return;
    if (owner === null) {
      show(emptyView);
      writeAppearanceCache(app, null);
      return;
    }
    const saved = readAppearanceCache(app);
    show({ ...emptyView, owner, profiles: saved?.owner === owner ? saved.profiles : defaultAppearanceProfiles });
    const request = { owner, abort: new AbortController(), version: 0, reading: false, writing: false };
    active.current = request;
    const loadCurrent = () => { void refresh(); };
    const visible = () => { if (!document.hidden) loadCurrent(); };
    const timer = window.setInterval(visible, 60_000);
    document.addEventListener("visibilitychange", visible);
    loadCurrent();
    window.addEventListener("focus", loadCurrent);
    window.addEventListener("pageshow", loadCurrent);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
      active.current = null;
      request.abort.abort();
      window.removeEventListener("focus", loadCurrent);
      window.removeEventListener("pageshow", loadCurrent);
    };
  }, [app, owner, refresh, show]);

  const setAppearance = useCallback((fields: AppearancePatch) => {
    const request = active.current;
    const before = current.current;
    if (!request || request.owner !== owner || request.writing || !before.ready) return;
    // Capture the device at the action, so a resize during the save cannot redirect a write.
    const profile = device;
    const { density, ...appearance } = fields;
    const changes: AppearancePatch = profile === "desktop" && density ? { ...appearance, density } : appearance;
    if ((!changes.theme || changes.theme === before.profiles.desktop.theme) &&
        (!changes.density || changes.density === before.profiles.desktop.density)) return;
    request.writing = true;
    ++request.version;
    const optimistic = {
      phone: { ...before.profiles.phone, ...appearance },
      desktop: { ...before.profiles.desktop, ...changes },
    };
    show({ ...before, profiles: optimistic, saving: true, error: false });
    void (async () => {
      try {
        const saved = await patch(profile, changes, request.abort.signal);
        const profiles = parseAppearanceProfiles({ ...optimistic, [profile]: saved });
        if (!profiles) throw new Error("Invalid appearance profile.");
        if (active.current !== request) return;
        const theme = profiles[profile].theme;
        profiles.desktop.theme = profiles.phone.theme = theme;
        writeAppearanceCache(app, request.owner, profiles);
        show({ ...before, profiles, error: false });
      } catch {
        if (active.current === request) show({ ...before, error: true });
      } finally { request.writing = false; }
    })();
  }, [app, device, owner, patch, show]);

  const visible = owner === undefined || (owner !== null && view.owner === owner) ? view : emptyView;
  return { device, appearance: visible.profiles[device],
    density: device === "desktop" ? visible.profiles.desktop.density : undefined,
    editable: visible.ready && !visible.saving, error: visible.error, retry: refresh, setAppearance };
}

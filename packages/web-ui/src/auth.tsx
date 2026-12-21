import { Alert, Button, LoadingIndicator, Result } from "@topomare/ui";

import { Home, LogIn, LogOut } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AUTH_INVALID_EVENT, SIGNED_OUT_EVENT, authenticationLocale, authCopy, autoSignIn, loginUrl, observedFetch, resetLoginAttempt, type AuthenticationLocale } from "./browser-auth.js";
import { z } from "zod";
const BrowserSessionSchema = z.object({ authenticated: z.literal(true), user: z.object({ id: z.string().uuid(), displayName: z.string().min(1) }) });
export type BrowserSession = z.infer<typeof BrowserSessionSchema>;
export type AuthGateMessages = { checkingAccess: string; sessionError: string };
type SessionState =
  | { kind: "LOADING" }
  | { kind: "STOPPED"; message: string }
  | { kind: "ERROR"; message: string; offline: boolean }
  | { kind: "AUTHENTICATED"; session: BrowserSession };

export function csrfToken(): string | undefined {
  for (const part of document.cookie.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name && ["__Host-topomare-csrf", "topomare_csrf"].includes(name)) return decodeURIComponent(value.join("="));
  }
  return undefined;
}
function request(prefix: string, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.method && !["GET", "HEAD", "OPTIONS"].includes(init.method.toUpperCase())) {
    const csrf = csrfToken();
    if (csrf) headers.set("x-topomare-csrf", csrf);
  }
  return observedFetch(prefix + path, { ...init, headers });
}
export function apiRequest(path: string, init: RequestInit = {}): Promise<Response> {
  return request("/api", path, init);
}
export function platformRequest(path: string, init: RequestInit = {}): Promise<Response> {
  return request("/platform-api", path, init);
}
export function AuthGate({ children, messages, locale = authenticationLocale(), offlineFallback }: {
  children: (session: BrowserSession) => ReactNode;
  messages?: AuthGateMessages;
  locale?: AuthenticationLocale;
  offlineFallback?: ReactNode;
}) {
  const [state, setState] = useState<SessionState>({ kind: "LOADING" });
  const generation = useRef(0);
  const stopped = useRef(false);
  const text = authCopy(locale);
  const load = useCallback(async () => {
    if (stopped.current) return;
    const attempt = ++generation.current;
    let response: Response;
    try {
      response = await platformRequest("/v1/auth/session", { signal: AbortSignal.timeout(10_000) });
    } catch {
      if (attempt === generation.current) setState({ kind: "ERROR", message: authCopy(locale).failed, offline: true });
      return;
    }
    if (attempt !== generation.current) return;
    try {
      if (response.status === 401) {
        const body = await response.json().catch(() => ({})) as { error?: string; code?: string };
        if (attempt !== generation.current) return;
        const signedOut = body.code === "session_signed_out" || body.error === "session_signed_out";
        if (signedOut) stopped.current = true;
        if (!signedOut && autoSignIn("/platform-api", locale)) {
          setState({ kind: "LOADING" });
          return;
        }
        setState({ kind: "STOPPED", message: signedOut ? authCopy(locale).signedOut : authCopy(locale).loop });
        return;
      }
      if (!response.ok) {
        setState({ kind: "ERROR", message: response.status === 403 ? authCopy(locale).denied : authCopy(locale).failed, offline: false });
        return;
      }
      const session = BrowserSessionSchema.parse(await response.json());
      if (attempt !== generation.current) return;
      resetLoginAttempt();
      setState({ kind: "AUTHENTICATED", session });
    } catch {
      if (attempt === generation.current) setState({ kind: "ERROR", message: authCopy(locale).failed, offline: false });
    }
  }, [locale]);
  useEffect(() => {
    const check = () => { void load(); };
    const visible = () => { if (document.visibilityState === "visible") check(); };
    const signedOut = () => {
      stopped.current = true;
      ++generation.current;
      setState({ kind: "STOPPED", message: authCopy(locale).signedOut });
    };
    check();
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener(AUTH_INVALID_EVENT, check);
    window.addEventListener(SIGNED_OUT_EVENT, signedOut);
    return () => {
      ++generation.current;
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener(AUTH_INVALID_EVENT, check);
      window.removeEventListener(SIGNED_OUT_EVENT, signedOut);
    };
  }, [load, locale]);
  if (state.kind === "LOADING") return <LoadingIndicator fullScreen label={messages?.checkingAccess ?? text.checking} />;
  if (state.kind === "STOPPED") return <Result status="info" title={state.message} extra={<Button variant="primary" icon={<LogIn size={17} />} href={loginUrl("/platform-api", locale)} onClick={resetLoginAttempt}>{text.login}</Button>} />;
  if (state.kind === "ERROR") return state.offline && offlineFallback ? <>{offlineFallback}</> :
    <Alert tone="error" withIcon title={messages?.sessionError ?? text.failed} detail={state.message} />;
  return <>{children(state.session)}</>;
}
export function HubButton({ label }: { label?: string }) {
  return <Button aria-label={label ?? authCopy().hub} icon={<Home size={16} />} href="/platform-api/v1/auth/hub">{label ?? authCopy().hub}</Button>;
}
export function SignOutButton({ label }: { label?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const logout = async () => {
    setBusy(true);
    setError(false);
    try {
      const response = await platformRequest("/v1/auth/logout/workspace", { method: "POST" });
      if (!response.ok) throw new Error("logout_failed");
      const { logoutUrl } = await response.json() as { logoutUrl: string };
      const url = new URL(logoutUrl);
      if (url.protocol !== "https:" && url.hostname !== "localhost") throw new Error("invalid_logout_url");
      window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
      window.location.assign(url.href);
    } catch { setError(true); } finally { setBusy(false); }
  };
  return <>
    <Button aria-label={label ?? authCopy().logout} icon={<LogOut size={16} />} busy={busy} onClick={() => void logout()}>{label ?? authCopy().logout}</Button>
    {error ? <Alert tone="error" title={authCopy().failed} /> : null}
  </>;
}

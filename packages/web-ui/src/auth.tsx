import { Alert, Button, Result, Spin } from "antd";
import { LogIn, LogOut } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";

export interface BrowserSession {
  authenticated: true;
  user: { id: string; displayName: string };
}

type SessionState =
  | { kind: "LOADING" }
  | { kind: "ANONYMOUS" }
  | { kind: "ERROR"; message: string }
  | { kind: "AUTHENTICATED"; session: BrowserSession };

export function csrfToken(): string | undefined {
  const names = ["__Host-topomare-csrf", "topomare_csrf"];
  for (const part of document.cookie.split(";")) {
    const [rawName, ...rawValue] = part.trim().split("=");
    if (rawName && names.includes(rawName)) {
      return decodeURIComponent(rawValue.join("="));
    }
  }
  return undefined;
}

export async function apiRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.method && !["GET", "HEAD", "OPTIONS"].includes(init.method.toUpperCase())) {
    const csrf = csrfToken();
    if (csrf) {
      headers.set("x-topomare-csrf", csrf);
    }
  }
  return fetch(`/api${path}`, { ...init, headers, credentials: "same-origin" });
}

async function platformRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.method && !["GET", "HEAD", "OPTIONS"].includes(init.method.toUpperCase())) {
    const csrf = csrfToken();
    if (csrf) headers.set("x-topomare-csrf", csrf);
  }
  return fetch(`/platform-api${path}`, { ...init, headers, credentials: "same-origin" });
}

function loginUrl(): string {
  const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  return `/platform-api/v1/auth/login?returnTo=${encodeURIComponent(returnTo)}`;
}

export function AuthGate({ children }: { children: (session: BrowserSession) => ReactNode }) {
  const [state, setState] = useState<SessionState>({ kind: "LOADING" });

  const load = useCallback(async () => {
    setState({ kind: "LOADING" });
    try {
      const response = await platformRequest("/v1/auth/session");
      if (response.status === 401) {
        setState({ kind: "ANONYMOUS" });
        return;
      }
      if (!response.ok) {
        throw new Error(`session request failed (${response.status})`);
      }
      setState({ kind: "AUTHENTICATED", session: (await response.json()) as BrowserSession });
    } catch (error) {
      setState({ kind: "ERROR", message: error instanceof Error ? error.message : "Session failed" });
    }
  }, []);

  useEffect(() => void load(), [load]);

  if (state.kind === "LOADING") {
    return <Spin fullscreen tip="Checking access…" />;
  }
  if (state.kind === "ANONYMOUS") {
    return (
      <Result
        status="info"
        title="Sign in to Topomare"
        subTitle="Your account determines which applications and records are available."
        extra={
          <Button type="primary" icon={<LogIn size={17} />} href={loginUrl()}>
            Sign in
          </Button>
        }
      />
    );
  }
  if (state.kind === "ERROR") {
    return <Alert type="error" showIcon message="Could not check your session" description={state.message} />;
  }
  return <>{children(state.session)}</>;
}

export function SignOutButton() {
  const [busy, setBusy] = useState(false);
  const logout = async () => {
    setBusy(true);
    try {
      const response = await platformRequest("/v1/auth/logout", { method: "POST" });
      if (!response.ok && response.status !== 204) {
        throw new Error(`logout failed (${response.status})`);
      }
      window.location.assign("/");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button icon={<LogOut size={16} />} loading={busy} onClick={() => void logout()}>
      Sign out
    </Button>
  );
}

import {
  DrawpileExternalAuthResponseSchema,
  DrawpileIdentifiedMessageSchema,
  DrawpileIdentityResponseSchema,
  DrawpileUsernameSelectedMessageSchema,
} from "@topomare/contracts";
import { apiRequest, type BrowserSession } from "@topomare/web-ui";
import { Alert, Spin, Typography } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  configuredDrawpileGroup,
  createDrawpileHandoffLifetime,
  drawpileSignerRequest,
  suggestedUsername,
  trustedDrawpileAuthenticateMessage,
} from "./drawpile-handoff.js";

type HandoffState =
  | { kind: "LOADING" }
  | { kind: "READY" }
  | { kind: "WORKING" }
  | { kind: "DENIED"; message: string }
  | { kind: "ERROR"; message: string }
  | { kind: "COMPLETE" };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Drawpile authentication failed.";
}

export function DrawpileAuthPage({ session }: { session: BrowserSession }) {
  const parent = window.parent;
  const origin = window.location.origin;
  const [state, setState] = useState<HandoffState>({ kind: "LOADING" });
  const busy = useRef(false);
  const complete = useRef(false);
  const configuration = useMemo(() => {
    try {
      if (parent === window) {
        throw new Error("This authentication page must be opened by the Rockdev Drawpile client.");
      }
      const group = configuredDrawpileGroup(import.meta.env.VITE_DRAWPILE_EXTAUTH_GROUP);
      return { ok: true as const, group };
    } catch (error) {
      return { ok: false as const, message: errorMessage(error) };
    }
  }, [parent]);

  useEffect(() => {
    if (!configuration.ok) return;
    const lifetime = createDrawpileHandoffLifetime();
    let onMessage: ((event: MessageEvent<unknown>) => void) | undefined;
    void (async () => {
      try {
        const identityResponse = await apiRequest("/v1/drawpile/identity", {
          signal: lifetime.signal,
        });
        if (!identityResponse.ok) {
          throw new Error(`Topomare rejected Drawpile access (${identityResponse.status}).`);
        }
        const identity = DrawpileIdentityResponseSchema.parse(await identityResponse.json());
        const username = suggestedUsername(window.location.search, identity.username);
        if (!lifetime.isActive()) return;
        onMessage = (event: MessageEvent<unknown>) => {
          if (!lifetime.isActive()) return;
          const message = trustedDrawpileAuthenticateMessage(event, {
            expectedOrigin: origin,
            expectedSource: parent,
            expectedGroup: configuration.group,
          });
          if (!message || busy.current || complete.current) return;
          busy.current = true;
          setState({ kind: "WORKING" });
          void (async () => {
            try {
              const response = await apiRequest("/v1/drawpile/auth", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(drawpileSignerRequest(message, username)),
                signal: lifetime.signal,
              });
              if (!response.ok) {
                throw new Error(`Topomare rejected the Drawpile login (${response.status}).`);
              }
              const result = DrawpileExternalAuthResponseSchema.parse(await response.json());
              if (!lifetime.isActive()) return;
              if (result.status === "auth") {
                const identified = DrawpileIdentifiedMessageSchema.parse({
                  type: "auth-identified",
                  token: result.token,
                });
                complete.current = true;
                parent.postMessage(identified, origin);
                setState({ kind: "COMPLETE" });
                return;
              }
              setState({
                kind: "DENIED",
                message:
                  result.status === "banned"
                    ? "This Topomare account is suspended."
                    : `This account needs membership in ${result.ingroup}.`,
              });
            } catch (error) {
              if (lifetime.isActive()) {
                setState({ kind: "ERROR", message: errorMessage(error) });
              }
            } finally {
              busy.current = false;
            }
          })();
        };
        window.addEventListener("message", onMessage);
        const selected = DrawpileUsernameSelectedMessageSchema.parse({
          type: "auth-username-selected",
          username,
        });
        if (!lifetime.isActive()) return;
        parent.postMessage(selected, origin);
        setState({ kind: "READY" });
      } catch (error) {
        if (lifetime.isActive()) setState({ kind: "ERROR", message: errorMessage(error) });
      }
    })();
    return () => {
      lifetime.dispose();
      if (onMessage) window.removeEventListener("message", onMessage);
    };
  }, [configuration, origin, parent]);

  if (!configuration.ok) {
    return (
      <main className="handoff-page">
        <Alert
          type="error"
          showIcon
          message="Drawpile handoff is unavailable"
          description={configuration.message}
        />
      </main>
    );
  }

  return (
    <main className="handoff-page">
      <Typography.Title level={3}>Authorizing Rockdev drawing</Typography.Title>
      <Typography.Paragraph type="secondary">
        Signed in as {session.user.displayName}. No Keycloak or Drawpile password is sent to the
        drawing server.
      </Typography.Paragraph>
      {state.kind === "LOADING" ? <Spin tip="Loading Drawpile identity…" /> : null}
      {state.kind === "READY" ? <Alert type="info" showIcon message="Waiting for Drawpile…" /> : null}
      {state.kind === "WORKING" ? <Spin tip="Checking Rockdev permission…" /> : null}
      {state.kind === "COMPLETE" ? (
        <Alert type="success" showIcon message="Authorized. Returning to the drawing…" />
      ) : null}
      {state.kind === "DENIED" || state.kind === "ERROR" ? (
        <Alert type="error" showIcon message="Drawpile access denied" description={state.message} />
      ) : null}
    </main>
  );
}

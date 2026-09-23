import { apiRequest } from "@topomare/rockdb-web-ui";

// The deadline covers both headers and the body. Keep the session/CSRF handling
// in apiRequest, and apply these bounds to every current Catalog request.
export async function catalogRequest(path: string, init: RequestInit = {}): Promise<unknown> {
  const controller = new AbortController();
  const abort = () => controller.abort(init.signal?.reason);
  if (init.signal?.aborted) abort();
  init.signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error("Catalog request timed out; retry the same action.")), 30_000);
  try {
    const response = await apiRequest(path, { ...init, signal: controller.signal, cache: "no-store", redirect: "error" });
    const limit = response.ok ? 32 * 1024 * 1024 : 64 * 1024;
    const reader = response.body?.getReader();
    if (!reader) throw new Error(`Catalog returned an empty response (${response.status})`);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const parts: string[] = [];
    let bytes = 0;
    try {
      const length = Number(response.headers.get("content-length"));
      if (Number.isFinite(length) && length > limit) throw new Error("Catalog response exceeds the permitted size");
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > limit) throw new Error("Catalog response exceeds the permitted size");
        parts.push(decoder.decode(chunk.value, { stream: true }));
      }
      parts.push(decoder.decode());
    } catch (error) {
      controller.abort();
      await reader.cancel().catch(() => undefined);
      throw error;
    } finally {
      reader.releaseLock();
    }
    const body: unknown = JSON.parse(parts.join(""));
    if (!response.ok) {
      const error = body as { message?: unknown; error?: unknown } | null;
      const message = typeof error?.message === "string" ? error.message : error?.error;
      throw new Error(typeof message === "string" ? message : `Catalog request failed (${response.status})`);
    }
    controller.signal.throwIfAborted();
    return body;
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener("abort", abort);
  }
}

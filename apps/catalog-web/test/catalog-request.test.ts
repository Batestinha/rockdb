import { afterEach, describe, expect, it, vi } from "vitest";
import { catalogRequest } from "../src/catalog-request.js";
import { decideProposal } from "../src/proposal-review-api.js";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@topomare/rockdb-web-ui", () => ({ apiRequest: request }));

afterEach(() => { vi.useRealTimers(); request.mockReset(); });

describe("current Catalog transport", () => {
  it("keeps session transport and rejects an oversized body before reading it", async () => {
    const cancel = vi.fn();
    request.mockResolvedValue(new Response(new ReadableStream({ cancel }), { headers: { "content-length": String(33 * 1024 * 1024) } }));
    await expect(catalogRequest("/v2/catalog/search")).rejects.toThrow("permitted size");
    expect(cancel).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith("/v2/catalog/search", expect.objectContaining({ cache: "no-store", redirect: "error", signal: expect.any(AbortSignal) }));
  });

  it("applies its deadline to a stalled response body", async () => {
    vi.useFakeTimers();
    request.mockImplementation(async (_path: string, init: RequestInit) => new Response(new ReadableStream({
      start(controller) {
        init.signal!.addEventListener("abort", () => controller.error(init.signal!.reason), { once: true });
      },
    })));
    const result = expect(catalogRequest("/v2/catalog/tree")).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(30_000);
    await result;
  });

  it("binds decision responses to the requested proposal and sends the retained retry unchanged", async () => {
    const id = "11111111-1111-4111-8111-111111111111", other = "22222222-2222-4222-8222-222222222222";
    const decision = { decision: "REJECT" as const, reason: "Curator reviewed the evidence", idempotencyKey: "retained-decision" };
    const receipt = { proposalId: other, state: "REJECTED", decisionId: other, requestSha256: "a".repeat(64), created: false };
    request.mockResolvedValueOnce(Response.json(receipt)).mockResolvedValueOnce(Response.json({ ...receipt, proposalId: id }));
    await expect(decideProposal(id, decision)).rejects.toThrow("different proposal");
    await expect(decideProposal(id, decision)).resolves.toMatchObject({ proposalId: id, created: false });
    expect(request).toHaveBeenCalledTimes(2);
    for (const [path, init] of request.mock.calls) {
      expect(path).toBe(`/v2/catalog/review/proposals/${id}/decision`);
      expect(init).toMatchObject({ method: "POST", body: JSON.stringify(decision) });
    }
  });
});

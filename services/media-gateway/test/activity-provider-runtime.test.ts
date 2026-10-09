import { describe, expect, it } from "vitest";
import {
  createActivityProvider,
  startActivityProvider,
} from "../src/activity-provider-runtime.js";
import { activityPage } from "../src/activity-contract.js";

const token = "activity-test-only-credential-1234567890";
describe("private activity provider", () => {
  it("requires its own bearer, rejects mutation and unbounded queries, and never returns raw failures", async () => {
    let calls = 0;
    const server = createActivityProvider(async (query) => {
      calls++;
      if (query.q === "fail")
        throw new Error("private filesystem path and credential");
      return activityPage("catalog", [], query);
    }, token);
    try {
      for (const authorization of [
        undefined,
        "Bearer wrong",
        "Basic " + token,
      ]) {
        expect(
          (
            await server.inject({
              method: "POST",
              url: "/v1/activity/query",
              headers: authorization ? { authorization } : {},
              payload: {},
            })
          ).statusCode,
        ).toBe(401);
      }
      expect(calls).toBe(0);
      const headers = { authorization: "Bearer " + token };
      expect(
        (
          await server.inject({
            method: "POST",
            url: "/v1/activity/query",
            headers,
            payload: { limit: 101 },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await server.inject({
            method: "POST",
            url: "/v1/activity/retry",
            headers,
            payload: {},
          })
        ).statusCode,
      ).toBe(404);
      const failure = await server.inject({
        method: "POST",
        url: "/v1/activity/query",
        headers,
        payload: { q: "fail" },
      });
      expect(failure.statusCode).toBe(503);
      expect(failure.json()).toEqual({ error: "activity_unavailable" });
      const response = await server.inject({
        method: "POST",
        url: "/v1/activity/query",
        headers,
        payload: {},
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json().source).toBe("catalog");
    } finally {
      await server.close();
    }
  });
  it("does not start an unconfigured provider", async () => {
    expect(
      await startActivityProvider(
        async (query) => activityPage("catalog", [], query),
        {},
      ),
    ).toBeUndefined();
  });
});

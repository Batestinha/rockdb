import { describe, expect, it } from "vitest";
import {
  createDrawpileHandoffLifetime,
  drawpileSignerRequest,
  suggestedUsername,
  trustedDrawpileAuthenticateMessage,
} from "../src/drawpile-handoff.js";

const source = {};
const origin = "https://rockdev.topomare.test";
const username = "tm_alias_test_00000001";
const data = {
  type: "auth-authenticate",
  args: { nonce: "123456789abcdef", s: "99", group: "topomare-rockdev" },
};

describe("Drawpile browser message boundary", () => {
  it("accepts only the exact parent source, origin, group, and object shape", () => {
    const accepted = trustedDrawpileAuthenticateMessage(
      { origin, source, data },
      { expectedOrigin: origin, expectedSource: source, expectedGroup: "topomare-rockdev" },
    );
    expect(accepted).toEqual(data);
    expect(drawpileSignerRequest(accepted!, username)).toEqual({
      username,
      nonce: "123456789abcdef",
      group: "topomare-rockdev",
    });

    for (const event of [
      { origin: "https://evil.test", source, data },
      { origin, source: {}, data },
      { origin, source, data: { ...data, unexpected: true } },
      { origin, source, data: { ...data, args: { ...data.args, group: "other" } } },
      { origin, source, data: { ...data, args: { ...data.args, avatar: true } } },
    ]) {
      expect(
        trustedDrawpileAuthenticateMessage(event, {
          expectedOrigin: origin,
          expectedSource: source,
          expectedGroup: "topomare-rockdev",
        }),
      ).toBeUndefined();
    }
  });

  it("allows only the optional exact suggested username query", () => {
    expect(suggestedUsername("", username)).toBe(username);
    expect(suggestedUsername(`?name=${username}`, username)).toBe(username);
    expect(() => suggestedUsername("?name=someone-else", username)).toThrow(/does not match/u);
    expect(() => suggestedUsername(`?name=${username}&extra=1`, username)).toThrow(
      /unsupported/u,
    );
  });

  it("aborts and permanently deactivates a disposed handoff generation", () => {
    const lifetime = createDrawpileHandoffLifetime();
    expect(lifetime.isActive()).toBe(true);
    expect(lifetime.signal.aborted).toBe(false);
    lifetime.dispose();
    expect(lifetime.isActive()).toBe(false);
    expect(lifetime.signal.aborted).toBe(true);
    lifetime.dispose();
    expect(lifetime.isActive()).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { configuredMerginProjectUrl } from "../src/config.js";

describe("Rockdev browser configuration", () => {
  it("accepts only a credential-free HTTPS Mergin project URL", () => {
    expect(
      configuredMerginProjectUrl("https://mergin.topomare.test/projects/topomare/rockdev"),
    ).toBe("https://mergin.topomare.test/projects/topomare/rockdev");
    expect(configuredMerginProjectUrl(undefined)).toBeUndefined();
    expect(() => configuredMerginProjectUrl("javascript:alert(1)")).toThrow(/HTTPS/u);
    expect(() =>
      configuredMerginProjectUrl("https://user:secret@mergin.topomare.test/project"),
    ).toThrow(/without credentials/u);
  });
});

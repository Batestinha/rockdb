import { describe, expect, it } from "vitest";
import { canonicalJson } from "@topomare/contracts";

describe("canonicalJson", () => {
  it("sorts object keys recursively without reordering arrays", () => {
    expect(canonicalJson({ z: 1, a: { y: 2, b: 3 }, list: [{ z: 4, a: 5 }] })).toBe(
      '{"a":{"b":3,"y":2},"list":[{"a":5,"z":4}],"z":1}',
    );
  });

  it("orders Unicode keys by code unit without consulting the host locale", () => {
    expect(canonicalJson({ "ä": 1, z: 2, "é": 3, "é": 4 })).toBe(
      '{"é":4,"z":2,"ä":1,"é":3}',
    );
  });
});

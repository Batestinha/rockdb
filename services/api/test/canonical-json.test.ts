import { describe, expect, it } from "vitest";
import { canonicalJson } from "@topomare/rockdb-contracts";

describe("canonicalJson", () => {
  it("sorts object keys recursively without reordering arrays", () => {
    expect(canonicalJson({ z: 1, a: { y: 2, b: 3 }, list: [{ z: 4, a: 5 }] })).toBe(
      '{"a":{"b":3,"y":2},"list":[{"a":5,"z":4}],"z":1}',
    );
  });

  it("orders Unicode keys by PostgreSQL C/UTF-8 scalar order without host locale", () => {
    expect(canonicalJson({ "ä": 1, z: 2, "é": 3, "é": 4 })).toBe(
      '{"é":4,"z":2,"ä":1,"é":3}',
    );
  });

  it("orders astral keys after lower BMP scalars and rejects invalid UTF-8 surrogates", () => {
    expect(canonicalJson({ "😀": 1, "": 2 })).toBe('{"":2,"😀":1}');
    expect(() => canonicalJson({ value: "\ud800" })).toThrow(/surrogate/u);
  });

  it("expands exponent notation to the decimal form retained by PostgreSQL jsonb", () => {
    expect(canonicalJson({ tiny: 1e-7, huge: 1e21, negative: -2.5e-8 })).toBe(
      '{"huge":1000000000000000000000,"negative":-0.000000025,"tiny":0.0000001}',
    );
  });
});

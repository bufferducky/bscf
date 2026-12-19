import { describe, expect, it } from "vitest";

import {
  canonicalizeJson,
  digestJson,
  digestText,
  normalizeTextForDigest,
} from "../../src/contextdb/index.js";

describe("ContextDB digests", () => {
  it("sorts object keys and emits Python-compatible ASCII JSON", () => {
    expect(canonicalizeJson({ z: "值", a: 1 })).toBe(
      '{"a":1,"z":"\\u503c"}',
    );
    expect(digestJson({ a: 1, z: "值" })).toBe(
      "06b0a4f2608ffa3acbe3460e62857c56d5df2fa09bcf800d2543308db059fdf7",
    );
  });

  it("normalizes CRLF and CR before hashing text", () => {
    expect(normalizeTextForDigest("a\r\nb\rc")).toBe("a\nb\nc");
    expect(digestText("a\r\nb\rc")).toBe(digestText("a\nb\nc"));
  });

  it("rejects unsupported and cyclic values", () => {
    expect(() => canonicalizeJson(undefined)).toThrow(/JSON values/);
    expect(() => canonicalizeJson(new Date())).toThrow(/JSON values/);
    const value: Record<string, unknown> = {};
    value.self = value;
    expect(() => canonicalizeJson(value)).toThrow(/cycles/);
  });
});

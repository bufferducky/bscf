import { createHash } from "node:crypto";

import type { JsonValue } from "./json.js";

/**
 * Convert JSON-compatible data into a deterministic, ASCII-only JSON string.
 * Object keys are sorted recursively so TypeScript and Python clients can
 * produce the same digest for the same logical payload.
 */
export function canonicalizeJson(input: unknown): string {
  const value = normalizeJsonValue(input, "$", new WeakSet<object>());
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new Error("Cannot canonicalize an undefined JSON value");
  }
  return escapeNonAscii(serialized);
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

export function digestJson(input: unknown): string {
  return sha256Hex(canonicalizeJson(input));
}

export function normalizeTextForDigest(input: string): string {
  return input.replace(/\r\n?/g, "\n");
}

export function digestText(input: string): string {
  return sha256Hex(normalizeTextForDigest(input));
}

function normalizeJsonValue(
  input: unknown,
  path: string,
  seen: WeakSet<object>,
): JsonValue {
  if (input === null) return null;
  if (typeof input === "string" || typeof input === "boolean") return input;
  if (typeof input === "number") {
    if (!Number.isFinite(input)) {
      throw new Error(`${path} must contain only finite JSON numbers`);
    }
    return input;
  }
  if (typeof input !== "object") {
    throw new Error(`${path} must contain only JSON values`);
  }
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null && !Array.isArray(input)) {
    throw new Error(`${path} must contain only JSON values`);
  }
  if (seen.has(input)) throw new Error(`${path} must not contain cycles`);
  seen.add(input);
  try {
    if (Array.isArray(input)) {
      return input.map((item, index) =>
        normalizeJsonValue(item, `${path}[${index}]`, seen),
      );
    }
    const output: Record<string, JsonValue> = {};
    for (const key of Object.keys(input).sort()) {
      output[key] = normalizeJsonValue(
        (input as Record<string, unknown>)[key],
        `${path}.${key}`,
        seen,
      );
    }
    return output;
  } finally {
    seen.delete(input);
  }
}

function escapeNonAscii(input: string): string {
  let output = "";
  for (const character of input.split("")) {
    const code = character.charCodeAt(0);
    output +=
      code <= 0x7f
        ? character
        : `\\u${code.toString(16).padStart(4, "0")}`;
  }
  return output;
}

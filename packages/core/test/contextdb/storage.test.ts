import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { readJson, writeJsonAtomic } from "../../src/contextdb/index.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("ContextDB atomic JSON storage", () => {
  it("creates parent directories and leaves no temporary file", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-contextdb-"));
    temporaryDirectories.push(directory);
    const target = path.join(directory, "nested", "context-state.json");

    writeJsonAtomic(target, { z: 1, a: "value" });

    expect(readJson(target)).toEqual({ a: "value", z: 1 });
    expect(fs.readdirSync(path.dirname(target))).toEqual(["context-state.json"]);
  });

  it("rejects cyclic data before touching an existing file", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-contextdb-"));
    temporaryDirectories.push(directory);
    const target = path.join(directory, "context-state.json");
    fs.writeFileSync(target, '{"keep":true}\n', "utf-8");
    const value: Record<string, unknown> = {};
    value.self = value;

    expect(() => writeJsonAtomic(target, value)).toThrow(/cycles/);
    expect(fs.readFileSync(target, "utf-8")).toBe('{"keep":true}\n');
  });
});

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { canonicalizeJson } from "./digest.js";

/**
 * Persist a JSON document by writing a same-directory temporary file and
 * renaming it over the target. The target remains intact if serialization or
 * the temporary write fails.
 */
export function writeJsonAtomic(filePath: string, value: unknown): void {
  const serialized = `${JSON.stringify(JSON.parse(canonicalizeJson(value)), null, 2)}\n`;
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true });
  const temporaryPath = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    fs.writeFileSync(temporaryPath, serialized, "utf-8");
    fs.renameSync(temporaryPath, filePath);
  } finally {
    if (fs.existsSync(temporaryPath)) fs.rmSync(temporaryPath, { force: true });
  }
}

export function readJson(filePath: string): unknown {
  return JSON.parse(fs.readFileSync(filePath, "utf-8")) as unknown;
}

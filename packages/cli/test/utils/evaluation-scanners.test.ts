import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

import { runBuiltinEvaluation } from "../../src/utils/evaluation-scanners.js";

describe("built-in evaluation scanners", () => {
  let root: string | undefined;

  afterEach(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it("reports sensitive assignments without storing their values", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-scanner-"));
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: root });
    execFileSync("git", ["config", "user.name", "BSCF tests"], { cwd: root });
    fs.writeFileSync(path.join(root, "Service.java"), "String token = \"secret-value\";\n");
    execFileSync("git", ["add", "."], { cwd: root });
    execFileSync("git", ["commit", "-qm", "fixture"], { cwd: root });
    fs.writeFileSync(path.join(root, "Service.java"), "String token = \"new-secret-value\";\n");

    const result = runBuiltinEvaluation(root, "backend-logging-secrets");

    expect(result.status).toBe("failed");
    expect(result.findings?.[0]).toContain("Service.java:1");
    expect(JSON.stringify(result)).not.toContain("new-secret-value");
  });

  it("reports dangerous file paths", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-scanner-path-"));
    execFileSync("git", ["init", "-q"], { cwd: root });
    fs.writeFileSync(path.join(root, ".env"), "TOKEN=redacted\n");

    const result = runBuiltinEvaluation(root, "backend-dangerous-files");

    expect(result.status).toBe("failed");
    expect(result.findings).toEqual([expect.stringContaining(".env")]);
  });

  it("attributes an unchanged sensitive assignment to the baseline without exposing its value", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-scanner-history-"));
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: root });
    execFileSync("git", ["config", "user.name", "BSCF tests"], { cwd: root });
    fs.writeFileSync(path.join(root, "Service.java"), "String token = \"same-value\";\n");
    execFileSync("git", ["add", "."], { cwd: root });
    execFileSync("git", ["commit", "-qm", "fixture"], { cwd: root });
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    fs.writeFileSync(path.join(root, "Service.java"), "// inserted line\nString token = \"same-value\";\n");

    const result = runBuiltinEvaluation([{ root, base }], "backend-logging-secrets");

    expect(result.status).toBe("failed");
    expect(result.sensitive_findings).toEqual([
      expect.objectContaining({
        classification: "historical",
        baseline_line: 1,
        current_line: 2,
        exposure_expanded: false,
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain("same-value");
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { runCheck } from "../../src/commands/check.js";
import { runGate } from "../../src/commands/gate.js";
import { recordReview } from "../../src/commands/review.js";
import { syncContext } from "../../src/commands/context.js";
import {
  getTaskContextPaths,
  loadFlowState,
} from "../../src/utils/contextdb-state.js";
import { loadEvidenceFile } from "../../src/utils/evidence.js";

describe("explicit gate", () => {
  let root: string;
  const originalCwd = process.cwd();

  afterEach(() => {
    process.chdir(originalCwd);
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it("passes a current cache through verify without running checks twice", async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-gate-current-"));
    process.chdir(root);
    const task = ".bscf/tasks/12-19-gate";
    const taskDir = path.join(root, task);
    fs.mkdirSync(taskDir, { recursive: true });
    fs.writeFileSync(path.join(taskDir, "task.json"), JSON.stringify({ id: "gate-task" }));
    fs.writeFileSync(path.join(taskDir, "prd.md"), "# Gate\n");
    execFileSync("git", ["init", "-q"]);
    execFileSync("git", ["config", "user.email", "test@example.com"]);
    execFileSync("git", ["config", "user.name", "BSCF tests"]);
    fs.writeFileSync(path.join(root, "code.txt"), "base\n");
    execFileSync("git", ["add", "."]);
    execFileSync("git", ["commit", "-qm", "fixture"]);
    const manifest = path.join(root, "manifest.json");
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        snapshot_id: "snap-1",
        documents: [{ kb_id: "gyl-specs", doc_id: "doc-1", text: "hello", required: true }],
      }),
    );
    const acceptance = path.join(root, "acceptance.json");
    fs.writeFileSync(
      acceptance,
      JSON.stringify({ items: [{ id: "R1", status: "passed", evidence: "gate test" }] }),
    );
    await syncContext({ task, manifest });
    await runCheck({
      task,
      command: [JSON.stringify([process.execPath, "-e", "process.exit(0)"])],
    });
    recordReview({ task, status: "passed", scope: "full" });

    const result = await runGate({ task, acceptance });

    expect(result.status).toBe("passed");
    expect(result.recovery.result).toBe("not_needed");
    expect(result.recovery.trigger).toBeNull();
    const paths = getTaskContextPaths(taskDir);
    const evidence = loadEvidenceFile(taskDir);
    expect(evidence.gate?.status).toBe("passed");
    expect(evidence.verification?.status).toBe("passed");
    expect(loadFlowState(paths.flowState)?.verify).toEqual({
      status: "passed",
      snapshot: evidence.snapshot,
    });

    fs.unlinkSync(paths.pins);
    const blocked = await runGate({ task, acceptance });
    expect(blocked).toMatchObject({
      status: "blocked",
      errors: ["ContextDB cache is missing"],
    });
    expect(loadFlowState(paths.flowState)?.verify).toEqual({
      status: "blocked",
      snapshot: null,
    });
    expect(loadEvidenceFile(taskDir)).toMatchObject({
      status: "blocked",
      gate: { status: "blocked" },
      verification: null,
    });
  });

  it("attempts one stale recovery and blocks when old evidence is invalidated", async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-gate-stale-"));
    process.chdir(root);
    const task = ".bscf/tasks/12-19-gate";
    const taskDir = path.join(root, task);
    fs.mkdirSync(taskDir, { recursive: true });
    fs.writeFileSync(path.join(taskDir, "task.json"), JSON.stringify({ id: "gate-task" }));
    fs.writeFileSync(path.join(taskDir, "prd.md"), "# Gate\n");
    execFileSync("git", ["init", "-q"]);
    execFileSync("git", ["config", "user.email", "test@example.com"]);
    execFileSync("git", ["config", "user.name", "BSCF tests"]);
    fs.writeFileSync(path.join(root, "code.txt"), "base\n");
    execFileSync("git", ["add", "."]);
    execFileSync("git", ["commit", "-qm", "fixture"]);
    const firstManifest = path.join(root, "first.json");
    const secondManifest = path.join(root, "second.json");
    fs.writeFileSync(
      firstManifest,
      JSON.stringify({ snapshot_id: "snap-1", documents: [{ kb_id: "gyl-specs", doc_id: "doc-1", text: "first", required: true }] }),
    );
    fs.writeFileSync(
      secondManifest,
      JSON.stringify({ snapshot_id: "snap-2", documents: [{ kb_id: "gyl-specs", doc_id: "doc-1", text: "second", required: true }] }),
    );
    await syncContext({ task, manifest: firstManifest });
    const otherTask = ".bscf/tasks/12-19-other";
    const otherDir = path.join(root, otherTask);
    fs.mkdirSync(otherDir, { recursive: true });
    fs.writeFileSync(path.join(otherDir, "task.json"), JSON.stringify({ id: "other-task" }));
    await syncContext({ task: otherTask, manifest: secondManifest });

    const result = await runGate({ task, manifest: firstManifest });

    expect(result.status).toBe("blocked");
    expect(result.recovery.attempted).toBe(true);
    expect(result.recovery.trigger).toBe("gate_stale_recovery");
    expect(result.recovery.result).toBe("passed");
    expect(result.recovery.old_digest).not.toBeNull();
    expect(result.recovery.new_digest).not.toBeNull();
    expect(result.errors).toContain("acceptance mapping is required");
    const evidence = JSON.parse(
      fs.readFileSync(path.join(taskDir, "evidence.json"), "utf8"),
    ) as { gate?: { recovery?: { attempted?: boolean } } };
    expect(evidence.gate?.recovery?.attempted).toBe(true);
  });
});

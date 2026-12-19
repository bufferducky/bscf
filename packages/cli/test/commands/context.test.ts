import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { checkContext, syncContext } from "../../src/commands/context.js";

describe("context command", () => {
  it("syncs an offline manifest and then reports current freshness", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-context-command-"));
    const task = path.join(root, ".bscf", "tasks", "12-19-task");
    fs.mkdirSync(task, { recursive: true });
    fs.writeFileSync(
      path.join(task, "task.json"),
      JSON.stringify({ id: "task-1", name: "task-1" }),
      "utf-8",
    );
    const manifest = path.join(root, "manifest.json");
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        snapshot_id: "snap-1",
        documents: [{ kb_id: "gyl-specs", doc_id: "doc-1", text: "hello", required: true }],
      }),
      "utf-8",
    );
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);
    try {
      await syncContext({ task, manifest });
      expect(checkContext({ task }).status).toBe("current");
      expect(checkContext({ task }).current_snapshot_id).toBe("snap-1");
    } finally {
      cwd.mockRestore();
    }
  });
});

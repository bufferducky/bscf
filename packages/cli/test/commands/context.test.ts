import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  checkContext,
  searchContext,
  syncContext,
} from "../../src/commands/context.js";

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

  it("reports missing freshness for a new task with empty pins", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-context-empty-pins-"));
    const task = path.join(root, ".bscf", "tasks", "12-19-task");
    fs.mkdirSync(path.join(task, "knowledge-cache"), { recursive: true });
    fs.writeFileSync(path.join(task, "task.json"), JSON.stringify({ id: "task-empty" }));
    fs.writeFileSync(
      path.join(task, "knowledge-cache", "pins.json"),
      JSON.stringify({ schema_version: 1, pins: {} }),
    );
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);
    try {
      expect(checkContext({ task }).status).toBe("missing");
    } finally {
      cwd.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("records a bounded search receipt without storing raw search output", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-context-search-"));
    const task = path.join(root, ".bscf", "tasks", "12-19-task");
    fs.mkdirSync(task, { recursive: true });
    fs.writeFileSync(
      path.join(task, "task.json"),
      JSON.stringify({ id: "task-search", name: "task-search" }),
      "utf-8",
    );
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);
    try {
      const result = await searchContext(
        { task, query: "policy cache", kb: ["gyl-specs"] },
        async () => ({
          hits: [
            {
              kb_id: "gyl-specs",
              doc_id: "doc-1",
              fragment_index: 0,
              document_summary: "policy guide",
              excerpt_summary: null,
              cache_file: null,
              digest: "a".repeat(64),
              secret_text: "must not be persisted",
            },
          ],
        }),
      );
      expect(result.status).toBe("hit");
      const receipts = JSON.parse(
        fs.readFileSync(path.join(task, "knowledge-receipts.json"), "utf-8"),
      ) as { receipts: { sources: Record<string, unknown>[] }[] };
      expect(receipts.receipts[0]?.sources[0]?.digest).toBe("a".repeat(64));
      expect(receipts.receipts[0]?.sources[0]).not.toHaveProperty("secret_text");
    } finally {
      cwd.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("records a safe error receipt when core rejects a query", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-context-search-error-"));
    const task = path.join(root, ".bscf", "tasks", "12-19-task");
    fs.mkdirSync(task, { recursive: true });
    fs.writeFileSync(path.join(task, "task.json"), JSON.stringify({ id: "task-search-error" }));
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);
    try {
      await expect(
        searchContext({ task, query: "secret/path", kb: ["gyl-specs"] }),
      ).rejects.toMatchObject({ kind: "invalid_query" });
      const receipts = JSON.parse(
        fs.readFileSync(path.join(task, "knowledge-receipts.json"), "utf-8"),
      ) as { receipts: { query: string; status: string; error_kind?: string }[] };
      expect(receipts.receipts[0]).toEqual({
        stage: "planning",
        query: "secret path",
        bases: ["gyl-specs"],
        status: "error",
        time: expect.any(String),
        on_error: "continue",
        rule_id: "contextdb.search",
        sources: [],
        error_kind: "invalid_query",
      });
    } finally {
      cwd.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("applies a valid policy bundle to context-state during sync", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-context-policy-"));
    const task = path.join(root, ".bscf", "tasks", "12-19-task");
    fs.mkdirSync(task, { recursive: true });
    fs.writeFileSync(
      path.join(task, "task.json"),
      JSON.stringify({ id: "task-policy", name: "task-policy" }),
      "utf-8",
    );
    const manifest = path.join(root, "manifest.json");
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        documents: [],
        policy: {
          schema_version: 1,
          bundle_id: "team-backend",
          digest: "b".repeat(64),
          rules: [{ id: "comments", enforcement: "required", digest: "c".repeat(64) }],
          exceptions: [],
        },
      }),
      "utf-8",
    );
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);
    try {
      const result = await syncContext({ task, manifest });
      expect(result.policy_digest).toBe("b".repeat(64));
      const contextState = JSON.parse(
        fs.readFileSync(path.join(task, "context-state.json"), "utf-8"),
      ) as {
        policy: {
          authority: string;
          enforcement: Record<string, string>;
          rules: Record<string, { enforcement: string; verifier: string; on_unknown: string }>;
        };
      };
      expect(contextState.policy.authority).toBe("b".repeat(64));
      expect(contextState.policy.enforcement.comments).toBe("c".repeat(64));
      expect(contextState.policy.rules.comments).toEqual({
        enforcement: "required",
        digest: "c".repeat(64),
        verifier: "default",
        on_unknown: "block",
        plugin_id: null,
      });
    } finally {
      cwd.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects empty and optional-only policy bundles during sync", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-context-invalid-policy-"));
    const task = path.join(root, ".bscf", "tasks", "12-19-task");
    fs.mkdirSync(task, { recursive: true });
    fs.writeFileSync(path.join(task, "task.json"), JSON.stringify({ id: "task-invalid-policy" }));
    const manifest = path.join(root, "manifest.json");
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);
    try {
      fs.writeFileSync(
        manifest,
        JSON.stringify({
          documents: [],
          policy: {
            schema_version: 1,
            bundle_id: "empty",
            digest: "b".repeat(64),
            rules: [],
            exceptions: [],
          },
        }),
      );
      await expect(syncContext({ task, manifest })).rejects.toThrow(/is empty/);

      fs.writeFileSync(
        manifest,
        JSON.stringify({
          documents: [],
          policy: {
            schema_version: 1,
            bundle_id: "optional-only",
            digest: "b".repeat(64),
            rules: [{ id: "optional-rule", enforcement: "optional", digest: "c".repeat(64) }],
            exceptions: [],
          },
        }),
      );
      await expect(syncContext({ task, manifest })).rejects.toThrow(/has no required rules/);
    } finally {
      cwd.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

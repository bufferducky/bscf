import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createInitialContextState,
  initializeTaskContextState,
  loadPins,
  loadContextState,
  updateContextPhase,
  ZERO_DIGEST,
} from "../../src/utils/context-state.js";

describe("ContextDB task state", () => {
  it("initializes all task sidecars without changing task metadata", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-state-"));
    const task = path.join(root, "task");
    fs.mkdirSync(task, { recursive: true });
    const metadata = path.join(task, "task.json");
    fs.writeFileSync(metadata, '{"id":"task-1"}\n', "utf-8");

    const paths = initializeTaskContextState(task, "task-1");

    expect(fs.readFileSync(metadata, "utf-8")).toBe('{"id":"task-1"}\n');
    expect(fs.existsSync(paths.contextState)).toBe(true);
    expect(fs.existsSync(paths.receipts)).toBe(true);
    expect(fs.existsSync(paths.evidence)).toBe(true);
    expect(fs.existsSync(paths.pins)).toBe(true);
    expect(loadPins(paths.pins)?.pins).toEqual({});
    expect(loadContextState(paths.contextState)?.task_id).toBe("task-1");
  });

  it("creates a schema-valid planning state with zero digests", () => {
    const state = createInitialContextState("task-2");
    expect(state.phase).toBe("planning");
    expect(state.planning.receipt).toBe(ZERO_DIGEST);
    expect((state as { verify?: unknown }).verify).toBeUndefined();
  });

  it("transitions an existing sidecar through implementation and review", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-phase-"));
    const task = path.join(root, "task");
    fs.mkdirSync(task, { recursive: true });
    const paths = initializeTaskContextState(task, "task-3");

    expect(
      updateContextPhase(paths.contextState, { phase: "implementation" }).phase,
    ).toBe("implementation");
    expect(updateContextPhase(paths.contextState, { phase: "review" }).phase).toBe(
      "review",
    );
    expect(loadContextState(paths.contextState)?.phase).toBe("review");
  });
});

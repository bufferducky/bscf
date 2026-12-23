/**
 * Integration tests for the joiner-onboarding branch of init().
 *
 * Covers the three-branch dispatch for local-spec projects:
 *   no .bscf/                        → creator bootstrap task
 *   .bscf/ exists, .developer missing → joiner onboarding task
 *   both exist                           → no task created
 *
 * Also covers ContextDB initialization, retry, and onboarding.
 * Uses the same fs-temp-dir + hoisted-mock approach as init.integration.test.ts.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import inquirer from "inquirer";

// === External dependency mocks (hoisted by vitest) ===

vi.mock("figlet", () => ({
  default: { textSync: vi.fn(() => "BSCF") },
}));

vi.mock("inquirer", () => ({
  default: { prompt: vi.fn().mockResolvedValue({}) },
}));

vi.mock("node:child_process", () => ({
  execSync: vi.fn().mockImplementation((cmd: string) => {
    const py = process.platform === "win32" ? "python" : "python3";
    return cmd === `${py} --version` ? "Python 3.11.12" : "";
  }),
}));

// === Imports ===

import { init } from "../../src/commands/init.js";
import { DIR_NAMES, FILE_NAMES, PATHS } from "../../src/constants/paths.js";
import { execSync } from "node:child_process";

// eslint-disable-next-line @typescript-eslint/no-empty-function
const noop = () => {};

describe("init() joiner onboarding", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-joiner-int-"));
    vi.stubEnv("BSCF_CONTEXTDB_KB", undefined);
    vi.stubEnv("BSCF_CONTEXTDB_POLICY_BUNDLE", undefined);
    vi.spyOn(process, "cwd").mockReturnValue(tmpDir);
    vi.spyOn(console, "log").mockImplementation(noop);
    vi.spyOn(console, "warn").mockImplementation(noop);
    vi.spyOn(console, "error").mockImplementation(noop);
    vi.mocked(execSync).mockClear();
    vi.mocked(execSync).mockImplementation(((cmd: string) => {
      const py = process.platform === "win32" ? "python" : "python3";
      return cmd === `${py} --version` ? "Python 3.11.12" : "";
    }) as typeof execSync);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  /**
   * Helper: simulate a fresh clone of an existing BSCF project — `.bscf/`
   * committed (with at least one archived task indicating prior work),
   * `.developer` absent. Real fresh-clone state always has either an active or
   * archived bootstrap task; an empty `tasks/` indicates an aborted partial
   * init (issue #204) and triggers the bootstrap fallback instead of joiner.
   *
   * NOTE: the seeded `tasks/archive/` is load-bearing for the joiner branch.
   * If you change the `tasksEmpty` predicate in init.ts (currently
   * `!exists || readdirSync().length === 0`), audit this helper — e.g., if
   * archive/ stops counting as "non-empty", every joiner test below regresses
   * into the bootstrap-fallback branch and assertions flip silently.
   */
  function simulateExistingCheckout(): void {
    const workflow = path.join(tmpDir, DIR_NAMES.WORKFLOW);
    fs.mkdirSync(path.join(workflow, DIR_NAMES.TASKS, "archive"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(workflow, DIR_NAMES.SPEC), { recursive: true });
    fs.mkdirSync(path.join(workflow, DIR_NAMES.WORKSPACE), { recursive: true });
  }

  /** Helper: simulate same-dev re-init — both `.bscf/` and `.developer` exist */
  function simulateSameDevReinit(name: string): void {
    simulateExistingCheckout();
    fs.writeFileSync(
      path.join(tmpDir, PATHS.DEVELOPER_FILE),
      `${name}\n`,
      "utf-8",
    );
  }

  it("#1 empty cwd + init → creator bootstrap task created", async () => {
    await init({ yes: true, user: "alice" });

    const bootstrap = path.join(
      tmpDir,
      PATHS.TASKS,
      "00-bootstrap-guidelines",
    );
    expect(fs.existsSync(bootstrap)).toBe(true);

    // No joiner task present
    const joiner = path.join(tmpDir, PATHS.TASKS, "00-join-alice");
    expect(fs.existsSync(joiner)).toBe(false);
  });

  function writeContextDbConfig(): string {
    const configPath = path.join(tmpDir, DIR_NAMES.WORKFLOW, "config.yaml");
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(
      configPath,
      "contextdb:\n  knowledge_base: team-guidelines\n  policy_bundle: team-policy\n",
    );
    return configPath;
  }

  it("initializes from a preconfigured ContextDB source without a local spec picker or bootstrap task", async () => {
    const configPath = writeContextDbConfig();
    const projectConfig = fs.readFileSync(configPath, "utf-8");

    await init({ user: "alice", codex: true });

    expect(fs.readFileSync(configPath, "utf-8")).toBe(projectConfig);
    expect(fs.existsSync(path.join(tmpDir, PATHS.SPEC))).toBe(false);
    expect(fs.readdirSync(path.join(tmpDir, PATHS.TASKS))).toEqual([]);
    expect(
      fs.existsSync(path.join(tmpDir, PATHS.SCRIPTS, "init_developer.py")),
    ).toBe(true);
    const skill = fs.readFileSync(
      path.join(tmpDir, ".agents/skills/bscf-spec-bootstrap/SKILL.md"),
      "utf-8",
    );
    expect(skill).toContain("contextdb.knowledge_base");
    expect(skill).toContain("bscf context sync --ensure");
    expect(skill).toContain("entries[].file");
  });

  it("preserves the ContextDB configuration and skips per-package specs during forced monorepo init", async () => {
    const configPath = writeContextDbConfig();
    const rootPackage = { private: true, workspaces: ["apps/*"] };
    const appDir = path.join(tmpDir, "apps", "web");
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify(rootPackage),
    );
    fs.writeFileSync(path.join(appDir, "package.json"), '{"name":"web"}');

    await init({
      yes: true,
      user: "alice",
      codex: true,
      force: true,
      monorepo: true,
    });

    const config = fs.readFileSync(configPath, "utf-8");
    expect(config).toContain(
      "contextdb:\n  knowledge_base: team-guidelines\n  policy_bundle: team-policy",
    );
    expect(config).toContain("packages:");
    expect(fs.existsSync(path.join(tmpDir, PATHS.SPEC))).toBe(false);
    expect(fs.readdirSync(path.join(tmpDir, PATHS.TASKS))).toEqual([]);
  });

  it("uses the ContextDB environment binding for a fresh checkout", async () => {
    vi.stubEnv("BSCF_CONTEXTDB_KB", "team-guidelines");

    await init({ yes: true, user: "alice", codex: true });

    expect(fs.existsSync(path.join(tmpDir, PATHS.SPEC))).toBe(false);
    expect(fs.readdirSync(path.join(tmpDir, PATHS.TASKS))).toEqual([]);
  });

  it("completes an interrupted ContextDB init that only installed scripts", async () => {
    writeContextDbConfig();
    const developerScript = path.join(
      tmpDir,
      PATHS.SCRIPTS,
      "init_developer.py",
    );
    fs.mkdirSync(path.dirname(developerScript), { recursive: true });
    fs.writeFileSync(developerScript, "");

    await init({ yes: true, user: "alice", codex: true });

    expect(fs.existsSync(path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE))).toBe(
      true,
    );
    expect(fs.readdirSync(path.join(tmpDir, PATHS.TASKS))).toEqual([]);
  });

  it("rejects a local spec registry request when ContextDB supplies guidelines", async () => {
    writeContextDbConfig();

    await expect(
      init({ yes: true, user: "alice", registry: "gh:example/team/specs" }),
    ).rejects.toThrow("Run bscf init without --template or --registry");

    expect(fs.existsSync(path.join(tmpDir, PATHS.SPEC))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, PATHS.TASKS))).toBe(false);
  });

  it.each([false, true])(
    "onboards a new developer with ContextDB guidance in an initialized checkout with no tasks (force: %s)",
    async (force) => {
      writeContextDbConfig();
      await init({ yes: true, user: "alice", codex: true });

      // Re-run as the existing developer, then simulate a clone without identity.
      const developerFile = path.join(tmpDir, PATHS.DEVELOPER_FILE);
      fs.writeFileSync(developerFile, "alice\n");
      await init({ yes: true, user: "alice", codex: true, force: true });
      fs.unlinkSync(developerFile);
      await init({ yes: true, user: "bob", codex: true, force });

      const tasksDir = path.join(tmpDir, PATHS.TASKS);
      expect(fs.readdirSync(tasksDir)).toEqual(["00-join-bob"]);
      const prd = fs.readFileSync(
        path.join(tasksDir, "00-join-bob", FILE_NAMES.PRD),
        "utf-8",
      );
      expect(prd).toContain("bscf context sync --ensure --task <task-dir>");
      expect(prd).toContain("bscf context check --task <task-dir>");
      expect(fs.existsSync(path.join(tmpDir, PATHS.SPEC))).toBe(false);
    },
  );

  it("prompts for ContextDB on a fresh interactive init and writes the selected binding", async () => {
    vi.mocked(inquirer.prompt)
      .mockResolvedValueOnce({ guidelineSource: "contextdb" } as never)
      .mockResolvedValueOnce({
        knowledgeBase: "team-guidelines",
        policyBundle: "team-policy",
      } as never);

    await init({ user: "alice", codex: true });

    const config = fs.readFileSync(
      path.join(tmpDir, DIR_NAMES.WORKFLOW, "config.yaml"),
      "utf-8",
    );
    expect(config).toContain(
      "contextdb:\n  knowledge_base: team-guidelines\n  policy_bundle: team-policy",
    );
    expect(fs.existsSync(path.join(tmpDir, PATHS.SPEC))).toBe(false);
    expect(fs.readdirSync(path.join(tmpDir, PATHS.TASKS))).toEqual([]);
    const firstPrompt = vi.mocked(inquirer.prompt).mock.calls[0]?.[0] as Array<{
      choices?: Array<{ name: string; value: string }>;
    }>;
    expect(firstPrompt[0]?.choices?.[0]?.name).toContain("gyl-specs");
    expect(firstPrompt[0]?.choices?.[0]?.name).toContain("supply-backend");
  });

  it("keeps local specs when the interactive source selection chooses local", async () => {
    vi.mocked(inquirer.prompt).mockResolvedValueOnce({
      guidelineSource: "local",
    } as never);

    await init({ user: "alice", codex: true });

    expect(fs.existsSync(path.join(tmpDir, PATHS.SPEC, "backend"))).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, PATHS.TASKS, "00-bootstrap-guidelines")),
    ).toBe(true);
  });

  it("uses explicit ContextDB flags in non-interactive init", async () => {
    await init({
      yes: true,
      user: "alice",
      codex: true,
      knowledgeBase: "team-guidelines",
      policyBundle: "team-policy",
    });

    const config = fs.readFileSync(
      path.join(tmpDir, DIR_NAMES.WORKFLOW, "config.yaml"),
      "utf-8",
    );
    expect(config).toContain("knowledge_base: team-guidelines");
    expect(config).toContain("policy_bundle: team-policy");
    expect(fs.existsSync(path.join(tmpDir, PATHS.SPEC))).toBe(false);
  });

  it("allows explicit ContextDB migration on an existing local-spec project", async () => {
    await init({ yes: true, user: "alice" });

    await init({
      user: "alice",
      codex: true,
      knowledgeBase: "team-guidelines",
      policyBundle: "team-policy",
    });

    const config = fs.readFileSync(
      path.join(tmpDir, DIR_NAMES.WORKFLOW, "config.yaml"),
      "utf-8",
    );
    expect(config).toContain("knowledge_base: team-guidelines");
    expect(fs.existsSync(path.join(tmpDir, PATHS.SPEC, "backend", "index.md"))).toBe(true);
  });

  it("#2 existing .bscf/ + no .developer → joiner onboarding task created", async () => {
    simulateExistingCheckout();

    await init({ yes: true, user: "bob", force: true });

    const joiner = path.join(tmpDir, PATHS.TASKS, "00-join-bob");
    expect(fs.existsSync(joiner)).toBe(true);

    const taskJson = JSON.parse(
      fs.readFileSync(path.join(joiner, FILE_NAMES.TASK_JSON), "utf-8"),
    );
    expect(taskJson.id).toBe("00-join-bob");
    expect(taskJson.name).toBe("00-join-bob");
    expect(taskJson.status).toBe("in_progress");
    expect(taskJson.dev_type).toBe("docs");
    expect(taskJson.priority).toBe("P1");
    expect(taskJson.creator).toBe("bob");
    expect(taskJson.assignee).toBe("bob");
    expect(taskJson.title).toContain("bob");

    const prd = fs.readFileSync(path.join(joiner, FILE_NAMES.PRD), "utf-8");
    // PRD is AI-facing instructions ("you (the AI) are running this task").
    // Mentions the developer in context + user-facing elements the AI should
    // reference.
    expect(prd).toContain("bob");
    expect(prd).toContain("You (the AI) are running this task");
    expect(prd).toContain("workflow.md");
    expect(prd).toContain(".bscf/spec/");
    expect(prd).toContain("00-join-bob");
    // Fallback text for empty archive
    expect(prd).toContain("archive is empty");
    const expectedPythonCmd = process.platform === "win32" ? "python" : "python3";
    expect(prd).toContain(
      `${expectedPythonCmd} ./.bscf/scripts/task.py list --assignee bob`,
    );
    expect(prd).toContain(`${expectedPythonCmd} ./.bscf/scripts/task.py finish`);
    expect(prd).toContain(
      `${expectedPythonCmd} ./.bscf/scripts/task.py archive 00-join-bob`,
    );

    // init creates the joiner task but does not set repo-global current-task state.
    expect(fs.existsSync(path.join(tmpDir, PATHS.CURRENT_TASK_FILE))).toBe(
      false,
    );

    // Bootstrap task NOT created
    expect(
      fs.existsSync(path.join(tmpDir, PATHS.TASKS, "00-bootstrap-guidelines")),
    ).toBe(false);
  });

  it("#2b issue #204: existing .bscf/ but tasks/ empty → bootstrap fallback (--yes alone, no --force)", async () => {
    // Mirrors the exact reproduction in issue #204: first run aborted partway
    // after writing the .bscf/ skeleton but before creating bootstrap;
    // second run uses `--yes` alone (no --force, no --skip-existing) to recover.
    // Without the empty-tasks early-bypass at init.ts:931, this command would
    // route through handleReinit and mis-create a joiner task.
    const workflow = path.join(tmpDir, DIR_NAMES.WORKFLOW);
    fs.mkdirSync(path.join(workflow, DIR_NAMES.TASKS), { recursive: true });
    fs.mkdirSync(path.join(workflow, DIR_NAMES.SPEC), { recursive: true });
    fs.mkdirSync(path.join(workflow, DIR_NAMES.WORKSPACE), { recursive: true });

    await init({ yes: true, user: "alice" });

    expect(
      fs.existsSync(path.join(tmpDir, PATHS.TASKS, "00-bootstrap-guidelines")),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, PATHS.TASKS, "00-join-alice")),
    ).toBe(false);
  });

  it("#2c issue #204 with --force: empty tasks/ also triggers bootstrap fallback (not joiner)", async () => {
    // Same recovery scenario but with --force, which bypasses handleReinit
    // via the original guard rather than the empty-tasks bypass. Both paths
    // must converge on bootstrap creation.
    const workflow = path.join(tmpDir, DIR_NAMES.WORKFLOW);
    fs.mkdirSync(path.join(workflow, DIR_NAMES.TASKS), { recursive: true });
    fs.mkdirSync(path.join(workflow, DIR_NAMES.SPEC), { recursive: true });
    fs.mkdirSync(path.join(workflow, DIR_NAMES.WORKSPACE), { recursive: true });

    await init({ yes: true, user: "alice", force: true });

    expect(
      fs.existsSync(path.join(tmpDir, PATHS.TASKS, "00-bootstrap-guidelines")),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, PATHS.TASKS, "00-join-alice")),
    ).toBe(false);
  });

  it("#3 existing .bscf/ + .developer → no task created", async () => {
    simulateSameDevReinit("carol");

    await init({ yes: true, user: "carol", force: true });

    expect(
      fs.existsSync(path.join(tmpDir, PATHS.TASKS, "00-join-carol")),
    ).toBe(false);
    expect(
      fs.existsSync(path.join(tmpDir, PATHS.TASKS, "00-bootstrap-guidelines")),
    ).toBe(false);
  });

  it("#4 after joiner archive but .developer remains → no new task on re-init", async () => {
    simulateExistingCheckout();

    await init({ yes: true, user: "dave", force: true });
    const joinerPath = path.join(tmpDir, PATHS.TASKS, "00-join-dave");
    expect(fs.existsSync(joinerPath)).toBe(true);

    // Manually create the .developer file that init_developer.py would have
    // written (it's mocked in this test), then archive the joiner task.
    fs.writeFileSync(
      path.join(tmpDir, PATHS.DEVELOPER_FILE),
      "dave\n",
      "utf-8",
    );
    fs.rmSync(joinerPath, { recursive: true, force: true });

    // Re-init: should NOT recreate the joiner task
    await init({ yes: true, user: "dave", force: true });

    expect(fs.existsSync(joinerPath)).toBe(false);
  });

  it("#5a developer name with spaces → filesystem-safe slug", async () => {
    simulateExistingCheckout();

    await init({ yes: true, user: "Tao Su", force: true });

    const joiner = path.join(tmpDir, PATHS.TASKS, "00-join-tao-su");
    expect(fs.existsSync(joiner)).toBe(true);

    const taskJson = JSON.parse(
      fs.readFileSync(path.join(joiner, FILE_NAMES.TASK_JSON), "utf-8"),
    );
    expect(taskJson.creator).toBe("Tao Su");
    expect(taskJson.title).toContain("Tao Su");
  });

  it("#5b developer name with '/' → slug strips separator", async () => {
    simulateExistingCheckout();

    await init({ yes: true, user: "@org/bob", force: true });

    // slugifyDeveloperName: lowercase @org/bob → punctuation-collapsed to "org-bob"
    const joiner = path.join(tmpDir, PATHS.TASKS, "00-join-org-bob");
    expect(fs.existsSync(joiner)).toBe(true);
  });

  it("#5c developer name with Unicode letters → task dir is filesystem-safe", async () => {
    simulateExistingCheckout();

    await init({ yes: true, user: "田中 太郎", force: true });

    // Unicode letters pass through \p{Letter}, so dir name is non-empty
    const entries = fs
      .readdirSync(path.join(tmpDir, PATHS.TASKS))
      .filter((name) => name.startsWith("00-join-"));
    expect(entries).toHaveLength(1);

    const joiner = path.join(tmpDir, PATHS.TASKS, entries[0]);
    const taskJson = JSON.parse(
      fs.readFileSync(path.join(joiner, FILE_NAMES.TASK_JSON), "utf-8"),
    );
    expect(taskJson.creator).toBe("田中 太郎");
  });

  it("#6 joiner creation failure surfaces as warning, init does not crash", async () => {
    // Simulate "fresh clone" state, then set up conditions that make
    // writeTaskSkeleton's mkdirSync fail: writeFileSync for task.json can be
    // thwarted by making .bscf/tasks read-only right before dispatch,
    // but that's fragile cross-platform. A simpler approach: spy on
    // fs.writeFileSync to throw for the joiner's task.json path, forcing
    // writeTaskSkeleton's catch block to return false, which in turn triggers
    // the console.warn in the init dispatch.
    simulateExistingCheckout();

    const originalWriteFileSync = fs.writeFileSync;
    const writeSpy = vi
      .spyOn(fs, "writeFileSync")
      .mockImplementation(((
        filePath: fs.PathOrFileDescriptor,
        data: string | NodeJS.ArrayBufferView,
        options?: fs.WriteFileOptions,
      ) => {
        const pathStr = String(filePath);
        if (pathStr.includes("00-join-eve") && pathStr.endsWith("task.json")) {
          throw new Error("simulated write failure");
        }
        return originalWriteFileSync(filePath, data, options);
      }) as typeof fs.writeFileSync);

    const warnSpy = vi.spyOn(console, "warn");

    await expect(
      init({ yes: true, user: "eve", force: true }),
    ).resolves.toBeUndefined();

    expect(
      warnSpy.mock.calls.some((call) =>
        call.some(
          (arg) =>
            typeof arg === "string" &&
            arg.includes("Failed to create joiner onboarding task"),
        ),
      ),
    ).toBe(true);

    writeSpy.mockRestore();
  });

  // Tests #7/#8 cover the handleReinit path — the default flow when .bscf/
  // already exists and neither --force nor --skip-existing is passed. init()
  // routes through handleReinit() instead of the main dispatch, so joiner
  // creation is wired separately inside handleReinit's add-developer branch.
  // The earlier tests all pass force:true, which bypasses this path.

  it("#7 handleReinit path: existing .bscf/ + no .developer → joiner task created", async () => {
    simulateExistingCheckout();

    await init({ yes: true, user: "frank" });

    const joiner = path.join(tmpDir, PATHS.TASKS, "00-join-frank");
    expect(fs.existsSync(joiner)).toBe(true);

    const taskJson = JSON.parse(
      fs.readFileSync(path.join(joiner, FILE_NAMES.TASK_JSON), "utf-8"),
    );
    expect(taskJson.creator).toBe("frank");
    expect(taskJson.status).toBe("in_progress");

    expect(fs.existsSync(path.join(tmpDir, PATHS.CURRENT_TASK_FILE))).toBe(
      false,
    );
  });

  it("#8 handleReinit path: existing .bscf/ + .developer → no task created", async () => {
    simulateSameDevReinit("grace");

    await init({ yes: true, user: "grace" });

    expect(
      fs.existsSync(path.join(tmpDir, PATHS.TASKS, "00-join-grace")),
    ).toBe(false);
    expect(
      fs.existsSync(path.join(tmpDir, PATHS.TASKS, "00-bootstrap-guidelines")),
    ).toBe(false);
  });
});

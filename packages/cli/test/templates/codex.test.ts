import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  getAllAgents,
  getConfigTemplate,
  getHooksConfig,
} from "../../src/templates/codex/index.js";
import { resolveAllAsSkills } from "../../src/configurators/shared.js";
import { AI_TOOLS } from "../../src/types/ai-tools.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");

const EXPECTED_AGENT_NAMES = ["bscf-check", "bscf-implement", "bscf-research"];

const EMPTY_EXCEPT_PASS_RE = /except[^\n]*:\n\s*pass\s*$/m;

// Shared skills are now sourced from common/ via resolveAllAsSkills
describe("codex shared skills (from common source)", () => {
  it("resolves all common templates for codex context", () => {
    const skills = resolveAllAsSkills(AI_TOOLS.codex.templateContext);
    expect(skills.length).toBeGreaterThan(0);
    for (const skill of skills) {
      expect(skill.content).toContain("description:");
      expect(skill.content).toContain(`name: ${skill.name}`);
    }
  });

  it("routes ContextDB-bound start, resume and short review requests through the same policy and CLI checks", () => {
    const skills = new Map(
      resolveAllAsSkills(AI_TOOLS.codex.templateContext).map((skill) => [
        skill.name,
        skill.content,
      ]),
    );
    for (const name of ["start", "continue", "before-dev", "check"]) {
      const text = skills.get("bscf-" + name);
      expect(text).toContain("context sync --ensure");
      expect(text).toContain("contextdb.sync");
    }
    expect(skills.get("bscf-start")).toContain("开发完成，帮我检查");
    expect(skills.get("bscf-check")).toContain("backend-logging-secrets");
    expect(skills.get("bscf-check")).toContain("binding");
    for (const name of ["continue", "check"]) {
      expect(skills.get("bscf-" + name)).toContain("bscf verify --task");
    }
  });

  it("keeps generated shared skills free of project-specific workflow assumptions", () => {
    const skills = resolveAllAsSkills(AI_TOOLS.codex.templateContext);
    const forbidden = [
      "supply-chain",
      "supply task",
      "supply tasks",
      "gyl-specs",
      "supply_mall_server",
      "supply_merchant_server",
      "baisui-supply-ams",
    ];

    for (const skill of skills) {
      for (const phrase of forbidden) {
        expect(
          skill.content.toLowerCase(),
          `${skill.name} must not contain ${phrase}`,
        ).not.toContain(phrase.toLowerCase());
      }
    }
  });

  it("does not include platform-specific syntax in resolved output", () => {
    const skills = resolveAllAsSkills(AI_TOOLS.codex.templateContext);
    for (const skill of skills) {
      // Codex uses $ prefix, not /bscf:
      expect(skill.content).not.toContain("/bscf:");
      expect(skill.content).not.toContain(".claude/");
      expect(skill.content).not.toContain(".cursor/");
    }
  });

  it("renders the durable clarification protocol into the Codex brainstorm skill", () => {
    const brainstorm = resolveAllAsSkills(AI_TOOLS.codex.templateContext).find(
      (skill) => skill.name === "bscf-brainstorm",
    );
    expect(brainstorm).toBeDefined();
    expect(brainstorm?.content).toContain("## Durable Clarification Questions");
    expect(brainstorm?.content).toContain(
      "Write the complete question in the chat first",
    );
    expect(brainstorm?.content).toContain(
      "If `request_user_input_async` is available, call it immediately",
    );
    expect(brainstorm?.content).toContain(
      "After calling `request_user_input_async`, do not send another assistant message",
    );
    expect(brainstorm?.content).toContain(
      "treat the next user message as the answer",
    );
  });
});

describe("codex getAllAgents", () => {
  it("returns the expected custom agent set", () => {
    const agents = getAllAgents();
    const names = agents.map((agent) => agent.name);
    expect(names).toEqual(EXPECTED_AGENT_NAMES);
  });

  it("each agent has required fields (name, description, developer_instructions)", () => {
    for (const agent of getAllAgents()) {
      expect(agent.content.length).toBeGreaterThan(0);
      expect(agent.content).toContain("name = ");
      expect(agent.content).toContain("description = ");
      expect(agent.content).toContain("developer_instructions = ");
    }
  });
});

describe("codex native sub-agent hooks", () => {
  it("preserves main-session workflow injection and scopes SubagentStart to BSCF roles", () => {
    const config = JSON.parse(getHooksConfig()) as {
      hooks: Record<
        string,
        { matcher?: string; hooks: { command: string }[] }[]
      >;
    };

    expect(config.hooks.UserPromptSubmit).toHaveLength(1);
    expect(config.hooks.UserPromptSubmit[0]?.hooks[0]?.command).toContain(
      ".codex/hooks/inject-workflow-state.py",
    );

    expect(config.hooks.SubagentStart).toHaveLength(1);
    const subagentStart = config.hooks.SubagentStart[0];
    expect(subagentStart?.matcher).toBe(
      "^(?:bscf-implement|bscf-check|bscf-research)$",
    );
    const matcher = new RegExp(subagentStart?.matcher ?? "");
    expect(matcher.test("bscf-implement")).toBe(true);
    expect(matcher.test("bscf-check")).toBe(true);
    expect(matcher.test("bscf-research")).toBe(true);
    expect(matcher.test("bscf-implement-extra")).toBe(false);
    expect(subagentStart?.hooks[0]?.command).toContain(
      ".codex/hooks/inject-subagent-context.py",
    );
  });
});

describe("codex getConfigTemplate", () => {
  it("returns project config.toml content", () => {
    const config = getConfigTemplate();
    expect(config.targetPath).toBe("config.toml");
    expect(config.content).toContain("project_doc_fallback_filenames");
    expect(config.content).toContain("AGENTS.md");
  });

  // The structured [features.multi_agent_v2] table form is only accepted by
  // Codex CLI 0.131+. On 0.130 and earlier — including the codex CLI bundled
  // in the Codex desktop app — it aborts the whole config load with
  // `data did not match any variant of untagged enum FeatureToml`. BSCF
  // no longer writes the block; this test guards against reintroducing it.
  it("does not write a [features.multi_agent_v2] block (Codex 0.130 compat)", () => {
    const config = getConfigTemplate();
    expect(config.content).not.toMatch(/^\[features\.multi_agent_v2\]/m);
  });

  // #445 removed the per-agent `[features] multi_agent = false` guard (the
  // #240/#241 wait_agent-deadlock structural fix), relying on Codex's default
  // `agents.max_depth = 1`. That key is global/user-level, not settable inside
  // an individual agent's .toml, so pin it here in the project config BSCF
  // owns — this is the config surface that outranks a user's global override.
  it("pins agents.max_depth = 1 to guard against recursion reopening (#240, #241, #445)", () => {
    const config = getConfigTemplate();
    expect(config.content).toMatch(/^\[agents\]\s*\nmax_depth = 1/m);
  });
});

// =============================================================================
// Issue #234 — Codex sub-agent recursion guard
// =============================================================================
//
// bscf-implement / bscf-check agent toml MUST contain a hard recursion
// guard that tells the sub-agent it is already the dispatched agent and must
// not spawn another bscf-implement / bscf-check sub-agent. Without this,
// SessionStart's "dispatch bscf-implement" guidance leaks into sub-agent
// sessions and causes infinite recursion (see PRD).
describe("codex sub-agent recursion guard (issue #234)", () => {
  for (const name of ["bscf-implement", "bscf-check"] as const) {
    it(`${name}.toml developer_instructions forbids spawning bscf-implement / bscf-check`, () => {
      const tomlPath = path.join(
        repoRoot,
        "packages/cli/src/templates/codex/agents",
        `${name}.toml`,
      );
      const content = fs.readFileSync(tomlPath, "utf-8");
      // Hard prohibition keyword
      expect(content).toMatch(/MUST NOT spawn/i);
      // Mentions both sibling agent kinds explicitly
      expect(content).toContain("bscf-implement");
      expect(content).toContain("bscf-check");
      // Mentions the leakage source so the reader knows why
      expect(content).toMatch(
        /SessionStart|dispatch.*main session|breadcrumb/i,
      );
    });
  }
});

describe("codex two-channel sub-agent context (native SubagentStart)", () => {
  for (const name of [
    "bscf-implement",
    "bscf-check",
    "bscf-research",
  ] as const) {
    it(`${name}.toml uses a marker-gated active-task fallback without legacy collaboration disables`, () => {
      const tomlPath = path.join(
        repoRoot,
        "packages/cli/src/templates/codex/agents",
        `${name}.toml`,
      );
      const content = fs.readFileSync(tomlPath, "utf-8");

      const savedOutputNotice = content.indexOf(
        "Full hook output saved to: <path>",
      );
      const injectionMarker = content.indexOf("<!-- bscf-hook-injected -->");

      expect(savedOutputNotice).toBeGreaterThan(-1);
      expect(injectionMarker).toBeGreaterThan(savedOutputNotice);
      expect(content).toMatch(/read the referenced\s+file/i);
      expect(content).toMatch(/referenced file cannot be read/i);
      expect(content).toMatch(/marker is absent/i);
      expect(content).toContain("<!-- bscf-hook-injected -->");
      expect(content).toContain("Active task: <path>");
      expect(content).not.toContain("[features]");
      expect(content).not.toContain("multi_agent = false");
      expect(content).not.toContain("[features.multi_agent_v2]");
    });
  }

  it("keeps implement and check pull fallbacks role-specific", () => {
    for (const [name, manifest] of [
      ["bscf-implement", "implement.jsonl"],
      ["bscf-check", "check.jsonl"],
    ] as const) {
      const tomlPath = path.join(
        repoRoot,
        "packages/cli/src/templates/codex/agents",
        `${name}.toml`,
      );
      const content = fs.readFileSync(tomlPath, "utf-8");

      expect(content).toContain(`<path>/${manifest}`);
      expect(content).toContain("<path>/prd.md");
      expect(content).toContain("<path>/design.md");
      expect(content).toContain("<path>/implement.md");
    }
  });

  it("keeps research task resolution role-isolated from implement/check manifests", () => {
    const researchPath = path.join(
      repoRoot,
      "packages/cli/src/templates/codex/agents/bscf-research.toml",
    );
    const content = fs.readFileSync(researchPath, "utf-8");

    expect(content).toContain("Do not load `implement.jsonl` or `check.jsonl`");
    expect(content).not.toContain(
      "Run `python3 ./.bscf/scripts/task.py current --source`",
    );
  });
});

describe("codex session-start.py compact SessionStart context", () => {
  const hookPath = path.join(
    repoRoot,
    "packages/cli/src/templates/codex/hooks/session-start.py",
  );

  it("uses compact task artifact guidance instead of sub-agent dispatch prose", () => {
    const content = fs.readFileSync(hookPath, "utf-8");
    expect(content).toContain("BSCF compact SessionStart context");
    expect(content).toContain("Task context order for implementation/check");
    expect(content).toContain("design.md if present");
    expect(content).not.toContain("<sub-agent-notice>");
    expect(content).not.toContain("guides (inlined");
    expect(content).not.toContain(
      "Project spec indexes are listed by path below",
    );
  });

  it("documents fail-open exception suppression", () => {
    const content = fs.readFileSync(hookPath, "utf-8");
    expect(content).not.toMatch(EMPTY_EXCEPT_PASS_RE);
  });
});

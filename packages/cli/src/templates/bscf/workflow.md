# Development Workflow

---

## Core Principles

1. **Plan before code** — figure out what to do before you start
2. **Specs injected, not remembered** — guidelines are injected via hook/skill, not recalled from memory
3. **Persist everything** — research, decisions, and lessons all go to files; conversations get compacted, files don't
4. **Incremental development** — one task at a time
5. **Capture learnings** — after each task, review and write new knowledge back to spec

---

## BSCF System

### Developer Identity

On first use, initialize your identity:

```bash
python3 ./.bscf/scripts/init_developer.py <your-name>
```

Creates `.bscf/.developer` (gitignored) + `.bscf/workspace/<your-name>/`.

### Spec System

Projects using local specs organize them in `.bscf/spec/` by package and layer.
For projects configured with ContextDB, use the bound knowledge base and policy
bundle as the development standards source. Read the task's pinned cache copies
and use local workflow files for BSCF instructions.

- `.bscf/spec/<package>/<layer>/index.md` — entry point with **Pre-Development Checklist** + **Quality Check**. Actual guidelines live in the `.md` files it points to.
- `.bscf/spec/guides/index.md` — cross-package thinking guides.

```bash
python3 ./.bscf/scripts/get_context.py --mode packages   # list packages / layers
```

**When to update spec**: new pattern/convention found · bug-fix prevention to codify · new technical decision.

### Task System

Every task has its own directory under `.bscf/tasks/{MM-DD-name}/` holding `task.json`, `prd.md`, optional `design.md`, optional `implement.md`, optional `research/`, and optional context manifests (`implement.jsonl`, `check.jsonl`) for sub-agents.

```bash
# Task lifecycle
python3 ./.bscf/scripts/task.py create "<中文任务名>" --description "<一句话摘要>" [--parent <dir>]
python3 ./.bscf/scripts/task.py start <name>          # set active task (session-scoped when available)
python3 ./.bscf/scripts/task.py current --source      # show active task and source
python3 ./.bscf/scripts/task.py finish                # clear active task (triggers after_finish hooks)
python3 ./.bscf/scripts/task.py archive <name>        # move to archive/{year-month}/
python3 ./.bscf/scripts/task.py list [--mine] [--status <s>]
python3 ./.bscf/scripts/task.py list-archive

# Code-spec context (injected into implement/check agents via JSONL).
# `task create` seeds empty manifests for configured sub-agent platforms, including
# Codex only when native dispatch is opted in. Curate and validate them before dispatch.
# Task activation with `task.py start` does not use the manifests.
python3 ./.bscf/scripts/task.py add-context <name> <action> <file> <reason>
python3 ./.bscf/scripts/task.py list-context <name> [action]
python3 ./.bscf/scripts/task.py validate <name>

# Task metadata
python3 ./.bscf/scripts/task.py set-branch <name> <branch>
python3 ./.bscf/scripts/task.py set-base-branch <name> <branch>    # PR target
python3 ./.bscf/scripts/task.py set-scope <name> <scope>

# Hierarchy (parent/child)
python3 ./.bscf/scripts/task.py add-subtask <parent> <child>
python3 ./.bscf/scripts/task.py remove-subtask <parent> <child>

# PR creation
python3 ./.bscf/scripts/task.py create-pr [name] [--dry-run]
```

> Run `python3 ./.bscf/scripts/task.py --help` to see the authoritative, up-to-date list.

**Current-task mechanism**: `task.py create` creates the task directory and (when session identity is available) auto-sets the per-session active-task pointer so the planning breadcrumb fires immediately. `task.py start` writes the same pointer (idempotent if already set) and flips `task.json.status` from `planning` to `in_progress`. State is stored under `.bscf/.runtime/sessions/`. If no context key is available from hook input, `BSCF_CONTEXT_ID`, or a platform-native session environment variable, there is no active task and `task.py start` fails with a session identity hint. `task.py finish` deletes the current session file (status unchanged). `task.py archive <task>` writes `status=completed`, moves the directory to `archive/`, and deletes any runtime session files that still point at the archived task.

### Workspace System

### Unified Verification and Lifecycle State

BSCF is the only active workflow entry. ContextDB supplies the current policy
and task evidence. `bscf check` runs project commands and trusted plugins,
`bscf evaluate` aggregates those results into `EvaluationRecord` values, and
`bscf verify` enforces evidence freshness and PRD acceptance before delivery.

Task lifecycle state comes from `task.json.status`. The ContextDB sidecar keeps
policy bindings, repository baselines, scopes and locks. Its `phase` is a
progress hint only and is not a delivery verdict. Check and evaluation evidence
feed the single verification result in `evidence.json`. Required unknown or
failed rules block delivery, while optional warnings follow the policy's
warning handling.

Records every AI session for cross-session tracking under `.bscf/workspace/<developer>/`.

- `journal-N.md` — session log. **Max 2000 lines per file**; a new `journal-(N+1).md` is auto-created when exceeded.
- `index.md` — personal index (total sessions, last active).

```bash
python3 ./.bscf/scripts/add_session.py --title "Title" --commit "hash" --summary "Summary"
```

### Context Script

```bash
python3 ./.bscf/scripts/get_context.py                            # full session runtime
python3 ./.bscf/scripts/get_context.py --mode packages            # available packages + spec layers
python3 ./.bscf/scripts/get_context.py --mode phase --step <X.Y>  # detailed guide for a workflow step
```

---

<!--
  WORKFLOW-STATE BREADCRUMB CONTRACT (read this before editing the tag blocks below)

  The [workflow-state:STATUS] blocks embedded in the ## Phase Index section
  below are the SINGLE source of truth for the per-turn `<workflow-state>`
  breadcrumb that every supported AI platform's UserPromptSubmit hook
  reads. inject-workflow-state.py (Python platforms) and
  inject-workflow-state.js (OpenCode plugin) only parse them — there is no
  fallback dict baked into the scripts after v0.5.0-rc.0.

  STATUS charset: [A-Za-z0-9_-]+. When the hook can't find a tag, it
  degrades to a generic "Refer to workflow.md for current step." line —
  intentionally visible so users notice and fix a broken workflow.md.

  INVARIANT (test/regression.test.ts):
    Every workflow-walkthrough step marked `[required · once]` must have a
    matching enforcement line in its phase's [workflow-state:*] block. The
    breadcrumb is the only per-turn channel; if a mandatory step isn't
    mentioned there, the AI silently skips it (Phase 1 planning gate
    skip and Phase 3.4 commit skip both manifested via this gap).

  TAG ↔ PHASE scoping:
    [workflow-state:no_task]      → no active task; before Phase 1
    [workflow-state:task_error]   → active task record is unreadable; repair it before continuing
    [workflow-state:planning]     → all of Phase 1 (status='planning')
    [workflow-state:planning-inline] → Codex inline variant of Phase 1
    [workflow-state:in_progress]  → Phase 2 + Phase 3.2-3.4
                                    (status stays 'in_progress' from
                                    task.py start until task.py archive)
    [workflow-state:in_progress-inline] → Codex inline variant of Phase 2/3
    [workflow-state:completed]    → currently DEAD: cmd_archive flips
                                    status and moves the dir in the same
                                    call, so the resolver loses the
                                    pointer (block kept for a future
                                    explicit in_progress→completed
                                    transition)

  Editing checklist:
    - When you change a [workflow-state:STATUS] block, also check the
      matching phase's `[required · once]` walkthrough steps for sync
    - Run `bscf update` after editing to push the new bodies to
      downstream user projects (block-level managed replacement)
    - Full runtime contract:
      .bscf/spec/cli/backend/workflow-state-contract.md
-->

## Phase Index

```
Phase 1: Plan    → create a task when needed, then write planning artifacts
Phase 2: Execute → implement only after task status is in_progress
Phase 3: Finish  → verify, update spec, commit, and wrap up
```

### Request Triage

- Default to direct execution for conversation, investigation, documentation, small fixes, and other clearly bounded changes. Do not ask about BSCF for these requests.
- Create a BSCF task when the user explicitly requests one. For a clearly large or high-risk change, offer one non-blocking recommendation after understanding the scope.
- If the user does not opt into BSCF, continue the bounded work or explain the smallest safe split. Offer task creation again only when the scope expands.
- User approval to create a task is not approval to start implementation. Planning still happens first.

### Dispatch Mode

Codex defaults to `inline`. The main session researches, implements, and checks directly.
Set `codex.dispatch_mode: auto` in `.bscf/config.yaml` to opt into native Codex sub-agents when project rules allow.
`bscf-channel` is available for explicit channel work. Both Codex modes use the native workflow without it.

### Planning Artifacts

- `prd.md` — requirements, constraints, and acceptance criteria. Do not put technical design or execution checklists here.
- `design.md` — technical design for complex tasks: boundaries, contracts, data flow, tradeoffs, compatibility, rollout / rollback shape.
- `implement.md` — execution plan for complex tasks: ordered checklist, validation commands, review gates, and rollback points.
- `implement.jsonl` / `check.jsonl` — spec and research manifests for sub-agent context. They do not replace `implement.md`.
- Lightweight tasks may be PRD-only. Complex tasks must have `prd.md`, `design.md`, and `implement.md` before `task.py start`.

### Parent / Child Task Trees

Use a parent task when one user request contains several independently verifiable deliverables. The parent task owns the source requirement set, the task map, cross-child acceptance criteria, and final integration review; it normally should not be the implementation target unless it also has direct work.

Use child tasks for deliverables that can be planned, implemented, checked, and archived independently. Parent/child structure is not a dependency system: if one child must wait for another, write that ordering in the child `prd.md` / `implement.md` and keep each child's acceptance criteria testable.

Create new children with `task.py create "<中文任务名>" --description "<一句话摘要>" --parent <parent-dir>`. Link existing tasks with `task.py add-subtask <parent> <child>`, and unlink mistakes with `task.py remove-subtask <parent> <child>`.

<!-- Per-turn breadcrumb: shown when there is no active task (before Phase 1) -->

[workflow-state:no_task]
No active task. Proceed directly with ordinary bounded requests without asking about BSCF.
Create a BSCF task when the user explicitly asks for one. For a clearly large or high-risk change, give one non-blocking recommendation after the scope is understood.
If the user does not opt in, continue the bounded work or explain the smallest safe split. Offer task creation again only when the scope expands.
[/workflow-state:no_task]

<!-- Per-turn breadcrumb: shown when the active task record cannot be read. -->

[workflow-state:task_error]
The active task record could not be read. Do not create or activate another task.
Inspect the task directory named above and repair its task.json. It must be a valid JSON object with a non-empty status.
Preserve existing task fields and artifacts. If the correct status cannot be determined safely, ask the user before reconstructing the record.
[/workflow-state:task_error]

### Phase 1: Plan
- 1.0 Create task `[required · once]` (only after task-creation consent)
- 1.1 Requirement exploration `[required · repeatable]` (`prd.md`; complex tasks also need `design.md` + `implement.md`)
- 1.2 Research `[optional · repeatable]`
- 1.3 Configure context `[optional · once]` — before delegating implementation or checks
- 1.4 Activate task `[required · once]` (review gate, then `task.py start`; status → in_progress)
- 1.5 Completion criteria

<!-- Per-turn breadcrumb: shown throughout Phase 1 (status='planning') -->

[workflow-state:planning]
Load `bscf-brainstorm`; stay in planning.
Lightweight: `prd.md` can be enough. Complex: finish `prd.md`, `design.md`, and `implement.md`; ask for review before `task.py start`.
Multi-deliverable scope: consider a parent task plus independently verifiable child tasks; dependencies must be written in child artifacts, not implied by tree position.
For delegated work, curate `implement.jsonl` or `check.jsonl` before dispatching the corresponding role.
[/workflow-state:planning]

<!-- Per-turn breadcrumb: shown throughout Phase 1 when codex.dispatch_mode=inline.
     Default Codex alternate to [workflow-state:planning]. The main agent
     edits code directly in Phase 2, so jsonl curation is skipped —
     the inline workflow loads `bscf-before-dev` instead of injecting JSONL
     into a sub-agent. -->

[workflow-state:planning-inline]
Load `bscf-brainstorm`; stay in planning.
Lightweight: `prd.md` can be enough. Complex: finish `prd.md`, `design.md`, and `implement.md`; ask for review before `task.py start`.
Multi-deliverable scope: consider a parent task plus independently verifiable child tasks; dependencies must be written in child artifacts, not implied by tree position.
Inline mode: skip jsonl curation; Phase 2 reads artifacts/specs via `bscf-before-dev`.
[/workflow-state:planning-inline]

### Phase 2: Execute
- 2.1 Implement `[required · repeatable]`
- 2.2 Quality check `[required · repeatable]`
- 2.3 Rollback `[on demand]`

<!-- Per-turn breadcrumb: shown while status='in_progress'.
     Scope: all of Phase 2 + Phase 3.2-3.4 (status stays 'in_progress' from
     task.py start until task.py archive; only archive flips it). The body
     therefore must cover every required step from implementation through
     commit, including Phase 3.3 spec update and Phase 3.4 commit. -->

Sub-agent dispatch protocol applies to all platforms and all sub-agents, including native Codex `SubagentStart` context injection with child-side pull fallback, class-2 Gemini/Qoder/Copilot/Reasonix/Trae/Grok/Kimi Code, hook-backed ZCode/Snow, and `bscf-research`: every dispatch prompt starts with `Active task: <task path from task.py current>` before role-specific instructions. On Grok Build, use `spawn_subagent` with `subagent_type` set to the BSCF agent name (e.g. `bscf-implement`). On Kimi Code, dispatch the built-in `coder` / `explore` sub-agent with the matching `.kimi-code/skills/bscf-<role>/SKILL.md` instructions.

[workflow-state:in_progress]
Tools: `bscf-implement` / `bscf-research` are sub-agent types only (Task/Agent tool, NOT Skill; there is no skill by these names). `bscf-update-spec` is a skill. `bscf-check` exists as both; prefer the Agent form when verifying after code changes.
Flow: `bscf-implement` -> `bscf-check` -> `bscf-update-spec` -> commit (Phase 3.4) -> `/bscf:finish-work`.
Main-session default: dispatch implement/check sub-agents. Sub-agent self-exemption: if already running as `bscf-implement`, do NOT spawn another `bscf-implement` or `bscf-check`; if already running as `bscf-check`, do NOT spawn another `bscf-check` or `bscf-implement`. Dispatch is main session only.
Dispatch prompt starts with `Active task: <task path from task.py current>`. Read context: jsonl entries -> `prd.md` -> `design.md if present` -> `implement.md if present`.
For work with a ContextDB binding, run `bscf context sync --ensure --task <task-dir> --json` before editing or checking, then require `bscf context check --task <task-dir> --json` to return `current`. Validate all pinned cache entries and read applicable guideline documents from their `entries[].file` paths. Policy documents provide machine-enforced rules, while ordinary pinned ContextDB documents provide development guidance. Use the current `check --json` binding for AI results. For any quality check, follow step 2.2 and `bscf-check`. Include AI judgments for built-in rules, tracing sensitive fields into logs. Run check → evaluate --ai-result → verify.
Record the final verification result before Phase 3.4 manual commit handoff.
After the final full-scope verification passes, the main session moves to Phase 3.3 before replying. When resuming this task, read `validation/code-review/handoff.md` in the task directory if present and use Phases 3.3–3.5 to surface the next pending action for this task.
[/workflow-state:in_progress]

<!-- Per-turn breadcrumb: shown while status='in_progress' when
     codex.dispatch_mode=inline. Default Codex alternate to
     [workflow-state:in_progress]. The main session edits code directly
     instead of dispatching sub-agents. -->

[workflow-state:in_progress-inline]
Flow: `bscf-before-dev` -> edit -> `bscf-check` -> validation -> `bscf-update-spec` -> commit (Phase 3.4) -> `/bscf:finish-work`.
Keep research, implementation, and checks in the main session in inline mode.
Read context: `prd.md` -> `design.md if present` -> `implement.md if present`, plus relevant spec/research loaded by skills.
For work with a ContextDB binding, run `bscf context sync --ensure --task <task-dir> --json` before editing or checking, then require `bscf context check --task <task-dir> --json` to return `current`. Validate all pinned cache entries and read applicable guideline documents from their `entries[].file` paths. Policy documents provide machine-enforced rules, while ordinary pinned ContextDB documents provide development guidance. Use the current `check --json` binding for AI results. For any quality check, follow step 2.2 and `bscf-check`. Include AI judgments for built-in rules, tracing sensitive fields into logs. Run check → evaluate --ai-result → verify.
Record the final verification result before Phase 3.4 manual commit handoff.
After the final full-scope verification passes, move to Phase 3.3 before replying. When resuming this task, read `validation/code-review/handoff.md` in the task directory if present and use Phases 3.3–3.5 to surface the next pending action for this task.
[/workflow-state:in_progress-inline]

### Phase 3: Finish
- 3.2 Debug retrospective `[on demand]`
- 3.3 Spec update `[required · once]`
- 3.4 Commit changes `[required · once]`
- 3.5 Wrap-up reminder

> Note: step 3.1 was folded into 2.2 (last-iteration full-scope check) and 3.4 (commit preamble). Numbering kept stable to avoid breaking external references.

<!-- Per-turn breadcrumb: shown while status='completed'.
     Currently DEAD in normal flow: cmd_archive writes status='completed' in
     the same call that moves the task dir to archive/, so the active-task
     resolver loses the pointer and the hook never fires on archived tasks.
     Block preserved for a future status-transition redesign (e.g. an
     explicit in_progress→completed command). Edit through the same spec
     channel as the live blocks. -->

[workflow-state:completed]
Code committed. Run `/bscf:finish-work`; if dirty, return to Phase 3.4 first.
[/workflow-state:completed]

### Rules

1. Identify which Phase you're in, then continue from the next step there
2. Run steps in order inside each Phase; `[required]` steps can't be skipped
3. Phases can roll back (e.g., Execute reveals a prd defect → return to Plan to fix, then re-enter Execute)
4. Steps tagged `[once]` are skipped if the output already exists; don't re-run
5. Artifact presence informs the next step; missing `design.md` / `implement.md` is valid for lightweight tasks and incomplete planning for complex tasks.

### Active Task Routing

When a user request matches one of these intents inside an active task, route first, then load the detailed phase step if needed.

[Claude Code, Cursor, OpenCode, codex-sub-agent, Kiro, Gemini, Qoder, CodeBuddy, Copilot, Droid, Pi, Oh My Pi, ZCode, Snow, Reasonix, Trae, Grok, Kimi Code]

- Planning or unclear requirements -> `bscf-brainstorm`.
- `in_progress` implementation/check -> dispatch `bscf-implement` / `bscf-check`.
- Repeated debugging -> `bscf-break-loop`; spec updates -> `bscf-update-spec`.

[/Claude Code, Cursor, OpenCode, codex-sub-agent, Kiro, Gemini, Qoder, CodeBuddy, Copilot, Droid, Pi, Oh My Pi, ZCode, Snow, Reasonix, Trae, Grok, Kimi Code]

[codex-inline, Kilo, Antigravity, Devin, DeepSeek Harness]

- Planning or unclear requirements -> `bscf-brainstorm`.
- Before editing -> `bscf-before-dev`; after editing -> `bscf-check`.
- Repeated debugging -> `bscf-break-loop`; spec updates -> `bscf-update-spec`.

[/codex-inline, Kilo, Antigravity, Devin, DeepSeek Harness]

### Guardrails

- Task creation approval is not implementation approval; implementation waits for `task.py start` after artifact review.
- PRD-only is valid for lightweight tasks; complex tasks need `design.md` + `implement.md`.
- Planning must be persisted to task artifacts; checks must run before reporting completion.

### Loading Step Detail

At each step, run this to fetch detailed guidance:

```bash
python3 ./.bscf/scripts/get_context.py --mode phase --step <step>
# e.g. python3 ./.bscf/scripts/get_context.py --mode phase --step 1.1
```

---

## Phase 1: Plan

Goal: create a task when the request needs BSCF planning, then produce the planning artifacts required before implementation.

#### 1.0 Create task `[required · once]`

Create the task directory only after task-creation consent. The command sets status to `planning`, writes `task.json`, creates a default `prd.md`, and auto-targets the new task when session identity is available:

```bash
python3 ./.bscf/scripts/task.py create "<中文任务名>" --description "<一句话摘要>"
```

使用简短中文任务名。已知云效工作项或 Bug 展示编号时放在标题开头，如 `DEMO-123 商家查单核销`，未知时省略。创建脚本自动添加 MM-DD 日期。

For task trees, create the parent task first and then create each child with `--parent <parent-dir>`. Do not start the parent just because children exist; start the child that owns the next independently verifiable deliverable.

After this command succeeds, the per-turn breadcrumb auto-switches to `[workflow-state:planning]`, telling the AI to stay in planning.

Run only `create` here — do not also run `start`. `start` flips status to `in_progress`, which switches the breadcrumb to the implementation phase before planning artifacts are reviewed. Save `start` for step 1.4.

Skip when `python3 ./.bscf/scripts/task.py current --source` already points to a task.

#### 1.1 Requirement exploration `[required · repeatable]`

Load the `bscf-brainstorm` skill and explore requirements interactively with the user per the skill's guidance.

The brainstorm skill will guide you to:
- Ask one question at a time
- Prefer researching over asking the user
- Prefer offering options over open-ended questions
- Update `prd.md` immediately after each user answer
- Split large scopes into a parent task plus child tasks when the deliverables can be verified independently
- Keep `prd.md` focused on requirements and acceptance criteria
- For complex tasks, produce `design.md` and `implement.md` before implementation starts

When considering a parent/child split:
- Use a parent task when one request contains several independently verifiable deliverables.
- Parent tasks own source requirements, child-task mapping, cross-child acceptance criteria, and final integration review.
- Child tasks own actual deliverables that can be planned, implemented, checked, and archived independently.
- Parent/child structure is not a dependency system. If child B depends on child A, write that ordering in child B's `prd.md` / `implement.md`.
- Start the child task that owns the next deliverable. Do not start the parent unless the parent itself has direct implementation work.

Return to this step whenever requirements change and revise the relevant artifact.

#### 1.2 Research `[optional · repeatable]`

Research can happen at any time during requirement exploration. It isn't limited to local code — you can use any available tool (MCP servers, skills, web search, etc.) to look up external information, including third-party library docs, industry practices, API references, etc.

[Claude Code, Cursor, OpenCode, codex-sub-agent, Kiro, Gemini, Qoder, CodeBuddy, Copilot, Droid, Pi, Oh My Pi, ZCode, Snow, Reasonix, Trae, Grok, Kimi Code]

Spawn the research sub-agent:

- **Agent type**: `bscf-research`
- **Task description**: Research <specific question>
- **Key requirement**: Research output MUST be persisted to `{TASK_DIR}/research/`

[/Claude Code, Cursor, OpenCode, codex-sub-agent, Kiro, Gemini, Qoder, CodeBuddy, Copilot, Droid, Pi, Oh My Pi, ZCode, Snow, Reasonix, Trae, Grok, Kimi Code]

[codex-inline, Kilo, Antigravity, Devin, DeepSeek Harness]

Do the research in the main session directly and write findings into `{TASK_DIR}/research/`. Inline is the default Codex mode.

[/codex-inline, Kilo, Antigravity, Devin, DeepSeek Harness]

**Research artifact conventions**:
- One file per research topic (e.g. `research/auth-library-comparison.md`)
- Record third-party library usage examples, API references, version constraints in files
- Note relevant spec file paths you discovered for later reference

Brainstorm and research can interleave freely — pause to research a technical question, then return to talk with the user.

**Key principle**: Research output must be written to files, not left only in the chat. Conversations get compacted; files don't.

#### 1.3 Configure context `[optional · once]`

[Claude Code, Cursor, OpenCode, codex-sub-agent, Kiro, Gemini, Qoder, CodeBuddy, Copilot, Droid, Pi, Oh My Pi, ZCode, Snow, Reasonix, Trae, Grok, Kimi Code]

Curate `implement.jsonl` and `check.jsonl` so the Phase 2 sub-agents get the right spec/research context. Create or fill each role’s manifest before dispatching that role. This also works when enabling dispatch after the task was created.

**Location**: `{TASK_DIR}/implement.jsonl` and `{TASK_DIR}/check.jsonl`.

**Format**: one JSON object per line — `{"file": "<path>", "reason": "<why>"}`. Paths are repo-root relative.

**What to put in**:
- **Spec files** — For ContextDB-bound tasks, use the applicable bound ContextDB index and documents. For projects using local specs, use `.bscf/spec/<package>/<layer>/index.md` and its relevant guidelines.
- **Research files** — `{TASK_DIR}/research/*.md` that the sub-agent will need to consult

**What NOT to put in**:
- Code files (`src/**`, `packages/**/*.ts`, etc.) — those are read by the sub-agent during implementation, not pre-registered here
- Files you're about to modify — same reason

**Split between the two files**:
- `implement.jsonl` → specs + research the implement sub-agent needs to write code correctly
- `check.jsonl` → specs for the check sub-agent (quality guidelines, check conventions, same research if needed)

These manifests do not replace `implement.md`. `implement.md` is the human-readable execution plan for a complex task; jsonl files only list context files to inject or load.

**How to discover relevant specs**:

```bash
python3 ./.bscf/scripts/get_context.py --mode packages
```

Lists every package + its spec layers with paths. Pick the entries that match this task's domain.

**How to append entries**:

Either edit the jsonl file directly in your editor, or use:

```bash
python3 ./.bscf/scripts/task.py add-context "$TASK_DIR" implement "<path>" "<reason>"
python3 ./.bscf/scripts/task.py add-context "$TASK_DIR" check "<path>" "<reason>"
```

Remove any legacy `_example` rows when curating a manifest.

Use `task.py validate` to check the manifests you prepare for dispatch. Task activation is independent of this step.

[/Claude Code, Cursor, OpenCode, codex-sub-agent, Kiro, Gemini, Qoder, CodeBuddy, Copilot, Droid, Pi, Oh My Pi, ZCode, Snow, Reasonix, Trae, Grok, Kimi Code]

[codex-inline, Kilo, Antigravity, Devin, DeepSeek Harness]

Skip this step. Context is loaded directly by the `bscf-before-dev` skill in Phase 2.

[/codex-inline, Kilo, Antigravity, Devin, DeepSeek Harness]

#### 1.4 Activate task `[required · once]`

After artifact review, flip the task status to `in_progress`:

```bash
python3 ./.bscf/scripts/task.py start <task-dir>
```

A lightweight task can start with `task.json` and `prd.md`. Review `prd.md`, `design.md`, and `implement.md` before starting a complex task. JSONL manifests are prepared before dispatch when needed.

After this command succeeds, the breadcrumb auto-switches to `[workflow-state:in_progress]`, and the rest of Phase 2 / 3 follows.

If `task.py start` errors with a session-identity message (no context key from hook input, `BSCF_CONTEXT_ID`, or platform-native session env), follow the hint in the error to set up session identity, then retry.

#### 1.5 Completion criteria

| Condition | Required |
|------|:---:|
| `prd.md` exists | ✅ |
| User confirms task should enter implementation | ✅ |
| `task.py start` has been run (status = in_progress) | ✅ |
| `research/` has artifacts (complex tasks) | recommended |
| `design.md` exists (complex tasks) | ✅ |
| `implement.md` exists (complex tasks) | ✅ |

---

## Phase 2: Execute

Goal: turn reviewed planning artifacts into code that passes quality checks.

#### 2.1 Implement `[required · repeatable]`

For ContextDB-bound project implementation or resume, run `bscf context sync --ensure --task <task-dir> --json`.
Stop on failure. Read applicable pinned ContextDB documents from the current `entries[].file` paths in
`bscf context check --task <task-dir> --json` before edits. Match their digests to the latest `contextdb.sync` receipt.

[Claude Code, Cursor, OpenCode, codex-sub-agent, CodeBuddy, Droid, Pi, ZCode, Snow, Oh My Pi]

Spawn the implement sub-agent:

- **Agent type**: `bscf-implement`
- **Task description**: Implement the reviewed task artifacts, consulting materials under `{TASK_DIR}/research/`; finish by running project lint and type-check
- **Dispatch prompt guard**: The prompt MUST start with `Active task: <task path>`, then tell the spawned agent it is already the `bscf-implement` sub-agent and must implement directly, not spawn another `bscf-implement` / `bscf-check`.

The platform hook/plugin auto-handles:
- Reads `implement.jsonl` and injects referenced spec/research files into the agent prompt
- Injects `prd.md`, `design.md` if present, and `implement.md` if present
- For Codex, `SubagentStart` supplies native context injection; the agent profile keeps child-side loading as the fallback

[/Claude Code, Cursor, OpenCode, codex-sub-agent, CodeBuddy, Droid, Pi, ZCode, Snow, Oh My Pi]

[Gemini, Qoder, Copilot, Reasonix, Trae, Grok, Kimi Code]

Spawn the implement sub-agent:

- **Agent type**: `bscf-implement`
- **Task description**: Implement the reviewed task artifacts, consulting materials under `{TASK_DIR}/research/`; finish by running project lint and type-check
- **Dispatch prompt guard**: The prompt MUST start with `Active task: <task path>`, then explicitly say the spawned agent is already `bscf-implement` and must implement directly without spawning another `bscf-implement` / `bscf-check`.

The pull-based sub-agent definition auto-handles the context load requirement:
- Resolves the active task with `task.py current --source`, then reads `prd.md`, `design.md` if present, and `implement.md` if present
- Reads `implement.jsonl` and requires the agent to load each referenced spec/research file before coding

[/Gemini, Qoder, Copilot, Reasonix, Trae, Grok, Kimi Code]

[Kiro]

Spawn the implement sub-agent:

- **Agent type**: `bscf-implement`
- **Task description**: Implement the reviewed task artifacts, consulting materials under `{TASK_DIR}/research/`; finish by running project lint and type-check
- **Dispatch prompt guard**: Tell the spawned agent it is already the `bscf-implement` sub-agent and must implement directly, not spawn another `bscf-implement` / `bscf-check`.

The platform prelude auto-handles the context load requirement:
- Reads `implement.jsonl` and injects referenced spec/research files into the agent prompt
- Injects `prd.md`, `design.md` if present, and `implement.md` if present

[/Kiro]

[codex-inline, Kilo, Antigravity, Devin, DeepSeek Harness]

1. Load the `bscf-before-dev` skill to read project guidelines
2. Read `{TASK_DIR}/prd.md`, then `design.md` if present, then `implement.md` if present
3. Consult materials under `{TASK_DIR}/research/`
4. Implement the code per reviewed artifacts
5. Run project lint and type-check

[/codex-inline, Kilo, Antigravity, Devin, DeepSeek Harness]

#### 2.2 Quality check `[required · repeatable]`

For tasks with a ContextDB binding, follow the `bscf-check` skill even on a short review request.
Run `bscf context sync --ensure --task <task-dir> --json` first. Stop on failure.
Read the pinned policies from the current `entries[].file` paths in
`bscf context check --task <task-dir> --json`. Match their digests to the latest `contextdb.sync` receipt.
Use the current `bscf check --json` binding and write an external result file in the
form `{"binding": <current binding>, "results": {"<rule-id>": {"status": "passed|failed|unknown", "reason": "<actual review>"}}}`.
The template must not pre-fill `passed`. Submit a judgment for every AI or built-in
rule, including a reason and any finding IDs from the check output, then run
`bscf evaluate --ai-result <file> --json`. Missing files, unreadable files, invalid
JSON, stale bindings, missing rules and missing reasons are separate recovery cases.
If the check is still current, adding the result file does not rerun project checks.
When code, policy or check inputs change, run `bscf check` again before evaluating.

[Claude Code, Cursor, OpenCode, codex-sub-agent, Kiro, Gemini, Qoder, CodeBuddy, Copilot, Droid, Pi, Oh My Pi, ZCode, Snow, Reasonix, Trae, Grok, Kimi Code]

Spawn the check sub-agent:

- **Agent type**: `bscf-check`
- **Task description**: Review all code changes against specs and task artifacts; fix any findings directly; ensure lint and type-check pass
- **Dispatch prompt guard**: The prompt MUST start with `Active task: <task path>`, then tell the spawned agent it is already the `bscf-check` sub-agent and must review/fix directly, not spawn another `bscf-check` / `bscf-implement`.

The check agent's job:
- Review code changes against specs
- Review code changes against `prd.md`, `design.md` if present, and `implement.md` if present
- Auto-fix issues it finds
- Run lint and typecheck to verify

[/Claude Code, Cursor, OpenCode, codex-sub-agent, Kiro, Gemini, Qoder, CodeBuddy, Copilot, Droid, Pi, Oh My Pi, ZCode, Snow, Reasonix, Trae, Grok, Kimi Code]

[codex-inline, Kilo, Antigravity, Devin, DeepSeek Harness]

Load the `bscf-check` skill and verify the code per its guidance:
- Spec compliance
- lint / type-check / tests
- Cross-layer consistency (when changes span layers)

If issues are found → fix → re-check, until green.

[/codex-inline, Kilo, Antigravity, Devin, DeepSeek Harness]

**Final pass (before Phase 3.4 commit)**: the last 2.2 of a task must run full-scope, not just on the latest implement chunk. List all affected packages with `python3 ./.bscf/scripts/get_context.py --mode packages`, then load the applicable quality rules from the bound ContextDB documents for ContextDB-bound tasks, or from the local spec index for projects using local specs. This catches cross-layer / multi-package issues a mid-iteration local 2.2 cannot.

**Optional review report**

人工复核报告只保存在任务的 `validation/code-review/` 目录，不参与最终门禁。
需要报告时，先冻结输入，再写入 report.md 和报告元数据。报告工具不会改写
`evidence.json`，也不会调用 CLI verify。

```bash
python3 ./.bscf/scripts/review_evidence.py capture --task "<task-path>" --run "<unique-id>" --gate "<project-relative-rule>"
```

When the task declares `repositories[]`, capture expands that list and snapshots
each real Git repository. Repeat `--repo "<repo-path>" "<base-commit>"` only when
you need to override the task scope. The Workspace root may be a non-Git
aggregate directory and is never used as a code snapshot source. Repeat `--gate`
for each applicable rule file. The capture includes the task artifacts, workflow,
configuration, and per-repository snapshots.
Each capture covers the Git-visible changes across the repository, including
changes already committed since the base. Other concurrent changes in these
repositories can invalidate the capture.

Write the report into
`<task-path>/validation/code-review/<unique-id>/report.md` with the reviewed
scope, findings, test commands, results, and outstanding gaps. Use the observed
status, scope, and counts when recording. For a full pass with zero gaps, run:

```bash
python3 ./.bscf/scripts/review_evidence.py record --task "<task-path>" --run "<unique-id>" --status passed --scope full --blocking-issues 0 --validation-gaps 0
```

Blocked and read-only runs may be recorded without a capture if collection was
unavailable. Create their run directory and report first. The result updates
`latest.json` only after the run result has been written. Keep older reports
as history.

The mandatory delivery chain is:

```bash
bscf check --task "<task-path>"
bscf evaluate --task "<task-path>" --ai-result "<review-result-file>" --json
bscf verify --task "<task-path>" --acceptance "<task-path>/acceptance.json" --json
```

Tasks created by the current task factory carry `meta.acceptance_version=2`.
Their acceptance items must include `expected`, `actual`, `evidence`, `conclusion`,
and `source`. Automated items also include the current `run` and `checks` entries
that point to successful qualified tests or trusted test plugins in this check
evidence. Manual items include the observed operation and result. A conflict or
unverified conclusion blocks verification. Tasks without the marker keep the
legacy format and receive a reminder to add behavior evidence.

The Python report verifier only checks report files:

```bash
python3 ./.bscf/scripts/review_evidence.py verify --task "<task-path>" --repo "<repo-path>"
```

Repeat `--repo` for all relevant repositories. A failed report check does not
replace the CLI verification result. Rerun `bscf verify` on resume and before
handoff. Any verification failure returns to 2.2.

#### 2.3 Rollback `[on demand]`

- `check` reveals a prd defect → return to Phase 1, fix `prd.md`, then redo 2.1
- Implementation went wrong → revert code, redo 2.1
- Need more research → research (same as Phase 1.2), write findings into `research/`

---

## Phase 3: Finish

Goal: ensure code quality, capture lessons, record the work.

#### 3.2 Debug retrospective `[on demand]`

If this task involved repeated debugging (the same issue was fixed multiple times), load the `bscf-break-loop` skill to:
- Classify the root cause
- Explain why earlier fixes failed
- Propose prevention

The goal is to capture debugging lessons so the same class of issue doesn't recur.

#### 3.3 Spec update `[required · once]`

After the final full-scope `bscf verify` passes, proactively load `bscf-update-spec` and assess whether this task produced a reusable convention, contract, pitfall, or technical decision. Include the conclusion in the same reply as the final check results.

- If there is nothing to record, say so in one sentence and proceed to Phase 3.4 without asking.
- For a local spec update, name the document, summarize the change, and ask whether to update it now.
- For a ContextDB proposal, save the draft to the handoff note before asking. In the same turn, use the host's interactive question tool when available (for example, `request_user_input_async` in Kettu). Ask “要把这份规范候选提交到 ContextDB 人工审核吗？” and show the target knowledge base, document and proposed change. Offer “送人工审核” and “稍后处理”. Use an explicit text question if the host has no interactive question tool.
- “送人工审核” authorizes the assistant to submit the displayed draft for human review and report its receipt. Follow the ContextDB submission steps in `bscf-update-spec`. A material change to the draft or destination requires a new decision. If the user defers, declines, or dismisses the prompt, keep the draft locally and proceed to Phase 3.4.

Keep the conclusion in `<task-dir>/validation/code-review/handoff.md` for another session to resume. Record the verification `input_digest`, the rationale or draft and its destination, the user's decision, and the next action. For a ContextDB submission, also record the submission result and any review ID and status. A confirmed submission awaiting human review can proceed to Phase 3.4. If submission cannot be verified or a review-only route is unavailable, record the reason, keep the draft locally, and proceed to the code handoff. This note is for conversation handoff only and does not replace `evidence.json` or change task status.

#### 3.4 Commit changes `[required · once]`

Resolve the Phase 3.3 decision before finalizing the commit handoff. Reuse a recorded decision if the relevant task scope and spec findings still apply. Return to Phase 3.3 if a later change affects that decision.

Before the manual commit handoff, apply the review-evidence checks in Phase 2.2.
Recheck the current code and rules after spec updates. Missing or stale evidence
returns to Phase 2.2.

1. Inspect `git status --short`, `git diff`, and `git diff --cached`. Identify the
   current task's changes and preserve unrelated work.
2. Give the user the proposed commit groups, affected paths, suggested titles,
   actual verification results, the spec review conclusion, and any remaining
   blockers. Use the project's commit conventions. In the same handoff note,
   record the task-owned repositories, branches and paths for later commit
   confirmation. Refresh the verification input digest if it changed.
3. The user stages and commits after reviewing the handoff. Archive and journal
   files are handled separately during finish-work, which uses `--no-commit`.

#### 3.5 Wrap-up reminder

When the user reports a commit or a later conversation resumes this task, read the handoff note and inspect Git status, history and commit diffs for the recorded repositories and paths. Confirm the task changes are covered by the commits and no task-owned changes remain uncommitted. Unrelated work or a changed `HEAD` alone does not establish that the task was committed.

Surface only the next pending action. An unresolved spec proposal returns to Phase 3.3, and outstanding task changes stay at the Phase 3.4 commit handoff. Apply the existing CLI verification rules on resume. If evidence needs refreshing after a commit, reuse the recorded spec decision if the relevant findings still apply. Once verification passes and the task commits are confirmed, prompt the user to run `bscf-finish-work` to archive the task and write the journal. Wait for their request to run it.

---

## Customizing BSCF (for forks)

This section is for developers who want to modify the BSCF workflow itself. All customization is done by editing this file; the scripts are parsers only.

### Changing what a step means

Edit the corresponding step's walkthrough body in the Phase 1 / 2 / 3 sections above. Critical invariants:
- No active task defaults to direct execution for bounded work. Explicit requests and clearly large or high-risk changes may enter the task-creation flow after the scope is understood.
- Planning must distinguish lightweight PRD-only tasks from complex tasks that require `prd.md`, `design.md`, and `implement.md` before start.
- Every required execution path must keep the Phase 3.4 commit reminder reachable before `/bscf:finish-work`.

All tag blocks live in the `## Phase Index` section above, immediately after each phase summary:

| Scope | Corresponding tag |
|---|---|
| No active task (before Phase 1) | `[workflow-state:no_task]` (after the Phase Index ASCII art) |
| Active task record unreadable | `[workflow-state:task_error]` (repair the existing task before continuing) |
| All of Phase 1 (task created → ready for implementation) | `[workflow-state:planning]` (after Phase 1 summary) |
| Codex inline Phase 1 | `[workflow-state:planning-inline]` |
| Phase 2 + Phase 3.2–3.4 (implementation + check + wrap-up) | `[workflow-state:in_progress]` (after Phase 2 summary) |
| Codex inline Phase 2 + Phase 3.2–3.4 | `[workflow-state:in_progress-inline]` |
| After Phase 3.5 (archived) | `[workflow-state:completed]` (after Phase 3 summary; **currently DEAD**) |

### Changing the per-turn prompt text

Directly edit the body of the corresponding `[workflow-state:STATUS]` block. After editing, run `bscf update` (if you're a template maintainer) or restart your AI session (if you're customizing your own project) — no script changes required.

### Adding a custom status

Add a new block:

```
[workflow-state:my-status]
your per-turn prompt text
[/workflow-state:my-status]
```

Constraints:
- STATUS charset: `[A-Za-z0-9_-]+` (underscores and hyphens allowed, e.g. `in-review`, `blocked-by-team`)
- A lifecycle hook must write `task.json.status` to your custom value, otherwise the tag is never read
- Lifecycle hooks live in `task.json.hooks.after_*` and bind to one of `after_create / after_start / after_finish / after_archive`

### Adding a lifecycle hook

Add a `hooks` field to your `task.json`:

```json
{
  "hooks": {
    "after_finish": [
      "your-script-or-command-here"
    ]
  }
}
```

Supported events: `after_create / after_start / after_finish / after_archive`. Note that `after_finish` ≠ a status change (it only clears the active-task pointer); use `after_archive` for "task is done" notifications.

### Full contract

For the workflow state machine's runtime contract, the locations of all status writers, pseudo-statuses (`no_task` / `stale_<source_type>`), the hook reachability matrix, and other deep details, see:

- `.bscf/spec/cli/backend/workflow-state-contract.md` — runtime contract + writer table + test invariants
- `.bscf/scripts/inject-workflow-state.py` — actual parser (reads workflow.md only, no embedded text)

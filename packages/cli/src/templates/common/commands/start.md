# Start Session

Initialize a BSCF-managed development session. This platform has no session-start hook, so manually load the equivalent compact context by following these steps.

---

## Step 1: Current state
Identity, git status, current task, active tasks, journal location.

```bash
{{PYTHON_CMD}} ./.bscf/scripts/get_context.py
```

If this output includes a line beginning `BSCF update available:`, copy the full line verbatim when summarizing session context. Do not shorten operational command hints.

## Step 2: Workflow overview
Compact Phase Index, request triage rules, planning artifact contract, and the step-detail command.

```bash
{{PYTHON_CMD}} ./.bscf/scripts/get_context.py --mode phase
```

Full guide in `.bscf/workflow.md` (read on demand).

## Step 3: Guideline indexes
Discover packages + spec layers, then read each relevant index file.

```bash
{{PYTHON_CMD}} ./.bscf/scripts/get_context.py --mode packages
```

Use these local indexes for projects that use local specs. For tasks with a ContextDB binding, use the bound ContextDB index and skip the local spec reads.

## Step 4: Decide next action
From Step 1 you know the current task and status. Check the task directory:

- **Active task status `planning` + no `prd.md`** → Phase 1.1. Load the `bscf-brainstorm` skill.
- **Active task status `planning` + `prd.md` exists** → stay in Phase 1. Lightweight tasks can be PRD-only; complex tasks need `design.md` + `implement.md`. Load the relevant Phase 1 step detail before `task.py start`.
- **Active task status `in_progress`** → Before editing, checking or resuming a ContextDB-bound task, run `bscf context sync --ensure --task "<task-path>" --json`. Stop on failure. Use `bscf context check --task "<task-path>" --json` to locate each pinned ContextDB document from the current `entries[].file` paths. Match their digests to the latest `contextdb.sync` receipt. Load step 2.1 for implementation or 2.2 and `bscf-check` for review requests including “开发完成，帮我检查”. If the task already has a full verification result or `validation/code-review/handoff.md`, follow `bscf-continue` to recover its pending action and require current CLI verification.
  ```bash
  # Use 2.2 for review, 2.1 for implementation.
  {{PYTHON_CMD}} ./.bscf/scripts/get_context.py --mode phase --step 2.2 --platform {{CLI_FLAG}}
  ```
- **No active task** → proceed directly with ordinary bounded requests. Create a BSCF task for an explicit request, or offer one non-blocking recommendation after a clearly large or high-risk scope is understood.

---

## Skill routing (quick reference)

| User intent | Skill |
|---|---|
| New feature / unclear requirements | `bscf-brainstorm` |
| About to write code | `bscf-before-dev` |
| Done coding / quality check | `bscf-check` |
| Stuck / fixed same bug multiple times | `bscf-break-loop` |
| Learned something worth capturing | `bscf-update-spec` |

Codex defaults to inline. The main session uses the skills above and can start a lightweight task with `task.json` and `prd.md`. Native sub-agent dispatch is available with explicit `codex.dispatch_mode: auto` when project rules allow it. Prepare JSONL context only for delegation.

Full rules + anti-rationalization table in `.bscf/workflow.md`.

# Continue Current Task

Resume work on the current task — pick up at the right phase/step in `.bscf/workflow.md`.

---

## Step 1: Load Current Context

```bash
{{PYTHON_CMD}} ./.bscf/scripts/get_context.py
```

Confirms: current task, git state, recent commits.
If the user explicitly names a task to resume, use that task's artifacts and verification evidence. If no task is selected or named, leave other sessions' tasks alone.

When the project has a ContextDB binding, run
`bscf context sync --ensure --task "<task-path>" --json` before editing or reusing evidence.
Read the bound policy documents from the current `entries[].file` paths in
`bscf context check --task "<task-path>" --json`. Match their digests to the
latest `contextdb.sync` receipt. Use the applicable frontend or backend index
from the bound ContextDB cache. Resolve synchronization failures before implementation.

## Step 2: Load the Phase Index

```bash
{{PYTHON_CMD}} ./.bscf/scripts/get_context.py --mode phase
```

Shows the Phase Index (Plan / Execute / Finish) with routing + skill mapping.

## Step 3: Decide Where You Are

`get_context.py` shows the active task's `status` field. Route by `status` + artifact presence. This command replaces the user needing to remember the BSCF flow; it does not itself approve implementation.

- `status=planning` + no `prd.md` → **1.1** (load `bscf-brainstorm`)
- `status=planning` + `prd.md` only → decide whether the task is lightweight or complex. Lightweight can move to **1.4** review; complex returns to **1.1** to add `design.md` + `implement.md`.
- `status=planning` + required artifacts complete → **1.4** (ask for start review; only run `task.py start` after user confirms)
- When delegating implementation or checks, use **1.3** to prepare the role’s JSONL context before dispatch.
- `status=in_progress` + implementation not started → **2.1**
- `status=in_progress` + implementation done, not yet checked → **2.2**
- `status=in_progress` + recorded full check → read `<task-dir>/validation/code-review/handoff.md` if present. After confirming verification, follow **3.3** for a missing or pending spec decision, **3.4** for task changes still awaiting commit, or **3.5** once the task commits are confirmed. Surface the next pending action in this reply.
- `status=completed` (rare; usually archived immediately) → archive flow

A ContextDB draft already submitted for human review has a recorded review ID. Reuse it on resume and continue the code handoff. If a previous submission result is uncertain, reconcile it before any retry. Offer a deferred draft for submission again only if the user brings it back into scope.

For a ContextDB-bound task, only a successful
`bscf verify --task "<task-path>" --acceptance "<task-path>/acceptance.json" --json`
allows reuse and handoff. A Python report alone cannot authorize handoff.
Return to **2.2** on any failure, including missing or incomplete acceptance IDs.
Optional Python reports can be checked with
`{{PYTHON_CMD}} ./.bscf/scripts/review_evidence.py verify --task "<task-path>" --repo "<repo-path>"`.
Repeat `--repo` for each affected repository. A report result does not replace
the CLI verification result.

Phase rules (full detail in `.bscf/workflow.md`):

1. Run steps **in order** within a phase — `[required]` steps must not be skipped
2. `[once]` steps are already done if the required output exists. `prd.md` alone can be enough only for lightweight tasks; complex tasks also need `design.md` and `implement.md`.
3. You may go back to an earlier phase if discoveries require it

## Step 4: Load the Specific Step

Once you know which step to resume at:

```bash
{{PYTHON_CMD}} ./.bscf/scripts/get_context.py --mode phase --step <X.X> --platform {{CLI_FLAG}}
```

Follow the loaded instructions. After each `[required]` step completes, move to the next.

---

## Reference

Full workflow and detailed phase steps live in `.bscf/workflow.md`. This command is only an entry point — the canonical guidance is there.

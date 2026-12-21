# Continue Current Task

Resume work on the current task — pick up at the right phase/step in `.bscf/workflow.md`.

---

## Step 1: Load Current Context

```bash
{{PYTHON_CMD}} ./.bscf/scripts/get_context.py
```

Confirms: current task, git state, recent commits.

When resuming implementation in `baisui-supply-ams`, `supply_mall_server`, or `supply_merchant_server`, run
`bscf context sync --ensure --task "<task-path>" --json` before editing or reusing evidence.
Read the bound policy documents from the current `entries[].file` paths in
`bscf context check --task "<task-path>" --json`. Match their digests to the
latest `contextdb.sync` receipt. Use the applicable frontend or backend index
from the bound `gyl-specs` cache. Resolve synchronization failures before implementation.

## Step 2: Load the Phase Index

```bash
{{PYTHON_CMD}} ./.bscf/scripts/get_context.py --mode phase
```

Shows the Phase Index (Plan / Execute / Finish) with routing + skill mapping.

## Step 3: Decide Where You Are

`get_context.py` shows the active task's `status` field. Route by `status` + artifact presence. This command replaces the user needing to remember the BSCF flow; it does not itself approve implementation.

- `status=planning` + no `prd.md` → **1.1** (load `bscf-brainstorm`)
- `status=planning` + `prd.md` only → decide whether the task is lightweight or complex. Lightweight can move to **1.4** review; complex returns to **1.1** to add `design.md` + `implement.md`.
- `status=planning` + complex artifacts complete + sub-agent jsonl not curated (empty, or only a legacy `_example` placeholder row) → **1.3**
- `status=planning` + required artifacts complete + required jsonl curated or inline mode → **1.4** (ask for start review; only run `task.py start` after user confirms)
- `status=in_progress` + implementation not started → **2.1**
- `status=in_progress` + implementation done, not yet checked → **2.2**
- `status=in_progress` + recorded full check still current → **3.3** (spec update) → **3.4** (manual commit handoff)
- `status=completed` (rare; usually archived immediately) → archive flow

For a supply-chain frontend or backend task, only a successful
`bscf verify --task "<task-path>" --acceptance "<task-path>/acceptance.json" --json`
allows reuse and handoff. A Python report alone cannot authorize handoff.
Return to **2.2** on any failure, including missing or incomplete acceptance IDs.
For other projects using standalone Python reviews, list the current task's repositories and run
`{{PYTHON_CMD}} ./.bscf/scripts/review_evidence.py verify --task "<task-path>" --repo "<repo-path>"`.
Repeat `--repo` for each affected repository. A missing, older-format,
incremental, blocked, read-only, or stale result returns to **2.2**. Reconfirm
task ownership and scope even when evidence is current.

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

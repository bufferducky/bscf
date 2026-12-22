# Code Quality Check

Verify task-owned changes against the requirements, project rules, and applicable tests.

---

## Step 1: Identify What Changed

```bash
{{PYTHON_CMD}} ./.bscf/scripts/task.py current --source
git diff --name-only HEAD
git status
```

Use the current task or the one explicitly assigned. Confirm the base commit
and relevant repositories, including related task commits, staged and unstaged
changes, and new files. Preserve other work and honor read-only requests.

## Step 2: Read Task Artifacts and Applicable Specs

For work with a ContextDB binding, including short requests such as “开发完成，帮我检查”,
run `bscf context sync --ensure --task "<task-path>" --json`. Stop if it fails.
Run `bscf context check --task "<task-path>" --json` and read the relevant
pinned ContextDB documents from the current `entries[].file` paths before
reviewing the diff. Match their digests to the latest `contextdb.sync` receipt.
Use only the bound ContextDB documents as development standards for ContextDB-bound tasks.
Load the applicable frontend or backend index, or both for mixed tasks.

Read the current task artifacts in order:

- `prd.md`
- `design.md` if present
- `implement.md` if present

```bash
python3 ./.bscf/scripts/get_context.py --mode packages
```

For projects using local specs, read the spec index for each changed package/layer and follow its **Quality Check** section:

```bash
cat .bscf/spec/<package>/<layer>/index.md
```

Read the specific guideline files referenced — the index is a pointer, not the goal.

## Step 3: Run Project Checks

For ContextDB-bound tasks, review each pinned ContextDB rule against the task baseline
in the applicable repositories, including new files. For frontend rules, use
the six published frontend guidelines. For backend rules, inspect changed
model fields and complex business methods, and trace sensitive data flows
for the logging rule.
Include those judgments under the same rule IDs in the AI result file
(status, findings with file and line, reason). Keep credentials out of findings.

Use the explicit BSCF check entry to run the project's lint, type-check, test,
and trusted plugin checks. Each command is passed as a JSON argv array so the
same execution result can be reused by review and verify without running it a
second time.

```bash
bscf check --task <task-dir> --json --command '["pnpm","lint"]' \
  --command '["pnpm","typecheck"]' --command '["pnpm","test"]'
```

For ContextDB-bound tasks, use the exact `binding` returned by this `check --json`.
Write `{"binding": <binding>, "results": {"<rule-id>": {"status": "passed", "reason": "<review evidence>"}}}`
with actual judgments for every policy rule. Always include `backend-logging-secrets`
when required, even after a clean scan. Missing or skipped judgments block delivery.
Never relabel an old result with a new binding.

For ContextDB-bound tasks, run `bscf evaluate --task <task-dir> --ai-result <file> --json` with that file
outside the repositories. Report all blocking rules. After fixes, rerun checks
and evaluation before full review and verification.

Fix confirmed problems within the task's scope when editing is authorized.
Review and verify consume `evidence.json`; they do not execute these checks.

For the final task review, capture evidence **before** running the final
checks. See the **Review evidence** section in
`.bscf/workflow.md`. If repairs change the evidence, capture a new run and
repeat the applicable checks. For a delegated check, the main session owns
the final report and record.

## Step 4: Review Against Checklist

### Code Quality

- [ ] Linter passes?
- [ ] Type checker passes (if applicable)?
- [ ] Tests pass?
- [ ] No debug logging left in?
- [ ] No suppressed warnings or type-safety bypasses?

### Test Coverage

- [ ] New function → unit test added?
- [ ] Bug fix → regression test added?
- [ ] Changed behavior → existing tests updated?

### Spec Sync

- [ ] Does the authoritative spec need an update? For ContextDB-bound tasks, propose the change in the bound ContextDB.

> "If I fixed a bug or discovered something non-obvious, should I document it so future me won't hit the same issue?" → If YES, update the relevant spec doc.

### Scope Discipline

- [ ] Any tidying of code the task did not require?
- [ ] Any abstraction, config or extension point added for a case that does not exist yet?
- [ ] Any speculative fallback for a state that cannot occur?
- [ ] Any file changed that the acceptance criteria do not mention?
- [ ] Any workaround added at the caller instead of a fix where the behavior actually lives?

## Step 5: Cross-Layer Dimensions (if applicable)

Skip this step if your change is confined to a single layer.

### A. Data Flow (changes touch 3+ layers)

- [ ] Read flow traces correctly: Storage → Service → API → UI
- [ ] Write flow traces correctly: UI → API → Service → Storage
- [ ] Types/schemas correctly passed between layers?
- [ ] Errors properly propagated to caller?

### B. Code Reuse (modifying constants, creating utilities)

- [ ] Searched for existing similar code before creating new?
  ```bash
  grep -r "pattern" src/
  ```
- [ ] If the same value repeats, does it represent one stable concept whose callers must change together? Extract only then — two literals that merely happen to match today should stay separate.
- [ ] After batch modification, all occurrences updated?

### C. Import/Dependency (creating new files)

- [ ] Correct import paths (relative vs absolute)?
- [ ] No circular dependencies?

### D. Same-Layer Consistency

- [ ] Other places using the same concept are consistent?

---

## Step 6: Report and Fix

Report every violation you find. Then:

- Mechanical and local (lint nit, missing type, wrong import, dead branch, failing assertion) → fix in place, then re-run project checks.
- Design or judgment (naming a shared concept, moving a module boundary, changing a public interface, reassigning where behavior lives) → record the evidence and your recommendation, and stop. Do not rewrite it silently.

If a fix would touch files outside the current task's scope, say so and stop instead of widening the change.

## Step 7: Record the Review

For ContextDB-bound tasks, record the actual review with `bscf review --task <task-dir> --status passed --scope full --report <report>`
only after evaluation passes. Use `--status blocked` for failed or read-only reviews.
Map every approved ID exactly once in `<task-dir>/acceptance.json` as `{"items":[{"id":"AC01","status":"passed","evidence":"..."}]}`.
Run `bscf verify --task <task-dir> --acceptance <task-dir>/acceptance.json --json`.
Only a full CLI pass authorizes handoff. Python captures and reports are supplemental.

For standalone Python reviews, save the task-local report with the inspected scope, findings, commands,
results, and validation gaps. Record its status and scope using
`review_evidence.py`. A full pass requires the final checks to pass and no
open blockers or required validation gaps. Record blocked or read-only checks
with their actual outcome so an older pass is not reused.

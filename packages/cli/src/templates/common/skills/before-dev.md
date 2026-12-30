Read the relevant development guidelines before starting your task.

同步会核对云端版本。若返回 `offline_reuse: true`，仅使用通过本地校验的正文开发，联网后重新验证。旧回执只用于核对摘要，请通过当前 `entries[].file` 定位文件。适用规则更新后须复查并重新生成检查和评估证据。

For work with a ContextDB binding, run `bscf context sync --ensure --task "<task-path>" --json`
before implementation or resume. Stop on failure. Then run `bscf context check --task
"<task-path>" --json`. The check must be `current`, and its pinned entries must match
the latest successful `contextdb.sync` receipt. Validate every pinned cache entry,
then read the applicable guideline documents from their `entries[].file` paths.
The cache directory is not scanned as an unbounded source, and `bscf.kind: policy`
documents are only the machine-enforced policy subset. Ordinary ContextDB guideline
documents remain required development material when they apply to the task.

For a ContextDB-bound task, the bound ContextDB is the only source of team
development rules. Do not treat a missing `.bscf/spec` directory or a
`Spec: not configured` package line as evidence that the project has no rules.

Execute these steps:

1. **Read current task artifacts**:
   - `prd.md` for requirements and acceptance criteria
   - `design.md` if present for technical design
   - `implement.md` if present for execution order and validation plan

For ContextDB-bound tasks, apply the appropriate project index and referenced
documents from the task's pinned ContextDB cache. Load only the documents that
match the affected package and work type, while keeping the full pin set covered
by the cache check. Skip steps 2–6, which apply to projects using local specs.

2. **Discover packages and their spec layers**:
   ```bash
   python3 ./.bscf/scripts/get_context.py --mode packages
   ```

3. **Identify which specs apply** to your task based on:
   - Which package you're modifying (e.g., `cli/`, `docs-site/`)
   - What type of work (backend, frontend, unit-test, docs, etc.)
   - Any spec/research paths referenced by the task artifacts

4. **Read the spec index** for each relevant module:
   ```bash
   cat .bscf/spec/<package>/<layer>/index.md
   ```
   Follow the **"Pre-Development Checklist"** section in the index.

5. **Read the specific guideline files** listed in the Pre-Development Checklist that are relevant to your task. The index is NOT the goal — it points you to the actual guideline files (e.g., `error-handling.md`, `conventions.md`, `mock-strategies.md`). Read those files to understand the coding standards and patterns.

6. **Always read shared guides**:
   ```bash
   cat .bscf/spec/guides/index.md
   ```

7. **For a non-trivial task, state the change boundary before writing code.** Non-trivial means it touches more than one file, crosses a layer, changes a public interface, or edits code you did not just write. Write down:
   - the smallest behavior gap between what happens now and what should happen
   - where that behavior actually lives (not where it is easiest to intercept)
   - which files you expect to change, and why each one is necessary
   - what you are explicitly not doing in this task
   - if a local refactor is needed, how you will show it did not change behavior

   A small, well-scoped change does not need this — do it directly.

   If the real scope turns out to be clearly larger than this, say so and why before continuing. Do not widen the change on your own.

8. Understand the coding standards and patterns you need to follow, then proceed with your development plan.

This step is **mandatory** before writing any code.

<!-- BSCF:COPILOT-GUIDANCE:START -->
# BSCF Review Guidance

When reviewing a BSCF-enabled repository:

- Treat BSCF-generated runtime and platform payloads as copied integration files in consumer repositories. Examples include `.bscf/scripts/**`, `.bscf/agents/**`, `.bscf/workflow.md`, and platform BSCF files under `.agents/**`, `.claude/**`, `.codex/**`, `.cursor/**`, `.gemini/**`, `.github/**`, `.opencode/**`, `.qoder/**`, `.codebuddy/**`, `.factory/**`, `.pi/**`, `.reasonix/**`, `.trae/**`, and `.zcode/**`.
- Do not leave line-by-line style, wording, or local refactor comments on those copied files unless the PR explicitly changes BSCF integration, the copied file is the primary subject, it leaks secrets, it has syntax or wiring breakage, or it contradicts the PR goal.
- If a BSCF-generated file needs a behavior change, leave one handoff comment asking for an upstream BSCF fix. Include the affected path, expected behavior, observed evidence or reproduction steps, and why the fix belongs upstream.
- Continue reviewing repo-owned `.bscf/spec/**`, `.bscf/tasks/**`, application code, migrations, tests, docs, and non-BSCF scripts normally.
- Group duplicate root-cause findings into one comment and point to a deterministic local check when one already covers the issue class.
<!-- BSCF:COPILOT-GUIDANCE:END -->

/**
 * Kimi Code template module.
 *
 * Kimi Code is a class-2 pull-based platform:
 * - Workflow/bundled skills go to the shared `.agents/skills/` root via the
 *   neutral resolver (byte-identical to Codex/Gemini/Pi writes).
 * - User-invocable entry points (`bscf-start` / `bscf-continue` /
 *   `bscf-finish-work`, invoked as `/skill:bscf-<name>`) and the BSCF
 *   agent prompts live under `.kimi-code/skills/<name>/SKILL.md`.
 * - The same agent prompts are also installed as project-level custom
 *   sub-agent definitions under `.kimi-code/agents/<name>.md`.
 *
 * Kimi has no project-level hooks/settings file BSCF may write, so no
 * hooks or settings are shipped; bscf-implement / bscf-check get the
 * pull-based prelude, bscf-research stays standalone.
 */

import { createTemplateReader, type AgentTemplate } from "../template-utils.js";

const { listMdAgents } = createTemplateReader(import.meta.url);

/** BSCF agent prompts (bscf-implement, bscf-check, bscf-research), installed as Kimi skills. */
export function getAllAgents(): AgentTemplate[] {
  return listMdAgents();
}

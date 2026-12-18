import { AI_TOOLS } from "../types/ai-tools.js";
import { collectBothTemplates } from "./shared.js";

/**
 * The Antigravity file set — written at init and diffed by `bscf update`.
 * - workflows/ — start + finish-work as slash commands
 * - skills/bscf-{name}/SKILL.md — auto-triggered skills from `common/skills/`
 */
export function collectAntigravityTemplates(): Map<string, string> {
  return collectBothTemplates(
    AI_TOOLS.antigravity.templateContext,
    (n) => `.agent/workflows/${n}.md`,
    ".agent/skills",
  );
}

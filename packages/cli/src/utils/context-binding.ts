import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";

export const DEFAULT_CONTEXTDB_KNOWLEDGE_BASE = "gyl-specs";
export const DEFAULT_CONTEXTDB_POLICY_BUNDLE = "supply-backend";

export interface ContextBinding {
  knowledge_base: string;
  policy_bundle?: string;
}

export interface ContextRequirement {
  enabled: boolean;
  binding: ContextBinding | null;
}

/**
 * Add or replace the project-level ContextDB binding without disturbing the
 * rest of config.yaml. The caller has already chosen the source explicitly or
 * through the init prompt, so this helper only persists that decision.
 */
export function writeProjectContextBinding(
  root: string,
  binding: ContextBinding,
): void {
  const file = path.join(root, ".bscf", "config.yaml");
  const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const section = [
    "contextdb:",
    `  knowledge_base: ${binding.knowledge_base}`,
    ...(binding.policy_bundle
      ? [`  policy_bundle: ${binding.policy_bundle}`]
      : []),
  ].join("\n");
  const activeSection = /^contextdb:\s*\n(?:^[ \t]+[^\n]*\n?)*/mu;
  const content = activeSection.test(existing)
    ? existing.replace(activeSection, `${section}\n`)
    : `${existing.trimEnd()}\n\n${section}\n`;
  writeFileAtomic(file, content);
}

/** Resolve whether the project declares ContextDB and the binding it provides. */
export function resolveContextRequirement(root: string): ContextRequirement {
  const binding = resolveContextBinding(root);
  const projectSection = hasProjectContextDbSection(root);
  const environmentBinding = Boolean(
    normalizeOptional(process.env.BSCF_CONTEXTDB_KB),
  );
  return {
    enabled: projectSection || environmentBinding || Boolean(binding),
    binding,
  };
}

/**
 * Resolve the project-wide ContextDB source. Tasks inherit this binding and do
 * not carry an independent policy configuration.
 */
export function resolveContextBinding(root: string): ContextBinding | null {
  const configured = readProjectContextBinding(root);
  const knowledgeBase =
    configured?.knowledge_base ?? readSingleKnowledgeBaseFromEnv();
  if (!knowledgeBase) return null;
  const policyBundle =
    configured?.policy_bundle ??
    normalizeOptional(process.env.BSCF_CONTEXTDB_POLICY_BUNDLE);
  return {
    knowledge_base: knowledgeBase,
    ...(policyBundle ? { policy_bundle: policyBundle } : {}),
  };
}

export function readProjectContextBinding(root: string): ContextBinding | null {
  const file = path.join(root, ".bscf", "config.yaml");
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, "utf8");
  let inContextDb = false;
  let contextIndent = -1;
  let knowledgeBase: string | undefined;
  let policyBundle: string | undefined;

  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.replace(/\s+#.*$/u, "");
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();
    if (indent === 0) {
      inContextDb = trimmed === "contextdb:";
      contextIndent = inContextDb ? indent : -1;
      continue;
    }
    if (!inContextDb || indent <= contextIndent) {
      inContextDb = false;
      continue;
    }
    const match = /^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*?)\s*$/u.exec(trimmed);
    if (!match) continue;
    const [, key, value] = match;
    const normalized = stripScalar(value);
    if (key === "knowledge_base") knowledgeBase = normalized;
    if (key === "policy_bundle") policyBundle = normalized;
  }

  if (!knowledgeBase && !policyBundle) return null;
  if (!knowledgeBase) {
    throw new Error(
      "ContextDB configuration requires contextdb.knowledge_base",
    );
  }
  return {
    knowledge_base: knowledgeBase,
    ...(policyBundle ? { policy_bundle: policyBundle } : {}),
  };
}

function readSingleKnowledgeBaseFromEnv(): string | undefined {
  const values = (process.env.BSCF_CONTEXTDB_KB ?? "")
    .split(",")
    .map((value) => normalizeOptional(value))
    .filter((value): value is string => Boolean(value));
  if (values.length > 1) {
    throw new Error(
      "ContextDB sync requires one knowledge base. Configure contextdb.knowledge_base.",
    );
  }
  return values[0];
}

function hasProjectContextDbSection(root: string): boolean {
  const file = path.join(root, ".bscf", "config.yaml");
  if (!fs.existsSync(file)) return false;
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/u)
    .some((line) => /^\s*contextdb:\s*(?:#.*)?$/u.test(line));
}

function normalizeOptional(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = stripScalar(value);
  return normalized || undefined;
}

function stripScalar(value: string): string {
  return value.trim().replace(/^['"]|['"]$/gu, "");
}

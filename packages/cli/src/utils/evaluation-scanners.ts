import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  EvaluationResultInput,
  SensitiveFinding,
} from "@baisui/bscf-core/contextdb";

const SOURCE_EXTENSIONS = new Set([
  ".java",
  ".kt",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".py",
  ".sql",
  ".yaml",
  ".yml",
  ".properties",
  ".xml",
  ".json",
]);

interface ChangedFile {
  relative: string;
  content: string;
  baseline: string | null;
}

/**
 * 对规则要求的高确定性风险执行本地只读扫描。扫描只读取当前工作区变更文件，
 * 不执行项目命令，也不把文件内容写入评估结果。
 */
export function runBuiltinEvaluation(
  target: string | { root: string; base: string }[],
  ruleId: string,
): EvaluationResultInput {
  const targets =
    typeof target === "string" ? [{ root: target, base: "" }] : target;
  const files = targets.flatMap(({ root, base }) =>
    readChangedFiles(root, base).map((file) => ({
      ...file,
      relative:
        targets.length > 1
          ? path.basename(root) + "/" + file.relative
          : file.relative,
    })),
  );
  const id = ruleId.toLowerCase();
  const scan =
    id.includes("secret") || id.includes("logging")
      ? scanSensitiveValues(files)
      : id.includes("danger") || id.includes("path")
        ? { findings: scanDangerousPaths(files) }
        : id.includes("format")
          ? { findings: scanFormatting(files) }
          : null;
  if (!scan) {
    return {
      status: "unknown",
      findings: [],
      reason: `no built-in scanner is registered for '${ruleId}'`,
    };
  }
  const findings = scan.findings;
  return {
    status: findings.length === 0 ? "passed" : "failed",
    findings,
    ...("sensitive_findings" in scan && {
      sensitive_findings: scan.sensitive_findings,
    }),
    reason:
      findings.length === 0
        ? "built-in scan passed"
        : "built-in scan found violations",
  };
}

function readChangedFiles(root: string, base: string): ChangedFile[] {
  const tracked = base
    ? git(root, ["diff", "--name-only", "-z", base, "--"]).split("\0")
    : [
        ...git(root, ["diff", "--name-only", "-z"]).split("\0"),
        ...git(root, ["diff", "--cached", "--name-only", "-z"]).split("\0"),
      ];
  const untracked = git(root, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ])
    .split("\0")
    .filter(Boolean);
  const names = [...new Set([...tracked, ...untracked])].filter((relative) => {
    if (!relative || relative.startsWith(".bscf/")) return false;
    return (
      SOURCE_EXTENSIONS.has(path.extname(relative).toLowerCase()) ||
      /(?:^|\/)(?:\.env(?:\.|$)|id_rsa|.*\.pem$|.*\.key$|secrets?\.ya?ml$)/iu.test(
        relative,
      )
    );
  });
  return names.flatMap((relative) => {
    const file = path.join(root, relative);
    if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) return [];
    let baseline: string | null = null;
    if (base) {
      try {
        baseline = git(root, ["show", `${base}:${relative}`]);
      } catch {
        baseline = null;
      }
    }
    return [{ relative, content: fs.readFileSync(file, "utf8"), baseline }];
  });
}

function scanSensitiveValues(files: ChangedFile[]): {
  findings: string[];
  sensitive_findings: SensitiveFinding[];
} {
  const findings: string[] = [];
  const sensitive_findings: SensitiveFinding[] = [];
  const assignment =
    /(?<key>password|passwd|secret|token|access[_-]?token|private[_-]?key)\s*[:=]\s*["'](?<value>[^"']+)["']/iu;
  for (const file of files) {
    const baselineOccurrences = new Map<string, number[]>();
    if (file.baseline !== null) {
      for (const [index, line] of file.baseline.split(/\r?\n/u).entries()) {
        const match = assignment.exec(line);
        if (!match?.groups) continue;
        const signature = sensitiveSignature(
          match.groups.key,
          match.groups.value,
        );
        const lines = baselineOccurrences.get(signature) ?? [];
        lines.push(index + 1);
        baselineOccurrences.set(signature, lines);
      }
    }
    const seenCurrent = new Map<string, number>();
    for (const [index, line] of file.content.split(/\r?\n/u).entries()) {
      if (/^(?:\s*\/\/|\s*#|\s*\*)/u.test(line)) continue;
      const match = assignment.exec(line);
      if (
        match?.groups &&
        !/(redacted|example|placeholder|changeme)/iu.test(line)
      ) {
        const signature = sensitiveSignature(
          match.groups.key,
          match.groups.value,
        );
        const occurrence = seenCurrent.get(signature) ?? 0;
        seenCurrent.set(signature, occurrence + 1);
        const baselineLines = baselineOccurrences.get(signature) ?? [];
        const baselineLine = baselineLines[occurrence] ?? null;
        const classification: SensitiveFinding["classification"] =
          baselineLine === null
            ? file.baseline === null
              ? "unknown"
              : "new"
            : "historical";
        const id = findingId(file.relative, index + 1, signature);
        const sensitiveFinding: SensitiveFinding = {
          id,
          path: file.relative,
          current_line: index + 1,
          baseline_line: baselineLine,
          classification,
          exposure_expanded: classification !== "historical",
        };
        sensitive_findings.push(sensitiveFinding);
        findings.push(
          `${file.relative}:${index + 1} contains a sensitive value (finding ${id}, ${classification})`,
        );
      }
    }
  }
  return { findings, sensitive_findings };
}

function sensitiveSignature(key: string, value: string): string {
  return `${key.toLowerCase()}=${value}`;
}

function findingId(relative: string, line: number, signature: string): string {
  return createHash("sha256")
    .update(`${relative}:${line}:${signature}`)
    .digest("hex")
    .slice(0, 16);
}

function scanDangerousPaths(files: ChangedFile[]): string[] {
  return files
    .filter(({ relative }) =>
      /(?:^|\/)(?:\.env(?:\.|$)|id_rsa|.*\.pem$|.*\.key$|secrets?\.ya?ml$)/iu.test(
        relative,
      ),
    )
    .map(({ relative }) => `${relative} is a dangerous file path`);
}

function scanFormatting(files: ChangedFile[]): string[] {
  const findings: string[] = [];
  for (const file of files) {
    for (const [index, line] of file.content.split(/\r?\n/u).entries()) {
      if (line.length > 140)
        findings.push(`${file.relative}:${index + 1} exceeds 140 columns`);
    }
  }
  return findings;
}

function git(root: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd: root,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    stdio: ["ignore", "pipe", "ignore"],
    encoding: "utf8",
  });
}

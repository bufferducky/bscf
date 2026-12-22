/**
 * Path constants for BSCF workflow structure
 *
 * Change these values to rename directories across the entire project.
 * All paths should be relative to the project root.
 */

// Directory names (can be renamed)
export const DIR_NAMES = {
  /** Root workflow directory */
  WORKFLOW: ".bscf",
  /** Workspace directory (under .bscf/) - developer work areas */
  WORKSPACE: "workspace",
  /** Tasks directory (under .bscf/) - unified task storage */
  TASKS: "tasks",
  /** Archive directory (under tasks/) */
  ARCHIVE: "archive",
  /** Spec/guidelines directory (under .bscf/) */
  SPEC: "spec",
  /** Scripts directory (under .bscf/) */
  SCRIPTS: "scripts",
  /** Channel runtime agent definitions (under .bscf/) */
  AGENTS: "agents",
  /** Task-local ContextDB pin directory */
  KNOWLEDGE_CACHE: "knowledge-cache",
} as const;

// File names
export const FILE_NAMES = {
  /** Root agent instructions file */
  AGENTS: "AGENTS.md",
  /** Developer identity file */
  DEVELOPER: ".developer",
  /** Current task pointer */
  CURRENT_TASK: ".current-task",
  /** Task metadata */
  TASK_JSON: "task.json",
  /** Machine-readable task-side ContextDB state */
  CONTEXT_STATE: "context-state.json",
  /** ContextDB query receipts */
  KNOWLEDGE_RECEIPTS: "knowledge-receipts.json",
  /** Aggregated check, evaluation, and verification evidence */
  EVIDENCE: "evidence.json",
  /** Task-local ContextDB document pins */
  KNOWLEDGE_CACHE_PINS: "pins.json",
  /** Requirements document */
  PRD: "prd.md",
  /** Workflow guide */
  WORKFLOW_GUIDE: "workflow.md",
  /** Journal file prefix */
  JOURNAL_PREFIX: "journal-",
} as const;

// Constructed paths (relative to project root)
export const PATHS = {
  /** .bscf/ */
  WORKFLOW: DIR_NAMES.WORKFLOW,
  /** .bscf/workspace/ */
  WORKSPACE: `${DIR_NAMES.WORKFLOW}/${DIR_NAMES.WORKSPACE}`,
  /** .bscf/tasks/ */
  TASKS: `${DIR_NAMES.WORKFLOW}/${DIR_NAMES.TASKS}`,
  /** .bscf/spec/ */
  SPEC: `${DIR_NAMES.WORKFLOW}/${DIR_NAMES.SPEC}`,
  /** .bscf/scripts/ */
  SCRIPTS: `${DIR_NAMES.WORKFLOW}/${DIR_NAMES.SCRIPTS}`,
  /** .bscf/agents/ */
  AGENTS: `${DIR_NAMES.WORKFLOW}/${DIR_NAMES.AGENTS}`,
  /** .bscf/.developer */
  DEVELOPER_FILE: `${DIR_NAMES.WORKFLOW}/${FILE_NAMES.DEVELOPER}`,
  /** .bscf/.current-task */
  CURRENT_TASK_FILE: `${DIR_NAMES.WORKFLOW}/${FILE_NAMES.CURRENT_TASK}`,
  /** .bscf/workflow.md */
  WORKFLOW_GUIDE_FILE: `${DIR_NAMES.WORKFLOW}/${FILE_NAMES.WORKFLOW_GUIDE}`,
  /** Project-level ContextDB cache */
  CONTEXTDB_CACHE: `${DIR_NAMES.WORKFLOW}/cache/contextdb`,
  /** Project-level ContextDB cache index */
  CONTEXTDB_CACHE_INDEX: `${DIR_NAMES.WORKFLOW}/cache/contextdb/index.json`,
} as const;

/**
 * Get developer's workspace directory path
 * @example getWorkspaceDir("john") => ".bscf/workspace/john"
 */
export function getWorkspaceDir(developer: string): string {
  return `${PATHS.WORKSPACE}/${developer}`;
}

/**
 * Get task directory path
 * @example getTaskDir("01-21-my-task") => ".bscf/tasks/01-21-my-task"
 */
export function getTaskDir(taskName: string): string {
  return `${PATHS.TASKS}/${taskName}`;
}

/**
 * Get archive directory path
 * @example getArchiveDir() => ".bscf/tasks/archive"
 */
export function getArchiveDir(): string {
  return `${PATHS.TASKS}/${DIR_NAMES.ARCHIVE}`;
}

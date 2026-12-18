/**
 * Canonical task.json shape — single source of truth shared by all TS
 * writers. The canonical types and factory now live in the
 * `@baisui/bscf-core` task API; this module re-exports them under
 * the legacy `TaskJson` / `emptyTaskJson` names for CLI call sites.
 *
 * New code should prefer `BscfTaskRecord` / `emptyTaskRecord` from
 * `@baisui/bscf-core/task` directly.
 */

import { emptyTaskRecord, type BscfTaskRecord } from "@baisui/bscf-core/task";

export type TaskJson = BscfTaskRecord;

export const emptyTaskJson = emptyTaskRecord;

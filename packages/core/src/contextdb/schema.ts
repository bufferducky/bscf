/**
 * Versioned, JSON-only contracts shared by ContextDB adapters, task-side
 * state and delivery evidence.
 *
 * The core package owns the shape and validation of these files. It does not
 * know how a CLI displays failures or how a remote ContextDB is queried.
 */

export const CONTEXTDB_SCHEMA_VERSION = 1 as const;

export type ContextDbStage =
  | "planning"
  | "implementation"
  | "review"
  | "verify";
export type ContextDbReceiptStatus = "hit" | "empty" | "error";
export type ContextDbErrorPolicy = "block" | "continue" | "cache_only";
export type ContextDbReceiptErrorKind =
  | "invalid_query"
  | "timeout"
  | "invalid_response"
  | "execution";
export type EvidenceStatus = "pending" | "passed" | "blocked";
export type EvaluationStatus = "passed" | "failed" | "unknown" | "skipped";
export type EvaluationVerifier =
  | "check"
  | "default"
  | "ai"
  | "builtin"
  | "plugin"
  | "manual";
export type EvaluationSummaryStatus = "pending" | "passed" | "blocked";
export type EvidenceCheckKind =
  | "test"
  | "compile"
  | "lint"
  | "typecheck"
  | "other";
export type TestQualification = "qualified" | "not_test" | "unknown";

export interface ContextDbDocumentSource {
  kb_id: string;
  doc_id: string;
  fragment_index: number | null;
  document_summary: string;
  excerpt_summary: string | null;
  cache_file: string | null;
  digest: string;
}

export interface ContextDbReceipt {
  stage: ContextDbStage;
  query: string;
  bases: string[];
  status: ContextDbReceiptStatus;
  time: string;
  on_error: ContextDbErrorPolicy;
  rule_id: string;
  sources: ContextDbDocumentSource[];
  /** Whether the receipt covers the complete configured knowledge base. */
  coverage?: "full" | "selected";
  error_kind?: ContextDbReceiptErrorKind;
}

export interface KnowledgeReceiptsDocument {
  schema_version: typeof CONTEXTDB_SCHEMA_VERSION;
  receipts: ContextDbReceipt[];
}

export interface RepositoryContextState {
  base: string;
  scope: string[];
  fingerprint: string;
  path?: string;
  branch?: string;
  baseline_dirty_fingerprint?: string | null;
  status?: "planned" | "active" | "passed" | "blocked" | "released";
  lock?: {
    owner: string | null;
    lease_until: string | null;
  };
}

export interface PolicyException {
  rule_id: string;
  owner: string;
  expires_at: string;
  reason: string;
}

export interface ContextPolicyState {
  authority: string;
  bundle_digests: Record<string, string>;
  enforcement: Record<string, string>;
  binding?: ContextPolicyBinding;
  rules?: Record<string, ContextPolicyRule>;
  exceptions: PolicyException[];
}

export interface ContextPolicyBinding {
  knowledge_base: string;
  policy_bundle: string;
}

export interface ContextPolicyRule {
  enforcement: "required" | "optional";
  digest: string;
  verifier: EvaluationVerifier;
  on_unknown: "block" | "warn" | "skip";
  plugin_id: string | null;
}

export interface ContextState {
  schema_version: typeof CONTEXTDB_SCHEMA_VERSION;
  task_id: string;
  phase: ContextDbStage;
  repositories: Record<string, RepositoryContextState>;
  policy: ContextPolicyState;
  planning: {
    receipt: string;
    artifact_digest: string;
  };
  review: {
    snapshot: string;
    receipt: string;
  };
  offline: {
    cache_only: boolean;
    reason: string | null;
  };
}

export interface ContextDbDocumentChunk {
  doc_id: string;
  index: number;
  total: number;
  text: string;
  digest: string;
}

export interface ContextDbDocumentPage {
  schema_version: typeof CONTEXTDB_SCHEMA_VERSION;
  doc_id: string;
  page: number;
  page_count: number;
  chunks: ContextDbDocumentChunk[];
}

export interface EvidenceTest {
  id?: string;
  repository?: string;
  kind?: EvidenceCheckKind;
  test_qualification?: TestQualification;
  test_count?: number | null;
  name: string;
  command: string;
  status: EvidenceStatus;
  duration_ms: number | null;
}

export interface EvidencePlugin {
  id: string;
  version: string;
  digest: string;
  status: EvidenceStatus;
  findings: string[];
  kind?: EvidenceCheckKind;
  test_qualification?: TestQualification;
  trusted?: boolean;
}

export interface EvidenceWarning {
  id: string;
  status: "open" | "acknowledged" | "resolved";
  reason: string | null;
}

export interface EvidenceVerification {
  status: EvidenceStatus;
  input_digest: string | null;
  errors: string[];
  warnings: string[];
  recovery: EvidenceVerificationRecovery;
  contextdb?: EvidenceContextDbVerification;
  verified_at: string | null;
}

export interface EvidenceContextDbVerification {
  required: boolean;
  binding: "not_required" | "present" | "missing";
  cache_status: "not_required" | "complete" | "incomplete" | "missing" | "unknown";
  sync: "not_attempted" | "succeeded" | "failed";
  offline_reuse: boolean;
  error: string | null;
}

export interface EvidenceVerificationRecovery {
  attempted: boolean;
  trigger: "context_stale_recovery" | null;
  old_digest: string | null;
  new_digest: string | null;
  old_snapshot_id: string | null;
  new_snapshot_id: string | null;
  result: "not_needed" | "passed" | "failed" | "offline_cache";
  error: string | null;
}

export interface EvaluationRecord {
  rule_id: string;
  enforcement: "required" | "optional";
  on_unknown: "block" | "warn" | "skip";
  verifier: EvaluationVerifier;
  status: EvaluationStatus;
  rule_digest: string;
  policy_digest: string;
  diff_digest: string | null;
  check_input_digest: string | null;
  evidence_digest: string;
  findings: string[];
  reason: string | null;
  recorded_at: string;
}

export interface EvaluationSummary {
  status: EvaluationSummaryStatus;
  input_digest: string;
  records: EvaluationRecord[];
  blocking_rules: string[];
  warning_rules: string[];
  diagnostics?: {
    code: string;
    rule_id?: string;
    message: string;
    blocking: boolean;
  }[];
  recorded_at: string;
}

export interface EvidenceRepository {
  id: string;
  path: string;
  base: string;
  baseline_confirmed: boolean;
}

export interface EvidenceIndex {
  schema_version: typeof CONTEXTDB_SCHEMA_VERSION;
  task_id: string;
  current_run: string | null;
  input_digest: string | null;
  /** Optional diagnostic breakdown. Only input_digest and snapshot decide freshness. */
  input_digests?: Record<string, string>;
  contextdb: {
    receipts_digest: string | null;
    policy_digest: string | null;
    cache_digests: Record<string, string>;
  };
  snapshot: string | null;
  repositories?: EvidenceRepository[];
  tests: EvidenceTest[];
  plugins: EvidencePlugin[];
  warnings: EvidenceWarning[];
  evaluation_status?: EvaluationSummaryStatus | null;
  evaluations?: EvaluationRecord[];
  evaluation_diagnostics?: {
    code: string;
    rule_id?: string;
    message: string;
    blocking: boolean;
  }[];
  verification: EvidenceVerification | null;
}

export interface SchemaResult<T> {
  success: true;
  data: T;
}

export interface SchemaErrorResult {
  success: false;
  error: Error;
}

export interface Schema<T> {
  parse(input: unknown): T;
  safeParse(input: unknown): SchemaResult<T> | SchemaErrorResult;
}

export const knowledgeReceiptsSchema: Schema<KnowledgeReceiptsDocument> =
  createSchema(parseKnowledgeReceipts);

export const contextStateSchema: Schema<ContextState> = createSchema(parseContextState);

export const documentPageSchema: Schema<ContextDbDocumentPage> = createSchema(
  parseDocumentPage,
);

export const evidenceIndexSchema: Schema<EvidenceIndex> = createSchema(
  parseEvidenceIndex,
);

function createSchema<T>(parser: (input: unknown) => T): Schema<T> {
  return {
    parse: parser,
    safeParse(input: unknown): SchemaResult<T> | SchemaErrorResult {
      try {
        return { success: true, data: parser(input) };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error : new Error(String(error)),
        };
      }
    },
  };
}

function parseKnowledgeReceipts(input: unknown): KnowledgeReceiptsDocument {
  const object = requireObject(input, "knowledge receipts");
  requireVersion(object, "knowledge receipts");
  const receipts = requireArray(object.receipts, "knowledge receipts.receipts");
  return {
    schema_version: CONTEXTDB_SCHEMA_VERSION,
    receipts: receipts.map((receipt, index) =>
      parseReceipt(receipt, `knowledge receipts.receipts[${index}]`),
    ),
  };
}

function parseReceipt(input: unknown, label: string): ContextDbReceipt {
  const object = requireObject(input, label);
  const query = requireNonEmptyString(object.query, `${label}.query`);
  const queryWords = query.split(/\s+/u).length;
  if (query.length > 100) {
    throw new Error(`${label}.query must be at most 100 characters`);
  }
  if (queryWords > 5) {
    throw new Error(`${label}.query must contain at most 5 words`);
  }
  const errorKind =
    object.error_kind === null || object.error_kind === undefined
      ? undefined
      : (requireEnum(
          object.error_kind,
          ["invalid_query", "timeout", "invalid_response", "execution"],
          `${label}.error_kind`,
        ) as ContextDbReceiptErrorKind);
  return {
    stage: requireEnum(
      object.stage,
      ["planning", "review", "verify"],
      `${label}.stage`,
    ),
    query,
    bases: requireStringArray(object.bases, `${label}.bases`),
    status: requireEnum(
      object.status,
      ["hit", "empty", "error"],
      `${label}.status`,
    ),
    time: requireNonEmptyString(object.time, `${label}.time`),
    on_error: requireEnum(
      object.on_error,
      ["block", "continue", "cache_only"],
      `${label}.on_error`,
    ),
    rule_id: requireNonEmptyString(object.rule_id, `${label}.rule_id`),
    sources: requireArray(object.sources, `${label}.sources`).map((source, index) =>
      parseDocumentSource(source, `${label}.sources[${index}]`),
    ),
    ...(object.coverage === undefined
      ? {}
      : {
          coverage: requireEnum(
            object.coverage,
            ["full", "selected"],
            `${label}.coverage`,
          ) as "full" | "selected",
        }),
    ...(errorKind === undefined ? {} : { error_kind: errorKind }),
  };
}

function parseDocumentSource(
  input: unknown,
  label: string,
): ContextDbDocumentSource {
  const object = requireObject(input, label);
  return {
    kb_id: requireNonEmptyString(object.kb_id, `${label}.kb_id`),
    doc_id: requireNonEmptyString(object.doc_id, `${label}.doc_id`),
    fragment_index: requireNullableInteger(
      object.fragment_index,
      `${label}.fragment_index`,
    ),
    document_summary: requireNonEmptyString(
      object.document_summary,
      `${label}.document_summary`,
    ),
    excerpt_summary: requireNullableString(
      object.excerpt_summary,
      `${label}.excerpt_summary`,
    ),
    cache_file: requireNullableString(object.cache_file, `${label}.cache_file`),
    digest: requireDigest(object.digest, `${label}.digest`),
  };
}

function parseContextState(input: unknown): ContextState {
  const object = requireObject(input, "context state");
  requireVersion(object, "context state");
  const repositories = requireObject(object.repositories, "context state.repositories");
  const repositoryState: Record<string, RepositoryContextState> = {};
  for (const [name, value] of Object.entries(repositories)) {
    const repository = requireObject(value, `context state.repositories.${name}`);
    const status = repository.status === undefined
      ? undefined
      : requireEnum(
          repository.status,
          ["planned", "active", "passed", "blocked", "released"],
          `context state.repositories.${name}.status`,
        ) as RepositoryContextState["status"];
    const lock = repository.lock === undefined
      ? undefined
      : requireObject(repository.lock, `context state.repositories.${name}.lock`);
    repositoryState[name] = {
      base: requireNonEmptyString(
        repository.base,
        `context state.repositories.${name}.base`,
      ),
      scope: requireStringArray(
        repository.scope,
        `context state.repositories.${name}.scope`,
      ),
      fingerprint: requireDigest(
        repository.fingerprint,
        `context state.repositories.${name}.fingerprint`,
      ),
      ...(repository.path === undefined
        ? {}
        : { path: requireNonEmptyString(repository.path, `context state.repositories.${name}.path`) }),
      ...(repository.branch === undefined
        ? {}
        : { branch: requireNonEmptyString(repository.branch, `context state.repositories.${name}.branch`) }),
      ...(repository.baseline_dirty_fingerprint === undefined
        ? {}
        : {
            baseline_dirty_fingerprint: requireNullableDigest(
              repository.baseline_dirty_fingerprint,
              `context state.repositories.${name}.baseline_dirty_fingerprint`,
            ),
          }),
      ...(status === undefined ? {} : { status }),
      ...(lock === undefined
        ? {}
        : {
            lock: {
              owner: requireNullableString(lock.owner, `context state.repositories.${name}.lock.owner`),
              lease_until: requireNullableString(lock.lease_until, `context state.repositories.${name}.lock.lease_until`),
            },
          }),
    };
  }
  return {
    schema_version: CONTEXTDB_SCHEMA_VERSION,
    task_id: requireNonEmptyString(object.task_id, "context state.task_id"),
    phase: requireEnum(
      object.phase,
      ["planning", "implementation", "review", "verify"],
      "context state.phase",
    ),
    repositories: repositoryState,
    policy: parsePolicyState(object.policy),
    planning: parseDigestPair(object.planning, "context state.planning", "receipt"),
    review: parseReviewState(object.review),
    offline: parseOfflineState(object.offline),
  };
}

function parsePolicyState(input: unknown): ContextPolicyState {
  const object = requireObject(input, "context state.policy");
  const bundleDigests = parseDigestMap(
    object.bundle_digests,
    "context state.policy.bundle_digests",
  );
  const enforcement = parseDigestMap(
    object.enforcement,
    "context state.policy.enforcement",
  );
  const exceptions = requireArray(
    object.exceptions,
    "context state.policy.exceptions",
  ).map((exception, index) => {
    const item = requireObject(
      exception,
      `context state.policy.exceptions[${index}]`,
    );
    return {
      rule_id: requireNonEmptyString(
        item.rule_id,
        `context state.policy.exceptions[${index}].rule_id`,
      ),
      owner: requireNonEmptyString(
        item.owner,
        `context state.policy.exceptions[${index}].owner`,
      ),
      expires_at: requireNonEmptyString(
        item.expires_at,
        `context state.policy.exceptions[${index}].expires_at`,
      ),
      reason: requireNonEmptyString(
        item.reason,
        `context state.policy.exceptions[${index}].reason`,
      ),
    } satisfies PolicyException;
  });
  const rules =
    object.rules === null || object.rules === undefined
      ? undefined
      : parseContextPolicyRules(object.rules);
  const binding =
    object.binding === null || object.binding === undefined
      ? undefined
      : parseContextPolicyBinding(object.binding);
  return {
    authority: requireDigest(object.authority, "context state.policy.authority"),
    bundle_digests: bundleDigests,
    enforcement,
    exceptions,
    ...(binding === undefined ? {} : { binding }),
    ...(rules === undefined ? {} : { rules }),
  };
}

function parseContextPolicyBinding(input: unknown): ContextPolicyBinding {
  const object = requireObject(input, "context state.policy.binding");
  return {
    knowledge_base: requireNonEmptyString(
      object.knowledge_base,
      "context state.policy.binding.knowledge_base",
    ),
    policy_bundle: requireNonEmptyString(
      object.policy_bundle,
      "context state.policy.binding.policy_bundle",
    ),
  };
}

function parseContextPolicyRules(input: unknown): Record<string, ContextPolicyRule> {
  const object = requireObject(input, "context state.policy.rules");
  const rules: Record<string, ContextPolicyRule> = {};
  for (const [id, value] of Object.entries(object)) {
    const rule = requireObject(value, `context state.policy.rules.${id}`);
    rules[id] = {
      enforcement: requireEnum(
        rule.enforcement,
        ["required", "optional"],
        `context state.policy.rules.${id}.enforcement`,
      ),
      digest: requireDigest(rule.digest, `context state.policy.rules.${id}.digest`),
      verifier: requireEnum(
        rule.verifier,
        ["check", "default", "ai", "builtin", "plugin", "manual"],
        `context state.policy.rules.${id}.verifier`,
      ),
      on_unknown: requireEnum(
        rule.on_unknown,
        ["block", "warn", "skip"],
        `context state.policy.rules.${id}.on_unknown`,
      ),
      plugin_id: requireNullableString(
        rule.plugin_id,
        `context state.policy.rules.${id}.plugin_id`,
      ),
    };
  }
  return rules;
}

function parseDigestPair(
  input: unknown,
  label: string,
  firstKey: "receipt",
): { receipt: string; artifact_digest: string } {
  const object = requireObject(input, label);
  return {
    [firstKey]: requireDigest(object[firstKey], `${label}.${firstKey}`),
    artifact_digest: requireDigest(object.artifact_digest, `${label}.artifact_digest`),
  };
}

function parseReviewState(input: unknown): ContextState["review"] {
  const object = requireObject(input, "context state.review");
  return {
    snapshot: requireDigest(object.snapshot, "context state.review.snapshot"),
    receipt: requireDigest(object.receipt, "context state.review.receipt"),
  };
}

function parseOfflineState(input: unknown): ContextState["offline"] {
  const object = requireObject(input, "context state.offline");
  return {
    cache_only: requireBoolean(object.cache_only, "context state.offline.cache_only"),
    reason: requireNullableString(object.reason, "context state.offline.reason"),
  };
}

function parseDocumentPage(input: unknown): ContextDbDocumentPage {
  const object = requireObject(input, "document page");
  requireVersion(object, "document page");
  const docId = requireNonEmptyString(object.doc_id, "document page.doc_id");
  const page = requireNonNegativeInteger(object.page, "document page.page");
  const pageCount = requirePositiveInteger(
    object.page_count,
    "document page.page_count",
  );
  if (page >= pageCount) {
    throw new Error("document page.page must be less than page_count");
  }
  const chunks = requireArray(object.chunks, "document page.chunks").map(
    (chunk, index) => parseDocumentChunk(chunk, `document page.chunks[${index}]`),
  );
  for (let index = 1; index < chunks.length; index += 1) {
    if (chunks[index]?.index !== chunks[index - 1]?.index + 1) {
      throw new Error("document page.chunks must have contiguous indexes");
    }
  }
  if (chunks.some((chunk) => chunk.doc_id !== docId)) {
    throw new Error("document page chunks must use the page doc_id");
  }
  return {
    schema_version: CONTEXTDB_SCHEMA_VERSION,
    doc_id: docId,
    page,
    page_count: pageCount,
    chunks,
  };
}

function parseDocumentChunk(
  input: unknown,
  label: string,
): ContextDbDocumentChunk {
  const object = requireObject(input, label);
  const total = requirePositiveInteger(object.total, `${label}.total`);
  const index = requireNonNegativeInteger(object.index, `${label}.index`);
  if (index >= total) {
    throw new Error(`${label}.index must be less than total`);
  }
  return {
    doc_id: requireNonEmptyString(object.doc_id, `${label}.doc_id`),
    index,
    total,
    text: requireNonEmptyString(object.text, `${label}.text`),
    digest: requireDigest(object.digest, `${label}.digest`),
  };
}

function parseEvidenceIndex(input: unknown): EvidenceIndex {
  const object = requireObject(input, "evidence index");
  requireVersion(object, "evidence index");
  for (const removed of ["status", "review", "gate"]) {
    if (removed in object) {
      throw new Error(`evidence index.${removed} is no longer supported`);
    }
  }
  const contextdb = requireObject(object.contextdb, "evidence index.contextdb");
  return {
    schema_version: CONTEXTDB_SCHEMA_VERSION,
    task_id: requireNonEmptyString(object.task_id, "evidence index.task_id"),
    current_run: requireNullableString(
      object.current_run,
      "evidence index.current_run",
    ),
    input_digest: requireNullableDigest(
      object.input_digest,
      "evidence index.input_digest",
    ),
    ...(object.input_digests === undefined ? {} : {
      input_digests: parseDigestMap(object.input_digests, "evidence index.input_digests"),
    }),
    contextdb: {
      receipts_digest: requireNullableDigest(
        contextdb.receipts_digest,
        "evidence index.contextdb.receipts_digest",
      ),
      policy_digest: requireNullableDigest(
        contextdb.policy_digest,
        "evidence index.contextdb.policy_digest",
      ),
      cache_digests: parseDigestMap(
        contextdb.cache_digests,
        "evidence index.contextdb.cache_digests",
      ),
    },
    snapshot: requireNullableDigest(object.snapshot, "evidence index.snapshot"),
    ...(object.repositories === undefined
      ? {}
      : {
          repositories: requireArray(object.repositories, "evidence index.repositories").map((value, index) => {
            const label = `evidence index.repositories[${index}]`;
            const repository = requireObject(value, label);
            return {
              id: requireNonEmptyString(repository.id, `${label}.id`),
              path: requireNonEmptyString(repository.path, `${label}.path`),
              base: requireNonEmptyString(repository.base, `${label}.base`),
              baseline_confirmed: requireBoolean(repository.baseline_confirmed, `${label}.baseline_confirmed`),
            };
          }),
        }),
    tests: requireArray(object.tests, "evidence index.tests").map((test, index) =>
      parseEvidenceTest(test, `evidence index.tests[${index}]`),
    ),
    plugins: requireArray(object.plugins, "evidence index.plugins").map(
      (plugin, index) => parseEvidencePlugin(plugin, `evidence index.plugins[${index}]`),
    ),
    warnings: requireArray(object.warnings, "evidence index.warnings").map(
      (warning, index) => parseEvidenceWarning(warning, `evidence index.warnings[${index}]`),
    ),
    evaluation_status:
      object.evaluation_status === null || object.evaluation_status === undefined
        ? null
        : requireEnum(
            object.evaluation_status,
            ["pending", "passed", "blocked"],
            "evidence index.evaluation_status",
          ) as EvaluationSummaryStatus,
    evaluations:
      object.evaluations === null || object.evaluations === undefined
        ? []
        : requireArray(object.evaluations, "evidence index.evaluations").map(
            (evaluation, index) =>
              parseEvaluationRecord(
                evaluation,
                `evidence index.evaluations[${index}]`,
              ),
          ),
    evaluation_diagnostics:
      object.evaluation_diagnostics === null || object.evaluation_diagnostics === undefined
        ? []
        : requireArray(
            object.evaluation_diagnostics,
            "evidence index.evaluation_diagnostics",
          ).map((diagnostic, index) => {
            const value = requireObject(
              diagnostic,
              `evidence index.evaluation_diagnostics[${index}]`,
            );
            return {
              code: requireNonEmptyString(
                value.code,
                `evidence index.evaluation_diagnostics[${index}].code`,
              ),
              ...(value.rule_id === undefined
                ? {}
                : {
                    rule_id: requireNonEmptyString(
                      value.rule_id,
                      `evidence index.evaluation_diagnostics[${index}].rule_id`,
                    ),
                  }),
              message: requireNonEmptyString(
                value.message,
                `evidence index.evaluation_diagnostics[${index}].message`,
              ),
              blocking: requireBoolean(
                value.blocking,
                `evidence index.evaluation_diagnostics[${index}].blocking`,
              ),
            };
          }),
    verification: object.verification === null || object.verification === undefined
      ? null
      : parseEvidenceVerification(object.verification, "evidence index.verification"),
  };
}

function parseEvaluationRecord(input: unknown, label: string): EvaluationRecord {
  const object = requireObject(input, label);
  return {
    rule_id: requireNonEmptyString(object.rule_id, `${label}.rule_id`),
    enforcement: requireEnum(
      object.enforcement,
      ["required", "optional"],
      `${label}.enforcement`,
    ),
    on_unknown: requireEnum(
      object.on_unknown,
      ["block", "warn", "skip"],
      `${label}.on_unknown`,
    ),
    verifier: requireEnum(
      object.verifier,
      ["check", "default", "ai", "builtin", "plugin", "manual"],
      `${label}.verifier`,
    ),
    status: requireEnum(
      object.status,
      ["passed", "failed", "unknown", "skipped"],
      `${label}.status`,
    ),
    rule_digest: requireDigest(object.rule_digest, `${label}.rule_digest`),
    policy_digest: requireDigest(object.policy_digest, `${label}.policy_digest`),
    diff_digest: requireNullableDigest(object.diff_digest, `${label}.diff_digest`),
    check_input_digest: requireNullableDigest(
      object.check_input_digest,
      `${label}.check_input_digest`,
    ),
    evidence_digest: requireDigest(object.evidence_digest, `${label}.evidence_digest`),
    findings: requireStringArray(object.findings, `${label}.findings`),
    reason: requireNullableString(object.reason, `${label}.reason`),
    recorded_at: requireNonEmptyString(object.recorded_at, `${label}.recorded_at`),
  };
}

function parseEvidenceVerification(input: unknown, label: string): EvidenceVerification {
  const object = requireObject(input, label);
  return {
    status: requireEnum(object.status, ["pending", "passed", "blocked"], `${label}.status`),
    input_digest: requireNullableDigest(object.input_digest, `${label}.input_digest`),
    errors: requireStringArray(object.errors, `${label}.errors`),
    warnings: requireStringArray(object.warnings, `${label}.warnings`),
    recovery: parseEvidenceVerificationRecovery(object.recovery, `${label}.recovery`),
    ...(object.contextdb === undefined
      ? {}
      : {
          contextdb: parseEvidenceContextDbVerification(
            object.contextdb,
            `${label}.contextdb`,
          ),
        }),
    verified_at: requireNullableString(object.verified_at, `${label}.verified_at`),
  };
}

function parseEvidenceContextDbVerification(
  input: unknown,
  label: string,
): EvidenceContextDbVerification {
  const object = requireObject(input, label);
  return {
    required: requireBoolean(object.required, `${label}.required`),
    binding: requireEnum(
      object.binding,
      ["not_required", "present", "missing"],
      `${label}.binding`,
    ) as EvidenceContextDbVerification["binding"],
    cache_status: requireEnum(
      object.cache_status,
      ["not_required", "complete", "incomplete", "missing", "unknown"],
      `${label}.cache_status`,
    ) as EvidenceContextDbVerification["cache_status"],
    sync: requireEnum(
      object.sync,
      ["not_attempted", "succeeded", "failed"],
      `${label}.sync`,
    ) as EvidenceContextDbVerification["sync"],
    offline_reuse: requireBoolean(object.offline_reuse, `${label}.offline_reuse`),
    error: requireNullableString(object.error, `${label}.error`),
  };
}

function parseEvidenceVerificationRecovery(
  input: unknown,
  label: string,
): EvidenceVerificationRecovery {
  const object = requireObject(input, label);
  return {
    attempted: requireBoolean(object.attempted, `${label}.attempted`),
    trigger:
      object.trigger === null || object.trigger === undefined
        ? null
        : requireEnum(
            object.trigger,
            ["context_stale_recovery"],
            `${label}.trigger`,
          ) as "context_stale_recovery",
    old_digest: requireNullableDigest(object.old_digest, `${label}.old_digest`),
    new_digest: requireNullableDigest(object.new_digest, `${label}.new_digest`),
    old_snapshot_id: requireNullableString(
      object.old_snapshot_id,
      `${label}.old_snapshot_id`,
    ),
    new_snapshot_id: requireNullableString(
      object.new_snapshot_id,
      `${label}.new_snapshot_id`,
    ),
    result: requireEnum(
      object.result,
      ["not_needed", "passed", "failed", "offline_cache"],
      `${label}.result`,
    ) as EvidenceVerificationRecovery["result"],
    error: requireNullableString(object.error, `${label}.error`),
  };
}

function parseEvidenceTest(input: unknown, label: string): EvidenceTest {
  const object = requireObject(input, label);
  return {
    ...(object.id === undefined
      ? {}
      : { id: requireNonEmptyString(object.id, `${label}.id`) }),
    ...(object.repository === undefined
      ? {}
      : { repository: requireNonEmptyString(object.repository, `${label}.repository`) }),
    ...(object.kind === undefined
      ? {}
      : {
          kind: requireEnum(
            object.kind,
            ["test", "compile", "lint", "typecheck", "other"],
            `${label}.kind`,
          ) as EvidenceTest["kind"],
        }),
    ...(object.test_qualification === undefined
      ? {}
      : {
          test_qualification: requireEnum(
            object.test_qualification,
            ["qualified", "not_test", "unknown"],
            `${label}.test_qualification`,
          ) as EvidenceTest["test_qualification"],
        }),
    ...(object.test_count === undefined
      ? {}
      : {
          test_count:
            object.test_count === null
              ? null
              : requireNullableNonNegativeNumber(
                  object.test_count,
                  `${label}.test_count`,
                ),
        }),
    name: requireNonEmptyString(object.name, `${label}.name`),
    command: requireNonEmptyString(object.command, `${label}.command`),
    status: requireEnum(object.status, ["pending", "passed", "blocked"], `${label}.status`),
    duration_ms: requireNullableNonNegativeNumber(object.duration_ms, `${label}.duration_ms`),
  };
}

function parseEvidencePlugin(input: unknown, label: string): EvidencePlugin {
  const object = requireObject(input, label);
  return {
    id: requireNonEmptyString(object.id, `${label}.id`),
    version: requireNonEmptyString(object.version, `${label}.version`),
    digest: requireDigest(object.digest, `${label}.digest`),
    status: requireEnum(object.status, ["pending", "passed", "blocked"], `${label}.status`),
    findings: requireStringArray(object.findings, `${label}.findings`),
    ...(object.kind === undefined
      ? {}
      : {
          kind: requireEnum(
            object.kind,
            ["test", "compile", "lint", "typecheck", "other"],
            `${label}.kind`,
          ) as EvidencePlugin["kind"],
        }),
    ...(object.test_qualification === undefined
      ? {}
      : {
          test_qualification: requireEnum(
            object.test_qualification,
            ["qualified", "not_test", "unknown"],
            `${label}.test_qualification`,
          ) as EvidencePlugin["test_qualification"],
        }),
    ...(object.trusted === undefined
      ? {}
      : { trusted: requireBoolean(object.trusted, `${label}.trusted`) }),
  };
}

function parseEvidenceWarning(input: unknown, label: string): EvidenceWarning {
  const object = requireObject(input, label);
  return {
    id: requireNonEmptyString(object.id, `${label}.id`),
    status: requireEnum(
      object.status,
      ["open", "acknowledged", "resolved"],
      `${label}.status`,
    ),
    reason: requireNullableString(object.reason, `${label}.reason`),
  };
}

function parseDigestMap(input: unknown, label: string): Record<string, string> {
  const object = requireObject(input, label);
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(object)) {
    result[key] = requireDigest(value, `${label}.${key}`);
  }
  return result;
}

function requireVersion(object: Record<string, unknown>, label: string): void {
  if (object.schema_version !== CONTEXTDB_SCHEMA_VERSION) {
    throw new Error(`${label}.schema_version must be ${CONTEXTDB_SCHEMA_VERSION}`);
  }
}

function requireObject(input: unknown, label: string): Record<string, unknown> {
  if (
    input === null ||
    typeof input !== "object" ||
    Array.isArray(input)
  ) {
    throw new Error(`${label} must be a JSON object`);
  }
  return input as Record<string, unknown>;
}

function requireArray(input: unknown, label: string): unknown[] {
  if (!Array.isArray(input)) throw new Error(`${label} must be an array`);
  return input;
}

function requireStringArray(input: unknown, label: string): string[] {
  return requireArray(input, label).map((value, index) =>
    requireString(value, `${label}[${index}]`),
  );
}

function requireString(input: unknown, label: string): string {
  if (typeof input !== "string") throw new Error(`${label} must be a string`);
  return input;
}

function requireNonEmptyString(input: unknown, label: string): string {
  const value = requireString(input, label);
  if (!value.trim()) throw new Error(`${label} must not be empty`);
  return value;
}

function requireNullableString(input: unknown, label: string): string | null {
  if (input === null) return null;
  return requireString(input, label);
}

function requireBoolean(input: unknown, label: string): boolean {
  if (typeof input !== "boolean") throw new Error(`${label} must be a boolean`);
  return input;
}

function requireEnum<T extends string>(
  input: unknown,
  values: readonly T[],
  label: string,
): T {
  if (typeof input !== "string" || !values.includes(input as T)) {
    throw new Error(`${label} must be one of ${values.join(", ")}`);
  }
  return input as T;
}

function requireNonNegativeInteger(input: unknown, label: string): number {
  if (typeof input !== "number" || !Number.isInteger(input) || input < 0) {
    throw new Error(`${label} must be a non-negative integer`);
  }
  return input;
}

function requirePositiveInteger(input: unknown, label: string): number {
  if (typeof input !== "number" || !Number.isInteger(input) || input <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return input;
}

function requireNullableInteger(input: unknown, label: string): number | null {
  if (input === null) return null;
  return requireNonNegativeInteger(input, label);
}

function requireNullableNonNegativeNumber(
  input: unknown,
  label: string,
): number | null {
  if (input === null) return null;
  if (typeof input !== "number" || !Number.isFinite(input) || input < 0) {
    throw new Error(`${label} must be a non-negative number or null`);
  }
  return input;
}

function requireDigest(input: unknown, label: string): string {
  const value = requireString(input, label);
  if (!/^[a-f0-9]{64}$/.test(value)) {
    throw new Error(`${label} must be a lowercase SHA-256 digest`);
  }
  return value;
}

function requireNullableDigest(input: unknown, label: string): string | null {
  if (input === null) return null;
  return requireDigest(input, label);
}

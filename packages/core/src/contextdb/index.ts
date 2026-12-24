export type {
  ContextDbDocumentChunk,
  ContextDbDocumentPage,
  ContextDbDocumentSource,
  ContextDbErrorPolicy,
  ContextDbReceiptErrorKind,
  ContextDbReceipt,
  ContextDbReceiptStatus,
  ContextDbStage,
  EvidenceIndex,
  EvidencePlugin,
  EvidenceRepository,
  EvidenceStatus,
  EvidenceTest,
  EvidenceCheckKind,
  TestQualification,
  EvidenceWarning,
  EvidenceVerification,
  EvidenceContextDbVerification,
  EvidenceVerificationRecovery,
  EvaluationRecord,
  EvaluationStatus,
  EvaluationSummary,
  EvaluationSummaryStatus,
  EvaluationVerifier,
  ContextPolicyState,
  ContextPolicyBinding,
  ContextPolicyRule,
  ContextState,
  KnowledgeReceiptsDocument,
  PolicyException,
  RepositoryContextState,
  Schema,
} from "./schema.js";

export type { JsonPrimitive, JsonValue } from "./json.js";
export type { KnowledgeCacheEnvelope } from "./cache.js";
export type { EvidenceInput } from "./evidence.js";
export type {
  EvaluationDiagnostic,
  EvaluationInput,
  EvaluationResultInput,
  SensitiveFinding,
  SensitiveFindingClassification,
} from "./evaluation.js";

export type {
  KnowledgeSearchHit,
  KnowledgeSearchOptions,
  KnowledgeSearchRequest,
  KnowledgeSearchResult,
} from "./knowledge.js";

export type {
  DocumentPageReader,
  ReadDocumentOptions,
} from "./documents.js";

export type { PolicyBundle, PolicyDocumentSource, PolicyRule } from "./policy.js";

export {
  CONTEXTDB_SCHEMA_VERSION,
  documentPageSchema,
  evidenceIndexSchema,
  contextStateSchema,
  knowledgeReceiptsSchema,
} from "./schema.js";

export {
  DEFAULT_KNOWLEDGE_TOP_K,
  KnowledgeSearchError,
  MAX_KNOWLEDGE_QUERY_CHARS,
  MAX_KNOWLEDGE_QUERY_WORDS,
  MAX_KNOWLEDGE_TOP_K,
  searchKnowledge,
  validateKnowledgeQuery,
  validateKnowledgeTopK,
} from "./knowledge.js";

export { readDocumentChunks } from "./documents.js";
export {
  discoverPolicyDocument,
  mergePolicyBundles,
  parsePolicyDocument,
  policyBundleSchema,
  validatePolicyBundleForUse,
} from "./policy.js";

export {
  canonicalizeJson,
  digestJson,
  digestText,
  normalizeTextForDigest,
  sha256Hex,
} from "./digest.js";

export { readJson, writeJsonAtomic } from "./storage.js";
export { readKnowledgeCache, writeKnowledgeCache } from "./cache.js";
export { appendKnowledgeReceipt, loadKnowledgeReceipts } from "./receipts.js";
export { digestEvidenceInput, evidenceStatusForChecks, hasOpenWarnings } from "./evidence.js";
export {
  evaluatePolicy,
  resolveVerifier,
  evaluationStatusForChecks,
} from "./evaluation.js";

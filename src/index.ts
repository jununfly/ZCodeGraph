/**
 * CodeGraph
 *
 * A local-first code intelligence system that builds a semantic
 * knowledge graph from any codebase.
 */

import * as path from 'path';
import * as fs from 'fs';
import {
  Node,
  Edge,
  FileRecord,
  ExtractionResult,
  Subgraph,
  TraversalOptions,
  SearchOptions,
  SearchResult,
  Context,
  GraphStats,
  TaskInput,
  TaskContext,
  CollectContextOptions,
  FindRelevantContextOptions,
  UnresolvedReference,
} from './types';
import { DatabaseConnection, getDatabasePath, issueJavaFinalizationToken } from './db';
import { QueryBuilder } from './db/queries';
import {
  isInitialized,
  createDirectory,
  removeDirectory,
  validateDirectory,
} from './directory';
import {
  ExtractionOrchestrator,
  IndexProgress,
  IndexResult,
  SyncResult,
  detectLanguage,
  extractFromSource,
  initGrammars,
  loadGrammarsForLanguages,
} from './extraction';
import { javaPreflightError, normalizeJavaWritePlan } from './extraction/java-write-preflight';
import {
  ReferenceResolver,
  createResolver,
  ResolutionResult,
} from './resolution';
import type { CandidateProtocolDiagnostics } from './resolution/candidate-protocol';
import type { DynamicDispatchHeuristicEdgeProtocolDiagnostics } from './resolution/dynamic-dispatch-heuristic-edge-protocol';
import {
  DYNAMIC_DISPATCH_HEURISTIC_EDGE_PROTOCOL_FAMILIES,
  dynamicDispatchHeuristicEdgeProtocolDiagnostics,
  withEventEmitterShadowParity,
} from './resolution/dynamic-dispatch-heuristic-edge-protocol';
import { GraphTraverser, GraphQueryManager } from './graph';
import { ContextBuilder, createContextBuilder } from './context';
import { Mutex } from './utils';
import { FileLock } from './indexing/file-lock';
import { IndexWriteLeaseBusyError } from './indexing/index-write-lease';
import { FileWatcher, WatchOptions, PendingFile, LockUnavailableError } from './sync';
import { EmbeddingRunner, embeddingEnabled } from './embedding/worker-runner';
import { enqueueEmbeddingBatch, getEmbeddingQueueSnapshot, rebuildEmbeddingQueue, type EmbeddingQueueSnapshotEntry } from './embedding/queue';
import { getDefaultVec0Path } from './embedding/vec0-path';
import { EXTRACTION_VERSION } from './extraction/extraction-version';
import { CodeGraphPackageVersion } from './mcp/version';
import { IndexEngine } from './indexing/engine-selection';
import { runRustIndexerBorrowingGate } from './indexing/rust-indexer';
import { acquireExclusiveReplacementGate } from './embedding/replacement-gate';
import { runPythonFrameworkRouteBackfill } from './indexing/rust-python-framework-routes';
import type { PythonFrameworkRouteBackfillStats } from './indexing/rust-python-framework-routes';
import { runPhpFrameworkRouteBackfill } from './indexing/rust-php-framework-routes';
import type { PhpFrameworkRouteBackfillStats } from './indexing/rust-php-framework-routes';
import { runRubyFrameworkRouteBackfill } from './indexing/rust-ruby-framework-routes';
import type { RubyFrameworkRouteBackfillStats } from './indexing/rust-ruby-framework-routes';
import { runSwiftFrameworkRouteBackfill } from './indexing/rust-swift-framework-routes';
import type { SwiftFrameworkRouteBackfillStats } from './indexing/rust-swift-framework-routes';
import { runObjcFrameworkRouteBackfill } from './indexing/rust-objc-framework-routes';
import { runScalaFrameworkRouteBackfill } from './indexing/rust-scala-framework-routes';
import { runJavaFrameworkRouteBackfill } from './indexing/rust-java-framework-routes';
import { runJsFrameworkRouteBackfill } from './indexing/rust-js-framework-routes';
import { runKotlinFrameworkRouteBackfill } from './indexing/rust-kotlin-framework-routes';
import type { ObjcFrameworkRouteBackfillStats } from './indexing/rust-objc-framework-routes';
import type { ScalaFrameworkRouteBackfillStats } from './indexing/rust-scala-framework-routes';
import type { JavaFrameworkRouteBackfillStats } from './indexing/rust-java-framework-routes';
import type { JsFrameworkRouteBackfillStats } from './indexing/rust-js-framework-routes';
import type { KotlinFrameworkRouteBackfillStats } from './indexing/rust-kotlin-framework-routes';
import {
  buildRustHybridMetadataFromPlan,
  mergeMissingFallbackDiagnostics,
  mergeRustOwnedGapDiagnostics,
  planRustHybridAssignments,
  RustOwnedPerFileGapDiagnostic,
} from './indexing/rust-hybrid-contract';

type RustCoreProfileLike = {
  frameworkPostExtractUpdates?: unknown;
  frameworkPostExtractProviderErrors?: unknown;
  cleanupProtocol?: unknown;
  dynamicDispatchShadowProducer?: unknown;
  esmNamedImportExportResolvedRefs?: number;
  esmNamedImportExportFallbackRefs?: number;
  esmNamedImportExportFallbackSampleCounts?: Record<string, number>;
  esmNamedImportExportFallbackSamples?: Array<Record<string, unknown>>;
  esmNamedImportExportEdgeWriteAttemptedRefs?: number;
  esmNamedImportExportEdgeWriteWrittenRefs?: number;
  esmNamedImportExportEdgeWriteSkippedRefs?: number;
  esmNamedImportExportEdgeWriteSkippedCounts?: Record<string, number>;
  esmNamedImportExportEdgeWriteSkippedSamples?: Array<Record<string, unknown>>;
  moduleResolutionGuardedEdgeWriteAttemptedRefs?: number;
  moduleResolutionGuardedEdgeWriteWrittenRefs?: number;
  moduleResolutionGuardedEdgeWriteSkippedRefs?: number;
  moduleResolutionGuardedEdgeWriteSkippedCounts?: Record<string, number>;
  moduleResolutionDeclarationRuntimeEdgeWriteAttemptedRefs?: number;
  moduleResolutionDeclarationRuntimeEdgeWriteWrittenRefs?: number;
  moduleResolutionDeclarationRuntimeEdgeWriteSkippedRefs?: number;
  moduleResolutionDeclarationRuntimeEdgeWriteSkippedCounts?: Record<string, number>;
  importPathAliasPackageSelfNameResolvedRefs?: number;
  importPathAliasPackageSelfNameFallbackRefs?: number;
  importPathAliasPackageSelfNameOutcomeCounts?: Record<string, number>;
  importPathAliasPackageImportsResolvedRefs?: number;
  importPathAliasPackageImportsFallbackRefs?: number;
  importPathAliasPackageImportsOutcomeCounts?: Record<string, number>;
};

type RustFrameworkPostExtractUpdate = {
  provider: string;
  updateKind: string;
  nodeId: string;
  nodeKind: string;
  filePath: string;
  qualifiedName: string;
  field: string;
  newName: string;
};

type FrameworkPostExtractDiagnostics = {
  owner: 'rust-core' | 'typescript-finalization';
  mode: 'typed-node-update-protocol' | 'typescript-post-extract';
  attemptedUpdates: number;
  appliedUpdates: number;
  skippedUpdates: number;
  failedProviders: number;
  skipReasons: Record<string, number>;
  providerCounts: Record<string, number>;
  appliedProviderCounts: Record<string, number>;
  allowedProviders: string[];
  allowedUpdateKinds: string[];
  mutableFields: string[];
};

type GuardedEdgeWriteDiagnostics = {
  eligibleRefs: number;
  attemptedRefs: number;
  writtenEdges: number;
  skippedRefs: number;
  skipReasons: Record<string, number>;
  skipSamples: Array<Record<string, unknown>>;
  edgeKindCounts: Record<string, number>;
};

type ModuleEdgeWriteDiagnostics = {
  owner: 'rust-core';
  mode: 'guarded-file-imports';
  eligibleRefs: number;
  attemptedRefs: number;
  writtenEdges: number;
  skippedRefs: number;
  skipReasons: Record<string, number>;
  edgeKindCounts: Record<string, number>;
  supportedSources: Array<'relative' | 'tsconfigPaths' | 'rootDirs'>;
  excludedSources: string[];
  targetResolutionShapes: Record<string, {
    status: 'rust-owned' | 'partial' | 'unsupported' | 'needs-oracle';
    reason: string;
  }>;
  declarationRuntime: {
    mode: 'single-runtime-sibling-only';
    eligibleRefs: number;
    rewrittenEdges: number;
    skippedRefs: number;
    skipReasons: Record<string, number>;
  };
  packageSelfName: {
    mode: 'repo-local-file-targets-only';
    eligibleRefs: number;
    writtenEdges: number;
    skippedRefs: number;
    skipReasons: Record<string, number>;
    outcomeCounts: Record<string, number>;
  };
  packageImports: {
    mode: 'repo-local-file-targets-only';
    eligibleRefs: number;
    attemptedRefs: number;
    writtenEdges: number;
    skippedRefs: number;
    skipReasons: Record<string, number>;
    outcomeCounts: Record<string, number>;
  };
};

type CleanupOwnershipDiagnostics = {
  owner: 'typescript-finalization' | 'rust-core-protocol';
  mode: 'contract-only' | 'rust-declared-typescript-executed';
  resolvedTerminalRefs: number;
  intentionallyUnresolvedTerminalRefs: number;
  retainedRefs: number;
  rustCorePrecleanedRefs: number | null;
  fallbackReason: string | null;
  protocol: {
    version: number | null;
    valid: boolean;
    declaredCategories: string[];
    executor: string | null;
    deletionMechanics: string | null;
    dbMaintenance: string | null;
  };
  notes: string[];
};

type FinalizationOwnershipResidualStage = {
  stage: string;
  owner: 'typescript-finalization' | 'typescript-product-shell';
  status: 'migration-target' | 'reporting-only';
  reason: string;
};

type FinalizationFallbackTaxonomyClassification =
  | 'parity-bug'
  | 'intentional-improvement-candidate'
  | 'known-unsupported'
  | 'migration-target'
  | 'reporting-only';

type FinalizationFallbackTaxonomyEntry = {
  stage: string;
  classification: FinalizationFallbackTaxonomyClassification;
  reason: string;
  count: number;
};

const TYPESCRIPT_OWNED_FINALIZATION_RESIDUAL_STAGES: FinalizationOwnershipResidualStage[] = [
  {
    stage: 'framework-post-extract',
    owner: 'typescript-finalization',
    status: 'migration-target',
    reason: 'not-yet-rust-owned',
  },
  {
    stage: 'reference-resolution',
    owner: 'typescript-finalization',
    status: 'migration-target',
    reason: 'not-yet-rust-owned',
  },
  {
    stage: 'dynamic-dispatch-synthesis',
    owner: 'typescript-finalization',
    status: 'migration-target',
    reason: 'not-yet-rust-owned',
  },
  {
    stage: 'db-maintenance',
    owner: 'typescript-finalization',
    status: 'migration-target',
    reason: 'not-yet-rust-owned',
  },
  {
    stage: 'profile-checkpoint-orchestration',
    owner: 'typescript-product-shell',
    status: 'reporting-only',
    reason: 'profile-assembly-not-graph-semantics',
  },
];

function rustCoreProfileLike(profile: unknown): RustCoreProfileLike {
  return profile && typeof profile === 'object' ? profile as RustCoreProfileLike : {};
}

function guardedEdgeWritePublicReason(reason: string): string {
  if (reason === 'direct-export-candidate-zero') return 'export-symbol-missing';
  if (reason === 'direct-export-candidate-many') return 'multiple-export-candidates';
  if (reason === 'target-file-not-found') return 'import-target-unresolved';
  return reason;
}

function mergeGuardedEdgeWriteReasons(reasons: Record<string, number>, next: Record<string, number>): void {
  for (const [reason, count] of Object.entries(next)) {
    const publicReason = guardedEdgeWritePublicReason(reason);
    reasons[publicReason] = (reasons[publicReason] ?? 0) + count;
  }
}

function guardedEdgeWriteSample(sample: Record<string, unknown>): Record<string, unknown> {
  const reason = typeof sample.reason === 'string'
    ? guardedEdgeWritePublicReason(sample.reason)
    : sample.reason;
  return {
    ...sample,
    reason,
    referenceName: sample.referenceName ?? sample.reference_name,
    referenceKind: sample.referenceKind ?? sample.reference_kind,
    filePath: sample.filePath ?? sample.file_path,
    targetFilePath: sample.targetFilePath ?? sample.target_file_path,
    candidateKind: sample.candidateKind ?? sample.candidate_kind,
    candidateCount: sample.candidateCount ?? sample.candidate_count,
    resolvedByAttempt: sample.resolvedByAttempt ?? sample.resolved_by_attempt,
  };
}

function guardedEdgeWriteDiagnosticsFromRustCore(profile: unknown): GuardedEdgeWriteDiagnostics {
  const rustProfile = rustCoreProfileLike(profile);
  const fallbackReasons = rustProfile.esmNamedImportExportFallbackSampleCounts ?? {};
  const edgeWriteSkipReasons = rustProfile.esmNamedImportExportEdgeWriteSkippedCounts ?? {};
  const skipReasons: Record<string, number> = {};
  mergeGuardedEdgeWriteReasons(skipReasons, fallbackReasons);
  mergeGuardedEdgeWriteReasons(skipReasons, edgeWriteSkipReasons);
  const fallbackSamples = rustProfile.esmNamedImportExportFallbackSamples ?? [];
  const edgeWriteSkipSamples = rustProfile.esmNamedImportExportEdgeWriteSkippedSamples ?? [];
  const attemptedRefs = rustProfile.esmNamedImportExportEdgeWriteAttemptedRefs ?? 0;
  const writtenEdges = rustProfile.esmNamedImportExportEdgeWriteWrittenRefs ?? 0;
  const resolutionFallbackRefs = rustProfile.esmNamedImportExportFallbackRefs ?? 0;
  const edgeWriteSkippedRefs = rustProfile.esmNamedImportExportEdgeWriteSkippedRefs ?? 0;
  return {
    eligibleRefs: (rustProfile.esmNamedImportExportResolvedRefs ?? 0) + resolutionFallbackRefs,
    attemptedRefs,
    writtenEdges,
    skippedRefs: resolutionFallbackRefs + edgeWriteSkippedRefs,
    skipReasons,
    skipSamples: [...fallbackSamples, ...edgeWriteSkipSamples].map(guardedEdgeWriteSample).slice(0, 20),
    edgeKindCounts: {
      calls: writtenEdges,
    },
  };
}

function packageSelfNameSkipReasons(outcomeCounts: Record<string, number>): Record<string, number> {
  const skipReasons: Record<string, number> = {};
  for (const [reason, count] of Object.entries(outcomeCounts)) {
    if (packageSelfNameOutcomeIsResolved(reason)) continue;
    skipReasons[reason] = count;
  }
  return skipReasons;
}

function packageSelfNameOutcomeIsResolved(reason: string): boolean {
  return reason.startsWith('resolved') || reason === 'exportsResolved';
}

function packageImportsSkipReasons(outcomeCounts: Record<string, number>): Record<string, number> {
  const skipReasons: Record<string, number> = {};
  for (const [reason, count] of Object.entries(outcomeCounts)) {
    if (packageImportsOutcomeIsResolved(reason)) continue;
    skipReasons[reason] = count;
  }
  return skipReasons;
}

function packageImportsOutcomeIsResolved(reason: string): boolean {
  return reason === 'importsResolved';
}

function sumPackageSelfNameOutcomes(
  outcomeCounts: Record<string, number>,
  predicate: (reason: string) => boolean,
): number {
  let total = 0;
  for (const [reason, count] of Object.entries(outcomeCounts)) {
    if (predicate(reason)) total += count;
  }
  return total;
}

function moduleEdgeWriteDiagnosticsFromRustCore(profile: unknown): ModuleEdgeWriteDiagnostics {
  const rustProfile = rustCoreProfileLike(profile);
  const attemptedRefs = rustProfile.moduleResolutionGuardedEdgeWriteAttemptedRefs ?? 0;
  const writtenEdges = rustProfile.moduleResolutionGuardedEdgeWriteWrittenRefs ?? 0;
  const skippedRefs = rustProfile.moduleResolutionGuardedEdgeWriteSkippedRefs ?? 0;
  const packageSelfNameOutcomeCounts = rustProfile.importPathAliasPackageSelfNameOutcomeCounts ?? {};
  const packageSelfNameResolvedRefs =
    rustProfile.importPathAliasPackageSelfNameResolvedRefs
    ?? sumPackageSelfNameOutcomes(packageSelfNameOutcomeCounts, packageSelfNameOutcomeIsResolved);
  const packageSelfNameFallbackRefs =
    rustProfile.importPathAliasPackageSelfNameFallbackRefs
    ?? sumPackageSelfNameOutcomes(packageSelfNameOutcomeCounts, (reason) => !packageSelfNameOutcomeIsResolved(reason));
  const packageImportsOutcomeCounts = rustProfile.importPathAliasPackageImportsOutcomeCounts ?? {};
  const packageImportsResolvedRefs =
    rustProfile.importPathAliasPackageImportsResolvedRefs
    ?? sumPackageSelfNameOutcomes(packageImportsOutcomeCounts, packageImportsOutcomeIsResolved);
  const packageImportsFallbackRefs =
    rustProfile.importPathAliasPackageImportsFallbackRefs
    ?? sumPackageSelfNameOutcomes(packageImportsOutcomeCounts, (reason) => !packageImportsOutcomeIsResolved(reason));
  return {
    owner: 'rust-core',
    mode: 'guarded-file-imports',
    eligibleRefs: attemptedRefs,
    attemptedRefs,
    writtenEdges,
    skippedRefs,
    skipReasons: rustProfile.moduleResolutionGuardedEdgeWriteSkippedCounts ?? {},
    edgeKindCounts: {
      imports: writtenEdges,
    },
    declarationRuntime: {
      mode: 'single-runtime-sibling-only',
      eligibleRefs: rustProfile.moduleResolutionDeclarationRuntimeEdgeWriteAttemptedRefs ?? 0,
      rewrittenEdges: rustProfile.moduleResolutionDeclarationRuntimeEdgeWriteWrittenRefs ?? 0,
      skippedRefs: rustProfile.moduleResolutionDeclarationRuntimeEdgeWriteSkippedRefs ?? 0,
      skipReasons: rustProfile.moduleResolutionDeclarationRuntimeEdgeWriteSkippedCounts ?? {},
    },
    packageSelfName: {
      mode: 'repo-local-file-targets-only',
      eligibleRefs: packageSelfNameResolvedRefs + packageSelfNameFallbackRefs,
      writtenEdges: packageSelfNameResolvedRefs,
      skippedRefs: packageSelfNameFallbackRefs,
      skipReasons: packageSelfNameSkipReasons(packageSelfNameOutcomeCounts),
      outcomeCounts: packageSelfNameOutcomeCounts,
    },
    packageImports: {
      mode: 'repo-local-file-targets-only',
      eligibleRefs: packageImportsResolvedRefs + packageImportsFallbackRefs,
      attemptedRefs: packageImportsResolvedRefs + packageImportsFallbackRefs,
      writtenEdges: packageImportsResolvedRefs,
      skippedRefs: packageImportsFallbackRefs,
      skipReasons: packageImportsSkipReasons(packageImportsOutcomeCounts),
      outcomeCounts: packageImportsOutcomeCounts,
    },
    supportedSources: ['relative', 'tsconfigPaths', 'rootDirs'],
    excludedSources: [
      'packageSelfName',
      'packageImports',
      'packageExports',
      'defaultImports',
      'typeOnlyImports',
      'symbolUsageEdges',
      'declarationRuntimeRewrite',
    ],
    targetResolutionShapes: {
      'relative-import-file-target': {
        status: 'rust-owned',
        reason: 'guarded-file-imports',
      },
      'tsconfig-paths-file-target': {
        status: 'rust-owned',
        reason: 'guarded-file-imports',
      },
      'rootDirs-file-target': {
        status: 'rust-owned',
        reason: 'guarded-file-imports',
      },
      'package-self-name-repo-local-file-target': {
        status: 'partial',
        reason: 'repo-local-file-targets-only',
      },
      'package-imports-repo-local-file-target': {
        status: 'partial',
        reason: 'repo-local-file-targets-only',
      },
      'package-exports-repo-local-file-target': {
        status: 'needs-oracle',
        reason: 'package-exports-oracle-required',
      },
      'declaration-runtime-pairing-file-target': {
        status: 'partial',
        reason: 'single-runtime-sibling-only',
      },
    },
  };
}

function rustCleanupProtocol(profile: unknown): CleanupOwnershipDiagnostics['protocol'] {
  const raw = rustCoreProfileLike(profile).cleanupProtocol;
  if (!raw || typeof raw !== 'object') {
    return {
      version: null,
      valid: false,
      declaredCategories: [],
      executor: null,
      deletionMechanics: null,
      dbMaintenance: null,
    };
  }
  const protocol = raw as {
    version?: unknown;
    declaredCategories?: unknown;
    executor?: unknown;
    deletionMechanics?: unknown;
    dbMaintenance?: unknown;
  };
  const declaredCategories = Array.isArray(protocol.declaredCategories)
    ? protocol.declaredCategories.filter((category): category is string => typeof category === 'string')
    : [];
  return {
    version: typeof protocol.version === 'number' ? protocol.version : null,
    valid: false,
    declaredCategories,
    executor: typeof protocol.executor === 'string' ? protocol.executor : null,
    deletionMechanics: typeof protocol.deletionMechanics === 'string' ? protocol.deletionMechanics : null,
    dbMaintenance: typeof protocol.dbMaintenance === 'string' ? protocol.dbMaintenance : null,
  };
}

function validatedRustCleanupProtocol(profile: unknown): CleanupOwnershipDiagnostics['protocol'] {
  const protocol = rustCleanupProtocol(profile);
  const expectedCategories = [
    'resolved-terminal',
    'intentionally-unresolved-terminal',
    'retained-backlog',
  ];
  const categoriesMatch = expectedCategories.length === protocol.declaredCategories.length
    && expectedCategories.every((category, index) => protocol.declaredCategories[index] === category);
  return {
    ...protocol,
    valid: protocol.version === 1
      && categoriesMatch
      && protocol.executor === 'typescript-shell'
      && protocol.deletionMechanics === 'typescript-rowid-range'
      && protocol.dbMaintenance === 'out-of-scope',
  };
}

function cleanupOwnershipDiagnostics(input: {
  resolvedTerminalRefs?: number;
  intentionallyUnresolvedTerminalRefs?: number;
  retainedRefs?: number;
  rustCoreProfile?: unknown;
} = {}): CleanupOwnershipDiagnostics {
  const protocol = validatedRustCleanupProtocol(input.rustCoreProfile);
  const hasProtocol = rustCoreProfileLike(input.rustCoreProfile).cleanupProtocol !== undefined;
  if (protocol.valid) {
    return {
      owner: 'rust-core-protocol',
      mode: 'rust-declared-typescript-executed',
      resolvedTerminalRefs: input.resolvedTerminalRefs ?? 0,
      intentionallyUnresolvedTerminalRefs: input.intentionallyUnresolvedTerminalRefs ?? 0,
      retainedRefs: input.retainedRefs ?? 0,
      rustCorePrecleanedRefs: null,
      fallbackReason: null,
      protocol,
      notes: [
        'Rust core declared terminal cleanup protocol categories; TypeScript shell validates the declaration.',
        'TypeScript shell still executes rowid-range cleanup and preserves retained unresolved_refs backlog semantics.',
        'SQLite maintenance remains out of scope for this cleanup protocol handoff.',
      ],
    };
  }
  return {
    owner: 'typescript-finalization',
    mode: 'contract-only',
    resolvedTerminalRefs: input.resolvedTerminalRefs ?? 0,
    intentionallyUnresolvedTerminalRefs: input.intentionallyUnresolvedTerminalRefs ?? 0,
    retainedRefs: input.retainedRefs ?? 0,
    rustCorePrecleanedRefs: null,
    fallbackReason: hasProtocol ? 'invalid-rust-cleanup-protocol' : 'missing-rust-cleanup-protocol',
    protocol,
    notes: [
      'This contract reports TypeScript finalization terminal cleanup and does not migrate cleanup into Rust core.',
      'Rust core may pre-clean references it owns, but this bucket reports null unless a reliable public count exists.',
      'Missing or invalid Rust cleanup protocol declarations fail closed to TypeScript cleanup execution.',
    ],
  };
}

function incrementRecordCount(record: Record<string, number>, key: string): void {
  record[key] = (record[key] ?? 0) + 1;
}

function rustFrameworkPostExtractUpdates(profile: unknown): RustFrameworkPostExtractUpdate[] {
  const rustProfile = rustCoreProfileLike(profile);
  if (!Array.isArray(rustProfile.frameworkPostExtractUpdates)) return [];
  return rustProfile.frameworkPostExtractUpdates.filter((entry): entry is RustFrameworkPostExtractUpdate => {
    if (!entry || typeof entry !== 'object') return false;
    const update = entry as Partial<Record<keyof RustFrameworkPostExtractUpdate, unknown>>;
    return typeof update.provider === 'string'
      && typeof update.updateKind === 'string'
      && typeof update.nodeId === 'string'
      && typeof update.nodeKind === 'string'
      && typeof update.filePath === 'string'
      && typeof update.qualifiedName === 'string'
      && typeof update.field === 'string'
      && typeof update.newName === 'string';
  });
}

function rustFrameworkPostExtractProviderErrors(profile: unknown): number {
  const rustProfile = rustCoreProfileLike(profile);
  if (Array.isArray(rustProfile.frameworkPostExtractProviderErrors)) {
    return rustProfile.frameworkPostExtractProviderErrors.length;
  }
  return 0;
}

function emptyFrameworkPostExtractDiagnostics(): FrameworkPostExtractDiagnostics {
  return {
    owner: 'typescript-finalization',
    mode: 'typescript-post-extract',
    attemptedUpdates: 0,
    appliedUpdates: 0,
    skippedUpdates: 0,
    failedProviders: 0,
    skipReasons: {},
    providerCounts: {},
    appliedProviderCounts: {},
    allowedProviders: ['nestjs'],
    allowedUpdateKinds: ['route-name-prefix'],
    mutableFields: ['name'],
  };
}

function applyRustFrameworkPostExtractUpdates(
  queries: QueryBuilder,
  rustCoreProfile: unknown,
): FrameworkPostExtractDiagnostics {
  const updates = rustFrameworkPostExtractUpdates(rustCoreProfile);
  const diagnostics: FrameworkPostExtractDiagnostics = {
    ...emptyFrameworkPostExtractDiagnostics(),
    owner: 'rust-core',
    mode: 'typed-node-update-protocol',
    attemptedUpdates: updates.length,
    failedProviders: rustFrameworkPostExtractProviderErrors(rustCoreProfile),
  };

  for (const update of updates) {
    incrementRecordCount(diagnostics.providerCounts, update.provider);

    let skipReason: string | null = null;
    if (update.provider !== 'nestjs') {
      skipReason = 'unsupported-provider';
    } else if (update.updateKind !== 'route-name-prefix') {
      skipReason = 'unsupported-update-kind';
    } else if (update.nodeKind !== 'route') {
      skipReason = 'unsupported-node-kind';
    } else if (update.field !== 'name') {
      skipReason = 'unsupported-update-field';
    }

    if (skipReason) {
      diagnostics.skippedUpdates++;
      incrementRecordCount(diagnostics.skipReasons, skipReason);
      continue;
    }

    const node = queries.getNodeById(update.nodeId);
    if (!node) {
      diagnostics.skippedUpdates++;
      incrementRecordCount(diagnostics.skipReasons, 'node-not-found');
      continue;
    }

    if (
      node.kind !== update.nodeKind
      || node.filePath !== update.filePath
      || node.qualifiedName !== update.qualifiedName
    ) {
      diagnostics.skippedUpdates++;
      incrementRecordCount(diagnostics.skipReasons, 'identity-mismatch');
      continue;
    }

    if (node.name === update.newName) {
      diagnostics.skippedUpdates++;
      incrementRecordCount(diagnostics.skipReasons, 'no-op');
      continue;
    }

    queries.updateNode({
      ...node,
      name: update.newName,
      updatedAt: Date.now(),
    });
    diagnostics.appliedUpdates++;
    incrementRecordCount(diagnostics.appliedProviderCounts, update.provider);
  }

  return diagnostics;
}

// Re-export types for consumers
export * from './types';
// Storage building blocks for embedded/SDK consumers that drive the graph
// directly (open a DB, run prepared queries) rather than through the CodeGraph
// facade. Exposed from the package entry so they no longer require deep imports
// into dist/ (issue #354).
export { getDatabasePath, DatabaseConnection } from './db';
export { QueryBuilder } from './db/queries';
export {
  getCodeGraphDir,
  isInitialized,
  findNearestCodeGraphRoot,
  CODEGRAPH_DIR,
} from './directory';
export { IndexProgress, IndexResult, SyncResult } from './extraction';
export { IndexEngine } from './indexing/engine-selection';
export { detectLanguage, isLanguageSupported, isGrammarLoaded, getSupportedLanguages, initGrammars, loadGrammarsForLanguages, loadAllGrammars } from './extraction';
export { ResolutionResult } from './resolution';
export {
  CodeGraphError,
  FileError,
  ParseError,
  DatabaseError,
  SearchError,
  VectorError,
  ConfigError,
  Logger,
  setLogger,
  getLogger,
  silentLogger,
  defaultLogger,
} from './errors';
export { Mutex, processInBatches, debounce, throttle, MemoryMonitor } from './utils';
export { FileLock } from './indexing/file-lock';
export { FileWatcher, WatchOptions, PendingFile, LockUnavailableError } from './sync';
export { MCPServer } from './mcp';

function classifyRustImportResolutionFallbacks(refs: UnresolvedReference[]): {
  bindingLevelSymbolDisambiguation: number;
  unsupportedImportForm: number;
  unresolvedImportTarget: number;
} {
  const counts = {
    bindingLevelSymbolDisambiguation: 0,
    unsupportedImportForm: 0,
    unresolvedImportTarget: 0,
  };

  for (const ref of refs) {
    if (ref.referenceKind !== 'imports') continue;
    if (ref.language == null || !['javascript', 'jsx', 'typescript', 'tsx'].includes(ref.language)) continue;
    const name = ref.referenceName;
    if (name.startsWith('./') || name.startsWith('../') || name.includes('/')) {
      counts.unresolvedImportTarget += 1;
    } else if (/^[$_A-Za-z][$_A-Za-z0-9]*$/.test(name)) {
      counts.bindingLevelSymbolDisambiguation += 1;
    } else {
      counts.unsupportedImportForm += 1;
    }
  }

  return counts;
}

/**
 * Options for initializing a new CodeGraph project
 */
export interface InitOptions {
  /** Whether to run initial indexing after init */
  index?: boolean;

  /** Full-index engine to use when index is true. Defaults to rust-hybrid. */
  engine?: IndexEngine;

  /** Progress callback for indexing */
  onProgress?: (progress: IndexProgress) => void;
}

/**
 * Options for opening an existing CodeGraph project
 */
export interface OpenOptions {
  /** Whether to run sync if files have changed */
  sync?: boolean;

  /** Whether to run in read-only mode */
  readOnly?: boolean;
}

/**
 * Options for indexing
 */
export interface IndexOptions {
  /** Full-index engine to use. Defaults to rust-hybrid. */
  engine?: IndexEngine;

  /** Progress callback */
  onProgress?: (progress: IndexProgress) => void;

  /** Abort signal for cancellation */
  signal?: AbortSignal;

  /** Enable verbose logging (worker lifecycle, memory, timeouts) */
  verbose?: boolean;
}

/**
 * Main CodeGraph class
 *
 * Provides the primary interface for interacting with the code knowledge graph.
 */
export class CodeGraph {
  private db: DatabaseConnection;
  private queries: QueryBuilder;
  private projectRoot: string;
  private orchestrator: ExtractionOrchestrator;
  private resolver: ReferenceResolver;
  private graphManager: GraphQueryManager;
  private traverser: GraphTraverser;
  private contextBuilder: ContextBuilder;

  // Mutex for preventing concurrent indexing operations (in-process)
  private indexMutex = new Mutex();

  // File lock for preventing concurrent writes across processes (CLI, MCP, git hooks)
  private fileLock: FileLock;

  // File watcher for auto-sync on file changes
  private watcher: FileWatcher | null = null;

  private constructor(
    db: DatabaseConnection,
    queries: QueryBuilder,
    projectRoot: string
  ) {
    this.db = db;
    this.queries = queries;
    this.projectRoot = projectRoot;
    this.fileLock = new FileLock(
      path.join(projectRoot, '.zcodegraph', 'zcodegraph.lock')
    );
    this.orchestrator = new ExtractionOrchestrator(projectRoot, queries);
    this.resolver = createResolver(projectRoot, queries);
    this.graphManager = new GraphQueryManager(queries);
    this.traverser = new GraphTraverser(queries);
    this.contextBuilder = createContextBuilder(
      projectRoot,
      queries,
      this.traverser
    );
  }

  // ===========================================================================
  // Lifecycle Methods
  // ===========================================================================

  /**
   * Initialize a new CodeGraph project
   *
   * Creates the .CodeGraph directory, database, and configuration.
   *
   * @param projectRoot - Path to the project root directory
   * @param options - Initialization options
   * @returns A new CodeGraph instance
   */
  static async init(projectRoot: string, options: InitOptions = {}): Promise<CodeGraph> {
    await initGrammars();
    const resolvedRoot = path.resolve(projectRoot);

    // Check if already initialized
    if (isInitialized(resolvedRoot)) {
      throw new Error(`CodeGraph already initialized in ${resolvedRoot}`);
    }

    // Create directory structure
    createDirectory(resolvedRoot);

    // Initialize database
    const dbPath = getDatabasePath(resolvedRoot);
    const db = DatabaseConnection.initialize(dbPath);
    const queries = new QueryBuilder(db.getDb());

    const instance = new CodeGraph(db, queries, resolvedRoot);

    // Run initial indexing if requested
    if (options.index) {
      await instance.indexAll({ engine: options.engine, onProgress: options.onProgress });
    }

    return instance;
  }

  /**
   * Initialize synchronously (without indexing)
   */
  static initSync(projectRoot: string): CodeGraph {
    const resolvedRoot = path.resolve(projectRoot);

    // Check if already initialized
    if (isInitialized(resolvedRoot)) {
      throw new Error(`CodeGraph already initialized in ${resolvedRoot}`);
    }

    // Create directory structure
    createDirectory(resolvedRoot);

    // Initialize database
    const dbPath = getDatabasePath(resolvedRoot);
    const db = DatabaseConnection.initialize(dbPath);
    const queries = new QueryBuilder(db.getDb());

    return new CodeGraph(db, queries, resolvedRoot);
  }

  /**
   * Open an existing CodeGraph project
   *
   * @param projectRoot - Path to the project root directory
   * @param options - Open options
   * @returns A CodeGraph instance
   */
  static async open(projectRoot: string, options: OpenOptions = {}): Promise<CodeGraph> {
    await initGrammars();
    const resolvedRoot = path.resolve(projectRoot);

    // Check if initialized
    if (!isInitialized(resolvedRoot)) {
      throw new Error(`CodeGraph not initialized in ${resolvedRoot}. Run init() first.`);
    }

    // Validate directory structure
    const validation = validateDirectory(resolvedRoot);
    if (!validation.valid) {
      throw new Error(`Invalid CodeGraph directory: ${validation.errors.join(', ')}`);
    }

    // Open database
    const dbPath = getDatabasePath(resolvedRoot);
    const db = DatabaseConnection.open(dbPath);
    const queries = new QueryBuilder(db.getDb());

    const instance = new CodeGraph(db, queries, resolvedRoot);

    // Sync if requested
    if (options.sync) {
      await instance.sync();
    }

    return instance;
  }

  /**
   * Open synchronously (without sync)
   */
  static openSync(projectRoot: string): CodeGraph {
    const resolvedRoot = path.resolve(projectRoot);

    // Check if initialized
    if (!isInitialized(resolvedRoot)) {
      throw new Error(`CodeGraph not initialized in ${resolvedRoot}. Run init() first.`);
    }

    // Validate directory structure
    const validation = validateDirectory(resolvedRoot);
    if (!validation.valid) {
      throw new Error(`Invalid CodeGraph directory: ${validation.errors.join(', ')}`);
    }

    // Open database
    const dbPath = getDatabasePath(resolvedRoot);
    const db = DatabaseConnection.open(dbPath);
    const queries = new QueryBuilder(db.getDb());

    return new CodeGraph(db, queries, resolvedRoot);
  }

  /**
   * Check if a directory has been initialized as a CodeGraph project
   */
  static isInitialized(projectRoot: string): boolean {
    return isInitialized(path.resolve(projectRoot));
  }

  /**
   * Close the CodeGraph instance and release resources
   */
  close(): void {
    this.unwatch();
    // close() is intentionally synchronous: the graceful worker owns a
    // separate DB connection and can finish its current batch after we close.
    void EmbeddingRunner.shutdownDatabase(this.db.getPath()).catch(() => {
      /* worker lifecycle failures must not make graph close fail */
    });
    // Release the index-write lease if held (never deletes the stable lock file).
    // close() cannot await. Preserve its synchronous best-effort contract while
    // consuming native release failures; closeAndWait() is the reporting API.
    void this.fileLock.release().catch(() => {});
    this.db.close();
  }

  /**
   * Quiesce graph writes, close the embedding worker and release the DB.
   * Unlike legacy close(), the returned promise covers the complete shutdown.
   */
  async closeAndWait(): Promise<void> {
    this.unwatch();
    await this.indexMutex.withLock(async () => {
      let cleanupError: unknown;
      let cleanupFailed = false;
      try {
        await EmbeddingRunner.shutdownDatabase(this.db.getPath());
      } catch (error) {
        cleanupError = error;
        cleanupFailed = true;
      }
      try {
        await this.fileLock.release();
      } catch (error) {
        if (!cleanupFailed) {
          cleanupError = error;
          cleanupFailed = true;
        }
      }
      try {
        // Every cleanup runs, but a later close error must not replace the
        // first shutdown or native-release failure observed by the caller.
        this.db.close();
      } catch (error) {
        if (!cleanupFailed) {
          cleanupError = error;
          cleanupFailed = true;
        }
      }
      if (cleanupFailed) throw cleanupError;
    });
  }

  /**
   * Close the stale SQLite connection and reopen a fresh one to the same
   * database file, rebuilding all internal objects that hold references to
   * the old connection.
   *
   * Used by {@link ToolHandler.execute} when it detects a SQLite corruption
   * error (Issue #679): after CLI `zcodegraph index` rebuilds the `.codegraph/
   * codegraph.db` file out from under the MCP server's long-lived
   * `CodeGraph` instance, the old connection is stale. Calling `reopen()`
   * picks up the new file without restarting the process.
   *
   * The file watcher is stopped before closing (so it doesn't try to write
   * to a closing handle) and NOT restarted — the caller is responsible for
   * restarting it if needed. The file lock is NOT released — the MCP server
   * still owns it.
   */
  async reopen(): Promise<void> {
    await this.indexMutex.withLock(async () => {
      this.unwatch();
      await EmbeddingRunner.shutdownDatabase(getDatabasePath(this.projectRoot));
      const replacementGate = await acquireExclusiveReplacementGate(getDatabasePath(this.projectRoot));
      try {
        this.db.close();
        this.reopenDatabaseAfterExternalIndex();
      } finally {
        await replacementGate.release();
      }
    });
  }

  /**
   * Get the project root directory
   */
  getProjectRoot(): string {
    return this.projectRoot;
  }

  // ===========================================================================
  // Indexing
  // ===========================================================================

  /**
   * Index all files in the project
   *
   * Uses a mutex to prevent concurrent indexing operations.
   */
  async indexAll(options: IndexOptions = {}): Promise<IndexResult> {
    const engine = options.engine ?? 'rust-hybrid';
    if (engine === 'rust' || engine === 'rust-hybrid') {
      return this.indexExternalEngine(engine, options);
    }

    return this.indexMutex.withLock(() => this.fileLock.withLock(async () => {
      try {
        const before = this.queries.getNodeAndEdgeCount();
        const result = await this.orchestrator.indexAll(options.onProgress, options.signal, options.verbose);

        // Re-detect frameworks now that the index is populated. The resolver
        // is constructed with createResolver() before any files exist, so
        // framework resolvers whose detect() consults the indexed file list
        // (e.g. UIKit/SwiftUI scanning for imports, swift-objc-bridge looking
        // for both Swift and ObjC files) all return false on that initial pass
        // and silently drop themselves. Re-initializing here gives them a
        // chance to see the actual project before resolution runs.
        if (result.success && result.filesIndexed > 0) {
          this.resolver.initialize();
          // Cross-file finalization (e.g. NestJS RouterModule prefixes). Runs
          // before resolution so updated names show up in subsequent reads.
          this.resolver.runPostExtract();
        }

        // Resolve references to create call/import/extends edges
        if (result.success && result.filesIndexed > 0) {
          // Get count without loading all refs into memory
          const unresolvedCount = this.queries.getUnresolvedReferencesCount();

          options.onProgress?.({
            phase: 'resolving',
            current: 0,
            total: unresolvedCount,
          });

          await this.resolveReferencesBatched((current, total) => {
            options.onProgress?.({
              phase: 'resolving',
              current,
              total,
            });
          });
        }

        // Refresh planner stats + checkpoint the WAL after bulk writes.
        // Cheap and non-blocking; never load-bearing for correctness.
        if (result.success && result.filesIndexed > 0) {
          this.db.runMaintenance();
        }

        // The orchestrator only sees extraction-phase counts; resolution and
        // synthesizer edges (often >50% of the graph on JVM repos) come later.
        // Recompute against the DB so the CLI summary reports the true totals.
        if (result.success && result.filesIndexed > 0) {
          const after = this.queries.getNodeAndEdgeCount();
          result.nodesCreated = after.nodes - before.nodes;
          result.edgesCreated = after.edges - before.edges;
        }

        // Stamp the index with the engine that built it, so `zcodegraph status`
        // and `zcodegraph upgrade` can recommend a re-index when the running
        // engine produces richer extraction than the one on disk. Only on a
        // real full index — a sync touches a subset, so it must NOT advance the
        // extraction stamp (the bulk would still be stale). See extraction-version.ts.
        if (result.success && result.filesIndexed > 0) {
          try {
            this.queries.setMetadata('indexed_with_engine', 'typescript');
            this.queries.setMetadata('indexed_with_engine_version', CodeGraphPackageVersion);
            this.queries.setMetadata('indexed_with_version', CodeGraphPackageVersion);
            this.queries.setMetadata('indexed_with_extraction_version', String(EXTRACTION_VERSION));
          } catch { /* metadata is advisory — never fail an index over it */ }
        }

        return result;
      } catch (error) {
        if (error instanceof Error && error.message.includes('CodeGraph database is locked by another process')) {
          return { success: false, filesIndexed: 0, filesSkipped: 0, filesErrored: 0, nodesCreated: 0, edgesCreated: 0, errors: [{ message: 'Could not acquire file lock - another process may be indexing', severity: 'error' as const }], durationMs: 0 };
        }
        throw error;
      }
    }));
  }

  private static async openForJavaFinalization(
    projectRoot: string,
    token: ReturnType<typeof issueJavaFinalizationToken>,
  ): Promise<CodeGraph> {
    await initGrammars();
    const resolvedRoot = path.resolve(projectRoot);
    const db = DatabaseConnection.openForJavaFinalization(
      getDatabasePath(resolvedRoot),
      token,
    );
    const queries = new QueryBuilder(db.getDb());
    const graph = new CodeGraph(db, queries, resolvedRoot);
    graph.orchestrator.allowPrivateV1ReplacementForFinalization();
    return graph;
  }

  /** Internal committed-reader composition; not a package/public graph entry. */
  private async indexExternalEngine(engine: 'rust' | 'rust-hybrid', options: IndexOptions): Promise<IndexResult> {
    return this.indexExternalEngineForEvaluation(engine, options, {});
  }

  /** Internal evaluation composition; production callers provide no overrides. */
  private async indexExternalEngineForEvaluation(
    engine: 'rust' | 'rust-hybrid',
    options: IndexOptions,
    dependencies: {
      openFinalizationGraph?: typeof CodeGraph.openForJavaFinalization;
      openFinalizationVerifier?: typeof DatabaseConnection.openForJavaFinalizationVerification;
      openFinalizationFailureWriter?: typeof DatabaseConnection.openForJavaFinalization;
      runIndexer?: typeof runRustIndexerBorrowingGate;
      acquireReplacementGate?: typeof acquireExclusiveReplacementGate;
      prepareExternalIndex?: () => void;
      rebuildQueue?: typeof rebuildEmbeddingQueue;
      releaseReplacementGate?: () => Promise<void>;
      reopenDatabase?: () => void;
      markFailed?: (token: ReturnType<typeof issueJavaFinalizationToken>) => void;
    },
  ): Promise<IndexResult> {
    return this.indexMutex.withLock(() => this.fileLock.withLock(async () => {
      // A completed batch is not a replacement barrier: the local worker must
      // exit and close its DB/vec0 handles before the Rust child may promote.
      await EmbeddingRunner.shutdownDatabase(getDatabasePath(this.projectRoot));
      const replacementGate = await (dependencies.acquireReplacementGate ?? acquireExclusiveReplacementGate)(
        getDatabasePath(this.projectRoot),
      );
      let promoted = false;
      const finalizationToken = issueJavaFinalizationToken(crypto.randomUUID(), '1');
      let completed = false;
      let resultToReturn: IndexResult | undefined;
      let cleanupError: unknown;
      let hasCleanupError = false;
      let originalError: unknown;
      let hasOriginalError = false;
      const reopenDatabase = () => (
        dependencies.reopenDatabase ?? (() => this.reopenDatabaseAfterExternalIndex())
      )();
      try {
        (dependencies.prepareExternalIndex ?? (() => this.unwatch()))();
        this.db.close();
        const result = await (dependencies.runIndexer ?? runRustIndexerBorrowingGate)(this.projectRoot, {
          verbose: options.verbose,
          onProgress: options.onProgress,
          javaFinalization: finalizationToken,
        });
        promoted = result.success;
        if (!result.success) {
          resultToReturn = result;
          return result;
        }

        const cg = await (dependencies.openFinalizationGraph ?? CodeGraph.openForJavaFinalization)(
          this.projectRoot,
          finalizationToken,
        );
        try {
          let fallbackResult: Awaited<ReturnType<typeof cg.indexFallbackFiles>> | null = null;
          const hybridPlan = engine === 'rust-hybrid' ? planRustHybridAssignments(this.projectRoot) : null;
          let runtimeHybridPlan = engine === 'rust-hybrid' && hybridPlan
            ? mergeRustOwnedGapDiagnostics(hybridPlan, result.errors as RustOwnedPerFileGapDiagnostic[])
            : hybridPlan;

          if (engine === 'rust-hybrid' && runtimeHybridPlan && runtimeHybridPlan.fallbackFiles.length > 0) {
            fallbackResult = await cg.indexFallbackFiles(runtimeHybridPlan.fallbackFiles);
            if (fallbackResult.missingFallbackFileCount > 0) {
              runtimeHybridPlan = mergeMissingFallbackDiagnostics(runtimeHybridPlan, fallbackResult);
            }
            if (!fallbackResult.success) {
              throw new Error('Java finalization fallback failed before the graph was complete.');
            }
            result.filesIndexed += fallbackResult.filesIndexed;
            result.filesSkipped += fallbackResult.filesSkipped;
            result.filesErrored += fallbackResult.filesErrored;
            result.nodesCreated += fallbackResult.nodesCreated;
            result.edgesCreated += fallbackResult.edgesCreated;
            result.errors.push(...fallbackResult.errors);
          }

          const finalizationStarted = Date.now();
          const finalized = await cg.finalizeRustIndex(
            (current, total) => {
              options.onProgress?.({
                phase: 'resolving',
                current,
                total,
              });
            },
            undefined,
            result.profile,
          );
          if (engine === 'rust-hybrid') {
            cg.markRustHybridIndex(buildRustHybridMetadataFromPlan(runtimeHybridPlan ?? planRustHybridAssignments(this.projectRoot)));
          }
          result.nodesCreated += finalized.nodesCreated;
          result.edgesCreated += finalized.edgesCreated;
          result.profile = {
            rustCore: result.profile,
            ...(fallbackResult ? {
              typescriptFallbackAppend: {
                durationMs: fallbackResult.durationMs,
                fallbackFileCount: fallbackResult.fallbackFileCount,
                missingFallbackFileCount: fallbackResult.missingFallbackFileCount,
                missingFallbackByLanguage: fallbackResult.missingFallbackByLanguage,
                errorTaxonomy: fallbackResult.errorTaxonomy,
              },
            } : {}),
            finalize: finalized.profile,
            typescriptFinalizationMs: Date.now() - finalizationStarted,
          };
          const queueRows = (dependencies.rebuildQueue ?? rebuildEmbeddingQueue)(cg.db.getDb());
          const verifier = (
            dependencies.openFinalizationVerifier
            ?? DatabaseConnection.openForJavaFinalizationVerification
          )(
            getDatabasePath(this.projectRoot),
            finalizationToken,
          );
          let hasVerificationError = false;
          try {
            const queue = verifier.getDb();
            const expected = queue.prepare(
              'SELECT path, content_hash FROM files ORDER BY path, content_hash',
            ).all() as Array<{ path: string; content_hash: string }>;
            const actual = queue.prepare(
              'SELECT file_path, content_hash, status, attempts, last_error, model_version, ' +
              'enqueued_at, started_at, finished_at, worker_id, heartbeat_at ' +
              'FROM embedding_queue ORDER BY file_path, content_hash',
            ).all() as Array<{
              file_path: string;
              content_hash: string;
              status: string;
              attempts: number;
              last_error: string | null;
              model_version: string | null;
              enqueued_at: number;
              started_at: number | null;
              finished_at: number | null;
              worker_id: string | null;
              heartbeat_at: number | null;
            }>;
            const exactPairs = actual.length === expected.length && actual.every((row, index) =>
              row.file_path === expected[index]?.path &&
              row.content_hash === expected[index]?.content_hash
            );
            const initialRows = actual.every((row) =>
              row.status === 'pending' && row.attempts === 0 &&
              Number.isSafeInteger(row.enqueued_at) && row.enqueued_at > 0 &&
              row.last_error === null && row.model_version === null &&
              row.started_at === null && row.finished_at === null &&
              row.worker_id === null && row.heartbeat_at === null
            );
            if (queueRows !== expected.length || !exactPairs || !initialRows) {
              throw new Error(
                'Java finalization queue reconciliation requires exactly one initial pending ' +
                'row per current file, with no extras, missing, or non-initial fields.',
              );
            }
          } catch (error) {
            hasVerificationError = true;
            throw error;
          } finally {
            try {
              verifier.close();
            } catch (error) {
              // Reconciliation evidence remains primary when close also fails.
              if (!hasVerificationError) throw error;
            }
          }
          cg.db.commitJavaFinalizationComplete();
          completed = true;
          cg.close();
          return result;
        } catch (error) {
          if (!completed) {
            try {
              cg.close();
            } catch {
              // The finalization failure remains the primary error.
            }
          }
          throw error;
        }
        if (!completed) cg.close();
      } catch (error) {
        originalError = error;
        hasOriginalError = true;
      } finally {
        if (!promoted && !completed) {
          try {
            this.db.close();
            reopenDatabase();
          } catch (error) {
            cleanupError = error;
            hasCleanupError = true;
          }
        }
        let closeError: unknown;
        let hasCloseError = false;
        if (promoted && !completed) {
          try {
            this.db.close();
          } catch (error) {
            closeError = error;
            hasCloseError = true;
          }
        }
        try {
          if (promoted && !completed) {
            if (dependencies.markFailed) {
              dependencies.markFailed(finalizationToken);
            } else {
              const failed = (
                dependencies.openFinalizationFailureWriter
                ?? DatabaseConnection.openForJavaFinalization
              )(
                getDatabasePath(this.projectRoot),
                finalizationToken,
              );
              try {
                failed.commitJavaFinalizationFailed();
              } finally {
                failed.close();
              }
            }
          }
          if (completed && !hasOriginalError) reopenDatabase();
        } catch (error) {
          cleanupError = error;
          hasCleanupError = true;
        } finally {
          if (hasCloseError && !hasCleanupError) {
            cleanupError = closeError;
            hasCleanupError = true;
          }
          try {
            await (dependencies.releaseReplacementGate ?? (() => replacementGate.release()))();
          } catch (error) {
            if (!hasCleanupError) {
              cleanupError = error;
              hasCleanupError = true;
            }
          }
        }
        if (hasOriginalError) throw originalError;
        if (hasCleanupError) throw cleanupError;
        if (resultToReturn) {
          return resultToReturn;
        }
      }
      if (hasOriginalError) throw originalError;
      if (hasCleanupError) throw cleanupError;
      throw new Error('External index exited without a result or error.');
    }));
  }

  getEmbeddingQueueSnapshot(): EmbeddingQueueSnapshotEntry[] {
    return getEmbeddingQueueSnapshot(this.db.getDb());
  }

  private reopenDatabaseAfterExternalIndex(): void {
    const db = DatabaseConnection.open(getDatabasePath(this.projectRoot));
    const queries = new QueryBuilder(db.getDb());
    this.db = db;
    this.queries = queries;
    this.orchestrator = new ExtractionOrchestrator(this.projectRoot, queries);
    this.resolver = createResolver(this.projectRoot, queries);
    this.graphManager = new GraphQueryManager(queries);
    this.traverser = new GraphTraverser(queries);
    this.contextBuilder = createContextBuilder(
      this.projectRoot,
      queries,
      this.traverser
    );
  }

  /**
   * Index specific files
   *
   * Uses a mutex to prevent concurrent indexing operations.
   */
  async indexFiles(filePaths: string[]): Promise<IndexResult> {
    return this.indexMutex.withLock(() => this.fileLock.withLock(async () => {
      try {
        const preflight = this.orchestrator.preflightJavaWritesForEvaluation(filePaths);
        if (preflight) {
          return {
            success: false,
            filesIndexed: 0,
            filesSkipped: 0,
            filesErrored: filePaths.length,
            nodesCreated: 0,
            edgesCreated: 0,
            errors: [javaPreflightError(preflight)],
            durationMs: 0,
          };
        }
        const plannedFilePaths = normalizeJavaWritePlan(this.projectRoot, filePaths);
        await initGrammars();
        const neededLanguages = [...new Set(plannedFilePaths.map((filePath) => detectLanguage(filePath)))];
        await loadGrammarsForLanguages(neededLanguages);
        return this.orchestrator.indexFiles(plannedFilePaths);
      } catch (error) {
        if (error instanceof Error && error.message.includes('CodeGraph database is locked by another process')) {
          return { success: false, filesIndexed: 0, filesSkipped: 0, filesErrored: 0, nodesCreated: 0, edgesCreated: 0, errors: [{ message: 'Could not acquire file lock - another process may be indexing', severity: 'error' as const }], durationMs: 0 };
        }
        throw error;
      }
    }));
  }

  /**
   * Append TypeScript-owned fallback files into the currently open graph.
   *
   * @internal
   *
   * Internal rust-hybrid runtime hook: this deliberately indexes only the
   * provided files, does not clear existing Rust-owned data, and does not run
   * TypeScript finalization. The CLI runs finalization once after Rust + fallback
   * writes have both completed.
   */
  async indexFallbackFiles(filePaths: string[]): Promise<IndexResult & {
    fallbackFileCount: number;
    missingFallbackFileCount: number;
    missingFallbackByLanguage: Record<string, number>;
    errorTaxonomy: Record<string, number>;
  }> {
    const started = Date.now();
    const existingFilePaths: string[] = [];
    const missingFallbackByLanguage: Record<string, number> = {};
    const missingErrors = [];
    const preflight = this.orchestrator.preflightJavaWritesForEvaluation(filePaths);
    if (preflight) {
      return {
        success: false,
        filesIndexed: 0,
        filesSkipped: 0,
        filesErrored: filePaths.length,
        nodesCreated: 0,
        edgesCreated: 0,
        errors: [javaPreflightError(preflight)],
        fallbackFileCount: filePaths.length,
        missingFallbackFileCount: 0,
        missingFallbackByLanguage: {},
        errorTaxonomy: { [preflight.code]: 1 },
        durationMs: Date.now() - started,
      };
    }

    for (const filePath of normalizeJavaWritePlan(this.projectRoot, filePaths)) {
      const absolutePath = path.isAbsolute(filePath) ? filePath : path.join(this.projectRoot, filePath);
      if (fs.existsSync(absolutePath)) {
        existingFilePaths.push(filePath);
        continue;
      }

      const language = detectLanguage(filePath);
      missingFallbackByLanguage[language] = (missingFallbackByLanguage[language] ?? 0) + 1;
      missingErrors.push({
        message: `Planned TypeScript fallback file is missing: ${filePath}`,
        filePath,
        severity: 'warning' as const,
        code: 'language-level-fallback-missing-file',
      });
    }

    const result = existingFilePaths.length > 0
      ? await this.indexFiles(existingFilePaths)
      : {
        success: true,
        filesIndexed: 0,
        filesSkipped: 0,
        filesErrored: 0,
        nodesCreated: 0,
        edgesCreated: 0,
        errors: [],
        durationMs: 0,
      };
    const errorTaxonomy: Record<string, number> = {};
    const errors = [...result.errors, ...missingErrors];
    for (const err of errors) {
      const key = err.code ?? (err.severity === 'warning' ? 'warning' : 'unknown');
      errorTaxonomy[key] = (errorTaxonomy[key] ?? 0) + 1;
    }
    return {
      ...result,
      filesErrored: result.filesErrored + missingErrors.length,
      errors,
      fallbackFileCount: filePaths.length,
      missingFallbackFileCount: missingErrors.length,
      missingFallbackByLanguage,
      errorTaxonomy,
      durationMs: Date.now() - started,
    };
  }

  /**
   * Sync with current file state (incremental update)
   *
   * Uses a mutex to prevent concurrent indexing operations.
   */
  async sync(options: IndexOptions = {}): Promise<SyncResult> {
    return this.indexMutex.withLock(async () => {
      try {
        return await this.fileLock.withLock(async () => {
          const result = await this.orchestrator.sync(options.onProgress);

          // Cross-file finalization (e.g. NestJS RouterModule prefixes). Run on
          // every sync that touched files so edits to `app.module.ts` propagate
          // to controllers in unchanged files. The pass is idempotent and cheap
          // (regex over *.module.ts only).
          if (result.filesAdded > 0 || result.filesModified > 0) {
            this.resolver.runPostExtract();
          }

          // Resolve references if files were updated
          if (result.filesAdded > 0 || result.filesModified > 0) {
            if (result.changedFilePaths) {
              // Scope resolution to changed files (git fast path — bounded set)
              const unresolvedRefs = this.queries.getUnresolvedReferencesByFiles(result.changedFilePaths);

              options.onProgress?.({
                phase: 'resolving',
                current: 0,
                total: unresolvedRefs.length,
              });

              this.resolver.resolveAndPersist(unresolvedRefs, (current, total) => {
                options.onProgress?.({
                  phase: 'resolving',
                  current,
                  total,
                });
              });
            } else {
              // No git info — use batched resolution to avoid OOM
              const unresolvedCount = this.queries.getUnresolvedReferencesCount();

              options.onProgress?.({
                phase: 'resolving',
                current: 0,
                total: unresolvedCount,
              });

              await this.resolveReferencesBatched((current, total) => {
                options.onProgress?.({
                  phase: 'resolving',
                  current,
                  total,
                });
              });
            }
          }

          // Refresh planner stats + checkpoint the WAL after bulk writes.
          if (result.filesAdded > 0 || result.filesModified > 0 || result.filesRemoved > 0) {
            this.db.runMaintenance();
          }

          return result;
        });
      } catch (error) {
        // Preserve only acquisition's non-blocking compatibility behavior.
        // Once acquired, sync/finalization errors still reach the caller.
        if (!(error instanceof IndexWriteLeaseBusyError)) throw error;
        return { filesChecked: 0, filesAdded: 0, filesModified: 0, filesRemoved: 0, nodesUpdated: 0, durationMs: 0 };
      }
    });
  }

  /**
   * Check if an indexing operation is currently in progress
   */
  isIndexing(): boolean {
    return this.indexMutex.isLocked();
  }

  // ===========================================================================
  // File Watching
  // ===========================================================================

  /**
   * Start watching for file changes and auto-syncing.
   *
   * Uses native OS file events (FSEvents on macOS, inotify on Linux 19+,
   * ReadDirectoryChangesW on Windows) with debouncing to avoid thrashing.
   *
   * @param options - Watch options (debounce delay, callbacks)
   * @returns true if watching started successfully
   */
  watch(options: WatchOptions = {}): boolean {
    if (this.watcher?.isActive()) return true;

    this.watcher = new FileWatcher(
      this.projectRoot,
      async () => {
        const result = await this.sync();
        // sync() returns this exact zero-shape iff it failed to acquire the
        // file lock (a real empty sync always has filesChecked > 0 because
        // scanDirectory ran). Surface that to the watcher as a typed error
        // so it keeps pendingFiles + reschedules instead of clearing them
        // (#449).
        if (result.filesChecked === 0 && result.durationMs === 0) {
          throw new LockUnavailableError();
        }
        // 1-4-29 Q2: opt-in watcher hook. Enqueue the just-synced files onto
        // embedding_queue and nudge the worker. Skipped entirely unless
        // ZCG_ENABLE_EMBEDDING=1 (env) — the hook itself is cheap
        // (INSERT OR IGNORE per row) but the worker it spawns adds ~264MB,
        // so the whole pipeline is opt-in.
        if (embeddingEnabled() && result.changedFilePaths && result.changedFilePaths.length > 0) {
          this.enqueueEmbeddingForChangedFiles(result.changedFilePaths);
        }
        const filesChanged = result.filesAdded + result.filesModified + result.filesRemoved;
        return { filesChanged, durationMs: result.durationMs };
      },
      options
    );

    return this.watcher.start();
  }

  /**
   * Enqueue a batch of just-synced files onto `embedding_queue` and nudge
   * the embed worker. Internal helper shared by the watch hook and by
   * `zcodegraph index --with-embeddings` (1-4-29).
   *
   * The content hash comes from the `files` table (post-sync state) so the
   * queue's `(file_path, content_hash)` PK deduplicates repeat syncs of
   * byte-identical content (ADR-0009 D3).
   *
   * Fire-and-forget: any failure to reach the queue (e.g. vec0 missing)
   * only affects the embedding side-channel; sync itself is unaffected.
   */
  private enqueueEmbeddingForChangedFiles(filePaths: string[]): void {
    if (filePaths.length === 0) return;
    const vec0Path = getDefaultVec0Path(this.projectRoot);
    if (!vec0Path) {
      // vec0 missing — surface once via debug log; we don't fail sync. The
      // worker will surface `embedding-vec0-load-failed` on next drain.
      return;
    }
    const stmt = this.db.getDb().prepare(
      'SELECT path, content_hash FROM files WHERE path = ?',
    );
    const entries: Array<{ filePath: string; contentHash: string }> = [];
    for (const p of filePaths) {
      const row = stmt.get(p) as { path: string; content_hash: string } | undefined;
      if (!row) continue;
      entries.push({ filePath: row.path, contentHash: row.content_hash });
    }
    if (entries.length === 0) return;
    enqueueEmbeddingBatch(this.db.getDb(), entries);
    EmbeddingRunner.forDatabase({
      dbPath: this.db.getPath(),
      projectRoot: this.projectRoot,
      vec0Path,
    }).notifyEnqueued();
  }

  /**
   * Resume work persisted by a short-lived CLI process. A single indexed
   * existence check keeps normal MCP startup cheap and preserves lazy worker
   * startup when embedding is disabled, vec0 is absent, or no work exists.
   */
  resumePendingEmbeddings(): boolean {
    if (!embeddingEnabled()) return false;
    const pending = this.db.getDb().prepare(
      "SELECT 1 FROM embedding_queue WHERE status IN ('pending', 'in_progress') LIMIT 1",
    ).get();
    if (!pending) return false;
    const vec0Path = getDefaultVec0Path(this.projectRoot);
    if (!vec0Path) return false;
    EmbeddingRunner.forDatabase({
      dbPath: this.db.getPath(),
      projectRoot: this.projectRoot,
      vec0Path,
    }).notifyEnqueued();
    return true;
  }

  /**
   * Read-repair entry point used by `zcodegraph_search` (1-4-29 Q3). For
   * each hit file path, compares the current `files.content_hash` against
   * the newest `embedding_queue` row; files with no row or a mismatched hash
   * get a fresh `pending` row, and the worker is nudged. A failed row for
   * the current hash stays terminal; content changes create a new attempt.
   * Returns the number of rows actually enqueued (0 when the pipeline is
   * disabled or vec0 is missing).
   *
   * Cheap: one indexed SELECT per hit file, no I/O on the source files.
   */
  enqueueEmbeddingReadRepair(hitPaths: string[]): number {
    if (!embeddingEnabled()) return 0;
    if (hitPaths.length === 0) return 0;
    const vec0Path = getDefaultVec0Path(this.projectRoot);
    if (!vec0Path) return 0;

    const uniquePaths = Array.from(new Set(hitPaths));
    const fileHashStmt = this.db.getDb().prepare(
      'SELECT path, content_hash FROM files WHERE path = ?',
    );
    const queueStmt = this.db.getDb().prepare(
      `SELECT content_hash, status FROM embedding_queue
        WHERE file_path = ?
        ORDER BY enqueued_at DESC LIMIT 1`,
    );

    const toEnqueue: Array<{ filePath: string; contentHash: string }> = [];
    for (const p of uniquePaths) {
      const fileRow = fileHashStmt.get(p) as { path: string; content_hash: string } | undefined;
      if (!fileRow) continue;
      const queueRow = queueStmt.get(p) as { content_hash: string; status: string } | undefined;
      if (!queueRow || queueRow.content_hash !== fileRow.content_hash) {
        toEnqueue.push({ filePath: fileRow.path, contentHash: fileRow.content_hash });
      }
    }
    if (toEnqueue.length === 0) return 0;
    const inserted = enqueueEmbeddingBatch(this.db.getDb(), toEnqueue, Date.now());
    EmbeddingRunner.forDatabase({
      dbPath: this.db.getPath(),
      projectRoot: this.projectRoot,
      vec0Path,
    }).notifyEnqueued();
    return inserted;
  }

  /**
   * Public surface for `zcodegraph index --with-embeddings` /
   * `--wait-embeddings`. Enqueues every row in `files` (current
   * content_hash) and optionally blocks until the worker drains the queue.
   *
   * Returns the number of rows actually inserted (excluding dedup no-ops)
   * when `wait=false`, or the worker's drain counters when `wait=true`.
   */
  async runEmbeddingPipeline(options: {
    wait: boolean;
    permanentFailureOnModelMissing?: boolean;
  }): Promise<{ enqueued: number; processed?: number; failed?: number }> {
    const enqueued = await this.enqueueEmbeddings();
    if (!options.wait) return { enqueued };
    const r = await this.drainEmbeddings(options.permanentFailureOnModelMissing ?? options.wait);
    return { enqueued, processed: r.processed, failed: r.failed };
  }

  /** @internal Synchronous queue write belonging to the index operation. */
  async enqueueEmbeddings(): Promise<number> {
    const vec0Path = getDefaultVec0Path(this.projectRoot);
    if (!vec0Path) {
      throw new Error(
        'sqlite-vec vec0 extension not found. Set ZCG_VEC0_PATH, or drop ' +
        'vec0.{dll,so,dylib} under <projectRoot>/.zcodegraph/models/. ' +
        'See docs/decisions/ZJ-0009-async-embedding-pipeline.md.',
      );
    }
    const rows = this.db.getDb()
      .prepare('SELECT path, content_hash FROM files')
      .all() as Array<{ path: string; content_hash: string }>;
    return enqueueEmbeddingBatch(this.db.getDb(), rows.map((r) => ({ filePath: r.path, contentHash: r.content_hash })));
  }

  /** @internal Independent worker drain; never holds the index-write lease. */
  async drainEmbeddings(permanentFailureOnModelMissing = true): Promise<{ processed: number; failed: number }> {
    const vec0Path = getDefaultVec0Path(this.projectRoot);
    if (!vec0Path) throw new Error('sqlite-vec vec0 extension not found.');
    const runner = EmbeddingRunner.forDatabase({
      dbPath: this.db.getPath(),
      projectRoot: this.projectRoot,
      vec0Path,
      permanentFailureOnModelMissing,
    });
    return runner.drainAndExit();
  }

  /**
   * Stop watching for file changes.
   */
  unwatch(): void {
    if (this.watcher) {
      this.watcher.stop();
      this.watcher = null;
    }
  }

  /**
   * Check if the file watcher is active.
   */
  isWatching(): boolean {
    return this.watcher?.isActive() ?? false;
  }

  /**
   * Files seen by the file watcher since the last successful sync —
   * the per-file "stale" signal MCP tools attach to responses so an agent
   * can fall back to {@link Read} for just the affected file without
   * waiting for a debounced sync to complete (issue #403).
   *
   * Returns an empty list when the watcher isn't active, or no events have
   * arrived. Each entry includes `firstSeenMs` and `lastSeenMs` (wall-clock
   * `Date.now()` values) so callers can render "edited Nms ago", plus an
   * `indexing` flag indicating whether the in-flight sync (if any) will
   * absorb that file.
   */
  getPendingFiles(): PendingFile[] {
    return this.watcher?.getPendingFiles() ?? [];
  }

  /**
   * Resolves once the file watcher has installed its watch set. Useful for
   * tests that need a deterministic boundary before asserting on
   * `getPendingFiles()`. Resolves immediately when no watcher is active.
   */
  waitUntilWatcherReady(timeoutMs?: number): Promise<void> {
    return this.watcher ? this.watcher.waitUntilReady(timeoutMs) : Promise.resolve();
  }

  /**
   * Get files that have changed since last index
   */
  getChangedFiles(): { added: string[]; modified: string[]; removed: string[] } {
    return this.orchestrator.getChangedFiles();
  }

  /**
   * Most recent index timestamp (ms since epoch) across all tracked files, or
   * null when nothing is indexed yet. Lets library consumers check index
   * freshness without shelling out to `zcodegraph status --json`. (#329)
   */
  getLastIndexedAt(): number | null {
    return this.queries.getLastIndexedAt();
  }

  /**
   * Which engine built the current index: the package version + extraction
   * version stamped at the last full `indexAll`. Either field is null for an
   * index built before stamping existed (treated as stale). See
   * `extraction-version.ts` and `isIndexStale()`.
   */
  getIndexBuildInfo(): {
    version: string | null;
    extractionVersion: number | null;
    engine: string | null;
    engineVersion: string | null;
    hybrid: unknown | null;
  } {
    const engine = this.queries.getMetadata('indexed_with_engine');
    const engineVersion = this.queries.getMetadata('indexed_with_engine_version');
    const version = this.queries.getMetadata('indexed_with_version');
    const ev = this.queries.getMetadata('indexed_with_extraction_version');
    const hybridRaw = this.queries.getMetadata('indexed_with_hybrid_metadata');
    const parsed = ev != null ? parseInt(ev, 10) : NaN;
    let hybrid: unknown | null = null;
    if (hybridRaw != null) {
      try {
        hybrid = JSON.parse(hybridRaw);
      } catch {
        hybrid = { error: 'Failed to parse rust-hybrid metadata' };
      }
    }
    return { version, extractionVersion: Number.isFinite(parsed) ? parsed : null, engine, engineVersion, hybrid };
  }

  /**
   * Stamp a Rust-built index with the Phase 1 hybrid contract. The CLI owns the
   * temporary engine selection path; this only writes advisory metadata into the
   * existing project_metadata table.
   */
  markRustHybridIndex(metadata: unknown): void {
    this.queries.setMetadata('indexed_with_engine', 'rust-hybrid');
    this.queries.setMetadata('indexed_with_hybrid_metadata', JSON.stringify(metadata));
  }

  /**
   * True when the on-disk index was built by an engine whose extraction is
   * older than the one now running — i.e. a re-index would add data a migration
   * can't backfill. False when there's no index yet (nothing to refresh) or the
   * stamp is current. This is the signal behind `zcodegraph status`'s re-index
   * hint and `zcodegraph upgrade`'s reminder.
   */
  isIndexStale(): boolean {
    if (this.queries.getLastIndexedAt() == null) return false;
    const { extractionVersion } = this.getIndexBuildInfo();
    return extractionVersion == null || extractionVersion < EXTRACTION_VERSION;
  }

  /**
   * Extract nodes and edges from source code (without storing)
   */
  extractFromSource(filePath: string, source: string): ExtractionResult {
    return extractFromSource(filePath, source);
  }

  // ===========================================================================
  // Reference Resolution
  // ===========================================================================

  /**
   * Resolve unresolved references and create edges
   *
   * This method takes unresolved references from extraction and attempts
   * to resolve them using multiple strategies:
   * - Framework-specific patterns (React, Express, Laravel)
   * - Import-based resolution
   * - Name-based symbol matching
   */
  resolveReferences(onProgress?: (current: number, total: number) => void): ResolutionResult {
    // Get all unresolved references from the database
    const unresolvedRefs = this.queries.getUnresolvedReferences();
    return this.resolver.resolveAndPersist(unresolvedRefs, onProgress);
  }

  /**
   * Resolve references in batches to keep memory bounded on large codebases.
   * Processes chunks of unresolved refs, persisting results after each batch.
   */
  async resolveReferencesBatched(onProgress?: (current: number, total: number) => void): Promise<ResolutionResult> {
    return this.resolver.resolveAndPersistBatched(onProgress);
  }

  /**
   * Complete the TypeScript-side graph passes after an external extractor
   * has written files, nodes, edges, and unresolved_refs into the database.
   *
   * The Rust Phase 1 indexer owns extraction and metadata stamping; this method
   * deliberately only runs framework finalization, reference resolution, dynamic
   * edge synthesis, and maintenance so the index remains marked as Rust-built.
   */
  async finalizeRustIndex(
    onProgress?: (current: number, total: number) => void,
    onCheckpoint?: (name: string) => void,
    rustCoreProfile?: unknown,
  ): Promise<{
    nodesCreated: number;
    edgesCreated: number;
    profile: {
      frameworkPostExtractMs: number;
      frameworkPostExtract: FrameworkPostExtractDiagnostics;
      pythonFrameworkRouteBackfill?: PythonFrameworkRouteBackfillStats;
      phpFrameworkRouteBackfill?: PhpFrameworkRouteBackfillStats;
      rubyFrameworkRouteBackfill?: RubyFrameworkRouteBackfillStats;
      swiftFrameworkRouteBackfill?: SwiftFrameworkRouteBackfillStats;
      objcFrameworkRouteBackfill?: ObjcFrameworkRouteBackfillStats;
      scalaFrameworkRouteBackfill?: ScalaFrameworkRouteBackfillStats;
      javaFrameworkRouteBackfill?: JavaFrameworkRouteBackfillStats;
      jsFrameworkRouteBackfill?: JsFrameworkRouteBackfillStats;
      kotlinFrameworkRouteBackfill?: KotlinFrameworkRouteBackfillStats;
      referenceResolutionMs: number;
      referenceResolutionBreakdown: {
        importResolutionMs: number;
        nameMatchingMs: number;
        frameworkMatchingMs: number;
        databaseAccessMs: number;
        cacheWarmupDbMs: number;
        refHydrationDbMs: number;
        cacheWarmupMs: number;
        unresolvedReadMs: number;
        unresolvedReadDbMs: number;
        candidateLookupMs: number;
        sharedCandidateLookupMs: number;
        candidateLookupCacheHitMs: number;
        nameMatcherCandidateLookupDbMs: number;
        perReferenceDisambiguationMs: number;
        rustMatcherMs: number;
        rustMatcherStartupMs: number;
        rustMatcherSerializationMs: number;
        rustMatcherEligibleRefs: number;
        rustMatcherHandledRefs: number;
        rustMatcherFallbackRefs: number;
        rustMatcherSemanticMismatchRefs: number;
        rustMatcherSemanticMismatchSamples: Array<{
          referenceName: string;
          referenceKind: string;
          filePath: string;
          language: string;
          rustTargetNodeId: string | null;
          rustResolvedBy: string | null;
          rustConfidence: number;
          tsTargetNodeId: string | null;
          tsResolvedBy: string | null;
          tsConfidence: number | null;
          reason: string;
        }>;
        rustMatcherFallbackReasons: Record<string, number>;
        rustMatcherCandidateMaterializationMs: number;
        rustMatcherSubprocessMs: number;
        rustMatcherTsVerificationMs: number;
        rustMatcherTsVerificationReusedCandidateRefs: number;
        rustMatcherPayloadBytes: number;
        rustMatcherUniqueCandidateFacts: number;
        candidateReplayEligibleRefs: number;
        candidateReplayComparedRefs: number;
        candidateReplayEquivalentRefs: number;
        candidateReplayMismatchRefs: number;
        candidateReplayMismatchReasons: Record<string, number>;
        candidateReplayMismatchSamples: Array<{
          referenceName: string;
          referenceKind: string;
          filePath: string;
          language: string;
          baselineTargetNodeId: string | null;
          baselineResolvedBy: string | null;
          baselineConfidence: number | null;
          replayTargetNodeId: string | null;
          replayResolvedBy: string | null;
          replayConfidence: number | null;
          reason: string;
        }>;
        semanticReplay: {
          eligibleRefs: number;
          comparedRefs: number;
          equivalentRefs: number;
          mismatchRefs: number;
          skippedRefs: number;
          mismatchReasons: Record<string, number>;
          mismatchSamples: Array<{
            referenceName: string;
            referenceKind: string;
            filePath: string;
            language: string;
            baselineTargetNodeId: string | null;
            baselineResolvedBy: string | null;
            replayTargetNodeId: string | null;
            replayResolvedBy: string | null;
            reason: string;
          }>;
        };
        guardedEdgeWrite: GuardedEdgeWriteDiagnostics;
        moduleEdgeWrite: ModuleEdgeWriteDiagnostics;
        cleanupOwnership: CleanupOwnershipDiagnostics;
        candidateProtocol: CandidateProtocolDiagnostics;
        dynamicDispatchHeuristicEdgeProtocol: DynamicDispatchHeuristicEdgeProtocolDiagnostics;
        edgeMaterializationMs: number;
        edgeMaterializationDbMs: number;
        edgeEndpointValidationDbMs: number;
        edgeInsertCount: number;
        edgeInsertSerializationMs: number;
        edgeInsertSerializedBytes: number;
        edgeWriteMs: number;
        edgeWriteDbMs: number;
        unresolvedCleanupMs: number;
        unresolvedCleanupDbMs: number;
        resolvedCleanupMs: number;
        resolvedCleanupDbMs: number;
        resolvedCleanupRowCount: number;
        intentionallyUnresolvedCleanupMs: number;
        intentionallyUnresolvedCleanupDbMs: number;
        intentionallyUnresolvedCleanupRowCount: number;
        otherResolutionMs: number;
      };
      dynamicDispatchSynthesisMs: number;
      dbMaintenanceMs: number;
      boundaryProtocol: {
        version: number;
        productShell: 'typescript';
        rustOwnedStages: string[];
        typescriptOwnedResidualStages: FinalizationOwnershipResidualStage[];
      };
      fallbackTaxonomy: {
        totalFallbacks: number;
        totalResiduals: number;
        entries: FinalizationFallbackTaxonomyEntry[];
      };
    };
  }> {
    return this.indexMutex.withLock(async () => {
        const before = this.queries.getNodeAndEdgeCount();
        const profile = {
          frameworkPostExtractMs: 0,
          frameworkPostExtract: emptyFrameworkPostExtractDiagnostics(),
          pythonFrameworkRouteBackfill: {
            filesScanned: 0,
            routeNodes: 0,
            routeReferences: 0,
            readErrors: 0,
            extractErrors: 0,
          } as PythonFrameworkRouteBackfillStats,
          phpFrameworkRouteBackfill: {
            filesScanned: 0,
            routeNodes: 0,
            routeReferences: 0,
            hookReferences: 0,
            readErrors: 0,
            extractErrors: 0,
          } as PhpFrameworkRouteBackfillStats,
          rubyFrameworkRouteBackfill: {
            filesScanned: 0,
            routeNodes: 0,
            routeReferences: 0,
            readErrors: 0,
            extractErrors: 0,
          } as RubyFrameworkRouteBackfillStats,
          swiftFrameworkRouteBackfill: {
            filesScanned: 0,
            propertyDecorates: 0,
            propertyTypeReferences: 0,
            propertyMetatypeReferences: 0,
            readErrors: 0,
          } as SwiftFrameworkRouteBackfillStats,
          objcFrameworkRouteBackfill: {
            filesScanned: 0,
            frameworkNodes: 0,
            readErrors: 0,
            extractErrors: 0,
          } as ObjcFrameworkRouteBackfillStats,
          scalaFrameworkRouteBackfill: {
            filesScanned: 0,
            routeNodes: 0,
            routeReferences: 0,
            readErrors: 0,
            extractErrors: 0,
          } as ScalaFrameworkRouteBackfillStats,
          javaFrameworkRouteBackfill: {
            filesScanned: 0,
            frameworkNodes: 0,
            frameworkReferences: 0,
            readErrors: 0,
            extractErrors: 0,
          } as JavaFrameworkRouteBackfillStats,
          jsFrameworkRouteBackfill: {
            filesScanned: 0,
            frameworkNodes: 0,
            frameworkReferences: 0,
            readErrors: 0,
            extractErrors: 0,
          } as JsFrameworkRouteBackfillStats,
          kotlinFrameworkRouteBackfill: {
            filesScanned: 0,
            frameworkNodes: 0,
            readErrors: 0,
            extractErrors: 0,
          } as KotlinFrameworkRouteBackfillStats,
          referenceResolutionMs: 0,
          referenceResolutionBreakdown: {
            importResolutionMs: 0,
            nameMatchingMs: 0,
            frameworkMatchingMs: 0,
            databaseAccessMs: 0,
            cacheWarmupDbMs: 0,
            refHydrationDbMs: 0,
            cacheWarmupMs: 0,
            unresolvedReadMs: 0,
            unresolvedReadDbMs: 0,
            candidateLookupMs: 0,
            sharedCandidateLookupMs: 0,
            candidateLookupCacheHitMs: 0,
            nameMatcherCandidateLookupDbMs: 0,
            perReferenceDisambiguationMs: 0,
            rustMatcherMs: 0,
            rustMatcherStartupMs: 0,
            rustMatcherSerializationMs: 0,
            rustMatcherEligibleRefs: 0,
            rustMatcherHandledRefs: 0,
            rustMatcherFallbackRefs: 0,
            rustMatcherSemanticMismatchRefs: 0,
            rustMatcherSemanticMismatchSamples: [] as Array<{
              referenceName: string;
              referenceKind: string;
              filePath: string;
              language: string;
              rustTargetNodeId: string | null;
              rustResolvedBy: string | null;
              rustConfidence: number;
              tsTargetNodeId: string | null;
              tsResolvedBy: string | null;
              tsConfidence: number | null;
              reason: string;
            }>,
            rustMatcherFallbackReasons: {},
            rustMatcherCandidateMaterializationMs: 0,
            rustMatcherSubprocessMs: 0,
            rustMatcherTsVerificationMs: 0,
            rustMatcherTsVerificationReusedCandidateRefs: 0,
            rustMatcherPayloadBytes: 0,
            rustMatcherUniqueCandidateFacts: 0,
            candidateReplayEligibleRefs: 0,
            candidateReplayComparedRefs: 0,
            candidateReplayEquivalentRefs: 0,
            candidateReplayMismatchRefs: 0,
            candidateReplayMismatchReasons: {},
            candidateReplayMismatchSamples: [] as Array<{
              referenceName: string;
              referenceKind: string;
              filePath: string;
              language: string;
              baselineTargetNodeId: string | null;
              baselineResolvedBy: string | null;
              baselineConfidence: number | null;
              replayTargetNodeId: string | null;
              replayResolvedBy: string | null;
              replayConfidence: number | null;
              reason: string;
            }>,
            semanticReplay: {
              eligibleRefs: 0,
              comparedRefs: 0,
              equivalentRefs: 0,
              mismatchRefs: 0,
              skippedRefs: 0,
              mismatchReasons: {},
              mismatchSamples: [] as Array<{
                referenceName: string;
                referenceKind: string;
                filePath: string;
                language: string;
                baselineTargetNodeId: string | null;
                baselineResolvedBy: string | null;
                replayTargetNodeId: string | null;
                replayResolvedBy: string | null;
                reason: string;
              }>,
            },
            guardedEdgeWrite: guardedEdgeWriteDiagnosticsFromRustCore(rustCoreProfile),
            moduleEdgeWrite: moduleEdgeWriteDiagnosticsFromRustCore(rustCoreProfile),
            cleanupOwnership: cleanupOwnershipDiagnostics(),
            candidateProtocol: {
              enabled: true,
              materializationMs: 0,
              lookupMs: 0,
              lookupCount: 0,
              cacheHitCount: 0,
              cacheMissCount: 0,
              dbLookupCount: 0,
              candidateCount: 0,
              lookupShapeCounts: {
                ExactName: 0,
                LowerName: 0,
                QualifiedName: 0,
                FileNodes: 0,
                KnownNamePresence: 0,
              },
              lookupShapeMs: {
                ExactName: 0,
                LowerName: 0,
                QualifiedName: 0,
                FileNodes: 0,
                KnownNamePresence: 0,
              },
              fileNodesLookup: {
                requestedCount: 0,
                reusedCount: 0,
                missedCount: 0,
                fallbackCount: 0,
                lookupMs: 0,
                batchMaterializationMs: 0,
                batchMaterializedCount: 0,
                batchHitCount: 0,
                batchMissCount: 0,
                batchUnavailableCount: 0,
                batchUnavailableReason: null,
              },
              factsProtocol: {
                shapes: {
                  LowerName: {
                    ownership: 'protocol-owned',
                    status: 'candidate-for-bounded-exploit',
                    defaultRoute: 'typescript-baseline-with-optional-rust-routing',
                    semanticBoundary: 'candidate-set-only',
                  },
                  QualifiedName: {
                    ownership: 'protocol-owned',
                    status: 'partial-keep-with-taxonomy',
                    defaultRoute: 'typescript-baseline-with-dotted-rust-routing',
                    semanticBoundary: 'candidate-set-only',
                  },
                  FileNodes: {
                    ownership: 'protocol-owned',
                    status: 'keep-with-caveat',
                    defaultRoute: 'run-scoped-batch-then-typescript-fallback',
                    semanticBoundary: 'candidate-set-only',
                  },
                },
              },
              equivalenceComparedCount: 0,
              equivalenceMismatchCount: 0,
              fallbackReasons: {},
              disabledReason: null as string | null,
              rustCandidateProducer: {
                enabled: false,
                shadowMode: true,
                producerMs: 0,
                serializationMs: 0,
                subprocessMs: 0,
                lookupCount: 0,
                lookupShapeCounts: {
                  ExactName: 0,
                  LowerName: 0,
                  QualifiedName: 0,
                  FileNodes: 0,
                  KnownNamePresence: 0,
                },
                comparedCount: 0,
                mismatchCount: 0,
                mismatchReasons: {},
                mismatchSamples: [] as CandidateProtocolDiagnostics['rustCandidateProducer']['mismatchSamples'],
                candidateCount: 0,
                payloadBytes: 0,
                disabledReason: 'disabled-by-env' as string | null,
                routing: {
                  configured: false,
                  source: 'missing-config' as const,
                  active: false,
                  activeShapes: [] as Array<'ExactName' | 'KnownNamePresence' | 'LowerName' | 'QualifiedName' | 'FileNodes'>,
                  fallbackReason: null as string | null,
                  mismatchCount: 0,
                  mismatchSamples: [] as CandidateProtocolDiagnostics['rustCandidateProducer']['mismatchSamples'],
                  onDemandLookupCount: 0,
                  onDemandLookupShapeCounts: {
                    ExactName: 0,
                    LowerName: 0,
                    QualifiedName: 0,
                    FileNodes: 0,
                    KnownNamePresence: 0,
                  },
                  onDemandCacheHitCount: 0,
                },
              },
            } as CandidateProtocolDiagnostics,
            dynamicDispatchHeuristicEdgeProtocol: dynamicDispatchHeuristicEdgeProtocolDiagnostics({
              sampleLimit: 5,
              families: this.queries.getDynamicDispatchHeuristicEdgeGraphParity(
                DYNAMIC_DISPATCH_HEURISTIC_EDGE_PROTOCOL_FAMILIES,
                5,
              ),
            }),
            edgeMaterializationMs: 0,
            edgeMaterializationDbMs: 0,
            edgeEndpointValidationDbMs: 0,
            edgeInsertCount: 0,
            edgeInsertSerializationMs: 0,
            edgeInsertSerializedBytes: 0,
            edgeWriteMs: 0,
            edgeWriteDbMs: 0,
            unresolvedCleanupMs: 0,
            unresolvedCleanupDbMs: 0,
            resolvedCleanupMs: 0,
            resolvedCleanupDbMs: 0,
            resolvedCleanupRowCount: 0,
            intentionallyUnresolvedCleanupMs: 0,
            intentionallyUnresolvedCleanupDbMs: 0,
            intentionallyUnresolvedCleanupRowCount: 0,
            otherResolutionMs: 0,
          },
          dynamicDispatchSynthesisMs: 0,
          dbMaintenanceMs: 0,
          boundaryProtocol: {
            version: 1,
            productShell: 'typescript' as const,
            rustOwnedStages: ['source-scan', 'parse-extraction', 'graph-write'],
            typescriptOwnedResidualStages: TYPESCRIPT_OWNED_FINALIZATION_RESIDUAL_STAGES,
          },
          fallbackTaxonomy: {
            totalFallbacks: TYPESCRIPT_OWNED_FINALIZATION_RESIDUAL_STAGES
              .filter((stage) => stage.status === 'migration-target')
              .length,
            totalResiduals: TYPESCRIPT_OWNED_FINALIZATION_RESIDUAL_STAGES.length,
            entries: TYPESCRIPT_OWNED_FINALIZATION_RESIDUAL_STAGES.map((stage): FinalizationFallbackTaxonomyEntry => ({
              stage: stage.stage,
              classification: stage.status,
              reason: stage.status === 'migration-target'
                ? 'typescript-finalization-not-yet-migrated'
                : 'typescript-product-shell-profile-assembly',
              count: 1,
            })),
          },
        };
        const rustImportEdgeCount = this.queries.getRustFinalizationImportEdgeCount();
        const rustLocalReferenceEdgeCount = this.queries.getRustFinalizationLocalReferenceEdgeCount();
        const rustEsmNamedImportExportEdgeCount = this.queries.getRustFinalizationEsmNamedImportExportEdgeCount();
        const rustEsmOneHopReexportEdgeCount = this.queries.getRustFinalizationEsmOneHopReexportEdgeCount();
        const rustImportFallbacks = classifyRustImportResolutionFallbacks(this.queries.getUnresolvedReferences());
        if (rustImportEdgeCount > 0) {
          profile.boundaryProtocol.rustOwnedStages.push('import-path-alias-resolution');
        }
        if (rustEsmNamedImportExportEdgeCount > 0) {
          profile.boundaryProtocol.rustOwnedStages.push('esm-named-import-export-resolution');
        }
        if (rustEsmOneHopReexportEdgeCount > 0) {
          profile.boundaryProtocol.rustOwnedStages.push('esm-one-hop-reexport-resolution');
        }
        if (rustLocalReferenceEdgeCount > 0) {
          profile.boundaryProtocol.rustOwnedStages.push('local-exact-reference-resolution');
        }
        const additionalFallbackEntries = [
          {
            stage: 'reference-resolution',
            classification: 'known-unsupported' as const,
            reason: 'binding-level-symbol-disambiguation-not-yet-rust-owned',
            count: rustImportFallbacks.bindingLevelSymbolDisambiguation,
          },
          {
            stage: 'reference-resolution',
            classification: 'known-unsupported' as const,
            reason: 'unsupported-import-form-not-yet-rust-owned',
            count: rustImportFallbacks.unsupportedImportForm,
          },
          {
            stage: 'reference-resolution',
            classification: 'known-unsupported' as const,
            reason: 'unresolved-file-level-import-target',
            count: rustImportFallbacks.unresolvedImportTarget,
          },
        ].filter((entry) => entry.count > 0);
        profile.fallbackTaxonomy.entries.push(...additionalFallbackEntries);
        const additionalFallbackCount = additionalFallbackEntries.reduce((sum, entry) => sum + entry.count, 0);
        profile.fallbackTaxonomy.totalFallbacks += additionalFallbackCount;
        profile.fallbackTaxonomy.totalResiduals += additionalFallbackCount;
        const frameworkStarted = Date.now();
        onCheckpoint?.('finalization.frameworkPostExtract.started');
        profile.frameworkPostExtract = applyRustFrameworkPostExtractUpdates(
          this.queries,
          rustCoreProfile,
        );
        this.resolver.initialize();

        // Roadmap 1-4-2-9: the Rust core owns scala/java/js/ts/kotlin
        // extraction but has no Play/Spring/Express/NestJS/React/Expo/Fabric-TS
        // extraction, so re-run the TypeScript framework emitters for the
        // rust-owned files here. These run BEFORE `runPostExtract()` so the
        // NestJS RouterModule prefix pass (and any other postExtract consumer)
        // sees the back-filled route nodes. Inserted nodes + unresolved refs
        // are linked by the batched resolution further below.
        // Framework route backfills (1-4-2-9) — each replays a TypeScript
        // framework extractor for rust-owned files during hybrid finalization.
        // Adding a new backfill: push a descriptor here, add the import above,
        // and add the profile field to the type declaration.
        {
          const backfillArgs = [this.queries, this.projectRoot, this.resolver.getDetectedFrameworks()] as const;
          const runAndProfile = <T>(
            name: string,
            run: (...args: typeof backfillArgs) => T,
            hasNewNodes: (stats: T) => boolean,
          ) => {
            onCheckpoint?.(`finalization.${name}FrameworkRouteBackfill.started`);
            const stats = run(...backfillArgs);
            (profile as Record<string, unknown>)[`${name}FrameworkRouteBackfill`] = stats;
            if (hasNewNodes(stats)) this.resolver.clearCaches();
            onCheckpoint?.(`finalization.${name}FrameworkRouteBackfill.completed`);
          };
          runAndProfile('scala', runScalaFrameworkRouteBackfill, (s) => s.routeNodes > 0);
          runAndProfile('java', runJavaFrameworkRouteBackfill, (s) => s.frameworkNodes > 0);
          runAndProfile('js', runJsFrameworkRouteBackfill, (s) => s.frameworkNodes > 0);
          runAndProfile('kotlin', runKotlinFrameworkRouteBackfill, (s) => s.frameworkNodes > 0);
        }

        this.resolver.runPostExtract();
        profile.frameworkPostExtractMs = Date.now() - frameworkStarted;
        onCheckpoint?.('finalization.frameworkPostExtract.completed');

        // Roadmap 1-6-2-4: the Rust core owns python extraction but has no
        // Django/Flask/FastAPI route extraction, so re-run the TypeScript
        // python framework route extractors for the rust-owned .py files here.
        // Inserted route nodes + unresolved refs are linked into route ->
        // handler `references` edges by the batched resolution directly below.
        onCheckpoint?.('finalization.pythonFrameworkRouteBackfill.started');
        const pythonRouteBackfill = runPythonFrameworkRouteBackfill(
          this.queries,
          this.projectRoot,
          this.resolver.getDetectedFrameworks(),
        );
        profile.pythonFrameworkRouteBackfill = pythonRouteBackfill;
        if (pythonRouteBackfill.routeNodes > 0) {
          this.resolver.clearCaches();
        }
        onCheckpoint?.('finalization.pythonFrameworkRouteBackfill.completed');

        // Roadmap 1-4-1-16: ASP.NET route extraction ([Route]/[HttpGet*]
        // actions, minimal API app.Map*) is now Rust-owned inside
        // csharp::extract; the former TypeScript back-fill
        // (rust-csharp-framework-routes.ts, 1-2-4-4) is retired.

        // Roadmap 1-2-5-4: the Rust core owns PHP-family extraction (.php plus
        // Drupal .module/.install/.theme/.inc) but has no Laravel route or
        // Drupal hook extraction, so re-run the TypeScript laravel/drupal
        // framework extractors for the rust-owned PHP files here. Laravel route
        // nodes + route->handler refs and Drupal hook_* refs are linked by the
        // batched resolution directly below (Drupal *.routing.yml routes stay
        // on the TypeScript fallback because YAML is not rust-owned).
        onCheckpoint?.('finalization.phpFrameworkRouteBackfill.started');
        const phpRouteBackfill = runPhpFrameworkRouteBackfill(
          this.queries,
          this.projectRoot,
          this.resolver.getDetectedFrameworks(),
        );
        profile.phpFrameworkRouteBackfill = phpRouteBackfill;
        if (phpRouteBackfill.routeNodes > 0 || phpRouteBackfill.hookReferences > 0) {
          this.resolver.clearCaches();
        }
        onCheckpoint?.('finalization.phpFrameworkRouteBackfill.completed');

        // Roadmap 1-2-6-4: the Rust core owns Ruby extraction (.rb/.rake) but
        // has no Rails route extraction, so re-run the TypeScript rails
        // framework extractor for the rust-owned .rb files here. Explicit and
        // RESTful `resources` route nodes + `controller#action` refs are linked
        // by the batched resolution directly below.
        onCheckpoint?.('finalization.rubyFrameworkRouteBackfill.started');
        const rubyRouteBackfill = runRubyFrameworkRouteBackfill(
          this.queries,
          this.projectRoot,
          this.resolver.getDetectedFrameworks(),
        );
        profile.rubyFrameworkRouteBackfill = rubyRouteBackfill;
        if (rubyRouteBackfill.routeNodes > 0) {
          this.resolver.clearCaches();
        }
        onCheckpoint?.('finalization.rubyFrameworkRouteBackfill.completed');

        // Roadmap 1-6-4-5 + 1-4-1-17~19: the Rust core owns Swift extraction
        // (.swift) INCLUDING SwiftUI/UIKit/Vapor framework nodes and Vapor
        // route -> handler refs (swift::extract); this back-fill now only
        // replicates the in-type stored-property modelling
        // (@Wrapper/declared-type/@Siblings metatype refs) for the rust-owned
        // .swift files here. Property references are linked by the batched
        // resolution directly below.
        onCheckpoint?.('finalization.swiftFrameworkRouteBackfill.started');
        const swiftRouteBackfill = runSwiftFrameworkRouteBackfill(
          this.queries,
          this.projectRoot,
          this.resolver.getDetectedFrameworks(),
        );
        profile.swiftFrameworkRouteBackfill = swiftRouteBackfill;
        if (
          swiftRouteBackfill.propertyDecorates > 0 ||
          swiftRouteBackfill.propertyTypeReferences > 0 ||
          swiftRouteBackfill.propertyMetatypeReferences > 0
        ) {
          this.resolver.clearCaches();
        }
        onCheckpoint?.('finalization.swiftFrameworkRouteBackfill.completed');

        // Roadmap 1-2-14-4: the Rust core owns Objective-C extraction (.m/.mm
        // plus content-detected ObjC .h) but has no React Native macro
        // awareness, so re-run the TypeScript react-native-bridge and
        // fabric-view extractors for the rust-owned .m/.mm files here. They
        // restore the RCT_EXPORT_* method nodes and legacy Paper
        // RCT_EXPORT_VIEW_PROPERTY component/property nodes; the resolvers'
        // resolve() halves then pair JS callers with these nodes in the
        // batched resolution directly below.
        onCheckpoint?.('finalization.objcFrameworkRouteBackfill.started');
        const objcRouteBackfill = runObjcFrameworkRouteBackfill(
          this.queries,
          this.projectRoot,
          this.resolver.getDetectedFrameworks(),
        );
        profile.objcFrameworkRouteBackfill = objcRouteBackfill;
        if (objcRouteBackfill.frameworkNodes > 0) {
          this.resolver.clearCaches();
        }
        onCheckpoint?.('finalization.objcFrameworkRouteBackfill.completed');

        const resolutionStarted = Date.now();
        onCheckpoint?.('finalization.referenceResolution.started');
        const resolution = await this.resolveReferencesBatched(onProgress);
        const resolutionTotalMs = Date.now() - resolutionStarted;
        onCheckpoint?.('finalization.referenceResolution.completed');
        const resolutionTimings = resolution.stats.timings;
        profile.referenceResolutionBreakdown = {
          importResolutionMs: resolutionTimings?.importResolutionMs ?? 0,
          nameMatchingMs: resolutionTimings?.nameMatchingMs ?? 0,
          frameworkMatchingMs: resolutionTimings?.frameworkMatchingMs ?? 0,
          databaseAccessMs: resolutionTimings?.databaseAccessMs ?? 0,
          cacheWarmupDbMs: resolutionTimings?.cacheWarmupDbMs ?? 0,
          refHydrationDbMs: resolutionTimings?.refHydrationDbMs ?? 0,
          cacheWarmupMs: resolutionTimings?.cacheWarmupMs ?? 0,
          unresolvedReadMs: resolutionTimings?.unresolvedReadMs ?? 0,
          unresolvedReadDbMs: resolutionTimings?.unresolvedReadDbMs ?? 0,
          candidateLookupMs: resolutionTimings?.candidateLookupMs ?? 0,
          sharedCandidateLookupMs: resolutionTimings?.sharedCandidateLookupMs ?? 0,
          candidateLookupCacheHitMs: resolutionTimings?.candidateLookupCacheHitMs ?? 0,
          nameMatcherCandidateLookupDbMs: resolutionTimings?.nameMatcherCandidateLookupDbMs ?? 0,
          perReferenceDisambiguationMs: resolutionTimings?.perReferenceDisambiguationMs ?? 0,
          rustMatcherMs: resolutionTimings?.rustMatcherMs ?? 0,
          rustMatcherStartupMs: resolutionTimings?.rustMatcherStartupMs ?? 0,
          rustMatcherSerializationMs: resolutionTimings?.rustMatcherSerializationMs ?? 0,
          rustMatcherEligibleRefs: resolutionTimings?.rustMatcherEligibleRefs ?? 0,
          rustMatcherHandledRefs: resolutionTimings?.rustMatcherHandledRefs ?? 0,
          rustMatcherFallbackRefs: resolutionTimings?.rustMatcherFallbackRefs ?? 0,
          rustMatcherSemanticMismatchRefs: resolutionTimings?.rustMatcherSemanticMismatchRefs ?? 0,
          rustMatcherSemanticMismatchSamples: resolutionTimings?.rustMatcherSemanticMismatchSamples ?? [],
          rustMatcherFallbackReasons: resolutionTimings?.rustMatcherFallbackReasons ?? {},
          rustMatcherCandidateMaterializationMs: resolutionTimings?.rustMatcherCandidateMaterializationMs ?? 0,
          rustMatcherSubprocessMs: resolutionTimings?.rustMatcherSubprocessMs ?? 0,
          rustMatcherTsVerificationMs: resolutionTimings?.rustMatcherTsVerificationMs ?? 0,
          rustMatcherTsVerificationReusedCandidateRefs:
            resolutionTimings?.rustMatcherTsVerificationReusedCandidateRefs ?? 0,
          rustMatcherPayloadBytes: resolutionTimings?.rustMatcherPayloadBytes ?? 0,
          rustMatcherUniqueCandidateFacts: resolutionTimings?.rustMatcherUniqueCandidateFacts ?? 0,
          candidateReplayEligibleRefs: resolutionTimings?.candidateReplayEligibleRefs ?? 0,
          candidateReplayComparedRefs: resolutionTimings?.candidateReplayComparedRefs ?? 0,
          candidateReplayEquivalentRefs: resolutionTimings?.candidateReplayEquivalentRefs ?? 0,
          candidateReplayMismatchRefs: resolutionTimings?.candidateReplayMismatchRefs ?? 0,
          candidateReplayMismatchReasons: resolutionTimings?.candidateReplayMismatchReasons ?? {},
          candidateReplayMismatchSamples: resolutionTimings?.candidateReplayMismatchSamples ?? [],
          semanticReplay: resolutionTimings?.semanticReplay ?? profile.referenceResolutionBreakdown.semanticReplay,
          guardedEdgeWrite: profile.referenceResolutionBreakdown.guardedEdgeWrite,
          moduleEdgeWrite: profile.referenceResolutionBreakdown.moduleEdgeWrite,
          cleanupOwnership: cleanupOwnershipDiagnostics({
            resolvedTerminalRefs: resolutionTimings?.resolvedCleanupRowCount ?? 0,
            intentionallyUnresolvedTerminalRefs: resolutionTimings?.intentionallyUnresolvedCleanupRowCount ?? 0,
            retainedRefs: this.queries.getUnresolvedReferencesCount(),
            rustCoreProfile,
          }),
          candidateProtocol: resolutionTimings?.candidateProtocol ?? profile.referenceResolutionBreakdown.candidateProtocol,
          dynamicDispatchHeuristicEdgeProtocol: withEventEmitterShadowParity(
            resolutionTimings?.dynamicDispatchHeuristicEdgeProtocol
              ?? profile.referenceResolutionBreakdown.dynamicDispatchHeuristicEdgeProtocol,
            rustCoreProfileLike(rustCoreProfile).dynamicDispatchShadowProducer,
          ),
          edgeMaterializationMs: resolutionTimings?.edgeMaterializationMs ?? 0,
          edgeMaterializationDbMs: resolutionTimings?.edgeMaterializationDbMs ?? 0,
          edgeEndpointValidationDbMs: resolutionTimings?.edgeEndpointValidationDbMs ?? 0,
          edgeInsertCount: resolutionTimings?.edgeInsertCount ?? 0,
          edgeInsertSerializationMs: resolutionTimings?.edgeInsertSerializationMs ?? 0,
          edgeInsertSerializedBytes: resolutionTimings?.edgeInsertSerializedBytes ?? 0,
          edgeWriteMs: resolutionTimings?.edgeWriteMs ?? 0,
          edgeWriteDbMs: resolutionTimings?.edgeWriteDbMs ?? 0,
          unresolvedCleanupMs: resolutionTimings?.unresolvedCleanupMs ?? 0,
          unresolvedCleanupDbMs: resolutionTimings?.unresolvedCleanupDbMs ?? 0,
          resolvedCleanupMs: resolutionTimings?.resolvedCleanupMs ?? 0,
          resolvedCleanupDbMs: resolutionTimings?.resolvedCleanupDbMs ?? 0,
          resolvedCleanupRowCount: resolutionTimings?.resolvedCleanupRowCount ?? 0,
          intentionallyUnresolvedCleanupMs: resolutionTimings?.intentionallyUnresolvedCleanupMs ?? 0,
          intentionallyUnresolvedCleanupDbMs: resolutionTimings?.intentionallyUnresolvedCleanupDbMs ?? 0,
          intentionallyUnresolvedCleanupRowCount: resolutionTimings?.intentionallyUnresolvedCleanupRowCount ?? 0,
          otherResolutionMs: resolutionTimings?.otherResolutionMs ?? 0,
        };
        profile.dynamicDispatchSynthesisMs = resolutionTimings?.dynamicDispatchSynthesisMs ?? 0;
        onCheckpoint?.('finalization.dynamicDispatchSynthesis.started');
        onCheckpoint?.('finalization.dynamicDispatchSynthesis.completed');
        profile.referenceResolutionMs = Math.max(0, resolutionTotalMs - profile.dynamicDispatchSynthesisMs);

        const maintenanceStarted = Date.now();
        onCheckpoint?.('finalization.dbMaintenance.started');
        this.db.runMaintenance();
        profile.dbMaintenanceMs = Date.now() - maintenanceStarted;
        onCheckpoint?.('finalization.dbMaintenance.completed');

        const after = this.queries.getNodeAndEdgeCount();
        return {
          nodesCreated: after.nodes - before.nodes,
          edgesCreated: after.edges - before.edges,
          profile,
        };
    });
  }

  /**
   * Get detected frameworks in the project
   */
  getDetectedFrameworks(): string[] {
    return this.resolver.getDetectedFrameworks();
  }

  /**
   * Re-initialize the resolver (useful after adding new files)
   */
  reinitializeResolver(): void {
    this.resolver.initialize();
  }

  // ===========================================================================
  // Graph Statistics
  // ===========================================================================

  /**
   * Get statistics about the knowledge graph
   */
  getStats(): GraphStats {
    const stats = this.queries.getStats();
    stats.dbSizeBytes = this.db.getSize();
    return stats;
  }

  /**
   * Active SQLite backend for this project's connection (`node-sqlite` — Node's
   * built-in real-SQLite module). Surfaced via `zcodegraph status` and the
   * `zcodegraph_status` MCP tool alongside the effective journal mode.
   */
  getBackend(): import('./db').SqliteBackend {
    return this.db.getBackend();
  }

  /**
   * The journal mode actually in effect ('wal', 'delete', …). 'wal' means
   * readers never block on a concurrent writer; anything else means they can,
   * which is the precondition for the "database is locked" failures in issue
   * #238. Surfaced via `zcodegraph status` and the `zcodegraph_status` MCP tool.
   */
  getJournalMode(): string {
    return this.db.getJournalMode();
  }

  // ===========================================================================
  // Node Operations
  // ===========================================================================

  /**
   * Get a node by ID
   */
  getNode(id: string): Node | null {
    return this.queries.getNodeById(id);
  }

  /**
   * Get all nodes in a file
   */
  getNodesInFile(filePath: string): Node[] {
    return this.queries.getNodesByFile(filePath);
  }

  /**
   * Get all nodes of a specific kind
   */
  getNodesByKind(kind: Node['kind']): Node[] {
    return this.queries.getNodesByKind(kind);
  }

  /**
   * Get ALL nodes with an exact name (direct index lookup, not FTS-ranked/capped).
   * Used to enumerate every overload of a heavily-overloaded name so the specific
   * definition the caller wants is never dropped below a search cut.
   */
  getNodesByName(name: string): Node[] {
    return this.queries.getNodesByName(name);
  }

  /**
   * Search nodes by text
   */
  searchNodes(query: string, options?: SearchOptions): SearchResult[] {
    return this.queries.searchNodes(query, options);
  }

  /**
   * Find the project's "primary route file" — the file with the densest
   * concentration of framework-emitted `route` nodes (≥3 routes, ≥30%
   * of all non-test routes). Used to inline the routing config in
   * `zcodegraph_explore` responses on small realworld template repos
   * (rails-realworld, laravel-realworld, drupal-admintoolbar, …) where
   * Glob+Read of `routes.rb`/`urls.py`/etc. otherwise beats codegraph.
   */
  getTopRouteFile(): { filePath: string; routeCount: number; totalRoutes: number } | null {
    return this.queries.getTopRouteFile();
  }

  /**
   * Build a URL → handler routing manifest from the index. Each entry
   * pairs a route node (URL + method) with its handler function/method
   * via the `references` edge that framework resolvers emit. Returns
   * null when fewer than 3 valid (non-test) routes exist.
   */
  getRoutingManifest(limit?: number): {
    entries: Array<{ url: string; handler: string; handlerFile: string; handlerLine: number; handlerKind: string }>;
    topHandlerFile: string | null;
    topHandlerFileCount: number;
    totalRoutes: number;
  } | null {
    return this.queries.getRoutingManifest(limit);
  }

  // ===========================================================================
  // Edge Operations
  // ===========================================================================

  /**
   * Get outgoing edges from a node
   */
  getOutgoingEdges(nodeId: string): Edge[] {
    return this.queries.getOutgoingEdges(nodeId);
  }

  /**
   * Get incoming edges to a node
   */
  getIncomingEdges(nodeId: string): Edge[] {
    return this.queries.getIncomingEdges(nodeId);
  }

  // ===========================================================================
  // File Operations
  // ===========================================================================

  /**
   * Get a file record by path
   */
  getFile(filePath: string): FileRecord | null {
    return this.queries.getFileByPath(filePath);
  }

  /**
   * Get all tracked files
   */
  getFiles(): FileRecord[] {
    return this.queries.getAllFiles();
  }

  // ===========================================================================
  // Graph Query Methods
  // ===========================================================================

  /**
   * Get the context for a node (ancestors, children, references)
   *
   * Returns comprehensive context about a node including its containment
   * hierarchy, children, incoming/outgoing references, type information,
   * and relevant imports.
   *
   * @param nodeId - ID of the focal node
   * @returns Context object with all related information
   */
  getContext(nodeId: string): Context {
    return this.graphManager.getContext(nodeId);
  }

  /**
   * Traverse the graph from a starting node
   *
   * Uses breadth-first search by default. Supports filtering by edge types,
   * node types, and traversal direction.
   *
   * @param startId - Starting node ID
   * @param options - Traversal options
   * @returns Subgraph containing traversed nodes and edges
   */
  traverse(startId: string, options?: TraversalOptions): Subgraph {
    return this.traverser.traverseBFS(startId, options);
  }

  /**
   * Get the call graph for a function
   *
   * Returns both callers (functions that call this function) and
   * callees (functions called by this function) up to the specified depth.
   *
   * @param nodeId - ID of the function/method node
   * @param depth - Maximum depth in each direction (default: 2)
   * @returns Subgraph containing the call graph
   */
  getCallGraph(nodeId: string, depth: number = 2): Subgraph {
    return this.traverser.getCallGraph(nodeId, depth);
  }

  /**
   * Get the type hierarchy for a class/interface
   *
   * Returns both ancestors (types this extends/implements) and
   * descendants (types that extend/implement this).
   *
   * @param nodeId - ID of the class/interface node
   * @returns Subgraph containing the type hierarchy
   */
  getTypeHierarchy(nodeId: string): Subgraph {
    return this.traverser.getTypeHierarchy(nodeId);
  }

  /**
   * Find all usages of a symbol
   *
   * Returns all nodes that reference the specified symbol through
   * any edge type (calls, references, type_of, etc.).
   *
   * @param nodeId - ID of the symbol node
   * @returns Array of nodes and edges that reference this symbol
   */
  findUsages(nodeId: string): Array<{ node: Node; edge: Edge }> {
    return this.traverser.findUsages(nodeId);
  }

  /**
   * Get callers of a function/method
   *
   * @param nodeId - ID of the function/method node
   * @param maxDepth - Maximum depth to traverse (default: 1)
   * @returns Array of nodes that call this function
   */
  getCallers(nodeId: string, maxDepth: number = 1): Array<{ node: Node; edge: Edge }> {
    return this.traverser.getCallers(nodeId, maxDepth);
  }

  /**
   * Get callees of a function/method
   *
   * @param nodeId - ID of the function/method node
   * @param maxDepth - Maximum depth to traverse (default: 1)
   * @returns Array of nodes called by this function
   */
  getCallees(nodeId: string, maxDepth: number = 1): Array<{ node: Node; edge: Edge }> {
    return this.traverser.getCallees(nodeId, maxDepth);
  }

  /**
   * Calculate the impact radius of a node
   *
   * Returns all nodes that could be affected by changes to this node.
   *
   * @param nodeId - ID of the node
   * @param maxDepth - Maximum depth to traverse (default: 3)
   * @returns Subgraph containing potentially impacted nodes
   */
  getImpactRadius(nodeId: string, maxDepth: number = 3): Subgraph {
    return this.traverser.getImpactRadius(nodeId, maxDepth);
  }

  /**
   * Find the shortest path between two nodes
   *
   * @param fromId - Starting node ID
   * @param toId - Target node ID
   * @param edgeKinds - Edge types to consider (all if empty)
   * @returns Array of nodes and edges forming the path, or null if no path exists
   */
  findPath(
    fromId: string,
    toId: string,
    edgeKinds?: Edge['kind'][]
  ): Array<{ node: Node; edge: Edge | null }> | null {
    return this.traverser.findPath(fromId, toId, edgeKinds);
  }

  /**
   * Get ancestors of a node in the containment hierarchy
   *
   * @param nodeId - ID of the node
   * @returns Array of ancestor nodes from immediate parent to root
   */
  getAncestors(nodeId: string): Node[] {
    return this.traverser.getAncestors(nodeId);
  }

  /**
   * Get immediate children of a node
   *
   * @param nodeId - ID of the node
   * @returns Array of child nodes
   */
  getChildren(nodeId: string): Node[] {
    return this.traverser.getChildren(nodeId);
  }

  /**
   * Get dependencies of a file
   *
   * @param filePath - Path to the file
   * @returns Array of file paths this file depends on
   */
  getFileDependencies(filePath: string): string[] {
    return this.graphManager.getFileDependencies(filePath);
  }

  /**
   * Get dependents of a file
   *
   * @param filePath - Path to the file
   * @returns Array of file paths that depend on this file
   */
  getFileDependents(filePath: string): string[] {
    return this.graphManager.getFileDependents(filePath);
  }

  /**
   * Find circular dependencies in the codebase
   *
   * @returns Array of cycles, each cycle is an array of file paths
   */
  findCircularDependencies(): string[][] {
    return this.graphManager.findCircularDependencies();
  }

  /**
   * Find dead code (unreferenced symbols)
   *
   * @param kinds - Node kinds to check (default: functions, methods, classes)
   * @returns Array of unreferenced nodes
   */
  findDeadCode(kinds?: Node['kind'][]): Node[] {
    return this.graphManager.findDeadCode(kinds);
  }

  /**
   * Get complexity metrics for a node
   *
   * @param nodeId - ID of the node
   * @returns Object containing various complexity metrics
   */
  getNodeMetrics(nodeId: string): {
    incomingEdgeCount: number;
    outgoingEdgeCount: number;
    callCount: number;
    callerCount: number;
    childCount: number;
    depth: number;
  } {
    return this.graphManager.getNodeMetrics(nodeId);
  }

  // ===========================================================================
  // Context Building
  // ===========================================================================

  /**
   * Get the source code for a node
   *
   * Reads the file and extracts the code between startLine and endLine.
   *
   * @param nodeId - ID of the node
   * @returns Code string or null if not found
   */
  async getCode(nodeId: string): Promise<string | null> {
    return this.contextBuilder.getCode(nodeId);
  }

  /**
   * Find relevant subgraph for a query
   *
   * Combines semantic search with graph traversal to find the most
   * relevant nodes and their relationships for a given query.
   *
   * @param query - Natural language query describing the task
   * @param options - Search and traversal options
   * @returns Subgraph of relevant nodes and edges
   */
  async findRelevantContext(
    query: string,
    options?: FindRelevantContextOptions
  ): Promise<Subgraph> {
    return this.contextBuilder.findRelevantContext(query, options);
  }

  /**
   * Build context for a task
   *
   * Creates comprehensive context by:
   * 1. Running FTS search to find Entry Nodes
   * 2. Expanding the graph around Entry Nodes
   * 3. Extracting code blocks for key nodes
   * 4. Formatting output for Claude
   *
   * @param input - Task description (string or {title, description})
   * @param options - Build options (maxNodes, includeCode, format, etc.)
   * @returns TaskContext object or formatted string (markdown/JSON)
   */
  async collectContext(
    input: TaskInput,
    options?: CollectContextOptions
  ): Promise<TaskContext | string> {
    return this.contextBuilder.collectContext(input, options);
  }

  // ===========================================================================
  // Database Management
  // ===========================================================================

  /**
   * Optimize the database (vacuum and analyze)
   */
  optimize(): void {
    this.db.optimize();
  }

  /**
   * Clear all data from the graph
   */
  /**
   * Destructive clear is an asynchronous replacement operation. The worker
   * must close its DB handles before the exclusive gate can be acquired;
   * failing to acquire it leaves the existing graph and queue untouched.
   */
  async clear(): Promise<void> {
    await this.indexMutex.withLock(() => this.fileLock.withLock(async () => {
      await EmbeddingRunner.shutdownDatabase(getDatabasePath(this.projectRoot));
      const replacementGate = await acquireExclusiveReplacementGate(getDatabasePath(this.projectRoot));
      try {
        this.queries.clear();
        rebuildEmbeddingQueue(this.db.getDb());
      } finally {
        await replacementGate.release();
      }
    }));
  }

  /**
   * Alias for close() for backwards compatibility.
   * @deprecated Use close() instead
   */
  destroy(): void {
    this.close();
  }

  /**
   * Completely remove CodeGraph from the project.
   * This closes the database and deletes the .CodeGraph directory.
   *
   * WARNING: This permanently deletes all CodeGraph data for the project.
   */
  async uninitialize(): Promise<void> {
    await this.indexMutex.withLock(async () => {
      this.unwatch();
      await EmbeddingRunner.shutdownDatabase(getDatabasePath(this.projectRoot));
      const replacementGate = await acquireExclusiveReplacementGate(getDatabasePath(this.projectRoot));
      try {
        await this.fileLock.release();
        this.db.close();
        removeDirectory(this.projectRoot);
      } finally {
        await replacementGate.release();
      }
    });
  }
}

// Default export
export default CodeGraph;

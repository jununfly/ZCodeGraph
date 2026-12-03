/**
 * Slice 3.5: Obligation closure (DES-universal-structural-explore-v1 §456-§462).
 *
 * Before selecting output, close every required query obligation through
 * its definitions, invocation, registration and scheduling sites,
 * relevant guards, state mutations and alternative/exception branches.
 * Register every selected path node, path relation and source site.
 *
 * An unsatisfied obligation cannot be repaired by dropping it from
 * selection (§460-§461). An edge with no usable site may remain a graph
 * assertion, but its provenance and missing-site gap must be visible.
 *
 * Boundaries:
 *   - Same algorithm serves all repos (§473).
 *   - A missing graph fact is a graph-semantics blocker, not an
 *     invitation to invent a query-time path (§432-§434).
 *   - Inferred/ambiguous or potential-dispatch paths say "may reach",
 *     never a globally actual execution order (§434-§437).
 */

import type {
  EvidenceRequirement,
  EvidenceRole,
  QueryObligation,
  SymbolIdentity,
} from './obligations';
import { deriveObligationDisposition } from './obligations';
import type { AnchorMatch } from './anchors';
import type { ExpansionResult } from './expansion';
import type { TracePath } from './obligations';
import type { EvidenceGap } from './ledger';

// Re-export EvidenceGap for callers that don't import ledger directly.
export type { EvidenceGap } from './ledger';

// ===========================================================================
// Query interpretation
// ===========================================================================

/**
 * Derive normalized query obligations from explicit symbols, endpoints,
 * mechanism terms and requested relationships (§271-§275).
 *
 * These are NOT framework-name rules and cannot invent unspecified
 * source paths. Failure to normalize a requested mechanism, branch or
 * relationship creates a `query-interpretation` gap and `partial`, never
 * an artificially complete subset.
 *
 * Slice 3.5 baseline: every anchor match becomes the endpoint of a
 * `definition` obligation. An ambiguous match also carries a required
 * residual; returning all candidate definitions cannot erase that ambiguity.
 * If the query explicitly mentions mechanism terms
 * (call/registration/scheduling/guard/state/branch/exception),
 * additional obligations are derived.
 */
export interface QueryInterpretation {
  obligations: QueryObligation[];
  /** Clues that could not be normalized into any obligation. */
  interpretationGaps: EvidenceGap[];
}

const MECHANISM_KEYWORDS: Record<string, EvidenceRole> = {
  call: 'invocation-site',
  calls: 'invocation-site',
  calling: 'invocation-site',
  invoke: 'invocation-site',
  invokes: 'invocation-site',
  invoking: 'invocation-site',
  register: 'registration-site',
  registers: 'registration-site',
  registered: 'registration-site',
  registering: 'registration-site',
  registration: 'registration-site',
  schedule: 'scheduling-site',
  schedules: 'scheduling-site',
  scheduled: 'scheduling-site',
  scheduling: 'scheduling-site',
  cron: 'scheduling-site',
  guard: 'condition',
  guards: 'condition',
  guarded: 'condition',
  if: 'condition',
  when: 'condition',
  state: 'state-mutation',
  mutate: 'state-mutation',
  mutates: 'state-mutation',
  mutated: 'state-mutation',
  mutating: 'state-mutation',
  alternative: 'alternative-branch',
  else: 'alternative-branch',
  exception: 'exception-branch',
  exceptions: 'exception-branch',
  error: 'exception-branch',
  errors: 'exception-branch',
  catch: 'exception-branch',
  catches: 'exception-branch',
  throw: 'exception-branch',
  throws: 'exception-branch',
  thrown: 'exception-branch',
  throwing: 'exception-branch',
};

export function interpretQuery(
  query: string,
  anchors: readonly AnchorMatch[],
): QueryInterpretation {
  const obligations: QueryObligation[] = [];
  const interpretationGaps: EvidenceGap[] = [];
  const lowerQuery = query.toLowerCase();

  // Always derive a `definition` obligation per anchor. Ambiguity is a
  // required query residual: returning every candidate definition does not
  // prove that the bare clue identified a unique endpoint (§432-§445).
  for (const anchor of anchors) {
    const symbol: SymbolIdentity | undefined = anchor.symbol;
    if (anchor.ambiguous) {
      interpretationGaps.push({
        id: `gap-ob-def-${anchor.nodeId}`,
        reason: 'graph-semantics-blocker',
        detail: `Anchor clue "${anchor.clue}" has multiple equally-valid definitions; candidates are retained without selecting a unique endpoint`,
        location: anchor.symbol?.location,
      });
    }
    obligations.push({
      id: `ob-def-${anchor.nodeId}`,
      role: 'definition',
      endpoint: symbol,
      required: true,
      requirementIds: [],
      disposition: 'unresolved',
      gapId: anchor.ambiguous ? `gap-ob-def-${anchor.nodeId}` : undefined,
    });
  }

  // Detect mechanism keywords and derive additional obligations.
  const detectedRoles = new Set<EvidenceRole>();
  for (const [keyword, role] of Object.entries(MECHANISM_KEYWORDS)) {
    if (new RegExp(`\\b${keyword}\\b`, 'i').test(lowerQuery)) {
      detectedRoles.add(role);
    }
  }
  for (const role of detectedRoles) {
    for (const anchor of anchors) {
      obligations.push({
        id: `ob-${role}-${anchor.nodeId}`,
        role,
        endpoint: anchor.symbol,
        required: true,
        requirementIds: [],
        disposition: 'unresolved',
      });
    }
  }

  // If the query named a mechanism but no anchor matched, record a
  // query-interpretation gap.
  if (anchors.length === 0 && detectedRoles.size > 0) {
    interpretationGaps.push({
      id: 'qi:no-anchor',
      reason: 'query-interpretation',
      detail: `Query requests mechanism roles (${[...detectedRoles].join(', ')}) but no anchor could be resolved`,
    });
  }

  return { obligations, interpretationGaps };
}

// ===========================================================================
// Closure
// ===========================================================================

export interface ClosureResult {
  obligations: QueryObligation[];
  requirements: EvidenceRequirement[];
  gaps: EvidenceGap[];
}

/**
 * Definition obligations retain their direct anchor evidence. Mechanism-role
 * obligations require structured role/target/direction bindings that are not
 * present in this slice, so touching relations cannot satisfy them. Supporting
 * relations remain graph assertions and require their own verified site.
 *
 * Graph-semantics blockers (§432-§434) become explicit gaps; they
 * never silently close an obligation.
 */
export function closeObligations(
  interpretation: QueryInterpretation,
  anchors: readonly AnchorMatch[],
  expansion: ExpansionResult,
  traces: readonly TracePath[],
): ClosureResult {
  const obligations: QueryObligation[] = [];
  const requirements: EvidenceRequirement[] = [];
  const gaps: EvidenceGap[] = [
    ...interpretation.interpretationGaps,
    ...expansion.relationBlockers.map((blocker) => ({
      id: `gap-relation-${blocker.relationId}-${blocker.code}`,
      reason: 'graph-semantics-blocker' as const,
      detail: `${blocker.code}: ${blocker.detail}`,
    })),
  ];
  const blockerGapIdsByRelation = new Map<string, string[]>();
  for (const blocker of expansion.relationBlockers) {
    const ids = blockerGapIdsByRelation.get(blocker.relationId) ?? [];
    ids.push(`gap-relation-${blocker.relationId}-${blocker.code}`);
    blockerGapIdsByRelation.set(blocker.relationId, ids);
  }
  const anchorById = new Map(anchors.map((a) => [a.nodeId, a]));

  const unresolvedRole = (obligation: QueryObligation, detail: string): void => {
    const gapId = `gap-${obligation.id}`;
    if (!gaps.some((gap) => gap.id === gapId)) {
      gaps.push({ id: gapId, reason: 'graph-semantics-blocker', detail });
    }
    obligation.gapId = gapId;
  };

  // Helper: register a requirement and link it to its obligation.
  const addRequirement = (
    obligation: QueryObligation,
    partial: Omit<EvidenceRequirement, 'obligationIds' | 'disposition'>
      & Pick<Partial<EvidenceRequirement>, 'disposition'>,
  ): EvidenceRequirement => {
    const relationBlockerGapIds = partial.relationId
      ? blockerGapIdsByRelation.get(partial.relationId) : undefined;
    const relationBlockerGapId = relationBlockerGapIds?.[0];
    const missingSource = partial.role !== 'definition' && !partial.source;
    const reasonCode = relationBlockerGapId ? 'graph-semantics-blocker'
      : partial.reasonCode ?? (missingSource ? 'graph-semantics-blocker' : undefined);
    const req: EvidenceRequirement = {
      ...partial,
      obligationIds: [obligation.id],
      disposition: relationBlockerGapId || missingSource ? 'omitted' : partial.disposition ?? 'returned',
      reasonCode,
      gapId: relationBlockerGapId ?? partial.gapId,
      relationBlockerGapIds,
    };
    if (missingSource && !relationBlockerGapId) {
      gaps.push({
        id: partial.id,
        reason: 'graph-semantics-blocker',
        detail: 'selected relationship has no exact observation or structured role site',
      });
      req.gapId = partial.id;
    }
    if (relationBlockerGapId) {
      unresolvedRole(obligation, `Relation ${partial.relationId} has a normalization blocker`);
    }
    requirements.push(req);
    obligation.requirementIds.push(req.id);
    return req;
  };

  for (const ob of interpretation.obligations) {
    // Find the anchor by node id embedded in the obligation id.
    // Convention: ob-def-<nodeId>, ob-<role>-<nodeId>. Node ids may
    // themselves contain '-', so strip only the known prefix.
    const nodeId = ob.id.replace(/^ob-(?:def|invocation-site|registration-site|scheduling-site|condition|state-mutation|alternative-branch|exception-branch|external-terminal|supporting)-/, '');
    const matchedAnchor = anchorById.get(nodeId);

    if (!matchedAnchor) {
      // No anchor → obligation stays unresolved.
      ob.disposition = 'unresolved';
      gaps.push({
        id: `gap-${ob.id}`,
        reason: 'graph-semantics-blocker',
        detail: `No anchor for obligation ${ob.id}`,
      });
      obligations.push(ob);
      continue;
    }

    switch (ob.role) {
      case 'definition': {
        // Definition requirement points at the anchor's source location.
        addRequirement(ob, {
          id: `req-def-${matchedAnchor.nodeId}`,
          kind: 'anchor',
          role: 'definition',
          requirement: 'required',
          provenance: {},
          source: matchedAnchor.location,
        });
        break;
      }
      case 'invocation-site':
      case 'registration-site':
      case 'scheduling-site':
      case 'condition':
      case 'state-mutation':
      case 'alternative-branch':
      case 'exception-branch': {
        // No structured target/role/direction binding exists yet. Do not
        // infer one from touching edges, keywords or registration text.
        unresolvedRole(ob, `No structured role/target/direction binding for ${ob.role}`);
        break;
      }
      case 'external-terminal':
      case 'supporting': {
        // Supporting requirements: register every trace step that
        // touches the anchor.
        for (const path of traces) {
          for (const step of path.steps) {
            const rel = expansion.relations.get(step.relationId);
            if (!rel) continue;
            if (rel.sourceNodeId !== matchedAnchor.nodeId && rel.targetNodeId !== matchedAnchor.nodeId) continue;
            addRequirement(ob, {
              id: `req-sup-${rel.id}`,
              kind: 'path-relation',
              role: 'supporting',
              requirement: 'supporting',
              relationId: rel.id,
              provenance: rel.provenance,
              source: rel.site,
            });
          }
        }
        break;
      }
    }

    // Derive disposition per contract §390-§395.
    const obReqs = requirements.filter((r) => r.obligationIds.includes(ob.id));
    ob.disposition = deriveObligationDisposition(ob, obReqs);
    obligations.push(ob);
  }

  return { obligations, requirements, gaps };
}

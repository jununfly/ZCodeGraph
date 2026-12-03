/**
 * Slice 3.3: Bounded expansion (DES-universal-structural-explore-v1 §446-§450).
 *
 * Expand both directions from anchors through typed relations, including
 * relations that lead to new files. Search prioritizes closing obligations
 * between anchors and resolving dispatch/state boundaries, NOT general
 * graph centrality.
 *
 * Fixed implementation ceilings (§450):
 *   - seeds / visited nodes / adjacency rows / rounds / source reads.
 *   - Repeated requests or cache hits do NOT consume another unique
 *     visit/read (§494-§496).
 *   - Work exhaustion stops discovery, preserves selected requirements
 *     and adds a `search-limit` gap to each unclosed obligation. It
 *     never deletes already selected evidence or declares path absence
 *     (§490-§493).
 *
 * Same algorithm serves all repos (§473). No repo/framework branches.
 */

import type { Edge, Node } from '../types';
import type { ExploreReadSnapshot } from './snapshot';
import type { AnchorMatch } from './anchors';
import type { EvidenceRelation } from './obligations';
import {
  normalizeEvidenceRelation,
  type NormalizedEvidenceRelation,
  type RawOccurrenceIdentity,
  type RelationBlocker,
} from './relation-normalization';

export { classifyEdgeSemantics, deriveEdgeCertainty } from './relation-normalization';

// ===========================================================================
// Ceilings
// ===========================================================================

/** Fixed work ceilings for bounded expansion. */
export const EXPANSION_WORK_CEILING = Object.freeze({
  /** Max unique visited nodes. */
  maxUniqueVisitedNodes: 4096,
  /** Max adjacency rows returned (sum of in+out per node). */
  maxAdjacencyRows: 8192,
  /** Max BFS rounds from the seed set. */
  maxRounds: 8,
});

// ===========================================================================
// Graph surface
// ===========================================================================

/**
 * Narrow graph surface for expansion. Implementations MUST call
 * `snapshot.assertActive()` inside every method.
 */
export interface ExpansionGraphRead {
  getOutgoingEdges(nodeId: string): Edge[];
  getIncomingEdges(nodeId: string): Edge[];
  getNode(nodeId: string): Node | undefined;
}

// ===========================================================================
// Edge classification
// ===========================================================================

/**
 * Semantic and certainty classification live in the pure normalization
 * module. They remain re-exported here for the existing internal tests
 * and callers; neither uses BFS discovery direction.
 */

// ===========================================================================
// Expansion result
// ===========================================================================

/** One visited node in the expansion. */
export interface VisitedNode {
  nodeId: string;
  /** BFS round at which this node was first visited. */
  round: number;
  /** How we reached this node (the relation that led to it). */
  viaRelationId?: string;
}

/** A raw adjacency observation, retained independently of logical relation deduplication. */
export interface RawRelationOccurrence {
  relationId: string;
  nodeId: string;
  round: number;
  readIndex: number;
  discoveryDirection: 'outgoing' | 'incoming';
  identity: RawOccurrenceIdentity;
}

/** Result of bounded expansion. */
export interface ExpansionResult {
  /** All visited nodes keyed by id. */
  visited: ReadonlyMap<string, VisitedNode>;
  /** All relations discovered during expansion, keyed by id. */
  relations: ReadonlyMap<string, EvidenceRelation>;
  /** Normalization blockers retain their relation link for the evidence ledger. */
  relationBlockers: readonly RelationBlocker[];
  /** Raw accepted adjacency occurrences, including exact duplicates. */
  occurrences: readonly RawRelationOccurrence[];
  /** Duplicate raw observations which share the full logical identity. */
  exactDuplicateOccurrences: number;
  /** Number of adjacency rows consumed (in+out summed). */
  adjacencyRows: number;
  /** Number of BFS rounds actually executed. */
  rounds: number;
  /** True iff the search hit any ceiling before completing. */
  exhausted: boolean;
  /** Reason for exhaustion, if exhausted=true. */
  exhaustionReason?: 'visited-ceiling' | 'adjacency-ceiling' | 'rounds-ceiling';
  /** Nodes that were queued but never visited due to exhaustion. */
  unvisitedNodeIds: string[];
}

// ===========================================================================
// Relation id composition (§414-§416)
// ===========================================================================

/**
 * `composeRelationId()` only receives a complete normalization result;
 * it cannot reinterpret raw metadata independently of that result.
 */
export function composeRelationId(normalized: NormalizedEvidenceRelation): string {
  return normalized.relation.id;
}

// ===========================================================================
// Bounded expansion (BFS)
// ===========================================================================

/**
 * Expand from anchors via bounded BFS through typed relations.
 *
 * The expansion visits both directions (incoming+outgoing) so that
 * callers/callees/registration sites of an anchor are discovered in
 * the same pass. Each visited node is recorded with the round at
 * which it was first seen; revisiting an already-visited node does
 * NOT consume another unique visit.
 */
export function expandFromAnchors(
  anchors: readonly AnchorMatch[],
  graph: ExpansionGraphRead,
  snapshot: ExploreReadSnapshot,
): ExpansionResult {
  const visited = new Map<string, VisitedNode>();
  const relations = new Map<string, EvidenceRelation>();
  const relationBlockers = new Map<string, RelationBlocker>();
  const occurrences: RawRelationOccurrence[] = [];
  const identityBytesByRelationId = new Map<string, string>();
  const endpointNodes = new Map<string, Node | undefined>();
  let exactDuplicateOccurrences = 0;
  let adjacencyRows = 0;
  let rounds = 0;
  let exhausted = false;
  let exhaustionReason: ExpansionResult['exhaustionReason'];
  let readIndex = 0;
  const queued: Array<{ nodeId: string; round: number; viaRelationId?: string }> = [];

  // Each endpoint is read at most once per expansion. This cache is scoped
  // to the caller's existing snapshot boundary; it does not own a read view.
  const getEndpoint = (nodeId: string): Node | undefined => {
    if (!endpointNodes.has(nodeId)) endpointNodes.set(nodeId, graph.getNode(nodeId));
    return endpointNodes.get(nodeId);
  };

  const acceptOccurrence = (
    edge: Edge,
    nodeId: string,
    round: number,
    discoveryDirection: 'outgoing' | 'incoming',
  ): string => {
    const normalized = normalizeEvidenceRelation(edge, {
      source: getEndpoint(edge.source),
      target: getEndpoint(edge.target),
    });
    const relationId = normalized.relation.id;
    const previousBytes = identityBytesByRelationId.get(relationId);
    if (previousBytes !== undefined) {
      if (previousBytes !== normalized.rawOccurrenceIdentity.canonicalHex) {
        throw new Error(`graph-unavailable: relation identity collision: ${relationId}`);
      }
      exactDuplicateOccurrences += 1;
    } else {
      identityBytesByRelationId.set(relationId, normalized.rawOccurrenceIdentity.canonicalHex);
      relations.set(relationId, normalized.relation);
    }
    occurrences.push({
      relationId, nodeId, round, readIndex, discoveryDirection,
      identity: normalized.rawOccurrenceIdentity,
    });
    readIndex += 1;
    for (const blocker of normalized.blockers) {
      const key = `${relationId}:${blocker.code}`;
      if (!relationBlockers.has(key)) relationBlockers.set(key, blocker);
    }
    return relationId;
  };

  // Seed with anchors (round 0).
  for (const a of anchors) {
    if (!visited.has(a.nodeId)) {
      visited.set(a.nodeId, { nodeId: a.nodeId, round: 0 });
      queued.push({ nodeId: a.nodeId, round: 0 });
    }
  }

  while (queued.length > 0 && !exhausted) {
    snapshot.assertActive();
    const current = queued.shift()!;
    const nodeId = current.nodeId;

    // Round ceiling.
    if (current.round > EXPANSION_WORK_CEILING.maxRounds) {
      exhausted = true;
      exhaustionReason = 'rounds-ceiling';
      break;
    }
    rounds = Math.max(rounds, current.round);

    // Adjacency row ceiling.
    const outgoing = graph.getOutgoingEdges(nodeId);
    const incoming = graph.getIncomingEdges(nodeId);
    const rowsForNode = outgoing.length + incoming.length;
    if (adjacencyRows + rowsForNode > EXPANSION_WORK_CEILING.maxAdjacencyRows) {
      exhausted = true;
      exhaustionReason = 'adjacency-ceiling';
      break;
    }
    adjacencyRows += rowsForNode;

    // Process outgoing edges without reversing the graph relation.
    for (const edge of outgoing) {
      const relationId = acceptOccurrence(edge, nodeId, current.round, 'outgoing');
      // Visit target.
      if (!visited.has(edge.target)) {
        if (visited.size >= EXPANSION_WORK_CEILING.maxUniqueVisitedNodes) {
          exhausted = true;
          exhaustionReason = 'visited-ceiling';
          break;
        }
        visited.set(edge.target, { nodeId: edge.target, round: current.round + 1, viaRelationId: relationId });
        queued.push({ nodeId: edge.target, round: current.round + 1, viaRelationId: relationId });
      }
    }

    if (exhausted) break;

    // Process incoming edges, preserving source -> target in the relation.
    for (const edge of incoming) {
      const relationId = acceptOccurrence(edge, nodeId, current.round, 'incoming');
      // Visit source.
      if (!visited.has(edge.source)) {
        if (visited.size >= EXPANSION_WORK_CEILING.maxUniqueVisitedNodes) {
          exhausted = true;
          exhaustionReason = 'visited-ceiling';
          break;
        }
        visited.set(edge.source, { nodeId: edge.source, round: current.round + 1, viaRelationId: relationId });
        queued.push({ nodeId: edge.source, round: current.round + 1, viaRelationId: relationId });
      }
    }
  }

  return {
    visited,
    relations,
    relationBlockers: [...relationBlockers.values()],
    occurrences,
    exactDuplicateOccurrences,
    adjacencyRows,
    rounds,
    exhausted,
    exhaustionReason,
    unvisitedNodeIds: queued.map((q) => q.nodeId),
  };
}

import { createHash } from 'node:crypto';
import type { Edge, EdgeKind, Node } from '../types';
import type { EvidenceRelation, EdgeProvenance, EvidenceCertainty, RelationSemantics, SourceLocation, SymbolIdentity } from './obligations';

/** Map edge kinds to the existing internal relation semantics. */
export function classifyEdgeSemantics(kind: EdgeKind): RelationSemantics {
  switch (kind) {
    case 'calls':
    case 'instantiates':
      return 'direct-call';
    case 'extends':
    case 'implements':
    case 'overrides':
      return 'potential-dispatch';
    case 'decorates':
      return 'registration';
    default:
      return 'non-execution';
  }
}

/** Origin describes extraction certainty, not source-position attribution. */
export function deriveEdgeCertainty(edge: Edge): EvidenceCertainty {
  if (edge.edgeOrigin === 'tree-sitter' || edge.edgeOrigin === 'rust-finalization') return 'observed';
  if (edge.edgeOrigin === 'scip') return 'resolved';
  if (edge.edgeOrigin === 'heuristic') return 'inferred';
  return 'ambiguous';
}


/** Internal normalization limits: detail is bounded; blockers are never discarded. */
export const RELATION_NORMALIZATION_LIMITS = Object.freeze({
  provenanceStringUtf8Bytes: 256,
  detailUtf8Bytes: 256,
  rawGraphNodes: 100_000,
  rawDepth: 64,
});

export type RelationBlockerCode =
  | 'missing-source-node'
  | 'missing-target-node'
  | 'invalid-source-path'
  | 'invalid-occurrence-position'
  | 'invalid-observation-position'
  | 'unverified-position-attribution'
  | 'invalid-registered-at'
  | 'invalid-provenance-field'
  | 'unavailable-candidate-identity'
  | 'unsupported-raw-metadata';

export interface RelationBlocker {
  relationId: string;
  code: RelationBlockerCode;
  detail: string;
}

export interface ObservationSite {
  filePath: string;
  line: number;
  column?: number;
}

export interface RelationEndpointNodes {
  source?: Node;
  target?: Node;
}

export type PositionAttribution = 'source-proven' | 'unverified';
export type ObservationFileState = 'unavailable-source-node' | 'attributed-valid' | 'unattributed-or-invalid';
export type PositionState = 'absent' | 'valid' | 'invalid';
export type CandidateState = 'absent' | 'validated-empty' | 'validated' | 'unavailable';

export interface RawOccurrenceIdentity {
  encoding: 'relation-v1';
  canonicalBytes: Uint8Array;
  canonicalHex: string;
  rawEdge: {
    source: string;
    target: string;
    kind: Edge['kind'];
    edgeOrigin?: Edge['edgeOrigin'];
    line?: unknown;
    column?: unknown;
    metadata?: unknown;
  };
  sourceNode: {
    id?: string;
    filePath?: unknown;
  };
  observation: {
    attribution: PositionAttribution;
    fileState: ObservationFileState;
    filePath?: string;
    rawLine: unknown;
    rawColumn: unknown;
    lineState: PositionState;
    columnState: PositionState;
  };
  registeredAt: {
    state: PositionState;
    filePath?: string;
    line?: number;
  };
  candidateState: CandidateState;
}

export interface NormalizedEvidenceRelation {
  relation: EvidenceRelation;
  rawOccurrenceIdentity: RawOccurrenceIdentity;
  observationSite?: ObservationSite;
  blockers: RelationBlocker[];
}

export class UnsupportedRawMetadataError extends Error {
  readonly code = 'unsupported-raw-metadata' as const;
  constructor(detail: string) {
    super(`unsupported-raw-metadata: ${boundedDetail(detail)}`);
    this.name = 'UnsupportedRawMetadataError';
  }
}

function boundedDetail(value: string): string {
  return Buffer.byteLength(value, 'utf8') <= RELATION_NORMALIZATION_LIMITS.detailUtf8Bytes
    ? value : `${value.slice(0, RELATION_NORMALIZATION_LIMITS.detailUtf8Bytes - 3)}...`;
}

function textBytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

class CanonicalWriter {
  private readonly chunks: Uint8Array[] = [];
  tag(value: number): void {
    this.chunks.push(Uint8Array.of(value));
  }
  rawBytes(value: Uint8Array): void {
    this.chunks.push(value);
  }
  u32(value: number): void {
    if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff) {
      throw new UnsupportedRawMetadataError('u32 encoding bound exceeded');
    }
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value, false);
    this.rawBytes(bytes);
  }
  u64(value: number): void {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new UnsupportedRawMetadataError('u64 requires a non-negative safe integer');
    }
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setBigUint64(0, BigInt(value), false);
    this.rawBytes(bytes);
  }
  bytes(value: Uint8Array): void {
    this.u32(value.byteLength);
    this.chunks.push(value);
  }
  string(value: string): void {
    this.bytes(textBytes(value));
  }
  identityString(value: string): void {
    if (hasLoneSurrogate(value)) {
      const nested = new CanonicalWriter();
      writeRawString(nested, value);
      this.bytes(nested.finish());
    } else {
      this.string(value);
    }
  }
  tagged<T>(value: T | undefined, write: (value: T) => void): void {
    if (value === undefined) {
      this.tag(0);
      return;
    }
    this.tag(1);
    write(value);
  }
  record(fields: ReadonlyArray<readonly [string, (this: CanonicalWriter) => void]>): void {
    this.u32(fields.length);
    for (const [name, write] of fields) {
      this.string(name);
      const nested = new CanonicalWriter();
      write.call(nested);
      this.bytes(nested.finish());
    }
  }
  finish(): Uint8Array {
    const length = this.chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const result = new Uint8Array(length);
    let offset = 0;
    for (const chunk of this.chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result;
  }
}

function compareUtf16(a: string, b: string): number {
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index++) {
    const difference = a.charCodeAt(index) - b.charCodeAt(index);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const length = Math.min(a.byteLength, b.byteLength);
  for (let index = 0; index < length; index++) {
    const difference = a[index]! - b[index]!;
    if (difference !== 0) return difference;
  }
  return a.byteLength - b.byteLength;
}

function hasLoneSurrogate(value: string): boolean {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value);
}

function writeRawString(writer: CanonicalWriter, value: string): void {
  if (hasLoneSurrogate(value)) {
    writer.tag(10);
    const bytes = new Uint8Array(value.length * 2);
    for (let index = 0; index < value.length; index++) {
      new DataView(bytes.buffer).setUint16(index * 2, value.charCodeAt(index), true);
    }
    writer.bytes(bytes);
    return;
  }
  writer.tag(9);
  writer.bytes(textBytes(value));
}

function rawWriter(value: unknown, ancestors: Set<object>, counter: { count: number }, depth = 0): CanonicalWriter {
  counter.count += 1;
  if (counter.count > RELATION_NORMALIZATION_LIMITS.rawGraphNodes || depth > RELATION_NORMALIZATION_LIMITS.rawDepth) {
    throw new UnsupportedRawMetadataError('raw metadata graph bound exceeded');
  }
  const writer = new CanonicalWriter();
  if (value === undefined) { writer.tag(4); return writer; }
  if (value === null) { writer.tag(1); return writer; }
  if (value === false) { writer.tag(2); return writer; }
  if (value === true) { writer.tag(3); return writer; }
  switch (typeof value) {
    case 'number':
      if (Number.isNaN(value)) writer.tag(6);
      else if (value === Infinity) writer.tag(7);
      else if (value === -Infinity) writer.tag(8);
      else {
        writer.tag(5);
        const bytes = new Uint8Array(8);
        new DataView(bytes.buffer).setFloat64(0, value, false);
        writer.rawBytes(bytes);
      }
      return writer;
    case 'bigint':
      writer.tag(11);
      writer.bytes(textBytes(value.toString(10)));
      return writer;
    case 'string':
      writeRawString(writer, value);
      return writer;
    case 'object': {
      if (ancestors.has(value)) throw new UnsupportedRawMetadataError('cyclic raw metadata');
      if (Array.isArray(value)) {
        const prototype: unknown = Object.getPrototypeOf(value);
        if (prototype !== Array.prototype && prototype !== null) {
          throw new UnsupportedRawMetadataError('array with custom prototype');
        }
        ancestors.add(value);
        writer.tag(12);
        writer.u32(value.length);
        for (let index = 0; index < value.length; index++) {
          const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
          if (!descriptor || !('value' in descriptor)) {
            throw new UnsupportedRawMetadataError('sparse array or accessor element');
          }
          writer.bytes(rawWriter(descriptor.value, ancestors, counter, depth + 1).finish());
        }
        ancestors.delete(value);
        return writer;
      }
      const prototype: unknown = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new UnsupportedRawMetadataError('non-plain object or custom prototype');
      }
      const keys = Object.keys(value);
      for (const key of keys) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !('value' in descriptor)) {
          throw new UnsupportedRawMetadataError('raw metadata accessor');
        }
      }
      keys.sort(compareUtf16);
      ancestors.add(value);
      writer.tag(13);
      writer.u32(keys.length);
      for (const key of keys) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
        const keyWriter = new CanonicalWriter();
        writeRawString(keyWriter, key);
        writer.bytes(keyWriter.finish());
        writer.bytes(rawWriter(descriptor.value, ancestors, counter, depth + 1).finish());
      }
      ancestors.delete(value);
      return writer;
    }
    default:
      throw new UnsupportedRawMetadataError(`unsupported raw value type: ${typeof value}`);
  }
}

function ownDataProperties(value: object): Map<string, unknown> {
  const keys = Reflect.ownKeys(value);
  const properties = new Map<string, unknown>();
  for (const key of keys) {
    if (typeof key !== 'string') throw new UnsupportedRawMetadataError('symbol-keyed raw metadata');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) {
      throw new UnsupportedRawMetadataError('raw metadata accessor');
    }
    if (key !== 'length' && !descriptor.enumerable) {
      throw new UnsupportedRawMetadataError('non-enumerable raw metadata property');
    }
    properties.set(key, descriptor.value);
  }
  return properties;
}

/** Capture untrusted JSON-like input before any named provenance projection. */
function snapshotRawValue(
  value: unknown,
  ancestors: Set<object> = new Set(),
  counter: { count: number } = { count: 0 },
  depth = 0,
): unknown {
  counter.count += 1;
  if (counter.count > RELATION_NORMALIZATION_LIMITS.rawGraphNodes || depth > RELATION_NORMALIZATION_LIMITS.rawDepth) {
    throw new UnsupportedRawMetadataError('raw metadata graph bound exceeded');
  }
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
  if (typeof value === 'function') throw new UnsupportedRawMetadataError('unsupported raw value type: function');
  if (ancestors.has(value)) throw new UnsupportedRawMetadataError('cyclic raw metadata');
  const prototype: unknown = Object.getPrototypeOf(value);
  const properties = ownDataProperties(value);
  ancestors.add(value);
  let snapshot: unknown;
  if (Array.isArray(value)) {
    if (prototype !== Array.prototype && prototype !== null) {
      throw new UnsupportedRawMetadataError('array with custom prototype');
    }
    if (properties.size !== value.length + 1) {
      throw new UnsupportedRawMetadataError('array has unsupported extra own properties');
    }
    const copy: unknown[] = [];
    for (let index = 0; index < value.length; index += 1) {
      if (!properties.has(String(index))) throw new UnsupportedRawMetadataError('sparse array element');
      copy.push(snapshotRawValue(properties.get(String(index)), ancestors, counter, depth + 1));
    }
    snapshot = copy;
  } else {
    if (prototype !== Object.prototype && prototype !== null) {
      throw new UnsupportedRawMetadataError('non-plain object or custom prototype');
    }
    const copy: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [key, property] of properties) {
      copy[key] = snapshotRawValue(property, ancestors, counter, depth + 1);
    }
    snapshot = copy;
  }
  ancestors.delete(value);
  return snapshot;
}

export function canonicalRawValue(value: unknown): Uint8Array {
  return rawWriter(snapshotRawValue(value), new Set(), { count: 0 }).finish();
}

export function parseRootRelativePath(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')
    || hasLoneSurrogate(value) || /[\r\n\u2028\u2029]/.test(value)) return undefined;
  const normalized = value.replace(/\\/g, '/');
  if (normalized.startsWith('/') || normalized.startsWith('//')
    || /^[A-Za-z]:/.test(normalized) || normalized.includes('\0')) return undefined;
  const segments = normalized.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return undefined;
  return normalized;
}

function parseRegisteredAt(value: unknown): { state: PositionState; filePath?: string; line?: number } {
  if (value === undefined) return { state: 'absent' };
  if (typeof value !== 'string') return { state: 'invalid' };
  const separator = value.lastIndexOf(':');
  if (separator <= 0) return { state: 'invalid' };
  const filePath = parseRootRelativePath(value.slice(0, separator));
  const rawLine = value.slice(separator + 1);
  if (!filePath || !/^(?:0|[1-9][0-9]*)$/.test(rawLine)) return { state: 'invalid' };
  const line = Number(rawLine);
  if (!Number.isSafeInteger(line) || line < 1) return { state: 'invalid' };
  return { state: 'valid', filePath, line };
}

function boundedProvenanceString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0
    && Buffer.byteLength(value, 'utf8') <= RELATION_NORMALIZATION_LIMITS.provenanceStringUtf8Bytes
    ? value : undefined;
}

/**
 * Registry of versioned producer/occurrence-file contracts. It is empty for
 * the current persisted Edge format: resolvedBy describes target selection,
 * not which extractor produced the occurrence or which file contains it.
 * Neither a resolver name nor a tree-sitter/finalization origin can restore
 * those lost facts. Future registrations require producer-side proof first.
 */
export function classifyEdgePositionAttribution(_edge: Edge): PositionAttribution {
  return 'unverified';
}

function symbolCandidate(value: unknown): SymbolIdentity | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const candidate = value as Record<string, unknown>;
  const name = boundedProvenanceString(candidate.name);
  const location = boundedProvenanceString(candidate.location);
  if (!name || !location) return undefined;
  const container = candidate.container === undefined ? undefined : boundedProvenanceString(candidate.container);
  if (candidate.container !== undefined && !container) return undefined;
  if (candidate.parameterTypes !== undefined
    && (!Array.isArray(candidate.parameterTypes)
      || candidate.parameterTypes.some((item) => boundedProvenanceString(item) === undefined))) return undefined;
  if (candidate.arity !== undefined
    && (!Number.isSafeInteger(candidate.arity) || (candidate.arity as number) < 0)) return undefined;
  return {
    name, location, container,
    parameterTypes: candidate.parameterTypes as string[] | undefined,
    arity: candidate.arity as number | undefined,
  };
}

function writeCandidate(writer: CanonicalWriter, candidate: SymbolIdentity): void {
  writer.record([
    ['name', function () { this.identityString(candidate.name); }],
    ['container', function () { this.tagged(candidate.container, (value) => this.identityString(value)); }],
    ['location', function () { this.identityString(candidate.location); }],
    ['parameterTypes', function () {
      this.tagged(candidate.parameterTypes, (values: readonly string[]) => {
        this.u32(values.length);
        for (const value of values) this.identityString(value);
      });
    }],
    ['arity', function () {
      this.tagged(candidate.arity, (value) => {
        const encoded = new CanonicalWriter();
        encoded.u64(value);
        this.bytes(encoded.finish());
      });
    }],
  ]);
}

export function composeNormalizedRelationId(identity: RawOccurrenceIdentity): string {
  return `rel-v1-${createHash('sha256').update(identity.canonicalBytes).digest('hex')}`;
}

function toSourceLocation(site: ObservationSite): SourceLocation {
  return { filePath: site.filePath, startLine: site.line, endLine: site.line };
}

/** Pure Edge + endpoint projection. No graph, filesystem, clock or query reads. */
export function normalizeEvidenceRelation(
  edge: Edge,
  endpointNodes: RelationEndpointNodes,
): NormalizedEvidenceRelation {
  if (edge.source.length === 0 || edge.target.length === 0 || edge.kind.length === 0) {
    throw new UnsupportedRawMetadataError('empty endpoint or edge kind');
  }
  const pending: Array<{ code: RelationBlockerCode; detail: string }> = [];
  const rawMetadata = edge.metadata;
  const metadata = rawMetadata === undefined ? undefined
    : snapshotRawValue(rawMetadata) as Record<string, unknown>;
  const rawLine = edge.line;
  const rawColumn = edge.column;
  const lineState: PositionState = rawLine === undefined ? 'absent'
    : Number.isSafeInteger(rawLine) && rawLine >= 1 ? 'valid' : 'invalid';
  const columnState: PositionState = rawColumn === undefined ? 'absent'
    : Number.isSafeInteger(rawColumn) && rawColumn >= 0 ? 'valid' : 'invalid';
  if (lineState === 'invalid' || columnState === 'invalid') {
    pending.push({ code: 'invalid-occurrence-position', detail: 'raw line/column is not a structurally valid occurrence' });
  }
  const sourceNode = endpointNodes.source;
  const targetNode = endpointNodes.target;
  if (!sourceNode) pending.push({ code: 'missing-source-node', detail: 'source endpoint node is unavailable' });
  if (!targetNode) pending.push({ code: 'missing-target-node', detail: 'target endpoint node is unavailable' });
  const filePath = parseRootRelativePath(sourceNode?.filePath);
  if (sourceNode && !filePath) pending.push({ code: 'invalid-source-path', detail: 'source endpoint filePath is not root-relative' });
  const attribution = classifyEdgePositionAttribution(edge);
  let observationSite: ObservationSite | undefined;
  let fileState: ObservationFileState = !sourceNode ? 'unavailable-source-node' : 'unattributed-or-invalid';
  if (filePath && sourceNode && lineState === 'valid' && columnState !== 'invalid') {
    const line = rawLine as number;
    if (attribution !== 'source-proven') {
      pending.push({ code: 'unverified-position-attribution', detail: 'edge producer does not prove source-file occurrence attribution' });
    } else if (!Number.isSafeInteger(sourceNode.startLine) || !Number.isSafeInteger(sourceNode.endLine)
      || line < sourceNode.startLine || line > sourceNode.endLine) {
      pending.push({ code: 'invalid-observation-position', detail: 'occurrence line falls outside the source endpoint declaration range' });
    } else {
      observationSite = { filePath, line, column: rawColumn as number | undefined };
      fileState = 'attributed-valid';
    }
  } else if (rawLine !== undefined && lineState === 'valid' && attribution !== 'source-proven') {
    pending.push({ code: 'unverified-position-attribution', detail: 'positioned edge has no audited producer attribution' });
  }

  const registeredAt = parseRegisteredAt(metadata?.registeredAt);
  if (registeredAt.state === 'invalid') pending.push({ code: 'invalid-registered-at', detail: 'registeredAt is not a valid root-relative file:line' });
  const resolver = boundedProvenanceString(metadata?.resolvedBy);
  const synthesizedBy = boundedProvenanceString(metadata?.synthesizedBy);
  for (const [key, value] of [['resolvedBy', resolver], ['synthesizedBy', synthesizedBy]] as const) {
    if (metadata?.[key] !== undefined && value === undefined) {
      pending.push({ code: 'invalid-provenance-field', detail: `${key} is not a non-empty bounded string` });
    }
  }

  let candidates: SymbolIdentity[] | undefined;
  let candidateState: CandidateState = 'absent';
  if (metadata?.candidates !== undefined) {
    if (!Array.isArray(metadata.candidates)) {
      candidateState = 'unavailable';
      pending.push({ code: 'invalid-provenance-field', detail: 'candidates is not an array' });
      pending.push({ code: 'unavailable-candidate-identity', detail: 'raw candidate field has no recoverable SymbolIdentity records' });
    } else if (metadata.candidates.length === 0) {
      candidateState = 'validated-empty';
      candidates = [];
    } else {
      const validated = metadata.candidates.map(symbolCandidate);
      if (validated.some((candidate) => candidate === undefined)) {
        candidateState = 'unavailable';
        pending.push({ code: 'unavailable-candidate-identity', detail: 'raw candidates cannot be recovered as complete SymbolIdentity records' });
      } else {
        const encoded = (validated as SymbolIdentity[]).map((candidate) => {
          const writer = new CanonicalWriter();
          writeCandidate(writer, candidate);
          return { candidate, bytes: writer.finish() };
        }).sort((a, b) => compareBytes(a.bytes, b.bytes));
        const unique = encoded.filter((entry, index) => index === 0 || compareBytes(entry.bytes, encoded[index - 1]!.bytes) !== 0);
        candidates = unique.map((entry) => entry.candidate);
        candidateState = 'validated';
      }
    }
  }

  const semantics = classifyEdgeSemantics(edge.kind);
  const observation = { attribution, fileState, filePath, rawLine, rawColumn, lineState, columnState };
  const rawSourceFile = sourceNode && !filePath ? sourceNode.filePath : undefined;
  const canonical = new CanonicalWriter();
  canonical.string('relation-v1');
  canonical.identityString(edge.source);
  canonical.identityString(edge.target);
  canonical.identityString(edge.kind);
  canonical.string(semantics);
  canonical.tagged(edge.edgeOrigin, (value) => canonical.string(value));
  canonical.bytes(canonicalRawValue(rawLine));
  canonical.bytes(canonicalRawValue(rawColumn));
  canonical.tagged(metadata, (value) => canonical.bytes(canonicalRawValue(value)));
  canonical.record([
    ['attribution', function () { this.string(attribution); }],
    ['fileState', function () { this.string(fileState); }],
    ['filePath', function () { this.tagged(filePath, (value) => this.identityString(value)); }],
    ['sourceFileRaw', function () { this.bytes(canonicalRawValue(rawSourceFile)); }],
    ['rawLine', function () { this.bytes(canonicalRawValue(rawLine)); }],
    ['rawColumn', function () { this.bytes(canonicalRawValue(rawColumn)); }],
    ['lineState', function () { this.string(lineState); }],
    ['columnState', function () { this.string(columnState); }],
  ]);
  canonical.tagged(resolver, (value) => canonical.identityString(value));
  canonical.tagged(synthesizedBy, (value) => canonical.identityString(value));
  canonical.record([
    ['state', function () { this.string(registeredAt.state); }],
    ['raw', function () { this.bytes(canonicalRawValue(metadata?.registeredAt)); }],
    ['filePath', function () { this.tagged(registeredAt.filePath, (value) => this.identityString(value)); }],
    ['line', function () { this.tagged(registeredAt.line, (value) => this.string(String(value))); }],
  ]);
  canonical.record([
    ['state', function () { this.string(candidateState); }],
    ['values', function () {
      this.tagged(candidates, (values) => {
        this.u32(values.length);
        for (const candidate of values) {
          const writer = new CanonicalWriter();
          writeCandidate(writer, candidate);
          this.bytes(writer.finish());
        }
      });
    }],
  ]);
  const rawOccurrenceIdentity: RawOccurrenceIdentity = {
    encoding: 'relation-v1',
    canonicalBytes: canonical.finish(),
    canonicalHex: Buffer.from(canonical.finish()).toString('hex'),
    rawEdge: { source: edge.source, target: edge.target, kind: edge.kind,
      edgeOrigin: edge.edgeOrigin, line: rawLine, column: rawColumn, metadata: rawMetadata },
    sourceNode: { id: sourceNode?.id, filePath: sourceNode?.filePath },
    observation,
    registeredAt,
    candidateState,
  };
  const id = composeNormalizedRelationId(rawOccurrenceIdentity);
  const provenance: EdgeProvenance = {
    origin: edge.edgeOrigin, resolver, synthesizedBy,
    source: observationSite ? toSourceLocation(observationSite) : undefined,
    registeredAt: registeredAt.state === 'valid'
      ? { filePath: registeredAt.filePath!, startLine: registeredAt.line!, endLine: registeredAt.line! } : undefined,
    candidates,
  };
  return {
    relation: {
      id, sourceNodeId: edge.source, targetNodeId: edge.target, kind: edge.kind, semantics,
      certainty: deriveEdgeCertainty(edge), provenance,
      site: observationSite ? toSourceLocation(observationSite) : undefined,
      residuals: [],
    },
    rawOccurrenceIdentity,
    observationSite,
    blockers: pending.map((blocker) => ({ ...blocker, relationId: id, detail: boundedDetail(blocker.detail) })),
  };
}

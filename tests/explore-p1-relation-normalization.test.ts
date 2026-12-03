import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Edge, Node } from '../src/types';
import { canonicalRawValue, normalizeEvidenceRelation, parseRootRelativePath } from '../src/explore/relation-normalization';
import { emitSpringJavaKotlinNodes } from '../src/resolution/frameworks/java';
import { ReferenceResolver } from '../src/resolution';
import { QueryBuilder } from '../src/db/queries';
import { DatabaseConnection } from '../src/db';

// Independent, deliberately different construction of the first-valid-v1
// grammar. The constant hex is the hand-audited byte golden; this builder is
// only a readable transcription, not an import of the production encoder.
const minimalCanonicalHex = '0000000b72656c6174696f6e2d76310000000663616c6c6572000000067461726765740000000563616c6c730000000b6469726563742d63616c6c000000000104000000010400000000080000000b6174747269627574696f6e0000000e0000000a756e76657269666965640000000966696c6553746174650000001b00000017756e617661696c61626c652d736f757263652d6e6f64650000000866696c655061746800000001000000000d736f7572636546696c65526177000000050000000104000000077261774c696e6500000005000000010400000009726177436f6c756d6e000000050000000104000000096c696e6553746174650000000a00000006616273656e740000000b636f6c756d6e53746174650000000a00000006616273656e740000000000040000000573746174650000000a00000006616273656e74000000037261770000000500000001040000000866696c65506174680000000100000000046c696e650000000100000000020000000573746174650000000a00000006616273656e740000000676616c7565730000000100';

function minimalCanonicalFixture(): Buffer {
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const bytes = (b: Buffer) => Buffer.concat([u32(b.length), b]);
  const text = (s: string) => bytes(Buffer.from(s, 'utf8'));
  const field = (name: string, value: Buffer) => Buffer.concat([text(name), bytes(value)]);
  const record = (...fields: Buffer[]) => Buffer.concat([u32(fields.length), ...fields]);
  const absent = () => Buffer.from([0]);
  const rawAbsent = () => Buffer.from([4]);
  return Buffer.concat([
    text('relation-v1'), text('caller'), text('target'), text('calls'), text('direct-call'),
    absent(), bytes(rawAbsent()), bytes(rawAbsent()), absent(),
    record(
      field('attribution', text('unverified')),
      field('fileState', text('unavailable-source-node')),
      field('filePath', absent()),
      field('sourceFileRaw', bytes(rawAbsent())),
      field('rawLine', bytes(rawAbsent())),
      field('rawColumn', bytes(rawAbsent())),
      field('lineState', text('absent')),
      field('columnState', text('absent')),
    ),
    absent(), absent(),
    record(
      field('state', text('absent')), field('raw', bytes(rawAbsent())),
      field('filePath', absent()), field('line', absent()),
    ),
    record(field('state', text('absent')), field('values', absent())),
  ]);
}

const registrationCanonicalHex = '0000000b72656c6174696f6e2d76310000000663616c6c6572000000067461726765740000000563616c6c730000000b6469726563742d63616c6c000000000905401400000000000000000009050000000000000000010000005c0d0000000200000011090000000c7265676973746572656441740000001709000000127372632f72656769737472792e74733a31370000000f090000000a7265736f6c766564427900000010090000000b65786163742d6d61746368000000080000000b6174747269627574696f6e0000000e0000000a756e76657269666965640000000966696c6553746174650000001b00000017756e617474726962757465642d6f722d696e76616c69640000000866696c655061746800000012010000000d7372632f63616c6c65722e74730000000d736f7572636546696c65526177000000050000000104000000077261774c696e650000000d0000000905401400000000000000000009726177436f6c756d6e0000000d00000009050000000000000000000000096c696e655374617465000000090000000576616c69640000000b636f6c756d6e5374617465000000090000000576616c6964010000000b65786163742d6d617463680000000004000000057374617465000000090000000576616c6964000000037261770000001b0000001709000000127372632f72656769737472792e74733a31370000000866696c655061746800000014010000000f7372632f72656769737472792e7473000000046c696e650000000701000000023137000000020000000573746174650000000a00000006616273656e740000000676616c7565730000000100';

function registrationCanonicalFixture(): Buffer {
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const bytes = (b: Buffer) => Buffer.concat([u32(b.length), b]);
  const text = (s: string) => bytes(Buffer.from(s, 'utf8'));
  const field = (name: string, value: Buffer) => Buffer.concat([text(name), bytes(value)]);
  const record = (...fields: Buffer[]) => Buffer.concat([u32(fields.length), ...fields]);
  const absent = () => Buffer.from([0]);
  const present = (value: Buffer) => Buffer.concat([Buffer.from([1]), value]);
  const rawAbsent = () => Buffer.from([4]);
  const rawString = (s: string) => Buffer.concat([Buffer.from([9]), bytes(Buffer.from(s, 'utf8'))]);
  const rawNumber = (n: number) => { const b = Buffer.alloc(8); b.writeDoubleBE(n); return Buffer.concat([Buffer.from([5]), b]); };
  return Buffer.concat([
    text('relation-v1'), text('caller'), text('target'), text('calls'), text('direct-call'),
    absent(), bytes(rawNumber(5)), bytes(rawNumber(0)),
    present(bytes(Buffer.concat([
      Buffer.from([13]), u32(2),
      bytes(rawString('registeredAt')), bytes(rawString('src/registry.ts:17')),
      bytes(rawString('resolvedBy')), bytes(rawString('exact-match')),
    ]))),
    record(
      field('attribution', text('unverified')),
      field('fileState', text('unattributed-or-invalid')),
      field('filePath', present(text('src/caller.ts'))),
      field('sourceFileRaw', bytes(rawAbsent())),
      field('rawLine', bytes(rawNumber(5))),
      field('rawColumn', bytes(rawNumber(0))),
      field('lineState', text('valid')),
      field('columnState', text('valid')),
    ),
    present(text('exact-match')), absent(),
    record(
      field('state', text('valid')),
      field('raw', bytes(rawString('src/registry.ts:17'))),
      field('filePath', present(text('src/registry.ts'))),
      field('line', present(text('17'))),
    ),
    record(field('state', text('absent')), field('values', absent())),
  ]);
}

// Independently transcribed from the frozen byte grammar, not from the encoder:
// object(count) then length(raw-string(key)) + length(raw-value) per UTF-16-sorted key.
const rawFixtureBytes = Buffer.from([
  0x0d, 0x00, 0x00, 0x00, 0x05,
  0x00, 0x00, 0x00, 0x06, 0x09, 0x00, 0x00, 0x00, 0x01, 0x61, 0x00, 0x00, 0x00, 0x01, 0x01,
  0x00, 0x00, 0x00, 0x06, 0x09, 0x00, 0x00, 0x00, 0x01, 0x62, 0x00, 0x00, 0x00, 0x01, 0x03,
  0x00, 0x00, 0x00, 0x06, 0x09, 0x00, 0x00, 0x00, 0x01, 0x63, 0x00, 0x00, 0x00, 0x01, 0x02,
  0x00, 0x00, 0x00, 0x06, 0x09, 0x00, 0x00, 0x00, 0x01, 0x64, 0x00, 0x00, 0x00, 0x01, 0x04,
  0x00, 0x00, 0x00, 0x06, 0x09, 0x00, 0x00, 0x00, 0x01, 0x65, 0x00, 0x00, 0x00, 0x01, 0x03,
]);

function edge(partial: Partial<Edge> = {}): Edge {
  return { source: 'caller', target: 'target', kind: 'calls', ...partial };
}

function node(partial: Partial<Node> = {}): Node {
  return {
    id: 'caller', kind: 'function', name: 'caller', qualifiedName: 'caller.ts::caller',
    filePath: 'src/caller.ts', language: 'typescript', startLine: 3, endLine: 9,
    startColumn: 0, endColumn: 1, updatedAt: 0, ...partial,
  };
}

describe('P1-a — raw identity vectors', () => {
  it('pins the complete canonical encoding and ID for a minimal raw occurrence', async () => {
    const reference = minimalCanonicalFixture();
    expect(Buffer.from(reference).toString('hex')).toBe(minimalCanonicalHex);
    const normalized = normalizeEvidenceRelation(edge(), {});
    const hex = normalized.rawOccurrenceIdentity.canonicalHex;
    const { createHash } = await import('node:crypto');
    expect(normalized.relation.id).toBe(`rel-v1-${createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex')}`);
    expect(hex).toBe(minimalCanonicalHex);
    expect(normalized.relation.id).toBe('rel-v1-30d0227d0a19c7e91353fc5d4db16c52ad07b11ad09e9f193afb1cd57b0895c5');
  });

  it('keeps the provenance vector separate from an unverified observation site', () => {
    expect(registrationCanonicalFixture().toString('hex')).toBe(registrationCanonicalHex);
    const normalized = normalizeEvidenceRelation(edge({
      line: 5, column: 0,
      metadata: { resolvedBy: 'exact-match', registeredAt: 'src/registry.ts:17' },
    }), { source: node(), target: node({ id: 'target' }) });
    expect(normalized.rawOccurrenceIdentity).toMatchObject({
      encoding: 'relation-v1',
      rawEdge: { line: 5, column: 0 },
      observation: { attribution: 'unverified', fileState: 'unattributed-or-invalid', filePath: 'src/caller.ts' },
      registeredAt: { state: 'valid', filePath: 'src/registry.ts', line: 17 },
      candidateState: 'absent',
    });
    expect(normalized.rawOccurrenceIdentity.canonicalHex).toBe(registrationCanonicalHex);
    expect(normalized.relation.id).toBe('rel-v1-972f8b900124f5db7b28ac5e998d363b0e37d670cb2285fe071e527c89abff38');
  });
});

describe('P1-a — canonical identity vectors', () => {
  it('keeps distinct invalid source paths in identity while normalizing valid separators', () => {
    const ids = ['/abs', '../a', 'C:/a', 'a//b', './a'].map((filePath) =>
      normalizeEvidenceRelation(edge(), { source: node({ filePath }) }).relation.id);
    expect(new Set(ids).size).toBe(ids.length);
    const invalid = normalizeEvidenceRelation(edge(), { source: node({ filePath: '../a' }) });
    expect(invalid.rawOccurrenceIdentity.observation.filePath).toBeUndefined();
    expect(invalid.rawOccurrenceIdentity.sourceNode.filePath).toBe('../a');
    expect(invalid.blockers).toContainEqual(expect.objectContaining({ code: 'invalid-source-path' }));
  });

  it('retains raw line and column in the observation record and uses fixed arity bytes', () => {
    const normalized = normalizeEvidenceRelation(edge({
      line: 5, column: 0,
      metadata: { candidates: [{ name: 'a', location: 'a.ts:1', arity: 5 }] },
    }), { source: node() });
    expect(normalized.rawOccurrenceIdentity.observation).toMatchObject({
      rawLine: 5, rawColumn: 0, lineState: 'valid', columnState: 'valid',
    });
    const bytes = Buffer.from(normalized.rawOccurrenceIdentity.canonicalBytes);
    const text = bytes.toString('latin1');
    const candidateState = text.indexOf('validated');
    const candidateOffset = text.indexOf('arity', candidateState);
    expect(candidateState).toBeGreaterThanOrEqual(0);
    expect(candidateOffset).toBeGreaterThanOrEqual(4);
    const fieldOffset = candidateOffset - 4;
    expect(bytes.subarray(fieldOffset, fieldOffset + 26).toString('hex'))
      .toBe('0000000561726974790000000d01000000080000000000000005');
    for (const arity of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '5']) {
      const invalid = normalizeEvidenceRelation(edge({
        metadata: { candidates: [{ name: 'a', location: 'a.ts:1', arity }] },
      }), { source: node() });
      expect(invalid.relation.provenance.candidates).toBeUndefined();
      expect(invalid.rawOccurrenceIdentity.candidateState).toBe('unavailable');
      expect(invalid.blockers).toContainEqual(expect.objectContaining({ code: 'unavailable-candidate-identity' }));
    }
    expect(normalizeEvidenceRelation(edge({
      metadata: { candidates: [{ name: 'a', location: 'a.ts:1', arity: Number.MAX_SAFE_INTEGER }] },
    }), {}).relation.provenance.candidates).toMatchObject([{ arity: Number.MAX_SAFE_INTEGER }]);
    for (const candidates of [[], [{ name: 'a', location: 'a.ts:1', parameterTypes: ['A', 'B'] }],
      [{ name: 'a', location: 'a.ts:1', parameterTypes: ['B', 'A'] }]]) {
      expect(normalizeEvidenceRelation(edge({ metadata: { candidates } }), {})
        .rawOccurrenceIdentity.candidateState).toMatch(/^(validated|validated-empty)$/);
    }
    expect(normalizeEvidenceRelation(edge({
      metadata: { candidates: [{ name: 'a', location: 'a.ts:1', parameterTypes: ['A', 'B'] }] },
    }), {}).relation.id).not.toBe(normalizeEvidenceRelation(edge({
      metadata: { candidates: [{ name: 'a', location: 'a.ts:1', parameterTypes: ['B', 'A'] }] },
    }), {}).relation.id);
  });

  it('matches an independently written raw-object byte vector and SHA-256', async () => {
    const bytes = canonicalRawValue({ e: true, a: null, d: undefined, c: false, b: true });
    expect(Buffer.from(bytes).toString('hex')).toBe(rawFixtureBytes.toString('hex'));
    const { createHash } = await import('node:crypto');
    expect(createHash('sha256').update(bytes).digest('hex'))
      .toBe(createHash('sha256').update(rawFixtureBytes).digest('hex'));
  });

  it('distinguishes absent, null, undefined, numeric edge cases and ill-formed strings', () => {
    const values: unknown[] = [undefined, null, false, true, -0, 0, NaN, Infinity, -Infinity,
      9_007_199_254_740_991n, '\uD800', '\uD800\uDC00', 'e\u0301', 'é'];
    const encodings = values.map((value) => Buffer.from(canonicalRawValue(value)).toString('hex'));
    expect(new Set(encodings).size).toBe(values.length);
    expect(canonicalRawValue([1, 2])).not.toEqual(canonicalRawValue([2, 1]));
    expect(canonicalRawValue({ a: 1, b: 2 })).toEqual(canonicalRawValue({ b: 2, a: 1 }));
    expect(canonicalRawValue({ 'é': 1 })).not.toEqual(canonicalRawValue({ 'e\u0301': 1 }));
  });

  it('keeps lone surrogates distinct from U+FFFD in every identity string', () => {
    const lone = '\uD800';
    const replacement = '\uFFFD';
    const withoutMetadata = (partial: Partial<Edge>) => normalizeEvidenceRelation(edge(partial), {});
    expect(withoutMetadata({ source: lone }).relation.id)
      .not.toBe(withoutMetadata({ source: replacement }).relation.id);
    expect(withoutMetadata({ target: lone }).relation.id)
      .not.toBe(withoutMetadata({ target: replacement }).relation.id);
    const candidates = (name: string): Edge => edge({ metadata: { candidates: [{ name, location: 'a.ts:1' }] } });
    expect(withoutMetadata(candidates(lone)).relation.id)
      .not.toBe(withoutMetadata(candidates(replacement)).relation.id);
    const resolvers = (resolvedBy: string): Edge => edge({ metadata: { resolvedBy } });
    expect(withoutMetadata(resolvers(lone)).relation.id)
      .not.toBe(withoutMetadata(resolvers(replacement)).relation.id);
    const paths = (filePath: string): Node => node({ filePath });
    expect(normalizeEvidenceRelation(edge(), { source: paths(lone) }).relation.id)
      .not.toBe(normalizeEvidenceRelation(edge(), { source: paths(replacement) }).relation.id);
  });

  it('enforces the shared root-relative path grammar', () => {
    expect(parseRootRelativePath('src\\caller.ts')).toBe('src/caller.ts');
    for (const value of ['/abs', 'C:/abs', '\\\\server\\share', '\\\\?\\C:\\abs',
      'a//b', './a', '../a', 'a/./b', 'a/../b', '', 'a\0b', 'a\uD800b',
      'a\r\nb', 'a\u2028b', 'a\u2029b', 'a/']) {
      expect(parseRootRelativePath(value), value).toBeUndefined();
    }
    const result = normalizeEvidenceRelation(edge({
      line: 5, metadata: { resolvedBy: 'exact-match', registeredAt: 'C:/outside.ts:4' },
    }), { source: node() });
    expect(result.relation.provenance.registeredAt).toBeUndefined();
    expect(result.blockers).toContainEqual(expect.objectContaining({ code: 'invalid-registered-at' }));
    const illFormed = normalizeEvidenceRelation(edge({
      metadata: { registeredAt: 'src/\uD800.ts:1' },
    }), { source: node({ filePath: 'src/\uD800.ts' }) });
    expect(illFormed.relation.site).toBeUndefined();
    expect(illFormed.relation.provenance.registeredAt).toBeUndefined();
    expect(illFormed.blockers.map((blocker) => blocker.code)).toEqual(expect.arrayContaining([
      'invalid-source-path', 'invalid-registered-at',
    ]));
    expect(normalizeEvidenceRelation(edge({ metadata: { registeredAt: 'dir/a:b.ts:17' } }), {})
      .relation.provenance.registeredAt).toMatchObject({ filePath: 'dir/a:b.ts', startLine: 17 });
    for (const registeredAt of ['a.ts:0', 'a.ts:01', 'a.ts:-1', 'a.ts:1.5',
      'a.ts:9007199254740992', 'a.ts:1x', 'a.ts:', 'a.ts']) {
      const invalid = normalizeEvidenceRelation(edge({ metadata: { registeredAt } }), {});
      expect(invalid.relation.provenance.registeredAt, registeredAt).toBeUndefined();
      expect(invalid.blockers).toContainEqual(expect.objectContaining({ code: 'invalid-registered-at' }));
    }
  });

  it('uses the normalized source path in identity across platform separators', () => {
    const windows = normalizeEvidenceRelation(edge(), { source: node({ filePath: 'src\\caller.ts' }) });
    const posix = normalizeEvidenceRelation(edge(), { source: node({ filePath: 'src/caller.ts' }) });
    expect(posix.relation.id).toBe(windows.relation.id);
    expect(posix.rawOccurrenceIdentity.canonicalHex).toBe(windows.rawOccurrenceIdentity.canonicalHex);
    expect(posix.rawOccurrenceIdentity.sourceNode.filePath).toBe('src/caller.ts');
    expect(windows.rawOccurrenceIdentity.sourceNode.filePath).toBe('src\\caller.ts');
  });

  it('sorts and deduplicates real candidates without reconstructing qualified-name strings', () => {
    const candidates = [
      { name: 'z', location: 'z.ts:1' },
      { name: 'a', location: 'a.ts:1', parameterTypes: ['B', 'A'] },
      { name: 'a', location: 'a.ts:1', parameterTypes: ['B', 'A'] },
    ];
    const valid = normalizeEvidenceRelation(edge({ metadata: { candidates } }), { source: node() });
    expect(valid.relation.provenance.candidates).toEqual([candidates[1], candidates[0]]);
    const unavailable = normalizeEvidenceRelation(edge({ metadata: { candidates: ['pkg.Target'] } }), { source: node() });
    expect(unavailable.relation.provenance.candidates).toBeUndefined();
    expect(unavailable.blockers).toContainEqual(expect.objectContaining({ code: 'unavailable-candidate-identity' }));
    const empty = normalizeEvidenceRelation(edge({ metadata: { candidates: [] } }), { source: node() });
    expect(empty.relation.provenance.candidates).toEqual([]);
    expect(empty.relation.id).not.toBe(normalizeEvidenceRelation(edge(), { source: node() }).relation.id);
  });

  it('rejects cyclic, custom-prototype and unsupported raw values without user-code execution', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => normalizeEvidenceRelation(edge({ metadata: cyclic }), { source: node() })).toThrow(/unsupported-raw-metadata/);
    for (const value of [new Date(), new Map(), new Set(), () => 1, Symbol('x')]) {
      expect(() => canonicalRawValue(value)).toThrow(/unsupported-raw-metadata/);
    }
  });
});

describe('P1-a — pure relation normalization', () => {
  it('does not promote an AST-materialized persisted occurrence without producer attribution', () => {
    const result = normalizeEvidenceRelation(edge({
      line: 5, column: 8,
      metadata: {
        resolvedBy: 'exact-match', synthesizedBy: 'fixture-independent',
        registeredAt: 'src/registry.ts:17', via: 'observed',
      },
    }), { source: node(), target: node({ id: 'target', filePath: 'src/target.ts' }) });

    expect(result.relation).toMatchObject({
      sourceNodeId: 'caller', targetNodeId: 'target', kind: 'calls',
      semantics: 'direct-call', certainty: 'ambiguous',
      site: undefined,
      provenance: {
        resolver: 'exact-match', synthesizedBy: 'fixture-independent',
        source: undefined,
        registeredAt: { filePath: 'src/registry.ts', startLine: 17, endLine: 17 },
      },
      residuals: [],
    });
    expect(result.observationSite).toBeUndefined();
    expect(result.rawOccurrenceIdentity.observation).toMatchObject({
      attribution: 'unverified', rawLine: 5, rawColumn: 8,
      lineState: 'valid', columnState: 'valid',
    });
    expect(result.blockers).toContainEqual(expect.objectContaining({
      code: 'unverified-position-attribution', relationId: result.relation.id,
    }));
    expect(result.relation.id).toMatch(/^rel-v1-[0-9a-f]{64}$/);
  });

  it('does not promote a Spring text-scan reference resolved by the ordinary matcher', () => {
    const filePath = 'src/main/java/example/HelloController.java';
    const source = [
      'package example;',
      '@RestController',
      'public class HelloController {',
      '  @GetMapping("/hello")',
      '  public String greet() { return "hello"; }',
      '}',
    ].join('\n');
    const extracted = emitSpringJavaKotlinNodes(filePath, source);
    const route = extracted.nodes.find((candidate) => candidate.kind === 'route')!;
    const handler = node({
      id: 'java-handler', kind: 'method', name: 'greet', qualifiedName: `${filePath}::greet`,
      filePath, language: 'java', startLine: 5, endLine: 5,
    });
    const nodes = [...extracted.nodes, handler];
    const queries = {
      getAllFilePaths: () => [filePath],
      getAllNodeNames: () => [...new Set(nodes.map((candidate) => candidate.name))],
      getNodesByName: (name: string) => nodes.filter((candidate) => candidate.name === name),
      getNodesByFile: (path: string) => nodes.filter((candidate) => candidate.filePath === path),
      getNodesByQualifiedNameExact: (name: string) => nodes.filter((candidate) => candidate.qualifiedName === name),
      getNodesByKind: (kind: string) => nodes.filter((candidate) => candidate.kind === kind),
      getNodeById: (id: string) => nodes.find((candidate) => candidate.id === id),
      getNodeKindsByIds: (ids: string[]) => new Map(nodes.filter((candidate) => ids.includes(candidate.id))
        .map((candidate) => [candidate.id, candidate.kind])),
      getDatabase: () => { throw new Error('not used without the experimental Java overload flag'); },
    } as unknown as QueryBuilder;
    const resolver = new ReferenceResolver(process.cwd(), queries);
    resolver.initialize();
    const reference = extracted.references.find((candidate) => candidate.referenceName === 'greet')!;
    const resolved = resolver.resolveOne(reference);
    expect(resolved).toMatchObject({ targetNodeId: handler.id, resolvedBy: 'exact-match' });
    const persisted = resolver.createEdges([resolved!])[0]!;
    const normalized = normalizeEvidenceRelation(persisted, { source: route, target: handler });
    expect(normalized.rawOccurrenceIdentity.observation.attribution).toBe('unverified');
    expect(normalized.relation.site).toBeUndefined();
    expect(normalized.relation.provenance.source).toBeUndefined();
    expect(normalized.blockers).toContainEqual(expect.objectContaining({ code: 'unverified-position-attribution' }));
  });

  it('keeps a resolved edge unverified after real SQLite persistence and rowToEdge recovery', () => {
    const temp = mkdtempSync(join(tmpdir(), 'zcodegraph-p1-attribution-'));
    let connection: DatabaseConnection | undefined;
    try {
      connection = DatabaseConnection.initialize(join(temp, 'graph.db'));
      const queries = new QueryBuilder(connection.getDb());
      const source = node();
      const target = node({ id: 'target', filePath: 'src/target.ts' });
      queries.insertNodes([source, target]);
      const resolver = new ReferenceResolver(temp, queries);
      const persisted = resolver.createEdges([{
        original: {
          fromNodeId: source.id, referenceName: 'target', referenceKind: 'calls',
          line: 5, column: 0, filePath: source.filePath, language: 'typescript',
        },
        targetNodeId: target.id, confidence: 1, resolvedBy: 'exact-match',
      }])[0]!;
      queries.insertEdges([persisted]);
      const recovered = queries.getOutgoingEdges(source.id);
      expect(recovered).toHaveLength(1);
      expect(recovered[0]).toMatchObject({ line: 5, column: 0 });
      expect(recovered[0]).not.toHaveProperty('referenceFilePath');
      expect(recovered[0]).not.toHaveProperty('producer');
      const normalized = normalizeEvidenceRelation(recovered[0]!, {
        source: queries.getNodeById(source.id), target: queries.getNodeById(target.id),
      });
      expect(normalized.rawOccurrenceIdentity.observation.attribution).toBe('unverified');
      expect(normalized.relation.site).toBeUndefined();
      expect(normalized.relation.provenance.source).toBeUndefined();
      expect(normalized.blockers).toContainEqual(expect.objectContaining({
        code: 'unverified-position-attribution', relationId: normalized.relation.id,
      }));
    } finally {
      connection?.close();
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it('keeps a Go cross-file contains as a graph assertion, not a fabricated source site', () => {
    const result = normalizeEvidenceRelation(edge({ kind: 'contains', line: 8 }), {
      source: node({ kind: 'struct', startLine: 1, endLine: 20 }),
      target: node({ id: 'target', kind: 'method', filePath: 'src/method.go', startLine: 8, endLine: 12 }),
    });
    expect(result.relation.site).toBeUndefined();
    expect(result.relation.provenance.source).toBeUndefined();
    expect(result.blockers).toContainEqual(expect.objectContaining({ code: 'unverified-position-attribution' }));
  });

  it('distinguishes raw metadata facts that used to collapse into one relation', () => {
    const base = { line: 5, column: 0, metadata: { resolvedBy: 'exact-match' } };
    const source = node();
    const ids = ['via', 'field', 'event', 'confidence'].map((key) =>
      normalizeEvidenceRelation(edge({ ...base, metadata: { ...base.metadata, [key]: 'A' } }), { source }).relation.id);
    expect(normalizeEvidenceRelation(edge({ ...base, column: undefined }), { source }).relation.id)
      .not.toBe(normalizeEvidenceRelation(edge(base), { source }).relation.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(normalizeEvidenceRelation(edge({ ...base, line: 6 }), { source }).relation.id)
      .not.toBe(normalizeEvidenceRelation(edge(base), { source }).relation.id);
  });

  it('retains invalid raw positions without exposing an invalid public SourceLocation', () => {
    const zero = normalizeEvidenceRelation(edge({ line: 0, column: -1 }), { source: node() });
    const absent = normalizeEvidenceRelation(edge(), { source: node() });
    expect(zero.relation.site).toBeUndefined();
    expect(zero.blockers).toContainEqual(expect.objectContaining({ code: 'invalid-occurrence-position' }));
    expect(zero.relation.id).not.toBe(absent.relation.id);
  });

  it('distinguishes missing endpoints and retains every invalid raw position type', () => {
    const missingTarget = normalizeEvidenceRelation(edge(), { source: node() });
    expect(missingTarget.blockers).toContainEqual(expect.objectContaining({ code: 'missing-target-node' }));
    expect(missingTarget.blockers).not.toContainEqual(expect.objectContaining({ code: 'missing-source-node' }));
    const missingSource = normalizeEvidenceRelation(edge(), { target: node({ id: 'target' }) });
    expect(missingSource.blockers).toContainEqual(expect.objectContaining({ code: 'missing-source-node' }));
    const invalidValues: unknown[] = [0, -1, 1.5, NaN, Infinity, -Infinity, '5', null, false];
    const identities = invalidValues.map((line) => {
      const invalid = normalizeEvidenceRelation(edge({ line, column: -1 } as Edge), { source: node() });
      expect(invalid.relation.site).toBeUndefined();
      expect(invalid.rawOccurrenceIdentity.observation).toMatchObject({
        rawLine: line, rawColumn: -1, lineState: 'invalid', columnState: 'invalid',
      });
      expect(invalid.blockers.map((blocker) => blocker.code)).toContain('invalid-occurrence-position');
      return invalid.rawOccurrenceIdentity.canonicalHex;
    });
    expect(new Set(identities).size).toBe(invalidValues.length);
  });

  it('rejects invalid and overlong provenance without dropping its raw identity', () => {
    const valid = normalizeEvidenceRelation(edge({
      metadata: { resolvedBy: 'exact-match', synthesizedBy: 'fixture' },
    }), {}).relation.id;
    for (const value of ['', 0, null, 'x'.repeat(257)]) {
      const invalid = normalizeEvidenceRelation(edge({ metadata: { resolvedBy: value } }), {});
      expect(invalid.relation.provenance.resolver).toBeUndefined();
      expect(invalid.relation.id).not.toBe(valid);
      expect(invalid.blockers).toContainEqual(expect.objectContaining({ code: 'invalid-provenance-field' }));
    }
    const byteBound = normalizeEvidenceRelation(edge({ metadata: { synthesizedBy: 'é'.repeat(128) } }), {});
    expect(byteBound.relation.provenance.synthesizedBy).toBe('é'.repeat(128));
    expect(normalizeEvidenceRelation(edge({ metadata: { synthesizedBy: 'é'.repeat(129) } }), {})
      .blockers).toContainEqual(expect.objectContaining({ code: 'invalid-provenance-field' }));
  });

  it('fails closed rather than executing hostile raw metadata accessors or toJSON', () => {
    const metadata = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(metadata, 'value', {
      enumerable: true,
      get: () => { throw new Error('hostile accessor must not execute'); },
    });
    expect(() => normalizeEvidenceRelation(edge({ metadata }), { source: node() }))
      .toThrow(/unsupported-raw-metadata/);

    const hostile = { toJSON: () => { throw new Error('toJSON must not execute'); } };
    expect(() => normalizeEvidenceRelation(edge({ metadata: { value: hostile } }), { source: node() }))
      .toThrow(/unsupported-raw-metadata/);
  });

  it('rejects all non-enumerable, symbol and array extra own properties before reading fields', () => {
    for (const key of ['resolvedBy', 'registeredAt', 'candidates', 'unrelated', Symbol('hostile')]) {
      let invoked = false;
      const metadata = Object.create(null) as Record<PropertyKey, unknown>;
      Object.defineProperty(metadata, key, {
        enumerable: false,
        get: () => { invoked = true; throw new Error('hostile getter executed'); },
      });
      expect(() => normalizeEvidenceRelation(edge({ metadata: metadata as Record<string, unknown> }), { source: node() }))
        .toThrow(/unsupported-raw-metadata/);
      expect(invoked).toBe(false);
    }

    const nonEnumerableData = { resolvedBy: 'exact-match' };
    Object.defineProperty(nonEnumerableData, 'extra', { value: 'not-in-enumeration' });
    expect(() => normalizeEvidenceRelation(edge({ metadata: nonEnumerableData }), { source: node() }))
      .toThrow(/unsupported-raw-metadata/);
    const symbolData = { [Symbol('extra')]: 'not-in-enumeration' };
    expect(() => normalizeEvidenceRelation(edge({ metadata: symbolData }), { source: node() }))
      .toThrow(/unsupported-raw-metadata/);
    const arrayWithExtra: unknown[] & { extra?: string } = [];
    Object.defineProperty(arrayWithExtra, 'extra', { value: 'not-in-length', enumerable: false });
    expect(() => canonicalRawValue(arrayWithExtra)).toThrow(/unsupported-raw-metadata/);
  });
});

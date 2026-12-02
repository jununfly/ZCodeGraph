import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.resolve(__dirname, '..');
const ciPath = path.join(root, '.github', 'workflows', 'ci.yml');
const rustHybridCiSmokePath = path.join(root, 'scripts', 'rust-hybrid-ci-smoke.mjs');

function readWorkflow(): string {
  return fs.readFileSync(ciPath, 'utf8');
}

function readWorkflowStep(name: string): string {
  const workflow = readWorkflow();
  const marker = `      - name: ${name}\n`;
  const start = workflow.indexOf(marker);
  expect(start, `CI step not found: ${name}`).toBeGreaterThanOrEqual(0);
  const end = workflow.indexOf('\n      - name:', start + marker.length);
  return workflow.slice(start, end === -1 ? undefined : end);
}

describe('CI Rust packaged path coverage', () => {
  it('defines rust-packaged-path as the required Rust indexing health gate', () => {
    expect(fs.existsSync(ciPath)).toBe(true);
    const workflow = readWorkflow();

    expect(workflow).toContain('pull_request:');
    expect(workflow).toContain('push:');
    expect(workflow).toContain('branches: [main]');
    expect(workflow).toContain('rust-packaged-path:');
    expect(workflow).toContain('Required Rust indexing health gate');
    expect(workflow).toContain('name: Rust packaged path (${{ matrix.os }})');
    expect(workflow).toContain('matrix:');
    expect(workflow).toContain('fail-fast: false');
    expect(workflow).toContain('ubuntu-latest');
    // Keep the exact pinned macOS label under guardrail: the CI gate moved
    // from macos-14 to macos-15 after repeated pre-assignment cancellations.
    expect(workflow).toContain('macos-15');
    expect(workflow).toContain('windows-2025');
  });

  it('runs Rust core and packaged-path checks on macOS, Linux, and Windows', () => {
    const workflow = readWorkflow();

    expect(workflow).toContain('actions/setup-node@v6');
    expect(workflow).toContain('node-version: 22');
    expect(workflow).toContain('npm ci');
    expect(workflow).toContain('npm run build');
    expect(workflow).toContain('cargo test');
    expect(workflow).toContain('cargo build --package zcodegraph-core');
  });

  it('checks default rust-hybrid indexing, packaged Rust discovery, and release artifact coverage', () => {
    const workflow = readWorkflow();

    expect(workflow).toContain('Verify Rust CLI engine paths');
    expect(workflow).toContain('tests/rust-index-engine-cli-engine.test.ts');
    expect(workflow).toContain('tests/rust-index-engine-cli-failure-safety.test.ts');
    expect(workflow).not.toContain('tests/rust-index-engine-cli.test.ts');
    expect(workflow).not.toContain('uses the TypeScript indexer by default');
    expect(workflow).toContain('uses the rust-hybrid indexer by default');
    expect(workflow).toContain('bootstraps an uninitialized project then indexes with rust-hybrid by default');
    expect(workflow).toContain('runs the packaged Rust subprocess from a bundle layout without an env override');
    expect(workflow).toContain('leaves the existing TypeScript index intact when the Rust binary is unavailable');
    expect(workflow).toContain('Verify release artifact contracts');
    expect(workflow).toContain('tests/release-workflow-rust-core.test.ts');
    expect(workflow).toContain('tests/rust-core-artifact-contract.test.ts');
    // The EXTRACTION_VERSION release gate and its TS/Rust mirror contract must
    // actually run on CI — the workflow enumerates test files explicitly, so a
    // new test file left off the list silently never executes.
    expect(workflow).toContain('tests/prepare-release.test.ts');
    expect(workflow).toContain('tests/extraction-version-contract.test.ts');
  });

  it('runs SQLite and file-lock regression guardrails on the cross-platform CI path', () => {
    const workflow = readWorkflow();

    expect(workflow).toContain('Verify SQLite and file-lock guardrails');
    expect(workflow).toContain('tests/sqlite-backend.test.ts');
    expect(workflow).toContain('tests/concurrent-locking.test.ts');
    expect(workflow).toContain('tests/rust-index-engine-cli-failure-safety.test.ts');
  });

  it('aligns native lease tests with the binary fault-injection configuration', () => {
    const ordinary = readWorkflowStep('Verify SQLite and file-lock guardrails');
    expect(ordinary).toContain('tests/index-write-lease.test.ts');
    expect(ordinary).toContain('ZCG_TEST_FAULT_INJECTION: "0"');
    const ordinaryOnlyNames = [
      'excludes a second writer and diagnoses an active OS writer',
      'propagates lease helper process errors during release',
      'normal release leaves the stable rendezvous file and allows repeated acquire',
      'pins sharing-mode semantics: diagnostics never read the locked file',
      'SIGKILL releases the OS lock without deleting the rendezvous file',
      'force repairs malformed legacy metadata in place, never deleting the file',
      'unlock diagnoses without deleting the lock file and fails closed on an active writer',
      'exposes active-writer owner through the independent channel, never the locked rendezvous',
      'ignores a stale diagnostics channel when no OS writer holds the lease',
      'unlock reports owner diagnostics without deleting the stable lock file',
    ];
    expect(ordinary).toContain(`-t "${ordinaryOnlyNames.join('|')}"`);
    expect(ordinary.replace(/\s+/g, ' ')).toContain(
      'tests/rust-index-engine-cli-failure-safety.test.ts && npx vitest run tests/index-write-lease.test.ts',
    );
    const leaseTests = fs.readFileSync(path.join(root, 'tests', 'index-write-lease.test.ts'), 'utf8');
    const faultOnlyCount = (leaseTests.match(/process\.env\.ZCG_TEST_INDEX_LEASE_EXIT_CODE = '4';/g) ?? []).length;
    expect(ordinaryOnlyNames).toHaveLength((leaseTests.match(/^\s+it\('/gm) ?? []).length - faultOnlyCount);

    // These four cases inject native exit 4. Keep the entire file in the
    // feature-enabled stage rather than dropping or weakening any assertion.
    const faultEnabled = readWorkflowStep('Verify operation lease and fault-injection build alignment');
    expect(faultEnabled).toContain('ZCG_TEST_FAULT_INJECTION: "1"');
    expect(faultEnabled).toContain('tests/index-write-lease.test.ts');
    expect(faultEnabled).toContain('tests/index-write-lease-adapter-matrix.test.ts');
    expect(faultEnabled).not.toContain('--testNamePattern');
    const hooksOff = readWorkflowStep('Verify test fault hooks are absent from ordinary native binaries');
    expect(hooksOff).toContain('ZCG_TEST_FAULT_INJECTION: "0"');
    expect(hooksOff).toContain('tests/native-test-hook-gating.test.ts');
  });

  it('runs the #692 wave-0 rust-owned fixtures, skip-debt guardrail, and activated e2e cases', () => {
    const workflow = readWorkflow();

    // The pure-Rust fixtures (21 cases) + the skip-inventory/-t-sync audit
    // must run as a full-file step (no -t, so none are silently filtered out).
    expect(workflow).toContain('Verify wave-0 rust-owned fixtures and skip-debt guardrails (#692)');
    expect(workflow).toContain('tests/rust-owned-language-fixtures.test.ts');
    expect(workflow).toContain('tests/skip-debt-guardrail.test.ts');

    // The activated same-dir include (B), -I include-dir (C),
    // cross-family negative guard (E case 2), C++ free-function naming
    // (G1), C++ base_class_clause inheritance (G2), the non-receiver C++
    // virtual-override bridge (G2+G3), and the typed-pointer receiver callers
    // (G4) run via -t against the larger legacy suites. B/C were re-activated
    // after the G10 file-node basename normalization shipped (they had been
    // re-skipped once CI proved the seam); G1 after the trailing-return-type
    // naming fix; G2 once the Rust extractor emitted extends refs; the override
    // bridge once G3 made inline class methods kind `method` (extends came from
    // G2); the receiver callers once G4 preserved the receiver + promoted
    // out-of-class defs to method. The branches use metacharacter-free unique
    // substrings (vitest parses -t as a raw regexp; `C++`/`(...)` would
    // miscompile), and the skip-debt guardrail keeps them in sync with the
    // real test titles.
    expect(workflow).toContain('Verify wave-0 activated include, C++ free-function, inheritance, override, typed-pointer receiver, Java G7/G9 e2e, and cross-language cases (#692)');
    expect(workflow).toContain('tests/frameworks-integration.test.ts');
    expect(workflow).toContain('resolves to the same-directory header, not a same-named one elsewhere');
    expect(workflow).toContain('connects #include to the real header file via include-dir scan');
    expect(workflow).toContain('does not link a static-member read across language families');
    expect(workflow).toContain('links a type referenced only via a static field');
    expect(workflow).toContain('links @Annotation usages to them');
    expect(workflow).toContain('names a free function correctly when it has qualified-type params or a trailing return type');
    expect(workflow).toContain('resolves base_class_clause bases into extends edges');
    expect(workflow).toContain('bridges a base virtual method to the subclass override');
    expect(workflow).toContain('resolves callers through typed object pointers');
    expect(workflow).toContain('the call sits inside a return/declaration');
    // Roadmap 1-6-2-4: re-activated rust-hybrid Django/Flask/FastAPI route e2e.
    expect(workflow).toContain('creates a route->view edge from urls.py to view class on rust-hybrid');
    expect(workflow).toContain('extracts stacked @bp.route nodes and resolves them to the view on rust-hybrid');
    expect(workflow).toContain('extracts FastAPI @app.get/@app.post routes and resolves them to handlers on rust-hybrid');
    // Roadmap 1-6-3-1: extended Rust Go route extraction (OPTIONS/HEAD, Chi
    // title-case verbs, net/http + gorilla/mux HandleFunc/Handle -> ANY).
    expect(workflow).toContain('extracts OPTIONS/HEAD, Chi verbs, stdlib/gorilla ANY, and grouped routes');
  });

  it('runs a rust-hybrid init/index/status/doctor smoke on the cross-platform CI path', () => {
    const workflow = readWorkflow();

    expect(fs.existsSync(rustHybridCiSmokePath)).toBe(true);
    expect(workflow).toContain('Verify rust-hybrid CI smoke');
    expect(workflow).toContain('node scripts/rust-hybrid-ci-smoke.mjs');
  });

  it('keeps CI focused on source validation instead of npm install-time Rust compilation', () => {
    const workflow = readWorkflow();

    expect(workflow).toContain('ZCG_NO_DAEMON: "1"');
    expect(workflow).not.toContain('postinstall');
    expect(workflow).not.toContain('npm rebuild');
    expect(workflow).not.toContain('rust-package-smoke.mjs');
  });
});

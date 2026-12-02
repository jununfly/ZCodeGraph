import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CodeGraph } from '../src/index';
import { acquireIndexWriteLease } from '../src/indexing/index-write-lease';
import { removeTempDirWithRetries } from './helpers/spawned-process-cleanup';

const REPO_ROOT = path.resolve(__dirname, '..');
const NATIVE_CORE = path.join(
  REPO_ROOT,
  'target/debug',
  process.platform === 'win32' ? 'zcodegraph-core.exe' : 'zcodegraph-core',
);

describe('native test hooks in a feature-off binary', () => {
  let projectRoot: string;

  beforeEach(() => {
    // Run only after `cargo build --package zcodegraph-core --bins` without
    // test-fault-injection. Never mix this with a feature-enabled build.
    expect(fs.existsSync(NATIVE_CORE)).toBe(true);
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zcg-feature-off-hooks-'));
    fs.mkdirSync(path.join(projectRoot, '.zcodegraph'));
    CodeGraph.initSync(projectRoot).close();
    fs.writeFileSync(path.join(projectRoot, 'sample.ts'), 'export function sample(): number { return 1; }\n');
  });

  afterEach(async () => {
    await removeTempDirWithRetries(projectRoot);
  });

  it('releases normally when the lease exit-code test hook is set', async () => {
    const previous = process.env.ZCG_TEST_INDEX_LEASE_EXIT_CODE;
    process.env.ZCG_TEST_INDEX_LEASE_EXIT_CODE = '4';
    try {
      const lease = await acquireIndexWriteLease(projectRoot);
      await lease.release();
      const recovered = await acquireIndexWriteLease(projectRoot);
      await recovered.release();
    } finally {
      if (previous === undefined) delete process.env.ZCG_TEST_INDEX_LEASE_EXIT_CODE;
      else process.env.ZCG_TEST_INDEX_LEASE_EXIT_CODE = previous;
    }
  }, 30_000);

  it('does not record a writer PID or accept the FTS fault flag', async () => {
    const pidPath = path.join(projectRoot, 'writer.pid');
    const output = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(NATIVE_CORE, [
        'supervised-index', 'index', '--engine', 'rust', '--replacement-gate-externally-held',
        '--project-path', projectRoot,
        '--index-path', path.join(projectRoot, '.zcodegraph', 'zcodegraph.db'),
      ], {
        cwd: projectRoot,
        env: { ...process.env, NODE_OPTIONS: '', ZCG_TEST_SUPERVISED_WRITER_PID_PATH: pidPath },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
      child.once('error', reject);
      child.once('close', (status) => resolve({ status, stdout, stderr }));
      // A borrowed replacement gate installs the parent-EOF supervisor even
      // in a feature-off binary. Keep stdin open until the supervised worker
      // exits; EOF is reserved for exercising cancellation.
    });
    expect(output.status, `${output.stdout}\n${output.stderr}`).toBe(0);
    expect(fs.existsSync(pidPath)).toBe(false);

    const fault = spawnSync(NATIVE_CORE, [
      'index', '--engine', 'rust', '--test-post-commit-fts-rebuild-failure',
      '--project-path', projectRoot,
      '--index-path', path.join(projectRoot, '.zcodegraph', 'zcodegraph.db'),
    ], {
      cwd: projectRoot,
      env: { ...process.env, NODE_OPTIONS: '' },
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(fault.status, `${fault.stdout}\n${fault.stderr}`).toBe(2);
    expect(fault.stderr).toContain('unknown argument: --test-post-commit-fts-rebuild-failure');
  }, 30_000);

  it('ignores every index-lease Adapter fault hook in the feature-off binary', () => {
    const lockPath = path.join(projectRoot, '.zcodegraph', 'zcodegraph.lock');
    const diagnosticPath = path.join(projectRoot, '.zcodegraph', 'index-lease.diagnostics.json');
    fs.writeFileSync(lockPath, 'feature-off sentinel');
    fs.writeFileSync(diagnosticPath, 'feature-off diagnostic sentinel');
    const env = {
      ...process.env,
      NODE_OPTIONS: '',
      ZCG_TEST_INDEX_LEASE_LOCK_FAULT: 'permission',
      ZCG_TEST_INDEX_LEASE_METADATA_FAULT: 'permission',
      ZCG_TEST_INDEX_LEASE_DIAGNOSTICS_FAULT: 'permission',
      ZCG_TEST_INDEX_LEASE_OPEN_FAULT: 'permission',
      ZCG_TEST_INDEX_LEASE_PROBE_FAULT: 'permission',
      ZCG_TEST_INDEX_LEASE_UNLOCK_FAULT: 'permission',
    };
    const acquired = spawnSync(NATIVE_CORE, ['index-lease', '--project-path', projectRoot], {
      env,
      input: '',
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(acquired.status, acquired.stdout + acquired.stderr).toBe(0);
    expect(acquired.stdout).toContain('acquired');
    expect(fs.readFileSync(lockPath, 'utf8')).toContain('"protocol":1');
    expect(fs.readFileSync(diagnosticPath, 'utf8')).toContain('"pid"');

    const repaired = spawnSync(NATIVE_CORE, ['index-lease', '--project-path', projectRoot, '--repair'], {
      env,
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(repaired.status, repaired.stdout + repaired.stderr).toBe(0);
    expect(repaired.stdout.trim()).toBe('repaired');
  }, 30_000);
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync, type ChildProcess, type SpawnSyncReturns } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  diagnoseIndexWriteLease,
  readIndexWriteLeaseDiagnostics,
  NativeIndexWriteLease,
  repairIndexWriteLeaseMetadata,
} from '../src/indexing/index-write-lease';
import { FileLock } from '../src/indexing/file-lock';
import { findRustCoreCommand } from '../src/indexing/rust-indexer';
import { removeTempDirWithRetries } from './helpers/spawned-process-cleanup';

const REPO_ROOT = path.resolve(__dirname, '..');
const CORE = path.join(REPO_ROOT, 'target', 'debug', process.platform === 'win32' ? 'zcodegraph-core.exe' : 'zcodegraph-core');
const CLI = path.join(REPO_ROOT, 'dist', 'bin', 'zcodegraph.js');

/** ADR-0011 Required verification #6: real CLI/native process path matrix. */
describe('index write lease exception and adapter matrix', () => {
  let projectRoot: string;
  let store: string;
  let rendezvous: string;
  let diagnostics: string;
  let extraRoots: string[] = [];

  beforeEach(() => {
    expect(fs.existsSync(CORE), 'run cargo build --package zcodegraph-core --bins').toBe(true);
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zcg-index-lease-matrix-'));
    store = path.join(projectRoot, '.zcodegraph');
    fs.mkdirSync(store);
    fs.writeFileSync(path.join(store, 'zcodegraph.db'), 'initialization sentinel');
    rendezvous = path.join(store, 'zcodegraph.lock');
    diagnostics = path.join(store, 'index-lease.diagnostics.json');
    extraRoots = [];
  });

  afterEach(async () => {
    await removeTempDirWithRetries(projectRoot);
    for (const root of extraRoots) await removeTempDirWithRetries(root);
  });

  function helper(args: string[] = [], extraEnv: NodeJS.ProcessEnv = {}) {
    const command = findRustCoreCommand();
    return spawnSync(command.command, [
      ...command.argsPrefix,
      'index-lease', '--project-path', projectRoot, ...args,
    ], {
      cwd: command.cwd,
      env: { ...process.env, NODE_OPTIONS: '', ...extraEnv },
      encoding: 'utf8',
      timeout: 20_000,
    });
  }

  function unlock(force = false, extraEnv: NodeJS.ProcessEnv = {}) {
    return spawnSync(process.execPath, [CLI, 'unlock', projectRoot, ...(force ? ['--force'] : [])], {
      env: { ...process.env, NODE_OPTIONS: '', ...extraEnv },
      encoding: 'utf8',
      timeout: 20_000,
    });
  }

  function link(target: string, at: string, directory = false): boolean {
    try {
      fs.symlinkSync(target, at, directory ? 'junction' : 'file');
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS' || code === 'ENOTSUP' || code === 'EINVAL') {
        console.warn(`[R4-B limitation] ${code}: cannot create ${directory ? 'junction' : 'symlink'} at ${at}`);
        return false;
      }
      throw error;
    }
  }

  function withFault<T>(stage: 'LOCK' | 'METADATA' | 'DIAGNOSTICS' | 'OPEN' | 'PROBE' | 'UNLOCK', fault: string, run: () => T): T {
    const name = `ZCG_TEST_INDEX_LEASE_${stage}_FAULT`;
    const previous = process.env[name];
    process.env[name] = fault;
    try {
      return run();
    } finally {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    }
  }

  /** Apply and verify a real OS read/write denial on an isolated test file. */
  function restrictFileForRealPermissionProbe(file: string): (() => void) | null {
    if (process.platform === 'win32') {
      const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
      const identity = spawnSync(path.join(system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' });
      const match = /"([^"]+)","([^"]+)"/.exec(identity.stdout.trim());
      if (identity.status !== 0 || !match) {
        console.warn(`[R4-B limitation] cannot resolve the Windows test identity: ${identity.stdout}${identity.stderr}`);
        return null;
      }
      const sid = match[2];
      const icacls = path.join(system32, 'icacls.exe');
      const acl = spawnSync(icacls, [file, '/inheritance:r', '/grant:r', `*${sid}:(R,W)`, '/deny', `*${sid}:(R,W)`], {
        encoding: 'utf8',
      });
      if (acl.status !== 0) {
        console.warn(`[R4-B limitation] cannot establish a scoped ACL: ${acl.stdout}${acl.stderr}`);
        return null;
      }
      return () => {
        const restored = spawnSync(icacls, [file, '/reset'], { encoding: 'utf8' });
        expect(restored.status, restored.stdout + restored.stderr).toBe(0);
      };
    }
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      console.warn('[R4-B limitation] root bypasses ordinary POSIX permission bits; no real permission denial is claimed.');
      return null;
    }
    fs.chmodSync(file, 0o400);
    return () => fs.chmodSync(file, 0o600);
  }

  function expectNoLockAndUnchanged(sentinel: string, diagnosticSentinel = 'unchanged diagnostic record'): void {
    expect(fs.readFileSync(rendezvous, 'utf8')).toBe(sentinel);
    expect(fs.readFileSync(diagnostics, 'utf8')).toBe(diagnosticSentinel);
    expect(helper(['--diagnose']).stdout.trim()).toBe('not-locked');
  }

  function expectAdapterExit(result: SpawnSyncReturns<string>, fault: string): void {
    expect(result.status, result.stdout + result.stderr).toBe(fault === 'other' ? 2 : 5);
    expect(result.stdout).not.toContain('acquired');
  }

  it('distinguishes a missing rendezvous from a no-lock diagnosis and repairs only under its own OS lease', () => {
    expect(fs.existsSync(rendezvous)).toBe(false);
    expect(diagnoseIndexWriteLease(projectRoot)).toBe('not-locked');
    // Diagnosis may establish the stable empty rendezvous, but never treats
    // its presence or legacy contents as an active OS writer.
    expect(fs.statSync(rendezvous).isFile()).toBe(true);
    const plain = unlock();
    expect(plain.status, plain.stdout + plain.stderr).toBe(0);
    expect(fs.existsSync(rendezvous)).toBe(true);

    fs.writeFileSync(rendezvous, '99999999\nlegacy diagnostic\n');
    expect(unlock().status).toBe(0);
    expect(fs.readFileSync(rendezvous, 'utf8')).toBe('99999999\nlegacy diagnostic\n');
    expect(repairIndexWriteLeaseMetadata(projectRoot)).toBe(true);
    expect(fs.readFileSync(rendezvous, 'utf8')).toContain('"protocol":1');
    expect(fs.readFileSync(rendezvous, 'utf8')).not.toContain('legacy diagnostic');
  }, 30_000);

  it('rejects directory and path-escape shapes without deleting or replacing them', () => {
    fs.mkdirSync(rendezvous);
    fs.writeFileSync(path.join(rendezvous, 'sentinel'), 'unchanged');
    expect(helper().status).toBe(2);
    expect(diagnoseIndexWriteLease(projectRoot)).toBe('invalid-rendezvous');
    expect(fs.statSync(rendezvous).isDirectory()).toBe(true);
    expect(fs.readFileSync(path.join(rendezvous, 'sentinel'), 'utf8')).toBe('unchanged');
    const force = unlock(true);
    expect(force.status, force.stdout + force.stderr).toBe(1);
    expect(fs.statSync(rendezvous).isDirectory()).toBe(true);
  }, 30_000);

  it('rejects a rendezvous symlink without modifying its external target', (context) => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'zcg-index-lease-outside-'));
    extraRoots.push(outside);
    const target = path.join(outside, 'target.lock');
    fs.writeFileSync(target, 'outside sentinel');
    if (!link(target, rendezvous)) {
      context.skip('Windows symlink creation is unavailable without the required privilege; the Unix CI leg must execute this case.');
    }
    expect(fs.lstatSync(rendezvous).isSymbolicLink()).toBe(true);
    expect(helper().status).toBe(2);
    expect(diagnoseIndexWriteLease(projectRoot)).toBe('invalid-rendezvous');
    expect(fs.readFileSync(target, 'utf8')).toBe('outside sentinel');
    expect(unlock(true).status).toBe(1);
    expect(fs.readFileSync(target, 'utf8')).toBe('outside sentinel');
  }, 30_000);

  it('rejects a store link that escapes the real project directory', (context) => {
    fs.rmSync(store, { recursive: true });
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'zcg-index-lease-store-outside-'));
    extraRoots.push(outside);
    const externalLock = path.join(outside, 'zcodegraph.lock');
    fs.writeFileSync(externalLock, 'external sentinel');
    if (!link(outside, store, true)) context.skip('Cannot create a directory link on this platform.');
    expect(helper().status).toBe(2);
    expect(diagnoseIndexWriteLease(projectRoot)).toBe('invalid-rendezvous');
    expect(fs.readFileSync(externalLock, 'utf8')).toBe('external sentinel');
    expect(unlock(true).status).toBe(1);
    expect(fs.readFileSync(externalLock, 'utf8')).toBe('external sentinel');
  }, 30_000);

  it('fails closed before the FileLock callback when the native lease helper exits nonzero', async () => {
    const originalSpawn = NativeIndexWriteLease.spawnForTest;
    const fake = new EventEmitter() as ChildProcess;
    Object.assign(fake, {
      pid: 12345,
      stdin: { end() {} },
      stdout: Object.assign(new EventEmitter(), { setEncoding: () => fake.stdout }),
      stderr: Object.assign(new EventEmitter(), { setEncoding: () => fake.stderr }),
      kill() {},
    });
    NativeIndexWriteLease.spawnForTest = (() => {
      queueMicrotask(() => {
        fake.stderr.emit('data', 'adapter unavailable');
        fake.emit('exit', 5, null);
        fake.emit('close', 5, null);
      });
      return fake;
    }) as typeof NativeIndexWriteLease.spawnForTest;
    try {
      const callback = vi.fn(() => fs.writeFileSync(path.join(projectRoot, 'forbidden-write'), 'not allowed'));
      await expect(new FileLock(rendezvous).withLock(callback)).rejects.toThrow(/exit 5|adapter unavailable/);
      expect(callback).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(projectRoot, 'forbidden-write'))).toBe(false);
    } finally {
      NativeIndexWriteLease.spawnForTest = originalSpawn;
    }
  }, 30_000);

  it.each(['unsupported', 'permission', 'other'] as const)(
    'injected native lock failure %s rejects without metadata writes or callback execution',
    async (fault) => {
      fs.writeFileSync(rendezvous, 'unchanged legacy record');
      fs.writeFileSync(diagnostics, 'unchanged diagnostic record');
      const helperResult = helper([], { ZCG_TEST_INDEX_LEASE_LOCK_FAULT: fault });
      expectAdapterExit(helperResult, fault);
      expectNoLockAndUnchanged('unchanged legacy record');

      const callback = vi.fn();
      await withFault('LOCK', fault, () => expect(new FileLock(rendezvous).withLock(callback)).rejects.toThrow());
      expect(callback).not.toHaveBeenCalled();
      expectNoLockAndUnchanged('unchanged legacy record');
    },
    30_000,
  );

  it.each(['METADATA', 'DIAGNOSTICS'] as const)(
    '%s Adapter failures release acquisition without executing the TypeScript callback',
    async (stage) => {
      for (const fault of ['unsupported', 'permission', 'other'] as const) {
        const rendezvousSentinel = `${stage} unchanged legacy record`;
        const diagnosticSentinel = `${stage} unchanged diagnostic record`;
        fs.writeFileSync(rendezvous, rendezvousSentinel);
        fs.writeFileSync(diagnostics, diagnosticSentinel);
        const env = { [`ZCG_TEST_INDEX_LEASE_${stage}_FAULT`]: fault };
        expectAdapterExit(helper([], env), fault);
        expectAdapterExit(helper(['--repair'], env), fault);
        const forced = unlock(true, env);
        expect(forced.status, forced.stdout + forced.stderr).toBe(1);
        expect(forced.stdout + forced.stderr).not.toContain('repaired in place');

        const callback = vi.fn();
        await withFault(stage, fault, () => expect(new FileLock(rendezvous).withLock(callback)).rejects.toThrow());
        expect(callback).not.toHaveBeenCalled();
        if (stage === 'METADATA') expectNoLockAndUnchanged(rendezvousSentinel, diagnosticSentinel);
        else {
          // The metadata write is a locked write that precedes owner-channel
          // publication. A publication failure rejects and releases, but does
          // not pretend to roll back the already-completed diagnostic write.
          expect(fs.readFileSync(rendezvous, 'utf8')).toContain('"protocol":1');
          expect(fs.readFileSync(diagnostics, 'utf8')).toBe(diagnosticSentinel);
          expect(helper(['--diagnose']).stdout.trim()).toBe('not-locked');
        }
      }
    },
    60_000,
  );

  it.each(['unsupported', 'permission', 'other'] as const)(
    'OPEN Adapter failure %s closes both diagnosis entry points and preserves legacy metadata',
    (fault) => {
      fs.writeFileSync(rendezvous, 'open probe sentinel');
      const env = { ZCG_TEST_INDEX_LEASE_OPEN_FAULT: fault };
      const expected = fault === 'unsupported' ? 'unsupported-adapter' : 'unknown';
      const plain = helper(['--diagnose'], env);
      expect(plain.status).toBe(0);
      expect(plain.stdout.trim()).toBe(expected);
      const details = helper(['--diagnose-json'], env);
      expect(JSON.parse(details.stdout)).toEqual({ state: expected, owner: null });
      expect(withFault('OPEN', fault, () => diagnoseIndexWriteLease(projectRoot))).toBe(expected);
      expect(withFault('OPEN', fault, () => readIndexWriteLeaseDiagnostics(projectRoot))).toEqual({
        state: expected,
        owner: null,
      });
      expect(unlock(true, env).status).toBe(1);
      expect(fs.readFileSync(rendezvous, 'utf8')).toBe('open probe sentinel');
    },
  );

  it.each(['unsupported', 'permission', 'other'] as const)(
    'UNLOCK Adapter failure %s propagates through TypeScript and leaves a recoverable stable file',
    async (fault) => {
      const { acquireIndexWriteLease } = await import('../src/indexing/index-write-lease');
      const lease = await withFault('UNLOCK', fault, () => acquireIndexWriteLease(projectRoot));
      await expect(lease.release()).rejects.toThrow(/native unlock failed.*exit 4/);
      expect(fs.statSync(rendezvous).isFile()).toBe(true);
      expect(helper(['--diagnose']).stdout.trim()).toBe('not-locked');
      const repaired = unlock(true);
      expect(repaired.status, repaired.stdout + repaired.stderr).toBe(0);
    },
    30_000,
  );

  it('fails closed on a real OS metadata permission denial without replacing the rendezvous', (context) => {
    fs.writeFileSync(rendezvous, 'permission sentinel');
    fs.writeFileSync(diagnostics, 'permission diagnostic sentinel');
    const restore = restrictFileForRealPermissionProbe(rendezvous);
    if (!restore) context.skip('No real unprivileged OS permission denial is available on this runner.');
    try {
      expect(() => fs.writeFileSync(rendezvous, 'must not be writable')).toThrow(/EACCES|EPERM/);
      const native = helper();
      expect(native.status, native.stdout + native.stderr).toBe(5);
      expect(native.stdout).not.toContain('acquired');
      expect(unlock(true).status).toBe(1);
    } finally {
      restore();
    }
    expect(fs.readFileSync(rendezvous, 'utf8')).toBe('permission sentinel');
    expect(fs.readFileSync(diagnostics, 'utf8')).toBe('permission diagnostic sentinel');
    expect(helper(['--diagnose']).stdout.trim()).toBe('not-locked');
  }, 30_000);

  it.each(['unsupported', 'permission', 'other'] as const)(
    'diagnostic probe failure %s has a closed outcome and preserves the rendezvous',
    (fault) => {
      fs.writeFileSync(rendezvous, 'probe sentinel');
      const expected = fault === 'unsupported' ? 'unsupported-adapter' : 'unknown';
      const plain = helper(['--diagnose'], { ZCG_TEST_INDEX_LEASE_PROBE_FAULT: fault });
      expect(plain.status).toBe(0);
      expect(plain.stdout.trim()).toBe(expected);
      const details = helper(['--diagnose-json'], { ZCG_TEST_INDEX_LEASE_PROBE_FAULT: fault });
      expect(details.status).toBe(0);
      expect(JSON.parse(details.stdout)).toEqual({ state: expected, owner: null });
      expect(fs.readFileSync(rendezvous, 'utf8')).toBe('probe sentinel');
      const forced = unlock(true, { ZCG_TEST_INDEX_LEASE_PROBE_FAULT: fault });
      expect(forced.status, forced.stdout + forced.stderr).toBe(1);
      expect(fs.readFileSync(rendezvous, 'utf8')).toBe('probe sentinel');
      expect(helper(['--diagnose']).stdout.trim()).toBe('not-locked');
    },
  );

  it('rejects missing and invalid project paths without creating an outside rendezvous', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'zcg-index-lease-invalid-'));
    extraRoots.push(outside);
    const missing = path.join(outside, 'missing');
    expect(helper().status).toBe(0);
    fs.rmSync(projectRoot, { recursive: true });
    expect(unlock().status).toBe(1);
    expect(unlock(true).status).toBe(1);
    expect(fs.existsSync(missing)).toBe(false);
    expect(helper(['--project-path', missing, '--diagnose']).stdout.trim()).toBe('invalid-rendezvous');

    projectRoot = outside;
    rendezvous = path.join(outside, '.zcodegraph', 'zcodegraph.lock');
    expect(unlock().status).toBe(1);
    expect(unlock(true).status).toBe(1);
    expect(fs.existsSync(rendezvous)).toBe(false);
  }, 30_000);

  it('surfaces inaccessible or unsupported diagnostics as closed outcomes', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'zcg-index-lease-invalid-'));
    extraRoots.push(outside);
    expect(helper().status).toBe(0);
    fs.rmSync(rendezvous);
    fs.mkdirSync(rendezvous);
    const result = readIndexWriteLeaseDiagnostics(outside);
    expect(result.state).toBe('invalid-rendezvous');
    expect(result.owner).toBeNull();
  }, 30_000);
});

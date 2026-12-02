import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { readIndexWriteLeaseDiagnostics } from '../src/indexing/index-write-lease';
import { removeTempDirWithRetries } from './helpers/spawned-process-cleanup';

const REPO_ROOT = path.resolve(__dirname, '..');
const EXECUTABLE_SUFFIX = process.platform === 'win32' ? '.exe' : '';
const CORE = path.join(REPO_ROOT, 'target', 'debug', `zcodegraph-core${EXECUTABLE_SUFFIX}`);
const PROCESS_CONTROL = path.join(REPO_ROOT, 'target', 'debug', `process-control-fixture${EXECUTABLE_SUFFIX}`);
const TYPESCRIPT_OWNER = path.join(__dirname, 'fixtures', 'index-lease-owner.cjs');
const HYBRID_OWNER = path.join(__dirname, 'fixtures', 'supervised-index-owner.cjs');
const LEGACY_THRESHOLD_MS = 120_000;
const HOLD_MS = process.env.GITHUB_ACTIONS ? 125_000 : Number(process.env.ZCG_TEST_LONG_HOLD_MS ?? 125_000);

type Writer = 'typescript' | 'rust' | 'rust-hybrid';

interface ProcessInspection {
  state: 'stopped' | 'running';
  threadIds?: number[];
  suspendCounts?: number[];
}

interface SuspensionReceipt {
  action: 'suspend';
  pid: number;
  processCreatedAt?: number;
  threadIds?: number[];
}

interface RunningWriter {
  child: ChildProcess;
  output: () => string;
  closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

/**
 * ADR-0011 Required verification #1: real writer processes, a hold longer than
 * the legacy two-minute threshold, and actual OS suspension of the lock holder.
 * CI never shortens the hold; the local-only override exists to diagnose the
 * process-control fixture before paying the four long-hold iterations.
 */
describe('index write lease: long-held suspended real writers', () => {
  let projectRoot: string;
  let rendezvous: string;
  let writers: RunningWriter[];
  let suspensionReceipt: string | undefined;
  let suspendedPid: number | undefined;

  beforeEach(() => {
    expect(Number.isSafeInteger(HOLD_MS) && HOLD_MS > 0).toBe(true);
    expect(fs.existsSync(CORE), 'run cargo build --package zcodegraph-core --bins').toBe(true);
    expect(fs.existsSync(PROCESS_CONTROL), 'run cargo build --package zcodegraph-core --bins').toBe(true);
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zcg-index-lease-long-'));
    fs.mkdirSync(path.join(projectRoot, '.zcodegraph'), { recursive: true });
    fs.writeFileSync(path.join(projectRoot, 'sample.ts'), 'export function sample(): number { return 1; }\n');
    rendezvous = path.join(projectRoot, '.zcodegraph', 'zcodegraph.lock');
    writers = [];
    suspendedPid = undefined;
    suspensionReceipt = undefined;
  });

  afterEach(async () => {
    if (suspendedPid !== undefined) controlProcess('resume', suspendedPid);
    for (const writer of writers.reverse()) {
      if (writer.child.exitCode === null && writer.child.signalCode === null) {
        writer.child.stdin?.end();
        await Promise.race([
          new Promise<void>((resolve) => writer.child.once('close', () => resolve())),
          new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
        ]);
      }
      if (writer.child.exitCode === null && writer.child.signalCode === null) {
        writer.child.kill('SIGKILL');
        await new Promise<void>((resolve) => writer.child.once('close', () => resolve()));
      }
    }
    await removeTempDirWithRetries(projectRoot);
  }, 30_000);

  function startWriter(writer: Writer, competitor = false): RunningWriter {
    const command = writer === 'rust' ? CORE : process.execPath;
    const args = writer === 'rust'
      ? ['index-lease', '--project-path', projectRoot]
      : [writer === 'typescript' ? TYPESCRIPT_OWNER : HYBRID_OWNER, ...(writer === 'rust-hybrid' ? ['production-index-borrowed'] : []), projectRoot];
    let output = '';
    const child = spawn(command, args, {
      cwd: projectRoot,
      env: {
        ...process.env,
        NODE_OPTIONS: '',
        ZCG_ALLOW_UNSAFE_NODE: '1',
        ZCG_ENABLE_EMBEDDING: '0',
        ZCG_RUST_CORE_TEST_SLEEP_MS: '100',
        ZCG_TEST_BORROWED_NORMAL_RELEASE: '1',
        ...(competitor ? { ZCG_TEST_INDEX_LEASE_EXIT_CODE: '4' } : {}),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdout!.setEncoding('utf8');
    child.stderr!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => { output += chunk; });
    child.stderr!.on('data', (chunk: string) => { output += chunk; });
    child.once('exit', (code, signal) => console.log(`[long-hold] ${writer}: exit ${code ?? 'null'}/${signal ?? 'null'}`));
    // Capture the first close when the process starts. Node does not replay
    // the event to a later listener after stdout consumption catches up.
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.once('close', (code, signal) => {
        console.log(`[long-hold] ${writer}: close ${code ?? 'null'}/${signal ?? 'null'}`);
        resolve({ code, signal });
      });
    });
    const running = { child, output: () => output, closed };
    writers.push(running);
    return running;
  }

  async function waitForMessage(writer: RunningWriter, kind: Writer, state: 'acquired' | 'released'): Promise<void> {
    const expected = kind === 'rust'
      ? state
      : `"state":"${state}"`;
    await vi.waitFor(() => {
      if (writer.output().includes(expected)) return;
      if (writer.child.exitCode !== null || writer.child.signalCode !== null) {
        throw new Error(`Writer exited before ${state}: ${writer.output()}`);
      }
      expect(writer.output()).toContain(expected);
    }, { timeout: 30_000, interval: 10 });
  }

  async function expectRejected(writer: Writer): Promise<void> {
    const competitor = startWriter(writer, true);
    const exit = await withTimeout(
      competitor.closed,
      30_000,
      `competitor did not close: ${competitor.output()}`,
    );
    expect(exit, competitor.output()).toEqual({ code: 3, signal: null });
    expect(competitor.output()).not.toMatch(/(?:^|\n)(?:acquired|\{"state":"acquired")/);
    expect(readIndexWriteLeaseDiagnostics(projectRoot).state).toBe('active-writer');
  }

  function runProcessControl(action: 'suspend' | 'resume' | 'inspect', pid: number): string {
    const result = spawnSync(PROCESS_CONTROL, [action, String(pid), suspensionReceipt ?? path.join(projectRoot, `suspend-${pid}.json`)], {
      encoding: 'utf8',
      timeout: 15_000,
      env: { ...process.env, NODE_OPTIONS: '' },
    });
    expect(result.error, result.stderr).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    return result.stdout;
  }

  function inspectProcess(pid: number): ProcessInspection {
    if (process.platform === 'win32') {
      const result = JSON.parse(runProcessControl('inspect', pid)) as {
        pid: number;
        threads: Array<[number, number]>;
      };
      expect(result.pid).toBe(pid);
      expect(result.threads.length).toBeGreaterThan(0);
      const suspended = result.threads.every(([, count]) => count > 0);
      const running = result.threads.every(([, count]) => count === 0);
      expect(suspended || running, JSON.stringify(result)).toBe(true);
      return {
        state: suspended ? 'stopped' : 'running',
        threadIds: result.threads.map(([id]) => id),
        suspendCounts: result.threads.map(([, count]) => count),
      };
    }
    const status = process.platform === 'darwin'
      ? spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', timeout: 15_000 })
      : spawnSync('ps', ['-o', 'stat=', '--no-headers', '-p', String(pid)], { encoding: 'utf8', timeout: 15_000 });
    expect(status.error, status.stderr).toBeUndefined();
    expect(status.status, status.stderr).toBe(0);
    const processState = status.stdout.trim();
    return { state: processState.includes('T') ? 'stopped' : 'running' };
  }

  function controlProcess(action: 'suspend' | 'resume', pid: number): SuspensionReceipt {
    runProcessControl(action, pid);
    const receipt = JSON.parse(fs.readFileSync(suspensionReceipt!, 'utf8')) as SuspensionReceipt;
    expect(receipt.action).toBe('suspend');
    expect(receipt.pid).toBe(pid);
    if (process.platform === 'win32') {
      expect(receipt.processCreatedAt).toEqual(expect.any(Number));
      expect(receipt.threadIds!.length).toBeGreaterThan(0);
    }
    suspendedPid = action === 'suspend' ? pid : undefined;
    return receipt;
  }

  function suspendProcess(pid: number): void {
    expect(inspectProcess(pid).state).toBe('running');
    suspensionReceipt = path.join(projectRoot, `suspend-${pid}.json`);
    controlProcess('suspend', pid);
    if (process.platform === 'win32') {
      const observed = inspectProcess(pid);
      expect(observed.state).toBe('stopped');
      expect(observed.threadIds!.length).toBeGreaterThan(0);
      expect(observed.suspendCounts).toEqual(observed.threadIds!.map(() => 1));
    } else {
      expect(inspectProcess(pid).state).toBe('stopped');
    }
  }

  function resumeProcess(pid: number): void {
    controlProcess('resume', pid);
    expect(inspectProcess(pid).state).toBe('running');
    suspensionReceipt = undefined;
  }

  async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
    let timeout: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }

  async function release(writer: RunningWriter, kind: Writer): Promise<void> {
    if (kind === 'rust-hybrid') writer.child.stdin!.write('release\n');
    else writer.child.stdin!.end();
    if (kind !== 'rust') await waitForMessage(writer, kind, 'released');
    const exit = await withTimeout(
      writer.closed,
      10_000,
      `release did not close: ${writer.output()}`,
    );
    expect(exit, writer.output()).toEqual({ code: 0, signal: null });
    console.log(`[long-hold] ${kind}: release exit ${exit.code}`);
  }

  it.each([
    ['typescript', 'typescript'],
    ['rust', 'rust'],
    ['typescript', 'rust'],
    ['rust-hybrid', 'rust'],
  ] as const)('%s holder excludes %s beyond two minutes while suspended', async (holder, competitor) => {
    const owner = startWriter(holder);
    console.log(`[long-hold] ${holder}/${competitor}: waiting for owner`);
    await waitForMessage(owner, holder, 'acquired');
    console.log(`[long-hold] ${holder}/${competitor}: owner acquired`);
    expect(fs.existsSync(rendezvous)).toBe(true);
    await expectRejected(competitor);
    const diagnosis = readIndexWriteLeaseDiagnostics(projectRoot);
    expect(diagnosis.state, owner.output()).toBe('active-writer');
    expect(diagnosis.owner?.pid).toBeGreaterThan(0);
    const lockHolderPid = diagnosis.owner!.pid;

    suspendProcess(lockHolderPid);
    console.log(`[long-hold] ${holder}/${competitor}: holder ${lockHolderPid} suspended`);
    console.log(`[long-hold] ${holder}/${competitor}: suspend inspection ${JSON.stringify(inspectProcess(lockHolderPid))}`);
    const suspendedAt = process.hrtime.bigint();
    try {
      await expectRejected(competitor);
      expect(inspectProcess(lockHolderPid).state).toBe('stopped');
      await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
      console.log(`[long-hold] ${holder}/${competitor}: hold elapsed`);
      console.log(`[long-hold] ${holder}/${competitor}: late inspection ${JSON.stringify(inspectProcess(lockHolderPid))}`);
      const elapsedMs = Number(process.hrtime.bigint() - suspendedAt) / 1_000_000;
      if (process.env.GITHUB_ACTIONS) {
        expect(elapsedMs).toBeGreaterThan(LEGACY_THRESHOLD_MS);
      }
      expect(inspectProcess(lockHolderPid).state).toBe('stopped');
      await expectRejected(competitor);
      expect(readIndexWriteLeaseDiagnostics(projectRoot).state).toBe('active-writer');
    } finally {
      console.log(`[long-hold] ${holder}/${competitor}: resuming holder`);
      resumeProcess(lockHolderPid);
      console.log(`[long-hold] ${holder}/${competitor}: holder resumed`);
    }
    await release(owner, holder);
    console.log(`[long-hold] ${holder}/${competitor}: owner released`);
    expect(fs.existsSync(rendezvous)).toBe(true);
    const recovered = startWriter(competitor);
    await waitForMessage(recovered, competitor, 'acquired');
    await release(recovered, competitor);
    expect(fs.existsSync(rendezvous)).toBe(true);
  }, 240_000);
});

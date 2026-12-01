import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  acquireIndexWriteLease,
  IndexWriteLeaseBusyError,
  type NativeIndexWriteLease,
} from '../src/indexing/index-write-lease';
import { vec0BinaryName } from '../src/embedding/installer';
import { createDatabase } from '../src/db/sqlite-adapter';
import { getDatabasePath } from '../src/db';
import { removeTempDirWithRetries, terminateSpawnedProcess } from './helpers/spawned-process-cleanup';

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI = path.join(REPO_ROOT, 'dist', 'bin', 'zcodegraph.js');
const OWNER = path.join(__dirname, 'fixtures', 'cli-index-embedding-owner.cjs');

function completedCli(projectRoot: string, ...fixtureArgs: string[]): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [OWNER, projectRoot, ...fixtureArgs], {
    cwd: projectRoot,
    env: {
      ...process.env,
      NODE_OPTIONS: '',
      ZCG_NO_RELAUNCH: '1',
      ZCG_ENABLE_EMBEDDING: '1',
    },
    encoding: 'utf8',
    timeout: 30_000,
  });
}

describe('CLI embedding enqueue/drain operation boundary', () => {
  let projectRoot: string;
  let owner: ChildProcess | undefined;
  let stderr = '';
  let competitor: NativeIndexWriteLease | undefined;

  beforeEach(() => {
    stderr = '';
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zcg-cli-embedding-'));
    fs.mkdirSync(path.join(projectRoot, '.zcodegraph', 'models'), { recursive: true });
    fs.writeFileSync(path.join(projectRoot, '.zcodegraph', 'models', vec0BinaryName()), 'resolution-only fixture');
    expect(fs.existsSync(CLI), 'run npm run build before this CLI suite').toBe(true);
  });

  afterEach(async () => {
    if (owner && owner.exitCode === null && owner.signalCode === null) {
      const closed = new Promise<void>((resolve) => owner!.once('close', () => resolve()));
      owner.stdin.end();
      const finished = await Promise.race([
        closed.then(() => true),
        new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), 5_000);
          timer.unref();
        }),
      ]);
      if (!finished) {
        await terminateSpawnedProcess(owner);
        await closed;
      }
    }
    if (competitor) await competitor.release();
    competitor = undefined;
    await removeTempDirWithRetries(projectRoot);
  });

  it('keeps the index lease through enqueue, then releases it before a paused drain', async () => {
    owner = spawn(process.execPath, [OWNER, projectRoot, '--pause', '--wait-embeddings'], {
      cwd: projectRoot,
      env: { ...process.env, NODE_OPTIONS: '', ZCG_NO_RELAUNCH: '1', ZCG_ENABLE_EMBEDDING: '1' },
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    owner.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

    owner.on('error', (error) => { stderr += `\nCLI owner error: ${error.message}\n`; });
    await vi.waitFor(() => {
      if (owner?.exitCode !== null) {
        throw new Error(`CLI owner exited before enqueue: ${owner?.exitCode}\n${stderr}`);
      }
      expect(fs.existsSync(path.join(projectRoot, 'enqueue-started')), stderr).toBe(true);
    }, { timeout: 10_000 });
    await expect(acquireIndexWriteLease(projectRoot)).rejects.toBeInstanceOf(IndexWriteLeaseBusyError);
    owner.stdin.end();

    await vi.waitFor(() => {
      const drainStarted = fs.existsSync(path.join(projectRoot, 'drain-started'));
      if (!drainStarted && owner?.exitCode !== null) {
        throw new Error(`CLI owner exited before drain: ${owner?.exitCode}\n${stderr}`);
      }
      expect(drainStarted, stderr).toBe(true);
    }, { timeout: 10_000 });
    competitor = await acquireIndexWriteLease(projectRoot);
    await competitor.release();
    competitor = undefined;

    await vi.waitFor(() => expect(owner?.exitCode, stderr).toBe(0));
    expect(stderr).toContain('embedding pipeline: enqueued=1 processed=1 failed=0');
    expect(fs.existsSync(path.join(projectRoot, 'enqueue-started'))).toBe(true);
  }, 30_000);

  it('preserves the first enqueued count without running drain in non-wait mode', async () => {
    const result = completedCli(projectRoot);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('embedding pipeline: enqueued=1\n');
    expect(result.stderr).not.toContain('processed=');
    expect(fs.existsSync(path.join(projectRoot, 'drain-started'))).toBe(false);
  });

  it('warns and skips missing vec0 without opening the embedding graph in non-wait mode', async () => {
    fs.rmSync(path.join(projectRoot, '.zcodegraph', 'models', vec0BinaryName()));
    const result = completedCli(projectRoot, '--without-vec0');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('requires the sqlite-vec vec0 extension');
    expect(fs.existsSync(path.join(projectRoot, 'embedding-graph-opened'))).toBe(false);
    expect(fs.existsSync(path.join(projectRoot, 'enqueue-started'))).toBe(false);
    const raw = createDatabase(getDatabasePath(projectRoot)).db;
    try {
      expect(raw.prepare('SELECT COUNT(*) AS count FROM embedding_queue').get()).toEqual({ count: 0 });
    } finally {
      raw.close();
    }
  });

  it('destroys the graph when the initial enqueue fails', async () => {
    const result = completedCli(projectRoot, '--fail-enqueue', '--wait-embeddings');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('enqueue fixture failure');
    expect(fs.existsSync(path.join(projectRoot, 'embedding-graph-opened'))).toBe(true);
    expect(fs.existsSync(path.join(projectRoot, 'graph-destroyed'))).toBe(true);
    expect(fs.existsSync(path.join(projectRoot, 'drain-started'))).toBe(false);
  });

  it('cleans up the embedding graph when the index lease release fails before drain', () => {
    const result = spawnSync(process.execPath, [OWNER, projectRoot, '--wait-embeddings'], {
      cwd: projectRoot,
      env: {
        ...process.env,
        NODE_OPTIONS: '',
        ZCG_NO_RELAUNCH: '1',
        ZCG_ENABLE_EMBEDDING: '1',
        ZCG_TEST_INDEX_LEASE_EXIT_CODE: '4',
      },
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('Index write lease native unlock failed: exit 4');
    expect(fs.existsSync(path.join(projectRoot, 'embedding-graph-opened'))).toBe(true);
    expect(fs.existsSync(path.join(projectRoot, 'graph-destroyed'))).toBe(true);
    expect(fs.existsSync(path.join(projectRoot, 'drain-started'))).toBe(true);
  });
});

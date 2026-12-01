import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { readTextFlag } from '../config/flags';
import { getDatabasePath } from '../db';
import { IndexProgress, IndexResult } from '../extraction';
import { loadCandidateProducerRoutingConfig } from './experimental-local-config';
import { acquireExclusiveReplacementGate, type NativeReplacementLease } from '../embedding/replacement-gate';
import { IndexEngine } from './engine-selection';
import { hasIndexWriteLeaseForProject } from './file-lock';

interface RustIndexerOptions {
  force?: boolean;
  verbose?: boolean;
  graphWorkProfile?: 'full' | 'matched-ts-js';
  sqliteWriteMode?: 'disk' | 'final-flush' | 'memory-final-flush';
  parseWalkerDiagnostics?: boolean;
  profiling?: 'heap';
  javaFinalization?: { runId: string; passId: string };
  onProgress?: (progress: IndexProgress) => void;
}

export interface RustCoreCommand {
  command: string;
  argsPrefix: string[];
  cwd: string;
}

/** Reject a JS-script development double: its descendants are not native-supervised. */
function requireNativeSupervision(core: RustCoreCommand): void {
  if (core.argsPrefix.some((arg) => /\.c?m?js$/i.test(arg))) {
    throw new Error('Rust index process supervision requires a native zcodegraph-core binary; refusing an unsupervised script wrapper.');
  }
}

export interface RustReadinessDiagnostics {
  configuredEngine: {
    engine: IndexEngine | 'unavailable';
    source: 'default' | 'env' | 'unavailable';
    rawValue?: string;
    error?: string;
  };
  core: {
    available: boolean;
    discoverySource: 'env' | 'packaged-binary' | 'source-debug-binary' | 'source-cargo-run' | 'missing';
    attemptedCommand: string;
    attemptedArgsPrefix: string[];
    cwd: string | null;
    versionCheck: {
      ok: boolean;
      stdout?: string;
      stderr?: string;
      error?: string;
    };
  };
  lastIndex: {
    engine: string | null;
    engineVersion: string | null;
  };
  latestProfile: unknown | null;
  experimental: {
    candidateProducerRouting: {
      enabled: boolean;
      source: 'missing-config' | 'local-config' | 'invalid-local-config';
      invalidReason?: string;
    };
  };
}

interface RustCoreDiscoveryOptions {
  compiledFileDir?: string;
  platform?: NodeJS.Platform;
}

type RustCoreMessage =
  | ({ type: 'progress' } & IndexProgress)
  | ({ type: 'result' } & IndexResult)
  | { type: 'error'; message: string; severity?: string; code?: string };

function repoRootFromCompiledFile(compiledFileDir = __dirname): string {
  return path.resolve(compiledFileDir, '..', '..');
}

function rustCoreExecutableName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'zcodegraph-core.exe' : 'zcodegraph-core';
}

function asExecutableCommand(file: string, cwd: string): RustCoreCommand {
  try {
    const header = fs.readFileSync(file, 'utf-8').slice(0, 128);
    if (header.startsWith('#!/usr/bin/env node') || header.startsWith('#!/usr/bin/node')) {
      return { command: process.execPath, argsPrefix: [file], cwd };
    }
  } catch {
    // Binary files may not decode as UTF-8; run them directly.
  }
  return { command: file, argsPrefix: [], cwd };
}

function packagedRustCoreBinary(compiledFileDir = __dirname, platform: NodeJS.Platform = process.platform): string {
  return path.resolve(compiledFileDir, '..', '..', '..', 'bin', rustCoreExecutableName(platform));
}

export function findRustCoreCommand(
  env: NodeJS.ProcessEnv = process.env,
  options: RustCoreDiscoveryOptions = {},
): RustCoreCommand {
  const compiledFileDir = options.compiledFileDir ?? __dirname;
  const platform = options.platform ?? process.platform;
  const configured = readTextFlag('ZCG_RUST_CORE_BINARY', { env });
  if (configured) {
    const binaryPath = path.resolve(configured);
    if (!fs.existsSync(binaryPath) || !fs.statSync(binaryPath).isFile()) {
      throw new Error(
        `Rust index engine is unavailable: ZCG_RUST_CORE_BINARY does not exist or is not a file: ${binaryPath}`,
      );
    }
    return asExecutableCommand(binaryPath, process.cwd());
  }

  const packagedBinary = packagedRustCoreBinary(compiledFileDir, platform);
  if (fs.existsSync(packagedBinary)) {
    return asExecutableCommand(packagedBinary, path.dirname(packagedBinary));
  }

  const repoRoot = repoRootFromCompiledFile(compiledFileDir);
  const debugBinary = path.join(
    repoRoot,
    'target',
    'debug',
    rustCoreExecutableName(platform),
  );
  if (fs.existsSync(debugBinary)) {
    return asExecutableCommand(debugBinary, repoRoot);
  }

  if (fs.existsSync(path.join(repoRoot, 'Cargo.toml'))) {
    return {
      command: 'cargo',
      argsPrefix: ['run', '--quiet', '--package', 'zcodegraph-core', '--'],
      cwd: repoRoot,
    };
  }

  throw new Error(
    'Rust index engine is unavailable: no Rust core binary was found. ' +
      'Set ZCG_RUST_CORE_BINARY to a zcodegraph-core executable.',
  );
}

/**
 * Resolve the real production `zcodegraph-core` binary for the index-write
 * lease helper. The lease helper must never be the test-redirected
 * `ZCG_RUST_CORE_BINARY` fixture, which only implements `supervised-index` /
 * `replacement-gate` / `worker-lease` and does not understand `index-lease`.
 * Using the real core keeps the OS-backed lease working in every environment
 * while the index-engine core can still be substituted in tests.
 */
export function findLeaseHelperCommand(): RustCoreCommand {
  const { ZCG_RUST_CORE_BINARY: _override, ...cleanEnv } = process.env;
  return findRustCoreCommand(cleanEnv);
}

function configuredEngineDiagnostics(env: NodeJS.ProcessEnv = process.env): RustReadinessDiagnostics['configuredEngine'] {
  void env;
  return { engine: 'rust-hybrid', source: 'default' };
}

function discoverRustCoreDiagnostics(
  env: NodeJS.ProcessEnv = process.env,
  options: RustCoreDiscoveryOptions = {},
): Omit<RustReadinessDiagnostics['core'], 'versionCheck'> {
  const compiledFileDir = options.compiledFileDir ?? __dirname;
  const platform = options.platform ?? process.platform;
  const configured = readTextFlag('ZCG_RUST_CORE_BINARY', { env });
  if (configured) {
    const binaryPath = path.resolve(configured);
    return {
      available: fs.existsSync(binaryPath),
      discoverySource: 'env',
      attemptedCommand: binaryPath,
      attemptedArgsPrefix: [],
      cwd: process.cwd(),
    };
  }

  const packagedBinary = packagedRustCoreBinary(compiledFileDir, platform);
  if (fs.existsSync(packagedBinary)) {
    return {
      available: true,
      discoverySource: 'packaged-binary',
      attemptedCommand: packagedBinary,
      attemptedArgsPrefix: [],
      cwd: path.dirname(packagedBinary),
    };
  }

  const repoRoot = repoRootFromCompiledFile(compiledFileDir);
  const debugBinary = path.join(repoRoot, 'target', 'debug', rustCoreExecutableName(platform));
  if (fs.existsSync(debugBinary)) {
    return {
      available: true,
      discoverySource: 'source-debug-binary',
      attemptedCommand: debugBinary,
      attemptedArgsPrefix: [],
      cwd: repoRoot,
    };
  }

  if (fs.existsSync(path.join(repoRoot, 'Cargo.toml'))) {
    return {
      available: true,
      discoverySource: 'source-cargo-run',
      attemptedCommand: 'cargo',
      attemptedArgsPrefix: ['run', '--quiet', '--package', 'zcodegraph-core', '--'],
      cwd: repoRoot,
    };
  }

  return {
    available: false,
    discoverySource: 'missing',
    attemptedCommand: packagedBinary,
    attemptedArgsPrefix: [],
    cwd: null,
  };
}

function checkRustCoreVersion(core: Omit<RustReadinessDiagnostics['core'], 'versionCheck'>): RustReadinessDiagnostics['core']['versionCheck'] {
  if (!core.available) {
    return {
      ok: false,
      error: `${core.attemptedCommand} does not exist`,
    };
  }
  // Windows 下 .cmd 文件需经 cmd /c 调用（直接 spawnSync EINVAL）
  const isCmdFile = process.platform === 'win32' && /\.cmd$/i.test(core.attemptedCommand);
  const command = isCmdFile ? 'cmd' : core.attemptedCommand;
  const args = isCmdFile
    ? ['/c', core.attemptedCommand, ...core.attemptedArgsPrefix, '--version']
    : [...core.attemptedArgsPrefix, '--version'];
  const result = spawnSync(command, args, {
    cwd: core.cwd ?? process.cwd(),
    env: process.env,
    encoding: 'utf-8',
  });
  return {
    ok: result.status === 0,
    stdout: result.stdout?.trim() || undefined,
    stderr: result.stderr?.trim() || undefined,
    error: result.error instanceof Error ? result.error.message : undefined,
  };
}

function readLatestRustProfile(projectPath: string): unknown | null {
  const candidates = [
    path.join(projectPath, '.zcodegraph', 'rust-profile-summary.json'),
    path.join(projectPath, '.zcodegraph', 'rust-profile', 'summary.json'),
  ];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      return JSON.parse(fs.readFileSync(candidate, 'utf-8'));
    } catch {
      return {
        path: candidate,
        error: 'Failed to parse latest Rust profile summary',
      };
    }
  }
  return null;
}

export function getRustReadinessDiagnostics(
  projectPath: string,
  buildInfo: { engine: string | null; engineVersion: string | null },
  env: NodeJS.ProcessEnv = process.env,
  options: RustCoreDiscoveryOptions = {},
): RustReadinessDiagnostics {
  const core = discoverRustCoreDiagnostics(env, options);
  const candidateProducerRouting = loadCandidateProducerRoutingConfig(projectPath);
  return {
    configuredEngine: configuredEngineDiagnostics(env),
    core: {
      ...core,
      versionCheck: checkRustCoreVersion(core),
    },
    lastIndex: {
      engine: buildInfo.engine,
      engineVersion: buildInfo.engineVersion,
    },
    latestProfile: readLatestRustProfile(projectPath),
    experimental: {
      candidateProducerRouting: {
        enabled: candidateProducerRouting.enabled,
        source: candidateProducerRouting.source,
        invalidReason: candidateProducerRouting.invalidReason,
      },
    },
  };
}

function parseRustCoreLine(line: string): RustCoreMessage | null {
  const trimmed = line.trim();
  if (!trimmed) {
    return null;
  }

  const parsed = JSON.parse(trimmed) as Partial<RustCoreMessage>;
  if (parsed.type === 'progress' || parsed.type === 'result' || parsed.type === 'error') {
    return parsed as RustCoreMessage;
  }

  throw new Error(`Unknown Rust index engine message type: ${String(parsed.type)}`);
}

function rustFailureCode(stderr: string): string | undefined {
  for (const line of stderr.trim().split('\n').map((line) => line.trim()).filter(Boolean)) {
    try {
      const parsed = parseRustCoreLine(line);
      if (parsed?.type === 'error' && parsed.code) return parsed.code;
    } catch {
      // Cargo diagnostics may surround the structured native error.
    }
  }
  return undefined;
}

function formatRustFailure(stderr: string, fallback: string): string {
  const lines = stderr.trim().split('\n').map((line) => line.trim()).filter(Boolean);
  for (const line of lines) {
    try {
      const parsed = parseRustCoreLine(line);
      if (parsed?.type === 'error') {
        return parsed.message;
      }
    } catch {
      // Keep looking; stderr may include non-JSON cargo diagnostics.
    }
  }
  return lines.length > 0 ? lines.join('\n') : fallback;
}

export async function runRustIndexer(
  projectPath: string,
  options: RustIndexerOptions = {},
  replacementGate?: NativeReplacementLease,
): Promise<IndexResult> {
  if (replacementGate) {
    return runRustIndexerBorrowingGate(projectPath, options);
  }
  const ownedGate = await acquireExclusiveReplacementGate(getDatabasePath(projectPath));
  try {
    return await runRustIndexerBorrowingGate(projectPath, options);
  } finally {
    await ownedGate.release();
  }
}

export async function runRustIndexerBorrowingGate(
  projectPath: string,
  options: RustIndexerOptions,
): Promise<IndexResult> {
  const core = findRustCoreCommand();
  requireNativeSupervision(core);
  const args = [
    ...core.argsPrefix,
    'supervised-index',
    'index',
    '--engine',
    'rust',
    '--replacement-gate-externally-held',
    '--project-path',
    projectPath,
    '--index-path',
    getDatabasePath(projectPath),
  ];

  if (options.force) {
    args.push('--force');
  }
  if (hasIndexWriteLeaseForProject(projectPath)) {
    args.push('--index-write-lease-externally-held');
  }
  if (options.verbose) {
    args.push('--verbose');
  }
  if (options.graphWorkProfile) {
    args.push('--graph-work-profile', options.graphWorkProfile);
  }
  if (options.sqliteWriteMode) {
    args.push('--sqlite-write-mode', options.sqliteWriteMode);
  }
  if (options.parseWalkerDiagnostics) {
    args.push('--parse-walker-diagnostics');
  }
  if (options.javaFinalization) {
    args.push(
      '--java-finalization-run', options.javaFinalization.runId,
      '--java-finalization-pass', options.javaFinalization.passId,
    );
  }

  return new Promise<IndexResult>((resolve, reject) => {
    const spawnedAt = Date.now();
    let subprocessStartupHandoffMs: number | undefined;
    const childEnv = {
      ...process.env,
      ...(options.profiling ? { ZCG_PROFILING: options.profiling } : {}),
    };
    const child = spawn(core.command, args, {
      cwd: projectPath,
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // Keep this supervision channel open until the whole native writer tree
    // exits. EOF on parent crash/SIGKILL is the supervisor's kill signal.
    const releaseSupervisionChannel = () => child.stdin?.end();
    process.once('exit', releaseSupervisionChannel);

    let stdoutBuffer = '';
    let stderr = '';
    let result: IndexResult | undefined;

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString('utf-8');
      const lines = stdoutBuffer.split('\n');
      stdoutBuffer = lines.pop() ?? '';

      for (const line of lines) {
        try {
          const message = parseRustCoreLine(line);
          if (!message) continue;
          subprocessStartupHandoffMs ??= Date.now() - spawnedAt;
          if (message.type === 'progress') {
            options.onProgress?.({
              phase: message.phase,
              current: message.current,
              total: message.total,
              currentFile: message.currentFile,
            });
          } else if (message.type === 'result') {
            const { type: _type, ...indexResult } = message;
            indexResult.profile = {
              ...indexResult.profile,
              subprocessStartupHandoffMs,
            };
            result = indexResult;
          }
        } catch (err) {
          child.kill();
          reject(err);
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8');
    });

    child.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(new Error(`Rust index engine is unavailable: ${core.command} was not found`));
        return;
      }
      reject(err);
    });

    child.on('close', (code) => {
      process.off('exit', releaseSupervisionChannel);
      releaseSupervisionChannel();
      if (stdoutBuffer.trim()) {
        try {
          const message = parseRustCoreLine(stdoutBuffer);
          if (message?.type === 'result') {
            subprocessStartupHandoffMs ??= Date.now() - spawnedAt;
            const { type: _type, ...indexResult } = message;
            indexResult.profile = {
              ...indexResult.profile,
              subprocessStartupHandoffMs,
            };
            result = indexResult;
          }
        } catch (err) {
          reject(err);
          return;
        }
      }

      if (code !== 0) {
        const resultError = result?.errors.find((err) => err.severity === 'error')?.message;
        if (rustFailureCode(stderr) === 'replacement-gate-busy' || resultError?.startsWith('replacement-gate-busy:')) {
          reject(new Error('Embedding worker is still active; database replacement is not safe yet.'));
          return;
        }
        if (resultError) {
          reject(new Error(resultError));
          return;
        }
        reject(new Error(formatRustFailure(stderr, `Rust index engine failed with exit code ${code ?? 'unknown'}`)));
        return;
      }

      if (!result) {
        reject(new Error('Rust index engine did not emit a final result'));
        return;
      }

      resolve(result);
    });
  });
}

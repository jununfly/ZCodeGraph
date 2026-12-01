const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const projectRoot = process.argv[2];
const pause = process.argv.includes('--pause');
const failEnqueue = process.argv.includes('--fail-enqueue');
const fastembedAvailable = !process.argv.includes('--without-vec0');
const distRoot = path.resolve(__dirname, '../../dist');
const originalResolveFilename = Module._resolveFilename;
Module._resolveFilename = function(request, parent, isMain, options) {
  // Preflight resolves fastembed; it never loads native ONNX. Intercept that
  // resolution directly, independently of any fastembed on the host machine.
  if (request === 'fastembed' && fastembedAvailable) return __filename;
  return originalResolveFilename.call(this, request, parent, isMain, options);
};

const { CodeGraph } = require(path.join(distRoot, 'index.js'));
const { createDatabase } = require(path.join(distRoot, 'db/sqlite-adapter.js'));
const { getDatabasePath } = require(path.join(distRoot, 'db/index.js'));
const installer = require(path.join(distRoot, 'embedding/installer.js'));
const originalCheckEmbeddingStatus = installer.checkEmbeddingStatus;
installer.checkEmbeddingStatus = function(...args) {
  fs.writeFileSync(path.join(projectRoot, 'embedding-preflight'), 'started');
  return originalCheckEmbeddingStatus.apply(this, args);
};

const inputEnded = new Promise((resolve) => {
  process.stdin.once('end', resolve);
  process.stdin.resume();
});

const cg = CodeGraph.initSync(projectRoot);
const raw = createDatabase(getDatabasePath(projectRoot)).db;
raw.prepare(
  "INSERT INTO files(path, content_hash, language, size, modified_at, indexed_at) VALUES (?, ?, 'typescript', 1, 1, 1)",
).run('queued.ts', 'cli-embedding-hash');
raw.close();
cg.close();

const originalOpen = CodeGraph.open;
CodeGraph.open = async function(...args) {
  const marker = fs.existsSync(path.join(projectRoot, 'embedding-preflight'))
    ? 'embedding-graph-opened'
    : 'index-graph-opened';
  fs.writeFileSync(path.join(projectRoot, marker), 'opened');
  return originalOpen.apply(this, args);
};
const originalDestroy = CodeGraph.prototype.destroy;
CodeGraph.prototype.destroy = function() {
  fs.writeFileSync(path.join(projectRoot, 'graph-destroyed'), 'destroyed');
  return originalDestroy.call(this);
};
const originalEnqueue = CodeGraph.prototype.enqueueEmbeddings;
CodeGraph.prototype.enqueueEmbeddings = async function() {
  fs.writeFileSync(path.join(projectRoot, 'enqueue-started'), 'started');
  if (failEnqueue) throw new Error('enqueue fixture failure');
  if (pause) await inputEnded;
  return originalEnqueue.call(this);
};
CodeGraph.prototype.drainEmbeddings = async function() {
  fs.writeFileSync(path.join(projectRoot, 'drain-started'), 'started');
  if (pause) await inputEnded;
  return { processed: 1, failed: 0 };
};

process.argv = [
  process.execPath,
  path.join(distRoot, 'bin/zcodegraph.js'),
  'index',
  projectRoot,
  '--engine',
  'typescript',
  '--quiet',
  '--with-embeddings',
  ...(process.argv.includes('--wait-embeddings') ? ['--wait-embeddings'] : []),
];
require(path.join(distRoot, 'bin/zcodegraph.js'));

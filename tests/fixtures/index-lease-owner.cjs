const path = require('node:path');

const projectRoot = process.argv[2];
if (!projectRoot) throw new Error('index-lease-owner requires a project root');
const { FileLock } = require(path.resolve(__dirname, '../../dist/indexing/file-lock.js'));

async function main() {
  const lock = new FileLock(path.join(projectRoot, '.zcodegraph', 'zcodegraph.lock'));
  try {
    await lock.acquire();
    console.log(JSON.stringify({ state: 'acquired', holder: 'typescript' }));
    process.stdin.resume();
    await new Promise((resolve) => process.stdin.once('end', resolve));
    await lock.release();
    console.log(JSON.stringify({ state: 'released', holder: 'typescript' }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = error && error.name === 'IndexWriteLeaseBusyError' ? 3 : 2;
  }
}

void main();

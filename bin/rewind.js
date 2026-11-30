#!/usr/bin/env node
/**
 * rewind — watch any file in your git history write itself.
 * Usage: npx github:ALevesqueDev/rewind [file | --first] [--repo <folder>] [--port 4747] [--no-open] [--json]
 */
import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileHistory, firstReplayable, isShallow, listFiles, repoRoot } from '../src/git.js';
import { createApp } from '../src/server.js';
import { createDemoRepo, DEMO_FILE } from '../src/demo.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

// A clear message instead of a cryptic error on an old Node.js.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 20 || (major === 20 && minor < 12)) {
  console.error(`\n  rewind needs Node.js 20.12 or newer (you have ${process.version}). Get it at https://nodejs.org\n`);
  process.exit(1);
}

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    repo: { type: 'string' },
    port: { type: 'string', default: '4747' },
    'no-open': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    first: { type: 'boolean', default: false },
    demo: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
    version: { type: 'boolean', short: 'v', default: false },
  },
});

if (args.help) {
  console.log(`rewind ${version}

Watch any file in your git history write itself, then export it as a GIF.

Usage:
  rewind              Open the player and pick a file
  rewind src/app.js   Open the player on that file
  rewind --first      Open the very first file of the repository (deleted files included)

Options:
  --repo <folder>  Repository to read (default: the current folder)
  --port <n>       Port for the local player (default 4747; the next free one is used if busy)
  --no-open        Don't open the browser
  --json           Print the file's replay data as JSON and exit
  --demo           Replay a made-up repository (try rewind anywhere, or record a demo)
  -v, --version    Print the version`);
  process.exit(0);
}
if (args.version) {
  console.log(version);
  process.exit(0);
}

/**
 * A file given on the command line, as git names it: relative to the root, with "/". It is read from
 * where you are; when that lands outside the repository (`--repo` elsewhere), from the repository root.
 */
function repoPath(root, given) {
  let path = relative(root, resolve(given));
  if (path.startsWith('..') || isAbsolute(path)) path = relative(root, resolve(root, given));
  return path.split('\\').join('/');
}

function openBrowser(url) {
  const [command, params] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  spawn(command, params, { detached: true, stdio: 'ignore' }).on('error', () => console.log(`  Open ${url} in your browser.`)).unref();
}

try {
  let root;
  let file = null;
  if (args.demo) {
    root = await createDemoRepo();
    file = DEMO_FILE;
    // The demo repository is temporary: delete it when rewind stops.
    const cleanUp = () => {
      rmSync(root, { recursive: true, force: true });
      process.exit(0);
    };
    process.on('SIGINT', cleanUp).on('SIGTERM', cleanUp);
    if (args.json) process.on('exit', () => rmSync(root, { recursive: true, force: true }));
  } else {
    root = await repoRoot(resolve(args.repo ?? '.'));
    // A file given on the command line is relative to where you are; git wants it relative to the root.
    if (positionals[0]) file = repoPath(root, positionals[0]);
    if (args.first) {
      if (file) throw new Error('Pass a file or --first, not both.');
      const oldest = await firstReplayable(root, await listFiles(root));
      if (!oldest) throw new Error('No file of this repository can be replayed yet: commit a text file first.');
      file = oldest.path;
      // On stderr, so `--first --json` still prints clean JSON.
      if (await isShallow(root)) {
        console.error('\n  This is a shallow clone: its oldest commits are not on this machine.');
        console.error('  Run `git fetch --unshallow` to rewind to where the project really began.');
        console.error(`  For now, the oldest file here: ${file}, ${oldest.born.slice(0, 10)}`);
      } else {
        console.error(`\n  The very first file: ${file}, created ${oldest.born.slice(0, 10)}${oldest.deleted ? ' (deleted since)' : ''}`);
      }
    }
  }
  // --first is about the origins: on a very long history, keep its beginning rather than its end.
  const fromStart = args.first;
  if (args.json) {
    if (!file) throw new Error('--json needs a file: rewind src/app.js --json');
    console.log(JSON.stringify(await fileHistory(root, file, { fromStart }), null, 2));
  } else {
    console.log(`\n  rewind ${version}`);
    const { listen } = createApp(root, { initial: file, fromStart, name: args.demo ? 'demo-shop' : undefined });
    const port = await listen(Number(args.port) || 4747);
    const url = `http://localhost:${port}`;
    console.log(args.demo ? '  Replaying a made-up repository (demo-shop)' : `  Replaying ${root}`);
    console.log(`  Open ${url}  (Ctrl+C to stop)\n`);
    if (!args['no-open']) openBrowser(url);
  }
} catch (error) {
  console.error(`\n  ${error.message}\n`);
  process.exit(1);
}

/**
 * Everything rewind asks git. git is always started with execFile/spawn and an argument list,
 * never through a shell, so a file name can never be run as a command.
 */
import { execFile, spawn } from 'node:child_process';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { diffHunks } from './diff.js';

const run = promisify(execFile);
export const MAX_COMMITS = 1000; // older history is folded into the starting state
export const MAX_BYTES = 1024 * 1024; // larger files are not source code worth replaying

/** Run git in `repo` and return its standard output as text. */
export async function git(repo, args) {
  const { stdout } = await run('git', ['-C', repo, ...args], { maxBuffer: 512 * 1024 * 1024, encoding: 'utf8', windowsHide: true });
  return stdout;
}

/** The top folder of the repository that contains `dir`. */
export async function repoRoot(dir) {
  try {
    return (await git(dir, ['rev-parse', '--show-toplevel'])).trim();
  } catch {
    throw new Error(`${dir} is not inside a git repository. Run rewind in a repository, or pass --repo <folder>.`);
  }
}

/**
 * Tracked files, the most rewritten first.
 * @returns {Promise<{ path: string, commits: number }[]>}
 */
export async function listFiles(repo) {
  const tracked = (await git(repo, ['ls-files', '-z'])).split('\0').filter(Boolean);
  const counts = new Map(tracked.map((path) => [path, 0]));
  // One pass over the whole log: every file name each commit touched.
  for (const path of (await git(repo, ['log', '--format=', '--name-only', '-z'])).split(/[\0\n]/)) {
    if (counts.has(path)) counts.set(path, counts.get(path) + 1);
  }
  return [...counts].map(([path, commits]) => ({ path, commits })).sort((a, b) => b.commits - a.commits || a.path.localeCompare(b.path));
}

/** The commits that changed `path`, oldest first, following renames. */
export async function commitsOf(repo, path) {
  const log = await git(repo, ['log', '--follow', '-z', '--format=%x1e%H%x1f%an%x1f%aI%x1f%s', '--name-only', '--', path]);
  return log.split('\x1e').filter(Boolean).map((chunk) => {
    const [header, name = ''] = chunk.split('\0');
    const [hash, author, date, subject] = header.split('\x1f');
    return { hash, author, date, subject, path: name.trim() || path };
  }).reverse();
}

/**
 * Read many blobs ("<commit>:<path>") with a single `git cat-file --batch` process.
 * @returns {Promise<(Buffer|null)[]>} null for a missing blob (the commit deleted the file)
 */
export function readBlobs(repo, specs) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', repo, 'cat-file', '--batch'], { windowsHide: true });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`git cat-file exited with code ${code}`));
      const out = Buffer.concat(chunks);
      const blobs = [];
      let pos = 0;
      for (let i = 0; i < specs.length; i++) {
        // Each answer is "<sha> <type> <size>\n<content>\n", or "<spec> missing\n".
        const end = out.indexOf(10, pos);
        const header = out.toString('utf8', pos, end);
        if (/ (missing|ambiguous)$/.test(header)) {
          blobs.push(null);
          pos = end + 1;
          continue;
        }
        const size = Number(header.split(' ')[2]);
        blobs.push(out.subarray(end + 1, end + 1 + size));
        pos = end + 1 + size + 1;
      }
      resolve(blobs);
    });
    child.stdin.end(specs.map((spec) => spec + '\n').join(''));
  });
}

/** Split file content into lines (Windows line endings included); a missing file has no lines. */
export function toLines(blob) {
  if (!blob || blob.length === 0) return [];
  if (blob.includes(0)) throw new Error('This is a binary file: rewind replays text files only.');
  if (blob.length > MAX_BYTES) throw new Error('This file is larger than 1 MB: rewind replays source files.');
  const lines = blob.toString('utf8').replace(/\r\n?/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/**
 * The full replay data for one file: its starting lines and, per commit, the hunks to apply.
 * @returns {Promise<{ repo: string, path: string, start: string[], commits: object[], truncated: number }>}
 */
export async function fileHistory(repo, path) {
  const all = await commitsOf(repo, path);
  if (!all.length) throw new Error(`${path} has no history in this repository.`);
  const truncated = Math.max(0, all.length - MAX_COMMITS);
  const blobs = await readBlobs(repo, all.slice(Math.max(0, truncated - 1)).map((c) => `${c.hash}:${c.path}`));
  const kept = all.slice(truncated);
  let previous = truncated ? toLines(blobs.shift()) : [];
  const start = previous;
  const commits = [];
  kept.forEach((commit, i) => {
    const lines = toLines(blobs[i]);
    const hunks = diffHunks(previous, lines);
    previous = lines;
    if (!hunks.length) return; // a rename or a mode change: nothing to type
    const added = hunks.reduce((sum, h) => sum + h.added.length, 0);
    const removed = hunks.reduce((sum, h) => sum + h.removed.length, 0);
    commits.push({ ...commit, hunks, added, removed });
  });
  return { repo: basename(repo), path, start, commits, truncated };
}

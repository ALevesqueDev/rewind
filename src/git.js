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

/** True for a clone made with --depth: its older history is not on this machine. */
export async function isShallow(repo) {
  return (await git(repo, ['rev-parse', '--is-shallow-repository'])).trim() === 'true';
}

// Files that tell no story when replayed: lock files, minified code, binaries and media.
const NOISE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb|composer\.lock|Gemfile\.lock|Cargo\.lock|poetry\.lock|Pipfile\.lock|go\.sum)$|\.min\.\w+$|\.(png|jpe?g|gif|webp|ico|svg|pdf|zip|gz|jar|exe|dll|so|woff2?|ttf|mp[34]|mov)$/i;
const CODE = /\.(js|mjs|cjs|jsx|ts|tsx|vue|svelte|py|rb|go|rs|java|kt|cs|php|c|h|cc|cpp|hpp|swift|scala|ex|exs|sh|ps1|sql|html|css|scss)$/i;

/**
 * The file to start the story with: the oldest one, code first (then text like a README), never a
 * lock file or a binary. Among files born together, the one with the longest history plays.
 */
export function firstFile(files) {
  return firstFiles(files)[0];
}

/** Every candidate for `firstFile`, best first: the next one is the fallback when a file cannot be replayed. */
export function firstFiles(files) {
  const score = (f) => (CODE.test(f.path) ? 2 : /(^|\/)\.|(^|\/)(LICENSE|COPYING)/i.test(f.path) ? 0 : 1);
  const candidates = files.filter((f) => f.born && !NOISE.test(f.path));
  const pool = candidates.some((f) => score(f) > 0) ? candidates.filter((f) => score(f) > 0) : candidates;
  return pool.toSorted((a, b) => Date.parse(a.born) - Date.parse(b.born) || score(b) - score(a) || b.commits - a.commits);
}

/**
 * The first file that can really be replayed (not binary, not over 1 MB, with changes to show),
 * trying the candidates in order, so `--first` never ends on an error.
 */
export async function firstReplayable(repo, files, tries = 20) {
  for (const file of firstFiles(files).slice(0, tries)) {
    try {
      if ((await fileHistory(repo, file.path, { fromStart: true })).commits.length) return file;
    } catch {
      // A binary or very large file: try the next one.
    }
  }
  return undefined;
}

/**
 * Every file git has known, the most rewritten first: the tracked files and, marked `deleted`,
 * the ones that are gone. `born` is the date of the commit that created the file (renames
 * followed), `first` is true when that was the very first commit of the repository.
 * @returns {Promise<{ path: string, commits: number, born?: string, first: boolean, deleted: boolean, died?: string }[]>}
 */
export async function listFiles(repo) {
  // In a shallow clone the oldest commit present looks like the first one, but it is not.
  const shallow = await isShallow(repo);
  const tracked = (await git(repo, ['ls-files', '-z'])).split('\0').filter(Boolean);
  const files = new Map(tracked.map((path) => [path, { path, commits: 0, first: false, deleted: false }]));
  const alias = new Map(); // an old name → the name the file has today
  // One pass over the whole log, newest commit first: each file's oldest commit is seen last.
  const log = await git(repo, ['log', '-M', '--name-status', '-z', '--format=%x1e%aI%x1f%P']);
  for (const chunk of log.split('\x1e')) {
    const [header, ...items] = chunk.split('\0').map((s) => s.replace(/^\n/, '')).filter(Boolean);
    if (!header) continue;
    const [date, parents] = header.split('\x1f');
    for (let i = 0; i < items.length; i++) {
      const status = items[i][0];
      // A rename is "R<score>, old name, new name": the old name now leads to the new one.
      const from = status === 'R' || status === 'C' ? items[++i] : null;
      const path = alias.get(items[++i]) ?? items[i];
      if (status === 'R') alias.set(from, path);
      // A path missing from `git ls-files` is a file that was deleted since.
      const file = files.get(path) ?? files.set(path, { path, commits: 0, first: false, deleted: true, died: date }).get(path);
      file.commits++;
      file.born = date;
      file.first = !parents && !shallow;
    }
  }
  return [...files.values()].sort((a, b) => b.commits - a.commits || a.path.localeCompare(b.path));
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
 * Tags as milestones of one file. Each tag goes on the version of the file that was current when
 * the tagged commit was made: walking the history oldest first, a tag lands on the last file commit seen.
 * @param {string[]} hashes - the file's commits
 * @returns {Promise<Map<string, string[]>>} file commit → tag names
 */
export async function tagsOf(repo, hashes) {
  const marks = new Map();
  // An annotated tag is an object pointing to a commit: %(*objectname) "peels" it to that commit.
  const refs = (await git(repo, ['for-each-ref', 'refs/tags', '--format=%(refname:short)%1f%(objectname)%1f%(*objectname)'])).split('\n').filter(Boolean);
  if (!refs.length) return marks;
  const tagged = new Map(); // commit → tag names
  for (const line of refs) {
    const [name, id, peeled] = line.split('\x1f');
    const commit = peeled || id;
    tagged.set(commit, [...(tagged.get(commit) ?? []), name]);
  }
  const mine = new Set(hashes);
  let latest = null;
  // --topo-order: a commit always comes after its parents, even when branches cross.
  for (const hash of (await git(repo, ['rev-list', '--topo-order', '--reverse', 'HEAD'])).split('\n')) {
    if (mine.has(hash)) latest = hash;
    if (latest && tagged.has(hash)) marks.set(latest, [...(marks.get(latest) ?? []), ...tagged.get(hash)]);
  }
  return marks;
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
 * @param {{ fromStart?: boolean }} [options] - on a very long history, keep the first commits instead of the last
 * @returns {Promise<{ repo: string, path: string, start: string[], commits: object[], truncated: number, later: number }>}
 */
export async function fileHistory(repo, path, { fromStart = false } = {}) {
  const all = await commitsOf(repo, path);
  if (!all.length) throw new Error(`${path} has no history in this repository.`);
  // Too many commits to replay them all: keep the latest ones (the oldest fold into the starting
  // state) or, to relive the origins (`fromStart`), the first ones (the film stops early instead).
  const extra = Math.max(0, all.length - MAX_COMMITS);
  const truncated = fromStart ? 0 : extra; // older commits folded into `start`
  const later = fromStart ? extra : 0; // newer commits left out
  const blobs = await readBlobs(repo, all.slice(Math.max(0, truncated - 1), all.length - later).map((c) => `${c.hash}:${c.path}`));
  const kept = all.slice(truncated, all.length - later);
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
  // Tags of the replayed versions. A file deleted in the end takes no tag on its deletion.
  const marks = await tagsOf(repo, commits.map((c) => c.hash));
  if (blobs.at(-1) === null) marks.delete(commits.at(-1)?.hash);
  for (const commit of commits) commit.tags = marks.get(commit.hash) ?? [];
  return { repo: basename(repo), path, start, commits, truncated, later };
}

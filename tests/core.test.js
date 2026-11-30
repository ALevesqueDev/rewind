import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diffHunks } from '../src/diff.js';
import { fileHistory, firstFile, firstReplayable, isShallow, listFiles, toLines, repoRoot } from '../src/git.js';
import { buildTimeline, frameAt, applyAll } from '../public/timeline.js';

/** Small deterministic random generator, so a failing case can be reproduced. */
function random(seed) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
}

test('diff: identical files give no hunks, a new file is one hunk', () => {
  assert.deepEqual(diffHunks(['a', 'b'], ['a', 'b']), []);
  assert.deepEqual(diffHunks([], ['a', 'b']), [{ start: 0, removed: [], added: ['a', 'b'] }]);
  assert.deepEqual(diffHunks(['a', 'x', 'c'], ['a', 'y', 'c']), [{ start: 1, removed: ['x'], added: ['y'] }]);
});

test('diff: applying the hunks in order always rebuilds the new version (500 random cases)', () => {
  const rand = random(7);
  const words = ['a', 'b', 'c', 'd', 'e', ''];
  const make = () => Array.from({ length: Math.floor(rand() * 25) }, () => words[Math.floor(rand() * words.length)]);
  for (let i = 0; i < 500; i++) {
    const a = make();
    const b = make();
    assert.deepEqual(applyAll(a, diffHunks(a, b)), b, `case ${i}: ${JSON.stringify({ a, b })}`);
  }
});

test('diff: separate changes become separate hunks', () => {
  const a = ['1', '2', '3', '4', '5', '6'];
  const b = ['1', 'two', '3', '4', '5', 'six', '7'];
  const hunks = diffHunks(a, b);
  assert.equal(hunks.length, 2);
  assert.deepEqual(applyAll(a, hunks), b);
});

test('lines: Windows line endings, final newline and binary files', () => {
  assert.deepEqual(toLines(Buffer.from('a\r\nb\n')), ['a', 'b']);
  assert.deepEqual(toLines(null), []);
  assert.throws(() => toLines(Buffer.from([65, 0, 66])), /binary/);
});

test('timeline: starts empty, ends on the final file, types in between', () => {
  const history = { start: [], commits: [
    { hunks: diffHunks([], ['const a = 1;', 'const b = 2;']) },
    { hunks: diffHunks(['const a = 1;', 'const b = 2;'], ['const a = 1;', 'const c = 3;']) },
  ] };
  const timeline = buildTimeline(history);
  assert.deepEqual(frameAt(timeline, 0).lines, [{ text: '', kind: 'typing' }]);
  assert.deepEqual(frameAt(timeline, timeline.duration).lines.map((l) => l.text), ['const a = 1;', 'const c = 3;']);
  const middle = frameAt(timeline, timeline.commits[0].play / 2);
  assert.ok(middle.lines.map((l) => l.text).join('\n').length < 'const a = 1;\nconst b = 2;'.length);
  const removing = frameAt(timeline, timeline.commits[1].time + 0.1);
  assert.equal(removing.index, 1);
  assert.equal(removing.lines[1].kind, 'removing');
  // Every commit ends on exactly the file git has for it.
  assert.deepEqual(frameAt(timeline, timeline.commits[1].time - 0.01).lines.map((l) => l.text), ['const a = 1;', 'const b = 2;']);
});

test('timeline: a pure deletion never shows a ghost empty line', () => {
  const timeline = buildTimeline({ start: ['a', 'b', 'c'], commits: [{ hunks: diffHunks(['a', 'b', 'c'], ['a', 'c']) }] });
  for (let t = 0; t <= timeline.duration; t += 0.05) {
    const texts = frameAt(timeline, t).lines.map((l) => l.text);
    assert.ok(texts.join(',') === 'a,b,c' || texts.join(',') === 'a,c', `at ${t}: ${texts}`);
  }
});

test('timeline: a huge commit is capped instead of lasting minutes', () => {
  const big = Array.from({ length: 5000 }, (_, i) => `line ${i} with some code in it`);
  const timeline = buildTimeline({ start: [], commits: [{ hunks: diffHunks([], big) }] });
  assert.ok(timeline.duration < 12, `${timeline.duration} s`);
});

test('git: replays a real repository, following a rename', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-'));
  const sh = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { stdio: 'pipe' });
  try {
    sh('init', '-q');
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'app.js'), 'let a = 1;\n');
    sh('add', '.');
    sh('commit', '-qm', 'first');
    writeFileSync(join(dir, 'src', 'app.js'), 'let a = 1;\nlet b = 2;\n');
    sh('commit', '-qam', 'add b');
    sh('mv', 'src/app.js', 'src/main.js');
    sh('commit', '-qm', 'rename');
    writeFileSync(join(dir, 'src', 'main.js'), 'let a = 10;\nlet b = 2;\n');
    sh('commit', '-qam', 'change a');
    return (async () => {
      const root = await repoRoot(join(dir, 'src'));
      const files = await listFiles(root);
      assert.deepEqual(files.map((f) => f.path), ['src/main.js']);
      const history = await fileHistory(root, 'src/main.js');
      // The rename commit changes no line, so it is skipped.
      assert.deepEqual(history.commits.map((c) => c.subject), ['first', 'add b', 'change a']);
      assert.equal(history.commits[0].path, 'src/app.js');
      assert.equal(history.commits[0].author, 'Ada');
      assert.deepEqual(buildTimeline(history).final, ['let a = 10;', 'let b = 2;']);
    })().finally(() => rmSync(dir, { recursive: true, force: true }));
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
});

test('origins: birth dates follow renames, deleted files are listed, --first opens the oldest file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-origins-'));
  let day = 0;
  const sh = (...args) => {
    if (args[0] === 'commit') day++; // one day per commit, so the dates are known
    const date = `2024-01-0${day}T12:00:00Z`;
    return execFileSync('git', ['-C', dir, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  };
  try {
    sh('init', '-q');
    writeFileSync(join(dir, 'app.js'), 'let a = 1;\nlet b = 2;\nlet c = 3;\n');
    writeFileSync(join(dir, 'README.md'), '# app\n');
    sh('add', '.');
    sh('commit', '-qm', 'first'); // day 1
    writeFileSync(join(dir, 'notes.txt'), 'todo\n');
    sh('add', '.');
    sh('commit', '-qm', 'notes'); // day 2
    mkdirSync(join(dir, 'src'));
    sh('mv', 'app.js', 'src/app.js');
    sh('rm', '-q', 'notes.txt');
    sh('commit', '-qm', 'move app, drop notes'); // day 3
    const files = new Map((await listFiles(dir)).map((f) => [f.path, f]));
    assert.deepEqual([...files.keys()].sort(), ['README.md', 'notes.txt', 'src/app.js']); // never the old name "app.js"
    const app = files.get('src/app.js');
    assert.deepEqual([app.commits, app.first, app.deleted, app.born.slice(0, 10)], [2, true, false, '2024-01-01']);
    const notes = files.get('notes.txt');
    assert.deepEqual([notes.deleted, notes.first, notes.born.slice(0, 10), notes.died.slice(0, 10)], [true, false, '2024-01-02', '2024-01-03']);
    // A deleted file replays like any other: created, then emptied by the commit that deleted it.
    const history = await fileHistory(dir, 'notes.txt');
    assert.deepEqual(history.commits.map((c) => c.subject), ['notes', 'move app, drop notes']);
    assert.deepEqual(buildTimeline(history).final, []);
    // Born in the same first commit as README.md, src/app.js wins: its history is longer.
    const rewind = (...args) => JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('../bin/rewind.js', import.meta.url)), ...args, '--json', '--repo', dir], { encoding: 'utf8', stdio: 'pipe', cwd: tmpdir() }));
    assert.equal(rewind('--first').path, 'src/app.js');
    // Run from outside the repository, a file given with --repo is read from the repository root.
    assert.deepEqual(rewind('src/app.js').commits.map((c) => c.subject), ['first']); // the rename itself changes no line
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('milestones: each tag lands on the version of the file that was current when it was made', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-tags-'));
  const sh = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { stdio: 'pipe' });
  const write = (name, text) => writeFileSync(join(dir, name), text);
  try {
    sh('init', '-q');
    write('other.js', 'x;\n');
    sh('add', '.');
    sh('commit', '-qm', 'before the file');
    sh('tag', 'v0.0.1'); // before app.js existed: on no version of it
    write('app.js', 'let a = 1;\n');
    sh('add', '.');
    sh('commit', '-qm', 'create');
    assert.deepEqual((await fileHistory(dir, 'app.js')).commits.map((c) => c.tags), [[]]); // tags exist, none applies yet
    write('app.js', 'let a = 2;\n');
    sh('commit', '-qam', 'change');
    sh('tag', 'v0.1.0'); // lightweight, on a commit that changed app.js
    write('other.js', 'y;\n');
    sh('commit', '-qam', 'elsewhere');
    sh('tag', '-a', 'v1.0.0', '-m', 'release'); // annotated, on a commit that did not touch app.js
    write('app.js', 'let a = 3;\n');
    sh('commit', '-qam', 'after');
    const history = await fileHistory(dir, 'app.js');
    assert.deepEqual(history.commits.map((c) => [c.subject, c.tags]), [['create', []], ['change', ['v0.1.0', 'v1.0.0']], ['after', []]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--first picks a file worth watching: code first, never a lock file', () => {
  const file = (path, born, commits = 1) => ({ path, born, commits });
  const day1 = '2024-01-01T00:00:00Z';
  // A typical first commit: the lock file changes most, but the code is the story.
  assert.equal(firstFile([file('package-lock.json', day1, 40), file('README.md', day1, 3), file('index.js', day1, 2), file('.gitignore', day1, 5)]).path, 'index.js');
  // Born first wins over the kind of file; README beats a LICENSE created the same day.
  assert.equal(firstFile([file('README.md', day1), file('LICENSE', day1, 9), file('src/app.ts', '2024-02-01T00:00:00Z')]).path, 'README.md');
  // A first commit with only a .gitignore: the story starts with the next real file.
  assert.equal(firstFile([file('.gitignore', day1), file('main.go', '2024-01-02T00:00:00Z')]).path, 'main.go');
  assert.equal(firstFile([file('logo.png', day1), file('yarn.lock', day1)]), undefined);
});

test('--first never ends on an error: a file that cannot be replayed is skipped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-stuck-'));
  const sh = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { stdio: 'pipe' });
  try {
    sh('init', '-q');
    // The best candidate on paper (code, longest history) is a 1.2 MB SQL dump: it cannot be replayed.
    writeFileSync(join(dir, 'dump.sql'), 'insert into t values (1);\n'.repeat(50000));
    writeFileSync(join(dir, 'app.js'), 'let a = 1;\n');
    sh('add', '.');
    sh('commit', '-qm', 'first');
    writeFileSync(join(dir, 'dump.sql'), 'insert into t values (2);\n'.repeat(50000));
    sh('commit', '-qam', 'new dump');
    const files = await listFiles(dir);
    assert.equal(firstFile(files).path, 'dump.sql');
    assert.equal((await firstReplayable(dir, files)).path, 'app.js');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a shallow clone never claims its oldest commit is the first one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-shallow-'));
  const sh = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { stdio: 'pipe' });
  const origin = join(dir, 'origin');
  try {
    mkdirSync(origin);
    sh(origin, 'init', '-q');
    for (let i = 1; i <= 3; i++) {
      writeFileSync(join(origin, 'app.js'), `let v = ${i};\n`);
      sh(origin, 'add', '.');
      sh(origin, 'commit', '-qm', `v${i}`);
    }
    assert.equal(await isShallow(origin), false);
    assert.equal((await listFiles(origin))[0].first, true);
    sh(dir, 'clone', '-q', '--depth', '1', `file://${origin.split('\\').join('/')}`, 'copy');
    const copy = join(dir, 'copy');
    assert.equal(await isShallow(copy), true);
    assert.equal((await listFiles(copy))[0].first, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a very long history keeps its end, or its beginning when reliving the origins', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-long-'));
  try {
    execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main'], { stdio: 'pipe' });
    // 1,005 commits in one go with git fast-import, each one adding a line.
    let stream = '';
    let body = '';
    for (let i = 1; i <= 1005; i++) {
      body += `line ${i}\n`;
      const message = i === 1 ? 'the very first version' : `step ${i}`;
      stream += `commit refs/heads/main\ncommitter Ada <ada@example.com> ${1700000000 + i * 60} +0000\ndata ${message.length}\n${message}\nM 644 inline app.js\ndata ${body.length}\n${body}\n`;
    }
    execFileSync('git', ['-C', dir, 'fast-import', '--quiet'], { input: stream, stdio: ['pipe', 'pipe', 'pipe'] });
    const latest = await fileHistory(dir, 'app.js');
    assert.deepEqual([latest.truncated, latest.later, latest.start.length, latest.commits[0].subject], [5, 0, 5, 'step 6']);
    const origins = await fileHistory(dir, 'app.js', { fromStart: true });
    assert.deepEqual([origins.truncated, origins.later, origins.start.length, origins.commits[0].subject], [0, 5, 0, 'the very first version']);
    assert.equal(origins.commits.length, 1000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('git: a folder outside any repository gives a clear error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-none-'));
  try {
    await assert.rejects(repoRoot(dir), /not inside a git repository/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

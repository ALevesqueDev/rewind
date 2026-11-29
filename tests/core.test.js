import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diffHunks } from '../src/diff.js';
import { fileHistory, listFiles, toLines, repoRoot } from '../src/git.js';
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

test('git: a folder outside any repository gives a clear error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-none-'));
  try {
    await assert.rejects(repoRoot(dir), /not inside a git repository/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

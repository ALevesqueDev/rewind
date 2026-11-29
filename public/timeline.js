/**
 * The replay as a pure function of time, like a video editor: `frameAt(timeline, t)` returns exactly
 * what the file looks like at second `t`. Seeking is instant and the GIF export renders any instant.
 *
 * Each commit plays its hunks in order. A hunk first highlights the lines it removes, then types
 * the new lines character by character. The commit then holds still for a moment so it can be read.
 */

export const TYPE_SPEED = 90; // characters per second for a normal-sized commit
export const MAX_TYPING = 5; // seconds: a huge commit types faster instead of lasting minutes
export const REMOVE_TIME = 0.4; // seconds spent showing the lines a hunk removes
export const MIN_HUNK = 0.2; // seconds: even a one-character change gets a visible moment
export const MAX_COMMIT = 9; // seconds of animation per commit, at most
export const HOLD = 1; // seconds of stillness after each commit

/**
 * Lay out the replay: when each commit and each hunk starts, and the file at the start of each commit.
 * @param {{ start: string[], commits: { hunks: { start: number, removed: string[], added: string[] }[] }[] }} history
 */
export function buildTimeline(history) {
  let lines = history.start;
  let time = 0;
  const commits = history.commits.map((commit) => {
    const chars = commit.hunks.map((h) => h.added.join('\n').length);
    const total = chars.reduce((a, b) => a + b, 0);
    const speed = Math.max(TYPE_SPEED, total / MAX_TYPING);
    let durations = commit.hunks.map((h, i) => {
      const remove = h.removed.length ? REMOVE_TIME : 0;
      const type = h.added.length ? chars[i] / speed : 0;
      return { remove, type, total: Math.max(MIN_HUNK, remove + type) };
    });
    // A commit with hundreds of scattered hunks is sped up as a whole.
    const sum = durations.reduce((a, d) => a + d.total, 0);
    if (sum > MAX_COMMIT) {
      const k = MAX_COMMIT / sum;
      durations = durations.map((d) => ({ remove: d.remove * k, type: d.type * k, total: d.total * k }));
    }
    let offset = 0;
    const hunks = commit.hunks.map((hunk, i) => {
      const at = offset;
      offset += durations[i].total;
      return { ...hunk, at, ...durations[i] };
    });
    const entry = { ...commit, hunks, time, play: offset, duration: offset + HOLD, before: lines };
    time += entry.duration;
    lines = applyAll(lines, commit.hunks);
    return entry;
  });
  return { commits, duration: time, final: lines, start: history.start };
}

/** Apply every hunk of a commit to a copy of `lines`. */
export function applyAll(lines, hunks) {
  const next = lines.slice();
  for (const h of hunks) next.splice(h.start, h.removed.length, ...h.added);
  return next;
}

/** Index of the commit playing at time `t`, by binary search. */
export function commitAt(timeline, t) {
  const { commits } = timeline;
  let low = 0;
  let high = commits.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (commits[mid].time <= t) low = mid;
    else high = mid - 1;
  }
  return low;
}

/**
 * What the screen shows at time `t`.
 * @returns {{ index: number, lines: { text: string, kind: 'same'|'changed'|'removing'|'typing' }[],
 *   cursor: { line: number, col: number }, fade: number, done: boolean }}
 *   `fade` (0 → 1) is how far the highlighted removal has gone.
 */
export function frameAt(timeline, t) {
  if (!timeline.commits.length) return { index: -1, lines: timeline.start.map((text) => ({ text, kind: 'same' })), cursor: { line: 0, col: 0 }, fade: 0, done: true };
  const time = Math.min(Math.max(t, 0), timeline.duration);
  const index = commitAt(timeline, time);
  const commit = timeline.commits[index];
  const local = time - commit.time;
  const lines = commit.before.map((text) => ({ text, kind: 'same' }));
  let cursor = { line: 0, col: 0 };
  let fade = 0;

  for (const hunk of commit.hunks) {
    const elapsed = local - hunk.at;
    if (elapsed < 0) break;
    if (elapsed >= hunk.total) {
      // Finished hunk: its new lines stay marked as changed in this commit.
      lines.splice(hunk.start, hunk.removed.length, ...hunk.added.map((text) => ({ text, kind: 'changed' })));
      cursor = endOf(hunk.start, hunk.added);
      continue;
    }
    if (elapsed < hunk.remove) {
      // Removal phase: the doomed lines are highlighted before they go.
      fade = elapsed / hunk.remove;
      for (let i = 0; i < hunk.removed.length; i++) lines[hunk.start + i].kind = 'removing';
      cursor = { line: hunk.start, col: 0 };
      break;
    }
    if (!hunk.added.length) {
      // A pure deletion has nothing to type: the lines are simply gone.
      lines.splice(hunk.start, hunk.removed.length);
      cursor = { line: hunk.start, col: 0 };
      break;
    }
    // Typing phase: the first characters of the new text are on screen.
    const text = hunk.added.join('\n');
    const progress = hunk.type ? Math.min(1, (elapsed - hunk.remove) / hunk.type) : 1;
    const typed = text.slice(0, Math.floor(progress * text.length)).split('\n');
    lines.splice(hunk.start, hunk.removed.length, ...typed.map((line) => ({ text: line, kind: 'typing' })));
    cursor = { line: hunk.start + typed.length - 1, col: typed.at(-1).length };
    break;
  }
  return { index, lines, cursor, fade, done: local >= commit.play };
}

/** Where the cursor rests after typing `added` at line `start`. */
function endOf(start, added) {
  if (!added.length) return { line: start, col: 0 };
  return { line: start + added.length - 1, col: added.at(-1).length };
}

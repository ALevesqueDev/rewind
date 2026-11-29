/**
 * Line diff between two versions of a file, as "hunks" that can be replayed one after another.
 *
 * Approach: drop the lines both versions share at the start and the end (most commits touch a
 * small part of a file), then find the Longest Common Subsequence of what is left. Lines in the
 * LCS stay; the others are removed (old version) or added (new version).
 */

export const MAX_CELLS = 4_000_000; // beyond this, the changed block is replaced in one hunk

/**
 * @param {string[]} a - old lines
 * @param {string[]} b - new lines
 * @returns {{ start: number, removed: string[], added: string[] }[]}
 *   Apply in order with `lines.splice(h.start, h.removed.length, ...h.added)` to turn `a` into `b`.
 */
export function diffHunks(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const oldPart = a.slice(start, endA);
  const newPart = b.slice(start, endB);
  if (!oldPart.length && !newPart.length) return [];
  if (oldPart.length * newPart.length > MAX_CELLS) return [{ start, removed: oldPart, added: newPart }];

  // Group the edit steps into hunks. `position` is where we are in the new version.
  const hunks = [];
  let hunk = null;
  let i = 0;
  let j = 0;
  let position = start;
  for (const step of lcsSteps(oldPart, newPart)) {
    if (step === 'keep') {
      if (hunk) hunks.push(hunk);
      hunk = null;
      i++;
      j++;
      position++;
      continue;
    }
    hunk ??= { start: position, removed: [], added: [] };
    if (step === 'remove') hunk.removed.push(oldPart[i++]);
    else {
      hunk.added.push(newPart[j++]);
      position++;
    }
  }
  if (hunk) hunks.push(hunk);
  return hunks;
}

/** Edit steps ('keep' | 'remove' | 'add') that turn `a` into `b`, removals before additions. */
function lcsSteps(a, b) {
  // Compare numbers instead of strings: give each distinct line an id.
  const ids = new Map();
  const id = (line) => ids.get(line) ?? ids.set(line, ids.size).get(line);
  const x = a.map(id);
  const y = b.map(id);
  const n = x.length;
  const m = y.length;
  // length[i][j] = LCS length of x[i..] and y[j..], stored in one flat array.
  const width = m + 1;
  const length = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      length[i * width + j] = x[i] === y[j]
        ? length[(i + 1) * width + j + 1] + 1
        : Math.max(length[(i + 1) * width + j], length[i * width + j + 1]);
    }
  }
  const steps = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) {
      steps.push('keep');
      i++;
      j++;
    } else if (j >= m || (i < n && length[(i + 1) * width + j] >= length[i * width + j + 1])) {
      steps.push('remove');
      i++;
    } else {
      steps.push('add');
      j++;
    }
  }
  return steps;
}

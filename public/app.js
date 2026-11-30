/**
 * The player page: picks a file, plays its history on the canvas, and exports GIFs.
 */
import { buildTimeline, frameAt, commitAt } from './timeline.js';
import { highlighter } from './highlight.js';
import { createCamera, drawFrame, gutterWidth, layout } from './render.js';
import { buildPalette, createGif } from './gif.js';

const $ = (id) => document.getElementById(id);
const canvas = $('screen');
const ctx = canvas.getContext('2d');
const EXPORT_FPS = 12;
const MAX_GIF_SECONDS = 60; // the default export range stays under this, so the first GIF is light

const state = {
  repo: '',
  files: [],
  sort: 'commits', // or 'oldest'
  showDeleted: false,
  cut: { truncated: 0, later: 0 }, // commits left out of a very long history
  path: null,
  timeline: null,
  tokenize: null,
  t: 0,
  playing: false,
  speed: 1,
  box: null,
  camera: createCamera(),
  shown: -1, // commit highlighted in the list
};

/** Create an element with a class and text (text is never parsed as HTML). */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const shortDate = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

function showMessage(text) {
  $('message').textContent = text;
  $('message').hidden = !text;
}

async function getJson(url) {
  const response = await fetch(url);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body;
}

// ---- Files -------------------------------------------------------------------------------------

const HINTS = {
  commits: 'Most rewritten files first: the more commits, the better the film.',
  oldest: 'In the order they were created: where the project began comes first.',
};
const monthYear = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

/** "12 commits · since Mar 2024", or for a deleted file "3 commits · Jan 2024 → Mar 2024, deleted". */
function describe(file) {
  const commits = `${file.commits} commit${file.commits === 1 ? '' : 's'}`;
  if (!file.born) return commits;
  if (file.deleted) return `${commits} · ${monthYear(file.born)} → ${monthYear(file.died)}, deleted`;
  return `${commits} · since ${monthYear(file.born)}`;
}

function renderFiles() {
  const query = $('filter').value.trim().toLowerCase();
  const list = $('files');
  // The text filter, the sort and "Include deleted files" combine freely.
  let matches = state.files.filter((f) => (state.showDeleted || !f.deleted) && f.path.toLowerCase().includes(query));
  if (state.sort === 'oldest') matches = matches.toSorted((a, b) => (Date.parse(a.born) || Infinity) - (Date.parse(b.born) || Infinity));
  $('sortHint').textContent = HINTS[state.sort];
  list.replaceChildren(...matches.slice(0, 300).map((file) => {
    const button = el('button');
    button.type = 'button';
    const name = el('span', 'name', file.path);
    if (file.first) name.append(el('span', 'badge', 'first commit'));
    button.append(name, el('span', 'count', describe(file)));
    button.addEventListener('click', () => {
      $('picker').close();
      openFile(file.path);
    });
    const item = el('li');
    item.append(button);
    return item;
  }));
  if (!matches.length) list.append(el('li', 'muted small', 'No tracked file matches.'));
}

function openPicker() {
  renderFiles();
  $('picker').showModal();
  $('filter').focus();
}

/** Tabs are drawn as two spaces, so the cursor column matches what is on screen. */
const untab = (lines) => lines.map((line) => line.replace(/\t/g, '  '));

async function openFile(path) {
  state.playing = false;
  showMessage(`Reading the history of ${path}…`);
  try {
    const history = await getJson(`/api/history?path=${encodeURIComponent(path)}`);
    history.start = untab(history.start);
    for (const commit of history.commits) for (const hunk of commit.hunks) {
      hunk.removed = untab(hunk.removed);
      hunk.added = untab(hunk.added);
    }
    state.path = path;
    state.timeline = buildTimeline(history);
    state.tokenize = highlighter(path);
    state.t = 0;
    state.shown = -1;
    $('path').textContent = path;
    $('export').disabled = !state.timeline.commits.length;
    state.cut = { truncated: history.truncated, later: history.later ?? 0 };
    renderCommits();
    seek(0);
    showMessage(state.timeline.commits.length ? '' : 'This file has no changes to replay.');
    state.playing = state.timeline.commits.length > 0;
    window.history.replaceState(null, '', `#${encodeURIComponent(path)}`); // `history` here is the file's
  } catch (error) {
    showMessage(error.message);
  }
}

// ---- Commits list ------------------------------------------------------------------------------

function renderCommits() {
  const { commits } = state.timeline;
  const deleted = state.files.find((f) => f.path === state.path)?.deleted;
  // A very long history is shortened: say which part is shown, so nothing looks missing.
  const { truncated, later } = state.cut;
  $('commitCount').textContent = `· ${commits.length}${later ? `, from the very first (${later} later ones not shown)` : truncated ? ` (${truncated} older ones folded into the start)` : ''}`;
  $('commitList').replaceChildren(...commits.map((commit, i) => {
    const button = el('button');
    button.type = 'button';
    button.dataset.index = i;
    const what = el('span', 'what', commit.subject);
    // The last commit of a deleted file is the one that deleted it.
    if (deleted && i === commits.length - 1) what.prepend(el('span', 'badge gone', 'deleted'));
    // Tags (releases) made while this was the current version: three at most, then "+N".
    const tags = commit.tags.slice(0, 3).concat(commit.tags.length > 3 ? [`+${commit.tags.length - 3}`] : []);
    what.prepend(...tags.map((tag) => el('span', 'badge tag', tag)));
    what.append(el('small', '', commit.author));
    const delta = el('span', 'delta');
    delta.append(el('span', 'add', `+${commit.added} `), el('span', 'del', `−${commit.removed}`));
    button.append(el('span', 'when', shortDate(commit.date)), what, delta);
    button.addEventListener('click', () => {
      seek(commit.time);
      state.playing = true;
    });
    const item = el('li');
    item.append(button);
    return item;
  }));
}

function markCommit(index) {
  if (index === state.shown) return;
  state.shown = index;
  for (const button of $('commitList').querySelectorAll('button')) {
    const current = Number(button.dataset.index) === index;
    button.setAttribute('aria-current', String(current));
    if (current) button.scrollIntoView({ block: 'nearest' });
  }
}

// ---- Playback ----------------------------------------------------------------------------------

function seek(t) {
  if (!state.timeline) return;
  state.t = Math.min(Math.max(t, 0), state.timeline.duration);
  const frame = frameAt(state.timeline, state.t);
  state.camera.snap(frame, state.box, gutterWidth(state.box, frame.lines.length));
}

function step(direction) {
  if (!state.timeline?.commits.length) return;
  const { commits } = state.timeline;
  const index = commitAt(state.timeline, state.t);
  // "Previous" first goes back to the start of the current commit, like a music player.
  if (direction < 0 && state.t - commits[index].time > 1) return seek(commits[index].time);
  const target = Math.min(commits.length - 1, Math.max(0, index + direction));
  seek(commits[target].time);
}

function togglePlay() {
  if (!state.timeline) return;
  if (!state.playing && state.t >= state.timeline.duration) seek(0);
  state.playing = !state.playing;
}

function resize() {
  const dpr = window.devicePixelRatio || 1;
  const { clientWidth: width, clientHeight: height } = canvas;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  state.box = layout(width, height);
  if (state.timeline) seek(state.t);
}

let last = performance.now();
function tick(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const { timeline } = state;
  if (timeline && state.box) {
    if (state.playing) {
      state.t += dt * state.speed;
      if (state.t >= timeline.duration) {
        state.t = timeline.duration;
        state.playing = false;
      }
    }
    const frame = frameAt(timeline, state.t);
    state.camera.follow(frame, state.box, gutterWidth(state.box, frame.lines.length), dt);
    drawFrame(ctx, { box: state.box, frame, timeline, t: state.t, camera: state.camera, tokenize: state.tokenize, path: state.path, repo: state.repo });
    $('seek').value = timeline.duration ? Math.round((state.t / timeline.duration) * 1000) : 0;
    $('clock').textContent = `${clock(state.t / state.speed)} / ${clock(timeline.duration / state.speed)}`;
    $('play').textContent = state.playing ? '❚❚' : '▶';
    $('play').setAttribute('aria-label', state.playing ? 'Pause' : 'Play');
    markCommit(frame.index);
  }
  requestAnimationFrame(tick);
}

// ---- GIF export --------------------------------------------------------------------------------

let exporting = null; // { cancelled } while an export runs

function exportRange() {
  const { commits } = state.timeline;
  const from = Number($('from').value);
  const to = Math.max(from, Number($('to').value));
  const start = commits[from].time;
  const end = commits[to].time + commits[to].duration;
  const speed = Number($('exportSpeed').value);
  return { start, end, speed, seconds: (end - start) / speed };
}

function updateEstimate() {
  const { seconds } = exportRange();
  const frames = Math.ceil(seconds * EXPORT_FPS);
  $('estimate').textContent = `≈ ${clock(seconds)} of animation, ${frames} frames.${seconds > 90 ? ' Long GIFs get heavy: try a faster speed or fewer commits.' : ''}`;
}

/**
 * Where the first GIF should end, so it stays light: the whole story if it fits in about a minute,
 * else the first release (tag) if that fits, else the last commit that fits. Any range can still be picked.
 */
function defaultEnd(commits, speed) {
  const fits = (c) => (c.time + c.duration - commits[0].time) / speed <= MAX_GIF_SECONDS;
  if (fits(commits.at(-1))) return commits.length - 1;
  const release = commits.findIndex((c) => c.tags.length);
  if (release >= 0 && fits(commits[release])) return release;
  return Math.max(0, commits.findLastIndex(fits));
}

function openExporter() {
  const { commits } = state.timeline;
  const options = () => commits.map((c, i) => new Option(`#${i + 1} · ${c.subject.slice(0, 50)}${c.tags.length ? ` [${c.tags.at(-1)}]` : ''}`, i));
  $('from').replaceChildren(...options());
  $('to').replaceChildren(...options());
  $('from').value = 0;
  $('to').value = defaultEnd(commits, Number($('exportSpeed').value));
  $('result').hidden = true;
  $('download').hidden = true;
  $('progress').hidden = true;
  $('start').disabled = false;
  updateEstimate();
  state.playing = false;
  $('exporter').showModal();
}

/** Let the browser breathe (update the progress bar, accept clicks) during a long export. */
const breathe = () => new Promise((resolve) => setTimeout(resolve, 0));

async function runExport() {
  const { start, end, speed } = exportRange();
  const width = Number($('exportSize').value);
  const height = Math.round((width * 9) / 16);
  const off = document.createElement('canvas');
  off.width = width;
  off.height = height;
  const octx = off.getContext('2d', { willReadFrequently: true });
  const box = layout(width, height);
  const camera = createCamera();
  const scene = (t, frame) => ({ box, frame, timeline: state.timeline, t, camera, tokenize: state.tokenize, path: state.path, repo: state.repo });
  const render = (t, dt, snap) => {
    const frame = frameAt(state.timeline, t);
    const gutter = gutterWidth(box, frame.lines.length);
    if (snap) camera.snap(frame, box, gutter);
    else camera.follow(frame, box, gutter, dt);
    drawFrame(octx, scene(t, frame));
    return octx.getImageData(0, 0, width, height).data;
  };

  exporting = { cancelled: false };
  $('start').disabled = true;
  $('progress').hidden = false;
  $('progress').value = 0;
  $('result').hidden = true;
  $('download').hidden = true;

  // 1. A palette from a few moments spread over the range.
  const samples = Array.from({ length: 8 }, (_, i) => render(start + ((end - start) * i) / 7, 0, true));
  const gif = createGif(width, height, buildPalette(samples));

  // 2. Every frame, at a fixed rate; the timeline advances `speed / fps` seconds per frame.
  const frames = Math.ceil(((end - start) / speed) * EXPORT_FPS);
  const dt = 1 / EXPORT_FPS;
  for (let i = 0; i <= frames; i++) {
    if (exporting.cancelled) return;
    const t = Math.min(end, start + i * dt * speed);
    gif.addFrame(render(t, dt, i === 0), i === frames ? 2500 : 1000 / EXPORT_FPS); // hold the last frame
    if (i % 6 === 0) {
      $('progress').value = i / frames;
      await breathe();
    }
  }

  const blob = new Blob([gif.finish()], { type: 'image/gif' });
  const url = URL.createObjectURL(blob);
  $('preview').src = url;
  $('download').href = url;
  $('download').download = `rewind-${state.path.split('/').pop().replace(/[^\w.-]/g, '_')}.gif`;
  $('resultInfo').textContent = `${width} × ${height}, ${(blob.size / 1024 / 1024).toFixed(1)} MB. Drop it in a README, a PR or a slide.`;
  $('progress').hidden = true;
  $('result').hidden = false;
  $('download').hidden = false;
  $('start').disabled = false;
  exporting = null;
}

// ---- Wiring ------------------------------------------------------------------------------------

$('pick').addEventListener('click', openPicker);
$('filter').addEventListener('input', renderFiles);
$('showDeleted').addEventListener('change', () => {
  state.showDeleted = $('showDeleted').checked;
  renderFiles();
});
for (const button of document.querySelectorAll('[data-sort]')) {
  button.addEventListener('click', () => {
    state.sort = button.dataset.sort;
    for (const other of document.querySelectorAll('[data-sort]')) other.setAttribute('aria-pressed', String(other === button));
    renderFiles();
  });
}
$('export').addEventListener('click', openExporter);
$('start').addEventListener('click', () => runExport().catch((error) => {
  $('estimate').textContent = error.message;
  $('start').disabled = false;
}));
for (const id of ['from', 'to', 'exportSpeed']) $(id).addEventListener('change', updateEstimate);
$('exporter').addEventListener('close', () => {
  if (exporting) exporting.cancelled = true;
  exporting = null;
});
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => button.closest('dialog').close());

$('play').addEventListener('click', togglePlay);
canvas.addEventListener('click', togglePlay);
$('restart').addEventListener('click', () => seek(0));
$('prev').addEventListener('click', () => step(-1));
$('next').addEventListener('click', () => step(1));
$('seek').addEventListener('input', () => state.timeline && seek((Number($('seek').value) / 1000) * state.timeline.duration));
for (const button of document.querySelectorAll('[data-speed]')) {
  button.addEventListener('click', () => {
    state.speed = Number(button.dataset.speed);
    for (const other of document.querySelectorAll('[data-speed]')) other.setAttribute('aria-pressed', String(other === button));
  });
}

document.addEventListener('keydown', (event) => {
  if (document.querySelector('dialog[open]') || event.target.matches('input, select')) return;
  const actions = {
    ' ': togglePlay,
    ArrowLeft: () => step(-1),
    ArrowRight: () => step(1),
    Home: () => seek(0),
    f: openPicker,
    e: () => state.timeline?.commits.length && openExporter(),
  };
  const action = actions[event.key];
  if (!action) return;
  event.preventDefault();
  action();
});

new ResizeObserver(resize).observe(canvas);
resize();
requestAnimationFrame(tick);

try {
  const data = await getJson('/api/files');
  state.repo = data.repo;
  state.files = data.files;
  $('deletedToggle').hidden = !data.files.some((f) => f.deleted);
  $('shallowNote').hidden = !data.shallow;
  $('repo').textContent = `${data.repo} /`;
  const fromHash = decodeURIComponent(location.hash.slice(1));
  const initial = [fromHash, data.initial].find((path) => path && data.files.some((f) => f.path === path));
  if (initial) openFile(initial);
  else {
    showMessage('Pick a file to rewind (press F).');
    openPicker();
  }
} catch (error) {
  showMessage(error.message);
}

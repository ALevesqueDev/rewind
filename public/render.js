/**
 * Draws one frame of the replay on a canvas. The same function draws the live player and every
 * frame of the GIF export, so the export looks exactly like what you watched.
 */

export const THEME = {
  bg: '#0c0f16',
  header: '#090b11',
  line: '#1a2030',
  text: '#d7deea',
  muted: '#5d6880',
  gutter: '#3a4458',
  accent: '#2dd4bf',
  cursor: '#fbbf24',
  tag: '#fbbf24',
  remove: '244, 63, 94',
  token: { plain: '#d7deea', comment: '#5f6c86', string: '#a7e3a0', number: '#ffb46b', keyword: '#c4a6ff', function: '#7cc4ff', type: '#ffd37a' },
};
const MONO = "'Cascadia Code', 'JetBrains Mono', 'SF Mono', Menlo, Consolas, 'DejaVu Sans Mono', monospace";
const SANS = "Inter, 'Segoe UI', system-ui, -apple-system, sans-serif";

/** Sizes for a canvas of `width` × `height` CSS pixels. */
export function layout(width, height) {
  const font = Math.round(Math.min(16, Math.max(11, width / 62)));
  const lineHeight = Math.round(font * 1.55);
  const header = Math.round(font * 2.8);
  const footer = Math.round(font * 5);
  return { width, height, font, lineHeight, header, footer, top: header + font * 0.6, bottom: height - footer, charWidth: font * 0.6 };
}

/** A camera that glides after the cursor. Call `follow` every frame; `snap` after a seek. */
export function createCamera() {
  const camera = { x: 0, y: 0 };
  // Like a game camera, it only moves when the cursor leaves a comfortable middle zone. The view
  // stays still while you type, which is calmer to watch and makes the GIF much smaller.
  const targetOf = (frame, box, gutter, current = null) => {
    const view = box.bottom - box.top;
    const maxY = Math.max(0, frame.lines.length * box.lineHeight - view + box.lineHeight * 2);
    const cursorY = frame.cursor.line * box.lineHeight;
    let y = cursorY - view * 0.4;
    if (current && cursorY >= current.y + view * 0.15 && cursorY <= current.y + view * 0.8) y = current.y;
    const codeWidth = box.width - gutter - box.font * 2;
    const cursorX = frame.cursor.col * box.charWidth;
    let x = cursorX - codeWidth * 0.8;
    if (current && cursorX >= current.x && cursorX <= current.x + codeWidth * 0.9) x = current.x;
    return { x: Math.max(0, x), y: Math.min(maxY, Math.max(0, y)) };
  };
  camera.follow = (frame, box, gutter, dt) => {
    camera.goal = targetOf(frame, box, gutter, camera.goal ?? camera);
    // A jump farther than one screen is a cut, like in a film: sliding past hundreds of lines is
    // only a blur, and every sliding frame is a full new picture in the GIF.
    if (Math.abs(camera.goal.y - camera.y) > box.bottom - box.top) return Object.assign(camera, camera.goal);
    const k = 1 - Math.exp(-dt * 7);
    camera.x += (camera.goal.x - camera.x) * k;
    camera.y += (camera.goal.y - camera.y) * k;
    // Settle exactly on the goal, so a resting view produces identical frames.
    if (Math.abs(camera.goal.x - camera.x) < 0.5) camera.x = camera.goal.x;
    if (Math.abs(camera.goal.y - camera.y) < 0.5) camera.y = camera.goal.y;
  };
  camera.snap = (frame, box, gutter) => {
    camera.goal = targetOf(frame, box, gutter);
    Object.assign(camera, camera.goal);
  };
  return camera;
}

/** Width of the line-number gutter for a file of `count` lines. */
export const gutterWidth = (box, count) => box.charWidth * (String(Math.max(count, 99)).length + 2) + box.font;

/**
 * @param {CanvasRenderingContext2D} ctx - already scaled to CSS pixels
 * @param {object} scene - { box, frame, timeline, t, camera, tokenize, path, repo }
 */
export function drawFrame(ctx, { box, frame, timeline, t, camera: view, tokenize, path, repo }) {
  const { width, height, font, lineHeight, top, bottom, charWidth } = box;
  // Whole pixels: text drawn at fractional positions shimmers as it moves.
  const camera = { x: Math.round(view.x), y: Math.round(view.y) };
  const gutter = gutterWidth(box, frame.lines.length);
  ctx.fillStyle = THEME.bg;
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = 'middle';

  // Code. Only the visible lines are drawn, so a 10,000-line file costs the same as a short one.
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, top - lineHeight * 0.5, width, bottom - top + lineHeight * 0.5);
  ctx.clip();
  ctx.font = `${font}px ${MONO}`;
  const first = Math.max(0, Math.floor(camera.y / lineHeight) - 1);
  const last = Math.min(frame.lines.length, Math.ceil((camera.y + bottom - top) / lineHeight) + 1);
  for (let i = first; i < last; i++) {
    const line = frame.lines[i];
    const y = top + i * lineHeight - camera.y;
    if (line.kind === 'removing') {
      ctx.fillStyle = `rgba(${THEME.remove}, ${0.12 + 0.3 * frame.fade})`;
      ctx.fillRect(0, y, width, lineHeight);
      ctx.fillStyle = `rgb(${THEME.remove})`;
      ctx.fillRect(0, y, 3, lineHeight);
    } else if (line.kind !== 'same') {
      ctx.fillStyle = line.kind === 'typing' ? 'rgba(45, 212, 191, 0.10)' : 'rgba(45, 212, 191, 0.05)';
      ctx.fillRect(0, y, width, lineHeight);
      ctx.fillStyle = THEME.accent;
      ctx.fillRect(0, y, 3, lineHeight);
    }
    ctx.textAlign = 'right';
    ctx.fillStyle = i === frame.cursor.line ? THEME.text : THEME.gutter;
    ctx.fillText(String(i + 1), gutter - font, y + lineHeight / 2);
  }
  // Code text is clipped to the right of the gutter, so a scrolled long line never covers the numbers.
  ctx.beginPath();
  ctx.rect(gutter - 2, 0, width, box.height);
  ctx.clip();
  ctx.textAlign = 'left';
  for (let i = first; i < last; i++) {
    const line = frame.lines[i];
    const y = top + i * lineHeight - camera.y;
    let x = gutter - camera.x;
    for (const token of tokenize(line.text)) {
      const w = token.text.length * charWidth;
      if (x + w > gutter - 2 && x < width) {
        ctx.fillStyle = line.kind === 'removing' ? `rgba(${THEME.remove}, 0.9)` : THEME.token[token.type];
        ctx.fillText(token.text, x, y + lineHeight / 2);
      }
      x += w;
    }
  }
  // The cursor blinks while the commit holds still, and stays solid while typing.
  if (!frame.done || (t * 2) % 1 < 0.6) {
    const x = gutter + frame.cursor.col * charWidth - camera.x;
    const y = top + frame.cursor.line * lineHeight - camera.y;
    ctx.fillStyle = THEME.cursor;
    ctx.fillRect(Math.max(gutter, x), y + 2, Math.max(2, font / 7), lineHeight - 4);
  }
  ctx.restore();

  // Soft fade at the top and bottom of the code.
  for (const [y, from, to] of [[top - lineHeight * 0.5, 1, 0], [bottom - lineHeight * 1.5, 0, 1]]) {
    const gradient = ctx.createLinearGradient(0, y, 0, y + lineHeight * 1.5);
    gradient.addColorStop(0, `rgba(12, 15, 22, ${from})`);
    gradient.addColorStop(1, `rgba(12, 15, 22, ${to})`);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, y, width, lineHeight * 1.5);
  }

  drawHeader(ctx, box, { path, repo, index: frame.index, count: timeline.commits.length });
  drawCaption(ctx, box, timeline.commits[frame.index], timeline, t);
}

function drawHeader(ctx, box, { path, repo, index, count }) {
  const { width, header, font } = box;
  ctx.fillStyle = THEME.header;
  ctx.fillRect(0, 0, width, header);
  ctx.fillStyle = THEME.line;
  ctx.fillRect(0, header - 1, width, 1);
  // The logo: two "rewind" triangles.
  const s = font * 0.55;
  const cy = header / 2;
  ctx.fillStyle = THEME.accent;
  for (const x of [font + s, font + s * 2.1]) {
    ctx.beginPath();
    ctx.moveTo(x - s, cy);
    ctx.lineTo(x, cy - s * 0.8);
    ctx.lineTo(x, cy + s * 0.8);
    ctx.fill();
  }
  ctx.textAlign = 'left';
  ctx.font = `600 ${font}px ${SANS}`;
  let x = font + s * 3;
  ctx.fillStyle = THEME.muted;
  const prefix = `${repo} / `;
  ctx.fillText(prefix, x, cy);
  x += ctx.measureText(prefix).width;
  ctx.fillStyle = THEME.text;
  ctx.fillText(fit(ctx, path, width - x - font * 9), x, cy);
  ctx.textAlign = 'right';
  ctx.font = `${font * 0.85}px ${SANS}`;
  ctx.fillStyle = THEME.muted;
  ctx.fillText(count ? `commit ${index + 1} / ${count}` : 'no history', width - font, cy);
}

function drawCaption(ctx, box, commit, timeline, t) {
  const { width, height, footer, font, bottom } = box;
  ctx.fillStyle = THEME.header;
  ctx.fillRect(0, bottom, width, footer);
  ctx.fillStyle = THEME.line;
  ctx.fillRect(0, bottom, width, 1);
  if (commit) {
    // Author badge: initials on a color picked from the name, the same for every commit of that person.
    const r = font * 1.25;
    const cx = font + r;
    const cy = bottom + footer * 0.45;
    ctx.fillStyle = `hsl(${hue(commit.author)}, 65%, 58%)`;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0c0f16';
    ctx.textAlign = 'center';
    ctx.font = `700 ${font * 0.85}px ${SANS}`;
    ctx.fillText(initials(commit.author), cx, cy + 1);

    const x = cx + r + font;
    const stats = `+${commit.added}  −${commit.removed}`;
    ctx.font = `600 ${font * 0.9}px ${MONO}`;
    const statsWidth = ctx.measureText(stats).width;
    ctx.textAlign = 'left';
    ctx.font = `600 ${font * 1.05}px ${SANS}`;
    ctx.fillStyle = THEME.text;
    ctx.fillText(fit(ctx, commit.subject, width - x - statsWidth - font * 2.5), x, cy - font * 0.6);
    // A tagged version (a release) gets an amber badge at the end of the second line.
    const tags = commit.tags ?? [];
    const label = tags.slice(0, 2).join(' · ') + (tags.length > 2 ? ` +${tags.length - 2}` : '');
    let badge = 0;
    if (label) {
      ctx.font = `700 ${font * 0.75}px ${SANS}`;
      badge = ctx.measureText(label).width + font * 1.2;
      const bx = width - font - badge;
      const by = cy + font * 0.75;
      ctx.strokeStyle = THEME.tag;
      ctx.beginPath();
      ctx.roundRect(bx, by - font * 0.62, badge, font * 1.24, font * 0.62);
      ctx.stroke();
      ctx.fillStyle = THEME.tag;
      ctx.fillText(label, bx + font * 0.6, by + 1);
    }
    ctx.font = `${font * 0.82}px ${SANS}`;
    ctx.fillStyle = THEME.muted;
    const date = new Date(commit.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    ctx.fillText(fit(ctx, `${commit.author} · ${date} · ${commit.hash.slice(0, 7)}`, width - x - font * 2 - badge), x, cy + font * 0.75);
    ctx.textAlign = 'right';
    ctx.font = `600 ${font * 0.9}px ${MONO}`;
    ctx.fillStyle = THEME.accent;
    ctx.fillText(`+${commit.added}`, width - font - ctx.measureText(`  −${commit.removed}`).width, cy - font * 0.6);
    ctx.fillStyle = `rgb(${THEME.remove})`;
    ctx.fillText(`  −${commit.removed}`, width - font, cy - font * 0.6);
  }
  // Progress bar with a tick at every commit.
  const barY = height - 3;
  ctx.fillStyle = THEME.line;
  ctx.fillRect(0, barY, width, 3);
  if (timeline.duration > 0) {
    ctx.fillStyle = THEME.accent;
    ctx.fillRect(0, barY, (width * Math.min(t, timeline.duration)) / timeline.duration, 3);
    if (timeline.commits.length <= width / 4) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
      for (const c of timeline.commits) ctx.fillRect((width * c.time) / timeline.duration, barY - 2, 1, 5);
    }
    // Tagged versions stand out on the bar: you can see where the milestones are before playing.
    ctx.fillStyle = THEME.tag;
    for (const c of timeline.commits) if (c.tags?.length) ctx.fillRect((width * c.time) / timeline.duration - 1, barY - 7, 3, 10);
  }
}

/** Shorten `text` with an ellipsis so it fits in `max` pixels with the current font. */
function fit(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid) + '…').width <= max) low = mid;
    else high = mid - 1;
  }
  return text.slice(0, low) + '…';
}

const initials = (name) => name.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
const hue = (name) => [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

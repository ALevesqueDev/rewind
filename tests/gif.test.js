import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPalette, createGif } from '../public/gif.js';

/** A minimal GIF decoder (written from the specification) to check the encoder round-trips. */
function decode(bytes) {
  let p = 0;
  const u8 = () => bytes[p++];
  const u16 = () => bytes[p++] | (bytes[p++] << 8);
  assert.equal(String.fromCharCode(...bytes.slice(0, 6)), 'GIF89a');
  p = 6;
  const width = u16();
  const height = u16();
  const flags = u8();
  p += 2;
  const palette = bytes.slice(p, p + 3 * (2 << (flags & 7)));
  p += palette.length;
  const canvas = new Uint8Array(width * height);
  const frames = [];
  let delay = 0;
  let transparent = -1;
  for (;;) {
    const type = u8();
    if (type === 0x3b) break;
    if (type === 0x21) {
      const label = u8();
      if (label === 0xf9) {
        p++; // block size
        const packed = u8();
        delay = u16();
        transparent = packed & 1 ? u8() : (u8(), -1);
        p++; // terminator
      } else {
        for (let size = u8(); size; size = u8()) p += size;
      }
      continue;
    }
    assert.equal(type, 0x2c);
    const x = u16();
    const y = u16();
    const w = u16();
    const h = u16();
    p++; // packed
    const min = u8();
    const data = [];
    for (let size = u8(); size; size = u8()) for (let i = 0; i < size; i++) data.push(u8());
    const pixels = lzwDecode(data, min, w * h);
    for (let i = 0; i < w * h; i++) {
      if (pixels[i] !== transparent) canvas[(y + Math.floor(i / w)) * width + x + (i % w)] = pixels[i];
    }
    frames.push({ delay, indices: canvas.slice() });
  }
  return { width, height, palette, frames };
}

function lzwDecode(data, min, count) {
  const clear = 1 << min;
  const end = clear + 1;
  let size = min + 1;
  let table = [];
  const resetTable = () => {
    table = Array.from({ length: clear }, (_, i) => [i]);
    table.push([], []);
    size = min + 1;
  };
  resetTable();
  const out = [];
  let bitPos = 0;
  let previous = null;
  const read = () => {
    let code = 0;
    for (let i = 0; i < size; i++) {
      const bit = (data[(bitPos + i) >> 3] >> ((bitPos + i) & 7)) & 1;
      code |= bit << i;
    }
    bitPos += size;
    return code;
  };
  while (bitPos < data.length * 8) {
    const code = read();
    if (code === clear) {
      resetTable();
      previous = null;
      continue;
    }
    if (code === end) break;
    let entry;
    if (code < table.length) entry = table[code];
    else entry = [...previous, previous[0]]; // the "KwKwK" case
    out.push(...entry);
    if (previous) table.push([...previous, entry[0]]);
    previous = entry;
    if (table.length === 1 << size && size < 12) size++;
  }
  assert.equal(out.length, count);
  return out;
}

/** An RGBA image filled by `color(x, y)` → [r, g, b]. */
function image(width, height, color) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = color(x, y);
      data.set([r, g, b, 255], (y * width + x) * 4);
    }
  }
  return data;
}

test('gif: frames decode back to the exact same pictures', () => {
  const width = 61;
  const height = 37;
  const colors = [[12, 15, 22], [45, 212, 191], [251, 191, 36], [244, 63, 94], [215, 222, 234]];
  const frames = [
    image(width, height, () => colors[0]),
    image(width, height, (x, y) => (x > 10 && x < 20 && y > 5 && y < 9 ? colors[1] : colors[0])),
    image(width, height, (x, y) => colors[(x * 7 + y * 3) % 5]), // busy frame: exercises the whole LZW table
  ];
  const palette = buildPalette(frames);
  const gif = createGif(width, height, palette);
  for (const frame of frames) gif.addFrame(frame, 100);
  const decoded = decode(gif.finish());
  assert.equal(decoded.frames.length, 3);
  decoded.frames.forEach((frame, n) => {
    for (let i = 0; i < width * height; i++) {
      const expected = frames[n].slice(i * 4, i * 4 + 3);
      const actual = decoded.palette.slice(frame.indices[i] * 3, frame.indices[i] * 3 + 3);
      assert.deepEqual([...actual], [...expected], `frame ${n}, pixel ${i}`);
    }
    assert.equal(frame.delay, 10);
  });
});

test('gif: identical frames are merged into one longer frame', () => {
  const still = image(8, 8, () => [10, 20, 30]);
  const gif = createGif(8, 8, buildPalette([still]));
  gif.addFrame(still, 100);
  gif.addFrame(still, 100);
  gif.addFrame(still, 150);
  const decoded = decode(gif.finish());
  assert.equal(decoded.frames.length, 1);
  assert.equal(decoded.frames[0].delay, 35);
});

test('gif: a large noisy frame survives dictionary resets', () => {
  const width = 300;
  const height = 200;
  let seed = 3;
  const noise = () => ((seed = (seed * 16807) % 2147483647) % 6) * 40;
  const frame = image(width, height, () => [noise(), noise(), noise()]);
  const palette = buildPalette([frame]);
  const gif = createGif(width, height, palette);
  gif.addFrame(frame, 70);
  const decoded = decode(gif.finish());
  for (let i = 0; i < width * height; i += 97) {
    const actual = decoded.palette.slice(decoded.frames[0].indices[i] * 3, decoded.frames[0].indices[i] * 3 + 3);
    assert.deepEqual([...actual], [...frame.slice(i * 4, i * 4 + 3)]);
  }
});

/**
 * A small animated-GIF encoder with no dependencies.
 *
 * - One shared palette of 255 colors, picked from the most frequent colors of sample frames
 *   (a code editor uses few colors, so this looks crisp). Index 255 is "transparent".
 * - Each frame only stores the rectangle that changed, and inside it the pixels that did not
 *   change are transparent: typing one character costs a few bytes, not a whole image.
 * - Identical consecutive frames are merged into one longer frame.
 * - Pixels are compressed with LZW, the algorithm the GIF format requires.
 */

const TRANSPARENT = 255;

/**
 * Pick up to 255 colors from sample frames (RGBA pixel arrays).
 * @returns {Uint8Array} 256 × RGB
 */
export function buildPalette(samples) {
  // Count colors with 5 bits per channel (32,768 buckets), remembering their exact average.
  const count = new Uint32Array(32768);
  const sum = new Float64Array(32768 * 3);
  for (const data of samples) {
    for (let i = 0; i < data.length; i += 4) {
      const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
      count[key]++;
      sum[key * 3] += data[i];
      sum[key * 3 + 1] += data[i + 1];
      sum[key * 3 + 2] += data[i + 2];
    }
  }
  const keys = [];
  for (let key = 0; key < 32768; key++) if (count[key]) keys.push(key);
  keys.sort((a, b) => count[b] - count[a]);
  const palette = new Uint8Array(768);
  keys.slice(0, 255).forEach((key, i) => {
    for (let c = 0; c < 3; c++) palette[i * 3 + c] = Math.round(sum[key * 3 + c] / count[key]);
  });
  return palette;
}

/** Growable byte buffer. */
class Bytes {
  constructor() {
    this.data = new Uint8Array(1 << 20);
    this.length = 0;
  }
  byte(value) {
    if (this.length === this.data.length) {
      const bigger = new Uint8Array(this.data.length * 2);
      bigger.set(this.data);
      this.data = bigger;
    }
    this.data[this.length++] = value;
  }
  word(value) {
    this.byte(value & 255);
    this.byte((value >> 8) & 255);
  }
  bytes(list) {
    for (const value of list) this.byte(value);
  }
  result() {
    return this.data.slice(0, this.length);
  }
}

/**
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} palette - from buildPalette
 * @returns {{ addFrame(rgba: Uint8ClampedArray, ms: number): void, finish(): Uint8Array }}
 */
export function createGif(width, height, palette) {
  const out = new Bytes();
  out.bytes([...'GIF89a'].map((c) => c.charCodeAt(0)));
  out.word(width);
  out.word(height);
  out.bytes([0xf7, 0, 0]); // global palette of 256 colors, no background, square pixels
  out.bytes(palette);
  // "Loop forever" extension.
  out.bytes([0x21, 0xff, 11, ...[...'NETSCAPE2.0'].map((c) => c.charCodeAt(0)), 3, 1, 0, 0, 0]);

  const nearest = new Int16Array(32768).fill(-1); // cache: 5-bit color → palette index
  const lzw = createLzw();
  let previous = null;
  let pending = null;
  let clock = 0; // ms since the start

  const indexOf = (r, g, b) => {
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    if (nearest[key] >= 0) return nearest[key];
    let best = 0;
    let bestDistance = Infinity;
    for (let i = 0; i < 255; i++) {
      const dr = palette[i * 3] - r;
      const dg = palette[i * 3 + 1] - g;
      const db = palette[i * 3 + 2] - b;
      const distance = 2 * dr * dr + 4 * dg * dg + 3 * db * db; // the eye is most sensitive to green
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i;
      }
    }
    nearest[key] = best;
    return best;
  };

  const write = (frame) => {
    // Delays are in hundredths of a second; rounding the running clock keeps the total exact.
    const delay = Math.max(2, Math.round(frame.end / 10) - Math.round(frame.start / 10));
    out.bytes([0x21, 0xf9, 4, 0x05]); // keep the previous frame below, index 255 is transparent
    out.word(delay);
    out.bytes([TRANSPARENT, 0]);
    out.byte(0x2c);
    out.word(frame.x);
    out.word(frame.y);
    out.word(frame.w);
    out.word(frame.h);
    out.bytes([0, 8]); // no local palette; LZW starts with 8-bit codes
    lzw(frame.pixels, out);
  };

  return {
    addFrame(rgba, ms) {
      const indices = new Uint8Array(width * height);
      for (let p = 0, i = 0; p < indices.length; p++, i += 4) indices[p] = indexOf(rgba[i], rgba[i + 1], rgba[i + 2]);
      const start = clock;
      clock += ms;
      // Rectangle that changed since the previous frame.
      let x0 = 0;
      let y0 = 0;
      let x1 = width - 1;
      let y1 = height - 1;
      if (previous) {
        x0 = width;
        y0 = height;
        x1 = -1;
        y1 = -1;
        for (let y = 0; y < height; y++) {
          for (let x = 0, p = y * width; x < width; x++, p++) {
            if (indices[p] !== previous[p]) {
              if (x < x0) x0 = x;
              if (x > x1) x1 = x;
              if (y < y0) y0 = y;
              y1 = y;
            }
          }
        }
        if (x1 < 0) {
          pending.end = clock; // nothing changed: show the previous frame longer
          return;
        }
      }
      const w = x1 - x0 + 1;
      const h = y1 - y0 + 1;
      const pixels = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const p = (y + y0) * width + x + x0;
          pixels[y * w + x] = previous && indices[p] === previous[p] ? TRANSPARENT : indices[p];
        }
      }
      if (pending) write(pending);
      pending = { x: x0, y: y0, w, h, pixels, start, end: clock };
      previous = indices;
    },
    finish() {
      if (pending) write(pending);
      out.byte(0x3b);
      return out.result();
    },
  };
}

/**
 * LZW compression as the GIF format defines it (variable code size from 9 to 12 bits).
 * The dictionary is a flat table indexed by (prefix code × 256 + next pixel); a "generation"
 * number marks which entries are valid, so clearing it does not rewrite 4 MB of memory.
 */
function createLzw() {
  const codes = new Int16Array(4096 * 256);
  const stamps = new Uint16Array(4096 * 256);
  let generation = 0;

  return (pixels, out) => {
    const clear = 256;
    const end = 257;
    let size = 9;
    let next = 258;
    const reset = () => {
      generation++;
      if (generation === 65536) {
        stamps.fill(0);
        generation = 1;
      }
      size = 9;
      next = 258;
    };

    // Bits are packed least-significant first into blocks of at most 255 bytes.
    const block = [];
    let bits = 0;
    let bitCount = 0;
    const emit = (code) => {
      bits |= code << bitCount;
      bitCount += size;
      while (bitCount >= 8) {
        block.push(bits & 255);
        bits >>>= 8;
        bitCount -= 8;
      }
    };

    reset();
    emit(clear);
    let prefix = pixels[0];
    for (let i = 1; i < pixels.length; i++) {
      const pixel = pixels[i];
      const key = prefix * 256 + pixel;
      if (stamps[key] === generation) {
        prefix = codes[key];
        continue;
      }
      emit(prefix);
      if (next === 4096) {
        emit(clear);
        reset();
      } else {
        if (next >= 1 << size) size++;
        codes[key] = next++;
        stamps[key] = generation;
      }
      prefix = pixel;
    }
    emit(prefix);
    emit(end);
    if (bitCount > 0) block.push(bits & 255);

    for (let i = 0; i < block.length; i += 255) {
      const chunk = block.slice(i, i + 255);
      out.byte(chunk.length);
      out.bytes(chunk);
    }
    out.byte(0);
  };
}

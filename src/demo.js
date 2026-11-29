/**
 * `rewind --demo`: builds a throwaway repository where a small shopping-cart module grows over
 * seven commits (feature, bug fix, refactor...). Try rewind anywhere, and record screenshots
 * that show no real code.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const DEMO_FILE = 'src/cart.js';

const ADA = 'Ada Lovelace';
const GRACE = 'Grace Hopper';
const RELEASE_AFTER = 4; // v1.0.0 is tagged on the fifth commit

const STEPS = [
  [ADA, '2026-03-02T09:14:00Z', 'feat: cart with items and a total', `export function createCart() {
  const items = [];

  return {
    add(name, price) {
      items.push({ name, price });
    },
    total() {
      return items.reduce((sum, item) => sum + item.price, 0);
    },
  };
}
`],
  [ADA, '2026-03-03T14:40:00Z', 'feat: quantities', `export function createCart() {
  const items = [];

  return {
    add(name, price, quantity = 1) {
      items.push({ name, price, quantity });
    },
    total() {
      return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    },
  };
}
`],
  [GRACE, '2026-03-05T10:02:00Z', 'feat: sales tax', `const TAX_RATE = 0.15;

export function createCart() {
  const items = [];

  return {
    add(name, price, quantity = 1) {
      items.push({ name, price, quantity });
    },
    subtotal() {
      return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    },
    total() {
      return this.subtotal() * (1 + TAX_RATE);
    },
  };
}
`],
  [GRACE, '2026-03-05T16:31:00Z', 'feat: discount codes', `const TAX_RATE = 0.15;
const CODES = { WELCOME10: 0.1, SPRING25: 0.25 };

export function createCart() {
  const items = [];
  let discount = 0;

  return {
    add(name, price, quantity = 1) {
      items.push({ name, price, quantity });
    },
    apply(code) {
      discount = CODES[code];
    },
    subtotal() {
      return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    },
    total() {
      return this.subtotal() * (1 - discount) * (1 + TAX_RATE);
    },
  };
}
`],
  [ADA, '2026-03-06T08:47:00Z', 'fix: unknown discount code made the total NaN', `const TAX_RATE = 0.15;
const CODES = { WELCOME10: 0.1, SPRING25: 0.25 };

export function createCart() {
  const items = [];
  let discount = 0;

  return {
    add(name, price, quantity = 1) {
      items.push({ name, price, quantity });
    },
    apply(code) {
      if (!(code in CODES)) throw new Error(\`Unknown code: \${code}\`);
      discount = CODES[code];
    },
    subtotal() {
      return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    },
    total() {
      return this.subtotal() * (1 - discount) * (1 + TAX_RATE);
    },
  };
}
`],
  [GRACE, '2026-03-09T11:20:00Z', 'refactor: money in cents, no more floating-point surprises', `const TAX_RATE = 0.15;
const CODES = { WELCOME10: 0.1, SPRING25: 0.25 };

/** Prices are stored in cents: 0.1 + 0.2 !== 0.3, but 10 + 20 === 30. */
const toCents = (dollars) => Math.round(dollars * 100);

export function createCart() {
  const items = [];
  let discount = 0;

  return {
    add(name, price, quantity = 1) {
      items.push({ name, cents: toCents(price), quantity });
    },
    apply(code) {
      if (!(code in CODES)) throw new Error(\`Unknown code: \${code}\`);
      discount = CODES[code];
    },
    subtotal() {
      return items.reduce((sum, item) => sum + item.cents * item.quantity, 0) / 100;
    },
    total() {
      const cents = this.subtotal() * 100 * (1 - discount) * (1 + TAX_RATE);
      return Math.round(cents) / 100;
    },
  };
}
`],
  [ADA, '2026-03-10T15:05:00Z', 'feat: remove items', `const TAX_RATE = 0.15;
const CODES = { WELCOME10: 0.1, SPRING25: 0.25 };

/** Prices are stored in cents: 0.1 + 0.2 !== 0.3, but 10 + 20 === 30. */
const toCents = (dollars) => Math.round(dollars * 100);

export function createCart() {
  let items = [];
  let discount = 0;

  return {
    add(name, price, quantity = 1) {
      items.push({ name, cents: toCents(price), quantity });
    },
    remove(name) {
      items = items.filter((item) => item.name !== name);
    },
    apply(code) {
      if (!(code in CODES)) throw new Error(\`Unknown code: \${code}\`);
      discount = CODES[code];
    },
    subtotal() {
      return items.reduce((sum, item) => sum + item.cents * item.quantity, 0) / 100;
    },
    total() {
      const cents = this.subtotal() * 100 * (1 - discount) * (1 + TAX_RATE);
      return Math.round(cents) / 100;
    },
  };
}
`],
];

/** Create the demo repository in a new temporary folder and return its path. */
export async function createDemoRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-demo-'));
  const git = (args, env = {}) => run('git', ['-C', dir, ...args], { env: { ...process.env, ...env }, windowsHide: true });
  await git(['init', '-q']);
  mkdirSync(join(dir, 'src'));
  for (const [i, [author, date, message, content]] of STEPS.entries()) {
    writeFileSync(join(dir, DEMO_FILE), content);
    await git(['add', DEMO_FILE]);
    const who = ['-c', `user.name=${author}`, '-c', `user.email=${author.split(' ')[0].toLowerCase()}@example.com`];
    const when = { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    await git([...who, 'commit', '-q', '-m', message], when);
    // The first release, once the discount bug is fixed: a milestone on the timeline.
    if (i === RELEASE_AFTER) await git([...who, 'tag', '-a', 'v1.0.0', '-m', 'First release'], when);
  }
  return dir;
}

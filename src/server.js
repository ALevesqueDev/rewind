/**
 * Local web server for the player. Listens on 127.0.0.1 only: your code never leaves the machine.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { basename, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileHistory, isShallow, listFiles } from './git.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

/**
 * @param {string} repo - repository root
 * @param {{ initial?: string, fromStart?: boolean, name?: string }} options - file to open first (with --first,
 *   its first commits when the history is very long), name shown in the header
 */
export function createApp(repo, { initial = null, fromStart = false, name = basename(repo) } = {}) {
  let hosts = new Set();
  const cache = new Map(); // path → history, so switching back to a file is instant
  let known = new Set(); // every path git has known, from the last listing
  const files = async () => {
    const list = await listFiles(repo);
    known = new Set(list.map((f) => f.path));
    return list;
  };
  const json = (res, code, body) => res.writeHead(code, { ...HEADERS, 'Content-Type': 'application/json' }).end(JSON.stringify(body));

  const server = createServer(async (req, res) => {
    // Only answer requests addressed to this machine (DNS rebinding protection).
    if (!hosts.has(req.headers.host)) return json(res, 421, { error: 'Unexpected host' });
    if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/api/files') return json(res, 200, { repo: name, initial, shallow: await isShallow(repo), files: await files() });
      if (url.pathname === '/api/history') {
        const path = url.searchParams.get('path') ?? '';
        // Only files from git's own list (tracked or deleted) can be replayed: any other path is
        // refused before it reaches git. The list is read again once, for a file committed since.
        if (!known.has(path)) await files();
        if (!known.has(path)) return json(res, 404, { error: `${path} is not a file of this repository` });
        // The file opened with --first keeps the beginning of a very long history.
        if (!cache.has(path)) cache.set(path, await fileHistory(repo, path, { fromStart: fromStart && path === initial }));
        return json(res, 200, cache.get(path));
      }
      const file = normalize(join(PUBLIC, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
      if (!file.startsWith(PUBLIC.replace(/[\\/]$/, '') + sep)) return json(res, 403, { error: 'Forbidden' });
      const body = await readFile(file).catch(() => null);
      if (!body) return json(res, 404, { error: 'Not found' });
      return res.writeHead(200, { ...HEADERS, 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch (error) {
      return json(res, 500, { error: error.message });
    }
  });

  /** Listen on the first free port from `port` upwards; returns the port in use. */
  const listen = (port, attempts = 10) => new Promise((resolve, reject) => {
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE' && attempts > 1) resolve(listen(port + 1, attempts - 1));
      else reject(error);
    });
    server.listen(port, '127.0.0.1', () => {
      hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
      resolve(port);
    });
  });

  return { server, listen };
}

// Static server for the clone with the MIME types the WebGL/Rive runtime needs.
// Usage: node tools/serve.mjs [root] [port] [--host 0.0.0.0]
import { createServer } from 'node:http';
import { open, realpath, stat } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { MIME } from './mime.mjs';

const inside = (base, path) => {
  const rel = relative(base, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
};

const fail = (res, code) => {
  if (res.headersSent) return res.destroy();
  res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(String(code));
};

const serve = async (root, req, res, onMissing) => {
  let url;
  try { url = decodeURIComponent(req.url.split('?')[0]); }
  catch { return fail(res, 400); }
  if (!url.startsWith('/') || url.includes('\0')) return fail(res, 400);

  const candidate = resolve(root, '.' + url.replace(/\\/g, '/'));
  if (!inside(root, candidate)) return fail(res, 403);

  let file;
  try {
    let path = await realpath(candidate);
    if (!inside(root, path)) return fail(res, 403);
    let info = await stat(path);
    if (info.isDirectory()) {
      path = await realpath(join(path, 'index.html'));
      if (!inside(root, path)) return fail(res, 403);
      info = await stat(path);
    }
    if (!info.isFile()) return fail(res, 404);

    if (req.method !== 'HEAD') {
      file = await open(path, 'r');
      info = await file.stat();
      if (!info.isFile()) return fail(res, 404);
    }

    const route = relative(root, candidate).split(sep).join('/');
    const ext = extname(path).toLowerCase();
    const type = MIME[ext] || (!ext && route.startsWith('api/') ? 'application/json' : 'application/octet-stream');
    const { size } = info;
    const headers = {
      'content-type': type, 'content-length': size, 'accept-ranges': 'bytes',
      'access-control-allow-origin': '*', 'cache-control': 'no-cache',
    };

    const m = req.method === 'GET' && req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (m && (m[1] || m[2])) {
      // A suffix range specifies a length, not an end offset.
      const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
      const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      if (start > end || start >= size) {
        res.writeHead(416, { 'content-range': 'bytes */' + size, 'accept-ranges': 'bytes' });
        return res.end();
      }
      headers['content-length'] = end - start + 1;
      headers['content-range'] = 'bytes ' + start + '-' + end + '/' + size;
      res.writeHead(206, headers);
      await pipeline(file.createReadStream({ start, end }), res);
      return;
    }

    res.writeHead(200, headers);
    if (req.method === 'HEAD' || size === 0) return res.end();
    await pipeline(file.createReadStream({ start: 0, end: size - 1 }), res);
  } catch (error) {
    const notFound = ['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code);
    if (notFound && onMissing && req.method === 'GET' && !res.headersSent) {
      await onMissing(req.url).catch(() => {});
      return serve(root, req, res);
    }
    fail(res, notFound ? 404 : ['EACCES', 'EPERM'].includes(error.code) ? 403 : 500);
  } finally {
    await file?.close().catch(() => {});
  }
};

// Keep clone content on loopback unless the operator deliberately opts in.
// onMissing(url) gets one chance to put a missing file on disk before the 404.
export async function startServer({ root = 'clone', port = 4173, host = '127.0.0.1', onMissing } = {}) {
  const base = await realpath(root);
  if (!(await stat(base)).isDirectory()) throw new Error('Static server root must be a directory');
  const server = createServer((req, res) => { void serve(base, req, res, onMissing).catch(() => fail(res, 500)); });
  return new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      done(server);
    });
  });
}

function main() {
  const args = process.argv.slice(2);
  const hostIndex = args.indexOf('--host');
  const host = hostIndex !== -1 ? args[hostIndex + 1] : args.find(x => x.startsWith('--host='))?.slice(7);
  if (hostIndex !== -1 && (!host || host.startsWith('--'))) throw new Error('--host requires a value');
  const pos = args.filter((arg, i) => !arg.startsWith('--') && (hostIndex === -1 || i !== hostIndex + 1));
  const root = pos[0] ?? 'clone';
  return startServer({ root, port: Number(pos[1] ?? 4173), host }).then(server => {
    const { address, family, port } = server.address();
    console.log('serving ' + root + ' → http://' + (family === 'IPv6' ? '[' + address + ']' : address) + ':' + port);
  });
}

const invoked = () => {
  try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); }
  catch { return false; }
};
if (invoked()) {
  await Promise.resolve().then(main).catch(error => {
    console.error('serve: ' + error.message);
    process.exitCode = 1;
  });
}

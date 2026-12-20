import { open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import type { RequestListener, ServerResponse } from 'node:http';
import { basename, resolve, sep } from 'node:path';
import type { Mode } from '../shared/protocol';

const MAX_FILE = 2 * 1024 * 1024;
const assetPath = /^\/assets\/([A-Za-z0-9_]+-[A-Za-z0-9_-]+\.(?:js|css))$/;
const contentTypes: Record<string, string> = {
  js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', html: 'text/html; charset=utf-8',
};
function status(response: ServerResponse, statusCode: number) {
  response.writeHead(statusCode).end();
}

/** Serve only the build entry, worklet and Vite content-hashed scripts/styles. */
export function staticApp(buildDir: string, modes: readonly Mode[], websocketOrigin?: string, ai = false): RequestListener {
  const rawDir = resolve(buildDir);
  return (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
    const socketOrigin = websocketOrigin?.replace(/^http/, 'ws');
    response.setHeader('Content-Security-Policy', [
      "default-src 'none'", "script-src 'self'", "style-src 'self'",
      "connect-src 'self'" + (socketOrigin ? ' ' + socketOrigin : ''),
      'media-src blob:', "worker-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    ].join('; '));
    if (request.method !== 'GET' && request.method !== 'HEAD') { status(response, 405); return; }
    const path = request.url?.split('?', 1)[0] ?? '';
    if (path === '/suno-modes.json') {
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      response.end(request.method === 'HEAD' ? undefined : JSON.stringify(ai ? { modes, ai } : { modes }));
      return;
    }
    const asset = assetPath.exec(path)?.[1];
    const file = path === '/' || path === '/index.html' ? 'index.html'
      : path === '/mic-worklet.js' ? 'mic-worklet.js' : asset && 'assets/' + asset;
    if (!file) { status(response, 404); return; }
    void (async () => {
      try {
        const root = await realpath(rawDir);
        // Refuse symlinks, even ones that resolve back inside the tree.
        const requested = resolve(root, file);
        const target = await realpath(requested);
        if (root !== rawDir || target !== requested || !target.startsWith(root + sep)) {
          status(response, 404);
          return;
        }
        const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const info = await handle.stat();
          if (!info.isFile() || info.size > MAX_FILE) { status(response, 404); return; }
          if (response.destroyed) return;
          response.setHeader('Content-Type', contentTypes[basename(file).split('.').at(-1)!]);
          response.setHeader('Content-Length', info.size);
          if (asset) response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          if (request.method === 'HEAD') response.end();
          else {
            const body = Buffer.alloc(info.size);
            const read = await handle.read(body, 0, body.byteLength, 0);
            if (read.bytesRead !== info.size) { response.destroy(); return; }
            response.end(body);
          }
        } finally { await handle.close(); }
      } catch {
        if (!response.destroyed && !response.headersSent) status(response, 404);
      }
    })();
  };
}

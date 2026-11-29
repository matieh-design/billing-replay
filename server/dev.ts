import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import workspace from '../api/workspace.ts';
import blob from '../api/blob.ts';
import assets from '../api/assets.ts';
import type { Handler } from './http.ts';

const output = fileURLToPath(new URL('../dist/', import.meta.url));
const routes: Record<string, Handler> = { '/api/workspace': workspace, '/api/blob': blob, '/api/assets': assets };
const pages: Record<string, string> = {
  '/': 'index.html', '/workspace': 'Open Billing Replay.html', '/guide': 'Quick Start.html', '/evidence': 'evidence.html'
};
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css',
  '.json': 'application/json', '.md': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.txt': 'text/plain'
};

export function createAppServer() {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      let pathname: string;
      try { pathname = decodeURIComponent(url.pathname); }
      catch { res.writeHead(400).end(); return; }
      if (Object.hasOwn(routes, pathname)) { await routes[pathname](req, res); return; }
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, {Allow:'GET, HEAD'}).end(); return; }
      if (pathname.startsWith('/October/') || pathname.startsWith('/October results/')) {
        req.url = '/api/assets?' + new URLSearchParams({path:pathname.slice(1)});
        await assets(req, res);
        return;
      }
      const file = resolve(output, Object.hasOwn(pages, pathname) ? pages[pathname] : '.' + pathname);
      if (!file.startsWith(resolve(output) + sep) || !(await stat(file).catch(() => null))?.isFile()) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, {'Content-Type':mime[extname(file)] || 'application/octet-stream','X-Content-Type-Options':'nosniff'});
      if (req.method === 'HEAD') res.end();
      else createReadStream(file).on('error', () => res.destroy()).pipe(res);
    } catch { if (!res.headersSent) res.writeHead(500); res.end(); }
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const port = Number(process.env.PORT || 3000);
  createAppServer().listen(port, '127.0.0.1', () => console.log('Billing Replay is running at http://127.0.0.1:' + port));
}

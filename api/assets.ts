import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, basename } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { api, HttpError } from '../server/http.ts';
import { database } from '../server/storage.ts';
const chunkSize = 256 * 1024;
const contentTypes: Record<string, string> = {
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.pdf': 'application/pdf',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': 'application/zip'
};

function byteRange(header: string, size: number): [number, number] | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2]) || !size) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end && start < size ? [start, end] : null;
}

export default api(['GET', 'HEAD'], async (req: IncomingMessage, res: ServerResponse) => {
  const params = new URL(req.url || '/', 'https://workspace.invalid').searchParams;
  // Local-file judges can read the published release. The workspace has its own API.
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (params.get('manifest') === '1') {
    const { rows } = await database().query(
      "SELECT path, octet_length(contents) AS size, encode(digest,'hex') AS sha256 FROM billing_replay_assets ORDER BY path"
    );
    res.setHeader('Content-Type', contentTypes['.json']);
    res.statusCode = 200;
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify(rows));
    return;
  }
  const path = params.get('path');
  if (!path || path.length > 1024 || /[\x00-\x1f\\]/.test(path) || path.split('/').some(p => !p || p === '.' || p === '..')) {
    throw new HttpError(400, 'Choose a published file.');
  }
  const db = database();
  const meta = await db.query("SELECT octet_length(contents) AS size, encode(digest,'hex') AS sha256 FROM billing_replay_assets WHERE path=$1", [path]);
  if (!meta.rows.length) throw new HttpError(404, 'This file is not in the published release.');
  const { size, sha256 } = meta.rows[0] as { size: number; sha256: string };
  const etag = '"' + sha256 + '"';
  res.setHeader('ETag', etag);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  if (req.headers['if-none-match']?.split(',').some(value => value.trim() === etag || value.trim() === '*')) {
    res.statusCode = 304;
    res.end();
    return;
  }
  let start = 0, end = size - 1;
  res.statusCode = 200;
  const range = req.headers.range;
  if (range && (!req.headers['if-range'] || req.headers['if-range'] === etag)) {
    const selected = byteRange(range, size);
    if (!selected) {
      res.statusCode = 416;
      res.setHeader('Content-Range', 'bytes */' + size);
      res.end();
      return;
    }
    [start, end] = selected;
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  const extension = extname(path).toLowerCase();
  res.setHeader('Content-Type', contentTypes[extension] || 'application/octet-stream');
  if (['.xlsx', '.zip', '.csv'].includes(extension)) {
    res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(basename(path)).replace(/'/g, '%27'));
  }
  res.setHeader('Content-Length', end - start + 1);
  if (req.method === 'HEAD' || !size) { res.end(); return; }
  async function* bytes() {
    for (let offset = start; offset <= end; offset += chunkSize) {
      const length = Math.min(chunkSize, end - offset + 1);
      const result = await db.query('SELECT substring(contents FROM $2::int FOR $3::int) AS chunk FROM billing_replay_assets WHERE path=$1', [path, offset + 1, length]);
      const chunk: Buffer | undefined = result.rows[0]?.chunk;
      if (!chunk || chunk.length !== length) throw Error('Published file changed during transfer.');
      yield chunk;
    }
  }
  // Never append a JSON error to a partially delivered PDF or workbook.
  try { await pipeline(Readable.from(bytes()), res); }
  catch (error) {
    if (!res.headersSent && !res.destroyed) throw error;
    res.destroy();
  }
});

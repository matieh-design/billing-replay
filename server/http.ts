import type { IncomingMessage, ServerResponse } from 'node:http';

export interface AppRequest extends IncomingMessage { body?: unknown }
export type Handler = (req: AppRequest, res: ServerResponse) => Promise<void>;

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export function json(res: ServerResponse, status: number, value: unknown) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.statusCode = status;
  res.end(JSON.stringify(value));
}
function checkOrigin(req: AppRequest) {
  let origin;
  try { origin = new URL(req.headers.origin || ''); } catch { /* Reject absent or invalid origins. */ }
  const local = origin && ['localhost','127.0.0.1','[::1]'].includes(origin.hostname);
  if (!origin || origin.host !== req.headers.host ||
      (origin.protocol !== 'https:' && !(local && origin.protocol === 'http:'))) {
    throw new HttpError(403, 'Open this action from the workspace.');
  }
}
export function api(methods: string[], handler: Handler): Handler {
  return async function endpoint(req, res) {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      if (!methods.includes(req.method || '')) {
        res.setHeader('Allow', methods.join(', '));
        throw new HttpError(405, 'Method not allowed.');
      }
      if (!['GET','HEAD'].includes(req.method || '')) checkOrigin(req);
      await handler(req,res);
    } catch (error) {
      if (!(error instanceof HttpError)) console.error('Billing Replay request failed', {code:error instanceof Error ? error.name : 'Error'});
      json(res, error instanceof HttpError ? error.status : 500,
        {error:error instanceof HttpError ? error.message : 'Workspace storage is unavailable. Try again.'});
    }
  };
}
export async function bodyBytes(req: AppRequest, limit: number): Promise<Buffer> {
  if (Number(req.headers['content-length']) > limit) throw new HttpError(413, 'This request exceeds the upload limit.');
  // Vercel pre-parses requests. A native Node request exposes the raw stream instead.
  let value;
  try { value = req.body; }
  catch { throw new HttpError(400,'Invalid request body.'); }
  if (value !== undefined) {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
    if (bytes.length > limit) throw new HttpError(413, 'This request exceeds the upload limit.');
    return bytes;
  }
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > limit) throw new HttpError(413, 'This request exceeds the upload limit.');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}
export function media(req: AppRequest, type: string) {
  if ((req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== type) {
    throw new HttpError(415, 'Expected ' + type + '.');
  }
}
export async function readJSON(req: AppRequest, limit: number): Promise<unknown> {
  media(req, 'application/json');
  const bytes = await bodyBytes(req,limit);
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { throw new HttpError(400, 'Invalid JSON body.'); }
}

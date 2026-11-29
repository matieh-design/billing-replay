// The same read-only archive serves the hosted app and locally opened builds.
export function publishedAsset(path: string): string {
  const origin = location.protocol === 'file:' ? 'https://billing-replay.vercel.app' : location.origin;
  const url = new URL('/api/assets', origin);
  url.searchParams.set('path', path);
  return url.href;
}

export interface PublishedBundle {
  files: Record<string, string>;
  hashes: Record<string, string>;
}

export interface PublishedClose {
  month: string;
  revision: 'packaged';
  bundle: PublishedBundle;
  conf: {month: string; cutoff: string};
  label: string;
}

function stringMap(value: unknown): value is Record<string, string> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.values(value).every(item => typeof item === 'string');
}

export class PublishedCloseMissing extends Error {}

export async function readPublishedClose(): Promise<PublishedClose> {
  const res = await fetch(publishedAsset('published/snapshot.json'), {credentials: 'omit'});
  if (res.status === 404) throw new PublishedCloseMissing('No close has been published for this workspace yet.');
  if (!res.ok) throw new Error('The published close could not be loaded. Check your connection and try again.');
  const bundle = await res.json();
  if (!bundle || !stringMap(bundle.files) || !stringMap(bundle.hashes)) {
    throw new Error('The published close is missing its source records.');
  }
  const conf = JSON.parse(bundle.files['verified/run.json']);
  if (!conf || !/^\d{4}-(0[1-9]|1[0-2])$/.test(conf.month) || !Number.isFinite(Date.parse(conf.cutoff))) {
    throw new Error('The published close has an invalid service period or cutoff.');
  }
  return {month: conf.month, revision: 'packaged', bundle, conf, label: 'Initial close snapshot'};
}

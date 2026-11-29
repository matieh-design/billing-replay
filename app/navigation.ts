import { publishedAsset } from './published';

const localPages: Record<string, string> = {
  '/': 'index.html', '/workspace': 'Open Billing Replay.html', '/guide': 'Quick Start.html', '/evidence': 'evidence.html'
};

// The local build can also open directly from disk with a read-only connection to the hosted archive.
export function pageURL(path: string): string {
  return location.protocol === 'file:' ? localPages[path] ?? path : path;
}

if (location.protocol === 'file:') {
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href^="/"]')) {
    const url = new URL(link.getAttribute('href')!, 'https://local.invalid');
    if (url.pathname === '/api/assets' && url.searchParams.has('path')) {
      link.href = publishedAsset(url.searchParams.get('path')!) + url.hash;
    } else if (Object.hasOwn(localPages, url.pathname)) {
      link.href = pageURL(url.pathname) + url.search + url.hash;
    }
  }
}

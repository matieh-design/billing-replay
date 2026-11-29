import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'dist');
const pages = {
  'index.html': 'landing.html',
  'Open Billing Replay.html': 'workspace.html',
  'October close.html': 'published-redirect.html',
  'Quick Start.html': 'guide.html',
  'evidence.html': 'evidence.html'
};

function copyFile(relative, source = relative) {
  const src = resolve(root, source);
  const dest = resolve(output, relative);
  if (!src.startsWith(root) || !dest.startsWith(output + sep) || !lstatSync(src).isFile()) {
    throw Error('Invalid public file: ' + relative);
  }
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest);
}

const assets = new Set();
function copyAsset(file) {
  if (!resolve(root, file).startsWith(join(root, 'app') + sep)) throw Error('Unexpected app asset: ' + file);
  if (assets.has(file)) return;
  assets.add(file);
  copyFile(file);
  if (file.endsWith('.css')) {
    const css = readFileSync(join(root, file), 'utf8');
    for (const [, url] of css.matchAll(/url\(\s*["']?([^\s"')]+)["']?\s*\)/gi)) {
      if (!/^(?:data:|https?:|#)/i.test(url)) copyAsset(join(dirname(file), decodeURIComponent(url)));
    }
  }
}

rmSync(output, { recursive: true, force: true });
for (const [route, template] of Object.entries(pages)) copyFile(route, join('app', 'pages', template));
copyFile('Run instructions.md');
// The contract viewer loads its PDF reader on demand. Static assets come from the pages and styles below.
for (const file of ['app/vendor/pdf-reader.js', 'app/vendor/pdfjs-LICENSE.txt', 'app/vendor/jszip-LICENSE.txt', 'app/assets/source-sans-3-license.txt']) copyAsset(file);
await build({
  absWorkingDir: root,
  entryPoints: {workspace: 'app/workspace.ts', landing: 'app/landing.ts', evidence: 'app/evidence-viewer.ts', navigation: 'app/navigation.ts'},
  outdir: join(output, 'assets'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  legalComments: 'eof'
});

for (const page of Object.keys(pages)) {
  const html = readFileSync(join(output, page), 'utf8');
  for (const match of html.matchAll(/\b(?:href|src)="([^"]+)"/gi)) {
    const link = match[1];
    if (/^(#|https?:|mailto:)/i.test(link)) continue;
    const asset = decodeURIComponent(link.split(/[?#]/, 1)[0]);
    if (['/', '/workspace', '/guide', '/evidence', '/api/assets'].includes(asset)) continue;
    if (asset.startsWith('app/')) copyAsset(asset);
    if (!existsSync(join(output, asset))) throw Error(page + ' references missing ' + asset);
  }
}
console.log('Built the application in dist/. Period data is read from the database at runtime.');

if (process.argv.includes('--vercel')) {
  const target = process.env.VERCEL_ENV;
  if (!target) throw Error('Enable Vercel system environment variables so the build can identify its target.');
  const revision = process.env.BILLING_RELEASE_SHA || process.env.VERCEL_GIT_COMMIT_SHA;
  if ((revision || target === 'production') && !/^[0-9a-f]{40}$/.test(revision || '')) throw Error('A production release requires a verified Git commit SHA.');
  if (target === 'production') execFileSync('npm', ['run', 'db:migrate'], { cwd: root, stdio: 'inherit' });
  if (revision) writeFileSync(join(output, 'release.json'), JSON.stringify({ revision }) + '\n');
}

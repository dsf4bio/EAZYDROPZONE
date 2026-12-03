#!/usr/bin/env node
// Cache busting: stamps ?v=<version> on every /assets URL in the HTML and on
// every relative import between our JS modules, so browsers never mix a new
// page with old scripts.
//
//   node tools/bump-version.mjs            (version = current date-time)
//   node tools/bump-version.mjs 2026-12-01a
//
// Run it before each release, then `node seo/build.mjs` to regenerate pages.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const V = process.argv[2] || new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);

const html = ['dashboard.html', 'seo/landing.template.html', '404.html', 'privacy.html'];
for (const f of html) {
  const p = join(ROOT, f);
  const s = readFileSync(p, 'utf8')
    .replace(/((?:href|src)="\/assets\/[^"?]+\.(?:css|js))(\?v=[^"]*)?"/g, `$1?v=${V}"`);
  writeFileSync(p, s);
}

const jsDir = join(ROOT, 'assets/js');
for (const f of readdirSync(jsDir).filter((x) => x.endsWith('.js'))) {
  const p = join(jsDir, f);
  const s = readFileSync(p, 'utf8')
    .replace(/(from\s+['"])(\.\/[^'"?]+\.js)(\?v=[^'"]*)?(['"])/g, `$1$2?v=${V}$4`)
    .replace(/(import\(\s*['"])(\.\/[^'"?]+\.js)(\?v=[^'"]*)?(['"]\s*\))/g, `$1$2?v=${V}$4`);
  writeFileSync(p, s);
}
console.log('version', V);

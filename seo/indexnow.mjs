#!/usr/bin/env node
// Tells Bing, Yandex, Naver, Seznam and other IndexNow engines that the pages
// changed, so they recrawl them within minutes. Run after each deploy:
//
//   node seo/indexnow.mjs
//
// The key file /3e4d1bd570e495f4e1528cb862b9785c.txt must stay in the site root.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const KEY = '3e4d1bd570e495f4e1528cb862b9785c';
const { site } = JSON.parse(readFileSync(join(ROOT, 'seo/i18n.json'), 'utf8'));
const urlList = [...readFileSync(join(ROOT, 'sitemap.xml'), 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

const res = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ host: new URL(site).host, key: KEY, keyLocation: `${site}/${KEY}.txt`, urlList }),
});
console.log(res.status, res.status === 200 || res.status === 202 ? 'submitted' : await res.text(), urlList.length, 'URLs');

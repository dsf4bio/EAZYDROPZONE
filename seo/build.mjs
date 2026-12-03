#!/usr/bin/env node
// Builds the multilingual landing pages and sitemap.xml from seo/i18n.json.
//
//   node seo/build.mjs
//
// Output (committed, served as static files by Vercel):
//   index.html            English (x-default)
//   <lang>/index.html     one page per language (/it, /es, …)
//   sitemap.xml           every page with hreflang alternates
//
// To change a text: edit seo/i18n.json, run the command, commit.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const data = JSON.parse(readFileSync(join(ROOT, 'seo/i18n.json'), 'utf8'));
const template = readFileSync(join(ROOT, 'seo/landing.template.html'), 'utf8');
const { site, brand, languages, defaultLanguage } = data;
const today = new Date().toISOString().slice(0, 10);

const esc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const urlOf = (lang) => (languages[lang].path === '/' ? `${site}/` : `${site}${languages[lang].path}`);
const codes = Object.keys(languages);

// Small static icons for the feature cards (same set as the app).
const ICONS = [
  '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  '<path d="M20 7H5a2 2 0 0 1 0-4h13v4"/><path d="M3 5v14a2 2 0 0 0 2 2h15V7"/><circle cx="16" cy="14" r="1.2"/>',
  '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/>',
  '<path d="M12 2s5 5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5 0 2 1 3 2 3 0-4 1-6.5 1-8.5Z"/>',
  '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
];
const svg = (p) => `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;

function jsonLd(lang, t) {
  const url = urlOf(lang);
  const graph = [
    {
      '@type': 'Organization',
      '@id': `${site}/#organization`,
      name: brand,
      alternateName: data.alternateNames,
      url: `${site}/`,
      logo: { '@type': 'ImageObject', url: `${site}/icon-512.png`, width: 512, height: 512 },
    },
    {
      '@type': 'WebSite',
      '@id': `${site}/#website`,
      name: brand,
      alternateName: data.alternateNames,
      url: `${site}/`,
      publisher: { '@id': `${site}/#organization` },
      inLanguage: codes.map((c) => languages[c].hreflang),
    },
    {
      '@type': 'WebApplication',
      '@id': `${url}#app`,
      name: brand,
      url,
      description: t.description,
      inLanguage: t.hreflang,
      applicationCategory: 'FinanceApplication',
      applicationSubCategory: 'Crypto airdrop tracker',
      operatingSystem: 'Any (web browser)',
      browserRequirements: 'Requires a browser wallet such as MetaMask or Phantom',
      isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
      featureList: t.features.map(([title]) => title),
      image: `${site}/og-image.png`,
      publisher: { '@id': `${site}/#organization` },
    },
    {
      '@type': 'WebPage',
      '@id': `${url}#webpage`,
      url,
      name: t.title,
      description: t.description,
      inLanguage: t.hreflang,
      isPartOf: { '@id': `${site}/#website` },
      about: { '@id': `${url}#app` },
      primaryImageOfPage: `${site}/og-image.png`,
      dateModified: today,
    },
    {
      '@type': 'FAQPage',
      '@id': `${url}#faq`,
      inLanguage: t.hreflang,
      mainEntity: t.faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
    },
    {
      '@type': 'HowTo',
      '@id': `${url}#howto`,
      name: t.howTitle,
      inLanguage: t.hreflang,
      step: t.steps.map(([name, text], i) => ({ '@type': 'HowToStep', position: i + 1, name, text })),
    },
  ];
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }, null, 2).replace(/</g, '\\u003c');
}

function page(lang) {
  const t = languages[lang];
  const hreflangLinks = [
    ...codes.map((c) => `  <link rel="alternate" hreflang="${languages[c].hreflang}" href="${urlOf(c)}" />`),
    `  <link rel="alternate" hreflang="x-default" href="${urlOf(defaultLanguage)}" />`,
  ].join('\n');
  const ogLocaleAlternates = codes.filter((c) => c !== lang)
    .map((c) => `  <meta property="og:locale:alternate" content="${languages[c].locale}" />`).join('\n');
  const steps = t.steps.map(([title, text], i) => `          <li class="step"><span class="step-n">${i + 1}</span><h3>${esc(title)}</h3><p>${esc(text)}</p></li>`).join('\n');
  const features = t.features.map(([title, text], i) => `          <article class="feature"><span class="f-icon">${svg(ICONS[i % ICONS.length])}</span><h3>${esc(title)}</h3><p>${esc(text)}</p></article>`).join('\n');
  // $EDZ points: small fixed amounts, never "claim", never big numbers
  const POINTS = ['+25', '+2', '+10', '+2/day', '+1', '+50'];
  const PT_ICONS = ['🎁', '🃏', '✨', '📅', '✅', '🤝'];
  const pointsItems = t.pointsItems.map((label, i) => `          <li class="pt"><span class="pt-ico" aria-hidden="true">${PT_ICONS[i]}</span><span class="pt-label">${esc(label)}</span><span class="pt-amt">${POINTS[i]}</span></li>`).join('\n');
  const faq = t.faq.map(([q, a]) => `          <details class="qa"><summary><h3>${esc(q)}</h3></summary><p>${esc(a)}</p></details>`).join('\n');
  const langLinks = codes.map((c) => (c === lang
    ? `      <span class="lang current" lang="${languages[c].hreflang}" aria-current="page">${esc(languages[c].name)}</span>`
    : `      <a class="lang" data-lang-link="${c}" href="${languages[c].path}" hreflang="${languages[c].hreflang}" lang="${languages[c].hreflang}">${esc(languages[c].name)}</a>`)).join('\n');

  const values = {
    htmlLang: t.hreflang, langCode: lang, title: esc(t.title), description: esc(t.description), canonical: urlOf(lang), site, brand: esc(brand),
    locale: t.locale, hreflangLinks, ogLocaleAlternates, jsonLd: jsonLd(lang, t),
    h1a: esc(t.h1a), h1b: esc(t.h1b), lead: esc(t.lead), cta: esc(t.cta), chipFree: esc(t.chipFree), chipNoReg: esc(t.chipNoReg),
    howTitle: esc(t.howTitle), steps, featuresTitle: esc(t.featuresTitle), features, faqTitle: esc(t.faqTitle), faq,
    ctaTitle: esc(t.ctaTitle), ctaText: esc(t.ctaText), disclaimer: esc(t.disclaimer), langLabel: esc(t.langLabel), langLinks,
    trust: esc(t.trust), privacy: esc(t.privacy),
    pointsTitle: esc(t.pointsTitle), pointsLead: esc(t.pointsLead), pointsItems,
  };
  return template.replace(/\{\{(\w+)\}\}/g, (m, key) => {
    if (!(key in values)) throw new Error(`Missing value for {{${key}}} (${lang})`);
    return values[key];
  });
}

for (const lang of codes) {
  const out = languages[lang].path === '/' ? join(ROOT, 'index.html') : join(ROOT, languages[lang].path.slice(1), 'index.html');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, page(lang));
  console.log('wrote', out.replace(`${ROOT}/`, ''));
}

// Language list for the browser-language suggestion (assets/js/lang.js)
const langData = Object.fromEntries(codes.map((c) => [c, {
  path: languages[c].path, hreflang: languages[c].hreflang, name: languages[c].name,
  text: languages[c].bannerText, cta: languages[c].bannerCta,
}]));
writeFileSync(join(ROOT, 'assets/js/lang-data.js'),
  `// Generated by seo/build.mjs from seo/i18n.json. Do not edit by hand.\nexport const DEFAULT_LANG = ${JSON.stringify(defaultLanguage)};\nexport const LANGS = ${JSON.stringify(langData, null, 2)};\n`);
console.log('wrote assets/js/lang-data.js');

const alternates = codes.map((c) => `    <xhtml:link rel="alternate" hreflang="${languages[c].hreflang}" href="${urlOf(c)}"/>`)
  .concat(`    <xhtml:link rel="alternate" hreflang="x-default" href="${urlOf(defaultLanguage)}"/>`).join('\n');
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${codes.map((c) => `  <url>
    <loc>${urlOf(c)}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>${c === defaultLanguage ? '1.0' : '0.9'}</priority>
${alternates}
  </url>`).join('\n')}
  <url>
    <loc>${site}/privacy</loc>
    <lastmod>${today}</lastmod>
    <changefreq>yearly</changefreq>
    <priority>0.3</priority>
  </url>
</urlset>
`;
writeFileSync(join(ROOT, 'sitemap.xml'), sitemap);
console.log('wrote sitemap.xml');

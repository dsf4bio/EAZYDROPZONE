// Language of the home page, based on the BROWSER language (not on the
// country/IP): an Italian living in Germany still wants Italian.
//
// 1. A language picked by the user (footer links or the suggestion) is
//    remembered: opening "/" again takes them straight to their language.
// 2. First visit: if the browser prefers another language we have, a small
//    suggestion appears in that language. No forced redirect, so search
//    engines always see every page as it is.
import { LANGS, DEFAULT_LANG } from './lang-data.js?v=202612021622';

const KEY = 'edz:lang';
const current = document.documentElement.dataset.lang || DEFAULT_LANG;

function saved() {
  try { return localStorage.getItem(KEY); } catch { return null; }
}
function remember(code) {
  try { localStorage.setItem(KEY, code); } catch { /* private mode */ }
}

/** First language of the browser that we have a page for. */
export function preferredLanguage(list = navigator.languages || [navigator.language]) {
  for (const raw of list) {
    if (!raw) continue;
    const tag = raw.toLowerCase();
    const base = tag.split('-')[0];
    if (base === 'zh') {
      // we publish Simplified Chinese; Traditional regions still get it as the closest
      if (LANGS.zh) return 'zh';
      continue;
    }
    if (LANGS[base]) return base;
  }
  return null;
}

const isBot = /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|embedly|whatsapp|telegram|discord/i.test(navigator.userAgent);

// remember explicit choices from the footer
document.querySelectorAll('[data-lang-link]').forEach((a) => {
  a.addEventListener('click', () => remember(a.dataset.langLink));
});
// staying on a non-default page reached from a search result also counts as a choice
const choice = saved();

if (!isBot) {
  if (choice && LANGS[choice] && choice !== current && current === DEFAULT_LANG && location.pathname === '/') {
    // returning visitor who picked a language: go there (keep ?query / #hash)
    location.replace(LANGS[choice].path + location.search + location.hash);
  } else if (!choice) {
    const pref = preferredLanguage();
    if (pref && pref !== current) showSuggestion(pref);
    else remember(current);
  }
}

function showSuggestion(code) {
  const lang = LANGS[code];
  const bar = document.createElement('div');
  bar.className = 'lang-suggest';
  bar.setAttribute('role', 'dialog');
  bar.setAttribute('lang', lang.hreflang);
  bar.setAttribute('aria-label', lang.name);

  const text = document.createElement('span');
  text.textContent = lang.text;
  const go = document.createElement('a');
  go.className = 'btn btn-primary btn-sm';
  go.href = lang.path + location.search + location.hash;
  go.hreflang = lang.hreflang;
  go.textContent = lang.cta;
  go.addEventListener('click', () => remember(code));
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'lang-close';
  close.setAttribute('aria-label', 'Close');
  close.textContent = '×';
  close.addEventListener('click', () => {
    remember(current);
    bar.classList.add('out');
    setTimeout(() => bar.remove(), 300);
  });

  bar.append(text, go, close);
  document.body.appendChild(bar);
}

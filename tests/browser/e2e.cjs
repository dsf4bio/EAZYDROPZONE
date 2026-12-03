// End-to-end smoke test in a real Chrome, with a mocked Supabase and fake wallets.
// Run:  NODE_PATH=$(npm root -g) node tests/browser/e2e.cjs
// Screenshots are written to tests/browser/out/.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '../..');
const OUT = path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.xml': 'application/xml', '.txt': 'text/plain', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

// vercel.json redirects without host conditions (e.g. /r/:code -> /?ref=:code)
const VERCEL_REDIRECTS = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8')).redirects
  .filter((r) => !r.has && !r.source.includes('*'))
  .map((r) => {
    const names = [];
    const re = new RegExp(`^${r.source.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; })}$`);
    return { re, names, destination: r.destination, permanent: r.permanent };
  });

// Static server that behaves like Vercel with "cleanUrls": /dashboard serves
// dashboard.html, /it serves it/index.html, and *.html redirects to the clean URL.
function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      for (const r of VERCEL_REDIRECTS) {
        const m = r.re.exec(p);
        if (m) {
          res.writeHead(r.permanent ? 308 : 307, { Location: r.names.reduce((d, n, i) => d.replace(`:${n}`, m[i + 1]), r.destination) });
          return res.end();
        }
      }
      if (p.endsWith('.html')) {
        const clean = p.replace(/(\/index)?\.html$/, '') || '/';
        res.writeHead(308, { Location: clean });
        return res.end();
      }
      const candidates = [path.join(ROOT, p), path.join(ROOT, `${p}.html`), path.join(ROOT, p, 'index.html')];
      const file = candidates.find((f) => f.startsWith(ROOT) && fs.existsSync(f) && fs.statSync(f).isFile());
      if (!file) {
        res.writeHead(404, { 'Content-Type': 'text/html' });
        return fs.createReadStream(path.join(ROOT, '404.html')).pipe(res);
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    }).listen(0, '127.0.0.1', () => resolve(server));
  });
}

// Fake wallets injected before any page script runs.
// Phantom behaves like the real one: signIn() exists (the app must NOT use it),
// connect() is required, and signMessage() returns { signature } instead of bytes.
const FAKE_WALLETS = `
  (() => {
    let chainId = window.__startChain || '0x1';
    const listeners = {};
    window.__emitWallet = (ev, data) => (listeners[ev] || []).forEach((f) => f(data));
    const evm = {
      isMetaMask: true,
      on(ev, f) { (listeners[ev] = listeners[ev] || []).push(f); },
      async request({ method, params }) {
        sessionStorage.setItem('calls', (sessionStorage.getItem('calls') || '') + method + ',');
        const connected = sessionStorage.getItem('connected') === '1';
        if (method === 'eth_accounts') return connected ? ['0xAbCdEf0123456789aBcDeF0123456789AbCdEf01'] : [];
        if (method === 'eth_requestAccounts') { sessionStorage.setItem('connected', '1'); return ['0xAbCdEf0123456789aBcDeF0123456789AbCdEf01']; }
        if (method === 'eth_chainId') return chainId;
        if (method === 'personal_sign') return '0x' + '11'.repeat(65);
        if (method === 'wallet_switchEthereumChain') { if (!window.__stuckOnSepolia) chainId = params[0].chainId; else chainId = '0xaa36a7'; return null; }
        if (method === 'eth_sendTransaction') { sessionStorage.setItem('lastTx', JSON.stringify(arguments[0].params[0])); return '0x' + 'cd'.repeat(32); }
        throw new Error('unsupported ' + method);
      },
    };
    const info = { uuid: 'test-uuid', name: 'MetaMask', rdns: 'io.metamask',
      icon: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"%3E%3Crect width="10" height="10" fill="%23f6851b"/%3E%3C/svg%3E' };
    const svg = (c) => 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"%3E%3Crect width="10" height="10" fill="%23' + c + '"/%3E%3C/svg%3E';
    const others = [
      { info: { uuid: 'rabby-uuid', name: 'Rabby Wallet', rdns: 'io.rabby', icon: svg('7084ff') }, provider: { request: evm.request } },
      // Phantom EVM like the real one: no wallet_requestPermissions ("Unexpected error"),
      // and a second eth_requestAccounts in the same flow fails too.
      { info: { uuid: 'phantom-evm-uuid', name: 'Phantom', rdns: 'app.phantom', icon: svg('ab9ff2') }, provider: { request: (() => {
        let lastOk = 0;
        const unexpected = () => Object.assign(new Error('Unexpected error'), { code: -32603 });
        return async (args) => {
          sessionStorage.setItem('phantomCalls', (sessionStorage.getItem('phantomCalls') || '') + args.method + ',');
          if (args.method === 'wallet_requestPermissions') throw unexpected();
          if (args.method === 'eth_requestAccounts') {
            if (window.__phantomEvmOff || Date.now() - lastOk < 3000) throw unexpected();
            lastOk = Date.now();
          }
          return evm.request(args);
        };
      })() } },
    ];
    const announce = () => {
      window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider: evm }) }));
      others.forEach((d) => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze(d) })));
    };
    window.addEventListener('eip6963:requestProvider', announce);
    const pk = { toBase58: () => '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' };
    const phantom = {
      isPhantom: true, isConnected: false, publicKey: null,
      async connect() { this.isConnected = true; this.publicKey = pk; return { publicKey: pk }; },
      // plan B only: Phantom's own SIWS (standard order, no Chain ID)
      async signIn(input) {
        sessionStorage.setItem('phantomSignIn', '1');
        const text = input.domain + ' wants you to sign in with your Solana account:' + String.fromCharCode(10) + pk.toBase58()
          + String.fromCharCode(10, 10) + input.statement + String.fromCharCode(10, 10)
          + ['URI: ' + input.uri, 'Version: ' + input.version, 'Nonce: ' + input.nonce, 'Issued At: ' + input.issuedAt].join(String.fromCharCode(10));
        return { account: { address: pk.toBase58() }, signedMessage: new TextEncoder().encode(text), signature: new Uint8Array(64) };
      },
      // Like the real Phantom: a message that looks like Sign-In-With-Solana must
      // follow the standard field order, for this site's domain, or it is refused.
      async signMessage(bytes) {
        if (window.__phantomSignMessageFails) throw Object.assign(new Error('Unexpected error'), { code: -32603 });
        const text = new TextDecoder().decode(bytes);
        sessionStorage.setItem('siws', text);
        const lines = text.split(String.fromCharCode(10));
        if (/ wants you to sign in with your Solana account:$/.test(lines[0])) {
          const order = ['URI', 'Version', 'Chain ID', 'Nonce', 'Issued At', 'Expiration Time', 'Not Before', 'Request ID'];
          const keys = lines.slice(2).map((l) => l.split(': ')[0]).filter((k) => order.includes(k));
          const sorted = [...keys].sort((a, b) => order.indexOf(a) - order.indexOf(b));
          const okDomain = lines[0].split(' ')[0] === location.host;
          if (keys.join() !== sorted.join() || !okDomain || lines[1] !== pk.toBase58()) {
            throw new Error("The app's signature request cannot be shown due to invalid formatting.");
          }
        }
        return { signature: new Uint8Array(64), publicKey: pk };
      },
    };
    window.phantom = { solana: phantom };
  })();
`;

const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`); };

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({
    executablePath: fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, colorScheme: 'dark' });
  await context.route('https://esm.sh/@supabase/supabase-js@2', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(__dirname, 'mock-supabase.js'), 'utf8') }));
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
  // live prices for the donation form: ETH $3000, BTC $100000
  await context.route(/api\.coinbase\.com/, (route) => {
    const btc = route.request().url().includes('BTC-USD');
    route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ data: { amount: btc ? '100000.00' : '3000.00', base: btc ? 'BTC' : 'ETH', currency: 'USD' } }) });
  });
  // Three.js for the 3D landing: served from a local copy when THREE_DIR is set
  // (e.g. a checkout of github.com/mrdoob/three.js at r187), otherwise blocked.
  await context.route(/cdn\.jsdelivr\.net\/npm\/three@/, (route) => {
    const dir = process.env.THREE_DIR;
    const rel = route.request().url().split(/three@[^/]+\//)[1].replace('.min.js', '.js');
    if (dir && fs.existsSync(path.join(dir, rel))) {
      return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(dir, rel), 'utf8') });
    }
    return route.abort();
  });
  await context.addInitScript(FAKE_WALLETS);

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_FAILED|fonts/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', (d) => { errors.push('unexpected dialog: ' + d.message()); d.dismiss(); });

  // ---------- login: Connect → EVM / Solana → installed wallets ----------
  await page.goto(`${base}/`);
  check('hero: one connect button, no e-mail, no dashes in the copy',
    (await page.locator('.hero button').count()) === 1 && !/e-mail|—| - /i.test(await page.textContent('main')));

  // ---------- SEO ----------
  const seo = await page.evaluate(() => ({
    title: document.title,
    desc: document.querySelector('meta[name="description"]')?.content || '',
    canonical: document.querySelector('link[rel="canonical"]')?.href,
    hreflang: document.querySelectorAll('link[rel="alternate"][hreflang]').length,
    og: document.querySelector('meta[property="og:image"]')?.content,
    h1: document.querySelectorAll('h1').length,
    ld: (() => { try { return JSON.parse(document.querySelector('script[type="application/ld+json"]').textContent)['@graph'].map((x) => x['@type']); } catch (e) { return String(e); } })(),
    faq: document.querySelectorAll('.qa').length,
  }));
  check('SEO head: title, description, canonical, 13 languages + x-default, og:image',
    seo.title.includes('Airdrop Tracker') && seo.desc.length > 100 && seo.canonical === 'https://easydropzone.com/' && seo.hreflang === 14 && /og-image\.png$/.test(seo.og), JSON.stringify(seo).slice(0, 200));
  check('one h1, structured data with FAQ and WebApplication', seo.h1 === 1 && Array.isArray(seo.ld) && seo.ld.includes('FAQPage') && seo.ld.includes('WebApplication') && seo.faq === 7, String(seo.ld));
  for (const [url, expect] of [['/sitemap.xml', 'hreflang="ko"'], ['/robots.txt', 'Sitemap:'], ['/llms.txt', 'EasyDropZone'], ['/site.webmanifest', 'EasyDropZone']]) {
    const r = await page.request.get(base + url);
    check(`${url} served`, r.ok() && (await r.text()).includes(expect));
  }
  const old = await page.request.get(`${base}/dashboard.html`, { maxRedirects: 0 });
  check('old .html links redirect to clean URLs', old.status() === 308 && old.headers().location === '/dashboard');
  const it = await (await context.newPage());
  await it.goto(`${base}/it`);
  check('Italian page: lang, h1, canonical', (await it.getAttribute('html', 'lang')) === 'it' && (await it.textContent('h1')).includes('Non perdere')
    && (await it.getAttribute('link[rel="canonical"]', 'href')) === 'https://easydropzone.com/it');
  await it.click('.btn-connect-2');
  check('second connect button (bottom of page) opens the wallet chooser', await it.locator('.wallet-list .wallet-btn').count() >= 4);
  await it.close();
  // ---------- language from the browser ----------
  check('English browser: no language suggestion on /', (await page.locator('.lang-suggest').count()) === 0);
  const itCtx = await browser.newContext({ locale: 'it-IT' });
  await itCtx.route('https://esm.sh/@supabase/supabase-js@2', (r) => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(__dirname, 'mock-supabase.js'), 'utf8') }));
  await itCtx.route(/fonts\.|jsdelivr/, (r) => r.abort());
  const itp = await itCtx.newPage();
  await itp.goto(`${base}/`);
  await itp.waitForSelector('.lang-suggest', { timeout: 5000 }).catch(() => {});
  check('Italian browser on /: suggestion shown in Italian', (await itp.textContent('.lang-suggest').catch(() => '')).includes("Passa all'italiano"));
  await itp.screenshot({ path: path.join(OUT, '00-lang-suggest.png') });
  await itp.click('.lang-suggest .btn');
  await itp.waitForURL(`${base}/it`);
  await itp.goto(`${base}/`);
  await itp.waitForURL(`${base}/it`, { timeout: 5000 }).catch(() => {});
  check('choice remembered: / opens /it next time', itp.url() === `${base}/it`, itp.url());
  await itp.click('a[data-lang-link="en"]');
  await itp.waitForURL(`${base}/`);
  await itp.waitForTimeout(400);
  check('picking English in the footer stays on English', itp.url() === `${base}/` && (await itp.locator('.lang-suggest').count()) === 0);
  await itCtx.close();
  // browser without any wallet: short list of popular wallets to install, with their logos
  const noWal = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await noWal.route('https://esm.sh/@supabase/supabase-js@2', (r) => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(__dirname, 'mock-supabase.js'), 'utf8') }));
  await noWal.route(/fonts\.|jsdelivr/, (r) => r.abort());
  const nw = await noWal.newPage();
  await nw.goto(`${base}/`);
  await nw.click('#btn-connect');
  await nw.waitForSelector('.wallet-list.missing');
  const installList = await nw.$$eval('.wallet-list.missing .wallet-btn', (n) => n.map((x) => `${x.querySelector('.w-name').textContent}:${x.querySelector('img').getAttribute('src')}`));
  check('no wallet installed: short Install list with original logos', installList.join(', ') === 'MetaMask:/assets/img/wallets/metamask.svg, Phantom:/assets/img/wallets/phantom.svg, Rabby:/assets/img/wallets/rabby.svg, Solflare:/assets/img/wallets/solflare.svg'
    && /No wallet found/.test(await nw.textContent('.connect')), installList.join(', '));
  const logosOk = await nw.evaluate(async () => {
    const urls = [...document.querySelectorAll('.connect img')].map((i) => i.src);
    const res = await Promise.all(urls.map((u) => fetch(u).then((r) => r.ok && /svg/.test(r.headers.get('content-type') || ''))));
    return res.every(Boolean);
  });
  check('wallet and token logos are served (SVG files)', logosOk);
  await nw.screenshot({ path: path.join(OUT, '02b-connect-install.png') });
  await noWal.close();
  // Phantom: EVM login, errors explained, Solana plan B
  const ph = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await ph.route('https://esm.sh/@supabase/supabase-js@2', (r) => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(__dirname, 'mock-supabase.js'), 'utf8') }));
  await ph.route(/fonts\.|jsdelivr/, (r) => r.abort());
  await ph.addInitScript(FAKE_WALLETS);
  const pp = await ph.newPage();
  await pp.goto(`${base}/`);
  await pp.evaluate(() => { window.__phantomEvmOff = true; });
  await pp.click('#btn-connect');
  await pp.click('.wallet-btn[data-wallet="evm:app.phantom"]');
  await pp.waitForSelector('.modal .setup', { timeout: 5000 }).catch(() => {});
  const setupText = await pp.textContent('.modal .setup').catch(() => '');
  check('Phantom installed but no wallet: setup guide instead of an error', /Phantom is installed in this browser, but it did not share a wallet account/.test(setupText)
    && /Create a new wallet/.test(setupText) && (await pp.getAttribute('.modal a.btn[href*="phantom.com"]', 'href')) === 'https://phantom.com/download', setupText.slice(0, 120));
  await pp.screenshot({ path: path.join(OUT, '02c-wallet-setup.png') });
  await pp.evaluate(() => { window.__phantomEvmOff = false; });
  await new Promise((r) => setTimeout(r, 3100));
  await pp.getByRole('button', { name: 'Try again' }).click();
  await pp.waitForURL('**/dashboard', { timeout: 8000 }).catch(() => {});
  check('Phantom EVM login works (one eth_requestAccounts only)', pp.url().endsWith('/dashboard')
    && ((await pp.evaluate(() => sessionStorage.getItem('phantomCalls') || '')).match(/eth_requestAccounts/g) || []).length === 2, await pp.evaluate(() => sessionStorage.getItem('phantomCalls')));
  // switching account with Phantom EVM: no wallet_requestPermissions
  await pp.goto(`${base}/`);
  await pp.evaluate(() => sessionStorage.setItem('phantomCalls', ''));
  await pp.click('#btn-connect');
  await pp.click('.wallet-btn[data-wallet="evm:app.phantom"]');
  await pp.waitForURL('**/dashboard', { timeout: 8000 }).catch(() => {});
  check('switching account with Phantom: no wallet_requestPermissions', pp.url().endsWith('/dashboard') && !/wallet_requestPermissions/.test(await pp.evaluate(() => sessionStorage.getItem('phantomCalls') || '')));
  // Solana: if signMessage fails, Phantom's own signIn() is used
  await pp.goto(`${base}/`);
  await pp.evaluate(() => { window.__phantomSignMessageFails = true; });
  await pp.click('#btn-connect');
  await pp.click('.wallet-btn[data-wallet="solana:phantom"]');
  await pp.waitForURL('**/dashboard', { timeout: 8000 }).catch(() => {});
  check('Phantom Solana: plan B with the wallet\'s own Sign-In-With-Solana', pp.url().endsWith('/dashboard') && (await pp.evaluate(() => sessionStorage.getItem('phantomSignIn'))) === '1'
    && (await pp.textContent('#account')).includes('Solana'));
  await ph.close();

  const deCtx = await browser.newContext({ locale: 'de-DE' });
  await deCtx.route('https://esm.sh/@supabase/supabase-js@2', (r) => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(__dirname, 'mock-supabase.js'), 'utf8') }));
  await deCtx.route(/fonts\.|jsdelivr/, (r) => r.abort());
  const dep = await deCtx.newPage();
  await dep.goto(`${base}/`);
  await dep.waitForSelector('.lang-suggest');
  await dep.click('.lang-close');
  await dep.reload();
  await dep.waitForTimeout(1500);
  check('closing the suggestion: no redirect, not shown again', dep.url() === `${base}/` && (await dep.locator('.lang-suggest').count()) === 0);
  await deCtx.close();

  const nf = await page.request.get(`${base}/nope`);
  check('unknown page returns 404 page', nf.status() === 404 && (await nf.text()).includes('404'));
  await page.waitForFunction(() => Number(document.getElementById('bc-done').textContent) >= 2, null, { timeout: 8000 }).catch(() => {});
  check('home shows a dashboard preview: tasks get ticked one by one', Number(await page.textContent('#bc-done')) >= 2
    && (await page.locator('#bc-tasks li.done').count()) >= 2);
  const homeText = (await page.textContent('body')).toLowerCase();
  const claimButtons = await page.$$eval('button, a, .btn, [class*="claim"]', (n) => n.filter((x) => /claim/i.test(x.textContent + x.className)).length);
  await page.evaluate(() => document.getElementById('mc-stage').scrollIntoView({ block: 'center' }));
  const pts0 = Number((await page.textContent('#mc-pts')).replace(/,/g, ''));
  await page.waitForFunction((v) => Number(document.getElementById('mc-pts').textContent.replace(/,/g, '')) > v, pts0, { timeout: 8000 }).catch(() => {});
  const pts1 = Number((await page.textContent('#mc-pts')).replace(/,/g, ''));
  check('home: metal member card ($EDZ, level, streak, rank), points tick up a little + no-value note', pts1 > pts0 && pts1 < 1500
    && /Hunter/.test(await page.textContent('#member-card')) && (await page.locator('.points-note').count()) === 0
    && (await page.locator('#pts-stage, .points-grid').count()) === 0, `${pts0} -> ${pts1}`);
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, '01b-home-points.png') });
  await page.evaluate(() => window.scrollTo(0, 0));
  check('home has no "Claim" buttons, no big token amount, and a trust line', claimButtons === 0
    && !/73,687/.test(homeText) && /no transactions, no token approvals/.test(homeText), `claim elements: ${claimButtons}`);
  if (process.env.THREE_DIR) {
    await page.waitForSelector('#gl.ready', { timeout: 10000 });
    check('3D scene (WebGL) running', await page.evaluate(() => document.getElementById('gl').width > 0));
  }
  await page.screenshot({ path: path.join(OUT, '01-login.png') });
  await page.click('#btn-connect');
  await page.waitForSelector('.wallet-btn');
  const listed = await page.$$eval('.wallet-list .wallet-btn', (n) => n.map((x) => `${x.querySelector('.w-name').textContent}/${x.dataset.chain}`));
  check('one popup: EVM and Solana wallets together, sorted (MetaMask, Phantom SOL+EVM, Rabby…)', listed.slice(0, 4).join(', ') === 'MetaMask/evm, Phantom/solana, Phantom/evm, Rabby/evm', listed.join(', '));
  check('no EVM/Solana step any more', (await page.locator('.net-btn').count()) === 0);
  const icons = await page.$$eval('.wallet-list .wallet-btn .w-icon img', (n) => n.map((x) => x.getAttribute('src')));
  check('every wallet has its logo (from the wallet, or the original one)', icons.length === listed.length && icons.every((x) => /^data:image|\/assets\/img\/wallets\//.test(x))
    && icons[1] === '/assets/img/wallets/phantom.svg', icons.join(' | ').slice(0, 200));
  check('each row shows its chain with the token logo', (await page.locator('.wallet-btn .w-chain img[src="/assets/img/tokens/sol.svg"]').count()) >= 1
    && (await page.locator('.wallet-btn .w-chain img[src="/assets/img/tokens/eth.svg"]').count()) >= 3);
  await page.screenshot({ path: path.join(OUT, '02-connect-wallets.png') });
  await page.click('.wallet-btn[data-wallet="evm:io.metamask"]');
  await page.waitForURL('**/dashboard');
  await page.waitForSelector('#layout:not([hidden])');
  const calls = (await page.evaluate(() => sessionStorage.getItem('calls') || '')).split(',');
  const edzValue = () => page.evaluate(() => parseFloat(document.querySelector('.edz-amount')?.textContent.replace(/,/g, '') || 'NaN'));
  const waitEdz = (v) => page.waitForFunction((x) => parseFloat(document.querySelector('.edz-amount')?.textContent.replace(/,/g, '')) === x, v, { timeout: 8000 }).then(() => true).catch(() => false);
  await page.waitForSelector('#edz:not([hidden])');
  check('$EDZ counter before claim: login wallet 3 + daily check-in 2 = 5', await waitEdz(5), String(await edzValue()));
  // welcome bonus: offered in a dialog, claimed manually
  await page.waitForSelector('.claim-box', { timeout: 5000 }).catch(() => {});
  check('welcome claim dialog opens on first visit', (await page.locator('.modal .claim-box').count()) === 1 && /\+25/.test(await page.textContent('.claim-amount')));
  await page.screenshot({ path: path.join(OUT, '05b-welcome-claim.png') });
  await page.keyboard.press('Escape');
  check('claim button stays in the $EDZ banner', (await page.locator('#edz .edz-claim[data-claim="welcome"]').count()) === 1);
  await page.waitForSelector('#guide:not([hidden])');
  check('Getting started guide shown to a new user (0 of 7)', /0 of 7 done/.test(await page.textContent('#guide')));
  await page.click('#edz .edz-claim[data-claim="welcome"]');
  await page.click('.modal .claim-btn');
  check('claiming the welcome bonus adds +25 (total 30)', await waitEdz(30), String(await edzValue()));
  await page.waitForSelector('.claim-box', { state: 'detached', timeout: 5000 }).catch(() => {});
  check('claim button gone after claiming, guide 1 of 7', (await page.locator('#edz .edz-claim').count()) === 0 && /1 of 7 done/.test(await page.textContent('#guide')));
  check('$EDZ level and today shown', /Level 1/.test(await page.textContent('#edz')) && /\+30 today/.test(await page.textContent('#edz')));
  await page.reload();
  await page.waitForSelector('#edz:not([hidden])');
  await waitEdz(30);
  // the wallet switches to another account while logged in -> offer to switch
  await page.evaluate(() => window.__emitWallet('accountsChanged', ['0x9999999999999999999999999999999999999999']));
  await page.waitForSelector('.modal >> text=Switch account', { timeout: 4000 }).catch(() => {});
  check('wallet account changed: asks to log in with the new account', /0x9999…9999/.test(await page.textContent('.modal').catch(() => '')) && /Switch account/.test(await page.textContent('.modal').catch(() => '')));
  await page.keyboard.press('Escape');
  check('welcome cannot be claimed twice (no dialog, no button after reload)', (await page.locator('.claim-box').count()) === 0 && (await page.locator('#edz .edz-claim').count()) === 0);
  await page.click('#today-help');
  check('"?" explains the to-do list', /Daily/.test(await page.textContent('.modal')) && /resets? every Monday/.test(await page.textContent('.modal')));
  await page.keyboard.press('Escape');
  check('EVM sign-in uses personal_sign (no transaction)', calls.includes('personal_sign') && !calls.includes('eth_sendTransaction'), calls.join(' '));

  // ---------- new project form ----------
  await page.click('#btn-new');
  await page.waitForSelector('.project-form');
  const order = await page.$$eval('.project-form > .field label, .project-form > .form-sec h4', (n) => n.map((x) => x.textContent));
  check('form order: name, description, tasks, links, wallets', order.join('|') === 'Project name *|Short description|Tasks|Links|Wallets', order.join('|'));
  check('no catalog suggestions', (await page.locator('.qa-row').count()) === 0);
  await page.fill('.project-form input[maxlength="60"]', 'Lighter');
  await page.fill('.project-form textarea[maxlength="250"]', 'Perp DEX on Ethereum. Points every week, airdrop expected after season 2.');
  await page.click('.preset-chips .chip[data-title="Daily trade / swap"]');
  await page.click('.preset-chips .chip[data-title="Engage on X"]');
  check('picked preset disappears from quick add', await page.locator('.chip[data-title="Daily trade / swap"]').isHidden());
  await page.fill('.task-new input', 'Check leaderboard');
  await page.selectOption('.task-new select', 'weekly');
  await page.press('.task-new input', 'Enter');
  check('new task: Enter adds it as a line and empties the field', (await page.locator('.task-edit').count()) === 3
    && (await page.inputValue('.task-new input')) === '' && (await page.locator('.task-edit .t-text', { hasText: 'Check leaderboard' }).count()) === 1
    && (await page.locator('.task-edit', { hasText: 'Check leaderboard' }).locator('select').inputValue()) === 'weekly'
    && (await page.locator('.task-edit input').count()) === 0);
  await page.fill('.task-new input', 'check LEADERBOARD');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  check('duplicate task is not added twice', (await page.locator('.task-edit').count()) === 3 && (await page.inputValue('.task-new input')) === '');
  await page.locator('.task-edit', { hasText: 'Check leaderboard' }).getByRole('button', { name: 'Rename task' }).click();
  await page.locator('.task-edit input').fill('Check leaderboard rank');
  await page.press('.task-edit input', 'Enter');
  check('rename a task inline', (await page.locator('.task-edit .t-text', { hasText: 'Check leaderboard rank' }).count()) === 1 && (await page.locator('.task-edit input').count()) === 0);
  await page.locator('.task-edit', { hasText: 'Check leaderboard rank' }).getByRole('button', { name: 'Rename task' }).click();
  await page.locator('.task-edit input').fill('Check leaderboard');
  await page.press('.task-edit input', 'Enter');
  await page.getByRole('button', { name: 'Add a link' }).click();
  await page.locator('.project-form input[type="url"]').fill('javascript:alert(1)');
  await page.getByRole('button', { name: 'Save project' }).click();
  await page.waitForSelector('.toast.error');
  check('javascript: links are rejected', (await page.textContent('.toast.error')).includes('Not a valid web link'));
  await page.locator('.project-form input[type="url"]').fill('app.lighter.xyz/trade');
  await page.locator('.preset-chips .chip', { hasText: 'Login wallet' }).click();
  await page.waitForTimeout(100);
  const bonusText = await page.textContent('.project-form .edz-bonus');
  check('form checklist: complete card ready for +10 $EDZ', bonusText.includes('+10 $EDZ on save'), bonusText);
  await page.screenshot({ path: path.join(OUT, '04-new-project-form.png'), fullPage: false });
  await page.getByRole('button', { name: 'Save project' }).click();
  await page.waitForSelector('.project-form', { state: 'detached' });
  await page.waitForSelector('.p-card.just-saved', { timeout: 3000 }).catch(() => {});
  check('after saving, the form closes and nothing stays open (card highlighted)', (await page.locator('.overlay').count()) === 0
    && (await page.locator('.p-card.just-saved').count()) === 1);

  // ---------- expanded card is read-only ----------
  await page.click('.p-card', { hasText: 'Lighter' });
  await page.waitForSelector('.view');
  check('new complete project earns +2 (created) +10 (complete) $EDZ', await waitEdz(42), String(await edzValue()));
  await page.waitForSelector('.edz-chip');
  check('earn animation (+12 $EDZ chip)', (await page.textContent('.edz-fx')).includes('+12 $EDZ'));
  check('card shows the completion bonus', (await page.textContent('.view .edz-bonus')).includes('Complete card · +10 $EDZ'));
  const view = await page.textContent('.view');
  check('card shows name, description, tasks, link, wallet', view.includes('Lighter') && view.includes('Perp DEX on Ethereum') && view.includes('Daily trade / swap')
    && view.includes('Check leaderboard') && view.includes('app.lighter.xyz/trade') && view.includes('0xabcd…ef01'));
  check('created date filled automatically', view.includes('Created'));
  check('read-only: no inputs, no delete in the card',
    (await page.locator('.view input:not(.check), .view textarea, .view select').count()) === 0
    && (await page.locator('.modal .btn-danger').count()) === 0
    && (await page.locator('.modal-foot button').count()) === 1);
  check('empty fields are not printed as "null"', !/\bnull\b/.test(view));
  await page.locator('.view .task-row', { hasText: 'Daily trade / swap' }).locator('input.check').check();
  await page.waitForSelector('.view .task-row.done');
  check('ticking a task earns +1 $EDZ', await waitEdz(43), String(await edzValue()));
  await page.screenshot({ path: path.join(OUT, '05-project-card.png') });

  // ---------- edit: change, remove a task, set costs (no deadline field any more) ----------
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.waitForSelector('.project-form');
  await page.waitForTimeout(150);
  check('edit form pre-filled with tasks', (await page.locator('.task-edit').count()) === 3);
  await page.locator('.task-edit', { hasText: 'Engage on X' }).getByRole('button', { name: 'Remove task' }).click();
  await page.click('.project-form details.more summary');
  check('project form has no deadline fields', (await page.locator('.project-form input[type="datetime-local"], .project-form input[list="deadline-labels"]').count()) === 0
    && !/deadline/i.test(await page.textContent('.project-form')));
  await page.locator('.project-form .field', { hasText: 'Costs' }).locator('input').fill('84.5');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.waitForSelector('.project-form', { state: 'detached' });
  check('edit: form closes after saving', (await page.locator('.overlay').count()) === 0);
  await page.locator('.p-card', { hasText: 'Lighter' }).click();
  await page.waitForSelector('.view');
  const view2 = await page.textContent('.view');
  check('edit saved: task removed, result shown', !view2.includes('Engage on X') && view2.includes('-$84.50'));
  check('ticked task kept after edit', (await page.locator('.view .task-row.done').count()) === 1);
  await page.keyboard.press('Escape');

  // ---------- second project with a hostile name + one to delete ----------
  await page.click('#btn-new');
  await page.fill('.project-form input[maxlength="60"]', '<img src=x onerror="window.__xss=1">Jupiter');
  await page.click('.preset-chips .chip[data-title="Claim rewards"]');
  await page.click('.project-form details.more summary');
  await page.selectOption('.project-form details.more select', 'claimable');
  await page.locator('.project-form .field', { hasText: 'Rewards' }).locator('input').fill('640');
  await page.locator('.project-form .field', { hasText: 'Costs' }).locator('input').fill('35');
  await page.getByRole('button', { name: 'Save project' }).click();
  await page.waitForSelector('.project-form', { state: 'detached' });
  check('no script injection from project name', !(await page.evaluate(() => window.__xss)));

  await page.click('#btn-new');
  await page.fill('.project-form input[maxlength="60"]', 'To delete');
  check('form checklist shows what is missing', /Complete the card for \+10 \$EDZ/.test(await page.textContent('.project-form .edz-bonus')));
  await page.waitForTimeout(1500); // let the counter finish its animation
  const beforeBare = await edzValue();
  await page.getByRole('button', { name: 'Save project' }).click();
  await page.waitForSelector('.project-form', { state: 'detached' });
  check('project with just a name still earns +2 $EDZ', await waitEdz(beforeBare + 2), `${beforeBare} -> ${await edzValue()}`);
  await page.locator('.p-card', { hasText: 'To delete' }).click();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Delete project' }).click();
  check('delete confirm warns a young card loses its $EDZ', /younger than 60 days lose the \$EDZ/.test(await page.textContent('.overlay:last-of-type')) && /0 days old/.test(await page.textContent('.overlay:last-of-type')));
  await page.click('.overlay:last-of-type .btn-danger');
  await page.waitForSelector('.toast >> text=Project deleted');
  await page.keyboard.press('Escape').catch(() => {});
  await page.click('.edz-how');
  check('How to earn: rules, activity and no-value disclaimer', /Complete project card/.test(await page.textContent('.modal')) && /no monetary value/.test(await page.textContent('.modal')));
  check('How to earn: 300 cards and 60-day delete note', /300 project cards/.test(await page.textContent('.modal')) && /within 60 days/.test(await page.textContent('.modal')) && /day 61/.test(await page.textContent('.modal')));
  await page.screenshot({ path: path.join(OUT, '06b-edz-rules.png') });
  await page.keyboard.press('Escape');
  check('delete only from Edit, with confirmation', (await page.locator('.p-card', { hasText: 'To delete' }).count()) === 0);

  const statsText = (await page.textContent('#stats')).replace(/\s+/g, ' ');
  check('stats: 2 active projects, 1 ready to claim', /Active projects ?2/i.test(statsText) && statsText.includes('1 ready to claim'), statsText.slice(0, 120));
  check('stats: net result $520.50', statsText.includes('$520.50'));
  check('no Upcoming box and no Next deadline tile', (await page.locator('#upcoming-list, .sec-upcoming, #cal-slot').count()) === 0 && !/deadline/i.test(statsText), statsText.slice(0, 200));
  await page.screenshot({ path: path.join(OUT, '06-dashboard.png'), fullPage: true });

  check('guide progress after using the app', /[4-6] of 7 done/.test(await page.textContent('#guide')), (await page.textContent('#guide .guide-sub')));
  await page.click('#guide .guide-toggle');
  check('guide Hide collapses it and turns into Show', (await page.locator('#guide .guide-steps').count()) === 0 && (await page.textContent('#guide .guide-toggle')).trim() === 'Show' && !(await page.locator('#guide').isHidden()));
  await page.click('#guide .guide-toggle');
  check('guide Show expands it again', (await page.locator('#guide .guide-steps li').count()) === 7 && (await page.textContent('#guide .guide-toggle')).trim() === 'Hide');
  await page.click('#guide .guide-toggle');

  // ---------- support / donation ----------
  await page.click('#btn-support');
  const supportText = await page.textContent('#support');
  const addrs = await page.$$eval('#support [data-address]', (n) => n.map((x) => x.dataset.address));
  check('support (side column): BTC and ETH addresses with +1,000 $EDZ', addrs.includes('bc1p7gwjm8qjmp46rkae3kn7yuvwmfzw74c6weu5za3kpug9vh4xm74q9vaks8')
    && addrs.includes('0xa69dC775d4b6D35f9F84438F7Ec5a3aFd0e31b0b') && supportText.includes('+1,000 $EDZ') && (await page.locator('aside #support').count()) === 1);
  check('to-do, invites and support are in the side column', (await page.locator('aside #today-row').count()) === 1 && (await page.locator('aside #invite').count()) === 1);
  await page.locator('.tile-btc').getByRole('button', { name: 'QR code' }).click();
  check('QR code rendered', (await page.locator('.tile-btc .qr svg path').count()) === 1);
  await page.screenshot({ path: path.join(OUT, '06c-support.png'), fullPage: false });
  const beforeDonation = await edzValue();
  await page.evaluate(() => sessionStorage.setItem('calls', ''));
  await page.getByRole('button', { name: 'Donate ETH' }).click();
  await page.waitForSelector('.modal .amount-info:not(:has-text("Loading"))');
  check('ETH form: default $25 converted at the live price', /0\.008334 ETH/.test(await page.textContent('.modal .amount-info')), await page.textContent('.modal .amount-info'));
  await page.fill('.modal .amount-input', '5');
  check('too small: refused without showing any number', /too small for the bonus/.test(await page.textContent('.modal .amount-info'))
    && !/\$\d|\d+(\.\d+)? ?(ETH|BTC)/.test(await page.textContent('.modal .amount-info')) && await page.locator('.modal .donate-get').isDisabled());
  await page.fill('.modal .amount-input', '250000');
  const note = await page.textContent('#support .support-note');
  check('support note: no minimum or maximum, the user decides', /Every donation helps/.test(note) && !/\bfrom\b|\bto \d|min|max|\d+(\.\d+)? ?(ETH|BTC)/i.test(note), note);
  const dialogText = await page.textContent('.modal');
  check('donation dialog shows no min/max range', !/From \$|Minimum|Maximum|\$7 |200,000/.test(dialogText) && /You decide how much/.test(dialogText));
  check('too large: refused without showing any number', /too large/.test(await page.textContent('.modal .amount-info')) && await page.locator('.modal .donate-get').isDisabled());
  await page.locator('.modal .seg-btn', { hasText: 'ETH' }).click();
  await page.fill('.modal .amount-input', '0.01');
  check('amount typed in ETH shows the USD value', /\$30/.test(await page.textContent('.modal .amount-info')));
  await page.locator('.modal .seg-btn', { hasText: 'USD' }).click();
  await page.fill('.modal .amount-input', '7');
  await page.locator('.modal .chip', { hasText: 'Arbitrum' }).click();
  await page.click('.modal .donate-get');
  await page.waitForSelector('.modal .exact-amount');
  check('exact amount with identifying digits: $7 = 0.002334 ETH -> "Send exactly 0.002341234 ETH on Arbitrum"', /Send exactly\s*0\.002341234 ETH\s*on Arbitrum/.test(await page.textContent('.modal .exact-amount')),
    await page.textContent('.modal .exact-amount'));
  check('exact amount: address, QR and validity shown', (await page.textContent('.modal .addr-full')) === '0xa69dC775d4b6D35f9F84438F7Ec5a3aFd0e31b0b'
    && (await page.locator('.modal .qr-box svg').count()) === 1 && /any wallet\. Valid 48 h/.test(await page.textContent('.modal .exact-hint')));
  await page.screenshot({ path: path.join(OUT, '06d-donate-eth.png') });
  await page.fill('.modal input.mono', '0x' + 'cd'.repeat(32));
  await page.click('.modal .donate-verify');
  await page.waitForSelector('.modal .claim-box', { timeout: 8000 }).catch(() => {});
  check('donation verified: support claim dialog opens, points not yet added', (await page.locator('.modal .claim-box').count()) === 1 && (await edzValue()) === beforeDonation);
  await page.keyboard.press('Escape');
  check('support card shows "Claim +1,000"', /Claim \+1,000/.test(await page.textContent('#support .support-badge.claim')) && (await page.locator('#support .support-badge.claim').count()) === 1 && (await page.locator('#edz .edz-claim[data-claim="support"]').count()) === 1);
  await page.click('#support .support-badge.claim');
  await page.click('.modal .claim-btn');
  await page.waitForSelector('.support-badge.done', { timeout: 8000 }).catch(() => {});
  check('the site never asked the wallet for a transaction or a network switch', !/eth_sendTransaction|wallet_switchEthereumChain|wallet_addEthereumChain/.test(await page.evaluate(() => sessionStorage.getItem('calls') || '')));
  check('support claim: +1000 $EDZ and thank-you badge', await waitEdz(beforeDonation + 1000) && (await page.locator('.support-badge.done').count()) === 1, `${beforeDonation} -> ${await edzValue()}`);
  await page.waitForSelector('.claim-box', { state: 'detached', timeout: 5000 }).catch(() => {});
  // function missing on the server (e.g. deployed with another name) -> clear message
  await page.evaluate(() => { window.__mockFunctionMissing = true; });
  await page.getByRole('button', { name: 'Donate ETH' }).click();
  await page.fill('.modal input.mono', '0x' + 'ef'.repeat(32));
  await page.click('.modal .donate-verify');
  await page.waitForSelector('.toast.error >> text=verify-donation', { timeout: 5000 }).catch(() => {});
  check('missing Edge Function: message names "verify-donation"', (await page.locator('.toast.error', { hasText: 'named exactly "verify-donation"' }).count()) > 0);
  await page.evaluate(() => { window.__mockFunctionMissing = false; });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'I sent BTC' }).click();
  await page.waitForSelector('.modal .amount-info:not(:has-text("Loading"))');
  await page.fill('.modal .amount-input', '100');
  await page.click('.modal .donate-get');
  await page.waitForSelector('.modal .exact-amount');
  check('BTC: $100 = 100,000 sats -> exact 0.00100417 BTC, in the QR link too', /0\.00100417 BTC/.test(await page.textContent('.modal .exact-amount'))
    && (await page.getAttribute('.modal .btc-info a.btn', 'href')) === 'bitcoin:bc1p7gwjm8qjmp46rkae3kn7yuvwmfzw74c6weu5za3kpug9vh4xm74q9vaks8?amount=0.00100417',
    await page.textContent('.modal .exact-amount'));
  await page.click('.modal .exact-hint .link-btn');
  check('"Change amount" goes back to the amount field', await page.locator('.modal .amount-input').isVisible() && !(await page.locator('.modal .exact-amount').isVisible()));
  await page.screenshot({ path: path.join(OUT, '06e-donate-btc.png') });
  await page.fill('.modal input.mono', 'nope');
  await page.getByRole('button', { name: 'Verify donation' }).click();
  await page.waitForSelector('.toast.error >> text=transaction hash');
  check('bad BTC transaction id explained', true);
  await page.keyboard.press('Escape');

  // ---------- wallets ----------
  await page.click('#btn-wallets');
  await page.fill('.add-wallet input[name="address"]', 'not-an-address');
  await page.click('.add-wallet button[type="submit"]');
  await page.waitForSelector('.toast.error >> text=not a valid');
  check('invalid address rejected', true);
  await page.fill('.add-wallet input[name="address"]', '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM');
  check('chain auto-detected as Solana', (await page.inputValue('.add-wallet select')) === 'solana');
  await page.click('.add-wallet button[type="submit"]');
  await page.waitForSelector('.wallet-row >> text=9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM');
  check('login wallet shown as verified', (await page.locator('.wallet-row', { hasText: 'Login wallet' }).locator('.badge.ok').count()) === 1);
  await page.keyboard.press('Escape');

  // ---------- filters / persistence ----------
  await page.fill('#search', 'nothing-matches');
  check('search filters cards', (await page.locator('.p-card').count()) === 0);
  await page.fill('#search', '');
  await page.reload();
  await page.waitForSelector('#guide .guide-steps');
  check('guide expanded again after reopening the dashboard', (await page.textContent('#guide .guide-toggle')).trim() === 'Hide');
  await page.waitForSelector('.p-card');
  check('data persists after reload', (await page.locator('.p-card').count()) === 2);
  const metals = await page.$$eval('.p-card.nft', (n) => n.map((x) => (x.className.match(/metal-(\w+)/) || [])[1]));
  check('every card has a metal finish and the small "open" icon', metals.every(Boolean) && (await page.locator('.p-card.nft .nft-open svg').count()) === metals.length, metals.join(','));
  const heights = await page.$$eval('.p-card.nft', (n) => n.map((x) => Math.round(x.getBoundingClientRect().height)));
  check('all project cards have the same size (with or without tasks)', heights.length >= 2 && heights.every((h) => h === heights[0]), heights.join(','));
  check('project cards are NFT cards with serial, rarity and art', (await page.locator('.p-card.nft .nft-art .nft-serial').count()) === 2
    && (await page.locator('.p-card.nft.r-epic, .p-card.nft.r-legendary').count()) >= 1 && (await page.locator('.p-card.nft.r-common').count()) >= 1,
    await page.$$eval('.p-card', (n) => n.map((x) => x.className).join(' | ')));
  const firstCard = page.locator('.p-card.nft').first();
  await firstCard.scrollIntoViewIfNeeded();
  const box = await firstCard.boundingBox();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.move(box.x + box.width * 0.85, box.y + box.height * 0.2, { steps: 5 });
  await page.waitForTimeout(250);
  const tf = await firstCard.locator('.nft-inner').evaluate((n) => getComputedStyle(n).transform);
  check('NFT card tilts in 3D under the pointer', tf !== 'none' && tf.startsWith('matrix3d'), tf);
  await page.screenshot({ path: path.join(OUT, '08b-nft-cards.png') });
  await page.mouse.move(5, 5);
  check('ticked daily task still done after reload', (await page.locator('#today-list .task-row.done').count()) === 1);

  // ---------- invite & earn: link, post on X ----------
  await page.waitForSelector('#invite:not([hidden]) .invite-link');
  await page.click('#edz .edz-how');
  check('"How to earn" lists posts on X but not Connect X', /Post on X/.test(await page.textContent('.modal')) && !/Connect your X account/.test(await page.textContent('.modal')));
  await page.keyboard.press('Escape');
  const inviteLinkText = await page.textContent('#invite .invite-link .mono');
  const refCode = inviteLinkText.split('/r/')[1];
  check('invite section with personal link easydropzone.com/r/CODE', /^easydropzone\.com\/r\/[A-Z2-9]{7}$/.test(inviteLinkText), inviteLinkText);
  check('invite section has no stray "null" text', !/null/.test(await page.textContent('#invite')));
  // new account without a link: invite code can be typed by hand
  await page.click('#invite .invite-code summary');
  await page.fill('#invite .invite-code input', 'ZZZZ999');
  await page.click('#invite .invite-code .btn');
  await page.waitForSelector('#invite .invite-code .share-status:has-text("not valid")');
  await page.fill('#invite .invite-code input', refCode.toLowerCase());
  await page.click('#invite .invite-code .btn');
  await page.waitForSelector('#invite .invite-code .share-status:has-text("own invite code")');
  check('invite code by hand: unknown and own code refused with a clear message', true);
  check('invite section shows +50 / friend and 0/2 posts', /\+50 \/ friend/.test(await page.textContent('#invite')) && (await page.textContent('#invite .share-count')) === '0/2');
  check('no "Connect X" (no X Developer app needed), Post on X enabled', (await page.locator('#invite .connect-x, #invite .x-account').count()) === 0
    && !(await page.locator('#invite .share-row .share-x').isDisabled()));
  await page.evaluate(() => { window.open = (u) => { window.__opened = u; return null; }; });
  await page.click('#invite .share-row .share-x');
  const intent = await page.evaluate(() => window.__opened);
  check('Post on X opens the X composer with the invite link and code', intent.startsWith('https://x.com/intent/post?text=')
    && decodeURIComponent(intent).includes(`https://easydropzone.com/r/${refCode}`) && decodeURIComponent(intent).includes(`code ${refCode}`), intent);
  const beforeShare = await edzValue();
  await page.fill('#invite .share-verify input', 'https://x.com/nocode/status/1863000000000000001');
  await page.click('#invite .share-verify .btn');
  await page.waitForSelector('#invite .share-verify .share-status:has-text("invite")');
  check('post without the invite code is refused', /does not contain your invite/.test(await page.textContent('#invite .share-verify .share-status')));
  await page.fill('#invite .share-verify input', 'https://x.com/hunter/status/1863000000000000001');
  await page.click('#invite .share-verify .btn');
  await page.waitForSelector('#invite .share-count:has-text("1/2")');
  check('verified post on X: +10 $EDZ, 1/2', await waitEdz(beforeShare + 10), `${beforeShare} -> ${await edzValue()}`);
  await page.click('#invite .share-row .link-btn');
  await page.fill('#invite .share-verify input', 'https://x.com/hunter/status/1863000000000000002');
  await page.click('#invite .share-verify .btn');
  await page.waitForSelector('#invite .share-count:has-text("2/2")');
  check('second post: +10 more, then the button is disabled (max 2)', await waitEdz(beforeShare + 20) && await page.locator('#invite .share-row .share-x').isDisabled()
    && (await page.locator('#invite .share-verify').count()) === 0);
  await page.locator('#invite').scrollIntoViewIfNeeded();
  check('invite section after 2 posts has no stray "null" text', !/null/.test(await page.textContent('#invite')));
  await page.screenshot({ path: path.join(OUT, '09-invite.png') });

  // ---------- mobile ----------
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path.join(OUT, '07-mobile.png'), fullPage: true });
  await page.click('.p-card');
  await page.waitForSelector('.view');
  await page.screenshot({ path: path.join(OUT, '08-mobile-card.png'), fullPage: true });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1360, height: 900 });

  // ---------- many cards: paged drawing, and > 1000 tasks are all loaded ----------
  const backup = await page.evaluate(() => {
    const k = '__mock_supabase__';
    const raw = localStorage.getItem(k);
    const st = JSON.parse(raw);
    const uid = st.session.user.id;
    for (let i = 0; i < 60; i++) {
      const id = `bulk-${i}`;
      st.tables.projects.push({ id, user_id: uid, project_name: `Bulk ${i}`, status: 'farming', tags: [], links: [], wallets: [], cost_usd: 0, reward_usd: 0, created_at: new Date(2026, 0, 1, 0, i).toISOString(), updated_at: new Date().toISOString() });
      for (let j = 0; j < 20; j++) st.tables.tasks.push({ id: `bt-${i}-${j}`, user_id: uid, project_id: id, title: `T${j}`, recurrence: 'once', streak: 0, position: j, last_done_at: null, prev_done_at: null, due_at: null, created_at: new Date().toISOString() });
    }
    localStorage.setItem(k, JSON.stringify(st));
    return raw;
  });
  await page.reload();
  await page.waitForSelector('#layout:not([hidden])');
  await page.waitForSelector('.more-cards');
  const tasksTile = (await page.textContent('#stats')).replace(/\s+/g, ' ');
  check('62 cards: 48 drawn + "Show 14 more"', (await page.locator('.p-card').count()) === 48 && /Show 14 more/.test(await page.textContent('.more-cards')));
  check('more than 1000 tasks are all loaded (paged reads)', /Tasks ?1203/.test(tasksTile), tasksTile.slice(0, 160));
  await page.click('.more-cards .btn');
  check('Show more draws the rest', (await page.locator('.p-card').count()) === 62 && (await page.locator('.more-cards').count()) === 0);
  await page.evaluate((raw) => localStorage.setItem('__mock_supabase__', raw), backup);
  await page.reload();
  await page.waitForSelector('#layout:not([hidden])');

  // ---------- logout + Phantom (Solana) ----------
  await page.click('#btn-logout');
  await page.click('.modal-foot .btn-primary');
  await page.waitForURL(`${base}/`);
  // a friend opens the invite link
  await page.goto(`${base}/r/${refCode}`);
  await page.waitForTimeout(400);
  check('invite link /r/CODE lands on the home and keeps the code', page.url() === `${base}/`
    && JSON.parse(await page.evaluate(() => localStorage.getItem('edz:ref'))).code === refCode, page.url());
  check('invited visitor sees the +50 $EDZ message', /You were invited/.test(await page.textContent('.toast').catch(() => '')));
  await page.click('#btn-connect');
  await page.click('.wallet-btn[data-wallet="solana:phantom"]');
  await page.waitForURL('**/dashboard', { timeout: 8000 });
  await page.waitForSelector('#layout:not([hidden])');
  const siws = await page.evaluate(() => sessionStorage.getItem('siws') || '');
  check('Phantom gets a standard SIWS message (URI, Version, Nonce, Issued At; no Chain ID)', /^[^\n]+ wants you to sign in with your Solana account:\n7xKX\w+\n\nSign in to EasyDropZone[^\n]*\n\nURI: http:\/\/[^\n]+\/\nVersion: 1\nNonce: [0-9a-f]{24}\nIssued At: \d{4}-/.test(siws) && !/Chain ID/.test(siws), siws);
  check('Phantom sign-in: connect + signMessage (no signIn), separate account', (await page.locator('.p-card').count()) === 0 && (await page.textContent('#account')).includes('Solana'));
  await page.waitForSelector('#invite .invite-note');
  check('invited friend: invite accepted, bonus pending until the first card', /create your first project card/i.test(await page.textContent('#invite .invite-note'))
    && (await page.evaluate(() => localStorage.getItem('edz:ref'))) === null);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1500); // counter animation
  const friendBefore = await edzValue();
  check('invited friend: no invite-code box (already joined by link)', (await page.locator('#invite .invite-code').count()) === 0);
  await page.click('#btn-new');
  await page.waitForSelector('.project-form');
  await page.fill('.project-form input[maxlength="60"]', 'Jupiter');
  await page.getByRole('button', { name: 'Save project' }).click();
  await page.waitForSelector('.project-form', { state: 'detached' });
  check('friend creates an INCOMPLETE card: +2 created +50 invite bonus', await waitEdz(friendBefore + 52), `${friendBefore} -> ${await edzValue()}`);
  await page.waitForSelector('#invite:not(:has(.invite-note))', { timeout: 4000 }).catch(() => {});
  check('invite note gone after the bonus', (await page.locator('#invite .invite-note').count()) === 0);

  // ---------- home with an open session: no silent re-entry, switch account ----------
  await page.goto(`${base}/`);
  await page.waitForTimeout(600);
  check('home does not jump into the previous account', page.url() === `${base}/`, page.url());
  await page.click('#btn-connect');
  check('connect offers "Continue as" the current account', /Continue as/.test(await page.textContent('.modal')));
  await page.click('.wallet-btn[data-wallet="evm:io.metamask"]');
  await page.waitForURL('**/dashboard', { timeout: 8000 });
  await page.waitForSelector('#layout:not([hidden])');
  await page.waitForSelector('.p-card');
  check('switching to the EVM account shows that account\'s own data', (await page.locator('.p-card').count()) === 2 && (await page.textContent('#account')).includes('EVM'),
    `${await page.locator('.p-card').count()} cards · ${await page.textContent('#account')}`);
  await page.waitForSelector('#invite .invite-stats');
  check('inviter: 1 invited, 1 verified, +50 referral (+20 posts) earned', /1\s*invited/.test(await page.textContent('#invite .invite-stats'))
    && /1\s*verified/.test(await page.textContent('#invite .invite-stats')) && /\+70/.test(await page.textContent('#invite .invite-stats')),
    await page.textContent('#invite .invite-stats'));

  // ---------- privacy page, no repository links ----------
  await page.goto(`${base}/`);
  check('home footer links to /privacy and not to GitHub', (await page.locator('footer a[href="/privacy"]').count()) === 1 && (await page.locator('a[href*="github.com"]').count()) === 0);
  await page.goto(`${base}/it`);
  check('Italian footer: Privacy link', (await page.locator('footer a[href="/privacy"]').count()) === 1);
  await page.goto(`${base}/privacy`);
  check('privacy page: contact e-mail, no trackers, canonical', /privacy@easydropzone\.com/.test(await page.textContent('main')) && /no analytics/i.test(await page.textContent('main'))
    && (await page.getAttribute('link[rel="canonical"]', 'href')) === 'https://easydropzone.com/privacy');
  check('no JavaScript errors', errors.length === 0, errors.join(' | '));

  await browser.close();
  server.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

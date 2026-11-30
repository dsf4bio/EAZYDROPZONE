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
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const file = path.join(ROOT, p === '/' ? 'index.html' : p);
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    }).listen(0, '127.0.0.1', () => resolve(server));
  });
}

// Fake wallets injected before any page script runs.
const FAKE_WALLETS = `
  (() => {
    const evm = {
      isMetaMask: true,
      async request({ method }) {
        window.__walletCalls = (window.__walletCalls || []).concat(method);
        if (method === 'eth_requestAccounts') return ['0xAbCdEf0123456789aBcDeF0123456789AbCdEf01'];
        if (method === 'eth_chainId') return '0x1';
        if (method === 'personal_sign') return '0x' + '11'.repeat(65);
        throw new Error('unsupported ' + method);
      },
    };
    const info = { uuid: 'test-uuid', name: 'MetaMask', rdns: 'io.metamask',
      icon: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"%3E%3Crect width="10" height="10" fill="%23f6851b"/%3E%3C/svg%3E' };
    const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider: evm }) }));
    window.addEventListener('eip6963:requestProvider', announce);
    window.phantom = { solana: { isPhantom: true,
      async signIn() { return { address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', signedMessage: new Uint8Array([1]), signature: new Uint8Array(64) }; } } };
  })();
`;

const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`); };

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined });
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, colorScheme: 'dark' });
  await context.route('https://esm.sh/@supabase/supabase-js@2', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(__dirname, 'mock-supabase.js'), 'utf8') }));
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
  await context.addInitScript(FAKE_WALLETS);

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_FAILED|fonts/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', (d) => { errors.push('unexpected dialog: ' + d.message()); d.dismiss(); });

  // ---------- login page ----------
  await page.goto(`${base}/index.html`);
  await page.waitForSelector('.wallet-btn');
  const walletNames = await page.$$eval('.wallet-btn .w-name', (n) => n.map((x) => x.textContent));
  check('login lists EVM (EIP-6963) and Solana wallets', walletNames.includes('MetaMask') && walletNames.includes('Phantom'), walletNames.join(', '));
  await page.screenshot({ path: path.join(OUT, '01-login.png') });

  await page.click('.wallet-btn[data-wallet="evm:io.metamask"]');
  await page.waitForURL('**/dashboard.html');
  await page.waitForSelector('#stats:not([hidden])');
  const calls = await page.evaluate(() => window.__walletCalls || []);
  check('EVM sign-in uses personal_sign (message signature, no transaction)', !calls.includes('eth_sendTransaction'), calls.join(','));
  check('account chip shows short login address', (await page.textContent('#account')).includes('0xAbCd…Ef01'));
  await page.screenshot({ path: path.join(OUT, '02-dashboard-empty.png') });

  // ---------- create a project (with hostile input) ----------
  await page.click('#btn-new');
  await page.fill('.modal input[maxlength="60"]', '<img src=x onerror="window.__xss=1">Lighter');
  await page.fill('.modal input[list="chain-options"]', 'Ethereum');
  await page.fill('.modal input[list="category-options"]', 'Perp DEX');
  const in2days = new Date(Date.now() + 2 * 86400000);
  const pad = (n) => String(n).padStart(2, '0');
  await page.fill('.modal input[type="datetime-local"]', `${in2days.getFullYear()}-${pad(in2days.getMonth() + 1)}-${pad(in2days.getDate())}T18:00`);
  await page.fill('.modal input[list="deadline-labels"]', 'Snapshot');
  await page.fill('.modal input[placeholder="Season 2"]', 'Season 2');
  await page.locator('.modal .field', { hasText: 'Points' }).locator('input').fill('125400');
  await page.locator('.modal .field', { hasText: 'Costs' }).locator('input').fill('84.5');
  await page.locator('.modal .field', { hasText: 'Links' }).getByRole('button', { name: 'Add' }).click();
  await page.fill('.modal input[type="url"]', 'javascript:alert(1)');
  await page.click('.modal-foot .btn-primary');
  await page.waitForSelector('.toast.error');
  check('javascript: links are rejected', (await page.textContent('.toast.error')).includes('Not a valid web link'));
  await page.fill('.modal input[type="url"]', 'app.lighter.xyz/trade');
  await page.locator('.modal .field', { hasText: 'Wallets used' }).getByRole('button', { name: 'Add' }).click();
  await page.fill('.modal input[list="my-wallets"]', '0xabcdef0123456789abcdef0123456789abcdef01');
  await page.click('.modal-foot .btn-primary');
  await page.waitForSelector('.modal .add-task');
  check('project created and detail opens', true);

  // ---------- tasks ----------
  const addTask = async (title, rec, due) => {
    await page.fill('.modal .add-task input[type="text"]', title);
    await page.selectOption('.modal .add-task select', rec);
    if (due) await page.fill('.modal .add-task input[type="datetime-local"]', due);
    await page.click('.modal .add-task button[type="submit"]');
    await page.waitForFunction((t) => [...document.querySelectorAll('.modal .t-title')].some((n) => n.textContent === t), title);
  };
  await addTask('Daily trade', 'daily');
  await addTask('Bridge to Arbitrum', 'weekly');
  const tomorrow = new Date(Date.now() + 86400000);
  await addTask('Verify official claim link', 'once', `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}T12:00`);
  await page.locator('.modal .task-row', { hasText: 'Daily trade' }).locator('input.check').check();
  await page.waitForSelector('.modal .task-row.done');
  await page.screenshot({ path: path.join(OUT, '03-project-detail.png') });
  check('no script injection from project name', !(await page.evaluate(() => window.__xss)));
  check('empty optional fields are not printed as "null"', !/\bnull\b/.test(await page.textContent('.modal-body')));
  const linkHref = await page.getAttribute('.modal .link-list a', 'href');
  check('link normalised to https', linkHref === 'https://app.lighter.xyz/trade', linkHref);
  await page.keyboard.press('Escape');

  // second project, claimable, with reward
  await page.click('#btn-new');
  await page.fill('.modal input[maxlength="60"]', 'Jupiter');
  await page.selectOption('.modal select', 'claimable');
  await page.fill('.modal input[list="chain-options"]', 'Solana');
  await page.locator('.modal .field', { hasText: 'Rewards' }).locator('input').fill('640');
  await page.locator('.modal .field', { hasText: 'Costs' }).locator('input').fill('35');
  await page.click('.modal-foot .btn-primary');
  await page.waitForSelector('.modal .add-task');
  await addTask('Claim before window closes', 'once', `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}T20:00`);
  await page.keyboard.press('Escape');

  const statsText = await page.textContent('#stats');
  check('stats: 2 active projects', /Active projects\s*2/.test(statsText), statsText.replace(/\s+/g, ' ').slice(0, 160));
  check("stats: today's tasks 1/4", statsText.includes('1/4'));
  check('stats: net result $520.50', statsText.includes('$520.50'));
  const upcoming = await page.textContent('#upcoming-list');
  check('upcoming shows snapshot deadline', upcoming.includes('Snapshot'));
  await page.screenshot({ path: path.join(OUT, '04-dashboard.png'), fullPage: true });

  // ---------- wallets ----------
  await page.click('#btn-wallets');
  await page.fill('.add-wallet input[name="address"]', 'not-an-address');
  await page.click('.add-wallet button[type="submit"]');
  await page.waitForSelector('.toast.error >> text=not a valid');
  check('invalid address rejected', true);
  await page.fill('.add-wallet input[name="address"]', '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU');
  check('chain auto-detected as Solana', (await page.inputValue('.add-wallet select')) === 'solana');
  await page.fill('.add-wallet input[placeholder="Label (optional)"]', 'Phantom main');
  await page.click('.add-wallet button[type="submit"]');
  await page.waitForSelector('.wallet-row >> text=Phantom main');
  const verified = await page.locator('.wallet-row', { hasText: 'Login wallet' }).locator('.badge.ok').count();
  check('login wallet shown as verified', verified === 1);
  await page.screenshot({ path: path.join(OUT, '05-wallets.png') });
  await page.keyboard.press('Escape');

  // ---------- filters / search / persistence ----------
  await page.fill('#search', 'jup');
  check('search filters cards', (await page.locator('.p-card').count()) === 1);
  await page.fill('#search', '');
  await page.reload();
  await page.waitForSelector('.p-card');
  check('data persists after reload', (await page.locator('.p-card').count()) === 2);
  check('daily task still ticked after reload', (await page.locator('#today-list .task-row.done').count()) === 1);

  // ---------- mobile ----------
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path.join(OUT, '06-mobile.png'), fullPage: true });

  // ---------- logout + Solana login ----------
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.click('#btn-logout');
  await page.click('.modal-foot .btn-primary');
  await page.waitForURL('**/index.html');
  await page.click('.wallet-btn[data-wallet="solana:phantom"]');
  await page.waitForURL('**/dashboard.html');
  await page.waitForSelector('#stats:not([hidden])');
  check('Phantom (Solana) sign-in works and is a separate account', (await page.locator('.p-card').count()) === 0 && (await page.textContent('#account')).includes('Solana'));

  check('no JavaScript errors', errors.length === 0, errors.join(' | '));

  await browser.close();
  server.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

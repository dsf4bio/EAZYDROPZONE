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
// Phantom behaves like the real one: signIn() exists (the app must NOT use it),
// connect() is required, and signMessage() returns { signature } instead of bytes.
const FAKE_WALLETS = `
  (() => {
    const evm = {
      isMetaMask: true,
      async request({ method }) {
        sessionStorage.setItem('calls', (sessionStorage.getItem('calls') || '') + method + ',');
        if (method === 'eth_accounts') return [];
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
    const pk = { toBase58: () => '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' };
    const phantom = {
      isPhantom: true, isConnected: false, publicKey: null,
      async connect() { this.isConnected = true; this.publicKey = pk; return { publicKey: pk }; },
      async signIn() { throw new Error('signIn should not be used'); },
      async signMessage() { return { signature: new Uint8Array(64), publicKey: pk }; },
    };
    window.phantom = { solana: phantom };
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
  await context.route('https://api.llama.fi/protocols', (route) =>
    route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: fs.readFileSync(path.join(__dirname, 'fixtures/protocols.json'), 'utf8') }));
  await context.route(/icons\.llamao\.fi/, (route) => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#0b6"/><circle cx="5" cy="5" r="3" fill="#fff"/></svg>' }));
  await context.addInitScript(FAKE_WALLETS);

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_FAILED|fonts/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', (d) => { errors.push('unexpected dialog: ' + d.message()); d.dismiss(); });

  // ---------- login page: one button → EVM / Solana ----------
  await page.goto(`${base}/index.html`);
  check('login page has a single connect button', (await page.locator('.login-card .btn-connect').count()) === 1 && (await page.locator('.login-card .wallet-btn').count()) === 0);
  await page.screenshot({ path: path.join(OUT, '01-login.png') });
  await page.click('#btn-connect');
  await page.waitForSelector('.wallet-btn');
  check('connect modal shows EVM wallets first', (await page.textContent('.wallet-list')).includes('MetaMask'));
  await page.click('.net-tab[data-network="solana"]');
  check('Solana tab lists Phantom', (await page.textContent('.wallet-list')).includes('Phantom'));
  await page.screenshot({ path: path.join(OUT, '02-connect-modal.png') });
  await page.click('.net-tab[data-network="evm"]');
  await page.click('.wallet-btn[data-wallet="evm:io.metamask"]');
  await page.waitForURL('**/dashboard.html');
  await page.waitForSelector('#stats:not([hidden])');
  const calls = (await page.evaluate(() => sessionStorage.getItem('calls') || '')).split(',');
  check('EVM sign-in uses personal_sign (no transaction)', calls.includes('personal_sign') && !calls.includes('eth_sendTransaction'), calls.join(' '));
  check('account chip shows short login address', (await page.textContent('#account')).includes('0xAbCd…Ef01'));

  // ---------- quick add from catalog ----------
  await page.click('#btn-new');
  await page.waitForSelector('.qa-row');
  const suggestions = await page.$$eval('.qa-row .qa-name', (n) => n.map((x) => x.textContent));
  check('empty search suggests tokenless protocols by TVL (no CEX, no chains)', suggestions[0] === 'Lighter' && suggestions.includes('Variational') && !suggestions.includes('Ethereum') && !suggestions.includes('Binance CEX'), suggestions.join(', '));
  await page.fill('.qa-input', 'light');
  await page.waitForSelector('.qa-row[data-slug="lighter"]');
  await page.screenshot({ path: path.join(OUT, '03-quick-add.png') });
  await page.click('.qa-row[data-slug="lighter"]');
  await page.waitForSelector('.modal .add-task');
  const titles = await page.$$eval('.modal .t-title', (n) => n.map((x) => x.textContent));
  check('one click: project + suggested tasks for a perp DEX', titles.includes('Trade on Lighter') && titles.length === 3, titles.join(' | '));
  const detail = await page.textContent('.modal-body');
  check('auto-filled chain, category, token status, link', detail.includes('Ethereum') && detail.includes('Derivatives') && detail.includes('No token yet') && detail.includes('lighter.xyz'));
  check('login wallet assigned automatically', detail.includes('0xabcd…ef01'));
  await page.locator('.modal .task-row', { hasText: 'Trade on Lighter' }).locator('input.check').check();
  await page.waitForSelector('.modal .task-row.done');
  await page.screenshot({ path: path.join(OUT, '04-project-detail.png') });

  // edit: only name/status/deadline visible, the rest folded
  await page.click('.modal-foot .btn-primary'); // Edit
  await page.waitForTimeout(150); // let the form's autofocus settle
  check('edit form keeps advanced fields folded', !(await page.locator('.modal details.more').evaluate((d) => d.open)));
  const in2days = new Date(Date.now() + 2 * 86400000);
  const pad = (n) => String(n).padStart(2, '0');
  await page.fill('.modal input[type="datetime-local"]', `${in2days.getFullYear()}-${pad(in2days.getMonth() + 1)}-${pad(in2days.getDate())}T18:00`);
  await page.fill('.modal input[list="deadline-labels"]', 'Snapshot');
  await page.click('.modal details.more summary');
  await page.locator('.modal .field', { hasText: 'Costs' }).locator('input').fill('84.5');
  await page.locator('.modal .field', { hasText: 'Links' }).getByRole('button', { name: 'Add' }).click();
  await page.locator('.modal input[type="url"]').last().fill('javascript:alert(1)');
  await page.click('.modal-foot .btn-primary');
  await page.waitForSelector('.toast.error');
  check('javascript: links are rejected', (await page.textContent('.toast.error')).includes('Not a valid web link'));
  await page.locator('.modal .dyn-row', { has: page.locator('input[type="url"]') }).last().getByRole('button', { name: 'Remove' }).click();
  await page.click('.modal-foot .btn-primary');
  await page.waitForSelector('.modal .add-task');
  await page.keyboard.press('Escape');

  // ---------- paste a link ----------
  await page.click('#btn-new');
  await page.fill('.qa-input', 'https://app.variational.io/trade');
  await page.waitForSelector('.qa-row[data-slug="variational"]');
  check('pasted website matched to protocol', (await page.locator('.qa-row').first().getAttribute('data-slug')) === 'variational');
  await page.press('.qa-input', 'Enter');
  await page.waitForSelector('.modal .add-task');
  check('Enter adds the top match', (await page.textContent('.modal-head h2')) === 'Variational');
  await page.keyboard.press('Escape');

  // ---------- not in catalog: manual, hostile name ----------
  await page.click('#btn-new');
  await page.fill('.qa-input', '<img src=x onerror="window.__xss=1">Testnet');
  await page.waitForSelector('.qa-manual');
  await page.click('.qa-manual');
  await page.waitForSelector('.modal .add-task');
  check('no script injection from project name', !(await page.evaluate(() => window.__xss)));
  check('empty optional fields are not printed as "null"', !/\bnull\b/.test(await page.textContent('.modal-body')));
  await page.keyboard.press('Escape');

  // ---------- token project, quick status change ----------
  await page.click('#btn-new');
  await page.fill('.qa-input', 'jupiter perp');
  await page.waitForSelector('.qa-row[data-slug="jupiter-perpetual-exchange"]');
  await page.click('.qa-row[data-slug="jupiter-perpetual-exchange"]');
  await page.waitForSelector('.modal .status-select');
  check('existing token shown', (await page.textContent('.modal-body')).includes('$JUP'));
  await page.selectOption('.modal .status-select', 'claimable');
  await page.waitForSelector('.toast >> text=Status: Claimable');
  await page.click('.modal-foot .btn-primary'); // Edit
  await page.waitForTimeout(150);
  await page.click('.modal details.more summary');
  await page.locator('.modal .field', { hasText: 'Rewards' }).locator('input').fill('640');
  await page.locator('.modal .field', { hasText: 'Costs' }).locator('input').fill('35');
  await page.click('.modal-foot .btn-primary');
  await page.waitForSelector('.modal .add-task');
  await page.keyboard.press('Escape');

  // duplicate guard
  await page.click('#btn-new');
  await page.fill('.qa-input', 'lighter');
  await page.waitForSelector('.qa-row[data-slug="lighter"] .badge');
  check('already-added protocol is marked, not duplicated', (await page.textContent('.qa-row[data-slug="lighter"] .badge')) === 'Added');
  await page.keyboard.press('Escape');

  const statsText = (await page.textContent('#stats')).replace(/\s+/g, ' ');
  check('stats: 4 active projects, 1 ready to claim', /Active projects ?4/i.test(statsText) && statsText.includes('1 ready to claim'), statsText.slice(0, 120));
  const todayRows = await page.locator('#today-list .task-row').count();
  const dailyRows = await page.locator('#today-list > .task-row').count();
  check("stats: today's tasks = daily/due list, weekly counted apart", statsText.includes(`1/${dailyRows}`) && /this week/.test(statsText), `${dailyRows} daily rows, ${todayRows} total`);
  check('stats: net result $520.50', statsText.includes('$520.50'));
  check('upcoming shows snapshot deadline', (await page.textContent('#upcoming-list')).includes('Snapshot'));
  check('edited name kept', (await page.locator('.p-name', { hasText: /^Lighter$/ }).count()) === 1);
  check('"This week" folded when it has many tasks', !(await page.locator('#today-list details.week').evaluate((d) => d.open)));
  await page.screenshot({ path: path.join(OUT, '05-dashboard.png'), fullPage: true });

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
  await page.fill('#search', 'vari');
  check('search filters cards', (await page.locator('.p-card').count()) === 1);
  await page.fill('#search', '');
  await page.reload();
  await page.waitForSelector('.p-card');
  check('data persists after reload', (await page.locator('.p-card').count()) === 4);
  check('ticked daily task still done after reload', (await page.locator('#today-list .task-row.done').count()) === 1);

  // ---------- mobile ----------
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path.join(OUT, '06-mobile.png'), fullPage: true });
  await page.setViewportSize({ width: 1360, height: 900 });

  // ---------- logout + Phantom (Solana) ----------
  await page.click('#btn-logout');
  await page.click('.modal-foot .btn-primary');
  await page.waitForURL('**/index.html');
  await page.click('#btn-connect');
  await page.click('.net-tab[data-network="solana"]');
  await page.click('.wallet-btn[data-wallet="solana:phantom"]');
  await page.waitForURL('**/dashboard.html', { timeout: 8000 });
  await page.waitForSelector('#stats:not([hidden])');
  check('Phantom sign-in: connect + signMessage (no signIn), separate account', (await page.locator('.p-card').count()) === 0 && (await page.textContent('#account')).includes('Solana'));

  check('no JavaScript errors', errors.length === 0, errors.join(' | '));

  await browser.close();
  server.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

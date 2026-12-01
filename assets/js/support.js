// "Support the project": BTC / ETH donation card, one-click ETH donation from
// the wallet, BTC by QR / address, on-chain verification → +1000 $EDZ once.
import { supabase } from './supabase.js?v=202612012001';
import { el, icon, toast, openModal, copyText, shortAddress, friendlyError } from './ui.js?v=202612012001';
import { findConnectedEvmWallet } from './wallets.js?v=202612012001';
import { claimableOf, openClaim } from './edz.js?v=202612012001';

export const DONATION = {
  btc: 'bc1p7gwjm8qjmp46rkae3kn7yuvwmfzw74c6weu5za3kpug9vh4xm74q9vaks8',
  evm: '0xa69dC775d4b6D35f9F84438F7Ec5a3aFd0e31b0b',
  minUsd: 7, // ~7 USD minimum for the bonus (checked again on the server)
  maxUsd: 200000, // maximum accepted by the donation form
  minEth: 0.001, // fallback minimums when no live price is available
  minBtc: 0.00005,
};
const USD_PRESETS = [7, 25, 100, 500];
export const SUPPORT_BONUS = 1000; // $EDZ, once per account (public.edz_claim)
const fmtUsd = (n) => `$${Number(n).toLocaleString('en-US', { maximumFractionDigits: n < 1000 ? 2 : 0 })}`;

const NETWORKS = {
  ethereum: { label: 'Ethereum', chainId: '0x1' },
  base: { label: 'Base', chainId: '0x2105', add: { chainName: 'Base', rpcUrls: ['https://mainnet.base.org'], blockExplorerUrls: ['https://basescan.org'] } },
  arbitrum: { label: 'Arbitrum', chainId: '0xa4b1', add: { chainName: 'Arbitrum One', rpcUrls: ['https://arb1.arbitrum.io/rpc'], blockExplorerUrls: ['https://arbiscan.io'] } },
  optimism: { label: 'Optimism', chainId: '0xa', add: { chainName: 'OP Mainnet', rpcUrls: ['https://mainnet.optimism.io'], blockExplorerUrls: ['https://optimistic.etherscan.io'] } },
};

const REASONS = {
  sender_not_linked: 'This transaction was sent from a wallet that is not linked to your account. Add it in Wallets and try again.',
  wrong_recipient: 'This transaction was not sent to the EasyDropZone donation address.',
  below_minimum: `The amount is below the minimum for the bonus (about ${fmtUsd(DONATION.minUsd)} in ETH or BTC).`,
  tx_not_found: 'Transaction not found on this mainnet. Check the network and the hash (testnet transactions are not accepted).',
  wrong_network: 'Only mainnet donations count: Ethereum, Base, Arbitrum, Optimism or Bitcoin. Testnets (Sepolia, Holesky, Base Sepolia, Bitcoin testnet/signet…) are not accepted.',
  tx_failed: 'This transaction failed on-chain.',
  tx_already_used: 'This transaction was already used by another account.',
  bad_tx_hash: 'That does not look like a transaction hash.',
  unsupported_chain: 'This network is not supported.',
  chain_unreachable: 'The blockchain could not be reached right now. Try again in a minute.',
};

let ctx = { onDonated: () => {}, getState: () => ({ wallets: [], user: null }), addWallet: async () => {} };

export function initSupport(container, options) {
  ctx = { ...ctx, ...options };
  renderCard(container, {});
  return { update: (summary) => renderCard(container, summary || {}) };
}

// ---------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------
function coin(kind) {
  return el('span', { class: `token token-${kind}`, 'aria-hidden': 'true' },
    el('span', { class: 'token-inner' }, el('span', { class: 'token-face' }, kind === 'btc' ? '₿' : 'Ξ')));
}

function qr(text, size = 148) {
  const box = el('div', { class: 'qr', role: 'img', 'aria-label': `QR code: ${text}` });
  if (typeof window.qrcode !== 'function') return box;
  const q = window.qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  const cell = size / (n + 8);
  let path = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) path += `M${(c + 4) * cell} ${(r + 4) * cell}h${cell}v${cell}h-${cell}z`;
  box.innerHTML = `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="10" fill="#fff"/><path d="${path}" fill="#05060d"/></svg>`;
  return box;
}

function addressRow(kind) {
  const address = kind === 'btc' ? DONATION.btc : DONATION.evm;
  const label = kind === 'btc' ? 'Bitcoin' : 'Ethereum & L2s';
  const qrBox = el('div', { class: 'tile-qr', hidden: true }, qr(kind === 'btc' ? `bitcoin:${address}` : address, 132));
  const qrBtn = el('button', {
    class: 'icon-btn', type: 'button', 'aria-label': 'QR code', title: 'QR code',
    onclick: () => { qrBox.hidden = !qrBox.hidden; qrBtn.classList.toggle('on', !qrBox.hidden); },
  }, icon('eye', 15));
  return el('div', { class: `tile tile-${kind}` },
    el('div', { class: 'tile-row' },
      coin(kind),
      el('div', { class: 'tile-body' },
        el('span', { class: 'tile-label' }, label),
        el('span', { class: 'tile-addr mono', title: address, 'data-address': address }, shortAddress(address))),
      el('button', { class: 'icon-btn', type: 'button', 'aria-label': `Copy ${kind.toUpperCase()} address`, title: 'Copy address', onclick: () => copyText(address) }, icon('copy', 15)),
      qrBtn,
      kind === 'btc'
        ? el('button', { class: 'btn btn-sm', type: 'button', onclick: openBtc }, 'I sent BTC')
        : el('button', { class: 'btn btn-sm', type: 'button', 'aria-label': 'Donate ETH', onclick: openEth }, 'Donate')),
    qrBox);
}

function renderCard(container, summary) {
  const donated = !!summary.donated;
  const toClaim = (summary.claimable || []).some((c) => c.kind === 'support');
  const due = (summary.claimable || []).find((c) => c.kind === 'support')?.amount || SUPPORT_BONUS;
  let badge;
  if (toClaim) {
    badge = el('button', { class: 'support-badge claim', type: 'button', dataset: { claim: 'support' }, onclick: () => openClaim('support') },
      icon('gift', 13), `Claim +${due.toLocaleString('en-US')}`);
  } else if (summary.support_claimed || (donated && !toClaim)) {
    badge = el('span', { class: 'support-badge done' }, `✓ +${SUPPORT_BONUS.toLocaleString('en-US')} claimed`);
  } else {
    badge = el('span', { class: 'support-badge', title: 'Once per account, after on-chain verification' }, el('span', { class: 'mini-coin' }, 'E'), `+${SUPPORT_BONUS.toLocaleString('en-US')} $EDZ`);
  }
  container.replaceChildren(
    el('header', { class: 'sec-head' },
      el('span', { class: 'sec-icon' }, icon('heart', 16)),
      el('h2', {}, 'Support'),
      badge),
    el('p', { class: 'support-intro' }, donated ? 'Thank you for keeping EasyDropZone free!' : 'EasyDropZone is free. A small donation keeps it online.'),
    el('div', { class: 'tiles' }, addressRow('eth'), addressRow('btc')),
    supportNote(),
  );
}

// Round to 2 significant digits: up for a minimum, down for a maximum.
function sig2(v, up) {
  if (!(v > 0)) return '0';
  const p = 10 ** (Math.floor(Math.log10(v)) - 1);
  const r = (up ? Math.ceil(v / p) : Math.floor(v / p)) * p;
  return Number(r.toPrecision(2)).toLocaleString('en-US', { maximumFractionDigits: 8 });
}

/** Limits shown in ETH and BTC (live price), not in USD. */
function supportNote() {
  const note = el('p', { class: 'support-note' });
  const write = (eth, btc) => {
    const range = eth && btc
      ? `from ${sig2(DONATION.minUsd / eth, true)} to ${sig2(DONATION.maxUsd / eth, false)} ETH, or ${sig2(DONATION.minUsd / btc, true)} to ${sig2(DONATION.maxUsd / btc, false)} BTC`
      : `min ${DONATION.minEth} ETH or ${DONATION.minBtc} BTC`;
    note.textContent = `Bonus once per account after on-chain verification (${range}). Donations are voluntary; $EDZ have no monetary value.`;
  };
  write(null, null);
  Promise.all([fetchUsdPrice('ETH'), fetchUsdPrice('BTC')]).then(([eth, btc]) => write(eth, btc)).catch(() => {});
  return note;
}

// ---------------------------------------------------------------------
// Verification (Edge Function verify-donation), with polling while pending
// ---------------------------------------------------------------------
export const FUNCTION_NAME = 'verify-donation';

async function callVerify(chain, tx) {
  let res;
  try {
    res = await supabase.functions.invoke(FUNCTION_NAME, { body: { chain, tx } });
  } catch (err) {
    return { status: 'error', reason: 'network', detail: String(err?.message || err) };
  }
  const { data, error } = res;
  if (!error) return data;
  let body = null;
  try { body = await error.context?.json?.(); } catch { /* not JSON */ }
  const status = error.context?.status;
  // Supabase answers 404 / NOT_FOUND when no function has this exact name
  if (status === 404 || body?.code === 'NOT_FOUND' || /not found/i.test(body?.message || '')) {
    return { status: 'error', reason: 'not_deployed', detail: body?.message || error.message };
  }
  if (body?.status) return body;
  if (/Failed to send|fetch/i.test(error.message)) return { status: 'error', reason: 'network', detail: error.message };
  return { status: 'error', reason: 'server', detail: body?.message || body?.error || error.message };
}

async function verifyLoop(chain, tx, setStatus) {
  const started = Date.now();
  for (;;) {
    const r = await callVerify(chain, tx);
    if (r.status === 'ok') return r;
    if (r.status !== 'pending') return r;
    if (Date.now() - started > 5 * 60 * 1000) return { status: 'pending_timeout' };
    setStatus(chain === 'bitcoin' ? 'Waiting for 1 confirmation on Bitcoin (can take 10+ minutes)…' : 'Waiting for the transaction to be confirmed…');
    await new Promise((res) => setTimeout(res, 8000));
  }
}

function explain(r) {
  if (r.status === 'pending_timeout') return 'Still not confirmed. Come back later and verify again with the same transaction.';
  if (r.reason === 'not_deployed') return `Donation check not found on the server: the Supabase Edge Function must be named exactly "${FUNCTION_NAME}". Your donation is safe, verify it again later.`;
  if (r.reason === 'network') return `The donation check could not be reached (${r.detail || 'network error'}). Your donation is safe, try again in a minute.`;
  const text = REASONS[r.reason] || 'The donation could not be verified.';
  return r.detail ? `${text} (${r.detail})` : text;
}

async function finish(r, close) {
  if (r.status === 'ok') {
    toast(`Thank you! ${r.amount} verified on-chain`, 'success', 7000);
    close();
    await ctx.onDonated();
    if (claimableOf('support')) openClaim('support');
    return true;
  }
  toast(explain(r), 'error', 9000);
  return false;
}

// ---------------------------------------------------------------------
// Live price and amount field (USD or ETH/BTC, typed by hand)
// ---------------------------------------------------------------------
const priceCache = {};
export async function fetchUsdPrice(asset) {
  const hit = priceCache[asset];
  if (hit && Date.now() - hit.at < 60000) return hit.price;
  const id = asset === 'ETH' ? 'ethereum' : 'bitcoin';
  const sources = [
    [`https://api.coinbase.com/v2/prices/${asset}-USD/spot`, (j) => j?.data?.amount],
    [`https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd`, (j) => j?.[id]?.usd],
  ];
  for (const [url, pick] of sources) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const price = Number(pick(await res.json()));
      if (Number.isFinite(price) && price > 0) {
        priceCache[asset] = { price, at: Date.now() };
        return price;
      }
    } catch { /* next source */ }
  }
  return null;
}

/** "0.00123400" -> "0.001234"; rounds UP so the amount is never below what was chosen in USD. */
function cryptoString(value, decimals) {
  const f = 10 ** decimals;
  const up = Math.ceil(value * f - 1e-9) / f;
  return up.toFixed(decimals).replace(/0+$/, '').replace(/\.$/, '');
}

/** Exact integer units from a decimal string ("0.0025", 18 -> 2500000000000000n). */
export function toUnits(str, decimals) {
  const [w, f = ''] = String(str).split('.');
  return BigInt(w || '0') * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0');
}

/**
 * Amount field: type the amount in USD or in ETH/BTC, with presets and the live
 * conversion. Valid between DONATION.minUsd and DONATION.maxUsd.
 * onChange({ valid, crypto, usd, message }) is called on every change.
 */
function amountField(asset, onChange) {
  const decimals = asset === 'ETH' ? 6 : 8;
  const fallbackMin = asset === 'ETH' ? DONATION.minEth : DONATION.minBtc;
  let price = null;
  let loading = true;
  let unit = 'usd';
  let current = { valid: false };

  const input = el('input', {
    class: 'input amount-input', type: 'number', inputmode: 'decimal', min: '0', step: 'any', value: '25',
    'aria-label': 'Amount', placeholder: 'Amount',
  });
  const unitRow = el('div', { class: 'seg', role: 'group', 'aria-label': 'Currency' });
  const presets = el('div', { class: 'chips amount-presets' });
  const info = el('p', { class: 'amount-info', 'aria-live': 'polite' });

  const compute = () => {
    const v = Number(String(input.value).replace(',', '.'));
    if (loading) return { valid: false, message: 'Loading the live price…' };
    if (!Number.isFinite(v) || v <= 0) return { valid: false, message: 'Enter an amount.' };
    if (!price) {
      const crypto = cryptoString(v, decimals);
      return Number(crypto) >= fallbackMin
        ? { valid: true, crypto, usd: null, message: `Live price unavailable. Minimum ${fallbackMin} ${asset}.` }
        : { valid: false, crypto, message: `Minimum ${fallbackMin} ${asset}.` };
    }
    const usd = unit === 'usd' ? v : v * price;
    const crypto = unit === 'usd' ? cryptoString(v / price, decimals) : cryptoString(v, decimals);
    const rate = `1 ${asset} = ${fmtUsd(Math.round(price))}`;
    if (usd < DONATION.minUsd) return { valid: false, crypto, usd, message: `Minimum ${fmtUsd(DONATION.minUsd)} (${cryptoString(DONATION.minUsd / price, decimals)} ${asset}) · ${rate}` };
    if (usd > DONATION.maxUsd) return { valid: false, crypto, usd, message: `Maximum ${fmtUsd(DONATION.maxUsd)} · ${rate}` };
    return {
      valid: true, crypto, usd,
      message: unit === 'usd' ? `≈ ${crypto} ${asset} · ${rate}` : `≈ ${fmtUsd(Math.round(usd * 100) / 100)} · ${rate}`,
    };
  };

  const draw = () => {
    const units = price ? [['usd', 'USD'], ['crypto', asset]] : [['crypto', asset]];
    unitRow.replaceChildren(...units.map(([id, label]) => el('button', {
      class: 'seg-btn', type: 'button', 'aria-pressed': String(unit === id),
      onclick: () => {
        if (unit === id) return;
        const now = compute();
        unit = id;
        if (now.crypto && price) input.value = id === 'usd' ? String(Math.round(now.usd * 100) / 100) : now.crypto;
        draw();
      },
    }, label)));
    presets.replaceChildren(...(price ? USD_PRESETS : []).map((usd) => el('button', {
      class: 'chip', type: 'button',
      'aria-selected': String(unit === 'usd' && Number(input.value) === usd),
      onclick: () => { unit = 'usd'; input.value = String(usd); draw(); },
    }, fmtUsd(usd))));
    input.step = unit === 'usd' ? '1' : 'any';
    current = compute();
    info.textContent = current.message || '';
    info.classList.toggle('bad', !current.valid && !loading);
    onChange(current);
  };

  input.addEventListener('input', draw);
  fetchUsdPrice(asset).then((p) => {
    price = p;
    loading = false;
    if (!p) { unit = 'crypto'; input.value = String(fallbackMin * 5); }
    draw();
  });
  draw();

  return {
    node: el('div', { class: 'field amount-field' },
      el('label', {}, 'Amount'),
      el('div', { class: 'amount-row' }, input, unitRow),
      presets,
      info,
      el('span', { class: 'hint' }, `From ${fmtUsd(DONATION.minUsd)} to ${fmtUsd(DONATION.maxUsd)}. Type any amount or pick one.`)),
    get: () => current,
  };
}

// ---------------------------------------------------------------------
// ETH: one click from the wallet (or paste a hash)
// ---------------------------------------------------------------------
function openEth() {
  // the donation is sent from the wallet the dashboard is connected with
  const login = ctx.getState().loginWallet;
  const evmLogin = login?.chain === 'evm' ? login.address : null;
  let network = 'base';
  let busy = false;

  const status = el('p', { class: 'donate-status', role: 'status' });
  const netRow = el('div', { class: 'chips' });
  const fromName = el('span', { class: 'from-name' }, evmLogin ? 'Connected wallet' : '');
  const fromRow = evmLogin
    ? el('div', { class: 'donate-from' },
      el('span', { class: 'tile-label' }, 'From'),
      icon('wallet', 14),
      fromName,
      el('span', { class: 'mono' }, shortAddress(evmLogin)))
    : el('p', { class: 'muted' }, 'Your dashboard is connected with a Solana wallet: send ETH manually and verify the hash below, or donate BTC.');
  if (evmLogin) {
    findConnectedEvmWallet(evmLogin).then((f) => { if (f) fromName.textContent = f.wallet.name; }).catch(() => {});
  }
  const sendBtn = el('button', { class: 'btn btn-primary donate-send', type: 'button' });
  let amount = null;
  const drawSend = () => {
    const a = amount ? amount.get() : { valid: false };
    sendBtn.disabled = busy || !a.valid;
    sendBtn.replaceChildren(icon('wallet', 16), a.valid ? `Donate ${a.crypto} ETH on ${NETWORKS[network].label}` : 'Donate');
  };
  amount = amountField('ETH', () => drawSend());

  const drawChips = () => {
    netRow.replaceChildren(...Object.entries(NETWORKS).map(([id, n]) => el('button', {
      class: 'chip', type: 'button', 'aria-selected': String(network === id), onclick: () => { network = id; drawChips(); },
    }, n.label)));
    drawSend();
  };
  drawChips();

  const hashIn = el('input', { class: 'input mono', placeholder: '0x… transaction hash', spellcheck: 'false' });
  const hashNet = el('select', { class: 'input', 'aria-label': 'Network' },
    Object.entries(NETWORKS).map(([id, n]) => el('option', { value: id }, n.label)));

  const close = openModal({
    title: 'Donate ETH',
    body: [
      el('div', { class: 'donate-to' }, coin('eth'), el('div', {},
        el('span', { class: 'tile-label' }, 'To'), el('span', { class: 'mono' }, shortAddress(DONATION.evm)))),
      el('div', { class: 'field' }, el('label', {}, 'Network'), netRow, el('span', { class: 'hint' }, 'Mainnet only (no testnets). Base, Arbitrum and Optimism have the lowest fees.')),
      amount.node,
      fromRow,
      evmLogin ? sendBtn : null,
      status,
      el('details', { class: 'more' },
        el('summary', {}, 'Already sent it? Verify a transaction'),
        el('div', { class: 'more-body' },
          el('div', { class: 'grid-2' }, hashNet, hashIn),
          el('button', {
            class: 'btn', type: 'button',
            onclick: async () => {
              if (busy) return;
              busy = true;
              status.textContent = 'Checking the transaction…';
              const r = await verifyLoop(hashNet.value, hashIn.value.trim(), (t) => { status.textContent = t; });
              busy = false;
              if (!(await finish(r, close))) status.textContent = '';
            },
          }, 'Verify'))),
    ],
  });

  sendBtn.addEventListener('click', async () => {
    const chosen = amount.get();
    if (busy || !chosen.valid) return;
    busy = true;
    sendBtn.disabled = true;
    try {
      status.textContent = 'Confirm in your wallet…';
      const found = await findConnectedEvmWallet(evmLogin, { interactive: true });
      if (!found) throw new Error(`Open the wallet you logged in with (${shortAddress(evmLogin)}) and try again.`);
      const { provider } = found.wallet;
      const from = found.address;
      fromName.textContent = found.wallet.name;
      // the sender must be linked to the account for the bonus (the login wallet always is)
      const st = ctx.getState();
      if (!st.wallets.some((w) => w.chain === 'evm' && w.address.toLowerCase() === from.toLowerCase())) {
        await ctx.addWallet({ chain: 'evm', address: from, label: 'Donation wallet' });
      }
      const net = NETWORKS[network];
      try {
        await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: net.chainId }] });
      } catch (err) {
        const code = err?.code ?? err?.data?.originalError?.code;
        if ((code === 4902 || /unrecognized chain|not been added|unknown chain/i.test(err?.message || '')) && net.add) {
          await provider.request({ method: 'wallet_addEthereumChain', params: [{ chainId: net.chainId, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, ...net.add }] });
        } else throw err;
      }
      // never send on a testnet: the wallet must really be on this mainnet now
      const active = String(await provider.request({ method: 'eth_chainId' })).toLowerCase();
      if (BigInt(active) !== BigInt(net.chainId)) {
        throw new Error(`Your wallet is not on ${net.label} mainnet. Switch network in the wallet: testnets like Sepolia are not accepted.`);
      }
      const wei = toUnits(chosen.crypto, 18);
      const hash = await provider.request({ method: 'eth_sendTransaction', params: [{ from, to: DONATION.evm, value: `0x${wei.toString(16)}` }] });
      status.textContent = 'Sent! Verifying on-chain…';
      const r = await verifyLoop(network, hash, (t) => { status.textContent = t; });
      if (!(await finish(r, close))) {
        status.textContent = `Transaction: ${shortAddress(hash)}. You can verify it again later from this window.`;
        hashIn.value = hash;
        hashNet.value = network;
      }
    } catch (err) {
      console.warn(err);
      status.textContent = '';
      toast(friendlyError(err), 'error', 7000);
    } finally {
      busy = false;
      drawSend();
    }
  });
}

// ---------------------------------------------------------------------
// BTC: QR / address, then paste the transaction id
// ---------------------------------------------------------------------
function openBtc() {
  let busy = false;
  const status = el('p', { class: 'donate-status', role: 'status' });
  const txIn = el('input', { class: 'input mono', placeholder: 'Bitcoin transaction ID (64 characters)', spellcheck: 'false' });
  const qrBox = el('div', { class: 'qr-box' });
  const sendLine = el('div', { class: 'btc-send' });
  const openLink = el('a', { class: 'btn btn-sm btn-ghost', href: `bitcoin:${DONATION.btc}` }, icon('ext', 14), 'Open in wallet');
  let lastUri = '';
  const amount = amountField('BTC', (a) => {
    const uri = a.valid ? `bitcoin:${DONATION.btc}?amount=${a.crypto}` : `bitcoin:${DONATION.btc}`;
    if (uri !== lastUri) { lastUri = uri; qrBox.replaceChildren(qr(uri, 164)); openLink.href = uri; }
    sendLine.replaceChildren(...(a.valid ? [
      el('span', { class: 'tile-label' }, 'Send exactly'),
      el('b', { class: 'mono' }, `${a.crypto} BTC`),
      el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Copy amount', onclick: () => copyText(a.crypto) }, icon('copy', 14)),
    ] : []));
  });
  const close = openModal({
    title: 'Donate BTC',
    body: [
      amount.node,
      el('div', { class: 'btc-pay' },
        qrBox,
        el('div', { class: 'btc-info' },
          el('div', { class: 'donate-to' }, coin('btc'), el('span', { class: 'tile-label' }, 'Bitcoin address')),
          el('span', { class: 'mono addr-full' }, DONATION.btc),
          sendLine,
          el('div', { class: 'tile-actions' },
            el('button', { class: 'btn btn-sm', type: 'button', onclick: () => copyText(DONATION.btc) }, icon('copy', 14), 'Copy address'),
            openLink))),
      el('div', { class: 'field' }, el('label', {}, 'After sending, paste the transaction ID'), txIn,
        el('span', { class: 'hint' }, 'Bitcoin mainnet only (no testnet/signet). Verified after 1 confirmation.')),
      status,
    ],
    footer: el('div', { class: 'right' }, el('button', {
      class: 'btn btn-primary', type: 'button',
      onclick: async () => {
        if (busy) return;
        busy = true;
        status.textContent = 'Checking the transaction…';
        const r = await verifyLoop('bitcoin', txIn.value.trim(), (t) => { status.textContent = t; });
        busy = false;
        if (!(await finish(r, close))) status.textContent = '';
      },
    }, 'Verify donation')),
  });
}

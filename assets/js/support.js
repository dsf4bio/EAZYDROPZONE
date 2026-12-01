// "Support the project": BTC / ETH donation card, one-click ETH donation from
// the wallet, BTC by QR / address, on-chain verification → +100 $EDZ once.
import { supabase } from './supabase.js?v=202612011518';
import { el, icon, toast, openModal, copyText, shortAddress, friendlyError } from './ui.js?v=202612011518';
import { getEvmWallets } from './wallets.js?v=202612011518';
import { claimableOf, openClaim } from './edz.js?v=202612011518';

export const DONATION = {
  btc: 'bc1p7gwjm8qjmp46rkae3kn7yuvwmfzw74c6weu5za3kpug9vh4xm74q9vaks8',
  evm: '0xa69dC775d4b6D35f9F84438F7Ec5a3aFd0e31b0b',
  minEth: 0.001,
  minBtc: 0.00005,
};

const NETWORKS = {
  ethereum: { label: 'Ethereum', chainId: '0x1' },
  base: { label: 'Base', chainId: '0x2105', add: { chainName: 'Base', rpcUrls: ['https://mainnet.base.org'], blockExplorerUrls: ['https://basescan.org'] } },
  arbitrum: { label: 'Arbitrum', chainId: '0xa4b1', add: { chainName: 'Arbitrum One', rpcUrls: ['https://arb1.arbitrum.io/rpc'], blockExplorerUrls: ['https://arbiscan.io'] } },
  optimism: { label: 'Optimism', chainId: '0xa', add: { chainName: 'OP Mainnet', rpcUrls: ['https://mainnet.optimism.io'], blockExplorerUrls: ['https://optimistic.etherscan.io'] } },
};
const ETH_AMOUNTS = ['0.002', '0.005', '0.01', '0.05'];

const REASONS = {
  sender_not_linked: 'This transaction was sent from a wallet that is not linked to your account. Add it in Wallets and try again.',
  wrong_recipient: 'This transaction was not sent to the EasyDropZone donation address.',
  below_minimum: `The amount is below the minimum for the bonus (${DONATION.minEth} ETH or ${DONATION.minBtc} BTC).`,
  tx_not_found: 'Transaction not found on this network. Check the network and the hash.',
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
  let badge;
  if (toClaim) {
    badge = el('button', { class: 'support-badge claim', type: 'button', dataset: { claim: 'support' }, onclick: () => openClaim('support') },
      icon('gift', 13), 'Claim +100');
  } else if (summary.support_claimed || (donated && !toClaim)) {
    badge = el('span', { class: 'support-badge done' }, '✓ +100 claimed');
  } else {
    badge = el('span', { class: 'support-badge', title: 'Once per account, after on-chain verification' }, el('span', { class: 'mini-coin' }, 'E'), '+100 $EDZ');
  }
  container.replaceChildren(
    el('header', { class: 'sec-head' },
      el('span', { class: 'sec-icon' }, icon('heart', 16)),
      el('h2', {}, 'Support'),
      badge),
    el('p', { class: 'support-intro' }, donated ? 'Thank you for keeping EasyDropZone free!' : 'EasyDropZone is free. A small donation keeps it online.'),
    el('div', { class: 'tiles' }, addressRow('eth'), addressRow('btc')),
    el('p', { class: 'support-note' },
      `Bonus once per account after on-chain verification (min ${DONATION.minEth} ETH / ${DONATION.minBtc} BTC). `
      + 'Donations are voluntary; $EDZ have no monetary value.'),
  );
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
// ETH: one click from the wallet (or paste a hash)
// ---------------------------------------------------------------------
function openEth() {
  const wallets = getEvmWallets();
  let network = 'base';
  let amount = '0.005';
  let busy = false;

  const status = el('p', { class: 'donate-status', role: 'status' });
  const netRow = el('div', { class: 'chips' });
  const amtRow = el('div', { class: 'chips' });
  const walletSel = el('select', { class: 'input', 'aria-label': 'Wallet' },
    wallets.map((w, i) => el('option', { value: String(i) }, w.name)));
  const sendBtn = el('button', { class: 'btn btn-primary donate-send', type: 'button' });

  const drawChips = () => {
    netRow.replaceChildren(...Object.entries(NETWORKS).map(([id, n]) => el('button', {
      class: 'chip', type: 'button', 'aria-selected': String(network === id), onclick: () => { network = id; drawChips(); },
    }, n.label)));
    amtRow.replaceChildren(...ETH_AMOUNTS.map((a) => el('button', {
      class: 'chip', type: 'button', 'aria-selected': String(amount === a), onclick: () => { amount = a; drawChips(); },
    }, `${a} ETH`)));
    sendBtn.replaceChildren(icon('wallet', 16), `Donate ${amount} ETH on ${NETWORKS[network].label}`);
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
      el('div', { class: 'field' }, el('label', {}, 'Network'), netRow, el('span', { class: 'hint' }, 'Base, Arbitrum and Optimism have the lowest fees.')),
      el('div', { class: 'field' }, el('label', {}, 'Amount'), amtRow),
      wallets.length ? el('div', { class: 'field' }, el('label', {}, 'Wallet'), walletSel) : el('p', { class: 'muted' }, 'No EVM wallet found in this browser: send manually and paste the hash below.'),
      wallets.length ? sendBtn : null,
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
    if (busy) return;
    busy = true;
    sendBtn.disabled = true;
    try {
      const provider = wallets[Number(walletSel.value)].provider;
      status.textContent = 'Confirm in your wallet…';
      const [from] = await provider.request({ method: 'eth_requestAccounts' });
      // the sender must be linked to the account for the bonus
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
      const wei = BigInt(Math.round(Number(amount) * 1e6)) * 10n ** 12n;
      const hash = await provider.request({ method: 'eth_sendTransaction', params: [{ from, to: DONATION.evm, value: `0x${wei.toString(16)}` }] });
      status.textContent = 'Sent! Verifying on-chain…';
      const r = await verifyLoop(network, hash, (t) => { status.textContent = t; });
      if (!(await finish(r, close))) {
        status.textContent = `Transaction: ${shortAddress(hash)}. You can verify it again later from this window.`;
        hashIn.value = hash;
        hashNet.value = network;
      }
    } catch (err) {
      console.error(err);
      status.textContent = '';
      toast(friendlyError(err), 'error', 7000);
    } finally {
      busy = false;
      sendBtn.disabled = false;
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
  const close = openModal({
    title: 'Donate BTC',
    body: [
      el('div', { class: 'btc-pay' },
        qr(`bitcoin:${DONATION.btc}`, 164),
        el('div', { class: 'btc-info' },
          el('div', { class: 'donate-to' }, coin('btc'), el('span', { class: 'tile-label' }, 'Bitcoin address')),
          el('span', { class: 'mono addr-full' }, DONATION.btc),
          el('div', { class: 'tile-actions' },
            el('button', { class: 'btn btn-sm', type: 'button', onclick: () => copyText(DONATION.btc) }, icon('copy', 14), 'Copy'),
            el('a', { class: 'btn btn-sm btn-ghost', href: `bitcoin:${DONATION.btc}` }, icon('ext', 14), 'Open in wallet')))),
      el('div', { class: 'field' }, el('label', {}, 'After sending, paste the transaction ID'), txIn,
        el('span', { class: 'hint' }, `Minimum for the bonus ${DONATION.minBtc} BTC. Verified after 1 confirmation.`)),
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

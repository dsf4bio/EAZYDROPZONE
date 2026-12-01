// Wallet discovery + Sign in with Web3 (Ethereum / EVM and Solana).
import { supabase } from './supabase.js?v=202612011844';
import { SIGN_IN_STATEMENT } from './config.js?v=202612011844';

// ---------------------------------------------------------------------
// EVM: EIP-6963 multi-wallet discovery (MetaMask, Rabby, Coinbase, Phantom EVM…)
// ---------------------------------------------------------------------
const evmProviders = new Map();
const listeners = new Set();

if (typeof window !== 'undefined') {
  window.addEventListener('eip6963:announceProvider', (event) => {
    const { info, provider } = event.detail || {};
    if (!info?.uuid || !provider) return;
    evmProviders.set(info.uuid, { info, provider });
    listeners.forEach((fn) => fn());
  });
  window.dispatchEvent(new Event('eip6963:requestProvider'));
}

export function onWalletsChanged(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** [{ id, name, icon, chain: 'evm', provider }] */
export function getEvmWallets() {
  const list = [...evmProviders.values()].map(({ info, provider }) => ({
    id: `evm:${info.rdns || info.uuid}`,
    name: info.name,
    icon: info.icon && /^data:image\//.test(info.icon) ? info.icon : null,
    chain: 'evm',
    provider,
  }));
  // Legacy wallets that don't announce themselves through EIP-6963
  if (!list.length && window.ethereum?.request) {
    list.push({
      id: 'evm:injected',
      name: window.ethereum.isMetaMask ? 'MetaMask' : 'Browser wallet',
      icon: null,
      chain: 'evm',
      provider: window.ethereum,
    });
  }
  return list;
}

// ---------------------------------------------------------------------
// Solana: injected wallets
// ---------------------------------------------------------------------
export function getSolanaWallets() {
  const out = [];
  const seen = new Set();
  const add = (id, name, wallet) => {
    if (!wallet || seen.has(wallet)) return;
    if (typeof wallet.signIn !== 'function' && typeof wallet.signMessage !== 'function') return;
    seen.add(wallet);
    out.push({ id: `solana:${id}`, name, icon: null, chain: 'solana', provider: wallet });
  };
  add('phantom', 'Phantom', window.phantom?.solana);
  add('solflare', 'Solflare', window.solflare);
  add('backpack', 'Backpack', window.backpack?.solana || window.backpack);
  if (window.solana && !seen.has(window.solana)) add('injected', 'Solana wallet', window.solana);
  return out;
}

export function isMobile() {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

/** Links that reopen this page inside a wallet's in-app browser (mobile). */
export function mobileDeepLinks() {
  const here = window.location.href;
  return [
    { name: 'Open in Phantom', url: `https://phantom.app/ul/browse/${encodeURIComponent(here)}?ref=${encodeURIComponent(window.location.origin)}` },
    { name: 'Open in MetaMask', url: `https://metamask.app.link/dapp/${window.location.host}${window.location.pathname}` },
  ];
}

/** Popular wallets, shown with an "Install" link when not detected. */
export const POPULAR_WALLETS = {
  evm: [
    { name: 'MetaMask', rdns: 'io.metamask', url: 'https://metamask.io/download/' },
    { name: 'Phantom', rdns: 'app.phantom', url: 'https://phantom.com/download' },
    { name: 'Rabby', rdns: 'io.rabby', url: 'https://rabby.io/' },
    { name: 'Coinbase Wallet', rdns: 'com.coinbase.wallet', url: 'https://www.coinbase.com/wallet/downloads' },
    { name: 'OKX Wallet', rdns: 'com.okex.wallet', url: 'https://www.okx.com/web3' },
  ],
  solana: [
    { name: 'Phantom', id: 'solana:phantom', url: 'https://phantom.com/download' },
    { name: 'Solflare', id: 'solana:solflare', url: 'https://solflare.com/download' },
    { name: 'Backpack', id: 'solana:backpack', url: 'https://backpack.app/download' },
  ],
};

/** Popular wallets of a network that are NOT installed in this browser. */
export function missingPopular(network, installed) {
  const names = new Set(installed.map((w) => w.name.toLowerCase()));
  const ids = new Set(installed.map((w) => w.id));
  return POPULAR_WALLETS[network].filter((p) => !names.has(p.name.toLowerCase())
    && !ids.has(p.id || `evm:${p.rdns}`));
}

// ---------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------

/** Signs a free off-chain message (EIP-4361 / SIWS). No transaction, no gas. */
export async function signInWithWallet(wallet) {
  if (wallet.chain === 'evm') {
    const { data, error } = await supabase.auth.signInWithWeb3({
      chain: 'ethereum',
      statement: SIGN_IN_STATEMENT,
      wallet: wallet.provider,
    });
    if (error) throw error;
    return data;
  }

  // Solana: we deliberately do NOT use the wallet's own `signIn()` (SIWS) method.
  // Some wallets format that message differently (e.g. "Chain ID: mainnet"), and
  // Supabase Auth only accepts "solana:mainnet", so the login fails.
  // Instead: connect, then sign the exact message built by supabase-js.
  const { data, error } = await supabase.auth.signInWithWeb3({
    chain: 'solana',
    statement: SIGN_IN_STATEMENT,
    wallet: await solanaMessageSigner(wallet.provider),
  });
  if (error) throw error;
  return data;
}

/**
 * Wraps an injected Solana wallet so supabase-js sees only
 * { publicKey, signMessage } and always gets a Uint8Array signature back
 * (Phantom returns { signature }, others a bare Uint8Array).
 */
async function solanaMessageSigner(provider) {
  let connected = null;
  if (!provider.publicKey || provider.isConnected === false) {
    connected = await provider.connect();
  }
  const publicKey = provider.publicKey || connected?.publicKey;
  if (!publicKey || typeof publicKey.toBase58 !== 'function') {
    throw new Error('The Solana wallet did not share an address. Unlock it and try again.');
  }
  return {
    publicKey,
    async signMessage(message, encoding) {
      const out = await provider.signMessage(message, encoding);
      const sig = out instanceof Uint8Array ? out : out?.signature;
      if (sig instanceof Uint8Array) return sig;
      if (sig && typeof sig === 'object' && 'length' in sig) return Uint8Array.from(sig);
      throw new Error('The Solana wallet returned an unexpected signature.');
    },
  };
}

/** True if the EVM wallet already authorised this site (then only the signature popup appears). */
export async function evmAlreadyConnected(provider) {
  try {
    const accounts = await provider.request({ method: 'eth_accounts' });
    return Array.isArray(accounts) && accounts.length > 0;
  } catch {
    return false;
  }
}

/** Wallet address used to sign in (from the Supabase identity), if any. */
export function loginWalletOf(user) {
  const identity = (user?.identities || []).find((i) => i.provider === 'web3');
  const claims = identity?.identity_data?.custom_claims || user?.user_metadata?.custom_claims;
  let address = claims?.address;
  let chain = claims?.chain;
  const sub = identity?.identity_data?.sub || identity?.provider_id || user?.user_metadata?.sub;
  if ((!address || !chain) && typeof sub === 'string' && sub.startsWith('web3:')) {
    const [, c, a] = sub.split(':');
    address = address || a;
    chain = chain || c;
  }
  if (!address) return null;
  return { address, chain: chain === 'solana' ? 'solana' : 'evm' };
}

/**
 * Calls onChange(newAddress) when the wallet that signed in switches to another
 * account. Only wallets currently exposing the login address are watched, so
 * other installed wallets do not trigger it. No popups (eth_accounts only).
 */
export async function watchAccountChanges(login, onChange) {
  if (!login?.address) return;
  const same = (a) => String(a || '').toLowerCase() === login.address.toLowerCase();
  if (login.chain === 'evm') {
    for (const w of getEvmWallets()) {
      const p = w.provider;
      if (typeof p.on !== 'function') continue;
      let accounts = [];
      try { accounts = await p.request({ method: 'eth_accounts' }); } catch { continue; }
      if (!(accounts || []).some(same)) continue;
      p.on('accountsChanged', (list) => {
        const next = list?.[0];
        if (next && !same(next)) onChange(next);
      });
    }
    return;
  }
  for (const w of getSolanaWallets()) {
    const p = w.provider;
    if (typeof p.on !== 'function' || !same(p.publicKey?.toString?.())) continue;
    p.on('accountChanged', (pk) => {
      const next = pk?.toString?.();
      if (next && !same(next)) onChange(next);
    });
  }
}

// Remembers which wallet app was used to log in (per address), so the
// dashboard can use that same wallet later (e.g. for donations).
const usedKey = (address) => `edz:login-wallet:${String(address).toLowerCase()}`;
export function rememberLoginWallet(address, walletId) {
  try { localStorage.setItem(usedKey(address), walletId); } catch { /* private mode */ }
}

/**
 * The EVM wallet the dashboard is connected with: the injected wallet that
 * exposes the login address. Returns { wallet, address } or null.
 * interactive=true may open one popup in the wallet used to log in.
 */
export async function findConnectedEvmWallet(address, { interactive = false } = {}) {
  if (!address) return null;
  const same = (a) => String(a || '').toLowerCase() === address.toLowerCase();
  const wallets = getEvmWallets();
  for (const w of wallets) {
    try {
      const accounts = await w.provider.request({ method: 'eth_accounts' });
      if ((accounts || []).some(same)) return { wallet: w, address };
    } catch { /* next */ }
  }
  if (!interactive) return null;
  let id = null;
  try { id = localStorage.getItem(usedKey(address)); } catch { /* private mode */ }
  const w = wallets.find((x) => x.id === id) || (wallets.length === 1 ? wallets[0] : null);
  if (!w) return null;
  const accounts = await w.provider.request({ method: 'eth_requestAccounts' });
  if (!(accounts || []).some(same)) {
    throw new Error(`Switch ${w.name} to the account you are logged in with (${address.slice(0, 6)}…${address.slice(-4)}).`);
  }
  return { wallet: w, address };
}

/** Lets the user pick the account in the wallet (MetaMask & co.). Ignored if unsupported. */
export async function chooseEvmAccount(provider) {
  try {
    await provider.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
  } catch (err) {
    if (err?.code === 4001) throw err; // the user closed the popup
  }
}

// ---------------------------------------------------------------------
// Address helpers
// ---------------------------------------------------------------------
const EVM_RE = /^0x[a-fA-F0-9]{40}$/;
const SOL_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function detectChain(address) {
  const a = (address || '').trim();
  if (EVM_RE.test(a)) return 'evm';
  if (SOL_RE.test(a)) return 'solana';
  return null;
}

export function isValidAddress(chain, address) {
  const a = (address || '').trim();
  return chain === 'evm' ? EVM_RE.test(a) : chain === 'solana' ? SOL_RE.test(a) : false;
}

export function explorerUrl(chain, address) {
  return chain === 'solana'
    ? `https://solscan.io/account/${address}`
    : `https://debank.com/profile/${address}`;
}

export const CHAIN_LABEL = { evm: 'EVM', solana: 'Solana' };

// Wallet discovery + Sign in with Web3 (Ethereum / EVM and Solana).
import { supabase } from './supabase.js';
import { SIGN_IN_STATEMENT } from './config.js';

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

export const INSTALL_LINKS = [
  { name: 'Get MetaMask (EVM)', url: 'https://metamask.io/download/' },
  { name: 'Get Phantom (Solana + EVM)', url: 'https://phantom.com/download' },
];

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

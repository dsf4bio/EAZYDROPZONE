// Wallet discovery + Sign in with Web3 (Ethereum / EVM and Solana).
import { supabase } from './supabase.js?v=202612040904';
import { SIGN_IN_STATEMENT } from './config.js?v=202612040904';

// ---------------------------------------------------------------------
// EVM: EIP-6963 multi-wallet discovery (MetaMask, Rabby, Coinbase…)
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
// Phantom is offered for Solana only: its Ethereum side refuses the sign-in
// message ("invalid formatting"), so it never appears as an EVM wallet.
const isPhantomEvm = (info, provider) => info?.rdns === 'app.phantom' || /phantom/i.test(info?.name || '') || provider?.isPhantom === true;

export function getEvmWallets() {
  const list = [...evmProviders.values()].filter(({ info, provider }) => !isPhantomEvm(info, provider)).map(({ info, provider }) => ({
    id: `evm:${info.rdns || info.uuid}`,
    name: info.name,
    icon: info.icon && /^data:image\//.test(info.icon) ? info.icon : null,
    chain: 'evm',
    provider,
  }));
  // Legacy wallets that don't announce themselves through EIP-6963
  if (!list.length && window.ethereum?.request && !window.ethereum.isPhantom) {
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

// Original wallet logos (assets/img/wallets, see assets/img/CREDITS.md).
const IMG = (name) => `/assets/img/wallets/${name}.svg`;
/** Known wallets: order of the list, logo, install link. */
export const KNOWN_WALLETS = [
  { key: 'metamask', name: 'MetaMask', rdns: 'io.metamask', icon: IMG('metamask'), url: 'https://metamask.io/download/', chains: ['evm'] },
  { key: 'phantom', name: 'Phantom', rdns: 'app.phantom', icon: IMG('phantom'), url: 'https://phantom.com/download', chains: ['solana'] },
  { key: 'rabby', name: 'Rabby', rdns: 'io.rabby', icon: IMG('rabby'), url: 'https://rabby.io/', chains: ['evm'] },
  { key: 'solflare', name: 'Solflare', icon: IMG('solflare'), url: 'https://solflare.com/download', chains: ['solana'] },
  { key: 'coinbase', name: 'Coinbase Wallet', rdns: 'com.coinbase.wallet', icon: IMG('coinbase'), url: 'https://www.coinbase.com/wallet/downloads', chains: ['evm'] },
  { key: 'okx', name: 'OKX Wallet', rdns: 'com.okex.wallet', icon: IMG('okx'), url: 'https://www.okx.com/web3', chains: ['evm'] },
  { key: 'backpack', name: 'Backpack', icon: IMG('backpack'), url: 'https://backpack.app/download', chains: ['solana'] },
];

/** Known wallet entry for an installed wallet (by rdns, id or name). */
export function knownWallet(wallet) {
  const id = String(wallet.id || '');
  const name = String(wallet.name || '').toLowerCase();
  return KNOWN_WALLETS.find((k) => (k.rdns && id === `evm:${k.rdns}`) || id === `solana:${k.key}` || name.startsWith(k.key)
    || name === k.name.toLowerCase()) || null;
}

/**
 * Every installed wallet, EVM and Solana, in one sorted list:
 * known wallets first (MetaMask, Phantom, Rabby, …), then the others by name;
 * the same wallet on two chains stays together. Original logos.
 */
export function getAllWallets() {
  const all = [...getSolanaWallets(), ...getEvmWallets()].map((w) => {
    const k = knownWallet(w);
    return { ...w, brand: k?.key || w.name.toLowerCase(), brandName: k?.name || w.name, icon: w.icon || k?.icon || null };
  });
  const rank = (w) => {
    const i = KNOWN_WALLETS.findIndex((k) => k.key === w.brand);
    return i === -1 ? 100 : i;
  };
  const chainRank = (w) => (w.brand === 'phantom' ? (w.chain === 'solana' ? 0 : 1) : (w.chain === 'evm' ? 0 : 1));
  return all.sort((a, b) => rank(a) - rank(b) || a.brandName.localeCompare(b.brandName) || chainRank(a) - chainRank(b));
}

/** Popular wallets, shown with an "Install" link when not detected. */
export const POPULAR_WALLETS = {
  evm: [
    { name: 'MetaMask', rdns: 'io.metamask', url: 'https://metamask.io/download/' },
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
    // Ask for the account ourselves: supabase-js hides the wallet's real error
    // behind "eth_requestAccounts is missing or invalid", and some wallets
    // (Phantom) refuse a second eth_requestAccounts in the same flow. The
    // wrapper gives supabase-js the accounts we already have.
    let accounts;
    try {
      accounts = await wallet.provider.request({ method: 'eth_requestAccounts' });
    } catch (err) {
      throw walletError(wallet, err);
    }
    if (!Array.isArray(accounts) || !accounts.length) throw walletError(wallet, new Error('No account shared'));
    const provider = {
      request: ({ method, params }) => (method === 'eth_requestAccounts' || method === 'eth_accounts'
        ? Promise.resolve(accounts)
        : wallet.provider.request({ method, params })),
    };
    const { data, error } = await supabase.auth.signInWithWeb3({ chain: 'ethereum', statement: SIGN_IN_STATEMENT, wallet: provider });
    if (error) throw isUserRejection(error) ? walletError(wallet, error) : error;
    return data;
  }

  // Solana: we build the Sign-In-With-Solana message ourselves, in the exact
  // order of the SIWS standard (URI, Version, Nonce, Issued At). Wallets like
  // Phantom parse SIWS messages and refuse them if the order differs ("The
  // app's signature request cannot be shown due to invalid formatting"), and
  // supabase-js' own fallback puts "Version" before "URI". We also do not use
  // the wallet's signIn(): it adds "Chain ID: mainnet", while Supabase Auth only
  // accepts "solana:mainnet". Chain ID is optional for both, so we omit it.
  const { provider } = wallet;
  let connected = null;
  if (!provider.publicKey || provider.isConnected === false) {
    try {
      connected = await provider.connect();
    } catch (err) {
      throw walletError(wallet, err);
    }
  }
  const publicKey = provider.publicKey || connected?.publicKey;
  const address = publicKey?.toBase58?.() || (typeof publicKey === 'string' ? publicKey : null);
  if (!address) throw walletError(wallet, new Error('No account shared'));

  const message = siwsMessage({
    domain: window.location.host,
    address,
    statement: SIGN_IN_STATEMENT,
    uri: `${window.location.origin}/`,
  });
  let signed;
  try {
    signed = { message, signature: toBytes(await provider.signMessage(new TextEncoder().encode(message), 'utf8')) };
  } catch (err) {
    if (isUserRejection(err) || typeof provider.signIn !== 'function') throw walletError(wallet, err);
    // Plan B: the wallet's own Sign-In-With-Solana (it writes the message itself)
    try {
      const out = await provider.signIn({
        domain: window.location.host,
        statement: SIGN_IN_STATEMENT,
        uri: `${window.location.origin}/`,
        version: '1',
        nonce: randomNonce(),
        issuedAt: new Date().toISOString(),
      });
      const res = Array.isArray(out) ? out[0] : out;
      const text = typeof res?.signedMessage === 'string' ? res.signedMessage : new TextDecoder().decode(res?.signedMessage);
      signed = { message: text, signature: toBytes(res) };
    } catch (err2) {
      throw walletError(wallet, err2);
    }
  }

  const { data, error } = await supabase.auth.signInWithWeb3({ chain: 'solana', message: signed.message, signature: signed.signature });
  if (error) throw error; // server answer (e.g. URL not allowed): shown as is
  return data;
}

/** Signature bytes from the different wallet return shapes. */
function toBytes(out) {
  let sig = out instanceof Uint8Array ? out : out?.signature;
  if (sig && !(sig instanceof Uint8Array) && typeof sig === 'object' && 'length' in sig) sig = Uint8Array.from(sig);
  if (!(sig instanceof Uint8Array)) throw new Error('The wallet returned an unexpected signature.');
  return sig;
}

const isUserRejection = (err) => err?.code === 4001 || /reject|denied|cancel/i.test(err?.message || '');

/** Clear message with the wallet's name and its real error. */
function walletError(wallet, err) {
  const name = wallet.brandName || wallet.name || 'Wallet';
  const msg = String(err?.message || err || '');
  if (isUserRejection(err)) return Object.assign(new Error('Request cancelled in the wallet.'), { code: 4001 });
  if (err?.code === -32002 || /already pending/i.test(msg)) return new Error(`${name} already has a request open: open the ${name} extension and finish or close it, then try again.`);
  if (err?.code === -32603 || err?.code === 4100 || /unexpected error|missing or invalid|internal|no account|unauthori[sz]ed|not (been )?authori[sz]ed|onboard|no wallet/i.test(msg)) {
    // typical of a wallet extension that is installed but has no wallet yet
    // (or is locked / has this network turned off): the app shows a setup guide
    const net = wallet.chain === 'evm' ? 'Ethereum' : 'Solana';
    return Object.assign(new Error(`${name} did not share an account. Create or unlock your wallet in ${name} (and enable ${net}), then try again.`), { needsSetup: true });
  }
  return err instanceof Error ? err : new Error(msg || `${name}: unknown error`);
}

/** Sign-In-With-Solana message text, standard field order (Phantom's spec). */
export function siwsMessage({ domain, address, statement, uri, nonce = randomNonce(), issuedAt = new Date().toISOString() }) {
  let text = `${domain} wants you to sign in with your Solana account:\n${address}`;
  if (statement) text += `\n\n${statement}`;
  const fields = [`URI: ${uri}`, 'Version: 1', `Nonce: ${nonce}`, `Issued At: ${issuedAt}`];
  return `${text}\n\n${fields.join('\n')}`;
}

function randomNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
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

/** Lets the user pick the account in the wallet (MetaMask & co.). Ignored if unsupported. */
export async function chooseEvmAccount(provider, wallet = null) {
  // Only wallets that support it (MetaMask, Rabby): Phantom answers
  // wallet_requestPermissions with "Unexpected error".
  const rdns = String(wallet?.id || '');
  if (wallet && !/io\.metamask|io\.rabby/.test(rdns)) return;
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

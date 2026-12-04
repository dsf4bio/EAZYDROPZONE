import { supabase } from './supabase.js?v=202612040904';
import { DASHBOARD_PAGE } from './config.js?v=202612040904';
import { el, icon, toast, friendlyError, openModal, shortAddress, setChildren } from './ui.js?v=202612040904';
import {
  getAllWallets, KNOWN_WALLETS, knownWallet, onWalletsChanged, signInWithWallet,
  isMobile, mobileDeepLinks, loginWalletOf, chooseEvmAccount, rememberLoginWallet,
} from './wallets.js?v=202612040904';

document.getElementById('year').textContent = new Date().getFullYear();

const goToDashboard = () => window.location.replace(DASHBOARD_PAGE);
const params = new URLSearchParams(window.location.search);
const isRecovery = /type=recovery/.test(window.location.hash + window.location.search);

supabase.auth.onAuthStateChange((event) => {
  if (event === 'PASSWORD_RECOVERY') askNewPassword();
});
// Invite links (/r/CODE -> /?ref=CODE): remember the code for the dashboard.
const refParam = params.get('ref');
if (refParam && /^[A-Za-z2-9]{6,12}$/.test(refParam)) {
  try { localStorage.setItem('edz:ref', JSON.stringify({ code: refParam.toUpperCase(), at: Date.now() })); } catch { /* private mode */ }
  params.delete('ref');
  const rest = params.toString();
  window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
  setTimeout(() => toast('🎁 You were invited! Connect your wallet and create your first project card: +50 $EDZ for you.', 'success', 9000), 600);
}

// An existing session is NOT reused automatically: connecting a wallet always
// signs in with the account chosen now, so every account sees its own data.
let current = null;
supabase.auth.getSession().then(({ data }) => {
  current = data?.session && !isRecovery ? data.session : null;
  if (params.has('connect')) openConnect(params.get('connect'));
});

// ---------------------------------------------------------------------
// Connect wallet: ONE list with every wallet installed in this browser, EVM
// and Solana together, sorted, with the wallets' original logos. If there is
// none: a short list of popular wallets to install.
// ---------------------------------------------------------------------
const CHAIN = {
  evm: { label: 'Ethereum', ticker: 'EVM', token: '/assets/img/tokens/eth.svg' },
  solana: { label: 'Solana', ticker: 'SOL', token: '/assets/img/tokens/sol.svg' },
};

const chainBadge = (chain) => el('span', { class: `w-chain chain-${chain}`, title: CHAIN[chain].label },
  el('img', { src: CHAIN[chain].token, alt: '', width: '14', height: '14' }), CHAIN[chain].label);

const walletIcon = (src, fallbackChain) => el('span', { class: 'w-icon' },
  el('img', { src: src || CHAIN[fallbackChain].token, alt: '', width: '30', height: '30' }));

function openConnect(startWith) {
  const body = el('div', { class: 'connect' });
  let busy = false;
  const signedIn = current ? loginWalletOf(current.user) : null;

  const walletButton = (wallet) => {
    const btn = el('button', { class: 'wallet-btn', type: 'button', dataset: { wallet: wallet.id, chain: wallet.chain } },
      walletIcon(wallet.icon, wallet.chain),
      el('span', { class: 'w-name' }, wallet.brandName),
      chainBadge(wallet.chain));
    btn.addEventListener('click', () => connect(wallet, btn));
    return btn;
  };

  const render = () => {
    let installed = getAllWallets();
    if (startWith === 'evm' || startWith === 'solana') {
      installed = [...installed.filter((w) => w.chain === startWith), ...installed.filter((w) => w.chain !== startWith)];
    }
    const none = !installed.length;
    setChildren(body,
      signedIn ? el('button', { class: 'wallet-btn continue-btn', type: 'button', onclick: goToDashboard },
        walletIcon(CHAIN[signedIn.chain].token, signedIn.chain),
        el('span', { class: 'w-name' }, `Continue as ${shortAddress(signedIn.address)}`),
        icon('chevron', 16)) : null,
      signedIn ? el('p', { class: 'muted switch-hint' }, 'Or connect another account:') : null,
      installed.length ? el('div', { class: 'wallet-list' }, installed.map(walletButton)) : null,
      none && isMobile()
        ? el('div', { class: 'wallet-list' }, mobileDeepLinks().map((l) => el('a', { class: 'wallet-btn', href: l.url },
          walletIcon(/phantom/i.test(l.name) ? '/assets/img/wallets/phantom.svg' : '/assets/img/wallets/metamask.svg', /phantom/i.test(l.name) ? 'solana' : 'evm'),
          el('span', { class: 'w-name' }, l.name))))
        : null,
      none && !isMobile() ? el('p', { class: 'muted none' }, 'No wallet found in this browser. Install one:') : null,
      none && !isMobile() ? el('div', { class: 'wallet-list missing' },
        KNOWN_WALLETS.filter((k) => ['metamask', 'phantom', 'rabby', 'solflare'].includes(k.key)).map((k) => el('a', {
          class: 'wallet-btn ghost', href: k.url, target: '_blank', rel: 'noopener noreferrer',
        },
        walletIcon(k.icon, k.chains[0]),
        el('span', { class: 'w-name' }, k.name),
        el('span', { class: 'w-chains' }, k.chains.map(chainBadge)),
        el('span', { class: 'w-hint' }, 'Install')))) : null,
    );
  };

  async function connect(wallet, btn) {
    if (busy) return;
    busy = true;
    body.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    btn.appendChild(el('span', { class: 'spinner', 'aria-label': 'Waiting for wallet' }));
    try {
      if (current) {
        // switching account: let the wallet show its account picker, then start a clean session
        if (wallet.chain === 'evm') await chooseEvmAccount(wallet.provider, wallet);
        await supabase.auth.signOut({ scope: 'local' });
        current = null;
      }
      await signInWithWallet(wallet);
      try {
        const { data } = await supabase.auth.getSession();
        const lw = loginWalletOf(data?.session?.user);
        if (lw?.address) rememberLoginWallet(lw.address, wallet.id);
      } catch { /* not essential */ }
      goToDashboard();
    } catch (err) {
      console.error(err);
      busy = false;
      render();
      if (err?.needsSetup) openSetup(wallet, () => { const b = body.querySelector(`[data-wallet="${wallet.id}"]`); if (b) connect(wallet, b); });
      else toast(friendlyError(err), 'error', 8000);
    }
  }

  render();
  const stop = onWalletsChanged(() => { if (!busy) render(); });
  openModal({ title: 'Connect wallet', size: 'sm', body, onClose: () => stop() });
}

/**
 * The wallet extension is installed but did not give an account: usually no
 * wallet has been created in it yet (or it is locked / the network is off).
 * Browsers do not let a website open an extension's own pages, so we guide
 * the user to open it from the toolbar, plus the wallet's official page.
 */
function openSetup(wallet, retry) {
  const k = knownWallet(wallet);
  const name = wallet.brandName || k?.name || wallet.name;
  const net = wallet.chain === 'evm' ? 'Ethereum' : 'Solana';
  const close = openModal({
    title: `Set up ${name}`,
    size: 'sm',
    body: el('div', { class: 'setup' },
      el('div', { class: 'setup-head' },
        el('img', { src: wallet.icon || k?.icon || '/assets/img/tokens/eth.svg', alt: '', width: '44', height: '44' }),
        el('p', {}, `${name} is installed in this browser, but it did not share a wallet account.`)),
      el('ol', { class: 'setup-steps' },
        el('li', {}, `Click the ${name} icon in the browser toolbar (inside the puzzle-piece Extensions menu if you don't see it).`),
        el('li', {}, 'Choose “Create a new wallet” (or import an existing one) and finish the setup. If you already have a wallet, unlock it.'),
        el('li', {}, `Make sure ${net} is enabled in ${name}'s settings.`),
        el('li', {}, 'Come back here and press “Try again”.'))),
    footer: el('div', { class: 'right' },
      k?.url ? el('a', { class: 'btn', href: k.url, target: '_blank', rel: 'noopener noreferrer' }, icon('ext', 14), `${name} website`) : null,
      el('button', { class: 'btn btn-primary', type: 'button', onclick: () => { close(); retry(); } }, 'Try again')),
  });
}

document.querySelectorAll('[data-connect]').forEach((b) => b.addEventListener('click', () => openConnect()));

// ---------------------------------------------------------------------
// Legacy e-mail accounts (created before wallet sign-in): /?email
// No sign-up: new users join with a wallet.
// ---------------------------------------------------------------------
if (params.has('email')) {
  const email = el('input', { type: 'email', class: 'input', autocomplete: 'email', placeholder: 'E-mail' });
  const password = el('input', { type: 'password', class: 'input', autocomplete: 'current-password', placeholder: 'Password' });
  const form = el('form', { class: 'email-form' }, email, password,
    el('button', { class: 'btn btn-primary', type: 'submit' }, 'Log in'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const { error } = await supabase.auth.signInWithPassword({ email: email.value.trim(), password: password.value });
    if (error) return toast(friendlyError(error), 'error', 6000);
    goToDashboard();
  });
  openModal({ title: 'E-mail log in', size: 'sm', body: form });
}

let recoveryOpen = false;
function askNewPassword() {
  if (recoveryOpen) return;
  recoveryOpen = true;
  const input = el('input', { type: 'password', class: 'input', minlength: '8', autocomplete: 'new-password', placeholder: 'New password (min 8)' });
  const close = openModal({
    title: 'New password',
    size: 'sm',
    body: input,
    footer: el('div', { class: 'right' },
      el('button', {
        class: 'btn btn-primary', type: 'button',
        onclick: async () => {
          if (input.value.length < 8) return toast('Use at least 8 characters.', 'error');
          const { error } = await supabase.auth.updateUser({ password: input.value });
          if (error) return toast(friendlyError(error), 'error');
          close();
          goToDashboard();
        },
      }, 'Save'),
    ),
    onClose: () => { recoveryOpen = false; },
  });
}

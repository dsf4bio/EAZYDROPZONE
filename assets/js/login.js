import { supabase } from './supabase.js';
import { DASHBOARD_PAGE } from './config.js';
import { el, toast, friendlyError, openModal } from './ui.js';
import {
  getEvmWallets, getSolanaWallets, onWalletsChanged, signInWithWallet, evmAlreadyConnected,
  isMobile, mobileDeepLinks, INSTALL_LINKS,
} from './wallets.js';

document.getElementById('year').textContent = new Date().getFullYear();

function goToDashboard() {
  window.location.replace(DASHBOARD_PAGE);
}

// Coming back from a "reset password" e-mail: ask for the new password first.
const isRecovery = /type=recovery/.test(window.location.hash + window.location.search);

supabase.auth.onAuthStateChange((event) => {
  if (event === 'PASSWORD_RECOVERY') askNewPassword();
});

// Already signed in? Skip the login page.
supabase.auth.getSession().then(({ data }) => {
  if (data?.session && !isRecovery) goToDashboard();
});

// ---------------------------------------------------------------------
// One "Connect wallet" button → modal with EVM / Solana choice
// ---------------------------------------------------------------------
let network = localStorage.getItem('edz:network') || 'evm';

function openConnect() {
  let busy = false;
  const tabs = el('div', { class: 'net-tabs', role: 'tablist' });
  const list = el('div', { class: 'wallet-list', 'aria-live': 'polite' });
  const status = el('p', { class: 'status-line', role: 'status' });

  const drawTabs = () => {
    tabs.replaceChildren(
      ...[['evm', 'EVM', 'Ethereum · Base · Arbitrum · BNB…'], ['solana', 'Solana', 'Phantom · Solflare · Backpack']].map(([id, label, sub]) =>
        el('button', {
          class: 'net-tab', type: 'button', role: 'tab', 'aria-selected': String(network === id), dataset: { network: id },
          onclick: () => { network = id; localStorage.setItem('edz:network', id); drawTabs(); drawList(); },
        }, label, el('small', {}, sub))),
    );
  };

  const walletButton = (wallet) => {
    const iconNode = wallet.icon ? el('img', { src: wallet.icon, alt: '' }) : (wallet.chain === 'solana' ? '◎' : 'Ξ');
    const btn = el('button', { class: 'wallet-btn', type: 'button', dataset: { wallet: wallet.id } },
      el('span', { class: 'w-icon' }, iconNode),
      el('span', { class: 'w-name' }, wallet.name),
      el('span', { class: 'w-hint' }, 'Detected'));
    btn.addEventListener('click', () => connect(wallet, btn));
    return btn;
  };

  const drawList = () => {
    const wallets = network === 'evm' ? getEvmWallets() : getSolanaWallets();
    if (wallets.length) {
      list.replaceChildren(...wallets.map(walletButton));
      return;
    }
    const box = el('div', { class: 'no-wallet' });
    if (isMobile()) {
      box.append(el('p', {}, 'Open this page inside your wallet app to sign in:'),
        ...mobileDeepLinks().map((l) => el('a', { class: 'btn', href: l.url }, l.name)));
    } else {
      const links = INSTALL_LINKS.filter((l) => network === 'evm' || /Phantom/.test(l.name));
      box.append(el('p', {}, `No ${network === 'evm' ? 'EVM' : 'Solana'} wallet found in this browser.`),
        ...links.map((l) => el('a', { class: 'btn', href: l.url, target: '_blank', rel: 'noopener noreferrer' }, l.name)));
    }
    list.replaceChildren(box);
  };

  async function connect(wallet, btn) {
    if (busy) return;
    busy = true;
    const buttons = list.querySelectorAll('button');
    buttons.forEach((b) => { b.disabled = true; });
    const spinner = el('span', { class: 'spinner', 'aria-hidden': 'true' });
    btn.querySelector('.w-hint').replaceWith(spinner);
    const alreadyConnected = wallet.chain === 'evm' && (await evmAlreadyConnected(wallet.provider));
    status.textContent = alreadyConnected
      ? `Sign the message in ${wallet.name} to log in…`
      : `Step 1 of 2: approve the connection in ${wallet.name}. Then sign the message.`;
    try {
      await signInWithWallet(wallet);
      status.textContent = 'Signed in — opening your dashboard…';
      goToDashboard();
    } catch (err) {
      console.error(err);
      status.textContent = '';
      toast(friendlyError(err), 'error', 8000);
      busy = false;
      drawList();
    }
  }

  drawTabs();
  drawList();
  const stop = onWalletsChanged(() => { if (!busy) drawList(); });

  openModal({
    title: 'Connect wallet',
    size: 'sm',
    body: [
      tabs,
      el('p', { class: 'steps' },
        el('span', {}, el('b', {}, '1'), 'Connect'),
        el('span', {}, el('b', {}, '2'), 'Sign a free message')),
      list,
      status,
    ],
    onClose: () => stop(),
  });
}

document.getElementById('btn-connect').addEventListener('click', openConnect);
// Extensions sometimes announce themselves a moment after load: nothing to do,
// the modal reads the list when it opens and refreshes on new announcements.

// ---------------------------------------------------------------------
// E-mail login (accounts created before wallet sign-in)
// ---------------------------------------------------------------------
document.getElementById('btn-email').addEventListener('click', () => {
  const email = el('input', { id: 'email', type: 'email', class: 'input', autocomplete: 'email', required: true });
  const password = el('input', { id: 'password', type: 'password', class: 'input', autocomplete: 'current-password', required: true });
  const submit = el('button', { class: 'btn btn-primary', type: 'submit', id: 'email-submit' }, 'Log in');

  const creds = () => {
    const v = { email: email.value.trim(), password: password.value };
    if (!v.email || !v.password) { toast('Enter e-mail and password.', 'error'); return null; }
    return v;
  };

  const form = el('form', { class: 'email-form', novalidate: true },
    el('div', { class: 'field' }, el('label', { for: 'email' }, 'E-mail'), email),
    el('div', { class: 'field' }, el('label', { for: 'password' }, 'Password'), password),
    el('div', { class: 'email-actions' },
      submit,
      el('button', {
        class: 'btn btn-ghost btn-sm', type: 'button',
        onclick: async () => {
          const v = creds();
          if (!v) return;
          const { error } = await supabase.auth.signUp(v);
          if (error) return toast(friendlyError(error), 'error', 6000);
          toast('Account created. Check your inbox to confirm your e-mail, then log in.', 'success', 7000);
        },
      }, 'Create account'),
      el('button', {
        class: 'btn btn-ghost btn-sm', type: 'button',
        onclick: async () => {
          const v = email.value.trim();
          if (!v) { email.focus(); return toast('Enter your e-mail first.', 'error'); }
          const { error } = await supabase.auth.resetPasswordForEmail(v, { redirectTo: window.location.href });
          if (error) return toast(friendlyError(error), 'error');
          toast('Recovery e-mail sent.', 'success');
        },
      }, 'Forgot password?')));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = creds();
    if (!v) return;
    submit.disabled = true;
    try {
      const { error } = await supabase.auth.signInWithPassword(v);
      if (error) throw error;
      goToDashboard();
    } catch (err) {
      toast(friendlyError(err), 'error', 6000);
    } finally {
      submit.disabled = false;
    }
  });

  openModal({ title: 'Log in with e-mail', size: 'sm', body: form });
});

let recoveryOpen = false;
function askNewPassword() {
  if (recoveryOpen) return;
  recoveryOpen = true;
  const input = el('input', { type: 'password', class: 'input', minlength: '8', autocomplete: 'new-password' });
  const close = openModal({
    title: 'Choose a new password',
    size: 'sm',
    body: el('div', { class: 'field' }, el('label', {}, 'New password (min 8 characters)'), input),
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
      }, 'Save password'),
    ),
    onClose: () => { recoveryOpen = false; },
  });
}

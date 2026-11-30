import { supabase } from './supabase.js';
import { DASHBOARD_PAGE } from './config.js';
import { el, toast, friendlyError, openModal } from './ui.js';
import {
  getEvmWallets, getSolanaWallets, onWalletsChanged, signInWithWallet,
  isMobile, mobileDeepLinks, INSTALL_LINKS,
} from './wallets.js';

const list = document.getElementById('wallet-list');
document.getElementById('year').textContent = new Date().getFullYear();

let busy = false;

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

function walletButton(wallet) {
  const iconNode = wallet.icon
    ? el('img', { src: wallet.icon, alt: '' })
    : document.createTextNode(wallet.chain === 'solana' ? '◎' : 'Ξ');
  const btn = el('button', { class: 'wallet-btn', type: 'button', dataset: { wallet: wallet.id } },
    el('span', { class: 'w-icon' }, iconNode),
    el('span', { class: 'w-name' }, wallet.name),
    el('span', { class: `badge ${wallet.chain}` }, wallet.chain === 'solana' ? 'Solana' : 'EVM'),
  );
  btn.addEventListener('click', () => connect(wallet, btn));
  return btn;
}

async function connect(wallet, btn) {
  if (busy) return;
  busy = true;
  const buttons = list.querySelectorAll('button');
  buttons.forEach((b) => { b.disabled = true; });
  const spinner = el('span', { class: 'spinner', 'aria-label': 'Waiting for wallet' });
  btn.appendChild(spinner);
  try {
    await signInWithWallet(wallet);
    toast('Signed in — loading your dashboard…', 'success', 1500);
    goToDashboard();
  } catch (err) {
    console.error(err);
    toast(friendlyError(err), 'error', 6000);
  } finally {
    busy = false;
    spinner.remove();
    buttons.forEach((b) => { b.disabled = false; });
  }
}

function render() {
  const evm = getEvmWallets();
  const sol = getSolanaWallets();
  list.replaceChildren();

  if (!evm.length && !sol.length) {
    const box = el('div', { class: 'no-wallet' });
    if (isMobile()) {
      box.append(
        el('p', {}, 'Open this page inside your wallet app to sign in:'),
        ...mobileDeepLinks().map((l) => el('a', { class: 'btn', href: l.url }, l.name)),
      );
    } else {
      box.append(
        el('p', {}, 'No wallet extension detected in this browser.'),
        ...INSTALL_LINKS.map((l) => el('a', { class: 'btn', href: l.url, target: '_blank', rel: 'noopener noreferrer' }, l.name)),
      );
    }
    list.appendChild(box);
    return;
  }

  if (evm.length) {
    list.appendChild(el('div', { class: 'wallet-group-title' }, 'Ethereum & EVM chains'));
    evm.forEach((w) => list.appendChild(walletButton(w)));
  }
  if (sol.length) {
    list.appendChild(el('div', { class: 'wallet-group-title' }, 'Solana'));
    sol.forEach((w) => list.appendChild(walletButton(w)));
  }
}

render();
onWalletsChanged(render);
// Some extensions inject a little after page load.
setTimeout(render, 600);
window.addEventListener('load', () => setTimeout(render, 200));

// ---------------------------------------------------------------------
// E-mail login (kept for accounts created before wallet sign-in)
// ---------------------------------------------------------------------
const form = document.getElementById('email-form');
const emailInput = document.getElementById('email');
const passwordInput = document.getElementById('password');

function credentials() {
  const email = emailInput.value.trim();
  const password = passwordInput.value;
  if (!email || !password) {
    toast('Enter e-mail and password.', 'error');
    return null;
  }
  return { email, password };
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const creds = credentials();
  if (!creds) return;
  const submit = document.getElementById('email-submit');
  submit.disabled = true;
  try {
    const { error } = await supabase.auth.signInWithPassword(creds);
    if (error) throw error;
    goToDashboard();
  } catch (err) {
    toast(friendlyError(err), 'error', 6000);
  } finally {
    submit.disabled = false;
  }
});

document.getElementById('email-signup').addEventListener('click', async () => {
  const creds = credentials();
  if (!creds) return;
  const { error } = await supabase.auth.signUp(creds);
  if (error) return toast(friendlyError(error), 'error', 6000);
  toast('Account created. Check your inbox to confirm your e-mail, then log in.', 'success', 7000);
});

document.getElementById('email-forgot').addEventListener('click', () => {
  const input = el('input', { type: 'email', class: 'input', placeholder: 'you@example.com', value: emailInput.value.trim() });
  const close = openModal({
    title: 'Reset password',
    size: 'sm',
    body: el('div', { class: 'field' }, el('label', {}, 'E-mail'), input),
    footer: el('div', { class: 'right' },
      el('button', {
        class: 'btn btn-primary', type: 'button',
        onclick: async () => {
          const email = input.value.trim();
          if (!email) return;
          const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: window.location.href });
          if (error) return toast(friendlyError(error), 'error');
          toast('Recovery e-mail sent.', 'success');
          close();
        },
      }, 'Send link'),
    ),
  });
});

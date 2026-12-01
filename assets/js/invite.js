// "Invite & earn": invite link, referrals and posts on X.
//   +50 $EDZ to you and +50 to your friend when the friend completes a project card
//   +10 $EDZ per post on X with your invite link, verified (max 2)
// Everything is checked on the server (edz_apply_referral, edz_referral_info,
// Edge Function verify-share).
import { supabase } from './supabase.js?v=202612011903';
import { el, icon, toast, copyText, setChildren } from './ui.js?v=202612011903';

const SITE = 'https://easydropzone.com';
const REF_KEY = 'edz:ref';
const SHARE_FN = 'verify-share';
export const REFERRAL_BONUS = 50;
export const SHARE_BONUS = 10;

const inviteLink = (code) => `${SITE}/r/${code}`;
const shareText = (code) => [
  'I track my crypto airdrops and earn $EDZ points on EasyDropZone 🪂',
  '',
  `Join with my invite code ${code} and get +${REFERRAL_BONUS} $EDZ 👇`,
  inviteLink(code),
  '',
  '#airdrop #crypto #EDZ',
].join('\n');

const SHARE_REASONS = {
  bad_url: 'Paste the link of your post (https://x.com/you/status/…).',
  post_not_found: 'Post not found. Is it public? Wait a few seconds after posting and try again.',
  code_missing: 'This post does not contain your invite link or code. Post the suggested text.',
  post_already_used: 'This post was already used by another account.',
  max_shares: `You already have the maximum of 2 verified posts.`,
  no_code: 'Your invite code is not ready yet. Reload the page and try again.',
  x_unreachable: 'X is not answering right now. Try again in a minute.',
  not_deployed: `The verification service is not active yet (Edge Function "${SHARE_FN}").`,
  network: 'Network error. Check your connection and try again.',
};

let root = null;
let info = null;
let onPoints = () => {};

/** Reads a pending invite code saved by the landing page (valid 30 days). */
function pendingCode() {
  try {
    const saved = JSON.parse(localStorage.getItem(REF_KEY) || 'null');
    if (saved?.code && Date.now() - Number(saved.at || 0) < 30 * 86400000) return saved.code;
    localStorage.removeItem(REF_KEY);
  } catch { /* ignore */ }
  return null;
}

/** Applies the invite code of the link the user arrived from (once). */
async function applyPendingReferral() {
  const code = pendingCode();
  if (!code) return;
  const { data, error } = await supabase.rpc('edz_apply_referral', { p_code: code });
  if (error) return; // keep it for the next visit
  try { localStorage.removeItem(REF_KEY); } catch { /* ignore */ }
  if (data?.ok && data.verified) {
    toast(`Invite bonus unlocked: +${REFERRAL_BONUS} $EDZ`, 'success', 7000);
    onPoints();
  } else if (data?.ok) {
    toast(`Invite accepted! Complete your first project card to unlock +${REFERRAL_BONUS} $EDZ for you and your friend.`, 'success', 9000);
  } else if (data?.reason === 'not_new') {
    toast('Invite links are for new accounts only.', 'info', 6000);
  } else if (data?.reason === 'unknown_code') {
    toast('This invite link is not valid.', 'info', 6000);
  }
}

export async function initInvite(container, { onPointsChanged } = {}) {
  root = container;
  onPoints = onPointsChanged || (() => {});
  await applyPendingReferral();
  await refreshInvite();
  // points changed (e.g. a card completed): the pending invite bonus may be unlocked now
  document.addEventListener('edz:update', () => {
    if (info?.referred && !info.referred_verified) refreshInvite();
  });
}

export async function refreshInvite() {
  if (!root) return;
  const { data, error } = await supabase.rpc('edz_referral_info');
  if (error) {
    // migration not run yet: hide the section instead of showing an error
    root.hidden = true;
    return;
  }
  info = data;
  root.hidden = false;
  render();
}

function render() {
  const link = inviteLink(info.code);
  const sharesLeft = Math.max(0, (info.shares_max || 2) - (info.shares || 0));
  const verifyBox = el('div', { class: 'share-verify', hidden: true });

  setChildren(root,
    el('header', { class: 'sec-head' },
      el('span', { class: 'sec-icon' }, icon('gift', 16)),
      el('h2', {}, 'Invite & earn'),
      el('span', { class: 'invite-badge', title: 'For you and for each friend, when the friend completes a project card' }, `+${REFERRAL_BONUS} / friend`)),

    info.referred && !info.referred_verified
      ? el('p', { class: 'invite-note' }, icon('flame', 14),
        `You were invited: complete your first project card to unlock +${REFERRAL_BONUS} $EDZ (for you and your friend).`)
      : null,

    el('div', { class: 'invite-link' },
      el('span', { class: 'mono', title: link }, link.replace('https://', '')),
      el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Copy invite link', onclick: () => copyText(link) }, icon('copy', 15))),

    el('div', { class: 'invite-stats' },
      el('span', {}, el('b', {}, String(info.invited)), ' invited'),
      el('span', {}, el('b', {}, String(info.verified)), ' verified'),
      el('span', { class: 'gold' }, el('b', {}, `+${Number(info.earned).toLocaleString('en-US')}`), ' $EDZ')),

    el('div', { class: 'share-row' },
      el('button', {
        class: 'btn btn-sm share-x', type: 'button', disabled: sharesLeft === 0,
        onclick: () => {
          window.open(`https://x.com/intent/post?text=${encodeURIComponent(shareText(info.code))}`, '_blank', 'noopener');
          verifyBox.hidden = false;
          verifyBox.querySelector('input')?.focus();
        },
      }, xLogo(), sharesLeft ? `Post on X · +${SHARE_BONUS}` : 'Posts verified'),
      el('span', { class: 'share-count', title: 'Verified posts (max 2)' }, `${info.shares}/${info.shares_max}`),
      sharesLeft ? el('button', { class: 'link-btn', type: 'button', onclick: () => { verifyBox.hidden = !verifyBox.hidden; } }, 'Already posted?') : ''),

    sharesLeft ? fillVerify(verifyBox) : null,

    el('p', { class: 'invite-rules' },
      `Friends get +${REFERRAL_BONUS} and you get +${REFERRAL_BONUS} when they complete their first project card. `
      + `+${SHARE_BONUS} per verified post on X (max 2). New accounts only.`),
  );
}

function fillVerify(box) {
  const input = el('input', { class: 'input', type: 'url', placeholder: 'Paste the link of your post on X', spellcheck: 'false', 'aria-label': 'Link of your post on X' });
  const status = el('p', { class: 'share-status', role: 'status' });
  const btn = el('button', { class: 'btn btn-sm btn-primary', type: 'button' }, 'Verify');
  let busy = false;
  const go = async () => {
    if (busy) return;
    busy = true;
    btn.disabled = true;
    status.textContent = 'Checking your post…';
    const r = await callVerifyShare(input.value.trim());
    busy = false;
    btn.disabled = false;
    if (r.status === 'ok') {
      status.textContent = '';
      toast(r.awarded ? `Post verified: +${SHARE_BONUS} $EDZ` : 'Post already verified', 'success', 6000);
      onPoints();
      await refreshInvite();
      return;
    }
    status.textContent = SHARE_REASONS[r.reason] || `Could not verify the post (${r.reason || 'error'}).`;
  };
  btn.addEventListener('click', go);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  box.replaceChildren(el('div', { class: 'share-verify-row' }, input, btn), status);
  return box;
}

async function callVerifyShare(url) {
  let res;
  try {
    res = await supabase.functions.invoke(SHARE_FN, { body: { url } });
  } catch (err) {
    return { status: 'error', reason: 'network', detail: String(err?.message || err) };
  }
  const { data, error } = res;
  if (!error) return data;
  let body = null;
  try { body = await error.context?.json?.(); } catch { /* not JSON */ }
  const status = error.context?.status;
  if (status === 404 || body?.code === 'NOT_FOUND') return { status: 'error', reason: 'not_deployed' };
  if (body?.status) return body;
  if (/Failed to send|fetch/i.test(error.message)) return { status: 'error', reason: 'network' };
  return { status: 'error', reason: body?.reason || 'server' };
}

function xLogo() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<path fill="currentColor" d="M18.9 2H22l-6.8 7.8L23 22h-6.2l-4.8-6.3L6.4 22H3.3l7.3-8.3L1 2h6.3l4.4 5.8L18.9 2Zm-1.1 18h1.7L6.3 3.9H4.5L17.8 20Z"/>';
  return svg;
}

// SINGLE-FILE version of verify-share (index.ts + share.ts), for pasting
// into Supabase Dashboard → Edge Functions → Deploy a new function → Via Editor.
// The function name must be exactly: verify-share
// Generated from the files next to it: edit those, not this one.
// Supabase Edge Function: verify-share
// POST { url: 'https://x.com/<user>/status/<id>' } with the user's session.
//
// Checks that the post on X is public and contains the user's invite code
// (and, if the user connected an X account, that it was written by it), then
// records it: +10 $EDZ per post, max 2 per account (public.edz_record_share).
//
// Deploy:  supabase functions deploy verify-share
import { createClient } from 'npm:@supabase/supabase-js@2';

// Checks that a post on X exists, is public and contains the user's invite
// code; if the user connected an X account, the post must be written by it.
// Uses only public, key-less endpoints (no paid X API):
//   1. cdn.syndication.twimg.com/tweet-result (embed data: author id + text)
//   2. publish.twitter.com/oembed           (official oEmbed, fallback)

type XAccount = { id: string; username: string };
type ShareResult =
  | { status: 'ok'; tweetId: string; author: string; url: string }
  | { status: 'invalid'; reason: 'bad_url' | 'post_not_found' | 'code_missing' | 'wrong_author' }
  | { status: 'error'; reason: 'x_unreachable'; detail?: string };

const TWEET_URL = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{5,25})(?:[/?#].*)?$/i;

function parseTweetUrl(raw: string): { user: string; id: string } | null {
  const m = TWEET_URL.exec(String(raw || '').trim());
  return m ? { user: m[1], id: m[2] } : null;
}

/** Token used by the X embed (same formula as Vercel's react-tweet). */
function syndicationToken(id: string): string {
  return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
}

const hasCode = (text: string, code: string) =>
  new RegExp(`(^|[^A-Za-z0-9])${code}([^A-Za-z0-9]|$)`, 'i').test(text);
const sameName = (a: string, b: string) => !!a && !!b && a.replace(/^@/, '').toLowerCase() === b.replace(/^@/, '').toLowerCase();

async function verifyShare(rawUrl: string, code: string, account: XAccount | null, fetchFn: typeof fetch = fetch): Promise<ShareResult> {
  const t = parseTweetUrl(rawUrl);
  if (!t) return { status: 'invalid', reason: 'bad_url' };
  const canonical = `https://x.com/${t.user}/status/${t.id}`;
  let notFound = 0;
  let lastError = '';

  // 1) embed data: has the author's numeric id, which never changes
  try {
    const res = await fetchFn(`https://cdn.syndication.twimg.com/tweet-result?id=${t.id}&lang=en&token=${syndicationToken(t.id)}`);
    if (res.ok) {
      const j = await res.json();
      if (j?.__typename === 'TweetTombstone' || !j?.id_str) {
        notFound++;
      } else {
        const author = String(j?.user?.screen_name || '');
        const authorId = String(j?.user?.id_str || '');
        if (account && !(authorId && authorId === account.id) && !sameName(author, account.username)) return { status: 'invalid', reason: 'wrong_author' };
        const urls = (j?.entities?.urls || []).map((u: { expanded_url?: string }) => u.expanded_url || '').join(' ');
        return hasCode(`${j?.text || ''} ${urls}`, code)
          ? { status: 'ok', tweetId: t.id, author: author || account?.username || t.user, url: canonical }
          : { status: 'invalid', reason: 'code_missing' };
      }
    } else if (res.status === 404) notFound++;
    else lastError = `syndication ${res.status}`;
  } catch (err) { lastError = String(err); }

  // 2) oEmbed: author by username
  try {
    const res = await fetchFn(`https://publish.twitter.com/oembed?omit_script=true&dnt=true&url=${encodeURIComponent(`https://twitter.com/${t.user}/status/${t.id}`)}`);
    if (res.ok) {
      const j = await res.json();
      const author = String(j?.author_url || '').split('/').pop() || t.user;
      if (account && !sameName(author, account.username)) return { status: 'invalid', reason: 'wrong_author' };
      return hasCode(String(j?.html || ''), code)
        ? { status: 'ok', tweetId: t.id, author, url: canonical }
        : { status: 'invalid', reason: 'code_missing' };
    }
    if (res.status === 404 || res.status === 403) notFound++;
    else lastError = `oembed ${res.status}`;
  } catch (err) { lastError = String(err); }

  if (notFound > 0) return { status: 'invalid', reason: 'post_not_found' };
  return { status: 'error', reason: 'x_unreachable', detail: lastError };
}


const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const url = Deno.env.get('SUPABASE_URL')!;
  const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

  const authHeader = req.headers.get('Authorization') ?? '';
  const userClient = createClient(url, anon, { global: { headers: { Authorization: authHeader } } });
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) return json({ error: 'not_authenticated' }, 401);

  let body: { url?: string };
  try { body = await req.json(); } catch { return json({ error: 'bad_request' }, 400); }

  const admin = createClient(url, service);
  const { data: codeRow } = await admin.from('referral_codes').select('code').eq('user_id', user.id).maybeSingle();
  if (!codeRow?.code) return json({ status: 'invalid', reason: 'no_code' }, 422);
  // optional: a connected X account (only if "Connect X" is enabled)
  const { data: xRow } = await admin.from('x_accounts').select('x_id, username').eq('user_id', user.id).maybeSingle();
  const account = xRow?.x_id ? { id: xRow.x_id, username: xRow.username } : null;

  const result = await verifyShare(String(body.url ?? ''), codeRow.code, account);
  if (result.status === 'error') return json(result, 502);
  if (result.status !== 'ok') return json(result, 422);

  const { data, error } = await admin.rpc('edz_record_share', {
    p_user: user.id, p_tweet_id: result.tweetId, p_url: result.url, p_author: result.author,
  });
  if (error) return json({ status: 'error', reason: 'db', detail: error.message }, 500);
  if (!data?.ok) return json({ status: 'invalid', reason: data?.reason ?? 'rejected' }, 409);
  return json({ status: 'ok', awarded: !!data.awarded, count: data.count ?? null, author: result.author });
});

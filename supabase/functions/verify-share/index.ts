// Supabase Edge Function: verify-share
// POST { url: 'https://x.com/<user>/status/<id>' } with the user's session.
//
// Checks that the post on X is public and contains the user's invite code
// (and, if the user connected an X account, that it was written by it), then
// records it: +10 $EDZ per post, max 2 per account (public.edz_record_share).
//
// Deploy:  supabase functions deploy verify-share
import { createClient } from 'npm:@supabase/supabase-js@2';
import { verifyShare } from './share.ts';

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

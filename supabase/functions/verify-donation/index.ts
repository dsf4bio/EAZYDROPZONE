// Supabase Edge Function: verify-donation
// POST { chain: 'ethereum' | 'base' | 'arbitrum' | 'optimism' | 'bitcoin', tx: string }
// with the user's session (supabase.functions.invoke adds it).
//
// Checks the transaction on-chain and, if valid, records it; the dashboard then
// lets the user claim +1000 $EDZ once per account (public.edz_claim).
//
// Deploy:  supabase functions deploy verify-donation
// Minimum: ~7 USD (live ETH/BTC price; 10% tolerance for price moves).
// Optional secrets: DONATION_BTC, DONATION_EVM, MIN_DONATION_USD, MIN_DONATION_WEI,
//   MIN_DONATION_SATS (fallbacks if no price), RPC_ETHEREUM, RPC_BASE, RPC_ARBITRUM, RPC_OPTIMISM, MEMPOOL_API
import { createClient } from 'npm:@supabase/supabase-js@2';
import { configFromEnv, verifyBtc, verifyEvm } from './verify.ts';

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

  // who is calling?
  const authHeader = req.headers.get('Authorization') ?? '';
  const userClient = createClient(url, anon, { global: { headers: { Authorization: authHeader } } });
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) return json({ error: 'not_authenticated' }, 401);

  let body: { chain?: string; tx?: string };
  try { body = await req.json(); } catch { return json({ error: 'bad_request' }, 400); }
  const chain = String(body.chain ?? '').toLowerCase();
  const tx = String(body.tx ?? '').trim();

  const admin = createClient(url, service);
  const cfg = configFromEnv((k) => Deno.env.get(k));

  let result;
  try {
    if (chain === 'bitcoin') {
      result = await verifyBtc(tx, cfg);
    } else {
      const { data: wallets } = await admin.from('user_wallets').select('address').eq('user_id', user.id).eq('chain', 'evm');
      result = await verifyEvm(chain, tx, (wallets ?? []).map((w) => w.address), cfg);
    }
  } catch (err) {
    return json({ status: 'error', reason: 'chain_unreachable', detail: String(err) }, 502);
  }

  if (result.status !== 'ok') return json(result, result.status === 'pending' ? 202 : 422);

  const { data, error } = await admin.rpc('edz_record_donation', {
    p_user: user.id, p_chain: chain, p_tx: tx, p_amount: result.amount,
  });
  if (error) return json({ status: 'error', reason: 'db', detail: error.message }, 500);
  if (!data?.ok) return json({ status: 'invalid', reason: data?.reason ?? 'rejected' }, 409);
  return json({ status: 'ok', amount: result.amount, awarded: data.awarded });
});

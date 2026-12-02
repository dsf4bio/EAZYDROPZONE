// SINGLE-FILE version of verify-donation (index.ts + verify.ts), for pasting
// into Supabase Dashboard → Edge Functions → Deploy a new function → Via Editor.
// The function name must be exactly: verify-donation
// Generated from the files next to it: edit those, not this one.
// Supabase Edge Function: verify-donation
// POST { chain: 'ethereum' | 'base' | 'arbitrum' | 'optimism' | 'bitcoin', tx: string }
// with the user's session (supabase.functions.invoke adds it).
//
// Checks the transaction on-chain and, if valid, records it; the dashboard then
// lets the user claim +1000 $EDZ once per account (public.edz_claim).
//
// Deploy:  supabase functions deploy verify-donation
// Proof of ownership: sent from the user's verified (login) wallet, or with the
// exact amount of one of their donation intents (public.donation_intents).
// Minimum: ~7 USD (live ETH/BTC price; 10% tolerance for price moves).
// Optional secrets: DONATION_BTC, DONATION_EVM, MIN_DONATION_USD, MIN_DONATION_WEI,
//   MIN_DONATION_SATS (fallbacks if no price), RPC_ETHEREUM, RPC_BASE, RPC_ARBITRUM, RPC_OPTIMISM, MEMPOOL_API
import { createClient } from 'npm:@supabase/supabase-js@2';

// On-chain verification of a donation. Pure logic (fetch is injected) so it
// can be tested outside Deno: see tests/functions/verify.test.mjs.

type Result =
  | { status: 'ok'; amount: string; from?: string; usd?: number; intentId?: number | string | null }
  | { status: 'pending' }
  | { status: 'invalid'; reason: string };

/** Open donation intent of the user: exact amount (wei or sats) and validity window. */
type Intent = { id: number | string; amount: string; created_at: string; expires_at: string };
/** Who may count a donation: the user's VERIFIED wallets (login) and open intents. */
type Proof = { verifiedWallets: string[]; intents: Intent[] };

// a block can be timestamped slightly before the server clock
const CLOCK_SLACK_MS = 2 * 60 * 1000;

/** Intent with exactly this amount whose window contains the block time. */
function matchIntent(intents: Intent[], amount: bigint, blockTimeMs: number | null): { intent: Intent | null; reason?: string } {
  const same = intents.filter((i) => BigInt(String(i.amount).split('.')[0]) === amount);
  if (!same.length) return { intent: null, reason: 'amount_mismatch' };
  if (blockTimeMs == null) return { intent: null, reason: 'time_unknown' }; // never accept without the block time
  const ok = same.find((i) => blockTimeMs >= Date.parse(i.created_at) - CLOCK_SLACK_MS && blockTimeMs <= Date.parse(i.expires_at));
  return ok ? { intent: ok } : { intent: null, reason: 'tx_before_intent' };
}

type Config = {
  btcAddress: string;
  evmAddress: string;
  minWei: bigint; // fallback minimum when no USD price is available
  minSats: number; // fallback minimum when no USD price is available
  minUsd: number; // minimum value of a donation for the bonus, in USD
  usdTolerance: number; // accepted price drift between sending and verifying (0.1 = 10%)
  rpc: Record<string, string>;
  mempool: string;
};

const EVM_CHAINS = ['ethereum', 'base', 'arbitrum', 'optimism'] as const;
// Mainnet chain ids only: testnets (Sepolia, Holesky, Base Sepolia, …) are never accepted.
const MAINNET_CHAIN_IDS: Record<string, bigint> = { ethereum: 1n, base: 8453n, arbitrum: 42161n, optimism: 10n };
const BTC_MAINNET_ADDRESS = /^(bc1[02-9ac-hj-np-z]{11,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/;
const BTC_TESTNET_API = /testnet|signet|regtest/i;

function configFromEnv(get: (k: string) => string | undefined): Config {
  return {
    btcAddress: get('DONATION_BTC') ?? 'bc1p7gwjm8qjmp46rkae3kn7yuvwmfzw74c6weu5za3kpug9vh4xm74q9vaks8',
    evmAddress: (get('DONATION_EVM') ?? '0xa69dC775d4b6D35f9F84438F7Ec5a3aFd0e31b0b').toLowerCase(),
    minWei: BigInt(get('MIN_DONATION_WEI') ?? '1000000000000000'), // 0.001 ETH
    minSats: Number(get('MIN_DONATION_SATS') ?? '5000'), // 0.00005 BTC
    minUsd: Number(get('MIN_DONATION_USD') ?? '7'),
    usdTolerance: Number(get('MIN_DONATION_USD_TOLERANCE') ?? '0.1'),
    rpc: {
      ethereum: get('RPC_ETHEREUM') ?? 'https://ethereum-rpc.publicnode.com',
      base: get('RPC_BASE') ?? 'https://base-rpc.publicnode.com',
      arbitrum: get('RPC_ARBITRUM') ?? 'https://arbitrum-one-rpc.publicnode.com',
      optimism: get('RPC_OPTIMISM') ?? 'https://optimism-rpc.publicnode.com',
    },
    mempool: get('MEMPOOL_API') ?? 'https://mempool.space/api',
  };
}

function formatUnits(value: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const frac = (value % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

/** USD spot price of ETH or BTC (Coinbase, then CoinGecko). null if both fail. */
async function usdPrice(asset: 'ETH' | 'BTC', fetchFn: typeof fetch = fetch): Promise<number | null> {
  const sources: [string, (j: any) => unknown][] = [
    [`https://api.coinbase.com/v2/prices/${asset}-USD/spot`, (j) => j?.data?.amount],
    [`https://api.coingecko.com/api/v3/simple/price?ids=${asset === 'ETH' ? 'ethereum' : 'bitcoin'}&vs_currencies=usd`,
      (j) => j?.[asset === 'ETH' ? 'ethereum' : 'bitcoin']?.usd],
  ];
  for (const [url, pick] of sources) {
    try {
      const res = await fetchFn(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) continue;
      const price = Number(pick(await res.json()));
      if (Number.isFinite(price) && price > 0) return price;
    } catch { /* try the next source */ }
  }
  return null;
}

/** Below the minimum? In USD when a price is known, otherwise the fixed fallback. */
function belowMinimum(units: bigint, decimals: number, fallbackMin: bigint, price: number | null, cfg: Config) {
  if (price == null) return { below: units < fallbackMin, usd: undefined };
  const usd = Number(formatUnits(units, decimals)) * price;
  return { below: usd < cfg.minUsd * (1 - cfg.usdTolerance), usd: Math.round(usd * 100) / 100 };
}

const withUsd = (amount: string, usd?: number) => (usd == null ? amount : `${amount} (~$${usd.toFixed(2)})`);

async function rpc(fetchFn: typeof fetch, url: string, method: string, params: unknown[]) {
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`RPC ${method} HTTP ${res.status}`);
  const json = await res.json();
  if (json.error) throw new Error(`RPC ${method}: ${json.error.message}`);
  return json.result;
}

/**
 * Native ETH sent to the donation address, successful, above the minimum,
 * and sent FROM one of the user's linked wallets (so nobody can claim
 * someone else's transaction).
 */
/**
 * Native ETH to the donation address, successful, worth at least ~$7, from a
 * verified wallet of the user OR with the exact amount of one of their intents
 * (mined after the intent was created).
 */
async function verifyEvm(
  chain: string, hash: string, proof: Proof | string[], cfg: Config, fetchFn: typeof fetch = fetch,
): Promise<Result> {
  const { verifiedWallets, intents } = Array.isArray(proof) ? { verifiedWallets: proof, intents: [] } : proof;
  if (!(EVM_CHAINS as readonly string[]).includes(chain)) return { status: 'invalid', reason: 'unsupported_chain' };
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) return { status: 'invalid', reason: 'bad_tx_hash' };
  const url = cfg.rpc[chain];
  const expected = MAINNET_CHAIN_IDS[chain];
  // the RPC must really be the mainnet (protects against a misconfigured RPC_* secret)
  if (BigInt(await rpc(fetchFn, url, 'eth_chainId', [])) !== expected) return { status: 'invalid', reason: 'wrong_network' };
  const tx = await rpc(fetchFn, url, 'eth_getTransactionByHash', [hash]);
  if (!tx) return { status: 'invalid', reason: 'tx_not_found' };
  // EIP-155 transactions carry their chain id: it must be this mainnet
  if (tx.chainId != null && BigInt(tx.chainId) !== expected) return { status: 'invalid', reason: 'wrong_network' };
  if ((tx.to || '').toLowerCase() !== cfg.evmAddress) return { status: 'invalid', reason: 'wrong_recipient' };
  const value = BigInt(tx.value || '0x0');
  const min = belowMinimum(value, 18, cfg.minWei, await usdPrice('ETH', fetchFn), cfg);
  if (min.below) return { status: 'invalid', reason: 'below_minimum' };
  const from = (tx.from || '').toLowerCase();
  const verifiedSender = verifiedWallets.map((w) => w.toLowerCase()).includes(from);
  if (!verifiedSender && !intents.some((i) => BigInt(String(i.amount).split('.')[0]) === value)) {
    return { status: 'invalid', reason: 'amount_mismatch' };
  }
  const receipt = await rpc(fetchFn, url, 'eth_getTransactionReceipt', [hash]);
  if (!receipt) return { status: 'pending' };
  if (receipt.status !== '0x1') return { status: 'invalid', reason: 'tx_failed' };
  let intentId: number | string | null = null;
  if (!verifiedSender) {
    const block = await rpc(fetchFn, url, 'eth_getBlockByNumber', [receipt.blockNumber, false]);
    const blockTimeMs = block?.timestamp ? Number(BigInt(block.timestamp)) * 1000 : null;
    const m = matchIntent(intents, value, blockTimeMs);
    if (m.reason === 'time_unknown') return { status: 'pending' };
    if (!m.intent) return { status: 'invalid', reason: m.reason || 'amount_mismatch' };
    intentId = m.intent.id;
  }
  return { status: 'ok', amount: withUsd(`${formatUnits(value, 18)} ETH`, min.usd), from, usd: min.usd, intentId };
}

/**
 * Bitcoin sent to the donation address, confirmed, above the minimum, with the
 * exact amount of one of the user's intents (Bitcoin senders cannot be linked
 * to an account, so the amount is the proof).
 */
async function verifyBtc(txid: string, intents: Intent[], cfg: Config, fetchFn: typeof fetch = fetch): Promise<Result> {
  if (!/^[0-9a-fA-F]{64}$/.test(txid)) return { status: 'invalid', reason: 'bad_tx_hash' };
  // Bitcoin mainnet only: no testnet / signet / regtest API or tb1… address
  if (BTC_TESTNET_API.test(cfg.mempool) || !BTC_MAINNET_ADDRESS.test(cfg.btcAddress)) return { status: 'invalid', reason: 'wrong_network' };
  const res = await fetchFn(`${cfg.mempool}/tx/${txid}`);
  if (res.status === 404 || res.status === 400) return { status: 'invalid', reason: 'tx_not_found' };
  if (!res.ok) throw new Error(`mempool HTTP ${res.status}`);
  const tx = await res.json();
  const sats = (tx.vout || [])
    .filter((o: { scriptpubkey_address?: string }) => o.scriptpubkey_address === cfg.btcAddress)
    .reduce((sum: number, o: { value: number }) => sum + (o.value || 0), 0);
  if (!sats) return { status: 'invalid', reason: 'wrong_recipient' };
  const min = belowMinimum(BigInt(sats), 8, BigInt(cfg.minSats), await usdPrice('BTC', fetchFn), cfg);
  if (min.below) return { status: 'invalid', reason: 'below_minimum' };
  if (!intents.some((i) => BigInt(String(i.amount).split('.')[0]) === BigInt(sats))) return { status: 'invalid', reason: 'amount_mismatch' };
  if (!tx.status?.confirmed) return { status: 'pending' };
  const m = matchIntent(intents, BigInt(sats), tx.status.block_time ? Number(tx.status.block_time) * 1000 : null);
  if (m.reason === 'time_unknown') return { status: 'pending' };
  if (!m.intent) return { status: 'invalid', reason: m.reason || 'amount_mismatch' };
  return { status: 'ok', amount: withUsd(`${formatUnits(BigInt(sats), 8)} BTC`, min.usd), usd: min.usd, intentId: m.intent.id };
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
    // open donation intents of the user (exact amounts with identifying digits)
    const { data: intents } = await admin.from('donation_intents')
      .select('id, amount, created_at, expires_at')
      .eq('user_id', user.id).eq('chain', chain === 'bitcoin' ? 'btc' : 'evm').is('used_tx', null)
      .gte('created_at', new Date(Date.now() - 7 * 86400000).toISOString());
    const open = (intents ?? []).map((i) => ({ ...i, amount: String(i.amount) }));
    if (chain === 'bitcoin') {
      result = await verifyBtc(tx, open, cfg);
    } else {
      // only wallets PROVEN to be the user's (login signature), never "watch" wallets
      const { data: wallets } = await admin.from('user_wallets').select('address')
        .eq('user_id', user.id).eq('chain', 'evm').eq('verified', true);
      result = await verifyEvm(chain, tx, { verifiedWallets: (wallets ?? []).map((w) => w.address), intents: open }, cfg);
    }
  } catch (err) {
    return json({ status: 'error', reason: 'chain_unreachable', detail: String(err) }, 502);
  }

  if (result.status !== 'ok') return json(result, result.status === 'pending' ? 202 : 422);

  const { data, error } = await admin.rpc('edz_record_donation', {
    p_user: user.id, p_chain: chain, p_tx: tx, p_amount: result.amount, p_intent: result.intentId ?? null,
  });
  if (error) return json({ status: 'error', reason: 'db', detail: error.message }, 500);
  if (!data?.ok) return json({ status: 'invalid', reason: data?.reason ?? 'rejected' }, 409);
  return json({ status: 'ok', amount: result.amount, awarded: data.awarded });
});

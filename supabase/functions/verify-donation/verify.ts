// On-chain verification of a donation. Pure logic (fetch is injected) so it
// can be tested outside Deno: see tests/functions/verify.test.mjs.

export type Result =
  | { status: 'ok'; amount: string; from?: string; usd?: number }
  | { status: 'pending' }
  | { status: 'invalid'; reason: string };

export type Config = {
  btcAddress: string;
  evmAddress: string;
  minWei: bigint; // fallback minimum when no USD price is available
  minSats: number; // fallback minimum when no USD price is available
  minUsd: number; // minimum value of a donation for the bonus, in USD
  usdTolerance: number; // accepted price drift between sending and verifying (0.1 = 10%)
  rpc: Record<string, string>;
  mempool: string;
};

export const EVM_CHAINS = ['ethereum', 'base', 'arbitrum', 'optimism'] as const;
// Mainnet chain ids only: testnets (Sepolia, Holesky, Base Sepolia, …) are never accepted.
export const MAINNET_CHAIN_IDS: Record<string, bigint> = { ethereum: 1n, base: 8453n, arbitrum: 42161n, optimism: 10n };
const BTC_MAINNET_ADDRESS = /^(bc1[02-9ac-hj-np-z]{11,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/;
const BTC_TESTNET_API = /testnet|signet|regtest/i;

export function configFromEnv(get: (k: string) => string | undefined): Config {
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

export function formatUnits(value: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const frac = (value % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

/** USD spot price of ETH or BTC (Coinbase, then CoinGecko). null if both fail. */
export async function usdPrice(asset: 'ETH' | 'BTC', fetchFn: typeof fetch = fetch): Promise<number | null> {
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
export async function verifyEvm(
  chain: string, hash: string, userWallets: string[], cfg: Config, fetchFn: typeof fetch = fetch,
): Promise<Result> {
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
  if (!userWallets.map((w) => w.toLowerCase()).includes(from)) return { status: 'invalid', reason: 'sender_not_linked' };
  const receipt = await rpc(fetchFn, url, 'eth_getTransactionReceipt', [hash]);
  if (!receipt) return { status: 'pending' };
  if (receipt.status !== '0x1') return { status: 'invalid', reason: 'tx_failed' };
  return { status: 'ok', amount: withUsd(`${formatUnits(value, 18)} ETH`, min.usd), from, usd: min.usd };
}

/** Bitcoin sent to the donation address, confirmed, above the minimum. */
export async function verifyBtc(txid: string, cfg: Config, fetchFn: typeof fetch = fetch): Promise<Result> {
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
  if (!tx.status?.confirmed) return { status: 'pending' };
  return { status: 'ok', amount: withUsd(`${formatUnits(BigInt(sats), 8)} BTC`, min.usd), usd: min.usd };
}

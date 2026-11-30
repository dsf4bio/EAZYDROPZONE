// On-chain verification of a donation. Pure logic (fetch is injected) so it
// can be tested outside Deno: see tests/functions/verify.test.mjs.

export type Result =
  | { status: 'ok'; amount: string; from?: string }
  | { status: 'pending' }
  | { status: 'invalid'; reason: string };

export type Config = {
  btcAddress: string;
  evmAddress: string;
  minWei: bigint;
  minSats: number;
  rpc: Record<string, string>;
  mempool: string;
};

export const EVM_CHAINS = ['ethereum', 'base', 'arbitrum', 'optimism'] as const;

export function configFromEnv(get: (k: string) => string | undefined): Config {
  return {
    btcAddress: get('DONATION_BTC') ?? 'bc1p7gwjm8qjmp46rkae3kn7yuvwmfzw74c6weu5za3kpug9vh4xm74q9vaks8',
    evmAddress: (get('DONATION_EVM') ?? '0xa69dC775d4b6D35f9F84438F7Ec5a3aFd0e31b0b').toLowerCase(),
    minWei: BigInt(get('MIN_DONATION_WEI') ?? '1000000000000000'), // 0.001 ETH
    minSats: Number(get('MIN_DONATION_SATS') ?? '5000'), // 0.00005 BTC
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
  const tx = await rpc(fetchFn, url, 'eth_getTransactionByHash', [hash]);
  if (!tx) return { status: 'invalid', reason: 'tx_not_found' };
  if ((tx.to || '').toLowerCase() !== cfg.evmAddress) return { status: 'invalid', reason: 'wrong_recipient' };
  const value = BigInt(tx.value || '0x0');
  if (value < cfg.minWei) return { status: 'invalid', reason: 'below_minimum' };
  const from = (tx.from || '').toLowerCase();
  if (!userWallets.map((w) => w.toLowerCase()).includes(from)) return { status: 'invalid', reason: 'sender_not_linked' };
  const receipt = await rpc(fetchFn, url, 'eth_getTransactionReceipt', [hash]);
  if (!receipt) return { status: 'pending' };
  if (receipt.status !== '0x1') return { status: 'invalid', reason: 'tx_failed' };
  return { status: 'ok', amount: `${formatUnits(value, 18)} ETH`, from };
}

/** Bitcoin sent to the donation address, confirmed, above the minimum. */
export async function verifyBtc(txid: string, cfg: Config, fetchFn: typeof fetch = fetch): Promise<Result> {
  if (!/^[0-9a-fA-F]{64}$/.test(txid)) return { status: 'invalid', reason: 'bad_tx_hash' };
  const res = await fetchFn(`${cfg.mempool}/tx/${txid}`);
  if (res.status === 404 || res.status === 400) return { status: 'invalid', reason: 'tx_not_found' };
  if (!res.ok) throw new Error(`mempool HTTP ${res.status}`);
  const tx = await res.json();
  const sats = (tx.vout || [])
    .filter((o: { scriptpubkey_address?: string }) => o.scriptpubkey_address === cfg.btcAddress)
    .reduce((sum: number, o: { value: number }) => sum + (o.value || 0), 0);
  if (!sats) return { status: 'invalid', reason: 'wrong_recipient' };
  if (sats < cfg.minSats) return { status: 'invalid', reason: 'below_minimum' };
  if (!tx.status?.confirmed) return { status: 'pending' };
  return { status: 'ok', amount: `${formatUnits(BigInt(sats), 8)} BTC` };
}

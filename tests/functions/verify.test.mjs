// Tests for supabase/functions/verify-donation/verify.ts with simulated chains.
// Run: node --experimental-strip-types tests/functions/verify.test.mjs
import assert from 'node:assert/strict';
import { verifyEvm, verifyBtc, configFromEnv, formatUnits, usdPrice } from '../../supabase/functions/verify-donation/verify.ts';

const cfg = configFromEnv(() => undefined);
const ME = '0x1111111111111111111111111111111111111111';
const H = '0x' + 'ab'.repeat(32);
const ok = (result) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result }) });

// price feed: ETH $3000, BTC $100000 (null = feed down)
let PRICES = { ETH: 3000, BTC: 100000 };
function priceFeed(url) {
  const asset = /ETH|ethereum/.test(url) ? 'ETH' : 'BTC';
  if (PRICES == null) return { ok: false, status: 503, json: async () => ({}) };
  if (url.includes('coinbase')) return { ok: true, status: 200, json: async () => ({ data: { amount: String(PRICES[asset]) } }) };
  return { ok: true, status: 200, json: async () => ({ [asset === 'ETH' ? 'ethereum' : 'bitcoin']: { usd: PRICES[asset] } }) };
}
const IDS = { 'ethereum-rpc': 1, 'base-rpc': 8453, 'arbitrum-one-rpc': 42161, 'optimism-rpc': 10 };
function evmChain({ tx, receipt, rpcChainId, blockTime }) {
  return async (url, init) => {
    if (/coinbase|coingecko/.test(url)) return priceFeed(url);
    const { method } = JSON.parse(init.body);
    if (method === 'eth_chainId') {
      const id = rpcChainId ?? Object.entries(IDS).find(([k]) => url.includes(k))[1];
      return ok('0x' + id.toString(16));
    }
    if (method === 'eth_getBlockByNumber') return ok({ timestamp: '0x' + Math.floor((blockTime ?? Date.now()) / 1000).toString(16) });
    return ok(method === 'eth_getTransactionByHash' ? tx : receipt);
  };
}
const goodTx = { to: cfg.evmAddress, from: ME, value: '0x' + (25n * 10n ** 14n).toString(16) };

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('PASS ', name); };

await t('formatUnits', () => { assert.equal(formatUnits(2000000000000000n, 18), '0.002'); assert.equal(formatUnits(5000n, 8), '0.00005'); });
await t('valid ETH donation', async () => {
  const r = await verifyEvm('ethereum', H, [ME], cfg, evmChain({ tx: goodTx, receipt: { status: '0x1' } }));
  // 0.0025 ETH at $3000 = $7.50
  assert.deepEqual(r, { status: 'ok', amount: '0.0025 ETH (~$7.50)', from: ME, usd: 7.5, intentId: null });
});
await t('pending until mined', async () => {
  assert.equal((await verifyEvm('base', H, [ME], cfg, evmChain({ tx: goodTx, receipt: null }))).status, 'pending');
});
await t('someone else\'s transaction is refused', async () => {
  const r = await verifyEvm('ethereum', H, ['0x2222222222222222222222222222222222222222'], cfg, evmChain({ tx: goodTx, receipt: { status: '0x1' } }));
  assert.deepEqual(r, { status: 'invalid', reason: 'amount_mismatch' });
});
await t('wrong recipient', async () => {
  const r = await verifyEvm('ethereum', H, [ME], cfg, evmChain({ tx: { ...goodTx, to: ME }, receipt: { status: '0x1' } }));
  assert.equal(r.reason, 'wrong_recipient');
});
await t('below minimum', async () => {
  const r = await verifyEvm('ethereum', H, [ME], cfg, evmChain({ tx: { ...goodTx, value: '0x1' }, receipt: { status: '0x1' } }));
  assert.equal(r.reason, 'below_minimum');
});
await t('failed transaction', async () => {
  const r = await verifyEvm('ethereum', H, [ME], cfg, evmChain({ tx: goodTx, receipt: { status: '0x0' } }));
  assert.equal(r.reason, 'tx_failed');
});
await t('bad hash / unsupported chain', async () => {
  assert.equal((await verifyEvm('ethereum', '0x12', [ME], cfg)).reason, 'bad_tx_hash');
  assert.equal((await verifyEvm('polygon', H, [ME], cfg)).reason, 'unsupported_chain');
});
// confirmed BTC transactions carry a block time (now, unless the test sets one)
const withTime = (b) => (b?.status?.confirmed && b.status.block_time == null ? { ...b, status: { ...b.status, block_time: Math.floor(Date.now() / 1000) } } : b);
const btc = (body, status = 200) => async (url) => (/coinbase|coingecko/.test(url) ? priceFeed(url) : { ok: status < 400, status, json: async () => withTime(body) });
const TXID = 'cd'.repeat(32);
// open intents for the BTC amounts used below (created 1 hour ago, valid 48 hours)
const intent = (amount, id = amount) => ({ id, amount: String(amount), created_at: new Date(Date.now() - 3600e3).toISOString(), expires_at: new Date(Date.now() + 47 * 3600e3).toISOString() });
const BTC_INTENTS = [intent(10000), intent(5000), intent(7000)];
await t('valid BTC donation', async () => {
  const r = await verifyBtc(TXID, BTC_INTENTS, cfg, btc({ status: { confirmed: true }, vout: [{ scriptpubkey_address: cfg.btcAddress, value: 10000 }, { scriptpubkey_address: 'bc1qchange', value: 99999 }] }));
  assert.deepEqual(r, { status: 'ok', amount: '0.0001 BTC (~$10.00)', usd: 10, intentId: 10000 });
});
await t('BTC unconfirmed is pending', async () => {
  assert.equal((await verifyBtc(TXID, BTC_INTENTS, cfg, btc({ status: { confirmed: false }, vout: [{ scriptpubkey_address: cfg.btcAddress, value: 10000 }] }))).status, 'pending');
});
await t('BTC not to us / not found', async () => {
  assert.equal((await verifyBtc(TXID, BTC_INTENTS, cfg, btc({ status: { confirmed: true }, vout: [{ scriptpubkey_address: 'bc1qother', value: 10000 }] }))).reason, 'wrong_recipient');
  assert.equal((await verifyBtc(TXID, BTC_INTENTS, cfg, btc({}, 404))).reason, 'tx_not_found');
});
await t('minimum is ~$7 in USD at the live price', async () => {
  const tx = (eth) => ({ ...goodTx, value: '0x' + BigInt(Math.round(eth * 1e18)).toString(16) });
  // $3 -> refused, $6.40 -> ok (tolerance), $210,000 -> ok (no maximum on-chain)
  assert.equal((await verifyEvm('base', H, [ME], cfg, evmChain({ tx: tx(0.001), receipt: { status: '0x1' } }))).reason, 'below_minimum');
  assert.equal((await verifyEvm('base', H, [ME], cfg, evmChain({ tx: tx(0.002134), receipt: { status: '0x1' } }))).status, 'ok');
  assert.equal((await verifyEvm('base', H, [ME], cfg, evmChain({ tx: tx(70), receipt: { status: '0x1' } }))).status, 'ok');
  // ETH at $10,000: 0.0007 ETH = $7 is enough even if below the old 0.001 ETH floor
  PRICES = { ETH: 10000, BTC: 100000 };
  assert.equal((await verifyEvm('base', H, [ME], cfg, evmChain({ tx: tx(0.0007), receipt: { status: '0x1' } }))).status, 'ok');
  // BTC: 5000 sats at $100k = $5 -> refused; 7000 sats = $7 -> ok
  const vout = (v) => ({ status: { confirmed: true }, vout: [{ scriptpubkey_address: cfg.btcAddress, value: v }] });
  assert.equal((await verifyBtc(TXID, BTC_INTENTS, cfg, btc(vout(5000)))).reason, 'below_minimum');
  assert.equal((await verifyBtc(TXID, BTC_INTENTS, cfg, btc(vout(7000)))).status, 'ok');
  PRICES = { ETH: 3000, BTC: 100000 };
});
await t('testnets are refused (Sepolia tx, testnet RPC, BTC testnet)', async () => {
  // a Sepolia transaction (chainId 11155111) submitted as Ethereum
  let r = await verifyEvm('ethereum', H, [ME], cfg, evmChain({ tx: { ...goodTx, chainId: '0xaa36a7' }, receipt: { status: '0x1' } }));
  assert.equal(r.reason, 'wrong_network');
  // Base Sepolia (84532) submitted as Base
  r = await verifyEvm('base', H, [ME], cfg, evmChain({ tx: { ...goodTx, chainId: '0x14a34' }, receipt: { status: '0x1' } }));
  assert.equal(r.reason, 'wrong_network');
  // RPC secret pointing to a testnet
  r = await verifyEvm('ethereum', H, [ME], cfg, evmChain({ tx: goodTx, receipt: { status: '0x1' }, rpcChainId: 11155111 }));
  assert.equal(r.reason, 'wrong_network');
  // matching mainnet chain id is fine
  r = await verifyEvm('optimism', H, [ME], cfg, evmChain({ tx: { ...goodTx, chainId: '0xa' }, receipt: { status: '0x1' } }));
  assert.equal(r.status, 'ok');
  assert.equal((await verifyEvm('sepolia', H, [ME], cfg)).reason, 'unsupported_chain');
  // Bitcoin testnet / signet API or a tb1 address
  const conf = { status: { confirmed: true }, vout: [{ scriptpubkey_address: cfg.btcAddress, value: 10000 }] };
  assert.equal((await verifyBtc(TXID, BTC_INTENTS, { ...cfg, mempool: 'https://mempool.space/testnet/api' }, btc(conf))).reason, 'wrong_network');
  assert.equal((await verifyBtc(TXID, BTC_INTENTS, { ...cfg, mempool: 'https://mempool.space/signet/api' }, btc(conf))).reason, 'wrong_network');
  assert.equal((await verifyBtc(TXID, BTC_INTENTS, { ...cfg, btcAddress: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx' }, btc(conf))).reason, 'wrong_network');
});
await t('price feed down: fixed fallback minimum', async () => {
  PRICES = null;
  const r = await verifyEvm('ethereum', H, [ME], cfg, evmChain({ tx: goodTx, receipt: { status: '0x1' } }));
  assert.deepEqual(r, { status: 'ok', amount: '0.0025 ETH', from: ME, usd: undefined, intentId: null });
  PRICES = { ETH: 3000, BTC: 100000 };
});
await t('usdPrice falls back to CoinGecko', async () => {
  const p = await usdPrice('BTC', async (url) => (url.includes('coinbase') ? { ok: false, status: 500 } : priceFeed(url)));
  assert.equal(p, 100000);
});
await t('copied hash: BTC without a matching intent is refused', async () => {
  const conf = (v, t = Math.floor(Date.now() / 1000)) => btc({ status: { confirmed: true, block_time: t }, vout: [{ scriptpubkey_address: cfg.btcAddress, value: v }] });
  // somebody else's donation of 12,345 sats: no intent with that amount
  assert.equal((await verifyBtc(TXID, BTC_INTENTS, cfg, conf(12345))).reason, 'amount_mismatch');
  assert.equal((await verifyBtc(TXID, [], cfg, conf(10000))).reason, 'amount_mismatch');
  // same amount, but mined BEFORE the intent was created (an old tx found on the explorer)
  const fresh = [{ id: 9, amount: '10000', created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 48 * 3600e3).toISOString() }];
  assert.equal((await verifyBtc(TXID, fresh, cfg, conf(10000, Math.floor(Date.now() / 1000) - 3 * 3600))).reason, 'tx_before_intent');
  // mined after the intent: ok, with the intent id
  const r = await verifyBtc(TXID, fresh, cfg, conf(10000));
  assert.equal(r.status, 'ok');
  assert.equal(r.intentId, 9);
});
await t('ETH from any wallet: exact intent amount required', async () => {
  const OTHER = '0x3333333333333333333333333333333333333333';
  const value = 2341234000000000n; // 0.002341234 ETH (identifying digits)
  const tx = { to: cfg.evmAddress, from: OTHER, value: '0x' + value.toString(16) };
  const ints = [{ id: 'i1', amount: value.toString(), created_at: new Date(Date.now() - 600e3).toISOString(), expires_at: new Date(Date.now() + 47 * 3600e3).toISOString() }];
  // not a verified wallet, matching intent, mined after it: ok
  let r = await verifyEvm('base', H, { verifiedWallets: [ME], intents: ints }, cfg, evmChain({ tx, receipt: { status: '0x1', blockNumber: '0x10' } }));
  assert.equal(r.status, 'ok');
  assert.equal(r.intentId, 'i1');
  // copied hash of someone else's donation (different amount): refused
  r = await verifyEvm('base', H, { verifiedWallets: [ME], intents: ints }, cfg, evmChain({ tx: { ...tx, value: '0x' + (value + 1n).toString(16) }, receipt: { status: '0x1', blockNumber: '0x10' } }));
  assert.equal(r.reason, 'amount_mismatch');
  // right amount but mined before the intent (old tx from the explorer): refused
  r = await verifyEvm('base', H, { verifiedWallets: [ME], intents: ints }, cfg, evmChain({ tx, receipt: { status: '0x1', blockNumber: '0x10' }, blockTime: Date.now() - 5 * 3600e3 }));
  assert.equal(r.reason, 'tx_before_intent');
  // a "watch" wallet is NOT a verified wallet: without the intent amount it is refused
  r = await verifyEvm('base', H, { verifiedWallets: [ME], intents: [] }, cfg, evmChain({ tx, receipt: { status: '0x1', blockNumber: '0x10' } }));
  assert.equal(r.reason, 'amount_mismatch');
  // from the verified login wallet any amount is fine (no intent needed)
  r = await verifyEvm('base', H, { verifiedWallets: [OTHER], intents: [] }, cfg, evmChain({ tx, receipt: { status: '0x1', blockNumber: '0x10' } }));
  assert.equal(r.status, 'ok');
  assert.equal(r.intentId, null);
  // block time unknown (RPC hiccup): pending, never accepted blindly
  const noTime = async (url, init) => (JSON.parse(init?.body || '{}').method === 'eth_getBlockByNumber' ? { ok: true, json: async () => ({ result: null }) } : evmChain({ tx, receipt: { status: '0x1', blockNumber: '0x10' } })(url, init));
  r = await verifyEvm('base', H, { verifiedWallets: [ME], intents: ints }, cfg, noTime);
  assert.equal(r.status, 'pending');
});
console.log(`\n${n} tests passed`);

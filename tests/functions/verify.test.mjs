// Tests for supabase/functions/verify-donation/verify.ts with simulated chains.
// Run: node --experimental-strip-types tests/functions/verify.test.mjs
import assert from 'node:assert/strict';
import { verifyEvm, verifyBtc, configFromEnv, formatUnits } from '../../supabase/functions/verify-donation/verify.ts';

const cfg = configFromEnv(() => undefined);
const ME = '0x1111111111111111111111111111111111111111';
const H = '0x' + 'ab'.repeat(32);
const ok = (result) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result }) });

function evmChain({ tx, receipt }) {
  return async (_url, init) => {
    const { method } = JSON.parse(init.body);
    return ok(method === 'eth_getTransactionByHash' ? tx : receipt);
  };
}
const goodTx = { to: cfg.evmAddress, from: ME, value: '0x' + (2n * 10n ** 15n).toString(16) };

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('PASS ', name); };

await t('formatUnits', () => { assert.equal(formatUnits(2000000000000000n, 18), '0.002'); assert.equal(formatUnits(5000n, 8), '0.00005'); });
await t('valid ETH donation', async () => {
  const r = await verifyEvm('ethereum', H, [ME], cfg, evmChain({ tx: goodTx, receipt: { status: '0x1' } }));
  assert.deepEqual(r, { status: 'ok', amount: '0.002 ETH', from: ME });
});
await t('pending until mined', async () => {
  assert.equal((await verifyEvm('base', H, [ME], cfg, evmChain({ tx: goodTx, receipt: null }))).status, 'pending');
});
await t('someone else\'s transaction is refused', async () => {
  const r = await verifyEvm('ethereum', H, ['0x2222222222222222222222222222222222222222'], cfg, evmChain({ tx: goodTx, receipt: { status: '0x1' } }));
  assert.deepEqual(r, { status: 'invalid', reason: 'sender_not_linked' });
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
const btc = (body, status = 200) => async () => ({ ok: status < 400, status, json: async () => body });
const TXID = 'cd'.repeat(32);
await t('valid BTC donation', async () => {
  const r = await verifyBtc(TXID, cfg, btc({ status: { confirmed: true }, vout: [{ scriptpubkey_address: cfg.btcAddress, value: 10000 }, { scriptpubkey_address: 'bc1qchange', value: 99999 }] }));
  assert.deepEqual(r, { status: 'ok', amount: '0.0001 BTC' });
});
await t('BTC unconfirmed is pending', async () => {
  assert.equal((await verifyBtc(TXID, cfg, btc({ status: { confirmed: false }, vout: [{ scriptpubkey_address: cfg.btcAddress, value: 10000 }] }))).status, 'pending');
});
await t('BTC not to us / not found', async () => {
  assert.equal((await verifyBtc(TXID, cfg, btc({ status: { confirmed: true }, vout: [{ scriptpubkey_address: 'bc1qother', value: 10000 }] }))).reason, 'wrong_recipient');
  assert.equal((await verifyBtc(TXID, cfg, btc({}, 404))).reason, 'tx_not_found');
});
console.log(`\n${n} tests passed`);

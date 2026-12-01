// node --experimental-strip-types tests/functions/share.test.mjs
import assert from 'node:assert/strict';
import { verifyShare, parseTweetUrl, syndicationToken } from '../../supabase/functions/verify-share/share.ts';

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log(`  ✓ ${name}`); };
const CODE = 'K7Q2MXA';
const URL = 'https://x.com/hunter_01/status/1863000000000000001';
const res = (status, body) => ({ ok: status < 400, status, json: async () => body });
const oembed = (html, author = 'hunter_01') => async (url) => (url.includes('publish.twitter.com')
  ? res(200, { html, author_url: `https://twitter.com/${author}` }) : res(500, {}));

await t('parses x.com, twitter.com and mobile links', async () => {
  assert.deepEqual(parseTweetUrl(URL), { user: 'hunter_01', id: '1863000000000000001' });
  assert.equal(parseTweetUrl('https://twitter.com/a/status/123456?s=20&t=x').id, '123456');
  assert.equal(parseTweetUrl('https://mobile.twitter.com/a/statuses/123456/photo/1').id, '123456');
  assert.equal(parseTweetUrl('https://x.com/home'), null);
  assert.equal(parseTweetUrl('https://evil.com/a/status/123456'), null);
  assert.equal(parseTweetUrl('javascript:alert(1)'), null);
});
await t('ok when the post contains the invite code (oEmbed)', async () => {
  const html = `<blockquote><p>Tracking my airdrops 🪂 <a href="https://t.co/x">easydropzone.com/r/${CODE}</a> code ${CODE}</p>&mdash; Hunter (@hunter_01)</blockquote>`;
  assert.deepEqual(await verifyShare(URL, CODE, oembed(html)), { status: 'ok', tweetId: '1863000000000000001', author: 'hunter_01', url: 'https://x.com/hunter_01/status/1863000000000000001' });
});
await t('code is case-insensitive but must be a whole word', async () => {
  assert.equal((await verifyShare(URL, CODE, oembed(`join ${CODE.toLowerCase()}`))).status, 'ok');
  assert.equal((await verifyShare(URL, CODE, oembed(`join X${CODE}Y`))).reason, 'code_missing');
  assert.equal((await verifyShare(URL, CODE, oembed('just a post'))).reason, 'code_missing');
});
await t('deleted / private post', async () => {
  const gone = async () => res(404, {});
  assert.equal((await verifyShare(URL, CODE, gone)).reason, 'post_not_found');
  const tomb = async (url) => (url.includes('publish') ? res(404, {}) : res(200, { __typename: 'TweetTombstone' }));
  assert.equal((await verifyShare(URL, CODE, tomb)).reason, 'post_not_found');
});
await t('falls back to the embed data when oEmbed is down', async () => {
  const fetchFn = async (url) => {
    if (url.includes('publish.twitter.com')) throw new Error('down');
    assert.ok(url.includes(`token=${syndicationToken('1863000000000000001')}`));
    return res(200, { id_str: '1863000000000000001', text: 'Airdrops https://t.co/abc', user: { screen_name: 'hunter_01' },
      entities: { urls: [{ expanded_url: `https://easydropzone.com/r/${CODE}` }] } });
  };
  assert.equal((await verifyShare(URL, CODE, fetchFn)).status, 'ok');
});
await t('X unreachable is an error, not a rejection', async () => {
  const r = await verifyShare(URL, CODE, async () => res(503, {}));
  assert.equal(r.status, 'error');
  assert.equal((await verifyShare('not a url', CODE, async () => res(200, {}))).reason, 'bad_url');
});
console.log(`\n${n} tests passed`);

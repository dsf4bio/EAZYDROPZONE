// node --experimental-strip-types tests/functions/share.test.mjs
import assert from 'node:assert/strict';
import { verifyShare, parseTweetUrl, syndicationToken } from '../../supabase/functions/verify-share/share.ts';

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log(`  ✓ ${name}`); };
const CODE = 'K7Q2MXA';
const ME = { id: '777', username: 'hunter_01' };
const URL = 'https://x.com/hunter_01/status/1863000000000000001';
const res = (status, body) => ({ ok: status < 400, status, json: async () => body });
// oEmbed only (embed data down)
const oembed = (html, author = 'Hunter_01') => async (url) => (url.includes('publish.twitter.com')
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
  assert.deepEqual(await verifyShare(URL, CODE, ME, oembed(html)), { status: 'ok', tweetId: '1863000000000000001', author: 'Hunter_01', url: 'https://x.com/hunter_01/status/1863000000000000001' });
});
await t('code is case-insensitive but must be a whole word', async () => {
  assert.equal((await verifyShare(URL, CODE, ME, oembed(`join ${CODE.toLowerCase()}`))).status, 'ok');
  assert.equal((await verifyShare(URL, CODE, ME, oembed(`join X${CODE}Y`))).reason, 'code_missing');
  assert.equal((await verifyShare(URL, CODE, ME, oembed('just a post'))).reason, 'code_missing');
});
await t('deleted / private post', async () => {
  const gone = async () => res(404, {});
  assert.equal((await verifyShare(URL, CODE, ME, gone)).reason, 'post_not_found');
  const tomb = async (url) => (url.includes('publish') ? res(404, {}) : res(200, { __typename: 'TweetTombstone' }));
  assert.equal((await verifyShare(URL, CODE, ME, tomb)).reason, 'post_not_found');
});
await t('uses the embed data first (author id), oEmbed as fallback', async () => {
  const fetchFn = async (url) => {
    if (url.includes('publish.twitter.com')) throw new Error('down');
    assert.ok(url.includes(`token=${syndicationToken('1863000000000000001')}`));
    return res(200, { id_str: '1863000000000000001', text: 'Airdrops https://t.co/abc', user: { screen_name: 'renamed_handle', id_str: '777' },
      entities: { urls: [{ expanded_url: `https://easydropzone.com/r/${CODE}` }] } });
  };
  // the author id matches even if the username changed
  assert.equal((await verifyShare(URL, CODE, ME, fetchFn)).status, 'ok');
});
await t('no connected X account: the invite code is enough', async () => {
  const other = async (url) => (url.includes('syndication')
    ? res(200, { id_str: '1', text: `code ${CODE}`, user: { screen_name: 'anyone', id_str: '555' } }) : res(500, {}));
  const r = await verifyShare(URL, CODE, null, other);
  assert.equal(r.status, 'ok');
  assert.equal(r.author, 'anyone');
  assert.equal((await verifyShare(URL, CODE, null, oembed('no code here', 'anyone'))).reason, 'code_missing');
  assert.equal((await verifyShare(URL, CODE, null, oembed(`code ${CODE}`, 'anyone'))).status, 'ok');
});
await t('post written by another X account is refused', async () => {
  const other = async (url) => (url.includes('syndication')
    ? res(200, { id_str: '1', text: `code ${CODE}`, user: { screen_name: 'someone_else', id_str: '555' } }) : res(500, {}));
  assert.equal((await verifyShare(URL, CODE, ME, other)).reason, 'wrong_author');
  assert.equal((await verifyShare(URL, CODE, ME, oembed(`code ${CODE}`, 'someone_else'))).reason, 'wrong_author');
});
await t('X unreachable is an error, not a rejection', async () => {
  const r = await verifyShare(URL, CODE, ME, async () => res(503, {}));
  assert.equal(r.status, 'error');
  assert.equal((await verifyShare('not a url', CODE, ME, async () => res(200, {}))).reason, 'bad_url');
});
console.log(`\n${n} tests passed`);

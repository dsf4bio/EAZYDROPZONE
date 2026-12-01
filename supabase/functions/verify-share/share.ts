// Checks that a post on X exists, is public and contains the user's invite
// code; if the user connected an X account, the post must be written by it.
// Uses only public, key-less endpoints (no paid X API):
//   1. cdn.syndication.twimg.com/tweet-result (embed data: author id + text)
//   2. publish.twitter.com/oembed           (official oEmbed, fallback)

export type XAccount = { id: string; username: string };
export type ShareResult =
  | { status: 'ok'; tweetId: string; author: string; url: string }
  | { status: 'invalid'; reason: 'bad_url' | 'post_not_found' | 'code_missing' | 'wrong_author' }
  | { status: 'error'; reason: 'x_unreachable'; detail?: string };

const TWEET_URL = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{5,25})(?:[/?#].*)?$/i;

export function parseTweetUrl(raw: string): { user: string; id: string } | null {
  const m = TWEET_URL.exec(String(raw || '').trim());
  return m ? { user: m[1], id: m[2] } : null;
}

/** Token used by the X embed (same formula as Vercel's react-tweet). */
export function syndicationToken(id: string): string {
  return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
}

const hasCode = (text: string, code: string) =>
  new RegExp(`(^|[^A-Za-z0-9])${code}([^A-Za-z0-9]|$)`, 'i').test(text);
const sameName = (a: string, b: string) => !!a && !!b && a.replace(/^@/, '').toLowerCase() === b.replace(/^@/, '').toLowerCase();

export async function verifyShare(rawUrl: string, code: string, account: XAccount | null, fetchFn: typeof fetch = fetch): Promise<ShareResult> {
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

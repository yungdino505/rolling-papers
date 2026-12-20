// Read just enough of a Podcasting 2.0 feed to know what we are publishing into.
//
// Deliberately not an XML library: the fields we need are flat and single-valued, and a
// dependency-free parser keeps AGENTS.md rule 2 honest (no native modules). The limitation is
// real — this walks <item> blocks with regexes, so a feed with nested markup inside a title
// would give a slightly wrong title. It will never silently mis-read a GUID, which is the only
// field where being wrong is expensive.

export interface FeedEpisode {
  title: string;
  /** <guid> — the Podcasting 2.0 item id, which is what NIP-73 `podcast:item:guid` carries. */
  guid: string;
  audioUrl: string;
  sizeBytes?: number;
  duration?: string;
  published?: string;
  link?: string;
  /**
   * The episode's own artwork URL, or the show's when the episode has none.
   *
   * Worth carrying because a picture is the one thing every client draws in a comment — including
   * the client that files the note under the episode and previews nothing else. It is a URL the
   * host already serves; this app still uploads nothing.
   */
  image?: string;
}

export interface Feed {
  title: string;
  /** <podcast:guid> at channel level — the brand's identity in NIP-73. */
  podcastGuid: string;
  link?: string;
  description?: string;
  /** The show's cover art, used for episodes that carry none of their own. */
  image?: string;
  episodes: FeedEpisode[];
}

/**
 * Artwork, in either of the two spellings feeds use: iTunes' `<itunes:image href="…"/>` and the
 * plainer RSS `<image><url>…</url></image>`. Both are single-valued in practice, and a feed that
 * carries neither is not an error — the picture is worth having, not required.
 */
function imageOf(xml: string): string | undefined {
  const href = first(xml, /<itunes:image[^>]*\bhref="([^"]+)"/);
  const url = first(xml, /<image>[\s\S]*?<url>\s*([^<\s]+)\s*<\/url>/);
  return href ? decode(href) : url ? decode(url) : undefined;
}

export function parseFeed(xml: string): Feed {
  const channel = xml.split(/<item[\s>]/)[0] ?? xml;

  const podcastGuid = first(channel, /<podcast:guid>\s*([^<\s]+)\s*<\/podcast:guid>/);
  const title = decode(first(channel, /<title[^>]*>([\s\S]*?)<\/title>/));
  const link = first(channel, /<link>\s*([^<]+?)\s*<\/link>/);
  const description =
    first(channel, /<description>([\s\S]*?)<\/description>/) ?? first(channel, /<itunes:summary>([\s\S]*?)<\/itunes:summary>/);
  const channelImage = imageOf(channel);

  const episodes: FeedEpisode[] = [];
  const itemRe = /<item[\s>]([\s\S]*?)<\/item>/g;
  for (const match of xml.matchAll(itemRe)) {
    const item = match[1] ?? "";

    // Prefer <guid>; fall back to the Podcasting 2.0 item guid if a host emits both.
    const guid =
      first(item, /<guid[^>]*>\s*([^<\s]+)\s*<\/guid>/) ??
      first(item, /<podcast:guid>\s*([^<\s]+)\s*<\/podcast:guid>/);
    const audioUrl = first(item, /<enclosure[^>]*\burl="([^"]+)"/);
    if (!guid || !audioUrl) continue;

    episodes.push({
      title: decode(first(item, /<title[^>]*>([\s\S]*?)<\/title>/)),
      guid,
      audioUrl,
      sizeBytes: numberOrUndefined(first(item, /<enclosure[^>]*\blength="(\d+)"/)),
      duration: first(item, /<itunes:duration>([\s\S]*?)<\/itunes:duration>/),
      published: first(item, /<pubDate>([\s\S]*?)<\/pubDate>/),
      link: first(item, /<link>\s*([^<]+?)\s*<\/link>/),
      // The channel image is a real fallback, not a guess: a feed that gives episodes no art still
      // has the show's, and a note carrying the show's cover beats a note carrying nothing.
      image: imageOf(item) ?? channelImage,
    });
  }

  return {
    title,
    podcastGuid,
    link,
    description: description ? decode(description) : undefined,
    image: channelImage,
    episodes,
  };
}

export async function fetchFeed(url: string): Promise<Feed> {
  const res = await fetch(url, {
    // Bump this with package.json: it is the version a podcast host's access log will show, and
    // nothing here fails when the two drift.
    headers: { "user-agent": "rolling-papers/1.0.10 (+local)", accept: "application/rss+xml, application/xml;q=0.9, */*;q=0.8" },
  });
  if (!res.ok) throw new Error(`feed returned ${res.status}`);
  return parseFeed(await res.text());
}

function first(haystack: string, re: RegExp): string | undefined {
  const m = haystack.match(re);
  return m?.[1]?.trim() || undefined;
}

function numberOrUndefined(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function decode(value: string | undefined): string {
  if (!value) return "";
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/<[^>]+>/g, "")
    .trim();
}

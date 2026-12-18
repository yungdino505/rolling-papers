// Finding a show's RSS feed from whatever the person happens to have in hand.
//
// Order matters, and it is a privacy order as much as a convenience one:
//   1. a feed URL                    — one request to their own host
//   2. a website                     — one request to their own host, read the <link rel>
//   3. a podcast page (Apple/episode) — a request to that page, then Apple's public lookup
//   4. a name search                 — Apple's directory, only when asked for explicitly
//
// Everything except (4) talks to servers the person already chose. That is the balance: no
// third party in the default path, and a visible button when the shortcut is worth it.

import { fetchFeed, parseFeed, type Feed } from "./feed";

const UA = "rolling-papers/1.0.x (+local app; feed discovery)";

export interface Found {
  feedUrl: string;
  feed: Feed;
  /** How it was found, so the UI can say so plainly. */
  via: "feed" | "website" | "pagediscovery" | "apple" | "guess";
}

/** Apple's public directory search — no key, but it sees the query. */
export interface DirectoryHit {
  title: string;
  author: string;
  feedUrl: string;
  artwork?: string;
  episodes?: number;
}

export function appleShowId(url: URL): string | null {
  const m = url.pathname.match(/\/id(\d+)/);
  return m?.[1] ?? null;
}

/** The feed a web page advertises, if it advertises one. */
export function rssHrefFromHtml(html: string, pageUrl: string): string | null {
  const link = html.match(
    /<link[^>]+type=["']application\/(?:rss|atom)\+xml["'][^>]*>/i,
  )?.[0];
  if (!link) return null;
  const href = link.match(/href=["']([^"']+)["']/i)?.[1];
  if (!href) return null;
  try {
    return new URL(href, pageUrl).toString();
  } catch {
    return null;
  }
}

async function get(url: string, timeoutMs = 8000): Promise<{ body: string; type: string; finalUrl: string; status: number }> {
  const res = await fetch(url, {
    headers: { "user-agent": UA, accept: "application/rss+xml, application/xml, text/html;q=0.9, */*;q=0.8" },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "follow",
  });
  return { body: await res.text(), type: res.headers.get("content-type") ?? "", finalUrl: res.url || url, status: res.status };
}

function looksLikeFeed(body: string, type: string): boolean {
  const head = body.slice(0, 4000);
  return /xml|rss|atom/i.test(type) || /<rss[\s>]|<feed[\s>]/i.test(head);
}

/** Try the usual feed paths on a site that does not advertise one. */
async function guessFeedOnSite(origin: string): Promise<string | null> {
  for (const path of ["/rss", "/feed", "/rss.xml", "/feed.xml", "/podcast.xml", "/feed/podcast", "/rss/", "/feed/"]) {
    const candidate = new URL(path, origin).toString();
    try {
      const page = await get(candidate, 5000);
      if (page.status === 200 && looksLikeFeed(page.body, page.type) && /<podcast:guid>/i.test(page.body)) {
        return candidate;
      }
    } catch {
      /* try the next one */
    }
  }
  return null;
}

/** Turn whatever was typed into a feed, or explain why it could not be. */
export async function resolveInput(input: string): Promise<{ ok: true; found: Found } | { ok: false; reason: string }> {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, reason: "Nothing entered" };

  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return { ok: false, reason: "That is not a URL" };
  }

  // 1. It might just be the feed.
  let first;
  try {
    first = await get(url.toString());
  } catch {
    return { ok: false, reason: "Could not reach that address" };
  }

  if (first.status === 200 && looksLikeFeed(first.body, first.type)) {
    const feed = parseFeed(first.body);
    if (!feed.podcastGuid) return { ok: false, reason: "That feed has no podcast:guid tag" };
    return { ok: true, found: { feedUrl: first.finalUrl, feed, via: "feed" } };
  }

  // 2. A web page that advertises a feed.
  let nearMiss: { feedUrl: string; title: string } | null = null;
  const advertised = rssHrefFromHtml(first.body, first.finalUrl);
  if (advertised) {
    try {
      const page = await get(advertised);
      if (looksLikeFeed(page.body, page.type)) {
        const feed = parseFeed(page.body);
        if (feed.podcastGuid) return { ok: true, found: { feedUrl: page.finalUrl, feed, via: "website" } };
        // A blog feed is not a podcast feed: Ghost and friends advertise RSS that carries no
        // podcast:guid, and saying "no feed found" would be untrue.
        nearMiss = { feedUrl: page.finalUrl, title: feed.title };
      }
    } catch {
      /* fall through */
    }
  }

  // 3. An Apple show page carries the id; their lookup carries the feed.
  const showId = appleShowId(url);
  if (showId) {
    try {
      const lookup = await get(`https://itunes.apple.com/lookup?id=${showId}`);
      const data = JSON.parse(stripJsonNoise(lookup.body)) as { results?: Array<{ feedUrl?: string }> };
      const feedUrl = data.results?.find((r) => r.feedUrl)?.feedUrl;
      if (feedUrl) {
        const feed = await fetchFeed(feedUrl);
        if (feed.podcastGuid) return { ok: true, found: { feedUrl, feed, via: "apple" } };
      }
    } catch {
      /* fall through */
    }
  }

  // 4. The site itself, at the paths hosts usually use.
  const guessed = await guessFeedOnSite(url.origin);
  if (guessed) {
    try {
      const feed = await fetchFeed(guessed);
      if (feed.podcastGuid) return { ok: true, found: { feedUrl: guessed, feed, via: "guess" } };
    } catch {
      /* fall through */
    }
  }

  if (nearMiss) {
    return {
      ok: false,
      reason:
        `That site's feed (“${nearMiss.title}”) is a blog feed, not a Podcasting 2.0 feed — it has no ` +
        `podcast:guid. Paste the feed from your podcast host, or search for the show by name.`,
    };
  }

  return {
    ok: false,
    reason: "No RSS feed found at that address — paste the feed URL from your podcast host instead",
  };
}

/** Explicit name search. This is the one call that tells a third party the query. */
export async function searchDirectory(term: string): Promise<DirectoryHit[]> {
  const url = `https://itunes.apple.com/search?media=podcast&entity=podcast&limit=8&term=${encodeURIComponent(term)}`;
  const res = await get(url);
  if (res.status !== 200) throw new Error(`directory returned ${res.status}`);
  const data = JSON.parse(stripJsonNoise(res.body)) as {
    results?: Array<{ collectionName?: string; artistName?: string; feedUrl?: string; artworkUrl100?: string; trackCount?: number }>;
  };
  return (data.results ?? [])
    .filter((r) => r.feedUrl)
    .map((r) => ({
      title: r.collectionName ?? "(untitled)",
      author: r.artistName ?? "",
      feedUrl: r.feedUrl!,
      artwork: r.artworkUrl100,
      episodes: r.trackCount,
    }));
}

/** iTunes answers with a couple of blank lines first, which JSON.parse refuses. */
export function stripJsonNoise(body: string): string {
  const start = body.search(/[[{]/);
  return start === -1 ? body : body.slice(start);
}

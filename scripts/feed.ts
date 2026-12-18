// What is actually in the feed: the podcast guid every tag will reference, and the episodes
// with their real item guids and audio URLs.
//
// Run: bun run feed [URL]      (defaults to the lane's configured feed)

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fetchFeed } from "../src/feed";

const url = process.argv[2] ?? process.env.PODCAST_FEED_URL;
if (!url) {
  console.error("usage: bun run feed <rss-url>   (or set PODCAST_FEED_URL)");
  process.exit(2);
}

const feed = await fetchFeed(url);

console.log(`feed:     ${feed.title}`);
console.log(`podcast:  ${feed.podcastGuid}`);
console.log(`episodes: ${feed.episodes.length}`);

for (const ep of feed.episodes.slice(0, 8)) {
  console.log(`\n- ${ep.title}`);
  console.log(`  item guid: ${ep.guid}`);
  console.log(`  audio:     ${ep.audioUrl}`);
  if (ep.duration) console.log(`  duration:  ${ep.duration}`);
}

const out = join(import.meta.dir, "..", "out");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "feed.json"), JSON.stringify(feed, null, 2));
console.log(`\nwritten: ${join(out, "feed.json")}`);

const uuids = feed.episodes.every((e) => /^[0-9a-f-]{36}$/i.test(e.guid));
console.log(`all item guids look like UUIDs: ${uuids}`);

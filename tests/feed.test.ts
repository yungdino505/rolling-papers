// The feed parser, checked against a small fixture rather than the network.

import { describe, expect, test } from "bun:test";
import { parseFeed } from "../src/feed";

const xml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title><![CDATA[Example Show]]></title>
    <link>https://fountain.fm/show/CO1lxw2tnqYM8e06mJpJ</link>
    <podcast:guid>29d75661-fc75-4897-bf1a-1f85008266fb</podcast:guid>
    <itunes:image href="https://assets.example/show-cover.jpg" />
    <item>
      <title>Detroit Starter Pack</title>
      <guid isPermaLink="false">6dc7073f-16b3-4341-b10e-c90381413ab1</guid>
      <pubDate>Wed, 11 Nov 2026 10:42:05 +0000</pubDate>
      <enclosure url="https://serve.podhome.fm/episode/x/ep20.mp3" length="36674036" type="audio/mpeg" />
      <itunes:duration>00:25:28</itunes:duration>
      <itunes:image href="https://assets.example/ep20-cover.jpg" />
    </item>
    <item>
      <title>Art-free episode</title>
      <guid>22222222-3333-4444-5555-666666666666</guid>
      <enclosure url="https://serve.podhome.fm/episode/x/ep21.mp3" type="audio/mpeg" />
    </item>
    <item>
      <title>No enclosure, skipped</title>
      <guid>11111111-2222-3333-4444-555555555555</guid>
    </item>
  </channel>
</rss>`;

describe("parseFeed", () => {
  test("reads the channel guid and title", () => {
    const feed = parseFeed(xml);
    expect(feed.title).toBe("Example Show");
    expect(feed.podcastGuid).toBe("29d75661-fc75-4897-bf1a-1f85008266fb");
    expect(feed.link).toContain("fountain.fm");
  });

  test("reads items with an enclosure, and skips ones without", () => {
    const feed = parseFeed(xml);
    expect(feed.episodes.length).toBe(2);
    const ep = feed.episodes[0]!;
    expect(ep.title).toBe("Detroit Starter Pack");
    expect(ep.guid).toBe("6dc7073f-16b3-4341-b10e-c90381413ab1");
    expect(ep.audioUrl).toEndWith("ep20.mp3");
    expect(ep.sizeBytes).toBe(36674036);
    expect(ep.duration).toBe("00:25:28");
  });

  test("never invents a guid", () => {
    const feed = parseFeed(xml);
    expect(feed.episodes.every((e) => e.guid.length > 0)).toBe(true);
  });

  test("carries artwork, episode-level and channel-level", () => {
    const feed = parseFeed(xml);
    expect(feed.image).toBe("https://assets.example/show-cover.jpg");
    expect(feed.episodes[0]!.image).toBe("https://assets.example/ep20-cover.jpg");
    // An episode with no art of its own gets the show's, because a note carrying the cover beats a
    // note carrying nothing.
    expect(feed.episodes[1]!.image).toBe("https://assets.example/show-cover.jpg");
  });

  test("reads the plain RSS <image><url>, and says nothing when a feed has none", () => {
    const plain = `<rss><channel><title>X</title><podcast:guid>abc</podcast:guid>
      <image><url>https://example/plain.jpg</url><title>X</title></image>
      <item><title>E</title><guid>g1</guid><enclosure url="https://example/e.mp3" /></item>
    </channel></rss>`;
    expect(parseFeed(plain).image).toBe("https://example/plain.jpg");
    expect(parseFeed(plain).episodes[0]!.image).toBe("https://example/plain.jpg");

    const bare = `<rss><channel><title>X</title><podcast:guid>abc</podcast:guid>
      <item><title>E</title><guid>g1</guid><enclosure url="https://example/e.mp3" /></item>
    </channel></rss>`;
    expect(parseFeed(bare).image).toBeUndefined();
    expect(parseFeed(bare).episodes[0]!.image).toBeUndefined();
  });
});

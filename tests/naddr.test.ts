// NIP-19 naddr decoding: the address a note can type into its text has to be read before the app
// can tell whether it still points at the article that is about to be published.

import { describe, expect, test } from "bun:test";
import { decodeNaddr, naddrsIn } from "../src/naddr";
import { encodeNaddr } from "./naddr";

const HEX = "c8d4cb64dfbfacda6a4551703c560b71e370099f798397406c8e3246f4bf6c4d";

// Produced by `amy encode naddr --kind 30023 --pubkey <HEX> --identifier detroit-starter-pack
// --relay wss://relay.example/`. A known-good encoder is the only way to prove a hand-written
// decoder agrees with the rest of the network instead of agreeing with itself.
const FROM_AMY =
  "naddr1qq2xget5wfhkjapdwd6xzun5v4ez6urpvd4sz9rhwden5te0wfjkccte9ejhsctdwpkx2tczyrydfjmym7l6ekn2g4ghq0zkpdc7xuqfnauc896qdj8ry3h5haky6qcyqqq823c68mhph";

describe("decodeNaddr", () => {
  test("reads the d tag, author, kind and relays from a string amy produced", () => {
    expect(decodeNaddr(FROM_AMY)).toEqual({
      d: "detroit-starter-pack",
      author: HEX,
      kind: 30023,
      relays: ["wss://relay.example/"],
    });
  });

  test("round-trips a payload with no relay", () => {
    const text = encodeNaddr({ d: "my-key", author: HEX, kind: 30023 });
    expect(decodeNaddr(text)).toEqual({ d: "my-key", author: HEX, kind: 30023, relays: [] });
  });

  test("anything that is not an naddr answers null rather than throwing", () => {
    expect(decodeNaddr("")).toBeNull();
    expect(decodeNaddr("naddr1")).toBeNull();
    expect(decodeNaddr("npub1fixture")).toBeNull();
    expect(decodeNaddr("naddr1qqqqqqqq")).toBeNull();
    // A flipped checksum digit is refused, not read as a different address.
    const good = encodeNaddr({ d: "key", author: HEX, kind: 30023 });
    const bad = good.slice(0, -1) + (good.endsWith("q") ? "p" : "q");
    expect(decodeNaddr(bad)).toBeNull();
  });
});

describe("naddrsIn", () => {
  test("finds bare, nostr:-prefixed and URL-embedded addresses in text, and nothing else", () => {
    const one = encodeNaddr({ d: "one", author: HEX, kind: 30023 });
    const two = encodeNaddr({ d: "two", author: HEX, kind: 30023 });
    const text = `Read ${one} and nostr:${two} or https://njump.me/${one} — not npub1fixture.`;
    expect(naddrsIn(text).map((n) => n.d)).toEqual(["one", "two", "one"]);
    expect(naddrsIn("no addresses here")).toEqual([]);
  });
});

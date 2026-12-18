// Where an identity actually publishes.
//
// A pubkey's kind 10002 (NIP-65) lists the relays it reads and writes. Signing with an npub
// but publishing to relays it never uses is how a note ends up invisible to the people who
// follow that account — so the relay set is looked up from the npub instead of hardcoded.
//
// The list is self-reported and often missing. Empty means unknown, never "no relays", so the
// caller decides what to fall back to.

import { runAmy } from "./amyRunner";
import type { Runner } from "./publish";

/** One relay as the list described it. Unmarked in the event means both, which is why both
 *  flags are true rather than a single "marker" string the rest of the app would have to decode. */
export interface RelayEntry {
  url: string;
  read: boolean;
  write: boolean;
}

export interface RelayList {
  /** Relay addresses in the order the event listed them. */
  entries: RelayEntry[];
  /** Relays with no read marker, or marked write. */
  write: string[];
  /** Relays marked read-only. */
  read: string[];
  /** True when the pubkey has no 10002 at all. */
  unknown: boolean;
  /** The event that was read, so a screen can say how old the answer is. */
  createdAt?: number;
}

const CACHE_MS = 10 * 60 * 1000;
const cache = new Map<string, { at: number; list: RelayList }>();

/** Parse the `r` tags of a 10002 into entries. Exported so the editor can reuse the same rule
 *  it is about to write, instead of two parsers that can disagree. */
export function parseRelayTags(tags: string[][]): RelayEntry[] {
  const entries: RelayEntry[] = [];
  for (const tag of tags) {
    if (tag[0] !== "r" || !tag[1]) continue;
    const marker = tag[2];
    // No marker means both, which NIP-65 treats as read+write.
    entries.push({
      url: tag[1],
      read: marker !== "write",
      write: marker !== "read",
    });
  }
  return entries;
}

export async function relaysFor(npub: string, runner: Runner = runAmy, opts: { fresh?: boolean } = {}): Promise<RelayList> {
  const hit = cache.get(npub);
  if (!opts.fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.list;

  const result = await runner({
    argv: ["fetch", "--kind", "10002", "--author", npub, "--limit", "1"],
  });

  const events = (result.json as { events?: Array<{ tags?: string[][]; created_at?: number }> } | null)?.events ?? [];
  const event = events[0];
  const entries = parseRelayTags(event?.tags ?? []);

  const list: RelayList = {
    entries,
    write: entries.filter((e) => e.write).map((e) => e.url),
    read: entries.filter((e) => e.read && !e.write).map((e) => e.url),
    unknown: entries.length === 0,
    createdAt: event?.created_at,
  };
  cache.set(npub, { at: Date.now(), list });
  return list;
}

/** Write relays, or the fallback when the pubkey has no list. */
export function resolveRelays(list: RelayList, fallback: readonly string[]): string[] {
  return list.write.length > 0 ? list.write : [...fallback];
}

/** For tests and for a deliberate refresh. */
export function clearRelayCache(npub?: string): void {
  if (npub) cache.delete(npub);
  else cache.clear();
}

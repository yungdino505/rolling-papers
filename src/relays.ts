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
  /** True when there is no usable 10002 — none exists, or the lookup did not finish. */
  unknown: boolean;
  /**
   * Why `unknown`: "no-list" when the relays answered and had no list, and the three lookup
   * failures otherwise. Absent when a list was read.
   */
  reason?: RelayLookupReason;
  /** The event that was read, so a screen can say how old the answer is. */
  createdAt?: number;
}

/**
 * Why there is no list to use. `no-list` is an answer (a fresh key has no 10002); the other three
 * mean the lookup itself did not finish and are failures the screen should say out loud.
 */
export type RelayLookupReason = "no-list" | "no-amy" | "timeout" | "unreachable";

/** A sentence for a lookup failure, or null when `no-list` is simply an empty answer. */
export function relayLookupProblem(reason: RelayLookupReason): string | null {
  switch (reason) {
    case "no-amy":
      return "could not read your relay list — amy is not available";
    case "timeout":
      return "could not read your relay list — the lookup timed out";
    case "unreachable":
      return "could not read your relay list — no relay answered";
    case "no-list":
      return null;
  }
}

const CACHE_MS = 10 * 60 * 1000;
/** A failure is remembered briefly so a page's repeated asks do not hammer a dead lookup. */
const FAILURE_CACHE_MS = 30 * 1000;

function isFailure(list: RelayList): boolean {
  return list.reason !== undefined && list.reason !== "no-list";
}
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
  if (hit && !opts.fresh) {
    const ttl = isFailure(hit.list) ? FAILURE_CACHE_MS : CACHE_MS;
    if (Date.now() - hit.at < ttl) return hit.list;
  }

  const remember = (list: RelayList): RelayList => {
    cache.set(npub, { at: Date.now(), list });
    return list;
  };

  let result;
  try {
    result = await runner({
      argv: ["fetch", "--kind", "10002", "--author", npub, "--limit", "1", "--timeout", "5"],
    });
  } catch {
    // No amy, no relay connection: the caller must still be able to fall back, and must know why.
    return remember({ entries: [], write: [], read: [], unknown: true, reason: "no-amy" });
  }

  const error = (result.json as { error?: unknown } | null)?.error;
  const timedOut = result.code === 124 || (typeof error === "string" && /timeout/i.test(error));
  const failed: RelayLookupReason | undefined = timedOut
    ? "timeout"
    : result.code !== 0 || result.json === null
      ? "unreachable"
      : undefined;

  const events = (result.json as { events?: Array<{ tags?: string[][]; created_at?: number }> } | null)?.events ?? [];
  const event = failed ? undefined : events[0];
  const entries = parseRelayTags(event?.tags ?? []);

  const list: RelayList = {
    entries,
    write: entries.filter((e) => e.write).map((e) => e.url),
    read: entries.filter((e) => e.read && !e.write).map((e) => e.url),
    unknown: entries.length === 0,
    ...(entries.length === 0 ? { reason: failed ?? "no-list" } : {}),
    createdAt: event?.created_at,
  };
  return remember(list);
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

// The relay list is a setting, not content: one replaceable event (kind 10002) that says where
// this account reads and writes. It is published from the app so the person changing it can stay
// in the interface they already know, instead of learning a fourth client's idea of a relay menu.
//
// Two rules shape everything here. A relay with neither tick is not in the list at all, so the
// writer can never produce an `r` tag that means nothing. And saving requires at least one write
// relay: a list that only reads is a list that tells nobody where your posts live.

import { runAmy } from "./amyRunner";
import type { FieldError } from "./lane";
import type { Runner, SignedEvent } from "./publish";
import { signRawEvent } from "./publish";
import { parseRelayTags, type RelayEntry } from "./relays";

export type { RelayEntry };

/** Trim, default the scheme, and keep the rest exactly as typed — no rewriting someone's URL. */
export function normaliseRelayUrl(input: string): string | null {
  let url = input.trim();
  if (!url) return null;
  if (!/^wss?:\/\//i.test(url)) {
    // A bare host is the common case ("nos.lol"), and guessing wss is safe: a plain ws relay is
    // rare and a decryptable connection to a relay holding public notes buys nothing.
    if (/^[a-z0-9.-]+(:\d+)?(\/.*)?$/i.test(url)) url = `wss://${url}`;
    else return null;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "wss:" && parsed.protocol !== "ws:") return null;
    if (!parsed.hostname) return null;
    // Keep any path, drop a trailing slash: "wss://nos.lol/" and "wss://nos.lol" are one relay.
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

/** Same relay regardless of trailing slash or host case. */
function relayKey(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${parsed.port ? ":" + parsed.port : ""}${parsed.pathname.replace(/\/$/, "")}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

/**
 * The `r` tags for a list. Unmarked means read+write, so a relay ticked both gets no marker at all
 * — that is what every other client expects to see, and what the account's own list looked like
 * before the app could edit it.
 */
export function relayListTags(entries: readonly RelayEntry[]): string[][] {
  const tags: string[][] = [];
  for (const entry of entries) {
    if (!entry.read && !entry.write) continue;
    if (entry.read && entry.write) tags.push(["r", entry.url]);
    else tags.push(["r", entry.url, entry.write ? "write" : "read"]);
  }
  return tags;
}

/**
 * Where to send a list: the new write relays plus the old ones, in one de-duplicated list. Relays
 * are matched the way the form matches them, because `wss://nos.lol` and `wss://nos.lol/` are the
 * same relay and publishing to both twice is two connections to one place.
 */
export function mergeRelayTargets(...groups: Array<readonly string[]>): string[] {
  const seen = new Map<string, string>();
  for (const group of groups) {
    for (const url of group) {
      const normalised = normaliseRelayUrl(url);
      if (!normalised) continue;
      const key = relayKey(normalised);
      if (!seen.has(key)) seen.set(key, normalised);
    }
  }
  return [...seen.values()];
}

export interface RelayValidation {
  ok: boolean;
  entries: RelayEntry[];
  errors: FieldError[];
}

/** Shape + de-duplicate what the form sent. Nothing reaches a signer before this passes. */
export function validateRelayEntries(input: unknown): RelayValidation {
  const errors: FieldError[] = [];
  if (!Array.isArray(input)) {
    return { ok: false, entries: [], errors: [{ where: "relays", message: "expected a list of relays" }] };
  }

  const seen = new Map<string, RelayEntry>();
  for (const raw of input) {
    const item = raw as Partial<RelayEntry> | null;
    const url = normaliseRelayUrl(String(item?.url ?? ""));
    if (!url) {
      errors.push({ where: "url", message: `“${String(item?.url ?? "")}” is not a relay address (wss://host)` });
      continue;
    }
    const key = relayKey(url);
    const entry = { url, read: Boolean(item?.read), write: Boolean(item?.write) };
    const existing = seen.get(key);
    // The same relay twice is one relay: union the ticks rather than pick a winner.
    if (existing) {
      existing.read ||= entry.read;
      existing.write ||= entry.write;
    } else if (entry.read || entry.write) {
      seen.set(key, entry);
    }
    // A relay with neither tick is simply not in the list.
  }

  const entries = [...seen.values()];
  if (entries.length === 0) {
    errors.push({ where: "relays", message: "a relay list needs at least one relay" });
  }
  if (entries.length > 0 && !entries.some((e) => e.write)) {
    errors.push({
      where: "relays",
      message: "at least one relay has to be write — otherwise nothing you publish has a home and other clients cannot find your posts",
    });
  }
  return { ok: errors.length === 0, entries, errors };
}

export interface SaveRelayListOptions {
  entries: RelayEntry[];
  account: string;
  pubkeyHex: string;
  /** Where the old list lived and where the new one should live. Deduped by the caller. */
  targets: string[];
  flags?: string[];
}

export interface SaveRelayListOutcome {
  ok: boolean;
  errors: FieldError[];
  event?: SignedEvent;
  published_to: string[];
  rejected_by: Array<{ relay: string; reason: string }>;
}

/**
 * Sign the new list, then publish it to the union of the new write relays and the old ones. The old
 * set matters: a relay that used to hold the list but no longer does would otherwise keep serving
 * the previous version to anyone who asks it.
 */
export async function saveRelayList(
  opts: SaveRelayListOptions,
  // The default is load-bearing: the server injects no runner outside tests, so a required
  // parameter here meant signing quietly used signRawEvent's own default and the publish below
  // threw "runner is not a function" on every real save.
  runner: Runner = runAmy,
): Promise<SaveRelayListOutcome> {
  const tags = relayListTags(opts.entries);
  const signed = await signRawEvent(
    { account: opts.account, pubkeyHex: opts.pubkeyHex, flags: opts.flags, where: "relay list" },
    { kind: 10002, content: "", tags },
    runner,
  );
  if (!signed.ok || !signed.event) {
    return { ok: false, errors: signed.errors, published_to: [], rejected_by: [] };
  }

  const targets = [...new Set(opts.targets)];
  if (targets.length === 0) {
    return {
      ok: false,
      errors: [{ where: "relay", message: "nowhere to publish the list — tick at least one relay" }],
      published_to: [],
      rejected_by: [],
    };
  }

  const published = await runner({
    account: opts.account,
    flags: opts.flags,
    argv: ["publish", "-", "--relay", targets.join(",")],
    stdin: JSON.stringify(signed.event),
  });

  const payload = published.json as
    | { published_to?: string[]; rejected_by?: Array<{ relay: string; reason: string }>; detail?: string }
    | null;
  const publishedTo = payload?.published_to ?? [];
  const rejectedBy = payload?.rejected_by ?? [];

  const errors: FieldError[] = [];
  if (published.code !== 0 || publishedTo.length === 0) {
    const reasons = rejectedBy.map((r) => `${r.relay}: ${r.reason}`);
    errors.push({
      where: "relay",
      message: `nothing published: ${payload?.detail ?? (reasons.join("; ") || "the signer or a relay refused")}`,
    });
  }

  return { ok: publishedTo.length > 0, errors, event: signed.event, published_to: publishedTo, rejected_by: rejectedBy };
}

export { parseRelayTags };

// A publisher's own name, from their profile.
//
// kind 0 is the one event that carries a display name, and it is the only thing a *label on a key*
// can be filled from: the field labels a key on this machine and never reaches a relay, so asking
// a person for it before their npub exists only lets them answer with their nostr identity — which
// is the wrong answer, and the one the old name box got.
//
// Read-only by construction. The only argv this module builds is `fetch`, so nothing here can sign
// or publish a kind 0; a test asserts that the recorded calls are fetches and nothing else.

import { runAmy } from "./amyRunner";
import { relayErrorsReason, relayFlags } from "./relays";
import type { Runner } from "./publish";

/** A label sits where a button sits: one line, and short enough to read beside its neighbour. */
const MAX_LABEL = 60;

/** The name inside a kind 0 event, or null when the profile carries nothing usable. */
export function profileNameOf(event: { content?: string; tags?: string[][] } | undefined): string | null {
  if (!event) return null;
  const content = parseContent(event.content);
  const fromContent = firstString(content?.display_name, content?.name);
  // NIP-01 puts the profile in `content`, and every event that answered here had nothing else in
  // its tags. Reading them anyway costs two lines and covers a client that mirrors the name there.
  const fromTags = tagValue(event.tags, "display_name") ?? tagValue(event.tags, "name");
  return cleanLabel(fromContent ?? fromTags);
}

export async function profileName(
  npub: string,
  runner: Runner = runAmy,
  opts: { relays?: readonly string[] } = {},
): Promise<string | null> {
  return (await lookupProfile(npub, runner, opts)).name;
}

/** Why a profile lookup produced no name: absent, unreachable, too slow, or no amy to ask. */
export type ProfileReason = "no-profile" | "no-amy" | "timeout" | "unreachable";

export interface ProfileLookup {
  name: string | null;
  /** Absent when a name was read. */
  reason?: ProfileReason;
}

/** The name inside a kind 0, with the reason when there is none to show. */
export async function lookupProfile(
  npub: string,
  runner: Runner = runAmy,
  opts: { relays?: readonly string[] } = {},
): Promise<ProfileLookup> {
  let result;
  try {
    // Same call shape `relays.ts` makes for kind 10002, down to the configured relay set: amy's
    // own defaults would look for a name on relays the key has never used. The timeout is amy's
    // own, deliberately short: this resolves while the page is waiting for the pairing to land,
    // and a relay set that will not answer must cost a few seconds, not the screen.
    result = await runner({
      argv: ["fetch", "--kind", "0", "--author", npub, "--limit", "1", "--timeout", "5", ...relayFlags(opts.relays)],
    });
  } catch {
    // No amy: the lookup could not even start.
    return { name: null, reason: "no-amy" };
  }

  const error = (result.json as { error?: unknown } | null)?.error;
  if (result.code === 124 || (typeof error === "string" && /timeout/i.test(error))) {
    return { name: null, reason: "timeout" };
  }

  const events = (result.json as { events?: Array<{ content?: string; tags?: string[][] }> } | null)?.events ?? [];
  const name = profileNameOf(events[0]);
  if (name) return { name };
  // No kind 0 came back. If relays failed along the way that is a degraded lookup, not proof the
  // key has no name — the same distinction `relays.ts` keeps for the relay list.
  if (!events.length) {
    const degraded = relayErrorsReason(result.json);
    if (degraded) return { name: null, reason: degraded };
  }
  if (result.code !== 0 || result.json === null) return { name: null, reason: "unreachable" };
  return { name: null, reason: "no-profile" };
}

/** One line for the identity bar, saying that the label is the fallback rather than a read profile. */
export function profileLookupNote(reason: ProfileReason): string {
  switch (reason) {
    case "no-profile":
      // A fresh key with no kind 0 is not a failure; it simply has no name to read yet.
      return "no profile found — labelled “My account”";
    case "no-amy":
      return "profile could not be read — amy is not available";
    case "timeout":
      return "profile could not be read — the lookup timed out";
    case "unreachable":
      return "profile could not be read — no relay answered";
  }
}

function parseContent(content: unknown): Record<string, unknown> | null {
  if (typeof content !== "string" || !content.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(content);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function tagValue(tags: string[][] | undefined, name: string): string | undefined {
  const tag = (tags ?? []).find((t) => t[0] === name && typeof t[1] === "string" && t[1].trim());
  return tag?.[1];
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) if (typeof value === "string" && value.trim()) return value;
  return undefined;
}

/**
 * One line, or nothing. A profile name is free text from a relay, so a newline in it would break
 * the bar, and a name of only whitespace is the same as no name at all.
 */
export function cleanLabel(raw: string | undefined | null): string | null {
  const label = (raw ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_LABEL).trim();
  return label || null;
}

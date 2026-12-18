// The publish path: validate the bundle, then sign each event in order, then publish them.
//
// Ordering is the point. A note that links to the article needs the article's address, and the
// address only exists once the article has been signed — so the bundle is built in order rather
// than looped over, and a failed reference is an error rather than a silently missing tag.
//
// `runner` is injected everywhere so a test can prove a bad bundle never starts a process.

import { prepareBundle, withMadeWith, type Bundle, type BundleDraft, type FieldError, type Lane } from "./lane";
import { runAmy, type AmyResult } from "./amyRunner";
import { checkEvent, describeCheck } from "./verify";

export interface SignedEvent {
  [k: string]: unknown;
  id: string;
  kind: number;
  tags: string[][];
}

export type Runner = (opts: Parameters<typeof runAmy>[0]) => Promise<AmyResult>;

export interface PublishOptions {
  lane: Lane;
  bundle: BundleDraft;
  account: string;
  /** The publisher's hex pubkey — needed to build addresses before signing. */
  pubkeyHex: string;
  relays: string[];
  /** Global flags for amy, e.g. ["--secret-backend", "ncryptsec"]. */
  flags?: string[];
  /** The standing "made with Rolling Papers" setting, read at prepare time. Off when absent. */
  madeWith?: boolean;
}

export interface EventResult {
  id: string;
  kind: number;
  label: string;
  ok: boolean;
  event_id?: string;
  published_to: string[];
  rejected_by: Array<{ relay: string; reason: string }>;
  errors: FieldError[];
}

export interface BundleOutcome {
  ok: boolean;
  errors: FieldError[];
  prepared?: Bundle;
  results: EventResult[];
}

/** One event to sign, with nothing about lanes or bundles attached. */
export interface RawEvent {
  kind: number;
  content: string;
  tags: string[][];
}

/** Who signs, and what to call the event when something goes wrong. */
export interface SignOptions {
  account: string;
  /** The publisher's hex pubkey — the signer must agree with it. */
  pubkeyHex: string;
  /** Global flags for amy, e.g. ["--secret-backend", "ncryptsec"]. */
  flags?: string[];
  /** Named in errors instead of a bundle event id ("relay list", "profile"). */
  where?: string;
}

/**
 * Sign one event and check it. Shared by the bundle path and by the settings the app can publish
 * directly, so the two cannot drift apart in what they verify.
 */
export async function signRawEvent(
  opts: SignOptions,
  raw: RawEvent,
  runner: Runner = runAmy,
): Promise<{ ok: boolean; event?: SignedEvent; errors: FieldError[] }> {
  const where = opts.where ?? "event";
  const result = await runner({
    account: opts.account,
    flags: opts.flags,
    argv: ["event", "--kind", String(raw.kind), "--content", raw.content, "--tags", JSON.stringify(raw.tags)],
  });

  if (result.code !== 0) {
    return {
      ok: false,
      errors: [{ where: "amy", event: where, message: `amy exited ${result.code}: ${firstLine(result.stderr || result.stdout)}` }],
    };
  }

  const payload = result.json as { event?: SignedEvent; published?: unknown } | null;
  if (!payload?.event) {
    return { ok: false, errors: [{ where: "amy", event: where, message: "amy returned no event" }] };
  }
  if (payload.published !== false) {
    return {
      ok: false,
      errors: [{ where: "amy", event: where, message: `refusing result: amy reports published=${String(payload.published)}` }],
    };
  }

  // Never trust the signer's output blindly: recompute the id per NIP-01 and confirm the text
  // that came back is the text we asked to sign (amy loses non-ASCII on Windows).
  const check = checkEvent(payload.event as Parameters<typeof checkEvent>[0], raw.content);
  if (!check.ok) {
    return { ok: false, errors: [{ where: "verify", event: where, message: describeCheck(check) }] };
  }

  // The signer decides who signs, not this process: a signer whose active account has changed
  // would happily sign with a key nobody chose, and every other check here would still pass —
  // the event is well-formed, says what we asked, and is signed. So compare the key that came
  // back with the identity the user selected, and refuse rather than publish under the wrong one.
  const signedBy = String((payload.event as { pubkey?: unknown }).pubkey ?? "").trim().toLowerCase();
  const chosen = opts.pubkeyHex.trim().toLowerCase();
  if (signedBy !== chosen) {
    const short = (hex: string) => (hex ? `${hex.slice(0, 8)}…` : "no pubkey");
    return {
      ok: false,
      errors: [
        {
          where: "pubkey",
          event: where,
          message:
            `the signer signed with ${short(signedBy)}, not the selected identity ${short(chosen)} — ` +
            "nothing was published. Approve the account you meant in your signer, or select a different identity.",
        },
      ],
    };
  }

  return { ok: true, event: payload.event, errors: [] };
}

/** Validate + sign one bundle event. No relays involved. */
export async function signEvent(
  opts: PublishOptions,
  built: Bundle["events"][number],
  runner: Runner = runAmy,
): Promise<{ ok: boolean; event?: SignedEvent; errors: FieldError[] }> {
  return signRawEvent(
    { account: opts.account, pubkeyHex: opts.pubkeyHex, flags: opts.flags, where: built.id },
    { kind: built.kind, content: built.content, tags: built.tags },
    runner,
  );
}

/**
 * Full path: prepare, sign every included event in order, publish each to the relay set, and
 * report per event per relay. A partial publish is a real outcome, not an exception.
 */
export async function publishBundle(opts: PublishOptions, runner: Runner = runAmy): Promise<BundleOutcome> {
  const prepared = prepareBundle(opts.lane, withMadeWith(opts.bundle, opts.madeWith === true), opts.pubkeyHex);
  if (!prepared.ok) return { ok: false, errors: prepared.errors, prepared, results: [] };

  // Phase 1 — sign everything. Nothing reaches a relay until every included event has a
  // signature, so a signing failure cannot leave a half-published bundle behind.
  const signedEvents: Array<{ built: Bundle["events"][number]; event: SignedEvent }> = [];
  const results: EventResult[] = [];

  for (const built of prepared.events) {
    if (!built.enabled) continue;

    const signed = await signEvent(opts, built, runner);
    if (!signed.ok || !signed.event) {
      results.push({
        id: built.id,
        kind: built.kind,
        label: built.label,
        ok: false,
        published_to: [],
        rejected_by: [],
        errors: signed.errors,
      });
      continue;
    }
    signedEvents.push({ built, event: signed.event });
  }

  if (results.length > 0) {
    // Signing failed for at least one event; publish none of them.
    return { ok: false, errors: results.flatMap((r) => r.errors), prepared, results };
  }

  // Phase 2 — publish, in build order, reporting per event per relay.
  for (const { built, event } of signedEvents) {
    const published = await runner({
      account: opts.account,
      flags: opts.flags,
      argv: ["publish", "-", "--relay", opts.relays.join(",")],
      stdin: JSON.stringify(event),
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
        event: built.id,
        message: `nothing published: ${payload?.detail ?? (reasons.join("; ") || firstLine(published.stderr || published.stdout))}`,
      });
    }

    results.push({
      id: built.id,
      kind: built.kind,
      label: built.label,
      ok: publishedTo.length > 0,
      event_id: event.id,
      published_to: publishedTo,
      rejected_by: rejectedBy,
      errors,
    });
  }

  const errors = results.flatMap((r) => r.errors);
  return { ok: errors.length === 0 && results.length > 0, errors, prepared, results };
}

function firstLine(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !l.startsWith("WARNING:"));
  return lines[0] ?? "(no output)";
}

export { prepareBundle };

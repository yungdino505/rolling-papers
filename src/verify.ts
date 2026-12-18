// Verify a signed event against the NIP-01 spec ourselves.
//
// This exists because amy on Windows mangles non-ASCII text on the way in: an em dash in
// `--content` arrived as U+FFFD, got signed, and produced an event whose *id* was valid but
// whose words were wrong. Signing what it was given is defensible; signing something else than
// what we asked for is not, so every event is checked here before it can reach a relay.

import { createHash } from "node:crypto";

export interface VerifiableEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
}

/** The id the rest of the network will compute: sha256 over the UTF-8 serialization. */
export function specEventId(event: VerifiableEvent): string {
  const serialized = JSON.stringify([
    0,
    event.pubkey,
    event.created_at,
    event.kind,
    event.tags,
    event.content,
  ]);
  return createHash("sha256").update(serialized, "utf8").digest("hex");
}

export interface SpecCheck {
  ok: boolean;
  /** Set when the id does not match the spec hash. */
  idMismatch?: { expected: string; actual: string };
  /** Set when the text we asked for is not the text that came back. */
  contentChanged?: { requested: string; returned: string };
  /** Non-ASCII characters that cannot survive amy's Windows argv decoding. */
  unsupported?: string[];
}

/** Characters outside ASCII, which amy loses on Windows before it ever signs. */
export function nonAscii(value: string): string[] {
  const found = new Set<string>();
  for (const char of value) {
    if (char.codePointAt(0)! > 0x7f) found.add(char);
  }
  return [...found];
}

export function checkEvent(event: VerifiableEvent, requestedContent: string): SpecCheck {
  const expected = specEventId(event);
  const check: SpecCheck = { ok: true };

  if (expected !== event.id) {
    check.ok = false;
    check.idMismatch = { expected, actual: event.id };
  }

  if (requestedContent !== event.content) {
    check.ok = false;
    check.contentChanged = { requested: requestedContent, returned: event.content };
    const lost = nonAscii(requestedContent);
    if (lost.length) check.unsupported = lost;
  }

  return check;
}

/** A message a person can act on, rather than a hash mismatch. */
export function describeCheck(check: SpecCheck): string {
  if (check.contentChanged) {
    const lost = check.unsupported?.length ? ` (${check.unsupported.join(" ")})` : "";
    return (
      `the text changed on the way to the signer${lost}: amy mangles non-ASCII characters on Windows, ` +
      `so this event would publish the wrong words. Use ASCII, or wait for the upstream fix.`
    );
  }
  if (check.idMismatch) {
    return "the signed event's id does not match the NIP-01 hash — other clients would reject it";
  }
  return "event checked";
}

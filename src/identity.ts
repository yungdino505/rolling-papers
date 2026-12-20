// npub → hex, because building an event address (kind:pubkey:d) needs hex before anything is
// signed. amy's `decode` does the bech32 work; the result is cached per process.

import { runAmy } from "./amyRunner";
import { lookupProfile } from "./profile";
import { newIdentityId, type Identity, type IdentityRole } from "./settings";
import type { Runner } from "./publish";

const cache = new Map<string, string>();

export async function pubkeyHexFor(npub: string, runner: Runner = runAmy): Promise<string> {
  const hit = cache.get(npub);
  if (hit) return hit;

  // Already hex: nothing to decode.
  if (/^[0-9a-f]{64}$/i.test(npub)) {
    cache.set(npub, npub.toLowerCase());
    return npub.toLowerCase();
  }

  const result = await runner({ argv: ["decode", npub] });
  const hex = (result.json as { pubkey?: string } | null)?.pubkey;
  if (result.code !== 0 || !hex) {
    throw new Error(`could not decode ${npub.slice(0, 12)}… to a hex pubkey`);
  }
  cache.set(npub, hex);
  return hex;
}

export function clearPubkeyCache(): void {
  cache.clear();
}

export interface PendingPairing {
  npub: string;
  account: string;
  /**
   * What the fork said, or null for a key that deliberately gets no role (two keys from a build
   * before roles). Undefined means nobody was asked, and the position decides.
   */
  role?: IdentityRole | null;
  /** The identities this install already has, for the id and the role default. */
  existing: Identity[];
  /** The app's configured relay set, so the profile lookup asks the key's own relays too. */
  relays?: readonly string[];
  runner?: Runner;
}

/**
 * The identity a finished pairing becomes.
 *
 * Three decisions, all in one place so they can be tested without a signer: the label arrives from
 * the publisher's own kind 0 (never from a field someone had to fill in), the role comes from the
 * pairing and defaults by position — the second key on an install is the show's — and the id is
 * made unique. A failed or empty profile is "My account", not an error: the label is a label, and
 * Rename is right there.
 */
export async function identityFromPairing(pairing: PendingPairing): Promise<Identity> {
  const resolved = await lookupProfile(pairing.npub, pairing.runner, { relays: pairing.relays });
  const name = resolved.name ?? "My account";
  const role =
    pairing.role === null
      ? undefined
      : (pairing.role ?? (pairing.existing.length === 0 ? "both" : "show"));
  return {
    id: newIdentityId(name, pairing.npub, pairing.existing),
    name,
    npub: pairing.npub,
    account: pairing.account,
    ...(role ? { role } : {}),
    // The fallback label is fine; carrying why it happened lets the bar say the profile was not
    // read rather than leave it looking like the publisher's own choice.
    ...(resolved.name === null && resolved.reason ? { profileLookup: resolved.reason } : {}),
  };
}

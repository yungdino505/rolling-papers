// npub → hex, because building an event address (kind:pubkey:d) needs hex before anything is
// signed. amy's `decode` does the bech32 work; the result is cached per process.

import { runAmy } from "./amyRunner";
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

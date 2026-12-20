// Everything that belongs to *this installation*, kept in the data folder rather than in source.
//
// The difference matters: a release of this app has no show, no identity and no feed baked in.
// First run asks two questions — which RSS feed, which signer — and the answers land here. That
// is what makes it an app rather than one person's build.
//
// Environment variables still win, because that is how the tests and any scripted deployment
// point it somewhere else without touching a file.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir, env } from "./paths";
import type { ProfileReason } from "./profile";

/**
 * What this key is for. Two keys on one install is the only case that has one: a host key and the
 * show's key. `both` is the ordinary install, where one npub publishes everything.
 *
 * It is recorded, never enforced — the bar still decides who publishes a given post. Its two jobs
 * are the signer's approval prompt, which is composed before an npub exists to read a profile from,
 * and telling two identically-named keys apart in the switch.
 */
export type IdentityRole = "host" | "show" | "both";

export interface Identity {
  id: string;
  /**
   * Shown on the switch. A label on the key, changeable at any time, and never the key itself —
   * which is why a show's name typed here can look like a mismatch beside the npub.
   *
   * It is filled once, when the identity is created: from the publisher's own kind 0, or from
   * "My account" when there is no profile to read. After that it is only ever changed by a rename,
   * so a resolve can never overwrite a label its owner chose.
   */
  name: string;
  /** The publisher. Its NIP-65 list decides where events go. */
  npub: string;
  /** The amy account that holds (or bunkers) the key for this npub. */
  account: string;
  /** What this key is for, when the install said. Absent on every config written before roles. */
  role?: IdentityRole;
  /** Why this identity might not be usable yet. */
  note?: string;
  /**
   * Why the label fell back to "My account": the kind 0 lookup could not be read when the key was
   * paired. Absent when a profile was read, or once the label has been renamed to the owner's word.
   */
  profileLookup?: ProfileReason;
}

export interface Settings {
  /** The show's RSS feed — where episode GUIDs come from. */
  feedUrl?: string;
  /** Who can publish. Empty until a signer is paired. */
  identities: Identity[];
  /** Relays used only when an identity has no NIP-65 list of its own. */
  relays: string[];
  /** Which lane the form opens on. */
  defaultLane?: string;
  /** True when the person said they do not publish a podcast, so no feed is expected. */
  feedSkipped?: boolean;
  /**
   * "made with Rolling Papers": a NIP-89 client tag on everything published from now on.
   *
   * A standing setting rather than a per-post switch, because that is what it reads as at the
   * bottom of the page: a credit line about the tool, not a choice about this note. Absent means
   * off, which is what every config written before it says.
   */
  madeWith?: boolean;
}

/**
 * The relays a fresh install falls back to when the publisher has no list.
 *
 * Two, and both kept because they answered on the last probe (2026-12-19): relay.primal.net in
 * 623 ms and relay.damus.io in 253 ms. nos.lol is out — it opened no WebSocket in four
 * twenty-second attempts that evening, so a first publish showed a red failure that was not the
 * publisher's fault. relay.ditto.pub was considered and left out: every entry here is a copy of the
 * person's post that they did not choose and cannot withdraw, so the list stays at two.
 */
const DEFAULT_RELAYS = ["wss://relay.primal.net/", "wss://relay.damus.io/"];

function settingsPath(): string {
  return join(dataDir(), "config.json");
}

let cache: Settings | null = null;

export function loadSettings(): Settings {
  if (cache) return cache;

  let stored: Partial<Settings> = {};
  const path = settingsPath();
  if (existsSync(path)) {
    try {
      stored = JSON.parse(readFileSync(path, "utf8")) as Partial<Settings>;
    } catch {
      stored = {}; // a corrupt config must not stop the app; first run will rewrite it
    }
  }

  const envRelays = env("RELAYS")?.split(",").map((r) => r.trim()).filter(Boolean);

  cache = {
    feedUrl: env("FEED_URL") ?? stored.feedUrl,
    identities: stored.identities ?? [],
    relays: envRelays ?? stored.relays ?? [...DEFAULT_RELAYS],
    defaultLane: stored.defaultLane,
    feedSkipped: stored.feedSkipped,
    madeWith: stored.madeWith,
  };
  return cache;
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const next: Settings = { ...loadSettings(), ...patch };
  writeFileSync(settingsPath(), JSON.stringify(next, null, 2), "utf8");
  cache = next;
  return next;
}

/** Tests and scripts: forget what was cached so the next load re-reads the file. */
export function resetSettingsCache(): void {
  cache = null;
}

export interface SetupState {
  needsSetup: boolean;
  hasFeed: boolean;
  hasIdentity: boolean;
  /** What is still missing, in the order the wizard asks. */
  missing: Array<"feed" | "identity">;
}

export function setupState(settings: Settings = loadSettings()): SetupState {
  // A skipped feed counts as answered: not every publisher has a podcast.
  const hasFeed = Boolean(settings.feedUrl) || settings.feedSkipped === true;
  const hasIdentity = settings.identities.length > 0;
  const missing: Array<"feed" | "identity"> = [];
  if (!hasFeed) missing.push("feed");
  if (!hasIdentity) missing.push("identity");
  return { needsSetup: missing.length > 0, hasFeed, hasIdentity, missing };
}

/** A stable, filesystem-safe account name from whatever the signer calls itself. */
export function accountName(name: string, npub: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return slug || `id-${npub.slice(5, 13)}`;
}

/**
 * The id for a new identity: a slug of its label, and the end of its key when that slug is taken.
 *
 * The slug alone is not unique, and the profile default makes a collision ordinary rather than
 * unlikely: two keys that both fall back to "My account" both slug to `my-account`, and one id for
 * two keys is a draft that cannot say which of them it was written for. The npub tail is stable,
 * so the second one keeps its id across restarts.
 */
export function newIdentityId(name: string, npub: string, existing: Identity[]): string {
  const base = accountName(name, npub);
  const taken = new Set(existing.map((i) => i.id));
  if (!taken.has(base)) return base;
  const fromKey = `${base}-${npub.slice(-6)}`;
  if (!taken.has(fromKey)) return fromKey;
  for (let n = 2; n < 100; n++) {
    if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  }
  return fromKey;
}

/**
 * What to print on each identity in the switch.
 *
 * Two keys can resolve to the same label — a show key with no profile at all, or two profiles with
 * the same name — and two identical buttons make the switch useless. The stored label is never
 * suffixed; this is presentation, worked out on every read, so renaming one key clears the other's
 * suffix. Where the two roles are told apart, the role is the word that disambiguates; where they
 * are not (a config from before roles existed), the key itself is the only honest distinguisher.
 */
export function displayLabels(identities: Identity[]): Map<string, string> {
  const labels = new Map<string, string>();
  const byName = new Map<string, Identity[]>();
  for (const identity of identities) byName.set(identity.name, [...(byName.get(identity.name) ?? []), identity]);

  for (const [name, group] of byName) {
    if (group.length === 1) {
      labels.set(group[0]!.id, name);
      continue;
    }
    const rolesTellThemApart =
      group.every((i) => Boolean(i.role)) && new Set(group.map((i) => i.role)).size === group.length;
    for (const identity of group) {
      labels.set(
        identity.id,
        rolesTellThemApart ? `${name} (${identity.role})` : `${name} (${identity.npub.slice(0, 9)}\u2026${identity.npub.slice(-4)})`,
      );
    }
  }
  return labels;
}

/**
 * What the next pairing would be for, given what this install already has.
 *
 * Two keys is the only configuration that has a role, and this is the function that stops the same
 * role being paired twice: with one key already paired there is exactly one answer left, so the
 * page states it instead of asking a question with one option.
 *
 * Two situations have no role to give, and they are not the same thing. `taken` is both roles
 * already on marked keys: nothing left, and the page says so. `unmarked` is two or more keys from
 * a build before roles, where nothing says which is which — guessing could pin a third key to a
 * role that already exists, so the pairing goes ahead with no mark at all. Roles only label the
 * switch, so an unmarked key is a working key, and refusing it would break a bar that worked.
 */
export type RoleOffer =
  | { kind: "role"; role: IdentityRole; /** True when the person can still choose which key this is. */ choosable: boolean }
  | { kind: "none"; why: "taken" | "unmarked" };

export function offeredRole(
  existing: Identity[],
  wantsTwoKeys: boolean,
  picked: IdentityRole = "host",
): RoleOffer {
  // Anything that is not "show" is the host's: the fork has two answers, not four.
  const chosen: IdentityRole = picked === "show" ? "show" : "host";

  if (existing.length === 0) {
    return wantsTwoKeys ? { kind: "role", role: chosen, choosable: true } : { kind: "role", role: "both", choosable: false };
  }

  const marked = new Set(existing.map((i) => i.role).filter((role): role is IdentityRole => Boolean(role)));
  if (marked.has("host") && marked.has("show")) return { kind: "none", why: "taken" };
  if (marked.has("host")) return { kind: "role", role: "show", choosable: false };
  if (marked.has("show")) return { kind: "role", role: "host", choosable: false };
  // Two or more keys and no marks at all: nothing here says which one is which.
  if (existing.length > 1) return { kind: "none", why: "unmarked" };

  const only = existing[0]!;
  // `both` stops being true the moment a second key exists, and the new one is the show's — the
  // owner's ruling, and the only reading under which "one key for both" is a real answer.
  if (only.role === "both") return { kind: "role", role: "show", choosable: false };

  // One key from a build before roles, and it could be either. Defaulting to the show's would
  // assert their existing key is the host; if it is not, both keys land inverted, and the wrong
  // word is then what their signer lists. So the new key's role is their answer, and `addIdentity`
  // gives the old one the other.
  return { kind: "role", role: chosen, choosable: true };
}

/**
 * The list with a new identity in it, and the one fact that follows from adding one.
 *
 * `both` means "this key publishes everything", which stops being true the moment a second key
 * exists; an unmarked key from before roles is in the same position, with the added complication
 * that nothing says which side it is on. Both are solved the same way once the new key's role is
 * known: the old one takes the other side. `reRoled` says which side that was, so the bar can say
 * it once instead of a role changing quietly under a label nobody re-read.
 */
export function addIdentity(
  identities: Identity[],
  added: Identity,
): { list: Identity[]; reRoled?: IdentityRole } {
  const others = identities.filter((i) => i.npub !== added.npub);
  const list = [...others, added];
  const first = others[0];

  // Only a marked new key can place an old one. Two unmarked keys stay unmarked: there is no
  // second fact to work from, and inventing one is how a pair comes out inverted.
  if (list.length !== 2 || !first) return { list };
  if (added.role !== "host" && added.role !== "show") return { list };
  if (first.role === "host" || first.role === "show") return { list };

  const complement: IdentityRole = added.role === "show" ? "host" : "show";
  return { list: [{ ...first, role: complement }, added], reRoled: complement };
}

/** Add or replace an identity, keyed by npub. */
export function upsertIdentity(identity: Identity): Settings {
  const settings = loadSettings();
  return saveSettings({ identities: addIdentity(settings.identities, identity).list });
}

/**
 * A label read off the key's own kind 0, arriving after pairing left the fallback in place. Not a
 * rename: the owner never typed this, and a label they did type is left alone. Returns undefined
 * when there is no such identity, or its label is no longer the fallback one.
 */
export function profileNameResolved(id: string, name: string): Identity | undefined {
  const settings = loadSettings();
  const target = settings.identities.find((i) => i.id === id);
  if (!target) return undefined;
  if (target.name !== "My account" && !target.profileLookup) return undefined;
  const { profileLookup: _dropped, ...rest } = target;
  const named: Identity = { ...rest, name };
  saveSettings({ identities: settings.identities.map((i) => (i.id === id ? named : i)) });
  return named;
}

/**
 * Change what an identity is called, and nothing else. The id is what a draft records, so it stays
 * exactly as it was: a rename can never point a saved draft at a different key. A publish is filed
 * under the npub it went out from and the draft it came from, and neither of those is the label.
 * Returns undefined when there is no such identity.
 */
export function renameIdentity(id: string, name: string): Identity | undefined {
  const settings = loadSettings();
  const target = settings.identities.find((i) => i.id === id);
  if (!target) return undefined;
  // The label is now the owner's word, so it no longer claims to be a profile that could not be read.
  const { profileLookup: _dropped, ...rest } = target;
  const renamed: Identity = { ...rest, name };
  saveSettings({ identities: settings.identities.map((i) => (i.id === id ? renamed : i)) });
  return renamed;
}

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

export interface Identity {
  id: string;
  /**
   * Shown on the switch. A label on the key, changeable at any time, and never the key itself —
   * which is why a show's name typed here can look like a mismatch beside the npub.
   */
  name: string;
  /** The publisher. Its NIP-65 list decides where events go. */
  npub: string;
  /** The amy account that holds (or bunkers) the key for this npub. */
  account: string;
  /** Why this identity might not be usable yet. */
  note?: string;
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
  /** What to call the identity created by the next pairing. */
  identityName?: string;
}

/** The relays a fresh install falls back to when the publisher has no list. */
const DEFAULT_RELAYS = ["wss://relay.primal.net/", "wss://nos.lol/"];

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
    identityName: stored.identityName,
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

/** Add or replace an identity, keyed by npub. */
export function upsertIdentity(identity: Identity): Settings {
  const settings = loadSettings();
  const others = settings.identities.filter((i) => i.npub !== identity.npub);
  return saveSettings({ identities: [...others, identity] });
}

/**
 * Change what an identity is called, and nothing else. The id is what drafts record and what a
 * publish is filed under, so it stays exactly as it was: a rename can never point a saved draft
 * at a different key. Returns undefined when there is no such identity.
 */
export function renameIdentity(id: string, name: string): Identity | undefined {
  const settings = loadSettings();
  const target = settings.identities.find((i) => i.id === id);
  if (!target) return undefined;
  const renamed: Identity = { ...target, name };
  saveSettings({ identities: settings.identities.map((i) => (i.id === id ? renamed : i)) });
  return renamed;
}

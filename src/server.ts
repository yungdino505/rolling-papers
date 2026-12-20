// The local server. Bound to 127.0.0.1 on purpose (V2 decision 1): no ports, no TLS, no
// daemon reachable from anywhere but this machine.
//
// Routes:
//   GET  /                        the compose form (plain HTML, no build step)
//   GET  /theme.css               the skin
//   GET  /api/lane                the lane: episode facts + the events a bundle can contain
//   GET  /api/feed                the show's real GUIDs, so nothing is retyped
//   GET  /api/identities          who can publish, and where each npub actually publishes
//   POST /api/identities/:id/name rename the label on a key; the id and the key do not change
//   GET  /api/drafts              recent bundles
//   POST /api/drafts              validate + save a bundle; 400 with per-event errors
//   GET  /api/drafts/:id          one bundle
//   DEL  /api/drafts/:id          remove one bundle
//   POST /api/preview             validate a bundle without saving; per-event tags in English
//   GET  /api/drafts/:id/preview  the same, for a saved bundle
//   POST /api/drafts/:id/publish  sign + publish every included event (needs {"confirm":true})
//   GET  /api/drafts/:id/publishes  what actually went out

import indexHtml from "../public/index.html" with { type: "text" };
import themeCss from "../public/theme.css" with { type: "text" };
// Embedded so a compiled binary still has the masthead; Bun resolves this to a path at runtime.
import rollingPapersPng from "../public/rolling-papers.png" with { type: "file" };
// The display face, embedded for the same reason: a compiled binary carries its own type.
import fellRoman from "../public/im-fell-english.woff2" with { type: "file" };
import fellItalic from "../public/im-fell-english-italic.woff2" with { type: "file" };
import cannonPng from "../public/cannon.png" with { type: "file" };
import wispPng from "../public/wisp.png" with { type: "file" };
import { prepareBundle, withMadeWith, type BundleDraft } from "./lane";
import { laneFor, lanes } from "./config";
import {
  addIdentity,
  displayLabels,
  loadSettings,
  offeredRole,
  profileNameResolved,
  renameIdentity,
  saveSettings,
  setupState,
  upsertIdentity,
  type Identity,
  type IdentityRole,
} from "./settings";
import { clearRelayCache, parseRelayTags, relayLookupProblem, relaysFor, resolveRelays, type RelayLookupReason } from "./relays";
import { identityFromPairing, pubkeyHexFor } from "./identity";
import { lookupProfile, profileLookupNote, type ProfileReason } from "./profile";
import { publishBundle } from "./publish";
import type { Runner } from "./publish";
import { mergeRelayTargets, relayListTags, saveRelayList, validateRelayEntries } from "./relayList";
import { fetchFeed, type Feed } from "./feed";
import { resolveInput, searchDirectory } from "./discover";
import { createFeedCache } from "./feedCache";
import { amyStatus, databasePath, dataDir, env } from "./paths";
import { cancelPairing, accountSigner, logoffAccount, pairingAccountName, pairingQr, pairingState, startPairing } from "./pairing";
import { AMY_VERSION } from "./amyRunner";
import {
  deleteDraft,
  getDraft,
  listDrafts,
  listPublishes,
  listRecentPublishes,
  openDb,
  saveDraft,
  savePublish,
  type Db,
} from "./db";

// The lane is chosen per draft, not per process.
// The landing lane is the episode lane — publishing one of your own episodes is what this app is
// for, and merch is the occasional second thing. Never let this land on merch again: a fresh
// install used to open on a merch listing because the episode lane was hidden until a feed was set.
const DEFAULT_LANE = "podcast-episode";

export interface AppOptions {
  dbPath?: string;
  port?: number;
  /** Injected in tests so nothing reaches the network. */
  feed?: Feed | null;
  /** Injected in tests so nothing is signed or published for real. */
  runner?: Runner;
  /** Default signing account, before an identity is chosen. */
  account?: string;
  /** Fixed relay set, overriding the NIP-65 lookup. */
  relays?: string[];
  identities?: Identity[];
}

/**
 * A token minted per process and embedded in the page. Mutating routes require it, which is
 * what stops a web page the owner happens to have open from driving this server: it can send a
 * request to 127.0.0.1, but it cannot read this token.
 */
const SESSION_TOKEN = crypto.randomUUID();

/**
 * The draft id a settings publish is recorded under. A relay list is not a draft, and giving it an
 * invented draft row would put it in the drafts table where someone looks for their own writing.
 */
const SETTINGS_DRAFT_ID = "@identity";

/** Requests must be addressed to us by name, so DNS rebinding cannot reach the server. */
function hostAllowed(host: string | null): boolean {
  if (!host) return false;
  const bare = host.toLowerCase().split(":")[0];
  return bare === "127.0.0.1" || bare === "localhost" || bare === "[::1]";
}

function originAllowed(origin: string | null, host: string | null): boolean {
  if (!origin) return true; // curl and the app's own fetches send none in some cases
  try {
    const url = new URL(origin);
    return hostAllowed(url.host) && (!host || url.host === host);
  } catch {
    return false;
  }
}

/** A role from a request body, or undefined: the three words are the whole vocabulary. */
function asRole(raw: string | undefined): IdentityRole | undefined {
  return raw === "host" || raw === "show" || raw === "both" ? raw : undefined;
}

/** The standing setting, read where it is used rather than captured once at boot. */
function madeWith(): boolean {
  return loadSettings().madeWith === true;
}

export function createApp(options: AppOptions = {}) {
  const db: Db = openDb(options.dbPath ?? databasePath());
  /**
   * Identities removed from this app in this process. The config write below is the durable
   * half; this keeps a removed identity out of the list even when the list came in as options
   * (tests), where there is no config file to rewrite.
   */
  const removedIdentities = new Set<string>();
  /**
   * The same problem for a rename, which is a label change rather than a removal. The config write
   * is the durable half; this keeps the new label visible when the list itself came in as options.
   */
  const renamedIdentities = new Map<string, string>();
  /** A profile's own name for a label pairing left as "My account", subordinate to an owner's rename. */
  const profileNamed = new Map<string, string>();
  /** Why a label is still the fallback after a fresh read, so the note says tonight's reason. */
  const profileReasons = new Map<string, ProfileReason>();

  async function resolveIdentity(id?: string): Promise<Identity | undefined> {
    if (identityList().length === 0) return undefined;
    return (
      identityList().find((i) => i.id === id) ??
      identityList().find((i) => i.account === (options.account ?? loadSettings().identities[0]?.account)) ??
      identityList()[0]!
    );
  }

  function identityList(): Identity[] {
    const base = options.identities ?? loadSettings().identities;
    return base
      .filter((i) => !removedIdentities.has(i.id))
      .map((i) => {
        // An owner's rename wins over anything a profile later says.
        const named = renamedIdentities.get(i.id) ?? profileNamed.get(i.id);
        if (named === undefined) return i;
        const { profileLookup: _dropped, ...rest } = i;
        return { ...rest, name: named };
      });
  }

  function fallbackRelays(): string[] {
    return options.relays ?? loadSettings().relays;
  }

  async function relaySetFor(
    identity: Identity,
  ): Promise<{ relays: string[]; fromPubkey: boolean; reason?: RelayLookupReason | "no-write" }> {
    if (options.relays) return { relays: [...options.relays], fromPubkey: false };
    const list = await relaysFor(identity.npub, options.runner, { relays: fallbackRelays() });
    const relays = resolveRelays(list, fallbackRelays());
    // `fromPubkey` is about where the answer actually came from: a list with only read relays
    // falls back too, and saying it came from the list would name relays it never contained.
    const fromPubkey = list.write.length > 0;
    const reason = fromPubkey ? undefined : list.unknown ? (list.reason ?? "no-list") : "no-write";
    return { relays, fromPubkey, reason };
  }

  const server = Bun.serve({
    port: options.port ?? 8787,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;

      if (!hostAllowed(req.headers.get("host"))) {
        return json({ error: "bad_host" }, 421);
      }
      if (!originAllowed(req.headers.get("origin"), req.headers.get("host"))) {
        return json({ error: "bad_origin" }, 403);
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        const token = req.headers.get("x-rolling-papers-token");
        if (token !== SESSION_TOKEN) {
          return json(
            {
              error: "missing_token",
              errors: [
                {
                  where: "session",
                  message: "This page was loaded from an earlier run of the app — reload it to pick up the current session.",
                },
              ],
            },
            403,
          );
        }
      }

      if (req.method === "GET" && (path === "/" || path === "/index.html")) {
        return new Response(indexHtml.replace("__SESSION_TOKEN__", SESSION_TOKEN), {
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
        });
      }

      if (req.method === "GET" && path === "/theme.css") {
        return new Response(themeCss, { headers: { "content-type": "text/css; charset=utf-8" } });
      }

      if (req.method === "GET" && path === "/rolling-papers.png") {
        return new Response(Bun.file(rollingPapersPng), { headers: { "content-type": "image/png" } });
      }

      if (req.method === "GET" && path === "/wisp.png") {
        return new Response(Bun.file(wispPng), { headers: { "content-type": "image/png" } });
      }

      if (req.method === "GET" && path === "/cannon.png") {
        return new Response(Bun.file(cannonPng), { headers: { "content-type": "image/png" } });
      }

      if (req.method === "GET" && path === "/im-fell-english.woff2") {
        return new Response(Bun.file(fellRoman), { headers: { "content-type": "font/woff2" } });
      }

      if (req.method === "GET" && path === "/im-fell-english-italic.woff2") {
        return new Response(Bun.file(fellItalic), { headers: { "content-type": "font/woff2" } });
      }

      if (path === "/api/pair") {
        if (req.method === "GET") {
          const state = pairingState();
          // A completed pairing is an identity: write it down once, when it lands.
          if (state.status === "paired" && state.npub && !identityList().some((i) => i.npub === state.npub)) {
            // The config write is the durable half; a list that came in as options (tests) has no
            // config of ours to rewrite, and rewriting one would touch somebody else's file.
            if (!options.identities) {
              const before = identityList();
              const identity = await identityFromPairing({
                npub: state.npub,
                account: state.account,
                role: state.role,
                existing: before,
                relays: fallbackRelays(),
                runner: options.runner,
              });
              const { reRoled } = addIdentity(before, identity);
              upsertIdentity(identity);
              // The same write may have moved the key that was already here — off `both`, or off
              // unmarked now that its other half is known. Worth saying once, at the moment it
              // happens, and not worth a second field in the config: the role is in the list.
              return json({ ...state, assigned: { role: identity.role ?? null, reRoled: reRoled ?? null } });
            }
          }
          return json(state);
        }

        if (req.method === "POST") {
          const body =
            (await readJson<{ account?: string; name?: string; role?: string; seconds?: number }>(req)) ?? {}
          const account = body.account ?? loadSettings().identities[0]?.account ?? "default";
          if (!/^[a-zA-Z0-9_-]{1,64}$/.test(account)) {
            return json({ error: "bad_account", detail: "account names are letters, digits, - and _" }, 400);
          }
          // The role is decided here, not taken from the page. The first run's fork is the page's
          // to answer, but everything after it is arithmetic: one key paired leaves exactly one
          // role, so a stale page cannot ask for a second host key.
          const list = identityList();
          const asked = asRole(body.role);
          const offer = offeredRole(list, asked === "host" || asked === "show", asked === "show" ? "show" : "host");
          // Both roles on marked keys is the only refusal. Two keys from before roles pair fine and
          // simply carry no mark, which is how they already worked.
          if (offer.kind === "none" && offer.why === "taken") {
            return json(
              {
                error: "no_role_left",
                detail: "both keys are already paired — switch between them in the bar",
              },
              409,
            );
          }
          // Null is a key that deliberately gets no role, and it is not the same as "nobody asked".
          const role: IdentityRole | null = offer.kind === "role" ? offer.role : null;
          const state = await startPairing(
            {
              account,
              // The signer's approval prompt is composed here, before an npub exists, so the role
              // is the only thing that can say which of two keys this connection is.
              name: pairingAccountName(role, body.name),
              role,
              seconds: body.seconds ?? 300,
            },
            options.runner,
          );
          return json(state, 202);
        }

        if (req.method === "DELETE") {
          cancelPairing();
          return json({ status: "idle" });
        }
      }

      if (req.method === "GET" && path === "/api/pair/qr") {
        const svg = await pairingQr();
        if (!svg) return json({ error: "no_offer" }, 404);
        return new Response(svg, { headers: { "content-type": "image/svg+xml; charset=utf-8" } });
      }

      if (req.method === "GET" && path === "/api/health") {
        const amy = amyStatus(AMY_VERSION);
        return json({
          // False means every publish and every relay lookup will fail with a clear reason.
          amyUsable: amy.present,
          amy: {
            version: AMY_VERSION,
            // "path" means the user installed amy themselves and we are using theirs.
            source: amy.mode,
            location: amy.location,
            present: amy.present,
          },
          dataDir: dataDir(),
          database: databasePath(),
        });
      }

      if (req.method === "GET" && path === "/api/setup") {
        const settings = loadSettings();
        // The effective list, not the one on disk: what the panel says about a signer and what it
        // offers to publish as have to be the same answer, and an identity removed in this process
        // is gone from one and not the other if these read different places.
        const list = identityList();
        const state = setupState({ ...settings, identities: list });
        const labels = displayLabels(list);
        let show: { title: string; episodes: number; podcastGuid: string } | null = null;
        if (settings.feedUrl) {
          const feed = options.feed !== undefined ? options.feed : await loadFeed(settings.feedUrl);
          if (feed) show = { title: feed.title, episodes: feed.episodes.length, podcastGuid: feed.podcastGuid };
        }
        return json({
          ...state,
          feedUrl: settings.feedUrl,
          feedSkipped: settings.feedSkipped === true,
          madeWith: settings.madeWith === true,
          show,
          identities: list.map((i) => ({
            id: i.id,
            name: i.name,
            npub: i.npub,
            role: i.role,
            label: labels.get(i.id) ?? i.name,
            labelNote: i.profileLookup ? profileLookupNote(i.profileLookup) : undefined,
          })),
        });
      }

      if (path === "/api/setup/resolve" && req.method === "POST") {
        const body = (await readJson<{ input?: string }>(req)) ?? {};
        const result = await resolveInput(body.input ?? "");
        if (!result.ok) {
          return json({ ok: false, errors: [{ where: "feed", message: result.reason }] }, 400);
        }
        saveSettings({ feedUrl: result.found.feedUrl, feedSkipped: false });
        feedCache.set(result.found.feedUrl, result.found.feed);
        return json({
          ok: true,
          via: result.found.via,
          feedUrl: result.found.feedUrl,
          show: {
            title: result.found.feed.title,
            episodes: result.found.feed.episodes.length,
            podcastGuid: result.found.feed.podcastGuid,
          },
        });
      }

      if (path === "/api/setup/search" && req.method === "POST") {
        const body = (await readJson<{ term?: string }>(req)) ?? {};
        const term = (body.term ?? "").trim();
        if (term.length < 3) {
          return json({ ok: false, errors: [{ where: "search", message: "Type at least three characters" }] }, 400);
        }
        try {
          const hits = await searchDirectory(term);
          return json({ ok: true, hits, note: "That search went to Apple's podcast directory." });
        } catch (err) {
          return json({ ok: false, errors: [{ where: "search", message: String(err) }] }, 502);
        }
      }

      // The one setting that is about the app rather than about the post, so it lives in the
      // config beside the feed and applies to whatever is published next.
      if (path === "/api/settings/made-with" && req.method === "POST") {
        const body = (await readJson<{ on?: boolean }>(req)) ?? {};
        if (typeof body.on !== "boolean") {
          return json({ ok: false, error: "bad_value", detail: "on must be true or false" }, 400);
        }
        saveSettings({ madeWith: body.on });
        return json({ ok: true, madeWith: body.on });
      }

      if (path === "/api/setup/feed" && req.method === "POST") {
        const body = (await readJson<{ url?: string; skip?: boolean }>(req)) ?? {};
        if (body.skip === true) {
          saveSettings({ feedSkipped: true, feedUrl: undefined });
          return json({ ok: true, skipped: true });
        }
        // "No podcast" has to be answerable both ways. Clearing it puts the feed question back on
        // the screen; it does not invent a feed, and nothing is available until one is given.
        if (body.skip === false) {
          saveSettings({ feedSkipped: false });
          return json({ ok: true, skipped: false });
        }
        const url = body.url?.trim();
        if (!url || !/^https?:\/\//i.test(url)) {
          return json({ ok: false, error: "bad_url", errors: [{ where: "feed", message: "That needs to be an http(s) RSS URL" }] }, 400);
        }
        // Prove it before saving: a feed that does not parse is worse than no feed.
        let feed;
        try {
          feed = await (options.feed !== undefined ? Promise.resolve(options.feed) : fetchFeed(url));
        } catch (err) {
          feed = null;
        }
        if (!feed || !feed.podcastGuid) {
          return json(
            { ok: false, error: "feed_unreadable", errors: [{ where: "feed", message: "Could not read that feed, or it has no podcast:guid tag" }] },
            400,
          );
        }
        saveSettings({ feedUrl: url, feedSkipped: false });
        feedCache.set(url, feed);
        return json({ ok: true, show: { title: feed.title, episodes: feed.episodes.length, podcastGuid: feed.podcastGuid } });
      }

      // A name is a label on a key, not a key. Two identities sharing one label would make the
      // switch ambiguous, which is the one thing this bar exists to prevent at publish time.
      if (req.method === "POST" && path.startsWith("/api/identities/") && path.endsWith("/name")) {
        const id = decodeURIComponent(path.slice("/api/identities/".length, -"/name".length));
        const target = identityList().find((i) => i.id === id);
        if (!target) {
          return json({ ok: false, error: "no_such_identity" }, 404);
        }
        const body = (await readJson<{ name?: string }>(req)) ?? {};
        const name = (body.name ?? "").trim().slice(0, 60);
        if (!name) {
          return json({ ok: false, error: "bad_name", detail: "a name labels the key, so it cannot be empty" }, 400);
        }
        const taken = identityList().some((i) => i.id !== id && i.name.toLowerCase() === name.toLowerCase());
        if (taken) {
          return json({ ok: false, error: "name_taken", detail: "another key in this list already has that name" }, 409);
        }
        // The durable write may find nothing to write when the list came in as options (tests,
        // fixtures) rather than from a config file — the override above answers either way.
        renameIdentity(id, name);
        renamedIdentities.set(id, name);
        return json({ ok: true, identity: identityList().find((i) => i.id === id) });
      }

      if (req.method === "GET" && path === "/api/identities") {
        // A key still wearing the fallback label gets a fresh read before anything is rendered,
        // asking the app's own configured relays and the ones its list named — never amy's
        // compiled-in defaults. An owner's rename never takes this branch, and a name that
        // arrives is stored as the profile's word, exactly as pairing would have stored it.
        for (const identity of identityList()) {
          if (identity.name !== "My account" && !identity.profileLookup) continue;
          let targets = fallbackRelays();
          try {
            const resolved = await relaySetFor(identity);
            targets = [...new Set([...targets, ...resolved.relays])];
          } catch {
            // The fallback set alone is still a real question to ask; the list read has its own reason.
          }
          const profile = await lookupProfile(identity.npub, options.runner, { relays: targets.slice(0, 6) });
          if (profile.name) {
            profileNamed.set(identity.id, profile.name);
            profileReasons.delete(identity.id);
            if (!options.identities) profileNameResolved(identity.id, profile.name);
          } else if (profile.reason) {
            profileReasons.set(identity.id, profile.reason);
          }
        }
        const out = [];
        const labels = displayLabels(identityList());
        for (const identity of identityList()) {
          let relays: string[] = fallbackRelays();
          let fromPubkey = false;
          let relaysReason: string | undefined;
          let unavailable: string | undefined;
          try {
            const resolved = await relaySetFor(identity);
            relays = resolved.relays;
            fromPubkey = resolved.fromPubkey;
            relaysReason = resolved.reason;
          } catch (err) {
            // relaysFor catches its own failures; this is the last guard so the list still renders.
            unavailable = String((err as Error)?.message ?? err);
            relaysReason = "unreachable";
          }
          out.push({
            id: identity.id,
            name: identity.name,
            // What the switch prints. The stored name is unsuffixed; two keys with the same name
            // get the word that tells them apart, and only where two names collide.
            label: labels.get(identity.id) ?? identity.name,
            labelNote: (() => {
              const reason = profileReasons.get(identity.id) ?? identity.profileLookup;
              return reason ? profileLookupNote(reason) : undefined;
            })(),
            npub: identity.npub,
            account: identity.account,
            role: identity.role,
            note: identity.note,
            relays,
            relaysFromPubkey: fromPubkey,
            relaysReason,
            unavailable,
          });
        }
        return json({ identities: out, pairing: offeredRole(identityList(), false) });
      }

      // Forgetting an identity here is not revoking anything by itself: the key lives in the
      // signer and no relay is told. But the transport key minted at pairing is what makes the
      // signer's grant usable, so it goes too — otherwise "removed" would only mean "no longer in
      // a dropdown", and anything able to run amy could still get signatures.
      if (req.method === "DELETE" && path.startsWith("/api/identities/")) {
        const id = decodeURIComponent(path.slice("/api/identities/".length));
        const target = identityList().find((i) => i.id === id);
        if (!target) {
          return json({ ok: false, errors: [{ where: "identity", message: "no such identity" }] }, 404);
        }

        let keyDeleted = false;
        let note: string | undefined;
        if (target.account) {
          const { signer } = await accountSigner(target.account, options.runner);
          if (signer === "bunker") {
            const gone = await logoffAccount(target.account, options.runner);
            keyDeleted = gone.ok;
            if (!gone.ok) note = `amy could not log the account off: ${gone.said}`;
          } else {
            // The account holds its own key: deleting it would destroy the only copy, so the
            // identity leaves this app's list and the key stays where it is.
            note = "that account holds its own key on this machine, so the key was left alone";
          }
        }

        removedIdentities.add(id);
        // The config write is the durable half. When the list came in as options (tests) there is
        // no config of ours to rewrite, and rewriting one would touch somebody else's file.
        if (!options.identities) {
          saveSettings({ identities: loadSettings().identities.filter((i) => i.id !== id) });
        }
        return json({ ok: true, removed: { id: target.id, name: target.name, npub: target.npub }, keyDeleted, note });
      }

      if (req.method === "GET" && path === "/api/feed") {
        // `?refresh=1` is the Retry beside a feed that did not answer. Without it the only way to
        // ask again was a restart, and the page had nothing to offer but an empty form.
        const refresh = url.searchParams.get("refresh") === "1";
        const feed = options.feed !== undefined ? options.feed : await loadFeed(undefined, { refresh });
        return feed
          ? json({
              title: feed.title,
              podcastGuid: feed.podcastGuid,
              episodes: feed.episodes.map((e) => ({
                title: e.title,
                guid: e.guid,
                audioUrl: e.audioUrl,
                link: e.link,
                // So the note's picture can be filled from the episode the moment it is picked.
                image: e.image,
                duration: e.duration,
                published: e.published,
              })),
            })
          : json({ error: "feed_unavailable" }, 502);
      }

      if (req.method === "GET" && path === "/api/lanes") {
        return json({
          lanes: lanes.map((l) => ({
            id: l.id,
            title: l.title,
            conventionsVersion: l.conventionsVersion,
            // Only a lane that *requires* episode facts needs a feed. Merch lists the same
            // field as optional (for attaching a listing to an episode), so it does not.
            needsFeed: l.context.some((f) => f.key === "podcastGuid" && f.required),
            events: l.events.map((e) => ({ id: e.id, kind: e.kind, label: e.label })),
          })),
          default: DEFAULT_LANE,
        });
      }

      if (req.method === "GET" && path === "/api/lane") {
        const lane = laneFor(url.searchParams.get("lane") ?? DEFAULT_LANE);
        return json({
          id: lane.id,
          title: lane.title,
          conventionsVersion: lane.conventionsVersion,
          context: lane.context,
          events: lane.events,
          feedUrl: loadSettings().feedUrl,
          relays: fallbackRelays(),
        });
      }

      if (path === "/api/preview" && req.method === "POST") {
        const body = await readJson<{ bundle?: BundleDraft; identity?: string }>(req);
        if (!body?.bundle) return json({ ok: false, errors: [{ where: "bundle", message: "expected a bundle" }] }, 400);
        const identity = await resolveIdentity(body.identity);
        if (!identity) return json(noIdentity(), 409);
        let hex = "";
        try {
          hex = await pubkeyHexFor(identity.npub, options.runner);
        } catch (err) {
          return json({ ok: false, errors: [{ where: "identity", message: String(err) }] }, 502);
        }
        const prepared = prepareBundle(laneFor(body.lane ?? DEFAULT_LANE), withMadeWith(body.bundle, madeWith()), hex);
        return json({
          ok: prepared.ok,
          errors: prepared.errors,
          warnings: prepared.warnings,
          events: prepared.events.map((e) => ({ id: e.id, kind: e.kind, label: e.label, enabled: e.enabled, attach: e.attach, summary: e.summary, tags: e.tags, content: e.content })),
        });
      }

      if (path === "/api/drafts") {
        if (req.method === "GET") return json({ drafts: listDrafts(db) });

        if (req.method === "POST") {
          const body = await readJson<{ id?: string; lane?: string; bundle?: BundleDraft; identity?: string }>(req);
          if (!body?.bundle) return json({ ok: false, errors: [{ where: "bundle", message: "expected a bundle" }] }, 400);

          const identity = await resolveIdentity(body.identity);
          if (!identity) return json(noIdentity(), 409);
          let hex = "";
          try {
            hex = await pubkeyHexFor(identity.npub, options.runner);
          } catch (err) {
            return json({ ok: false, errors: [{ where: "identity", message: String(err) }] }, 502);
          }

          const lane = laneFor(body.lane ?? DEFAULT_LANE);
          const prepared = prepareBundle(lane, withMadeWith(body.bundle, madeWith()), hex);
          if (!prepared.ok) return json({ ok: false, errors: prepared.errors }, 400);

          const row = saveDraft(db, {
            id: body.id,
            lane: lane.id,
            conventions: lane.conventionsVersion,
            // The identity is part of the draft, not of the screen: reopening a draft later must
            // not quietly offer to publish it as whoever happens to be selected then.
            fields: { ...(body.bundle as unknown as Record<string, unknown>), identity: identity.id },
          });
          return json({
            ok: true,
            draft: row,
            preview: prepared.events.map((e) => ({ id: e.id, kind: e.kind, summary: e.summary, tags: e.tags })),
          }, 201);
        }
      }

      const previewMatch = path.match(/^\/api\/drafts\/([\w-]+)\/preview$/);
      if (previewMatch && req.method === "GET") {
        const row = getDraft(db, previewMatch[1]!);
        if (!row) return json({ error: "not_found" }, 404);
        const identity = await resolveIdentity();
        let hex = "";
        try {
          hex = identity ? await pubkeyHexFor(identity.npub, options.runner) : "";
        } catch {
          hex = "";
        }
        const prepared = prepareBundle(laneFor(row.lane), withMadeWith(row.fields as unknown as BundleDraft, madeWith()), hex);
        return json({
          ok: prepared.ok,
          errors: prepared.errors,
          warnings: prepared.warnings,
          events: prepared.events.map((e) => ({ id: e.id, kind: e.kind, label: e.label, enabled: e.enabled, attach: e.attach, summary: e.summary, tags: e.tags, content: e.content })),
        });
      }

      const publishMatch = path.match(/^\/api\/drafts\/([\w-]+)\/publish$/);
      if (publishMatch && req.method === "POST") {
        const row = getDraft(db, publishMatch[1]!);
        if (!row) return json({ error: "not_found" }, 404);

        // Publishing is irreversible, so it must be asked for explicitly rather than by a
        // stray request that happens to hit the right URL (V2 decision 8).
        const body = (await readJson<{ confirm?: boolean; identity?: string }>(req)) ?? {};
        if (body.confirm !== true) {
          return json(
            {
              ok: false,
              error: "confirm_required",
              errors: [
                {
                  where: "confirm",
                  message:
                    'publishing must be confirmed: POST {"confirm": true}. A signed event on a public relay cannot be unpublished.',
                },
              ],
            },
            400,
          );
        }

        const identity = await resolveIdentity(body.identity);
        if (!identity) return json(noIdentity(), 409);
        const { relays } = await relaySetFor(identity);

        let hex = "";
        try {
          hex = await pubkeyHexFor(identity.npub, options.runner);
        } catch (err) {
          return json({ ok: false, errors: [{ where: "identity", message: String(err) }] }, 502);
        }

        const draftLane = laneFor(row.lane);
        const outcome = await publishBundle(
          {
            lane: draftLane,
            bundle: row.fields as unknown as BundleDraft,
            account: identity.account,
            pubkeyHex: hex,
            relays,
            flags: identity.account === "fixture-test" ? ["--secret-backend", "plaintext"] : undefined,
            madeWith: madeWith(),
          },
          options.runner,
        );

        for (const result of outcome.results) {
          if (!result.event_id) continue;
          savePublish(db, {
            event_id: result.event_id,
            draft_id: row.id,
            kind: result.kind,
            npub: identity.npub,
            published_to: result.published_to,
            rejected_by: result.rejected_by,
            eventJson: JSON.stringify({ id: result.event_id, kind: result.kind }),
          });
        }

        return json(
          {
            ok: outcome.ok,
            errors: outcome.errors,
            identity: { id: identity.id, name: identity.name, npub: identity.npub },
            relays,
            results: outcome.results,
          },
          outcome.ok ? 201 : 502,
        );
      }

      const publishesMatch = path.match(/^\/api\/drafts\/([\w-]+)\/publishes$/);
      if (publishesMatch && req.method === "GET") {
        return json({ publishes: listPublishes(db, publishesMatch[1]!) });
      }

      // Everything that went out from this machine, drafts and settings together.
      if (req.method === "GET" && path === "/api/publishes") {
        const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 20), 1), 200);
        return json({ publishes: listRecentPublishes(db, limit) });
      }

      /**
       * The relay list, as a thing that can be read and written. `?fresh=1` skips the ten-minute
       * cache: a list just changed in another client should not look unchanged here.
       */
      if (req.method === "GET" && path === "/api/relay-list") {
        const identity = await resolveIdentity(url.searchParams.get("identity") ?? undefined);
        if (!identity) return json(noIdentity(), 409);
        let list;
        try {
          list = await relaysFor(identity.npub, options.runner, {
            fresh: url.searchParams.get("fresh") === "1",
            relays: fallbackRelays(),
          });
        } catch (err) {
          return json({ ok: false, errors: [{ where: "relay", message: String(err) }] }, 502);
        }
        // A lookup that did not finish is a failure, not "this account has no list yet": saying the
        // latter would invite someone to write a list over a lookup that simply timed out.
        if (list.reason && list.reason !== "no-list") {
          return json(
            {
              ok: false,
              reason: list.reason,
              errors: [{ where: "relay", message: relayLookupProblem(list.reason) ?? "could not read your relay list" }],
            },
            502,
          );
        }
        return json({
          ok: true,
          identity: { id: identity.id, name: identity.name, npub: identity.npub },
          relays: list.entries,
          unknown: list.unknown,
          reason: list.reason,
          createdAt: list.createdAt,
        });
      }

      if (req.method === "POST" && path === "/api/relay-list") {
        const body = (await readJson<{ identity?: string; relays?: unknown; confirm?: boolean }>(req)) ?? {};
        if (!body.confirm) {
          return json(
            {
              ok: false,
              error: "confirm_required",
              errors: [{ where: "confirm", message: 'saving a relay list must be confirmed: POST {"confirm": true}' }],
            },
            400,
          );
        }

        // Shape first: nothing here may reach a signer with a half-built list.
        const checked = validateRelayEntries(body.relays);
        if (!checked.ok) return json({ ok: false, errors: checked.errors }, 400);

        const identity = await resolveIdentity(body.identity);
        if (!identity) return json(noIdentity(), 409);

        let hex = "";
        try {
          hex = await pubkeyHexFor(identity.npub, options.runner);
        } catch (err) {
          return json({ ok: false, errors: [{ where: "identity", message: String(err) }] }, 502);
        }

        // Publish where the new list says posts go, and where the old one said: a relay that held
        // the previous version must be told, or it keeps serving it to whoever asks.
        let previous: string[] = [];
        try {
          const old = await relaysFor(identity.npub, options.runner, { fresh: true, relays: fallbackRelays() });
          previous = old.write;
        } catch {
          previous = [];
        }
        // Deliberately not the fallback pair: publishing a relay list to relays the person did not
        // choose is the habit this screen exists to end. The new list always has a write relay, so
        // there is always somewhere to send it.
        const targets = mergeRelayTargets(
          checked.entries.filter((e) => e.write).map((e) => e.url),
          previous,
        );

        const outcome = await saveRelayList(
          {
            entries: checked.entries,
            account: identity.account,
            pubkeyHex: hex,
            targets,
            flags: identity.account === "fixture-test" ? ["--secret-backend", "plaintext"] : undefined,
          },
          options.runner,
        );

        if (outcome.event) {
          savePublish(db, {
            event_id: outcome.event.id,
            // Reserved id: a setting has no draft, and inventing one would put it in the drafts
            // table where a person would look for content they wrote.
            draft_id: SETTINGS_DRAFT_ID,
            kind: 10002,
            npub: identity.npub,
            published_to: outcome.published_to,
            rejected_by: outcome.rejected_by,
            eventJson: JSON.stringify(outcome.event),
          });
          // The app's own view must agree with what it just wrote.
          clearRelayCache(identity.npub);
        }

        return json(
          {
            ok: outcome.ok,
            errors: outcome.errors,
            identity: { id: identity.id, name: identity.name, npub: identity.npub },
            relays: checked.entries,
            tags: outcome.event ? relayListTags(checked.entries) : [],
            event_id: outcome.event?.id,
            published_to: outcome.published_to,
            rejected_by: outcome.rejected_by,
            targets,
          },
          outcome.ok ? 201 : 502,
        );
      }

      const match = path.match(/^\/api\/drafts\/([\w-]+)$/);
      if (match) {
        const id = match[1]!;
        if (req.method === "GET") {
          const row = getDraft(db, id);
          return row ? json({ draft: row }) : json({ error: "not_found" }, 404);
        }
        if (req.method === "DELETE") {
          return deleteDraft(db, id) ? json({ ok: true }) : json({ error: "not_found" }, 404);
        }
      }

      return json({ error: "not_found" }, 404);
    },
    // Bun answers an uncaught throw with an HTML error page, which a page calling res.json()
    // reports as a JSON parse error instead of the failure that happened. Everything this server
    // sends to the page is JSON, including a crash, so a stale or broken call always reads.
    error(err) {
      return json({ ok: false, error: "internal_error", detail: String((err as Error)?.message ?? err) }, 500);
    },
  });

  return {
    server,
    db,
    lanes,
    /** For tests and for anything in-process that needs to call the API. */
    sessionToken: SESSION_TOKEN,
    close: () => {
      server.stop(true);
      db.close();
    },
  };
}

/** A draft cannot be saved until setup has produced an identity. */
function noIdentity() {
  return {
    ok: false,
    error: "no_identity",
    errors: [
      {
        where: "identity",
        message: "No identity yet — pair a signer first (or paste your npub in setup).",
      },
    ],
  };
}

async function readJson<T>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}

/** The feed the page asks for on every boot, remembered for as long as that is still true. */
const feedCache = createFeedCache(fetchFeed);

async function loadFeed(
  url = loadSettings().feedUrl,
  opts: { refresh?: boolean } = {},
): Promise<Feed | null> {
  if (!url) return null;
  return feedCache.get(url, opts);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

if (import.meta.main) {
  const app = createApp();
  console.log(`Rolling Papers on ${app.server.url}  (db: ${databasePath()})`);

  // One click: open it in a window that looks like an app, not a tab. Set
  // ROLLING_PAPERS_NO_BROWSER=1 for a headless box or a deliberate tab.
  if (env("NO_BROWSER") !== "1") openBrowser(app.server.url.origin);
}

function openBrowser(url: string): void {
  const attempts =
    process.platform === "win32"
      ? [["cmd", "/c", "start", "", "msedge", `--app=${url}`], ["cmd", "/c", "start", "", url]]
      : process.platform === "darwin"
        ? [["open", "-a", "Microsoft Edge", "--args", `--app=${url}`], ["open", url]]
        : [["xdg-open", url]];

  for (const cmd of attempts) {
    try {
      const proc = Bun.spawn({ cmd, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
      proc.unref?.();
      return;
    } catch {
      // try the next one
    }
  }
}

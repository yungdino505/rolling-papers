// First run: the fork, and labels that arrive instead of being typed.
//
// The first-run panel used to ask for a name in a blank box before there was an npub to base an
// answer on — so the only thing anyone could type was their nostr name, for a field that labels a
// key on this machine and never reaches a relay. Two things are checked here: that no PHASE of the
// flow can sign a kind 0 (the label is read, never published), and that the label a person sees is
// decided once, from their own profile, and never re-decided behind their back.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server";
import { lanes } from "../src/config";
import { identityFromPairing } from "../src/identity";
import { cleanLabel, lookupProfile, profileLookupNote, profileName, profileNameOf } from "../src/profile";
import { clearRelayCache } from "../src/relays";
import { pairingAccountName, signerPromptName } from "../src/pairing";
import { addIdentity, displayLabels, loadSettings, newIdentityId, offeredRole, resetSettingsCache, type Identity } from "../src/settings";
import type { AmyResult } from "../src/amyRunner";
import type { Runner } from "../src/publish";

/**
 * A runner that answers kind 0 from a table, and records every argv it was given. Nothing here
 * signs, so anything other than a fetch would be the bug this file exists to catch.
 */
function kindZero(profiles: Record<string, string | null>): { runner: Runner; calls: string[][] } {
  const calls: string[][] = [];
  const runner: Runner = async (opts): Promise<AmyResult> => {
    calls.push(opts.argv);
    if (opts.argv[0] === "fetch") {
      const author = opts.argv[opts.argv.indexOf("--author") + 1] ?? "";
      const content = profiles[author];
      if (content === null || content === undefined) {
        return { code: 0, stdout: "", stderr: "", json: { queried_relays: [], count: 0, events: [] } };
      }
      return {
        code: 0,
        stdout: "",
        stderr: "",
        json: { count: 1, events: [{ kind: 0, content, tags: [] }] },
      };
    }
    return { code: 0, stdout: "", stderr: "", json: null };
  };
  return { runner, calls };
}

const ALICE = "npub1alice";
const SHOW = "npub1showkey";

describe("a label read from a kind 0 profile", () => {
  test("display_name wins, then name, and either one is a whole label on its own", () => {
    expect(profileNameOf({ content: JSON.stringify({ display_name: "Alice", name: "alice" }) })).toBe("Alice");
    expect(profileNameOf({ content: JSON.stringify({ name: "alice" }) })).toBe("alice");
  });

  // NIP-01 puts the profile in `content`; a client that mirrors it into tags is covered because it
  // costs two lines, not because anything answers that way today.
  test("tags are only the fallback — an empty content is not the same as an empty profile", () => {
    expect(profileNameOf({ content: "", tags: [["name", "from-tags"]] })).toBe("from-tags");
    expect(profileNameOf({ content: JSON.stringify({ name: "from-content" }), tags: [["name", "from-tags"]] })).toBe(
      "from-content",
    );
  });

  test("no event, no count, and malformed content all mean no label, not an error", () => {
    expect(profileNameOf(undefined)).toBeNull();
    expect(profileNameOf({ content: "{not json" })).toBeNull();
    expect(profileNameOf({ content: JSON.stringify({ about: "no name here" }) })).toBeNull();
    expect(profileNameOf({ content: JSON.stringify(["array", "not", "object"]) })).toBeNull();
    expect(profileNameOf({ content: JSON.stringify({ name: "   " }) })).toBeNull();
  });

  test("a name from a relay is one line, and short enough to sit in a button", () => {
    expect(cleanLabel("  two\nlines\tand  spaces ")).toBe("two lines and spaces");
    expect(cleanLabel("x".repeat(200))!.length).toBe(60);
  });

  test("a key that deliberately carries no role is stored without one", async () => {
    const { runner } = kindZero({ [ALICE]: JSON.stringify({ name: "Alice" }) });
    const identity = await identityFromPairing({ npub: ALICE, account: "a", existing: [], role: null, runner });
    expect(identity.role).toBeUndefined();
    expect("role" in identity).toBe(false);
  });

  test("a runner that is missing, offline or failing answers null rather than throwing", async () => {
    const throwing: Runner = async () => {
      throw new Error("amy is not installed");
    };
    expect(await profileName(ALICE, throwing)).toBeNull();
    const failed: Runner = async () => ({ code: 1, stdout: "", stderr: '{"error":"timeout"}', json: { error: "timeout" } });
    expect(await profileName(ALICE, failed)).toBeNull();
    const empty: Runner = async () => ({ code: 0, stdout: "", stderr: "", json: { count: 0, events: [] } });
    expect(await profileName(ALICE, empty)).toBeNull();
  });

  test("the lookup is a read: a fetch of kind 0, and nothing else", async () => {
    const { runner, calls } = kindZero({ [ALICE]: JSON.stringify({ name: "Alice" }) });
    expect(await profileName(ALICE, runner)).toBe("Alice");
    expect(calls).toEqual([["fetch", "--kind", "0", "--author", ALICE, "--limit", "1", "--timeout", "5"]]);
  });
});

describe("the identity a finished pairing becomes", () => {
  test("its label is the publisher's own name, and the first key publishes everything", async () => {
    const { runner } = kindZero({ [ALICE]: JSON.stringify({ display_name: "Alice", name: "alice" }) });
    const identity = await identityFromPairing({ npub: ALICE, account: "acct", existing: [], runner });
    expect(identity).toEqual({ id: "alice", name: "Alice", npub: ALICE, account: "acct", role: "both" });
  });

  test("a key with no profile at all is \"My account\", which is a label and not an error", async () => {
    const { runner, calls } = kindZero({});
    const identity = await identityFromPairing({ npub: ALICE, account: "acct", existing: [], runner });
    expect(identity.name).toBe("My account");
    // And it stays a read: the profile lookup is the only thing this sent.
    expect(calls.every((argv) => argv[0] === "fetch")).toBe(true);
  });

  test("the second key on an install defaults to the show's, and an explicit role wins", async () => {
    const { runner } = kindZero({ [SHOW]: JSON.stringify({ name: "Hot Wax" }) });
    const first: Identity = { id: "host", name: "Alice", npub: ALICE, account: "a", role: "host" };
    const asSecond = await identityFromPairing({ npub: SHOW, account: "b", existing: [first], runner });
    expect(asSecond.role).toBe("show");

    // Someone who paired the show key first flips the toggle, and that answer is kept as given.
    const asHost = await identityFromPairing({ npub: SHOW, account: "b", existing: [first], role: "host", runner });
    expect(asHost.role).toBe("host");
  });

  // The defect the profile default would have built in: `newIdentityId` slugs the label, and two
  // keys with no profile both slug to `my-account`. One id for two keys is a draft that cannot say
  // which of them it was written for, and a rename that renames the wrong one.
  test("two keys with no profile get two different ids", async () => {
    const { runner } = kindZero({});
    const one = await identityFromPairing({ npub: ALICE, account: "a", existing: [], runner });
    const two = await identityFromPairing({ npub: SHOW, account: "b", existing: [one], runner });
    expect(one.name).toBe("My account");
    expect(two.name).toBe("My account");
    expect(one.id).not.toBe(two.id);
    expect(one.id).toBe("my-account");
    expect(two.id.startsWith("my-account-")).toBe(true);
  });

  test("an id that is free stays the plain slug, so a config keeps the ids it already has", () => {
    expect(newIdentityId("Hot Wax", SHOW, [])).toBe("hot-wax");
    expect(newIdentityId("Hot Wax", SHOW, [{ id: "hot-wax", name: "Other", npub: ALICE, account: "a" }])).not.toBe(
      "hot-wax",
    );
  });
});

describe("two keys with one name in the switch", () => {
  const host: Identity = { id: "h", name: "Logues", npub: ALICE, account: "a", role: "host" };
  const show: Identity = { id: "s", name: "Logues", npub: SHOW, account: "b", role: "show" };

  test("a name that nobody else has is printed as it is", () => {
    expect(displayLabels([host]).get("h")).toBe("Logues");
  });

  test("a collision is told apart by the role, and the stored label stays unsuffixed", () => {
    const labels = displayLabels([host, show]);
    expect(labels.get("h")).toBe("Logues (host)");
    expect(labels.get("s")).toBe("Logues (show)");
    expect(host.name).toBe("Logues");
    expect(show.name).toBe("Logues");
  });

  // A rename is the fix the app offers for a bad label, so it has to clear the suffix it caused.
  test("renaming one takes the suffix off the other", () => {
    const labels = displayLabels([{ ...host, name: "Alice" }, show]);
    expect(labels.get("h")).toBe("Alice");
    expect(labels.get("s")).toBe("Logues");
  });

  test("a config from before roles has no word to tell them apart, so the key does it", () => {
    const { role: _a, ...hostless } = host;
    const { role: _b, ...showless } = show;
    const labels = displayLabels([hostless, showless]);
    expect(labels.get("h")).toContain(ALICE.slice(0, 9));
    expect(labels.get("s")).toContain(SHOW.slice(0, 9));
    expect(labels.get("h")).not.toBe(labels.get("s"));
  });
});

describe("the signer's approval prompt", () => {
  // The one thing kind 0 cannot supply: this line is composed before the scan, so before there is
  // an npub to read a profile from. It is the only place the role has to appear.
  test("names the role, so two connections in a signer's list can be told apart later", () => {
    expect(signerPromptName(pairingAccountName("show"))).toBe("Rolling Papers · Show key");
    expect(signerPromptName(pairingAccountName("host"))).toBe("Rolling Papers · Host key");
  });

  test("a one-key install is not told about a role it does not have", () => {
    expect(pairingAccountName("both")).toBe("Rolling Papers");
    expect(signerPromptName(pairingAccountName("both"))).toBe("Rolling Papers");
    expect(pairingAccountName(undefined)).toBe("Rolling Papers");
  });
});

describe("no kind 0 is ever signed", () => {
  test("no lane publishes one, so the perms request cannot ask for a signature on it", () => {
    const kinds = [...new Set(lanes.flatMap((lane) => lane.events.map((event) => event.kind)))];
    expect(kinds).not.toContain(0);
    expect(kinds.every((kind) => kind > 0)).toBe(true);
  });

  test("the label path only ever fetches, whatever the profile says", async () => {
    const { runner, calls } = kindZero({ [ALICE]: JSON.stringify({ name: "Alice", display_name: "Alice" }) });
    const identity = await identityFromPairing({ npub: ALICE, account: "acct", existing: [], runner });
    expect(identity.name).toBe("Alice");
    expect(calls.length).toBeGreaterThan(0);
    for (const argv of calls) {
      expect(argv[0]).toBe("fetch");
      expect(argv.some((word) => /sign|publish|event/.test(word))).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The page and the routes it talks to.

let app: ReturnType<typeof createApp>;
let base = "";
const dir = mkdtempSync(join(tmpdir(), "rp-firstrun-"));

beforeAll(() => {
  // Never the machine's real config: a route that forgets an identity once wrote an empty list
  // into a live one.
  process.env.ROLLING_PAPERS_DATA_DIR = dir;
  resetSettingsCache();
  app = createApp({ dbPath: join(dir, "test.db"), port: 0, identities: [], runner: kindZero({}).runner });
  base = app.server.url.origin;
});

afterAll(() => {
  app.close();
  rmSync(dir, { recursive: true, force: true });
});

function write(body: unknown, path: string) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-rolling-papers-token": app.sessionToken },
    body: JSON.stringify(body),
  });
}

describe("the first-run panel", () => {
  test("has no box to type a name into, and no way left to send one", async () => {
    const html = await (await fetch(`${base}/`)).text();
    expect(html).not.toContain("setup-name");
    expect(html).not.toContain("/api/setup/name");
    const res = await write({ name: "typed" }, "/api/setup/name");
    expect(res.status).toBe(404);
  });

  test("asks about the feed as a fork, with neither answer preselected", async () => {
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain('id="setup-feed-yes"');
    expect(html).toContain('id="setup-feed-skip"');
    expect(html).toContain('name="setup-podcast"');
    // "Not yet" is the existing skip button, now one half of the fork: a radio, not a click.
    expect(html).toMatch(/name="setup-podcast" id="setup-feed-skip"/);
    expect(html).toMatch(/id="setup-feed-yes"(?![^>]*checked)/);
    expect(html).toMatch(/id="setup-feed-skip"(?![^>]*checked)/);
  });

  test("asks who publishes, and preselects the one-key answer", async () => {
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toMatch(/id="setup-role-one" checked/);
    expect(html).toMatch(/id="setup-role-two"(?![^>]*checked)/);
    expect(html).toContain("One key for both");
    expect(html).toContain("A host key and a show key");
  });

  test("asks the podcast question in his words, and keeps the answer he liked", async () => {
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain("Do you have a podcast?");
    expect(html).toContain("Not yet");
  });

  // The first pairing of a two-key install is the only one with a real choice, and the choice has
  // to be on screen before the scan: the role is carried in the offer amy makes, so it cannot be
  // answered once the code exists. It lives in its own step with its own button.
  test("offers the first key's role as a chooser, host first", async () => {
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toMatch(/id="pair-role-host" checked/);
    expect(html).toMatch(/id="pair-role-show"(?![^>]*checked)/);
    // Revealed when there is a choice to make, never on a bare page load.
    expect(html).toMatch(/id="pair-role-step"[^>]*hidden/);
    expect(html).toMatch(/id="pair-role-choice"[^>]*hidden/);
    expect(html).toContain("This is the host key");
    expect(html).toContain("This is the show's key");
    expect(html).toContain('id="pair-go"');
  });

  // The panel asks the signer nothing on the person's behalf, and shows nothing but its status
  // until amy has printed an offer. The pre-approve row was a checkbox the app had no business
  // offering: whether a signer stops prompting is the signer's decision.
  test("no pre-approve checkbox, and no offer controls before there is an offer", async () => {
    const html = await (await fetch(`${base}/`)).text();
    expect(html).not.toContain("pair-trust");
    expect(html).not.toContain("pre-approve");
    expect(html).toMatch(/id="pair-offer"[^>]*hidden/);
  });

  // The QR is an image fetched after the offer arrives, so unhiding the offer with it paints an
  // empty white square for the frame before the image exists. The panel waits for the image
  // instead, and each handler ignores answers meant for an older offer.
  test("the pairing offer stays hidden until its QR image has loaded", async () => {
    const html = await (await fetch(`${base}/`)).text();
    const waiting = html.slice(html.indexOf('if (state.status === "waiting")'));
    const branch = waiting.slice(0, waiting.indexOf("if (pairTimer)"));
    expect(branch).toContain("qr.dataset.uri !== state.uri");
    expect(branch).not.toMatch(/pair-offer"\)\.hidden\s*=\s*false/);

    const block = html.slice(html.indexOf("function drawPairQr"), html.indexOf("async function pollPairing"));
    const load = block.indexOf("img.onload");
    const fail = block.indexOf("img.onerror");
    const src = block.indexOf("img.src =");
    expect(load).toBeGreaterThan(-1);
    expect(fail).toBeGreaterThan(load);
    expect(src).toBeGreaterThan(fail);

    // Nothing white before the image loads; the backing arrives with the unhide.
    const beforeLoad = block.slice(0, load);
    expect(beforeLoad).not.toContain("#fff");
    expect(beforeLoad).not.toContain('padding = "8px"');
    const onload = block.slice(load, fail);
    expect(onload).toMatch(/if \(qr\.dataset\.uri !== uri\) return;/);
    expect(onload).toMatch(/background = "#fff"/);
    expect(onload).toMatch(/padding = "8px"/);
    expect(onload).toMatch(/pair-offer"\)\.hidden = false/);
  });

  test("a failed QR image shows a plain line with a retry and no white box, keeping the offer keyed", async () => {
    const html = await (await fetch(`${base}/`)).text();
    const block = html.slice(html.indexOf("function drawPairQr"), html.indexOf("async function pollPairing"));
    const onerror = block.slice(block.indexOf("img.onerror"), block.indexOf("img.src ="));
    expect(onerror).toMatch(/if \(qr\.dataset\.uri !== uri\) return;/);
    expect(onerror).toMatch(/background = "transparent"/);
    expect(onerror).toContain("Try again");
    expect(onerror).not.toContain("#fff");
    // The offer stays recorded through a failure: deleting it here would make every poll redraw
    // and wipe the retry line.
    expect(onerror).not.toContain("delete qr.dataset.uri");
  });

  test("an offer that goes away clears what was drawn", async () => {
    const html = await (await fetch(`${base}/`)).text();
    const noUri = html.slice(html.indexOf("if (!state.uri) {"));
    expect(noUri.slice(0, 350)).toContain("delete qr.dataset.uri");
    const paired = html.slice(html.indexOf('state.status === "paired"'));
    expect(paired.slice(0, 2000)).toContain("delete qr.dataset.uri");
    const failed = html.slice(html.indexOf('state.status === "failed"'));
    expect(failed.slice(0, 500)).toContain("delete qr.dataset.uri");
  });

  test("the post-pairing line names the key and points at the bar at the top", async () => {
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain("Paired “");
    expect(html).toContain("The switch is in the bar at the top.");
    // The name comes from the list that was just refreshed, not from the pairing state.
    expect(html).toContain("identities.find((i) => i.npub === state.npub)");
    expect(html).not.toContain("the identity switch is below");
    // Past tense about an event: it says what was paired, not what is selected now.
    expect(html).not.toContain("Paired as “");
  });

  // A confirmation outliving the moment it describes reads as a claim about the selection. The
  // switch is the one signal that the person has moved on.
  test("the confirmation goes when another key is selected", async () => {
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain("function clearStatus()");
    expect(html).toMatch(/selectedIdentity = identity;[\s\S]{0,400}?clearStatus\(\);/);
  });

  // The setup panel used to name the first key forever, which on a two-key install is a claim the
  // bar contradicts the moment anything else is selected.
  test("the setup panel names a single key, and says the bar picks when there are two", async () => {
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain("Two signing keys are paired — the switch in the bar picks which one publishes.");
    expect(html).toMatch(/identities\.length > 1/);
  });

  test("says nothing about a first key being signed up twice, because the fork does not scan twice", async () => {
    const html = await (await fetch(`${base}/`)).text();
    // One pair control in the wizard; the second key is paired from the bar.
    expect(html.match(/id="setup-pair"/g)?.length).toBe(1);
  });

  // A search that ended in a chosen feed is over. Left open, the box and its term sit under a feed
  // box that is already filled, and the term is about a show that has just been found.
  test("a feed picked from the search closes it, and a feed that failed does not", async () => {
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain("function closeFeedSearch()");
    expect(html).toMatch(/if \(chosen\.ok\) \{\s*closeFeedSearch\(\);/);
    // Nothing else may close it: the failure path is where someone tries the next hit.
    expect(html.match(/closeFeedSearch\(\)/g)?.length).toBe(2);
  });
});

describe("the event cards on the page", () => {
  test("start collapsed, keep the head visible, and remember open state in a Set", async () => {
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain("const openCards = new Set();");
    const render = html.slice(html.indexOf("function renderEvents"), html.indexOf("function syncEpisodeBlock"));
    expect(render).toContain("const opened = openCards.has(spec.id);");
    expect(render).toContain("body.hidden = !opened;");
    // The include box, label and kind stay in the head.
    expect(render).toMatch(
      /head\.append\(include, headLabel, el\("span", \{ className: "kind" \}, "kind " \+ spec\.kind\)\);/,
    );
    // Clicking the head toggles; the checkbox and its label do not double as a fold click.
    expect(render).toMatch(/head\.addEventListener\("click", \(event\) => \{[\s\S]{0,300}?toggleCard\(\);/);
    expect(render).toContain('if (event.target.closest("input, label")) return;');
    expect(render).toContain("if (openCards.has(spec.id)) openCards.delete(spec.id);");
    expect(render).toContain("else openCards.add(spec.id);");
    // Everything the card used to show lives inside the collapsible body: a hidden field is the risk.
    expect(render).toContain('body.appendChild(el("p", { className: "event-desc" }, spec.description));');
    expect(render).toContain("body.appendChild(switches);");
    expect(render).toContain("body.appendChild(wrap);");
    expect(render).toContain("body.appendChild(preview);");
    expect(render).not.toContain("card.appendChild(switches)");
    expect(render).not.toContain("card.appendChild(preview)");
    expect(render).not.toContain("card.appendChild(wrap)");
    // A fresh lane starts collapsed.
    const fresh = html.slice(html.indexOf("async function loadLane"), html.indexOf("async function feedFromServer"));
    expect(fresh).toContain("openCards.clear();");
  });

  test("enabling a card that is off expands it, and no default value changes", async () => {
    const html = await (await fetch(`${base}/`)).text();
    const render = html.slice(html.indexOf("function renderEvents"), html.indexOf("function syncEpisodeBlock"));
    const change = render.slice(
      render.indexOf('include.addEventListener("change"'),
      render.indexOf("const headLabel"),
    );
    expect(change).toContain("state.enabled = include.checked;");
    expect(change).toMatch(/if \(state\.enabled\) openCards\.add\(spec\.id\);/);
    // This pass changes what is shown, never what is sent.
    expect(html).toContain("enabled: spec.defaultOn,");
    expect(html).toContain("attach: spec.attachDefault,");
    expect(html).toContain("reference: spec.reference?.defaultOn ?? false,");
    expect(html).toContain("toggles: Object.fromEntries((spec.toggles ?? []).map((t) => [t.id, t.defaultOn])),");
  });

  test("the collapsed head names every switch that is on", async () => {
    const html = await (await fetch(`${base}/`)).text();
    const render = html.slice(html.indexOf("function renderEvents"), html.indexOf("function syncEpisodeBlock"));
    const summary = render.slice(render.indexOf("const onSwitches"), render.indexOf("const toggleCard"));
    expect(summary).toContain('spec.tags.some((t) => t.episode) && state.attach');
    expect(summary).toContain('onSwitches.push("attached to the show")');
    expect(summary).toContain("onSwitches.push(toggleSpec.label)");
    expect(summary).toContain("onSwitches.push(spec.reference.label)");
    expect(summary).toContain('head.appendChild(el("span", { className: "event-summary" }');
  });

  test("a switch that changes redraws the head so the summary cannot go stale", async () => {
    const html = await (await fetch(`${base}/`)).text();
    const render = html.slice(html.indexOf("function renderEvents"), html.indexOf("function syncEpisodeBlock"));
    const toggle = render.slice(render.indexOf("for (const toggleSpec of spec.toggles"), render.indexOf("if (spec.reference) {"));
    expect(toggle).toMatch(
      /state\.toggles\[toggleSpec\.id\] = input\.checked;[\s\S]{0,120}?renderEvents\(\);[\s\S]{0,80}?renderPreviewSoon\(\);/,
    );
    const reference = render.slice(render.indexOf("if (spec.reference) {"), render.indexOf("body.appendChild(switches);"));
    expect(reference).toMatch(
      /state\.reference = ref\.checked;[\s\S]{0,120}?renderEvents\(\);[\s\S]{0,80}?renderPreviewSoon\(\);/,
    );
  });

  test("the credit line sits below the Published table, at the foot of the page", async () => {
    const html = await (await fetch(`${base}/`)).text();
    const published = html.indexOf('<tbody id="published"></tbody>');
    const made = html.indexOf('id="made-with-row"');
    const advanced = html.indexOf('id="advanced"');
    expect(published).toBeGreaterThan(-1);
    expect(made).toBeGreaterThan(published);
    expect(made).toBeLessThan(advanced);
    // Its comment travels with it, and the button itself is untouched.
    const comment = html.indexOf("The only switch that is about the app rather than about the post.");
    expect(comment).toBeGreaterThan(published);
    expect(comment).toBeLessThan(made);
    expect(html).toContain('id="made-with"');
    expect(html).toContain('aria-pressed="false"');
  });

  test("a held retry pairing fetch leaves no empty 240px slot", async () => {
    const html = await (await fetch(`${base}/`)).text();
    const block = html.slice(html.indexOf("function drawPairQr"), html.indexOf("async function pollPairing"));
    const load = block.indexOf("img.onload");
    expect(block.slice(0, load)).toContain("img.hidden = true;");
    const onload = block.slice(load, block.indexOf("img.onerror"));
    expect(onload).toContain("img.hidden = false;");
  });
});

describe("the feed answer round-trips", () => {
  test("skipping it is saved, and taking it back puts the question back", async () => {
    const skipped = await write({ skip: true }, "/api/setup/feed");
    expect((await skipped.json()).skipped).toBe(true);
    let state = await (await fetch(`${base}/api/setup`)).json();
    expect(state.feedSkipped).toBe(true);
    expect(state.hasFeed).toBe(true); // an answer, not a missing one

    const resumed = await write({ skip: false }, "/api/setup/feed");
    expect((await resumed.json()).skipped).toBe(false);
    state = await (await fetch(`${base}/api/setup`)).json();
    expect(state.feedSkipped).toBe(false);
    expect(state.hasFeed).toBe(false);
  });
});

describe("what the next pairing is for", () => {
  const host: Identity = { id: "h", name: "A", npub: ALICE, account: "a", role: "host" };
  const show: Identity = { id: "s", name: "B", npub: SHOW, account: "b", role: "show" };
  const both: Identity = { id: "b", name: "A", npub: ALICE, account: "a", role: "both" };
  const unmarked: Identity = { id: "u", name: "A", npub: ALICE, account: "a" };

  // The cases are the whole rule: with one role taken there is exactly one left, so the page can
  // state it instead of asking a question with one answer.
  test("nothing paired, one key: both, and nothing to choose", () => {
    expect(offeredRole([], false)).toEqual({ kind: "role", role: "both", choosable: false });
  });

  test("nothing paired, two keys: the pick, and host unless they said otherwise", () => {
    expect(offeredRole([], true)).toEqual({ kind: "role", role: "host", choosable: true });
    expect(offeredRole([], true, "show")).toEqual({ kind: "role", role: "show", choosable: true });
  });

  test("the host is paired, so the one left is the show's — and the mirror of it", () => {
    expect(offeredRole([host], true)).toEqual({ kind: "role", role: "show", choosable: false });
    expect(offeredRole([show], true)).toEqual({ kind: "role", role: "host", choosable: false });
  });

  // A one-key install that later decides to add a second key. `both` is not a role that survives
  // that, and `addIdentity` is what turns it into the host's in the same write.
  test("a `both` key and a second one arriving: the new key is the show's", () => {
    expect(offeredRole([both], true)).toEqual({ kind: "role", role: "show", choosable: false });
  });

  // The one every install that exists today walks: one key, no role, from a build before roles.
  // Defaulting the new key to the show's would assert their existing key is the host; if it is the
  // show's, both land inverted and the wrong word ends up in their signer's connection list.
  test("one key from before roles: the new key's role is theirs to answer, not an assertion", () => {
    expect(offeredRole([unmarked], false)).toEqual({ kind: "role", role: "host", choosable: true });
    expect(offeredRole([unmarked], false, "show")).toEqual({ kind: "role", role: "show", choosable: true });
  });

  test("both roles taken: nothing left, so nothing to guess at", () => {
    expect(offeredRole([host, show], false)).toEqual({ kind: "none", why: "taken" });
    expect(offeredRole([host, show], true, "show")).toEqual({ kind: "none", why: "taken" });
  });

  // Reachable on any build before roles, by pressing "Pair another signer" twice. No mark says
  // which is which — and the pairing still goes ahead, unmarked, because that is how it worked.
  test("two keys from before roles: no role to give, and it is not a refusal", () => {
    const second: Identity = { id: "2", name: "B", npub: SHOW, account: "b" };
    expect(offeredRole([unmarked, second], false)).toEqual({ kind: "none", why: "unmarked" });
  });

  test("adding the second key takes `both` off the first, in the same write", () => {
    const added: Identity = { id: "s", name: "B", npub: SHOW, account: "b", role: "show" };
    const { list, reRoled } = addIdentity([both], added);
    expect(reRoled).toBe("host");
    expect(list.map((i) => i.role)).toEqual(["host", "show"]);
    // The stored label is untouched: only the role moved.
    expect(list[0]!.name).toBe("A");
  });

  // The unmarked pair, both ways round: whichever side the new key is, the old one takes the other.
  test("an unmarked first key takes the other side of whatever the new key is", () => {
    const addedShow: Identity = { id: "s", name: "B", npub: SHOW, account: "b", role: "show" };
    const addedHost: Identity = { id: "h", name: "B", npub: SHOW, account: "b", role: "host" };
    const asShow = addIdentity([unmarked], addedShow);
    expect(asShow.reRoled).toBe("host");
    expect(asShow.list.map((i) => i.role)).toEqual(["host", "show"]);

    const asHost = addIdentity([unmarked], addedHost);
    expect(asHost.reRoled).toBe("show");
    expect(asHost.list.map((i) => i.role)).toEqual(["show", "host"]);
  });

  test("two unmarked keys stay unmarked: there is no second fact to place them with", () => {
    const added: Identity = { id: "2", name: "B", npub: SHOW, account: "b" };
    const { list, reRoled } = addIdentity([unmarked], added);
    expect(reRoled).toBeUndefined();
    expect(list.every((i) => i.role === undefined)).toBe(true);
  });

  test("a first key is not a claim, and neither is replacing a key that is already placed", () => {
    const added: Identity = { id: "s", name: "B", npub: SHOW, account: "b", role: "both" };
    expect(addIdentity([], added).reRoled).toBeUndefined();
    expect(addIdentity([host], { ...show }).reRoled).toBeUndefined();
  });
});

describe("the route refuses a role that is already taken", () => {
  test("two keys paired is a 409 before amy is asked for anything", async () => {
    const two: Identity[] = [
      { id: "h", name: "A", npub: ALICE, account: "a", role: "host" },
      { id: "s", name: "B", npub: SHOW, account: "b", role: "show" },
    ];
    const app2 = createApp({ dbPath: join(dir, "norole.db"), port: 0, identities: two, runner: kindZero({}).runner });
    try {
      const origin = app2.server.url.origin;
      const res = await fetch(`${origin}/api/pair`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-rolling-papers-token": app2.sessionToken },
        body: JSON.stringify({ account: "acct", role: "show", seconds: 1 }),
      });
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe("no_role_left");
      // And the page is told the same thing, so it can say it instead of offering a third key.
      expect((await (await fetch(`${origin}/api/identities`)).json()).pairing).toEqual({ kind: "none", why: "taken" });
    } finally {
      app2.close();
    }
  });
});

describe("an install with two keys", () => {
  const two: Identity[] = [
    { id: "h", name: "Logues", npub: ALICE, account: "a", role: "host" },
    { id: "s", name: "Logues", npub: SHOW, account: "b", role: "show" },
  ];

  test("ships a label per key, so the page never invents a suffix of its own", async () => {
    const app2 = createApp({ dbPath: join(dir, "two.db"), port: 0, identities: two, runner: kindZero({}).runner });
    try {
      const origin = app2.server.url.origin;
      const list = await (await fetch(`${origin}/api/identities`)).json();
      expect(list.identities.map((i: { label: string }) => i.label)).toEqual(["Logues (host)", "Logues (show)"]);
      expect(list.identities.map((i: { name: string }) => i.name)).toEqual(["Logues", "Logues"]);
      const setup = await (await fetch(`${origin}/api/setup`)).json();
      expect(setup.identities.map((i: { label: string }) => i.label)).toEqual(["Logues (host)", "Logues (show)"]);
    } finally {
      app2.close();
    }
  });

  test("a rename keeps the id and every published row, and clears the other key's suffix", async () => {
    const app2 = createApp({ dbPath: join(dir, "rename.db"), port: 0, identities: two, runner: kindZero({}).runner });
    try {
      const origin = app2.server.url.origin;
      const res = await fetch(`${origin}/api/identities/h/name`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-rolling-papers-token": app2.sessionToken },
        body: JSON.stringify({ name: "Alice" }),
      });
      expect(res.status).toBe(200);
      expect((await res.json()).identity.id).toBe("h");

      const list = await (await fetch(`${origin}/api/identities`)).json();
      expect(list.identities.map((i: { id: string }) => i.id)).toEqual(["h", "s"]);
      expect(list.identities.map((i: { label: string }) => i.label)).toEqual(["Alice", "Logues"]);
    } finally {
      app2.close();
    }
  });

  test("the answer to \"two keys\" leaves one line saying the show key is still owed", async () => {
    const app2 = createApp({
      dbPath: join(dir, "hint.db"),
      port: 0,
      identities: [{ id: "h", name: "Alice", npub: ALICE, account: "a", role: "host" }],
      runner: kindZero({}).runner,
    });
    try {
      const origin = app2.server.url.origin;
      // What the page needs from here is the role that is left, and nothing else.
      const list = await (await fetch(`${origin}/api/identities`)).json();
      expect(list.identities[0].role).toBe("host");
      expect(list.pairing).toEqual({ kind: "role", role: "show", choosable: false });
      const html = await (await fetch(`${origin}/`)).text();
      expect(html).toContain('id="show-key-hint"');
      expect(html).toContain("key: not paired yet");
    } finally {
      app2.close();
    }
  });
});

describe("a config written before any of this", () => {
  test("loads with the labels it already had, and gets no role invented for it", () => {
    const older = mkdtempSync(join(tmpdir(), "rp-oldconfig-"));
    try {
      process.env.ROLLING_PAPERS_DATA_DIR = older;
      writeFileSync(
        join(older, "config.json"),
        JSON.stringify({
          identities: [{ id: "k", name: "A key someone named", npub: "npub1fixture", account: "acct" }],
          relays: ["wss://relay.example/"],
        }),
        "utf8",
      );
      resetSettingsCache();
      const settings = loadSettings();
      expect(settings.identities[0]!.name).toBe("A key someone named");
      expect(settings.identities[0]!.role).toBeUndefined();
      // No identityName is invented either: the field is gone, and a stale one is simply dropped
      // the next time anything writes the file.
      expect("identityName" in settings).toBe(false);
      expect(displayLabels(settings.identities).get("k")).toBe("A key someone named");
    } finally {
      process.env.ROLLING_PAPERS_DATA_DIR = dir;
      resetSettingsCache();
      rmSync(older, { recursive: true, force: true });
    }
  });
});

describe("a lookup that fails says why", () => {
  test("a profile lookup carries whether it timed out, was unavailable, errored or found nothing", async () => {
    const timeout: Runner = async () => ({ code: 124, stdout: "", stderr: "", json: { error: "timeout" } });
    const error: Runner = async () => ({ code: 1, stdout: "", stderr: "", json: { error: "boom" } });
    const missing: Runner = async () => {
      throw new Error("amy is not installed");
    };
    const empty: Runner = async () => ({ code: 0, stdout: "", stderr: "", json: { count: 0, events: [] } });
    expect(await lookupProfile(ALICE, timeout)).toEqual({ name: null, reason: "timeout" });
    expect(await lookupProfile(ALICE, error)).toEqual({ name: null, reason: "unreachable" });
    expect(await lookupProfile(ALICE, missing)).toEqual({ name: null, reason: "no-amy" });
    expect(await lookupProfile(ALICE, empty)).toEqual({ name: null, reason: "no-profile" });

    const { runner } = kindZero({ [ALICE]: JSON.stringify({ name: "Alice" }) });
    expect(await lookupProfile(ALICE, runner)).toEqual({ name: "Alice" });
  });

  test("a label that fell back keeps the reason on the identity, and says it in a sentence", async () => {
    const timeout: Runner = async () => ({ code: 124, stdout: "", stderr: "", json: { error: "timeout" } });
    const identity = await identityFromPairing({ npub: ALICE, account: "acct", existing: [], runner: timeout });
    expect(identity.name).toBe("My account");
    expect(identity.profileLookup).toBe("timeout");
    expect(profileLookupNote("timeout")).toContain("profile could not be read");
    expect(profileLookupNote("no-profile")).not.toContain("could not be read");
    for (const reason of ["no-amy", "timeout", "unreachable"] as const) {
      expect(profileLookupNote(reason)).toMatch(/profile could not be read/);
    }
  });

  test("a profile that was read carries no reason", async () => {
    const { runner } = kindZero({ [ALICE]: JSON.stringify({ name: "Alice" }) });
    const identity = await identityFromPairing({ npub: ALICE, account: "acct", existing: [], runner });
    expect(identity.profileLookup).toBeUndefined();
  });

  test("/api/identities and /api/setup hand the label reason and the relay reason to the page", async () => {
    const timeoutOnRelays: Runner = async (opts) => {
      if (opts.argv[0] === "fetch") return { code: 124, stdout: "", stderr: "", json: { error: "timeout" } };
      return { code: 0, stdout: "", stderr: "", json: null };
    };
    const app3 = createApp({
      dbPath: join(dir, "reasons.db"),
      port: 0,
      runner: timeoutOnRelays,
      identities: [
        { id: "k", name: "My account", npub: ALICE, account: "a", profileLookup: "timeout" },
      ],
    });
    try {
      clearRelayCache();
      const origin = app3.server.url.origin;
      const list = await (await fetch(`${origin}/api/identities`)).json();
      const item = list.identities[0];
      expect(item.labelNote).toContain("profile could not be read");
      expect(item.relaysFromPubkey).toBe(false);
      expect(item.relaysReason).toBe("timeout");
      expect(item.relays).toEqual(["wss://relay.primal.net/", "wss://relay.damus.io/"]);

      const setup = await (await fetch(`${origin}/api/setup`)).json();
      expect(setup.identities[0].labelNote).toContain("profile could not be read");

      const html = await (await fetch(`${origin}/`)).text();
      expect(html).toContain("identity.labelNote");
      expect(html).toContain("could not read your relay list");
      expect(html).toContain("instead");
      expect(html).not.toContain("fallback (no NIP-65 list found)");
      expect(html).toContain("function relayNames");
    } finally {
      app3.close();
    }
  });
});

describe("the fallback relay pair", () => {
  test("is primal and damus, not the relay that opened no socket during the launch", () => {
    const fresh = mkdtempSync(join(tmpdir(), "rp-relays-default-"));
    const prior = process.env.ROLLING_PAPERS_RELAYS;
    delete process.env.ROLLING_PAPERS_RELAYS;
    try {
      process.env.ROLLING_PAPERS_DATA_DIR = fresh;
      resetSettingsCache();
      const settings = loadSettings();
      expect(settings.relays).toEqual(["wss://relay.primal.net/", "wss://relay.damus.io/"]);
      expect(settings.relays).not.toContain("wss://nos.lol/");
    } finally {
      if (prior === undefined) delete process.env.ROLLING_PAPERS_RELAYS;
      else process.env.ROLLING_PAPERS_RELAYS = prior;
      process.env.ROLLING_PAPERS_DATA_DIR = dir;
      resetSettingsCache();
      rmSync(fresh, { recursive: true, force: true });
    }
  });
});

describe("field hints on the event cards", () => {
  test("each field's hint is rendered behind the same ? tip a switch uses", async () => {
    const html = await (await fetch(`${base}/`)).text();
    const start = html.indexOf("for (const field of spec.fields)");
    expect(start).toBeGreaterThan(-1);
    const loop = html.slice(start, html.indexOf("const preview = el(\"div\", { className: \"preview\"", start));
    expect(loop).toContain("field.hint");
    expect(loop).toContain('el("span", { className: "tip", title: field.hint, tabIndex: 0 }, "?")');
    expect(loop).toContain("aria-label");
  });
});

describe("a page from an older run says so instead of throwing a parse error", () => {
  test("non-JSON answers show an 'app restarted, reload' line, and no API answer is parsed blind", async () => {
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain("function readJson(res)");
    expect(html).toContain("The app restarted or sent an unexpected answer — reload this page.");
    expect(html).not.toMatch(/await res\.json\(\)/);
    expect(html).not.toContain("amy is not installed");
  });
});

describe("where the profile lookup asks, and what a degraded answer means", () => {
  test("the configured relay set goes out as --relay", async () => {
    const { runner, calls } = kindZero({ [ALICE]: JSON.stringify({ name: "Alice" }) });
    expect(await profileName(ALICE, runner, { relays: ["wss://relay.primal.net/"] })).toBe("Alice");
    expect(calls).toEqual([
      ["fetch", "--kind", "0", "--author", ALICE, "--limit", "1", "--timeout", "5", "--relay", "wss://relay.primal.net/"],
    ]);
  });

  test("no kind 0 from relays that all timed out is a timeout, not a key with no name", async () => {
    const { name, reason } = await lookupProfile(ALICE, async () => ({
      code: 0,
      stdout: "",
      stderr: "",
      json: {
        count: 0,
        events: [],
        relay_errors: { "wss://nos.lol/": { reason: "timeout", message: "no EOSE within --timeout" } },
      },
    }));
    expect(name).toBeNull();
    expect(reason).toBe("timeout");
  });

  test("a name that arrived despite another relay's failure is still the label", async () => {
    const { name, reason } = await lookupProfile(ALICE, async () => ({
      code: 0,
      stdout: "",
      stderr: "",
      json: {
        count: 1,
        events: [{ content: JSON.stringify({ name: "Alice" }) }],
        relay_errors: { "wss://nos.lol/": { reason: "timeout", message: "no EOSE within --timeout" } },
      },
    }));
    expect(name).toBe("Alice");
    expect(reason).toBeUndefined();
  });

  test("a clean empty answer is still no-profile rather than a failure", async () => {
    const { name, reason } = await lookupProfile(ALICE, async () => ({
      code: 0,
      stdout: "",
      stderr: "",
      json: { count: 0, events: [] },
    }));
    expect(name).toBeNull();
    expect(reason).toBe("no-profile");
  });
});

// Pairing a signer (NIP-46) from inside the app.
//
// `amy login --nostrconnect` prints a `nostrconnect://` offer and waits for a signer to answer.
// That offer is what becomes a QR code: scan it in any NIP-46 signer (Amber, Clave, nsec.app),
// approve, and amy persists a bunker
// account — no private key on this machine, which is decision 6 of the handoff.
//
// One pairing at a time, held in memory. The process is ours to kill: if the user closes the
// panel or the offer expires, nothing should keep waiting.

import QRCode from "qrcode";
import { buildCommand, cpuTrap, CPU_ADVICE, runAmy, type AmyResult } from "./amyRunner";
import type { IdentityRole } from "./settings";

export interface PairState {
  status: "idle" | "waiting" | "paired" | "failed";
  account: string;
  /** The offer to encode as a QR, once amy has printed it. */
  uri?: string;
  npub?: string;
  /**
   * What the key being paired here is for. It rides the pairing rather than a config field: the
   * fork is answered before the npub exists, and a value parked in settings for a pairing that
   * never completes is a stale answer waiting to be applied to the next one. Null is a deliberate
   * "no role": two keys from before roles, where nothing says which is which.
   */
  role?: IdentityRole | null;
  error?: string;
  startedAt?: number;
  expiresAt?: number;
}

interface Running {
  proc: ReturnType<typeof Bun.spawn>;
  state: PairState;
}

let running: Running | null = null;

export function pairingState(): PairState {
  if (!running) return { status: "idle", account: "" };
  return withExpiry(running.state);
}

/**
 * A waiting offer that has outlived its window is not waiting for anything. amy normally exits
 * when the offer expires, but if it hangs the state stays "waiting" in memory — and the compose
 * screen reopens the panel on every load while a pairing is live, which resurrects a QR nobody
 * can scan. Anything reading the state through here sees the truth instead.
 */
export function withExpiry(state: PairState, now = Date.now()): PairState {
  if (state.status !== "waiting" || !state.expiresAt || now <= state.expiresAt) return state;
  state.status = "failed";
  state.error = "the signer did not answer in time — start pairing again";
  state.uri = undefined;
  return state;
}

export interface StartOptions {
  account: string;
  /** The label that goes in the signer's prompt. See `pairingAccountName` for how it is chosen. */
  name: string;
  /** What this key is for. Only the two-key case puts a word in the prompt. */
  role?: IdentityRole | null;
  /** How long to wait for a signer before giving up. */
  seconds?: number;
}

/**
 * amy refuses `login` when the account already exists ("use a fresh --data-dir or delete it
 * first"), which is what a half-finished earlier attempt leaves behind. Pick a name that is
 * actually free instead of failing at the last moment.
 */
async function pickFreeAccount(desired: string, runner = runAmy): Promise<string> {
  try {
    const res = await runner({ argv: ["status"] });
    const accounts =
      (res.json as { accounts?: Array<{ name: string; npub?: string | null }> } | null)?.accounts ?? [];
    const taken = new Set(accounts.map((a) => a.name));
    // An account left behind by an attempt that never reached an identity is free: amy refuses
    // `login` only when an identity *exists*. Prefer those, but only among the names this caller
    // would have made itself, so a retry tidies up after the last one instead of adding
    // default-3 to an ~/.amy that already has default, default-2 … without ever touching an
    // account some other tool owns.
    const mine = accounts.filter((a) => a.name === desired || a.name.startsWith(`${desired}-`));
    const empty = mine.find((a) => !a.npub);
    if (empty) return empty.name;
    if (!taken.has(desired)) return desired;
    for (let i = 2; i < 50; i++) if (!taken.has(`${desired}-${i}`)) return `${desired}-${i}`;
  } catch {
    /* if status cannot be read, try the name as given */
  }
  return desired;
}

export async function startPairing(opts: StartOptions, runner = runAmy): Promise<PairState> {
  cancelPairing();

  const seconds = opts.seconds ?? 300;
  const account = await pickFreeAccount(opts.account, runner);
  const state: PairState = {
    status: "waiting",
    account: account,
    role: opts.role,
    startedAt: Date.now(),
    expiresAt: Date.now() + seconds * 1000,
  };

  // Same launch rules as every other amy call: resolved binary, UTF-8 streams.
  const proc = launchLogin({ ...opts, account }, seconds);
  running = { proc, state };

  void pump(proc, state, account);
  return state;
}

/**
 * The line the signer shows when it asks whether to approve this connection.
 *
 * That prompt is the only place both facts are visible at once, so it carries both: which client
 * is asking, and which account on this machine it will publish as. "pod tester" on its own could
 * be anything asking for a signature; "Rolling Papers" on its own does not say which show goes to
 * which npub. With both, the person can check the pairing they think they are making against the
 * one they are actually making.
 *
 * The client name is the product name. A label using that name is recognised as the app itself and
 * not repeated back at the person.
 */
export const CLIENT_NAME = "Rolling Papers";

/**
 * The account label a role contributes to the signer's prompt, or undefined when it contributes
 * nothing.
 *
 * This is the one thing kind 0 cannot answer: the prompt is composed before the scan, so before
 * there is an npub to read a profile from. A word about the role is the only way the two
 * connections this app leaves in someone's signer are distinguishable when they revoke one.
 * `both` deliberately contributes nothing — a single-key install has nothing to tell apart, and
 * "Rolling Papers · Host and show" is noise in every prompt for the common case.
 */
export function rolePromptLabel(role?: IdentityRole | null): string | undefined {
  if (role === "host") return "Host key";
  if (role === "show") return "Show key";
  return undefined;
}

/**
 * The account label sent with a pairing offer. An explicit one wins (a caller that knows better),
 * then the role, then the client's own name — which is what every install got before roles, and
 * what a one-key install still gets, because there is nothing here for it to tell apart.
 */
export function pairingAccountName(role?: IdentityRole | null, explicit?: string): string {
  return (explicit ?? "").trim() || rolePromptLabel(role) || CLIENT_NAME;
}

/** Account labels that are just the app's own name. */
const OWN_NAMES = new Set(["rolling papers", "rolling-papers"]);

export function signerPromptName(label: string): string {
  // A label is free text a person typed, so: drop quotes (a signer's prompt is a sentence, and a
  // quoted name inside it reads as someone quoting someone else), fold any whitespace, and keep
  // the account short — it sits at the end, and the end is what a signer truncates.
  //
  // A middle dot rather than "publishing for": it separates the two facts without spelling out a
  // sentence, which matters because the prompt already wraps this in one. "Connect Rolling Papers
  // · pod tester (npub1…) to your signer?" reads as a label; "publishing for" reads as a clause
  // inside a clause.
  const prefix = `${CLIENT_NAME} \u00b7 `;
  const account = (label ?? "")
    .replace(/["\u201c\u201d]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64 - prefix.length) // client, separator and this stay inside 64 characters
    .trim();
  if (!account || OWN_NAMES.has(account.toLowerCase())) return CLIENT_NAME;
  return `${prefix}${account}`;
}

function launchLogin(opts: StartOptions, seconds: number) {
  // No --perms. Asking the signer, during the handshake, to stop prompting for kinds 1, 30023 and
  // 30402 is a decision that belongs to whoever holds the key, in their own signer's settings. An
  // app that offers it on their behalf — behind one unlabelled checkbox — is asking them to give
  // up the oversight they came here to keep, before they have published anything.
  const argv = [
    "--json",
    "--account",
    opts.account,
    "login",
    "--nostrconnect",
    "--name",
    signerPromptName(opts.name),
    "--timeout",
    String(seconds),
  ];

  return spawnAmy(argv);
}

function spawnAmy(argv: string[]) {  return Bun.spawn({
    cmd: buildCommand(argv),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
}

/** amy prints the offer on stderr, one line, and the JSON result at the end. */
async function pump(proc: ReturnType<typeof Bun.spawn>, state: PairState, account: string) {
  const decoder = new TextDecoder();
  let buffer = "";

  const consume = async (stream: ReadableStream<Uint8Array>) => {
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const match = buffer.match(/nostrconnect:\/\/[^\s"']+/);
      if (match && !state.uri) state.uri = match[0];
    }
  };

  await Promise.all([consume(proc.stdout), consume(proc.stderr)]);
  const code = await proc.exited;

  if (state.uri === undefined && code !== 0) {
    state.status = "failed";
    // The one crash that has a useful explanation: if the CPU trapped, saying so is the whole
    // answer, and amy's own silence is not worth quoting beside it.
    if (cpuTrap(code, buffer)) {
      state.error = CPU_ADVICE;
      return;
    }
    // Never swallow what amy said: the usual causes are an existing account, an amy too old
    // for this command, or a relay it cannot reach, and each has its own line of text.
    const said = lastWords(buffer);
    state.error = said ? `amy exited ${code}: ${said}` : `amy exited ${code} without a pairing offer`;
    return;
  }

  // Exit 0 does not prove someone approved: ask amy who this account is now.
  const who = await runAmy({ account, argv: ["whoami"] });
  const npub = (who.json as { npub?: string } | null)?.npub;
  if (code === 0 && npub) {
    state.status = "paired";
    state.npub = npub;
  } else {
    state.status = "failed";
    state.error = cpuTrap(who.code, who.stderr) ? CPU_ADVICE : describeFailure(who, buffer);
  }
}

/** The last few things amy said that were not JVM noise. */
function lastWords(buffer: string): string {
  return buffer
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("WARNING:") && !l.startsWith("[nostrconnect]"))
    .slice(-3)
    .join(" · ");
}

/** The `detail` from the last JSON line in the pairing child's own output, if it said one. */
function childDetail(buffer: string): string | undefined {
  const lines = buffer.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(line) as { detail?: string };
      if (parsed.detail) return parsed.detail;
    } catch {
      // not the line we want
    }
  }
  return undefined;
}

function describeFailure(result: AmyResult, buffer = ""): string {
  const payload = result.json as { error?: string; detail?: string } | null;
  if (payload?.error === "timeout") return "no signer answered in time — start again and scan sooner";
  // What the pairing itself said beats what `whoami` makes of the aftermath. A pairing that dies
  // at the write leaves an account with no identity, so whoami answers "No identity … Run `init`
  // first" — true of the account, and useless as an explanation of why the phone approved and
  // nothing was saved.
  const detail = childDetail(buffer);
  if (detail) return detail;
  if (payload?.detail) return payload.detail;
  return "pairing did not complete";
}

export function cancelPairing(): void {
  if (!running) return;
  try {
    running.proc.kill();
  } catch {
    /* already gone */
  }
  running = null;
}

/** SVG of the current offer, for the panel. */
export async function pairingQr(): Promise<string | null> {
  const uri = running?.state.uri;
  if (!uri) return null;
  return QRCode.toString(uri, { type: "svg", margin: 1, width: 320, errorCorrectionLevel: "M" });
}

/**
 * What an account signs with, from `amy status` — a call that touches no keychain and no network.
 *
 * The distinction decides whether forgetting an identity is the end of it. A `bunker` account
 * holds only a transport key (minted at pairing) and asks the user's signer for every signature;
 * a locally-held key (`ncryptsec`, `plaintext`) means the account *is* the key, so deleting it
 * would destroy the only copy.
 */
export async function accountSigner(
  account: string,
  runner: (opts: Parameters<typeof runAmy>[0]) => Promise<AmyResult> = runAmy,
): Promise<{ signer: string | null; keyStorage: string | null }> {
  const result = await runner({ argv: ["status"] });
  const accounts = (result.json as { accounts?: Array<{ name?: string; signer?: string; key_storage?: string }> } | null)
    ?.accounts ?? [];
  const found = accounts.find((a) => a.name === account);
  return { signer: found?.signer ?? null, keyStorage: found?.key_storage ?? null };
}

/**
 * Delete an account's transport key and per-account state (`amy logoff --yes`).
 *
 * After this, nothing on this machine can authenticate to the bunker, so the grant left in the
 * signer has no client that can use it. The signer's own connection list is still the user's to
 * clear: this is the half that lives here.
 */
export async function logoffAccount(
  account: string,
  runner: (opts: Parameters<typeof runAmy>[0]) => Promise<AmyResult> = runAmy,
): Promise<{ ok: boolean; said?: string }> {
  const result = await runner({ account, argv: ["logoff", "--yes"] });
  if (result.code === 0) return { ok: true };
  const said = (result.stderr ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-2).join(" · ");
  return { ok: false, said: said || `amy exited ${result.code}` };
}

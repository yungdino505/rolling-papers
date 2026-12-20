// NIP-19 naddr decoding: the address a note can type into its text has to be read before the app
// can tell whether it still points at the article that is about to be published.
//
// Hand-written because the app has one dependency and does not need a second for one bech32
// checksum: NIP-19 uses bech32 over a TLV payload whose layout is a handful of type/length/value
// triples. A string that is not a valid naddr answers null — a link in a note must never stop a
// publish by failing to parse.

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

export interface Naddr {
  /** The `d` tag, the special TLV field. */
  d: string;
  /** Hex pubkey of the author. */
  author: string;
  kind: number;
  relays: string[];
}

function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GENERATORS[i]!;
  }
  return chk;
}

function hrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (const ch of hrp) out.push(ch.charCodeAt(0) >>> 5);
  out.push(0);
  for (const ch of hrp) out.push(ch.charCodeAt(0) & 31);
  return out;
}

function fromWords(words: number[], from: number, to: number): number[] | null {
  let acc = 0;
  let bits = 0;
  const maxv = (1 << to) - 1;
  const out: number[] = [];
  for (const value of words) {
    if (value < 0 || value >> from !== 0) return null;
    acc = (acc << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >>> bits) & maxv);
    }
  }
  if (bits >= from || ((acc << (to - bits)) & maxv) !== 0) return null;
  return out;
}

function decodeBech32(text: string, expectedHrp: string): number[] | null {
  if (text !== text.toLowerCase() && text !== text.toUpperCase()) return null; // mixed case is invalid
  const lower = text.toLowerCase();
  const at = lower.lastIndexOf("1");
  if (at < 1 || lower.slice(0, at) !== expectedHrp) return null;
  const data: number[] = [];
  for (const ch of lower.slice(at + 1)) {
    const value = CHARSET.indexOf(ch);
    if (value < 0) return null;
    data.push(value);
  }
  if (data.length < 6) return null;
  if (polymod([...hrpExpand(expectedHrp), ...data]) !== 1) return null;
  return fromWords(data.slice(0, -6), 5, 8);
}

const utf8 = new TextDecoder();

/** Read an naddr string, or null when it is not one. Accepts upper or lower case. */
export function decodeNaddr(text: string): Naddr | null {
  const bytes = decodeBech32(text.trim(), "naddr");
  if (!bytes) return null;

  let d: string | undefined;
  let author: string | undefined;
  let kind: number | undefined;
  const relays: string[] = [];

  let i = 0;
  while (i + 2 <= bytes.length) {
    const type = bytes[i]!;
    const length = bytes[i + 1]!;
    const start = i + 2;
    const end = start + length;
    if (end > bytes.length) return null;
    const value = bytes.slice(start, end);
    if (type === 0) d = utf8.decode(Uint8Array.from(value));
    else if (type === 1) relays.push(utf8.decode(Uint8Array.from(value)));
    else if (type === 2) {
      if (value.length !== 32) return null;
      author = value.map((b) => b.toString(16).padStart(2, "0")).join("");
    } else if (type === 3) {
      kind = value.reduce((n, b) => n * 256 + b, 0);
    }
    i = end;
  }

  if (d === undefined || author === undefined || kind === undefined) return null;
  return { d, author, kind, relays };
}

/** Every `naddr1…` in a piece of text, however it is prefixed or embedded. Invalid ones are skipped. */
export function naddrsIn(text: string): Naddr[] {
  const found: Naddr[] = [];
  for (const match of text.matchAll(/naddr1[0-9a-z]+/gi)) {
    const decoded = decodeNaddr(match[0]);
    if (decoded) found.push(decoded);
  }
  return found;
}

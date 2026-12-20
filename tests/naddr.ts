// A test-only NIP-19 naddr encoder, so a fixture can be built from fields instead of pasted.
// The decoder itself lives in src/naddr.ts; one known-good string produced by amy is checked in
// tests/naddr.test.ts, and this encoder is checked against the decoder.

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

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

export interface NaddrParts {
  d: string;
  author: string;
  kind: number;
  relays?: string[];
}

/** Encode an naddr from its parts, the same TLV layout amy writes. */
export function encodeNaddr(parts: NaddrParts): string {
  const enc = new TextEncoder();
  const bytes: number[] = [];
  const tlv = (type: number, value: ArrayLike<number>) => {
    const v = [...value];
    bytes.push(type, v.length, ...v);
  };
  tlv(0, enc.encode(parts.d));
  for (const relay of parts.relays ?? []) tlv(1, enc.encode(relay));
  tlv(2, Uint8Array.from(parts.author.match(/../g)!.map((h) => parseInt(h, 16))));
  tlv(3, [(parts.kind >>> 24) & 255, (parts.kind >>> 16) & 255, (parts.kind >>> 8) & 255, parts.kind & 255]);

  const data: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      data.push((acc >>> bits) & 31);
    }
  }
  if (bits > 0) data.push((acc << (5 - bits)) & 31);

  const mod = polymod([...hrpExpand("naddr"), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31);
  return "naddr1" + [...data, ...checksum].map((v) => CHARSET[v]).join("");
}

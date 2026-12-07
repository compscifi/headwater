import { isIP } from "node:net";

/** IPv4 ranges that are not public unicast: the RFC 6890 special-purpose registry, multicast and 240/4. */
const BLOCKED_V4: readonly [string, number][] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, includes broadcast
];

/**
 * IPv6 is allowlisted: only global unicast 2000::/3 can be public. That alone refuses ::, ::1,
 * IPv4-mapped ::ffff:0:0/96, NAT64 64:ff9b::/96, discard 100::/64, ULA fc00::/7, link-local fe80::/10
 * and multicast ff00::/8. These are the special blocks inside 2000::/3.
 */
const ALLOWED_V6: readonly [string, number][] = [["2000::", 3]];
const BLOCKED_V6: readonly [string, number][] = [
  ["2001::", 23], // IETF protocol assignments, includes Teredo 2001::/32
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4, embeds an arbitrary IPv4 address
  ["3fff::", 20], // documentation
];

function v4ToBigint(ip: string): bigint {
  return ip.split(".").reduce((acc, part) => (acc << 8n) | BigInt(Number(part)), 0n);
}

function v6ToBigint(ip: string): bigint {
  let text = ip.toLowerCase();
  // An embedded dotted quad (::ffff:1.2.3.4) becomes two hex groups.
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const v4 = v4ToBigint(dotted[1]!);
    text = `${text.slice(0, -dotted[1]!.length)}${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`;
  }
  const [head, tail] = text.split("::") as [string, string | undefined];
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const fill = tail === undefined ? [] : new Array<string>(8 - left.length - right.length).fill("0");
  return [...left, ...fill, ...right].reduce((acc, g) => (acc << 16n) | BigInt(Number.parseInt(g, 16)), 0n);
}

function inRange(value: bigint, bits: 32 | 128, [base, prefix]: readonly [string, number]): boolean {
  const baseValue = bits === 32 ? v4ToBigint(base) : v6ToBigint(base);
  const shift = BigInt(bits - prefix);
  return value >> shift === baseValue >> shift;
}

/**
 * True for any address an image download must not reach: everything except public unicast. Brackets and
 * an IPv6 zone id are ignored; anything that is not a literal IP address counts as private.
 */
export function isPrivateAddress(ip: string): boolean {
  const host = ip.replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const family = isIP(host);
  if (family === 4) return BLOCKED_V4.some((r) => inRange(v4ToBigint(host), 32, r));
  if (family === 6) {
    const v = v6ToBigint(host);
    return !ALLOWED_V6.some((r) => inRange(v, 128, r)) || BLOCKED_V6.some((r) => inRange(v, 128, r));
  }
  return true;
}

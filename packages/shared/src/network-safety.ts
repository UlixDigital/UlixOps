// Where a company's sites may point (A226). A company types the host, port and URL of its own
// sites, and the hub then connects to them from inside its network. Without a check, a company
// could name the hub's own services (`redis`, `infisical`), the cloud metadata address or a
// private network and read answers back. Pure functions: no DNS here (the runner resolves).

/** True for IPv4 addresses that are not routable on the public internet. */
export function isBlockedIPv4(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return true; // not a plain IPv4 address: never trust it
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if ([a, b, c, Number(m[4])].some((n) => n > 255)) return true;
  return (
    a === 0 || // "this" network
    a === 10 || // private
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    a === 127 || // loopback
    (a === 169 && b === 254) || // link-local, incl. the cloud metadata service
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 0 && c === 0) || // IETF protocol assignments
    (a === 192 && b === 0 && c === 2) || // documentation
    (a === 192 && b === 168) || // private
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || // documentation
    (a === 203 && b === 0 && c === 113) || // documentation
    a >= 224 // multicast and reserved
  );
}

/** Expand an IPv6 literal into eight 16-bit groups, or null when it is not valid. */
function ipv6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  // A trailing dotted IPv4 part (::ffff:1.2.3.4) becomes two groups.
  const tail = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(s);
  if (tail) {
    const text = tail[1] ?? "";
    const [p0 = 0, p1 = 0, p2 = 0, p3 = 0] = text.split(".").map(Number);
    if ([p0, p1, p2, p3].some((n) => n > 255)) return null;
    s = `${s.slice(0, -text.length)}${((p0 << 8) | p1).toString(16)}:${((p2 << 8) | p3).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part === "" ? [] : part.split(":"));
  const head = parse(halves[0] ?? "");
  const rest = halves.length === 2 ? parse(halves[1] ?? "") : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null;
  const all = [...head, ...(halves.length === 2 ? Array(missing).fill("0") : []), ...rest];
  const groups = all.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? Number.parseInt(g, 16) : NaN));
  return groups.length === 8 && groups.every((n) => !Number.isNaN(n)) ? groups : null;
}

/** True for IPv6 addresses that are not routable on the public internet (or unparseable). */
export function isBlockedIPv6(ip: string): boolean {
  const g = ipv6Groups(ip);
  if (!g) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (g.every((n) => n === 0)) return true; // ::
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1)
    return true; // ::1
  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible and NAT64 (64:ff9b::/96) carry an IPv4 address.
  const embedded = `${g6 >> 8}.${g6 & 255}.${g7 >> 8}.${g7 & 255}`;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0))
    return isBlockedIPv4(embedded);
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0)
    return isBlockedIPv4(embedded);
  if ((g0 & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((g0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g0 & 0xff00) === 0xff00) return true; // multicast
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // documentation
  if (g0 === 0x2002) return isBlockedIPv4(`${g1 >> 8}.${g1 & 255}.${g2 >> 8}.${g2 & 255}`); // 6to4
  return false;
}

/** True when an IP literal (v4 or v6) must not be connected to. */
export function isBlockedAddress(ip: string): boolean {
  return ip.includes(":") ? isBlockedIPv6(ip) : isBlockedIPv4(ip);
}

const INTERNAL_SUFFIXES = [
  "localhost",
  "local",
  "localdomain",
  "internal",
  "intranet",
  "private",
  "corp",
  "home",
  "lan",
  "home.arpa",
  "test",
  "invalid",
  "example",
];

/**
 * Why a host name or IP literal may not be used for a company's site, or null when it is fine.
 * Names need at least two labels: a single label (`redis`, `infisical`, `api`) is a hub service.
 * A name that passes still has to resolve to public addresses (the runner checks that).
 */
export function companyHostProblem(rawHost: string): string | null {
  const host = rawHost
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (!host) return "Enter a host name.";
  if (host.includes(":")) {
    return isBlockedIPv6(host) ? "That address is on a private or reserved network." : null;
  }
  if (/^[\d.]+$/.test(host) || /^0x[0-9a-f]+$/.test(host) || /^\d+$/.test(host)) {
    return isBlockedIPv4(host) ? "That address is on a private or reserved network." : null;
  }
  if (!host.includes(".")) return "Use a full domain name, such as example.com.";
  if (INTERNAL_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`)))
    return "That name is for internal networks, not a public website.";
  return null;
}

/** The same check for a URL's host (http/https only). */
export function companyUrlProblem(rawUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return "Enter a full web address.";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "Use an http or https address.";
  if (url.username || url.password) return "Leave the user name and password out of the address.";
  return companyHostProblem(url.hostname);
}

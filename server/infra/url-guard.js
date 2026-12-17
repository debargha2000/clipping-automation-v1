import dns from 'node:dns';
import net from 'node:net';

function parseIpv4(ip) {
  const parts = String(ip || '').split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map(p => (/^\d+$/.test(p) ? Number(p) : NaN));
  if (nums.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

function isPrivateIpv4(ip) {
  const nums = parseIpv4(ip);
  if (!nums) return false;
  const [a, b] = nums;
  if (a === 0) return true; // 0.0.0.0/8 "this host"
  if (a === 10) return true; // private
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT shared address space
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 special-purpose (incl. 192.0.0.170/171 NAT64)
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

function ipv4FromMappedIpv6(ip) {
  const lower = String(ip || '').toLowerCase();
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1];
  const hexMapped = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMapped) {
    const hi = parseInt(hexMapped[1], 16);
    const lo = parseInt(hexMapped[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

function expandIpv6Hextets(ip) {
  const raw = String(ip || '').toLowerCase();
  if (!raw.includes(':')) return null;
  let headStr = raw;
  let v4Hextets = [];
  if (raw.includes('.')) {
    const lastColon = raw.lastIndexOf(':');
    const v4 = parseIpv4(raw.slice(lastColon + 1));
    if (!v4) return null;
    v4Hextets = [((v4[0] << 8) | v4[1]) >>> 0, ((v4[2] << 8) | v4[3]) >>> 0];
    headStr = raw.slice(0, lastColon);
    if (headStr.endsWith(':')) headStr += '::';
    headStr = headStr.replace(/:{3,}$/, '::');
  }
  const halves = headStr.split('::');
  if (halves.length > 2) return null;
  const parsePart = p => (p ? p.split(':').filter(Boolean).map(h => parseInt(h, 16)) : []);
  const left = parsePart(halves[0]);
  const right = halves.length === 2 ? parsePart(halves[1]) : [];
  if (left.some(Number.isNaN) || right.some(Number.isNaN)) return null;
  const used = left.length + right.length + v4Hextets.length;
  const fill = halves.length === 2 ? 8 - used : 0;
  if (fill < 0 || (halves.length === 1 && used !== 8)) return null;
  return [...left, ...Array(fill).fill(0), ...right, ...v4Hextets];
}

export function isPrivateIp(ip) {
  const raw = String(ip || '').trim().toLowerCase().replace(/%.*$/, '');
  if (!raw) return false;
  const mappedV4 = ipv4FromMappedIpv6(raw);
  if (mappedV4) return isPrivateIpv4(mappedV4);
  const family = net.isIP(raw);
  if (family === 4) return isPrivateIpv4(raw);
  if (family !== 6) return false;

  if (raw === '::1' || raw === '::') return true;
  const hextets = expandIpv6Hextets(raw);
  if (hextets && hextets.length === 8) {
    const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets;
    if ((h0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((h0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
    if ((h0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (h0 === 0x2001 && h1 === 0x0db8) return true; // 2001:db8::/32 documentation
    if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true; // 100::/64 discard
    if (h0 === 0x2001 && h1 === 0x0000) return true; // 2001::/32 Teredo tunneling
    if (h0 === 0x2002) { // 2002::/16 6to4 embedded IPv4
      const v4 = `${(h1 >> 8) & 0xff}.${h1 & 0xff}.${(h2 >> 8) & 0xff}.${h2 & 0xff}`;
      if (isPrivateIpv4(v4)) return true;
    }
    if ((h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0)
      || (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0)) {
      const v4 = `${(h6 >> 8) & 0xff}.${h6 & 0xff}.${(h7 >> 8) & 0xff}.${h7 & 0xff}`;
      return isPrivateIpv4(v4); // NAT64 64:ff9b::/96 or IPv4-translated ::ffff:0:0/96
    }
    if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0x0001) return true; // 64:ff9b:1::/48 local-use NAT64
    return false;
  }
  return false;
}

export function isPrivateHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (net.isIP(host)) return isPrivateIp(host);
  return false;
}

const defaultLookup = (hostname, options) => dns.promises.lookup(hostname, options);

function blockedMessage(urlString, reason) {
  return `Blocked source URL: ${reason}. Set CLIPSMITH_ALLOW_PRIVATE_URLS=1 to allow LAN/private sources. URL: ${String(urlString).slice(0, 200)}`;
}

/**
 * Reject http(s) source URLs that are (or resolve to) private/loopback/link-local/reserved addresses.
 * This is a mitigation, not a complete SSRF boundary: yt-dlp re-resolves hostnames and follows
 * redirects internally, so DNS-rebinding/redirect escapes remain possible. Host the server only
 * on trusted local interfaces (default) and keep CLIPSMITH_TOKEN enabled when it is exposed.
 */
export async function assertPublicSourceUrl(urlString, { allowPrivate = false, lookupFn = defaultLookup } = {}) {
  let parsed;
  try {
    parsed = new URL(String(urlString || '').trim());
  } catch {
    throw new Error('Invalid URL format. Provide a valid http(s) URL or upload a local video file.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`Unsupported URL scheme "${parsed.protocol}". Only http/https links or local files are allowed.`);
  }
  if (allowPrivate) return { checked: false, hostname: parsed.hostname };

  const hostname = parsed.hostname;
  if (isPrivateHostname(hostname)) {
    throw new Error(blockedMessage(urlString, `host "${hostname}" is private, loopback, or reserved`));
  }

  let addresses;
  try {
    addresses = await lookupFn(hostname, { all: true, verbatim: true });
  } catch (err) {
    throw new Error(`Could not verify source host "${hostname}" before download: ${err?.message || err}`);
  }
  const list = Array.isArray(addresses) ? addresses : [addresses];
  for (const entry of list) {
    const address = typeof entry === 'string' ? entry : entry?.address;
    if (address && isPrivateIp(address)) {
      throw new Error(blockedMessage(urlString, `host "${hostname}" resolves to private/reserved address ${address}`));
    }
  }
  return { checked: true, hostname, addresses: list.map(e => (typeof e === 'string' ? e : e?.address)).filter(Boolean) };
}

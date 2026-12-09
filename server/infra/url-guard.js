import dns from 'node:dns';
import net from 'node:net';

function parseIpv4(ip) {
  const parts = String(ip || '').split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map(p => (/^\d+$/.test(p) ? Number(p) : NaN));
  if (nums.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

export function isPrivateIpv4(ip) {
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

export function isPrivateIp(ip) {
  const raw = String(ip || '').trim().toLowerCase().replace(/%.*$/, '');
  if (!raw) return false;
  const mappedV4 = ipv4FromMappedIpv6(raw);
  if (mappedV4) return isPrivateIpv4(mappedV4);
  const family = net.isIP(raw);
  if (family === 4) return isPrivateIpv4(raw);
  if (family !== 6) return false;

  if (raw === '::1' || raw === '::') return true; // loopback / unspecified
  const firstHextet = raw.split(':')[0];
  const first = firstHextet ? parseInt(firstHextet || '0', 16) : 0;
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (raw.startsWith('2001:db8:') || raw === '2001:db8::') return true; // documentation
  if (raw.startsWith('100:') || raw === '100::') return true; // discard-only 100::/64 prefix area (conservative: first hextet 0x100)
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

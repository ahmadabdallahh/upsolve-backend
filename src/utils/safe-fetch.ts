import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import { env, isProductionRuntime } from '../config/env';

export interface HostAddress {
  address: string;
  family: number;
}

export interface SafeFetchOverrides {
  fetchImpl?: typeof fetch;
  resolveHost?: (hostname: string) => Promise<HostAddress[]>;
  production?: boolean;
}

export class SafeFetchValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SafeFetchValidationError';
  }
}

export function isProduction(): boolean {
  return isProductionRuntime() || process.env.NODE_ENV === 'production' || env.NODE_ENV === 'production';
}

export function isPrivateIp(address: string): boolean {
  const ip = address.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0]!;
  const family = isIP(ip);
  if (family === 4) return isPrivateIpv4(ip);
  if (family === 6) {
    const hextets = parseIpv6(ip);
    return hextets === null ? true : isPrivateIpv6(hextets);
  }
  return true;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b, c] = parts as [number, number, number, number];
  return a === 0 || a === 10 || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 0 && (c === 0 || c === 2))
    || (a === 192 && b === 88 && c === 99)
    || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113)
    || a >= 224;
}

function parseIpv6(input: string): number[] | null {
  let ip = input;
  const lastColon = ip.lastIndexOf(':');
  const tail = ip.slice(lastColon + 1);
  if (tail.includes('.')) {
    if (isIP(tail) !== 4) return null;
    const octets = tail.split('.').map(Number);
    const high = ((octets[0]! << 8) | octets[1]!).toString(16);
    const low = ((octets[2]! << 8) | octets[3]!).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${high}:${low}`;
  }
  const doubleColon = ip.indexOf('::');
  if (doubleColon !== ip.lastIndexOf('::')) return null;
  let groups: string[];
  if (doubleColon >= 0) {
    const left = ip.slice(0, doubleColon);
    const right = ip.slice(doubleColon + 2);
    const leftParts = left ? left.split(':') : [];
    const rightParts = right ? right.split(':') : [];
    const missing = 8 - leftParts.length - rightParts.length;
    if (missing < 1) return null;
    groups = [...leftParts, ...Array<string>(missing).fill('0'), ...rightParts];
  } else {
    groups = ip.split(':');
  }
  if (groups.length !== 8) return null;
  const hextets = groups.map((group) => (
    /^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : Number.NaN
  ));
  return hextets.some(Number.isNaN) ? null : hextets;
}

function isPrivateIpv6(hextets: number[]): boolean {
  const [a, b, c, d, e, f, g, h] = hextets as [number, number, number, number, number, number, number, number];
  if (hextets.every((part) => part === 0)) return true;
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0 && g === 0 && h === 1) return true;
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xffff) {
    return isPrivateIpv4(`${g >> 8}.${g & 0xff}.${h >> 8}.${h & 0xff}`);
  }
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0) return true;
  if (a === 0x0064 && b === 0xff9b) {
    if (c === 0 && d === 0 && e === 0 && f === 0) {
      return isPrivateIpv4(`${g >> 8}.${g & 0xff}.${h >> 8}.${h & 0xff}`);
    }
    return true;
  }
  if (a === 0x2002) {
    return isPrivateIpv4(`${b >> 8}.${b & 0xff}.${c >> 8}.${c & 0xff}`);
  }
  if ((a & 0xffc0) === 0xfec0) return true;
  if ((a & 0xffc0) === 0xfe80) return true;
  if ((a & 0xfe00) === 0xfc00) return true;
  if ((a & 0xff00) === 0xff00) return true;
  if (a === 0x2001 && b === 0x0db8) return true;
  return false;
}

export async function resolveHostAddresses(hostname: string): Promise<HostAddress[]> {
  const addresses = await dnsLookup(hostname.replace(/^\[|\]$/g, ''), { all: true });
  return addresses.map((entry) => ({ address: entry.address, family: entry.family }));
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  addressOrAddresses: string | HostAddress[],
  family?: number,
) => void;

type LookupOptions = { all?: boolean; family?: number | string };

export function createPinnedLookup(addresses: readonly HostAddress[]) {
  if (addresses.length === 0) throw new SafeFetchValidationError('The host resolved to no addresses.');
  return (_hostname: string, options: LookupOptions | undefined, callback: LookupCallback): void => {
    const requestedFamily = options?.family === 4 || options?.family === 'IPv4'
      ? 4
      : options?.family === 6 || options?.family === 'IPv6' ? 6 : undefined;
    const candidates = requestedFamily
      ? addresses.filter((entry) => entry.family === requestedFamily)
      : addresses;
    if (candidates.length === 0) {
      const error = Object.assign(new Error(`No pinned address for requested family ${requestedFamily}.`), {
        code: 'ENOTFOUND',
      }) as NodeJS.ErrnoException;
      callback(error, options?.all ? [] : '', requestedFamily);
      return;
    }
    if (options?.all) {
      callback(null, candidates.map((entry) => ({ ...entry })));
      return;
    }
    const first = candidates[0]!;
    callback(null, first.address, first.family);
  };
}

export function createPinnedDispatcher(addresses: readonly HostAddress[]): Agent {
  return new Agent({
    connect: { lookup: createPinnedLookup(addresses) },
  });
}

async function defaultResolveHost(hostname: string): Promise<HostAddress[]> {
  try {
    return await resolveHostAddresses(hostname);
  } catch {
    throw new SafeFetchValidationError('The host could not be resolved.');
  }
}

export async function safeFetch(
  input: string | URL,
  init: RequestInit = {},
  overrides: SafeFetchOverrides = {},
): Promise<Response> {
  const production = overrides.production ?? isProduction();
  if (!production) {
    const impl = overrides.fetchImpl ?? globalThis.fetch;
    return impl(input, init);
  }

  let url: URL;
  try {
    url = input instanceof URL ? input : new URL(input);
  } catch {
    throw new SafeFetchValidationError('The URL is invalid.');
  }
  if (url.protocol !== 'https:') {
    throw new SafeFetchValidationError('HTTPS is required.');
  }
  const resolveHost = overrides.resolveHost ?? defaultResolveHost;
  let addresses: HostAddress[];
  try {
    addresses = await resolveHost(url.hostname.replace(/^\[|\]$/g, ''));
  } catch (error) {
    if (error instanceof SafeFetchValidationError) throw error;
    throw new SafeFetchValidationError('The host could not be resolved.');
  }
  if (addresses.length === 0 || addresses.some((entry) => isPrivateIp(entry.address))) {
    throw new SafeFetchValidationError('The host must resolve to public addresses.');
  }

  const dispatcher = createPinnedDispatcher(addresses);
  const impl = overrides.fetchImpl ?? (undiciFetch as unknown as typeof fetch);
  try {
    const response = await impl(input, { ...init, dispatcher } as unknown as RequestInit);
    // Gracefully closes once the response body finishes; callers either read or cancel the body.
    void dispatcher.close().catch(() => undefined);
    return response;
  } catch (error) {
    void dispatcher.close().catch(() => undefined);
    throw error;
  }
}

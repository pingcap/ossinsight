import ipaddr from 'ipaddr.js';
import {canonicalAuditIP} from './request-audit';

/** Group trusted client addresses for rate limits after ingress resolution. */
export function quotaAddress(identity: string): string {
  if (identity === 'shared-origin') return identity;
  const address = canonicalAuditIP(identity);
  if (!address) return 'unknown-client';
  // process() folds IPv4-mapped IPv6 addresses into the native IPv4 bucket.
  const parsed = ipaddr.process(address);
  if (parsed.kind() === 'ipv4') return parsed.toString();
  return ipaddr.IPv6.networkAddressFromCIDR(address + '/64').toString() + '/64';
}

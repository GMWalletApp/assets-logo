import { appendFileSync, existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { isIP } from 'node:net';

export const MAX_CHAIN_NAME_LENGTH = 64;
export const MAX_SYMBOL_LENGTH = 64;
export const MAX_ADDRESS_LENGTH = 128;
export const MAX_CHAINS_INPUT_LENGTH = 1024;
export const MAX_CHAINS_COUNT = 50;
export const MAX_URL_LENGTH = 2048;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MiB

export type TokenInputType = 'Token Symbol' | 'Token Address';
export type ChainScope = 'all' | 'single' | 'multiple';
export type ImageFormat = 'png' | 'jpeg' | 'gif' | 'webp';

const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const CHAIN_NAME_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TOKEN_SYMBOL_REGEX = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const TOKEN_ADDRESS_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ISSUE_NUMBER_REGEX = /^[1-9]\d{0,9}$/;
const OUTPUT_KEY_REGEX = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function hasControlChars(value: string): boolean {
  return CONTROL_CHAR_REGEX.test(value);
}

export function normalizeOptionalIssueValue(raw: string | undefined): string {
  if (raw === undefined || raw === null) {
    return '';
  }
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === '_No response_') {
    return '';
  }
  return raw;
}

export function validateChainName(raw: string): string {
  if (typeof raw !== 'string') {
    throw new Error('Chain name must be a string');
  }
  if (hasControlChars(raw)) {
    throw new Error('Chain name contains forbidden control characters');
  }
  const normalized = raw.trim().toLowerCase();
  if (!normalized) {
    throw new Error('Chain name is required');
  }
  if (normalized.length > MAX_CHAIN_NAME_LENGTH) {
    throw new Error(`Chain name exceeds maximum length of ${MAX_CHAIN_NAME_LENGTH}`);
  }
  if (!CHAIN_NAME_REGEX.test(normalized) || FORBIDDEN_OBJECT_KEYS.has(normalized)) {
    throw new Error(
      `Invalid chain name "${normalized}": must match /^[a-z0-9][a-z0-9_-]{0,63}$/`
    );
  }
  return normalized;
}

export function validateIssueNumber(raw: string): string {
  if (typeof raw !== 'string' || hasControlChars(raw)) {
    throw new Error('Issue number contains forbidden control characters');
  }
  const trimmed = raw.trim();
  if (!ISSUE_NUMBER_REGEX.test(trimmed)) {
    throw new Error(`Invalid issue number "${trimmed}"`);
  }
  return trimmed;
}

export function validateInputType(raw: string): TokenInputType {
  if (typeof raw !== 'string' || hasControlChars(raw)) {
    throw new Error('Input type contains forbidden control characters');
  }
  const trimmed = raw.trim();
  if (trimmed !== 'Token Symbol' && trimmed !== 'Token Address') {
    throw new Error(
      `Invalid input type "${trimmed}": must be "Token Symbol" or "Token Address"`
    );
  }
  return trimmed;
}

export function validateTokenSymbol(raw: string): string {
  if (typeof raw !== 'string') {
    throw new Error('Token symbol must be a string');
  }
  if (hasControlChars(raw)) {
    throw new Error('Token symbol contains forbidden control characters');
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '_No response_') {
    throw new Error('Token symbol is required');
  }
  if (trimmed.length > MAX_SYMBOL_LENGTH) {
    throw new Error(`Token symbol exceeds maximum length of ${MAX_SYMBOL_LENGTH}`);
  }
  if (
    !TOKEN_SYMBOL_REGEX.test(trimmed) ||
    trimmed.includes('..') ||
    FORBIDDEN_OBJECT_KEYS.has(trimmed.toLowerCase())
  ) {
    throw new Error(`Invalid token symbol "${trimmed}"`);
  }
  return trimmed;
}

export function validateTokenAddress(raw: string): string {
  if (typeof raw !== 'string') {
    throw new Error('Token address must be a string');
  }
  if (hasControlChars(raw)) {
    throw new Error('Token address contains forbidden control characters');
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '_No response_') {
    throw new Error('Token address is required');
  }
  if (trimmed.length > MAX_ADDRESS_LENGTH) {
    throw new Error(`Token address exceeds maximum length of ${MAX_ADDRESS_LENGTH}`);
  }
  if (
    !TOKEN_ADDRESS_REGEX.test(trimmed) ||
    trimmed.includes('..') ||
    trimmed.endsWith('.') ||
    trimmed.endsWith('-') ||
    FORBIDDEN_OBJECT_KEYS.has(trimmed.toLowerCase())
  ) {
    throw new Error(`Invalid token address "${trimmed}"`);
  }
  return trimmed;
}

export function validateChainsInput(raw: string): {
  scope: ChainScope;
  chains: string[];
  normalized: string;
} {
  if (typeof raw !== 'string') {
    throw new Error('Chain names must be a string');
  }
  if (hasControlChars(raw)) {
    throw new Error('Chain names contain forbidden control characters');
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '_No response_') {
    throw new Error('Chain name(s) is required');
  }
  if (trimmed.length > MAX_CHAINS_INPUT_LENGTH) {
    throw new Error(`Chain names exceed maximum length of ${MAX_CHAINS_INPUT_LENGTH}`);
  }
  if (trimmed.toUpperCase() === 'ALL') {
    return { scope: 'all', chains: [], normalized: 'ALL' };
  }

  const rawParts = trimmed.split(',');
  if (rawParts.length > MAX_CHAINS_COUNT) {
    throw new Error(`Too many chains specified (maximum ${MAX_CHAINS_COUNT})`);
  }

  const seen = new Set<string>();
  const chains: string[] = [];
  for (const part of rawParts) {
    const validated = validateChainName(part);
    if (!seen.has(validated)) {
      seen.add(validated);
      chains.push(validated);
    }
  }

  if (chains.length === 0) {
    throw new Error('At least one valid chain name is required');
  }

  return {
    scope: chains.length > 1 ? 'multiple' : 'single',
    chains,
    normalized: chains.join(','),
  };
}

export function validateImageUrl(raw: string): string {
  if (typeof raw !== 'string') {
    throw new Error('Image URL must be a string');
  }
  if (hasControlChars(raw)) {
    throw new Error('Image URL contains forbidden control characters');
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '_No response_') {
    throw new Error('Image URL is required');
  }
  if (trimmed.length > MAX_URL_LENGTH) {
    throw new Error(`Image URL exceeds maximum length of ${MAX_URL_LENGTH}`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid image URL: "${trimmed}"`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Unsupported image URL protocol "${parsed.protocol}": only http and https are allowed`
    );
  }

  if (!parsed.hostname) {
    throw new Error('Image URL must contain a valid hostname');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Image URL must not contain embedded credentials');
  }

  const normalized = parsed.toString();
  if (hasControlChars(normalized)) {
    throw new Error('Normalized image URL contains forbidden control characters');
  }
  return normalized;
}

export function resolveSafeSubpath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = resolve(baseDir);
  const resolvedTarget = resolve(resolvedBase, ...segments);
  const rel = relative(resolvedBase, resolvedTarget);

  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(
      `Resolved path "${resolvedTarget}" escapes base directory "${resolvedBase}"`
    );
  }

  const baseWithSep = resolvedBase.endsWith(sep) ? resolvedBase : `${resolvedBase}${sep}`;
  if (!resolvedTarget.startsWith(baseWithSep)) {
    throw new Error(
      `Resolved path "${resolvedTarget}" is not strictly inside "${resolvedBase}"`
    );
  }

  return resolvedTarget;
}

export function assertRealpathContained(baseDir: string, targetPath: string): void {
  const realBase = realpathSync(resolve(baseDir));
  const realTarget = realpathSync(resolve(targetPath));
  const rel = relative(realBase, realTarget);

  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(
      `Real path "${realTarget}" escapes base directory "${realBase}"`
    );
  }
}

export function assertNotSymlinkIfExists(targetPath: string): void {
  if (existsSync(targetPath) && lstatSync(targetPath).isSymbolicLink()) {
    throw new Error(`Refusing to operate on symbolic link: "${targetPath}"`);
  }
}

export function detectImageFormat(bytes: Uint8Array): ImageFormat | null {
  if (bytes.length < 4) {
    return null;
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png';
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }

  // GIF: GIF87a or GIF89a
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'gif';
  }

  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp';
  }

  return null;
}

export function validateImageFile(filePath: string, maxBytes: number = MAX_IMAGE_BYTES): ImageFormat {
  assertNotSymlinkIfExists(filePath);
  const stats = statSync(filePath);
  if (!stats.isFile()) {
    throw new Error('Logo path is not a regular file');
  }
  if (stats.size === 0) {
    throw new Error('Downloaded image file is empty');
  }
  if (stats.size > maxBytes) {
    throw new Error(`Image file exceeds maximum allowed size of ${maxBytes} bytes`);
  }

  const content = readFileSync(filePath);
  const format = detectImageFormat(content);
  if (!format) {
    throw new Error('Downloaded file is not a supported image (PNG, JPEG, GIF, or WebP)');
  }
  return format;
}

export function isPrivateOrReservedIp(ipRaw: string): boolean {
  const ip = ipRaw.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  const version = isIP(ip);

  if (version === 4) {
    const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
    if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
    if (a === 127) return true; // 127.0.0.0/8 (loopback)
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true; // IETF / TEST-NET-1
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // fc00::/7 ULA
    if (/^fe[89ab]/.test(ip)) return true; // fe80::/10 link-local
    if (ip.startsWith('ff')) return true; // multicast
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice('::ffff:'.length);
      if (isIP(mapped) === 4) {
        return isPrivateOrReservedIp(mapped);
      }
      // Hex form e.g. ::ffff:7f00:1 or ::ffff:a9fe:a9fe
      const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
      if (hexMatch) {
        const hi = Number.parseInt(hexMatch[1], 16);
        const lo = Number.parseInt(hexMatch[2], 16);
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrReservedIp(ipv4);
      }
      return true;
    }
    return false;
  }

  return false;
}

export function isBlockedHostname(hostnameRaw: string): boolean {
  const hostname = hostnameRaw.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (!hostname) return true;
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata' ||
    hostname === 'metadata.google.internal'
  ) {
    return true;
  }
  if (isIP(hostname) !== 0) {
    return isPrivateOrReservedIp(hostname);
  }
  return false;
}

export function appendGithubOutput(outputPath: string, entries: Record<string, string>): void {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(entries)) {
    if (!OUTPUT_KEY_REGEX.test(key)) {
      throw new Error(`Invalid GITHUB_OUTPUT key "${key}"`);
    }
    if (/[\r\n\x00]/.test(value)) {
      throw new Error(`GITHUB_OUTPUT value for "${key}" contains forbidden newline or NUL character`);
    }
    lines.push(`${key}=${value}`);
  }
  if (lines.length > 0) {
    appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf-8');
  }
}

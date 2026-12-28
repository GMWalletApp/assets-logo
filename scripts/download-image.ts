import { lookup } from 'node:dns/promises';
import { writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertNotSymlinkIfExists,
  detectImageFormat,
  isBlockedHostname,
  isPrivateOrReservedIp,
  MAX_IMAGE_BYTES,
  validateImageUrl,
  type ImageFormat,
} from './utils/validation.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export const MAX_REDIRECTS = 5;
export const DEFAULT_TIMEOUT_MS = 30_000;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface LookupAddressRecord {
  address: string;
}

export interface DownloadImageOptions {
  maxBytes?: number;
  maxRedirects?: number;
  timeoutMs?: number;
  allowPrivateHosts?: boolean;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  lookupImpl?: (hostname: string) => Promise<LookupAddressRecord[]>;
}

export interface DownloadImageResult {
  destPath: string;
  finalUrl: string;
  bytes: number;
  format: ImageFormat;
}

function isAllowedContentType(contentTypeHeader: string | null): boolean {
  if (!contentTypeHeader) {
    return true;
  }
  const mime = contentTypeHeader.split(';')[0].trim().toLowerCase();
  if (!mime) {
    return true;
  }
  if (mime === 'image/svg+xml') {
    return false;
  }
  if (mime.startsWith('image/')) {
    return true;
  }
  if (mime === 'application/octet-stream' || mime === 'binary/octet-stream') {
    return true;
  }
  return false;
}

async function assertSafeTargetHost(
  parsedUrl: URL,
  options: DownloadImageOptions
): Promise<void> {
  if (options.allowPrivateHosts) {
    return;
  }

  const hostname = parsedUrl.hostname.replace(/^\[|\]$/g, '');
  if (isBlockedHostname(hostname)) {
    throw new Error(`Blocked image host: "${hostname}"`);
  }

  // Perform DNS lookup in production or when an explicit lookupImpl is supplied
  const lookupFn =
    options.lookupImpl ??
    (options.fetchImpl
      ? undefined
      : async (host: string) => lookup(host, { all: true }));

  if (lookupFn) {
    const records = await lookupFn(hostname);
    if (!records || records.length === 0) {
      throw new Error(`Unable to resolve image host: "${hostname}"`);
    }
    for (const record of records) {
      if (isPrivateOrReservedIp(record.address)) {
        throw new Error(
          `Blocked image host "${hostname}" resolving to private/reserved IP "${record.address}"`
        );
      }
    }
  }
}

async function readResponseWithLimit(
  response: Response,
  maxBytes: number
): Promise<Uint8Array> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (!Number.isNaN(declaredLength) && declaredLength > maxBytes) {
      throw new Error(
        `Image response exceeds maximum allowed size (${declaredLength} > ${maxBytes} bytes)`
      );
    }
  }

  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength === 0) {
      throw new Error('Downloaded image response is empty');
    }
    if (buffer.byteLength > maxBytes) {
      throw new Error(
        `Image response exceeds maximum allowed size (${buffer.byteLength} > ${maxBytes} bytes)`
      );
    }
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error(
          `Image response exceeds maximum allowed size (> ${maxBytes} bytes)`
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    throw new Error('Downloaded image response is empty');
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export async function downloadImage(
  url: string,
  destPath: string,
  options: DownloadImageOptions = {}
): Promise<DownloadImageResult> {
  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? fetch;

  let currentUrl = validateImageUrl(url);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let response: Response | null = null;

    for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount++) {
      const parsed = new URL(currentUrl);
      await assertSafeTargetHost(parsed, options);

      response = await fetchFn(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'assets-logo-override-bot',
          Accept: 'image/png,image/jpeg,image/webp,image/gif,application/octet-stream;q=0.8',
        },
      });

      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get('location');
        if (!location) {
          throw new Error(`Redirect response (${response.status}) missing Location header`);
        }
        if (redirectCount === maxRedirects) {
          throw new Error(`Too many redirects (maximum ${maxRedirects})`);
        }

        let nextUrlRaw: string;
        try {
          nextUrlRaw = new URL(location, currentUrl).toString();
        } catch {
          throw new Error(`Invalid redirect Location URL: "${location}"`);
        }

        currentUrl = validateImageUrl(nextUrlRaw);
        continue;
      }

      break;
    }

    if (!response) {
      throw new Error('No HTTP response received');
    }

    if (!response.ok) {
      throw new Error(
        `Failed to download image: HTTP ${response.status} ${response.statusText}`.trim()
      );
    }

    const contentType = response.headers.get('content-type');
    if (!isAllowedContentType(contentType)) {
      throw new Error(`Unsupported image Content-Type: "${contentType}"`);
    }

    const bytes = await readResponseWithLimit(response, maxBytes);
    const format = detectImageFormat(bytes);
    if (!format) {
      throw new Error(
        'Downloaded content is not a valid image (supported formats: PNG, JPEG, GIF, WebP)'
      );
    }

    assertNotSymlinkIfExists(destPath);
    await writeFile(destPath, bytes);

    console.log(
      `Downloaded valid ${format.toUpperCase()} image (${bytes.byteLength} bytes) to ${destPath}`
    );

    return {
      destPath,
      finalUrl: currentUrl,
      bytes: bytes.byteLength,
      format,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function main(): Promise<void> {
  const url = process.env.IMAGE_URL;

  if (!url) {
    throw new Error('IMAGE_URL environment variable is required');
  }

  const destPath = join(__dirname, '../temp_logo.png');
  await downloadImage(url, destPath);
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}`);
    process.exit(1);
  });
}

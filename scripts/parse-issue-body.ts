import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendGithubOutput,
  normalizeOptionalIssueValue,
  validateChainName,
  validateChainsInput,
  validateImageUrl,
  validateInputType,
  validateTokenAddress,
  validateTokenSymbol,
  type TokenInputType,
} from './utils/validation.js';

export type TemplateType = 'chain' | 'token';

export interface ParsedChainIssue {
  chain_name: string;
  image: string;
  terms?: Record<string, boolean>;
}

export interface ParsedTokenIssue {
  input_type: TokenInputType;
  token_symbol: string;
  token_address: string;
  chain_names: string;
  image: string;
  terms?: Record<string, boolean>;
}

const CHAIN_FIELDS: Record<string, string> = {
  'Chain Name': 'chain_name',
  'Image': 'image',
  'Terms': 'terms',
};

const TOKEN_FIELDS: Record<string, string> = {
  'How to identify the token?': 'input_type',
  'Token Symbol': 'token_symbol',
  'Token Address': 'token_address',
  'Chain Names': 'chain_names',
  'Image': 'image',
  'Terms': 'terms',
};

export function extractImageUrlFromField(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed === '_No response_') {
    return '';
  }

  // Markdown image: ![alt](url) or ![alt](url "title")
  const markdownMatch = trimmed.match(/!\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/);
  if (markdownMatch) {
    return markdownMatch[1].trim();
  }

  // GitHub-generated HTML <img> tag
  const htmlMatch = trimmed.match(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/i);
  if (htmlMatch) {
    return htmlMatch[1].trim();
  }

  return trimmed;
}

export function parseIssueBody(body: string, templateType: TemplateType = 'chain'): Record<string, unknown> {
  const fieldMap = templateType === 'token' ? TOKEN_FIELDS : CHAIN_FIELDS;
  const result: Record<string, unknown> = {};

  // Normalize CRLF from GitHub API responses without silently stripping embedded newlines inside fields
  const normalizedBody = body.replace(/\r\n/g, '\n');
  const sections = normalizedBody.split(/^### /gm);

  for (const section of sections) {
    const lines = section.trim().split('\n');
    if (lines.length === 0) continue;

    const rawTitle = lines[0].trim();
    const title = rawTitle.replace(/\*\*/g, '').trim();

    if (!fieldMap[title]) continue;

    const fieldName = fieldMap[title];
    const value = lines.slice(1).join('\n').trim();

    if (value.startsWith('- [')) {
      const checked: Record<string, boolean> = {};
      const items = value.split('\n').filter((l) => l.trim().startsWith('- ['));
      for (const item of items) {
        const match = item.match(/- \[(x| )\] (.+)/i);
        if (match) {
          checked[match[2].trim()] = match[1].toLowerCase() === 'x';
        }
      }
      result[fieldName] = checked;
    } else if (fieldName === 'image') {
      result[fieldName] = extractImageUrlFromField(value);
    } else {
      result[fieldName] = value;
    }
  }

  return result;
}

export function parseAndValidateChainIssue(body: string): ParsedChainIssue {
  const raw = parseIssueBody(body, 'chain');
  const rawChainName = typeof raw.chain_name === 'string' ? raw.chain_name : '';
  const rawImage = typeof raw.image === 'string' ? raw.image : '';

  const chain_name = validateChainName(normalizeOptionalIssueValue(rawChainName));
  const image = validateImageUrl(normalizeOptionalIssueValue(rawImage));

  const parsed: ParsedChainIssue = { chain_name, image };
  if (raw.terms && typeof raw.terms === 'object') {
    parsed.terms = raw.terms as Record<string, boolean>;
  }
  return parsed;
}

export function parseAndValidateTokenIssue(body: string): ParsedTokenIssue {
  const raw = parseIssueBody(body, 'token');
  const rawInputType = typeof raw.input_type === 'string' ? raw.input_type : '';
  const rawSymbol = typeof raw.token_symbol === 'string' ? raw.token_symbol : '';
  const rawAddress = typeof raw.token_address === 'string' ? raw.token_address : '';
  const rawChains = typeof raw.chain_names === 'string' ? raw.chain_names : '';
  const rawImage = typeof raw.image === 'string' ? raw.image : '';

  const input_type = validateInputType(normalizeOptionalIssueValue(rawInputType));
  const chainsInfo = validateChainsInput(normalizeOptionalIssueValue(rawChains));

  const normalizedSymbol = normalizeOptionalIssueValue(rawSymbol);
  const normalizedAddress = normalizeOptionalIssueValue(rawAddress);
  const normalizedImage = normalizeOptionalIssueValue(rawImage);

  let token_symbol = '';
  let token_address = '';

  if (input_type === 'Token Symbol') {
    token_symbol = validateTokenSymbol(normalizedSymbol);
    if (normalizedAddress) {
      token_address = validateTokenAddress(normalizedAddress);
    }
  } else {
    if (chainsInfo.scope === 'all') {
      throw new Error(
        'Cannot use "ALL" for chains when using Token Address mode. Use Token Symbol mode instead.'
      );
    }
    token_address = validateTokenAddress(normalizedAddress);
    if (normalizedSymbol) {
      token_symbol = validateTokenSymbol(normalizedSymbol);
    }
  }

  const image = normalizedImage ? validateImageUrl(normalizedImage) : '';

  const parsed: ParsedTokenIssue = {
    input_type,
    token_symbol,
    token_address,
    chain_names: chainsInfo.normalized,
    image,
  };
  if (raw.terms && typeof raw.terms === 'object') {
    parsed.terms = raw.terms as Record<string, boolean>;
  }
  return parsed;
}

function getCliArgValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  const next = args[idx + 1];
  if (!next || next.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`);
  }
  return next;
}

export function runCli(args: string[]): string {
  if (args.includes('--env')) {
    throw new Error(
      'The --env output mode has been disabled for security reasons. Use JSON stdout or --github-output instead.'
    );
  }

  const templateArg = args[0] && !args[0].startsWith('--') ? args[0] : 'chain';
  if (templateArg !== 'chain' && templateArg !== 'token') {
    throw new Error(`Invalid template type "${templateArg}": expected "chain" or "token"`);
  }

  const inputPath = getCliArgValue(args, '--input');
  const body = inputPath
    ? readFileSync(inputPath, 'utf-8')
    : readFileSync('/dev/stdin', 'utf-8');

  const githubOutputPath = args.includes('--github-output')
    ? getCliArgValue(args, '--github-output')
    : undefined;

  if (templateArg === 'chain') {
    const parsed = parseAndValidateChainIssue(body);
    if (githubOutputPath) {
      appendGithubOutput(githubOutputPath, {
        chain_name: parsed.chain_name,
        image: parsed.image,
      });
    }
    return JSON.stringify(parsed);
  } else {
    const parsed = parseAndValidateTokenIssue(body);
    if (githubOutputPath) {
      appendGithubOutput(githubOutputPath, {
        input_type: parsed.input_type,
        token_symbol: parsed.token_symbol,
        token_address: parsed.token_address,
        chain_names: parsed.chain_names,
        image: parsed.image,
      });
    }
    return JSON.stringify(parsed);
  }
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  try {
    console.log(runCli(process.argv.slice(2)));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}`);
    process.exit(1);
  }
}

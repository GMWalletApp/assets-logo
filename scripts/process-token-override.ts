import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, copyFileSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { computeFileHash, validateHash } from './utils/hash.js';
import {
  appendGithubOutput,
  assertNotSymlinkIfExists,
  assertRealpathContained,
  resolveSafeSubpath,
  validateChainsInput,
  validateImageFile,
  validateInputType,
  validateIssueNumber,
  validateTokenAddress,
  validateTokenSymbol,
} from './utils/validation.js';
import type { OverrideManifest, SymbolsManifest } from './types/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OVERRIDES_DIR = join(__dirname, '../overrides');
const DEFAULT_TEMP_LOGO = join(__dirname, '../temp_logo.png');
const DEFAULT_SYMBOLS_PATH = join(__dirname, '../symbols.json');

export interface IssueForm {
  input_type: string;
  symbol?: string;
  address?: string;
  chains: string;
  description?: string;
  issue_number?: string;
}

export interface ProcessResult {
  success: boolean;
  hash: string;
  message: string;
}

export interface TokenProcessPaths {
  overridesDir?: string;
  overrideJsonPath?: string;
  tempLogoPath?: string;
  symbolsPath?: string;
}

interface SymbolChainEntry {
  chain: string;
  address: string;
}

function resolvePaths(paths?: TokenProcessPaths) {
  const overridesDir = paths?.overridesDir ?? DEFAULT_OVERRIDES_DIR;
  return {
    overridesDir,
    overrideJsonPath: paths?.overrideJsonPath ?? join(overridesDir, 'override.json'),
    tempLogoPath: paths?.tempLogoPath ?? DEFAULT_TEMP_LOGO,
    symbolsPath: paths?.symbolsPath ?? DEFAULT_SYMBOLS_PATH,
  };
}

function loadSymbolsMap(symbolsPath: string): Map<string, SymbolChainEntry[]> {
  const map = new Map<string, SymbolChainEntry[]>();

  if (!existsSync(symbolsPath)) {
    console.warn('symbols.json not found');
    return map;
  }

  try {
    const content = readFileSync(symbolsPath, 'utf-8');
    const manifest = JSON.parse(content) as SymbolsManifest;

    for (const entry of manifest.symbols) {
      const normalizedSymbol = entry.symbol.toUpperCase().trim();
      map.set(normalizedSymbol, entry.chains);
    }

    console.log(`Loaded ${map.size} symbols from symbols.json`);
  } catch (error) {
    console.error('Failed to load symbols.json:', error);
  }

  return map;
}

export async function saveLogoFile(
  hash: string,
  paths?: TokenProcessPaths
): Promise<string> {
  if (!validateHash(hash)) {
    throw new Error(`Invalid logo hash "${hash}"`);
  }

  const { overridesDir, tempLogoPath } = resolvePaths(paths);
  const logoFile = `${hash}.png`;
  const destDir = resolveSafeSubpath(overridesDir, 'common');
  const destPath = resolveSafeSubpath(destDir, logoFile);

  mkdirSync(overridesDir, { recursive: true });
  assertNotSymlinkIfExists(overridesDir);
  assertNotSymlinkIfExists(destDir);

  mkdirSync(destDir, { recursive: true });
  assertRealpathContained(overridesDir, destDir);

  if (existsSync(destDir)) {
    const existingFiles = readdirSync(destDir).filter((f) => f.endsWith('.png'));
    for (const file of existingFiles) {
      if (file !== logoFile) {
        const existingPath = resolveSafeSubpath(destDir, file);
        rmSync(existingPath);
      }
    }
  }

  assertNotSymlinkIfExists(destPath);
  copyFileSync(tempLogoPath, destPath);
  assertRealpathContained(destDir, destPath);

  return logoFile;
}

function loadOverrideManifest(overrideJsonPath: string): OverrideManifest {
  if (!existsSync(overrideJsonPath)) {
    return { common: {} };
  }

  try {
    const content = readFileSync(overrideJsonPath, 'utf-8');
    return JSON.parse(content) as OverrideManifest;
  } catch {
    return { common: {} };
  }
}

function saveOverrideManifest(manifest: OverrideManifest, overrideJsonPath: string): void {
  mkdirSync(dirname(overrideJsonPath), { recursive: true });
  const content = JSON.stringify(manifest, null, 2);
  writeFileSync(overrideJsonPath, content, 'utf-8');
}

async function processTokenBySymbol(
  symbol: string,
  chainsInput: string,
  logoFile: string,
  paths?: TokenProcessPaths
): Promise<ProcessResult> {
  const { symbolsPath, overrideJsonPath } = resolvePaths(paths);
  const validatedSymbol = validateTokenSymbol(symbol);
  const { scope, chains: targetChains } = validateChainsInput(chainsInput);

  const symbolsMap = loadSymbolsMap(symbolsPath);
  const normalizedSymbol = validatedSymbol.toUpperCase();
  const symbolChains = symbolsMap.get(normalizedSymbol);

  if (!symbolChains || symbolChains.length === 0) {
    return {
      success: false,
      hash: '',
      message: `Symbol "${validatedSymbol}" not found in symbols.json`,
    };
  }

  console.log(`Found ${symbolChains.length} chains for ${validatedSymbol}`);

  let filteredChains: SymbolChainEntry[];

  if (scope === 'all') {
    filteredChains = symbolChains;
    console.log('Applying to all chains');
  } else {
    filteredChains = symbolChains.filter((sc) => targetChains.includes(sc.chain));
    console.log(`Applying to chains: ${targetChains.join(', ')}`);

    if (filteredChains.length === 0) {
      return {
        success: false,
        hash: '',
        message: `No matching chains found for "${chainsInput}"`,
      };
    }
  }

  const manifest = loadOverrideManifest(overrideJsonPath);

  if (scope === 'all') {
    if (!manifest.common.token) {
      manifest.common.token = [];
    }

    manifest.common.token.push({
      symbol: validatedSymbol,
      chains: ['*'],
      logo: logoFile,
    });

    console.log(`Added common.token override for ${validatedSymbol} (all chains)`);
  } else {
    if (!manifest.blockchains) {
      manifest.blockchains = {};
    }

    for (const { chain, address } of filteredChains) {
      if (!manifest.blockchains[chain]) {
        manifest.blockchains[chain] = {};
      }
      manifest.blockchains[chain][address] = logoFile;
      console.log(`Added blockchains override for ${chain}/${address}`);
    }
  }

  saveOverrideManifest(manifest, overrideJsonPath);

  return {
    success: true,
    hash: logoFile.replace('.png', ''),
    message: `Token override processed: ${logoFile}`,
  };
}

async function processTokenByAddress(
  chainsInput: string,
  address: string,
  logoFile: string,
  paths?: TokenProcessPaths
): Promise<ProcessResult> {
  const { overrideJsonPath } = resolvePaths(paths);
  const validatedAddress = validateTokenAddress(address);
  const { scope, chains: targetChains } = validateChainsInput(chainsInput);

  if (scope === 'all') {
    return {
      success: false,
      hash: '',
      message:
        'Cannot use "*" for all chains when using Token Address mode. Use Token Symbol mode instead.',
    };
  }

  const manifest = loadOverrideManifest(overrideJsonPath);

  if (!manifest.blockchains) {
    manifest.blockchains = {};
  }

  for (const chain of targetChains) {
    if (!manifest.blockchains[chain]) {
      manifest.blockchains[chain] = {};
    }
    manifest.blockchains[chain][validatedAddress.toLowerCase()] = logoFile;
    console.log(`Added blockchains override for ${chain}/${validatedAddress}`);
  }

  saveOverrideManifest(manifest, overrideJsonPath);

  return {
    success: true,
    hash: logoFile.replace('.png', ''),
    message: `Token override processed: ${logoFile}`,
  };
}

export async function processIssue(
  form: IssueForm,
  paths?: TokenProcessPaths
): Promise<ProcessResult> {
  const resolved = resolvePaths(paths);

  if (!existsSync(resolved.tempLogoPath)) {
    return {
      success: false,
      hash: '',
      message: 'Logo file not found',
    };
  }

  try {
    const inputType = validateInputType(form.input_type);
    const chainsInfo = validateChainsInput(form.chains);
    if (form.issue_number) {
      validateIssueNumber(form.issue_number);
    }

    if (inputType === 'Token Symbol') {
      validateTokenSymbol(form.symbol || '');
    } else {
      if (chainsInfo.scope === 'all') {
        return {
          success: false,
          hash: '',
          message:
            'Cannot use "*" for all chains when using Token Address mode. Use Token Symbol mode instead.',
        };
      }
      validateTokenAddress(form.address || '');
    }

    validateImageFile(resolved.tempLogoPath);

    const hash = await computeFileHash(resolved.tempLogoPath);
    const logoFile = `${hash}.png`;

    console.log(`Processing ${inputType} override...`);
    console.log(`Logo hash: ${hash}`);

    let result: ProcessResult;

    if (inputType === 'Token Symbol') {
      const symbol = validateTokenSymbol(form.symbol || '');
      await saveLogoFile(hash, resolved);
      result = await processTokenBySymbol(symbol, chainsInfo.normalized, logoFile, resolved);
    } else {
      const address = validateTokenAddress(form.address || '');
      await saveLogoFile(hash, resolved);
      result = await processTokenByAddress(chainsInfo.normalized, address, logoFile, resolved);
    }

    if (result.success && existsSync(resolved.tempLogoPath)) {
      rmSync(resolved.tempLogoPath);
    }

    return result;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return {
      success: false,
      hash: '',
      message: `Error processing logo: ${errorMessage}`,
    };
  }
}

async function main() {
  const form: IssueForm = {
    input_type: process.env.INPUT_TYPE || '',
    symbol: process.env.SYMBOL || undefined,
    address: process.env.ADDRESS || undefined,
    chains: process.env.CHAINS || '',
    description: process.env.DESCRIPTION || undefined,
    issue_number: process.env.ISSUE_NUMBER || undefined,
  };

  console.log('Processing token override...');
  console.log(`Input Type: ${form.input_type}`);
  console.log(`Chains: ${form.chains}`);

  const result = await processIssue(form);

  if (result.success) {
    console.log(`✅ ${result.message}`);

    if (process.env.GITHUB_OUTPUT) {
      appendGithubOutput(process.env.GITHUB_OUTPUT, {
        hash: result.hash,
        success: 'true',
      });
    }
  } else {
    console.error(`❌ ${result.message}`);

    if (process.env.GITHUB_OUTPUT) {
      const safeMessage = result.message.replace(/[\r\n\x00]+/g, ' ').trim();
      appendGithubOutput(process.env.GITHUB_OUTPUT, {
        success: 'false',
        message: safeMessage,
      });
    }

    process.exit(1);
  }
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    console.error(`Fatal error: ${error.message}`);
    process.exit(1);
  });
}

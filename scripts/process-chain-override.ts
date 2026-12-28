import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, copyFileSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { computeFileHash, validateHash } from './utils/hash.js';
import {
  appendGithubOutput,
  assertNotSymlinkIfExists,
  assertRealpathContained,
  resolveSafeSubpath,
  validateChainName,
  validateImageFile,
  validateIssueNumber,
} from './utils/validation.js';
import type { OverrideManifest } from './types/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OVERRIDES_DIR = join(__dirname, '../overrides');
const DEFAULT_OVERRIDE_JSON_PATH = join(DEFAULT_OVERRIDES_DIR, 'override.json');
const DEFAULT_TEMP_LOGO = join(__dirname, '../temp_logo.png');

export interface ChainIssueForm {
  chain_name: string;
  description?: string;
  issue_number?: string;
}

export interface ProcessResult {
  success: boolean;
  hash: string;
  message: string;
}

export interface ChainProcessPaths {
  overridesDir?: string;
  overrideJsonPath?: string;
  tempLogoPath?: string;
}

function resolvePaths(paths?: ChainProcessPaths) {
  const overridesDir = paths?.overridesDir ?? DEFAULT_OVERRIDES_DIR;
  return {
    overridesDir,
    overrideJsonPath: paths?.overrideJsonPath ?? join(overridesDir, 'override.json'),
    tempLogoPath: paths?.tempLogoPath ?? DEFAULT_TEMP_LOGO,
  };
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

export async function saveLogoFile(
  hash: string,
  chainName: string,
  paths?: ChainProcessPaths
): Promise<string> {
  if (!validateHash(hash)) {
    throw new Error(`Invalid logo hash "${hash}"`);
  }

  const normalizedChain = validateChainName(chainName);
  const { overridesDir, tempLogoPath } = resolvePaths(paths);
  const blockchainsDir = resolve(overridesDir, 'blockchains');
  const logoFile = `${hash}.png`;

  const destDir = resolveSafeSubpath(blockchainsDir, normalizedChain);
  const destPath = resolveSafeSubpath(blockchainsDir, normalizedChain, logoFile);

  mkdirSync(blockchainsDir, { recursive: true });
  assertNotSymlinkIfExists(blockchainsDir);
  assertNotSymlinkIfExists(destDir);

  mkdirSync(destDir, { recursive: true });
  assertRealpathContained(blockchainsDir, destDir);

  assertNotSymlinkIfExists(destPath);
  copyFileSync(tempLogoPath, destPath);
  assertRealpathContained(blockchainsDir, destPath);

  return logoFile;
}

async function processChain(
  chainName: string,
  logoFile: string,
  paths?: ChainProcessPaths
): Promise<ProcessResult> {
  const { overrideJsonPath } = resolvePaths(paths);
  const manifest = loadOverrideManifest(overrideJsonPath);

  if (!manifest.blockchains) {
    manifest.blockchains = {};
  }

  const normalizedChain = validateChainName(chainName);
  if (!manifest.blockchains[normalizedChain]) {
    manifest.blockchains[normalizedChain] = {};
  }
  manifest.blockchains[normalizedChain].logo = logoFile;

  console.log(`Added blockchains.${normalizedChain}.logo override`);

  saveOverrideManifest(manifest, overrideJsonPath);

  return {
    success: true,
    hash: logoFile.replace('.png', ''),
    message: `Chain logo override processed: ${logoFile} for ${normalizedChain}`,
  };
}

export async function processIssue(
  form: ChainIssueForm,
  paths?: ChainProcessPaths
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
    const normalizedChain = validateChainName(form.chain_name);
    if (form.issue_number) {
      validateIssueNumber(form.issue_number);
    }

    validateImageFile(resolved.tempLogoPath);

    const hash = await computeFileHash(resolved.tempLogoPath);
    const logoFile = `${hash}.png`;

    console.log('Processing chain logo override...');
    console.log(`Logo hash: ${hash}`);

    await saveLogoFile(hash, normalizedChain, resolved);
    const result = await processChain(normalizedChain, logoFile, resolved);

    if (existsSync(resolved.tempLogoPath)) {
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
  const form: ChainIssueForm = {
    chain_name: process.env.CHAIN_NAME || '',
    description: process.env.DESCRIPTION || undefined,
    issue_number: process.env.ISSUE_NUMBER || undefined,
  };

  console.log('Processing chain logo override...');
  console.log(`Chain Name: ${form.chain_name}`);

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

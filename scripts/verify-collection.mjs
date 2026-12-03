#!/usr/bin/env node

/**
 * Verify collection YAML configs.
 *
 * Checks:
 * 1. YAML format and id uniqueness
 * 2. Repo names are valid and exist on GitHub
 * 3. Detects renamed repos and suggests fixes
 *
 * Usage:
 *   node scripts/verify-collection.mjs
 *   node scripts/verify-collection.mjs --fix-suggestions
 *   git diff --name-only -z BASE HEAD -- configs/collections | node scripts/verify-collection.mjs --changed-files
 *
 * Env:
 *   GITHUB_ACCESS_TOKENS  comma-separated GitHub tokens (optional, avoids rate limits)
 */

import { readFileSync, readdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { isRepositoryName, parseCollectionYaml } from './lib/collection-store.mjs';
import { createRepositoryChecker } from './lib/collection-verifier.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const collectionsDir = join(root, 'configs', 'collections');
const showFix = process.argv.includes('--fix-suggestions');

// --- GitHub API with token rotation ---
const tokens = (process.env.GITHUB_ACCESS_TOKENS || process.env.GITHUB_TOKEN || '')
  .split(',')
  .map(t => t.trim())
  .filter(Boolean);
const checkRepo = createRepositoryChecker(tokens);

// --- Main ---
const files = readdirSync(collectionsDir).filter(f => f.endsWith('.yml'));
const configs = files.map(f => {
  const text = readFileSync(join(collectionsDir, f), 'utf-8');
  return { file: f, ...parseCollectionYaml(text) };
});

console.log(`Loaded ${configs.length} collection configs.\n`);

const errors = [];
const renames = [];
const idsSeen = new Map(); // id -> filename

// Phase 1: Format & uniqueness checks
for (const config of configs) {
  // Check id uniqueness
  if (idsSeen.has(config.id)) {
    errors.push(`${config.file}: id ${config.id} conflicts with ${idsSeen.get(config.id)}`);
  } else {
    idsSeen.set(config.id, config.file);
  }

  // Check repo name format
  const dupes = new Set();
  for (const repo of config.items) {
    if (!isRepositoryName(repo)) {
      errors.push(`${config.file}: invalid repo name format "${repo}"`);
    }
    if (dupes.has(repo)) {
      errors.push(`${config.file}: duplicate repo "${repo}"`);
    }
    dupes.add(repo);
  }
}

if (errors.length) {
  for (const error of errors) console.error(error);
  process.exit(1);
}

// Phase 2: GitHub existence checks (batched with small delay to avoid rate limits)
const changedFiles = process.argv.includes('--changed-files')
  ? new Set(readFileSync(0, 'utf8').split('\0'))
  : null;
const checkedConfigs = changedFiles ? configs.filter(c => changedFiles.has('configs/collections/' + c.file)) : configs;
const allRepos = [...new Set(checkedConfigs.flatMap(c => c.items))];
console.log(`Checking ${allRepos.length} unique repos against GitHub API...\n`);

let checked = 0;
for (const repo of allRepos) {
  const result = await checkRepo(repo);
  checked++;
  if (checked % 50 === 0) console.log(`  ... checked ${checked}/${allRepos.length}`);

  if (!result.exists) {
    errors.push(`Repo not found on GitHub: ${repo}`);
  } else if (result.renamed) {
    const msg = result.newName
      ? `Repo renamed: ${repo} → ${result.newName}`
      : `Repo renamed: ${repo} (could not determine new name)`;
    errors.push(msg);
    if (result.newName) renames.push({ old: repo, new: result.newName });
  }

  // Small delay to be nice to GitHub API
  if (checked % 10 === 0) await new Promise(r => setTimeout(r, 100));
}

console.log(`\nChecked ${allRepos.length} repos.\n`);

if (errors.length > 0) {
  console.error(`❌ ${errors.length} error(s) found:\n`);
  for (const e of errors) console.error(`  ${e}`);

  if (showFix && renames.length > 0) {
    console.log(`\n💡 Fix suggestions:\n`);
    console.log(`cd ${collectionsDir}`);
    for (const r of renames) {
      const escaped = (s) => s.replace(/\//g, '\\/');
      console.log(`find . -name "*.yml" -exec sed -i '' 's/${escaped(r.old)}/${escaped(r.new)}/g' {} +`);
    }
  }

  process.exit(1);
}

console.log(`✅ Validated ${configs.length} collection configs and checked repository references in ${checkedConfigs.length}.`);
process.exit(0);

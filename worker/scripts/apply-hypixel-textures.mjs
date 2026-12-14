#!/usr/bin/env node
/**
 * Build-time ingest: bakes the item art in Hypixel's SkyBlock resource pack
 * (https://api.hypixel.net/v2/resources/packs) into frontend/public/images/ for every weapon, armor
 * piece, equipment piece, pet item, Power Stone, accessory, reforge stone and gemstone the app shows.
 *
 * The API only serves the pack as one zip, so this downloads it once and keeps the results as
 * committed files. Re-run it and rebuild the frontend to pick up pack updates; it overwrites whatever
 * icon an item had before, including head renders from apply-skull-head-icons.mjs.
 *
 * Hypixel's item list (https://api.hypixel.net/v2/resources/skyblock/items) names the exact pack model
 * of each item in `item_model`, so nothing is matched by guesswork. Items missing from that list, or
 * listed without a model, use the pack definition named after their id, with the tier appended for
 * the one item whose art depends on it (SAFARI_BELT). Anything still unmatched has no pack art and
 * keeps its head render or plain Minecraft icon (frontend/src/components/WeaponIcon.jsx).
 *
 * Requires cwebp (`brew install webp`).
 *
 * Usage: node apply-hypixel-textures.mjs
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IMAGES_DIR = path.join(__dirname, '..', '..', 'frontend', 'public', 'images');
const DATA_DIR = path.join(__dirname, '..', 'src', 'data');

const NEU_REFORGESTONES_URL = 'https://raw.githubusercontent.com/NotEnoughUpdates/NotEnoughUpdates-REPO/master/constants/reforgestones.json';
const NAMESPACE = 'hypixel_skyblock:';

// The 6 gemstone types the calculator's Gemstone slots feature supports -
// see frontend/src/lib/gemstoneData.js.
const GEMSTONE_IDS = ['RUBY', 'JASPER', 'SAPPHIRE', 'AMETHYST', 'ONYX', 'OPAL'];
const GEMSTONE_TIERS = ['ROUGH', 'FLAWED', 'FINE', 'FLAWLESS', 'PERFECT'];

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

async function downloadTo(url, destPath) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  writeFileSync(destPath, Buffer.from(await res.arrayBuffer()));
}

// Walks an item definition's predicate tree down to the model an idle item shows in an inventory
// slot: the "gui" case, the off side of a condition (not drawn, not on cooldown), the first layer of
// a composite. Throws on a predicate type it doesn't know rather than baking the wrong art.
function resolveModelRef(node) {
  const type = node.type.replace('minecraft:', '');
  if (type === 'model') return node.model;
  if (type === 'condition') return resolveModelRef(node.on_false);
  if (type === 'select') {
    const guiCase = node.cases.find((c) => [c.when].flat().includes('gui'));
    return resolveModelRef(guiCase ? guiCase.model : node.fallback || node.cases[0].model);
  }
  if (type === 'range_dispatch') return resolveModelRef(node.fallback || node.entries[0].model);
  if (type === 'composite') return resolveModelRef(node.models[0]);
  throw new Error(`Unknown item model type "${node.type}"`);
}

// `modelPath` is an item_model without its namespace, such as "item/power_stones/beating_heart".
function resolveTexturePath(modelPath, packDir) {
  const def = JSON.parse(readFileSync(path.join(packDir, 'items', `${modelPath}.json`), 'utf8'));
  const modelRef = resolveModelRef(def.model).replace(NAMESPACE, '');
  const model = JSON.parse(readFileSync(path.join(packDir, 'models', `${modelRef}.json`), 'utf8'));
  return path.join(packDir, 'textures', `${model.textures.layer0.replace(NAMESPACE, '')}.png`);
}

function bake(texturePath, outPath) {
  // An animated texture stacks its frames vertically; the icon is the first one.
  const width = readFileSync(texturePath).readUInt32BE(16);
  const crop = existsSync(`${texturePath}.mcmeta`) ? ['-crop', '0', '0', width, width] : [];
  execFileSync('cwebp', ['-quiet', '-z', '9', ...crop, texturePath, '-o', outPath].map(String));
}

async function main() {
  const [{ packs }, { items }, reforgeStones] = await Promise.all([
    fetchJson('https://api.hypixel.net/v2/resources/packs'),
    fetchJson('https://api.hypixel.net/v2/resources/skyblock/items'),
    fetchJson(NEU_REFORGESTONES_URL),
  ]);
  const skyblockPack = packs.find((p) => p.id === 'SkyBlock');
  if (!skyblockPack) throw new Error('No "SkyBlock" pack in API response');
  // Highest packFormat = newest Minecraft version this pack targets.
  const latest = skyblockPack.versions.slice().sort((a, b) => b.packFormat - a.packFormat)[0];
  console.log(`Using pack format ${latest.packFormat}: ${latest.url}`);

  const workDir = mkdtempSync(path.join(tmpdir(), 'hypixel-pack-'));
  const zipPath = path.join(workDir, 'pack.zip');
  await downloadTo(latest.url, zipPath);
  execFileSync('unzip', ['-q', zipPath, '-d', workDir]);
  const packDir = path.join(workDir, 'assets', 'hypixel_skyblock');

  const modelById = new Map(
    items.filter((i) => i.item_model?.startsWith(NAMESPACE)).map((i) => [i.id, i.item_model.slice(NAMESPACE.length)]),
  );
  const definitionByName = new Map();
  for (const file of readdirSync(path.join(packDir, 'items'), { recursive: true })) {
    if (file.endsWith('.json')) definitionByName.set(path.basename(file, '.json').toUpperCase(), file.slice(0, -'.json'.length));
  }

  const targets = [];
  for (const file of ['weapons', 'armor', 'equipment', 'petItems', 'powerStones', 'accessories']) {
    for (const item of JSON.parse(readFileSync(path.join(DATA_DIR, `${file}.json`), 'utf8'))) {
      targets.push({ group: file, id: item.id, tier: item.tier, out: `skyblock/${item.id}` });
    }
  }
  for (const { internalName: id } of Object.values(reforgeStones)) {
    targets.push({ group: 'reforgeStones', id, out: `reforgestones/${id.toLowerCase()}` });
  }
  for (const gem of GEMSTONE_IDS) {
    for (const tier of GEMSTONE_TIERS) targets.push({ group: 'gemstones', id: `${tier}_${gem}_GEM`, out: `gemstones/${gem}_${tier}` });
  }

  for (const dir of ['skyblock', 'reforgestones', 'gemstones']) mkdirSync(path.join(IMAGES_DIR, dir), { recursive: true });
  const tally = {};
  for (const { group, id, tier, out } of targets) {
    tally[group] ??= { baked: 0, total: 0 };
    tally[group].total++;
    const modelPath = modelById.get(id) || definitionByName.get(id) || definitionByName.get(`${id}_${tier}`);
    if (!modelPath) continue;
    bake(resolveTexturePath(modelPath, packDir), path.join(IMAGES_DIR, `${out}.webp`));
    tally[group].baked++;
  }

  rmSync(workDir, { recursive: true, force: true });
  for (const [group, { baked, total }] of Object.entries(tally)) console.log(`  ${group}: ${baked}/${total} have pack art`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

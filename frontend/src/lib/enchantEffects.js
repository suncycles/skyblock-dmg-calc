/* Per-level enchant effect text from NEU-REPO's enchanted-book item files (items/{ID};{level}.json).
   The primary source is the Worker's cache (enchantsMeta.levelData, merged into the `enchants`
   object /api/items returns), so a page load never blocks on raw.githubusercontent.com. Falls back
   to fetching directly only when the server cache is missing an id - a new enchant, or a degraded
   refresh. */

const NEU_ITEMS_BASE = 'https://raw.githubusercontent.com/NotEnoughUpdates/NotEnoughUpdates-REPO/master/items';
// A safety ceiling, never the primary probe target - see probeLevels below. NEU-REPO's
// enchants.json ships max_xp_table_levels, but that is the enchant TABLE's cap rather than the
// achievable max: Power and Sharpness both have real level 7 files despite a table cap of 5, since
// anvil-combining pushes some enchants past it. Used as a head start, always extended when the top
// of the range succeeds.
const MAX_PROBE_LEVEL = 10;

const levelsCache = new Map(); // enchantId -> Promise<Array<{level, lore}>>
const PERSIST_PREFIX = 'enchantLevels:';

// NEU-REPO's per-level lore is static, so a resolved probe is kept across page loads; without it
// every hard reload re-probes up to 10 requests per enchant on the Optimizer's critical path. Only
// successful, non-empty probes are persisted: an empty result is more often a transient network
// failure than a real "no levels exist", and caching that would break the enchant permanently.
function loadPersistedLevels(id) {
  try {
    const raw = localStorage.getItem(PERSIST_PREFIX + id);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function savePersistedLevels(id, levels) {
  if (levels.length === 0) return;
  try {
    localStorage.setItem(PERSIST_PREFIX + id, JSON.stringify(levels));
  } catch {
    // localStorage full or unavailable (private browsing) - in-memory cache still covers this session
  }
}

// Mirrors worker/src/index.js's fetchEnchantLevel: a 404 is the only response meaning the level
// doesn't exist, while a rate-limit, 5xx or dropped connection would otherwise truncate the enchant.
// Not retried, since the usual cause is throttling and retrying adds load; reports UNKNOWN instead,
// so a partial probe is used but never persisted as complete.
const LEVEL_UNKNOWN = Symbol('enchant-level-unknown');

async function fetchLevel(fileId, level) {
  const url = `${NEU_ITEMS_BASE}/${encodeURIComponent(`${fileId};${level}`)}.json`;
  try {
    const res = await fetch(url);
    if (res.status === 404) return null;
    if (res.ok) {
      const data = await res.json();
      return { level, lore: data.lore || [] };
    }
    return LEVEL_UNKNOWN;
  } catch {
    return LEVEL_UNKNOWN;
  }
}

// Case varies in NEU's own data (every key lowercase except "PROSECUTE") - check as given, then
// both cases, rather than assuming one.
function lookupMaxTableLevel(enchantsMeta, fileId) {
  const table = enchantsMeta?.max_xp_table_levels;
  if (!table) return 0;
  return table[fileId] ?? table[fileId.toLowerCase()] ?? table[fileId.toUpperCase()] ?? 0;
}

// Starts at the enchant table's known max rather than guessing 10, which removes the guaranteed
// 404s beyond it on a cold cache. That max understates a few enchants (Power and Sharpness reach
// VII), so it is never treated as a ceiling: probing continues one level past the last success, at
// one request per extra level instead of a blind batch of 10.
async function probeLevels(fileId, enchantsMeta) {
  let level = Math.max(lookupMaxTableLevel(enchantsMeta, fileId), 1);
  const results = await Promise.all(Array.from({ length: level }, (_, i) => fetchLevel(fileId, i + 1)));
  const top = () => results[results.length - 1];
  while (top() && top() !== LEVEL_UNKNOWN && level < MAX_PROBE_LEVEL) {
    level += 1;
    results.push(await fetchLevel(fileId, level));
  }
  // `complete` gates persistence: a truncated list must not reach localStorage, where it would
  // outlive the outage that caused it and cap the enchant indefinitely.
  const complete = !results.includes(LEVEL_UNKNOWN);
  const found = results.filter((r) => r && r !== LEVEL_UNKNOWN);
  if (found.length > 0) return { levels: found, complete };
  // The head start assumes levels begin at 1, which fails for an enchant dropped pre-leveled with no
  // lower levels: "The One" has data only at ULTIMATE_THE_ONE;4 and ;5, so starting at 1 finds
  // nothing and gives up before trying 4. Falls back to a blind sweep up to the ceiling only when
  // the head start found nothing, so the common case costs no extra requests.
  const fullSweep = await Promise.all(Array.from({ length: MAX_PROBE_LEVEL }, (_, i) => fetchLevel(fileId, i + 1)));
  return {
    levels: fullSweep.filter((r) => r && r !== LEVEL_UNKNOWN),
    complete: !fullSweep.includes(LEVEL_UNKNOWN),
  };
}

// Mirrors the worker's ENCHANT_FILE_ID_ALIASES - aliases NEU's own mapping tables miss. Duplex is
// filed under its pre-rename id ULTIMATE_REITERATE.
const ENCHANT_FILE_ID_ALIASES = { ultimate_duplex: 'ULTIMATE_REITERATE' };

// Resolves a category-list enchant id to its real NEU item file id when they differ (e.g. "dragon_tracer" -> "AIMING").
function resolveAlternateFileId(enchantsMeta, id) {
  const alias = ENCHANT_FILE_ID_ALIASES[id.toLowerCase()];
  if (alias) return alias;
  const mapItem = (enchantsMeta && enchantsMeta.enchant_mapping_item) || [];
  const mapId = (enchantsMeta && enchantsMeta.enchant_mapping_id) || [];
  const key = id.toLowerCase();
  for (let i = 0; i < mapId.length; i++) {
    if (mapId[i].toLowerCase() === key) return mapItem[i].toUpperCase();
    if (mapItem[i].toLowerCase() === key) return mapId[i].toUpperCase();
  }
  return null;
}

// Venomous' numbers (walk speed reduction %, damage %/s per hit) are hardcoded: NEU-REPO's data is
// stale, carrying pre-rebalance values for 1-6 and no level 7 at all, so this bypasses the fetch
// rather than surfacing wrong or missing data.
const VENOMOUS_LEVELS = [
  { walkSpeed: 2, damage: 0.2 },
  { walkSpeed: 4, damage: 0.4 },
  { walkSpeed: 6, damage: 0.6 },
  { walkSpeed: 8, damage: 0.8 },
  { walkSpeed: 12, damage: 1.2 },
  { walkSpeed: 15, damage: 1.6 },
  { walkSpeed: 20, damage: 2 },
];

// The real "deals +X% of your damage per second per hit" number for a Venomous level - used by
// damageSources.js's proc-damage calculation, same source of truth as the tooltip lore above.
export function getVenomousDamagePercent(level) {
  return VENOMOUS_LEVELS[level - 1]?.damage ?? null;
}

function buildVenomousLevels() {
  return VENOMOUS_LEVELS.map(({ walkSpeed, damage }, i) => {
    const level = i + 1;
    return {
      level,
      lore: [
        `§9Venomous ${toRoman(level)}`,
        `§7Reduces the target's walk speed`,
        `§7by §a${walkSpeed}% §7and deals §2+${damage}% §7of`,
        `§7your damage per second per hit,`,
        `§7stacking globally up to §240`,
        `§7hits. Lasts §65s§7.`,
      ],
    };
  });
}

// Fetches every existing level for an enchant with its real lore. Cached per enchant id. Checks
// the Worker's server-side cache first (instant, no network) before falling back to live probing.
export function fetchEnchantLevels(id, enchantsMeta) {
  if (id.toLowerCase() === 'venomous') return Promise.resolve(buildVenomousLevels());
  const levels = fetchCatalogEnchantLevels(id, enchantsMeta);
  return id.toLowerCase() === 'smoldering' ? levels.then(withSmolderingSix) : levels;
}

// Smoldering VI (0.27.3, user-confirmed 40%) isn't in NEU-REPO yet: built from V's lore with the new
// number. Once the catalog carries VI it is used as-is.
// shortcut: the 40% is hardcoded here, drop this when NEU-REPO has Smoldering VI.
function withSmolderingSix(levels) {
  const five = levels.find((l) => l.level === 5);
  if (!five || levels.some((l) => l.level === 6)) return levels;
  const lore = five.lore.map((line) => {
    const plain = line.replace(/§./g, '').trim();
    if (plain === 'Smoldering V') return line.replace('Smoldering V', 'Smoldering VI');
    return line.replace('30%', '40%');
  });
  return [...levels, { level: 6, lore }];
}

function fetchCatalogEnchantLevels(id, enchantsMeta) {

  // A server entry is only trustworthy when the worker finished probing it - an id on the
  // incomplete list is served short, so fall through to a live probe instead of capping the
  // enchant at whatever the throttled rebuild happened to reach.
  const key = id.toLowerCase();
  const serverIncomplete = (enchantsMeta?.levelDataIncomplete || []).includes(key);
  const serverLevels = enchantsMeta?.levelData?.[key];
  if (serverLevels && !serverIncomplete) return Promise.resolve(serverLevels);

  if (levelsCache.has(id)) return levelsCache.get(id);

  const persisted = loadPersistedLevels(id);
  if (persisted) {
    const promise = Promise.resolve(persisted);
    levelsCache.set(id, promise);
    return promise;
  }

  const promise = (async () => {
    let result = await probeLevels(id.toUpperCase(), enchantsMeta);
    if (result.levels.length === 0) {
      const altFileId = resolveAlternateFileId(enchantsMeta, id);
      if (altFileId) result = await probeLevels(altFileId, enchantsMeta);
    }
    // An incomplete probe is used for this render but neither persisted nor memoized, so the next
    // call retries instead of freezing an outage into a permanently short enchant list. Falls back
    // to the worker's own (also short) copy if the live probe got nothing at all.
    if (!result.complete) {
      levelsCache.delete(id);
      return result.levels.length > 0 ? result.levels : serverLevels || [];
    }
    savePersistedLevels(id, result.levels);
    return result.levels;
  })();

  levelsCache.set(id, promise);
  return promise;
}

// Finds the level-name line (ends in a roman numeral) rather than assuming it's always line 0.
function findNameLineIndex(lore) {
  for (let i = 0; i < lore.length; i++) {
    const plain = lore[i].replace(/§./g, '').trim();
    if (ROMAN.slice(1).some((r) => plain.endsWith(` ${r}`))) return i;
  }
  return 0;
}

// The description block runs from just after the name line until the next blank line.
export function extractDescriptionLines(lore) {
  const nameIdx = findNameLineIndex(lore);
  const lines = [];
  for (let i = nameIdx + 1; i < lore.length; i++) {
    if (lore[i] === '') break;
    lines.push(lore[i]);
  }
  return lines;
}

// Merges two same-shaped lore lines, replacing differing numeric runs with "min...max".
// Lookbehind excludes a digit-valued §-color-code (e.g. the "9" in "§910%") from being read
// as part of the adjacent real number.
function numericDiffMerge(lineMin, lineMax) {
  const re = /(?<!§)\d+(?:[.,]\d+)?/g;
  const numsMin = [...lineMin.matchAll(re)];
  const numsMax = [...lineMax.matchAll(re)];
  if (numsMin.length === 0 || numsMin.length !== numsMax.length) return lineMin;

  let result = '';
  let cursor = 0;
  for (let i = 0; i < numsMin.length; i++) {
    const a = numsMin[i];
    const b = numsMax[i];
    result += lineMin.slice(cursor, a.index);
    result += a[0] === b[0] ? a[0] : `${a[0]}...${b[0]}`;
    cursor = a.index + a[0].length;
  }
  result += lineMin.slice(cursor);
  return result;
}

// Builds the enchant-list hover tooltip's effect lines: the level-1 description with level-scaling numbers expanded to a min...max range.
export function buildEffectLines(levels) {
  if (!levels || levels.length === 0) return null;
  const first = levels[0];
  const last = levels[levels.length - 1];
  const descMin = extractDescriptionLines(first.lore);
  const descMax = extractDescriptionLines(last.lore);
  if (descMin.length !== descMax.length) return descMin;
  return descMin.map((line, i) => numericDiffMerge(line, descMax[i]));
}

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

export function toRoman(level) {
  return ROMAN[level] || String(level);
}

// These level up through use, so NEU-REPO only has a level I book and their recorded maxLevel is 1.
// Each of those books lists its tiers up to X.
const LEVELED_BY_USE = new Set(['absorb', 'champion', 'compact', 'cultivating', 'expertise', 'hecatomb', 'toxophilite']);

// Tiers left before max, which is what colors an enchant: 0 chroma, 1 gold, more is dark blue.
export function tiersBelowMax({ id, level, maxLevel }) {
  return (LEVELED_BY_USE.has(id.toLowerCase()) ? 10 : maxLevel) - level;
}

// Maps weapon/armor categories to NEU-REPO's own enchant-category keys where they differ (mostly Dungeon-prefixed variants).
const ENCHANT_CATEGORY_ALIASES = {
  'DUNGEON SWORD': 'SWORD',
  'THE WYLD SWORD': 'SWORD',
  WAND: 'SWORD', // Wands/Staffs take Sword enchants in the real game
  'DUNGEON BOW': 'BOW',
  'DUNGEON LONGSWORD': 'LONGSWORD',
  'DUNGEON HELMET': 'HELMET',
  'DUNGEON CHESTPLATE': 'CHESTPLATE',
  'DUNGEON LEGGINGS': 'LEGGINGS',
  'DUNGEON BOOTS': 'BOOTS',
  'DUNGEON NECKLACE': 'NECKLACE',
  'DUNGEON CLOAK': 'CLOAK',
  'DUNGEON BELT': 'BELT',
  'DUNGEON GLOVES': 'GLOVES',
};

export function resolveEnchantCategory(category) {
  return ENCHANT_CATEGORY_ALIASES[category] || category;
}

// Enchants NEU-REPO's per-category lists are missing entirely (not just filed under an alternate id).
const MISSING_CATEGORY_ENCHANTS = {
  HELMET: ['ultimate_habanero_tactics'],
  CHESTPLATE: ['ultimate_habanero_tactics'],
  LEGGINGS: ['ultimate_habanero_tactics'],
  BOOTS: ['ultimate_habanero_tactics'],
};

// The inverse of MISSING_CATEGORY_ENCHANTS: enchants NEU-REPO's per-category lists wrongly include.
// Neither Chimera nor Swarm can be applied to a Bow in-game, though NEU-REPO's BOW list carries
// both 'ultimate_chimera' and 'ultimate_swarm'.
const EXCLUDED_CATEGORY_ENCHANTS = {
  BOW: ['ultimate_chimera', 'ultimate_swarm'],
};

// Same {enchants: {CATEGORY: [ids]}} shape as itemData.enchants, patched with
// MISSING_CATEGORY_ENCHANTS/EXCLUDED_CATEGORY_ENCHANTS.
export function getCategoryEnchantIds(enchantsMeta, category) {
  const base = (enchantsMeta && enchantsMeta.enchants && enchantsMeta.enchants[category]) || [];
  const missing = (MISSING_CATEGORY_ENCHANTS[category] || []).filter((id) => !base.includes(id));
  const combined = missing.length > 0 ? [...base, ...missing] : base;
  const excluded = EXCLUDED_CATEGORY_ENCHANTS[category];
  return excluded ? combined.filter((id) => !excluded.includes(id)) : combined;
}

// Enchant ids whose real display name titleCaseEnchantId's default rule gets wrong.
const DISPLAY_NAME_OVERRIDES = {
  ultimate_wise: 'Ultimate Wise',
  ultimate_reiterate: 'Duplex',
  syphon: 'Drain',
  aiming: 'Dragon Tracer',
  dragon_hunter: 'Gravity',
  magmarizer: 'Pyroclasm',
};

// "ultimate_duplex" is a dead category-list entry with no real item data behind it - hidden rather than shown as a broken slot.
const HIDDEN_ENCHANT_IDS = new Set(['ultimate_duplex']);

export function isHiddenEnchant(id) {
  return HIDDEN_ENCHANT_IDS.has(id.toLowerCase());
}

// Strips the "ultimate_" prefix before title-casing, except for the overrides above.
export function titleCaseEnchantId(id) {
  const key = id.toLowerCase();
  if (DISPLAY_NAME_OVERRIDES[key]) return DISPLAY_NAME_OVERRIDES[key];
  const stripped = key.startsWith('ultimate_') ? key.slice(9) : key;
  return stripped
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function isUltimateEnchant(id) {
  return id.toLowerCase().startsWith('ultimate_');
}

// Short 3-letter badge for an enchant slot on EnchantList.jsx - first 3 letters of its display name
// without "Ultimate ", lowercased. Also the tag on optimizer.js's item swap labels.
export function getEnchantCaption(id) {
  const key = id.toLowerCase();
  if (key === 'ultimate_one_for_all') return 'ofa';
  return titleCaseEnchantId(id).replace(/^Ultimate /, '').replace(/[^A-Za-z]/g, '').slice(0, 3).toLowerCase();
}

// Normalizes an enchant's own "Conflicts:" lore names to the canonical display name titleCaseEnchantId produces.
const CONFLICT_NAME_ALIASES = { Syphon: 'Drain', 'Triple-Strike': 'Triple Strike' };

// Parses the "Conflicts:" lore block into a plain list of canonical display names.
function parseConflictNames(lore) {
  const idx = lore.findIndex((line) => line.includes('Conflicts:'));
  if (idx === -1) return [];
  const names = [];
  for (let i = idx + 1; i < lore.length; i++) {
    const line = lore[i];
    if (line === '') break;
    const plain = line.replace(/§./g, '').replace(/^-\s*/, '').trim();
    if (plain) names.push(CONFLICT_NAME_ALIASES[plain] || plain);
  }
  return names;
}

// Returns the applied {id, level, maxLevel} entries that would be removed if `id` were applied
// - used both for the "X will be removed" warning and to actually remove them on selection.
// Handles lore "Conflicts:" lists, ultimate-enchant slot replacement, and One For All's
// "removes every other enchant" rule (both directions).
export function computeConflictingEntries(id, lore, modifiers) {
  if (!modifiers) return [];
  const key = id.toLowerCase();
  const appliedNormals = modifiers.hexEnchantments || [];
  const appliedUltimate = modifiers.ultimateEnchantment;
  const seen = new Set();
  const result = [];
  function add(entry) {
    if (!entry || seen.has(entry.id)) return;
    seen.add(entry.id);
    result.push(entry);
  }

  if (key === 'ultimate_one_for_all') {
    appliedNormals.forEach(add);
    if (appliedUltimate && appliedUltimate.id.toLowerCase() !== key) add(appliedUltimate);
    return result;
  }

  const conflictNames = parseConflictNames(lore);
  if (conflictNames.length > 0) {
    appliedNormals.forEach((e) => {
      if (conflictNames.includes(titleCaseEnchantId(e.id))) add(e);
    });
  }

  if (isUltimateEnchant(id) && appliedUltimate && appliedUltimate.id.toLowerCase() !== key) {
    add(appliedUltimate);
  }

  if (appliedUltimate && appliedUltimate.id.toLowerCase() === 'ultimate_one_for_all') {
    add(appliedUltimate);
  }

  return result;
}

export function computeConflictWarnings(id, lore, modifiers) {
  return computeConflictingEntries(id, lore, modifiers).map((e) => titleCaseEnchantId(e.id));
}

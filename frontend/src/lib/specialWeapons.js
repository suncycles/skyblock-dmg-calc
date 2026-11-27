/* Weapon-specific ability mechanics outside the generic Books/Gemstones/Reforges pipeline: each is
   one player-supplied number scaling a bonus baked into that weapon's own lore. Only these ids show
   the Special button.

   Midas' Sword/Staff's Greed ability is approximated as linear from 0 coins and 0 bonus to the price
   cap and max bonus, Hypixel having never published the real curve. Daedalus Blade's and Emerald
   Blade's formulas are stated in their own lore. */

import { FRAGGED_BASE_IDS, ALPHA_WOLF_SLAYER_DAMAGE_PER_LEVEL } from './alphaSvenT5';

const SPECIAL_COLOR = 'b'; // aqua - distinct from Books (e), Art of War (6), Reforges (9), Gemstones (d)

// Daedalus Blade's Taming-level Damage bonus (its pet-stat-copy half isn't modeled).
const DAEDALUS_TAMING_DAMAGE_PER_LEVEL = { DAEDALUS_AXE: 4, STARRED_DAEDALUS_AXE: 5 };

export function computeDaedalusTamingBonus(itemId, tamingLevel) {
  const rate = DAEDALUS_TAMING_DAMAGE_PER_LEVEL[itemId];
  if (!rate || !tamingLevel) return {};
  return { damage: rate * tamingLevel };
}

// "+X Damage per Wolf Slayer level": Pooch Sword's lore states +20/level outright, and Shaman
// Sword carries the same mechanic at +10/level though its lore mentions only a Wolf Slayer 3 gate.
// Pooch's wolf-mob multiplier is hardcoded separately in lib/damageSources.js.
const WOLF_SLAYER_DAMAGE_PER_LEVEL = { POOCH_SWORD: 20, SHAMAN_SWORD: 10 };

// `alpha` is the Sven T5 switch (lib/alphaSvenT5.js): Edible Mace gains the mechanic, and a Fragged
// Pooch Sword keeps its base's rate.
export function computeWolfSlayerLevelBonus(itemId, wolfSlayerLevel, alpha = false) {
  const id = FRAGGED_BASE_IDS[itemId] || itemId;
  const rate = WOLF_SLAYER_DAMAGE_PER_LEVEL[id] ?? (alpha ? ALPHA_WOLF_SLAYER_DAMAGE_PER_LEVEL[id] : undefined);
  if (!rate || !wolfSlayerLevel) return {};
  return { damage: rate * wolfSlayerLevel };
}

export const SPECIAL_WEAPON_CONFIG = {
  // Real max combined Bestiary tier count across every trackable Mythological mob is 230.
  DAEDALUS_AXE: {
    kind: 'bestiary',
    perTierDamagePercent: 1,
    perTierMagicFind: 0.2,
    inputLabel: 'Combined Mythological Bestiary Tiers',
    max: 230,
  },
  STARRED_DAEDALUS_AXE: {
    kind: 'bestiary',
    perTierDamagePercent: 1.5,
    perTierMagicFind: 0.3,
    inputLabel: 'Combined Mythological Bestiary Tiers',
    max: 230,
  },
  MIDAS_SWORD: {
    kind: 'midasSword',
    maxBonus: 120,
    priceCap: 50_000_000,
    inputLabel: 'Price Paid at Dark Auction (coins)',
  },
  STARRED_MIDAS_SWORD: {
    kind: 'midasSword',
    maxBonus: 225,
    priceCap: 250_000_000,
    inputLabel: 'Price Paid at Dark Auction (coins)',
  },
  MIDAS_STAFF: {
    kind: 'midasStaff',
    maxBonus: 26_000,
    priceCap: 100_000_000,
    inputLabel: 'Price Paid at Dark Auction (coins)',
  },
  STARRED_MIDAS_STAFF: {
    kind: 'midasStaff',
    maxBonus: 34_000,
    priceCap: 500_000_000,
    inputLabel: 'Price Paid at Dark Auction (coins)',
  },
  EMERALD_BLADE: {
    kind: 'emeraldBlade',
    purseCap: 2_000_000_000,
    inputLabel: 'Coins in Purse',
  },
  // Not a weapon (it's the LEGENDARY HELMET Crown of Avarice), but its Overindulgence
  // ability is the same single-number-scales-a-lore-value shape, so it reuses this mechanism.
  CROWN_OF_AVARICE: {
    kind: 'crownOfAvarice',
    magicFindPerDigit: 2.5,
    damagePercentPerDigit: 1.5,
    inputLabel: 'Coins Consumed',
  },
  // David's Cloak has no published Strength formula, so it is a directly entered value. Its rarity
  // isn't fixed either - it upgrades through Hunting milestones rather than a recomb - so it also
  // gets a rarity picker, which corrects the tooltip tier and the gemstone and reforge scaling.
  // Rift Necklace: its stats grow with the account's Timecharms (user-provided table, 2026-11-17; 8 is
  // the catalog's own 8/8 line). Defaults to 8, the catalog item, when nothing is known.
  RIFT_NECKLACE_OUTSIDE: {
    kind: 'riftTimecharms',
    max: 8,
    defaultValue: 8,
    inputLabel: 'Timecharms',
    placeholder: 'e.g. 8',
    statsByCharms: [
      null,
      { true_defense: 4, intelligence: 10 },
      { true_defense: 4, health: 20, intelligence: 20 },
      { true_defense: 4, strength: 5, health: 40, intelligence: 30 },
      { true_defense: 4, strength: 10, health: 60, intelligence: 40 },
      { true_defense: 4, strength: 15, health: 80, defense: 15, intelligence: 50 },
      { true_defense: 4, strength: 20, health: 100, defense: 25, intelligence: 65 },
      { true_defense: 4, strength: 25, health: 100, defense: 30, intelligence: 75 },
      { true_defense: 4, strength: 25, health: 150, defense: 30, intelligence: 85 },
    ],
  },
  DAVIDS_CLOAK: {
    kind: 'flatStrength',
    max: 50,
    // Used while nothing is entered; an import reads the real number from the cloak's lore. User-set.
    defaultValue: 50,
    inputLabel: 'Base Strength Adjustment',
    placeholder: 'e.g. 50',
    rarities: ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY', 'MYTHIC'],
  },
};

export function getSpecialConfig(weaponId) {
  return (weaponId && SPECIAL_WEAPON_CONFIG[weaponId]) || null;
}

function linearBonus(value, cap, maxBonus) {
  const clamped = Math.max(0, Math.min(value || 0, cap));
  return cap > 0 ? Math.round((clamped / cap) * maxBonus) : 0;
}

export function computeSpecialBonus(config, value) {
  if (!config) return 0;
  const v = Math.max(0, (value ?? config.defaultValue) || 0);
  switch (config.kind) {
    case 'bestiary':
      return +(v * config.perTierDamagePercent).toFixed(1);
    case 'midasSword':
    case 'midasStaff':
      return linearBonus(v, config.priceCap, config.maxBonus);
    case 'emeraldBlade':
      return +(2.5 * Math.min(v, config.purseCap) ** 0.25).toFixed(1);
    case 'crownOfAvarice':
      // Digit count of coins consumed - 0 has 0 digits.
      return v === 0 ? 0 : Math.floor(Math.log10(v)) + 1;
    case 'flatStrength':
      return Math.min(v, config.max);
    case 'riftTimecharms':
      return Math.min(Math.max(v, 1), config.max);
    default:
      return 0;
  }
}

// Crown of Avarice's two per-digit bonuses, derived from the digit count computeSpecialBonus returns.
export function crownOfAvariceStats(config, digits) {
  return {
    magicFind: +(digits * config.magicFindPerDigit).toFixed(2),
    damageMultiplier: +(1 + (digits * config.damagePercentPerDigit) / 100).toFixed(3),
  };
}

// Midas Sword/Staff's lore has no live "Price Paid" counter - inserted as its own paragraph before the "This item can be reforged!" footer.
function insertPriceCounterLine(lore, value) {
  const reforgeIdx = lore.findIndex((l) => l.includes('This item can be reforged'));
  const line = `§7Price Paid: §6${Math.max(0, value || 0).toLocaleString('en-US')}`;
  const insertAt = reforgeIdx > 0 && lore[reforgeIdx - 1] === '' ? reforgeIdx - 1 : reforgeIdx;
  if (insertAt === -1) return [...lore, '', line];
  return [...lore.slice(0, insertAt), '', line, ...lore.slice(insertAt)];
}

// {statKey: delta} for the two `special` kinds that feed a real STAT_LABELS line: Midas Sword's
// Greed Damage/Strength bonus and David's Cloak's Hunting-milestone Strength (`flatStrength`). The
// other kinds - bestiary, emeraldBlade, midasStaff, crownOfAvarice - only rewrite non-stat ability
// text. Shared with lib/itemStatTotals.js, so the hidden-base computation and this file's text
// rewrites agree on one value.
export function computeSpecialStatBonus(weaponId, value) {
  const config = getSpecialConfig(weaponId);
  if (!config) return {};
  const bonus = computeSpecialBonus(config, value);
  if (!bonus) return {};
  if (config.kind === 'midasSword') return { damage: bonus, strength: bonus };
  if (config.kind === 'flatStrength') return { strength: bonus };
  // The catalog lore already carries the 8/8 stats, so this is the difference down to `bonus` charms.
  if (config.kind === 'riftTimecharms') {
    const have = config.statsByCharms[bonus];
    const full = config.statsByCharms[config.max];
    const keys = new Set([...Object.keys(have), ...Object.keys(full)]);
    return Object.fromEntries([...keys].map((key) => [key, (have[key] || 0) - (full[key] || 0)]).filter(([, delta]) => delta));
  }
  return {};
}

// Patches each weapon's own live-value lore line in place (Daedalus's Bestiary Tiers, Emerald Blade's Current Damage Bonus, etc.).
export function applySpecialToLore(lore, weaponId, value) {
  const config = getSpecialConfig(weaponId);
  if (!config || !lore) return lore;
  const bonus = computeSpecialBonus(config, value);

  if (config.kind === 'bestiary') {
    const magicFind = +(Math.max(0, value || 0) * config.perTierMagicFind).toFixed(1);
    return lore.map((line) => {
      if (line.includes('Bestiary Tiers:')) return line.replace(/§3\d+$/, `§3${Math.max(0, value || 0)}`);
      // Real lore embeds a glyph right after the number - match on substring presence rather than adjacency.
      if (line.includes('+0%') && line.includes('Damage')) return line.replace('+0%', `+${bonus}%`);
      if (line.includes('+0') && line.includes('Magic Find')) return line.replace('+0', `+${magicFind}`);
      return line;
    });
  }

  if (config.kind === 'emeraldBlade') {
    return lore.map((line) =>
      line.includes('Current Damage Bonus:') ? line.replace(/[\d.]+$/, bonus.toFixed(1)) : line,
    );
  }

  if (config.kind === 'midasSword') {
    // The Damage and Strength bonus itself is folded into the leading number once, in
    // lib/itemStatTotals.js's hidden base via computeSpecialStatBonus; only the "Price paid" counter
    // line belongs to this function.
    return insertPriceCounterLine(lore, value);
  }

  if (config.kind === 'midasStaff') {
    const withCounter = insertPriceCounterLine(lore, value);
    if (!bonus) return withCounter;
    const insertIdx = withCounter.indexOf('');
    // No pre-existing "Ability Damage" line to merge into - inserted directly as the base value.
    const line = `§7Ability Damage Bonus: §${SPECIAL_COLOR}+${bonus}`;
    if (insertIdx === -1) return [...withCounter, line];
    return [...withCounter.slice(0, insertIdx), line, ...withCounter.slice(insertIdx)];
  }

  if (config.kind === 'riftTimecharms') {
    return lore.map((line) => line.replace(/\d+\/8 Timecharms/, `${bonus}/8 Timecharms`));
  }

  // flatStrength (David's Cloak) needs no lore rewrite: its Strength reaches the leading number
  // through lib/itemStatTotals.js's hidden base, which also inserts a new Strength line via
  // mergeStatIntoBase's fallback, David's Cloak having no pristine one.

  if (config.kind === 'crownOfAvarice') {
    const digits = bonus;
    if (!digits) return lore; // pristine lore already reads Coins Consumed: 0 / +1x Damage / +0 Magic Find
    const { magicFind, damageMultiplier } = crownOfAvariceStats(config, digits);
    return lore.map((line) => {
      if (line.includes('Coins Consumed:')) return line.replace(/§6\d+$/, `§6${Math.max(0, value || 0)}`);
      if (line.includes('+1x') && line.includes('Damage')) return line.replace('+1x', `+${damageMultiplier}x`);
      if (line.includes('+0') && line.includes('Magic Find')) return line.replace('+0', `+${magicFind}`);
      return line;
    });
  }

  return lore;
}

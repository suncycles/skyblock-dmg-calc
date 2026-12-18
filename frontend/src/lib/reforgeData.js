import { FRAGGED_BASE_IDS } from './slayerGear';
import { reforgeRarityFor } from './dungeonHeads';
/* Reforge stat tables come from NEU-REPO's constants/reforges.json (the ~50 "free" reforges
   the blacksmith can roll) and constants/reforgestones.json (the ~81 that need a specific
   reforge-stone item) - worker/src/index.js keeps these as two separate
   {[reforgeName]: {itemTypes, requiredRarities, reforgeStats}} maps, matching the real game's
   UI split.

   itemTypes is usually a plain string, but the two sources spell the same weapon type
   differently (reforges.json's "SWORD/ROD" vs reforgestones.json's "SWORD") -
   getApplicableReforges checks every spelling. A few item-exclusive reforges use
   {internalName: [...ids]} or {itemId: [...]} instead, matched against item.id directly
   rather than item.material (material is just this project's icon-fallback field, shared by
   many unrelated weapons, so matching on it produces false positives). */

// Maps our weapons/armor/equipment `category` values to every reforge-table itemTypes spelling that should match it.
const CATEGORY_TO_REFORGE_TYPES = {
  SWORD: ['SWORD/ROD', 'SWORD'],
  'DUNGEON SWORD': ['SWORD/ROD', 'SWORD'],
  'DUNGEON LONGSWORD': ['SWORD/ROD', 'SWORD'],
  'THE WYLD SWORD': ['SWORD/ROD', 'SWORD'],
  WAND: ['SWORD/ROD', 'SWORD'], // Wands/Staffs reforge off the same table as swords in the real game
  BOW: ['BOW'],
  'DUNGEON BOW': ['BOW'],
  HELMET: ['ARMOR', 'HELMET'],
  'DUNGEON HELMET': ['ARMOR', 'HELMET'],
  CHESTPLATE: ['ARMOR', 'CHESTPLATE'],
  'DUNGEON CHESTPLATE': ['ARMOR', 'CHESTPLATE'],
  LEGGINGS: ['ARMOR'],
  'DUNGEON LEGGINGS': ['ARMOR'],
  BOOTS: ['ARMOR'],
  'DUNGEON BOOTS': ['ARMOR'],
  NECKLACE: ['EQUIPMENT'],
  'DUNGEON NECKLACE': ['EQUIPMENT'],
  CLOAK: ['EQUIPMENT', 'CLOAK'],
  'DUNGEON CLOAK': ['EQUIPMENT', 'CLOAK'],
  BELT: ['EQUIPMENT', 'BELT'],
  'DUNGEON BELT': ['EQUIPMENT', 'BELT'],
  GLOVES: ['EQUIPMENT'],
  'DUNGEON GLOVES': ['EQUIPMENT'],
  // Same Gloves slot under a different tag word (Molten Bracelet, Luminous Bracelet, etc.).
  BRACELET: ['EQUIPMENT'],
};

// Stat-line label + color a reforge bonus renders with when annotating an item's tooltip.
export const STAT_LABELS = {
  damage: { label: 'Damage', color: 'c', isPercent: false },
  strength: { label: 'Strength', color: 'c', isPercent: false },
  crit_chance: { label: 'Crit Chance', color: '9', isPercent: true },
  crit_damage: { label: 'Crit Damage', color: '9', isPercent: true },
  intelligence: { label: 'Intelligence', color: 'b', isPercent: false },
  health: { label: 'Health', color: 'c', isPercent: false },
  defense: { label: 'Defense', color: 'a', isPercent: false },
  true_defense: { label: 'True Defense', color: 'f', isPercent: false },
  ferocity: { label: 'Ferocity', color: 'c', isPercent: false },
  magic_find: { label: 'Magic Find', color: 'a', isPercent: false },
  speed: { label: 'Speed', color: 'f', isPercent: false },
  // The game's lore says "Attack Speed:" (it was "Bonus Attack Speed:" once), and every `^label:`
  // lore match reads this label, so it stays the game's own word. Older text is renamed to it by
  // lib/itemStatTotals.js's normalizeAttackSpeedLabel.
  bonus_attack_speed: { label: 'Attack Speed', color: 'e', isPercent: true },
  ability_damage: { label: 'Ability Damage', color: 'a', isPercent: true },
};

// Exact-match reverse lookup (STAT_LABELS' display label -> internal statKey), shared by every
// caller that maps a lore line's label text back to its statKey (lib/dungeonize.js,
// lib/gemstones.js's stat-bonus extraction).
export function statKeyForLabel(label) {
  return Object.keys(STAT_LABELS).find((k) => STAT_LABELS[k].label === label) || null;
}

export function formatStatValue(statKey, value) {
  const meta = STAT_LABELS[statKey];
  const sign = value >= 0 ? '+' : '';
  return meta && meta.isPercent ? `${sign}${value}%` : `${sign}${value}`;
}

// Whether one specific reforge (an {itemTypes, requiredRarities, ...} entry from the reforges/
// reforgeStones tables) is real-game-applicable to a given item - matching itemTypes and
// requiring a rarity the item actually has. Factored out of getApplicableReforges below so
// BuildContext.jsx's Edit All broadcast (updateSlotModifiers) can run the same real check against
// each OTHER equipped piece before copying a reforge onto it - without this, Edit All could apply
// e.g. a Chestplate-exclusive reforge onto boots, or a Legendary-only reforge onto an Epic piece.
export function isReforgeApplicable(reforge, item) {
  if (!reforge || !item) return false;
  // Gemstone Gauntlet is a one-off - its real category is GAUNTLET (a mining tool, see
  // build-item-data.mjs), but it reforges off the same table as swords in-game. Matched by id
  // rather than folded into CATEGORY_TO_REFORGE_TYPES, since there's no general "Gauntlet" rule.
  const categoryTypes =
    item.id === 'GEMSTONE_GAUNTLET' ? ['SWORD/ROD', 'SWORD'] : CATEGORY_TO_REFORGE_TYPES[item.category] || [];
  const rarity = (reforgeRarityFor(item.id, item.tier) || '').toUpperCase();
  // No recognized rarity means treat as not-reforgeable rather than showing every reforge as applicable.
  if (!rarity) return false;

  const types = reforge.itemTypes;
  let matchesType;
  if (typeof types === 'string') {
    matchesType = categoryTypes.includes(types);
  } else if (types && typeof types === 'object') {
    const ids = types.internalName || types.itemId || [];
    // A fragged item takes its base item's stones: Coldfused lists only the plain Blaze daggers.
    matchesType = ids.includes(item.id) || ids.includes(FRAGGED_BASE_IDS[item.id]);
  } else {
    matchesType = false;
  }
  if (!matchesType) return false;
  if (!Array.isArray(reforge.requiredRarities) || !reforge.requiredRarities.includes(rarity)) return false;
  return true;
}

// Reforges applicable to a given weapon: matching itemTypes and requiring a rarity the item actually has.
export function getApplicableReforges(reforges, item) {
  if (!reforges || !item) return [];
  return Object.entries(reforges)
    .filter(([, r]) => isReforgeApplicable(r, item))
    .map(([name, r]) => ({ name, ...r }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// A reforge's stat bonus at a given item rarity, or null if not in its table.
// NEU-REPO's reforge tables name Attack Speed `attack_speed`; the app's key is bonus_attack_speed,
// so it is renamed here, the one place reforge stats are read.
export function getReforgeStatBonus(reforge, tier) {
  if (!reforge || !reforge.reforgeStats) return null;
  const stats = reforge.reforgeStats[(tier || '').toUpperCase()];
  if (!stats) return null;
  if (stats.attack_speed == null) return stats;
  const { attack_speed: attackSpeed, ...rest } = stats;
  return { ...rest, bonus_attack_speed: (rest.bonus_attack_speed || 0) + attackSpeed };
}

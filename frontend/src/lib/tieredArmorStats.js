// Dungeon mob-drop Item Quality. Every dungeon mob drop (Skeleton Master, Zombie Knight, Skeletor,
// Machine Gun Bow, ...: the 67 items Hypixel's public items list
// (https://api.hypixel.net/v2/resources/skyblock/items) flags dungeon_item with a `tiered_stats`
// table) takes its base stats from that table instead of the catalog's printed lore, which is the
// floor 1 row. Index = the copy's `ExtraAttributes.item_tier` (1-10, the floor it dropped from) - 1,
// scaled by its `baseStatBoostPercentage` quality (0-50, 50 = x1.5) and rounded up. Verified exactly
// against sammui's real Skeleton Master Chestplate (Health, Defense and Crit Damage matched Hypixel's
// own totals through the hiddenBase/Star/Catacombs Boost pipeline). Rarity never changes with
// quality: a mob drop keeps its base rarity (user-confirmed 2026-12-30).
// tieredStats.json is that table with Hypixel's stat names mapped to this app's keys; ability base
// damage (WEAPON_ABILITY_DAMAGE) is left out, it isn't a stat.
import TIERED_STATS from './tieredStats.json';

export const MAX_BASE_STAT_BOOST_PERCENTAGE = 50;
export const MAX_ITEM_TIER = 10;
// What the optimizer assumes for a suggested mob drop: the best possible copy (user-set 2026-12-30).
export const BEST_ITEM_QUALITY = { itemTier: MAX_ITEM_TIER, baseStatBoostPercentage: MAX_BASE_STAT_BOOST_PERCENTAGE };

// The scaled base value for one stat on one of the items above, or null when this item/stat has no
// table - callers then use the catalog's printed lore value. An unknown floor reads as floor 1, the
// row the catalog prints, so a quality set without a floor still applies.
// Ceil: tiered_stats crit_damage[9]=45 x 1.5 = 67.5, and the real item shows exactly 68.
export function computeTieredPristineStat(itemId, statKey, itemTier, baseStatBoostPercentage) {
  const row = TIERED_STATS[itemId]?.[statKey];
  if (!row) return null;
  // shortcut: a table shorter than 10 floors (Crypt Bow's single Strength value, Crypt Witherlord
  // Helmet's 2) reads its last value for higher floors; confirm if a short-table item ever matters.
  return Math.ceil(row[Math.min(itemTier || 1, row.length) - 1] * (1 + (baseStatBoostPercentage || 0) / 100));
}

// Whether an item id is one of the mob drops above - used by
// lib/hypixelImport.js's resolveDungeonizedFlag: these items are exclusively mob drops from a
// dungeon Floor with no non-dungeon-obtainable variant (unlike e.g. Bonzo Staff, buyable and
// optionally converted via a Dungeonizer), so a real copy is always dungeonized even when its
// `ExtraAttributes.dungeon_item` flag is absent. A real Skeleton Master Chestplate's decoded NBT
// carries no `dungeon_item` key (only `dungeon_skill_req`), yet Hypixel's own rendered lore shows
// the Catacombs Boost annotation.
export function isTieredArmorStatItem(itemId) {
  return Object.prototype.hasOwnProperty.call(TIERED_STATS, itemId);
}

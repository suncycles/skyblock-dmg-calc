// The player's Defense stat. No panel, tooltip or breakdown line shows it; two things read it: the
// Ankylosaurus pet's Armored Tank perk ("Gain {0}% of your Defense as Strength. (Max +500)", see
// lib/petData.js's computeAnkylosaurusStrength) and the wolf armor sets' Absolute Unit ("+1 Crit
// Damage per 2 Defense", capped per set - see damageSources.js).
//
// Sources: armor and equipment, the Accessory Bag (its selected Power, Labgrown's Defense among
// them, and the bag's own items), Mining Level, God Potion, and the Unlimited Fortitude attribute.
import { ARMOR_SLOTS } from './armorSlots';
import { EQUIPMENT_SLOTS } from './equipmentSlots';
import { computeItemStatTotals } from './itemStatTotals';
import { computeMiningDefenseBonus } from './playerStats';
import { petItemStatContext } from './petData';
import { computeAccessoryTotalStats } from './accessoryPowers';

// God Potion's own Defense contribution while it's active.
export const GOD_POTION_DEFENSE = 66;

// "Unlimited Fortitude", the End Stone Protector shard's ability (lib/attributes.js's `fortitude`):
// +0.2% Defense per level, applied to the base total rather than to any one source.
export const UNLIMITED_FORTITUDE_RATE = 0.2;

// Armor and equipment Defense, through the same per-item pipeline every other stat uses.
// Non-dungeon totals: nothing downstream of this is Catacombs-scaled, and the Dungeon toggle isn't
// in scope here.
export const DEFENSE_GEAR_SLOTS = [...ARMOR_SLOTS, ...EQUIPMENT_SLOTS];
export async function computeGearDefense(loadout, itemData, ctx = {}) {
  const totals = await Promise.all(
    DEFENSE_GEAR_SLOTS.map((slot) =>
      loadout?.[slot] ? computeItemStatTotals(loadout[slot].item, loadout[slot].modifiers, itemData, ctx) : null,
    ),
  );
  return totals.reduce((sum, t) => sum + (t?.defense?.nonDungeonStarred || 0), 0);
}

// The Accessory Bag's Defense: the selected Power (with its Tuning) plus the bag's own items, from
// the import. Outside a dungeon, like everything else here.
export function computeAccessoryDefense(accessory) {
  if (!accessory?.modifiers) return 0;
  const { item, modifiers } = accessory;
  const power = item ? computeAccessoryTotalStats(item.id, modifiers.magicalPower, modifiers.tuning).defense || 0 : 0;
  return power + (modifiers.individualAccessoryStats?.defense || 0);
}

// Everything but the gear and Accessory Bag, which each caller supplies from wherever it already has
// them - collectDamageSources reuses the per-item totals its own gear loop just computed rather than
// recomputing every piece, which would add stat-total work to every Optimizer candidate.
export function combinePlayerDefense(gearDefense, playerStats, attributes, godPotionActive) {
  const base =
    (gearDefense || 0) + computeMiningDefenseBonus(playerStats?.miningLevel) + (godPotionActive ? GOD_POTION_DEFENSE : 0);
  const fortitude = UNLIMITED_FORTITUDE_RATE * (attributes?.fortitude || 0);
  return base * (1 + fortitude / 100);
}

// The whole number in one call, for the callers that don't already have armor totals on hand (the
// pet tooltips). Async only because armor stat totals are.
export async function computePlayerDefense(loadout, itemData, playerStats, attributes, godPotionActive) {
  const gearDefense = await computeGearDefense(loadout, itemData, {
    catacombsLevel: playerStats?.catacombsLevel,
    tamingLevel: playerStats?.tamingLevel,
    generalsMedallionDigits: playerStats?.generalsMedallionDigits,
    ...petItemStatContext(loadout?.pet, itemData),
  });
  return combinePlayerDefense(gearDefense + computeAccessoryDefense(loadout?.accessory), playerStats, attributes, godPotionActive);
}

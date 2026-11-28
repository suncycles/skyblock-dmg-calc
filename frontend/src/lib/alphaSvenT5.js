// Sven T5, the not-yet-live update: every item and rule change behind the top bar's "Toggle Alpha
// Changes" switch. The catalog overlay below marks the item data it returns with `alphaChanges`, and
// that flag is how the damage pipeline knows the switch is on - no extra plumbing.
// Item text was captured on the Hypixel Alpha Network on 2026-11-19 (alphaSvenT5Items.json, built by
// docs/sven-t5-alpha/bot/build-alpha-items.py); numbers no tooltip states were user-confirmed.
// Remove this module and its call sites once the update is live and NEU-REPO carries its items.
import ALPHA from './alphaSvenT5Items.json';
import { ARMOR_OF_THE_PACK_SET, PACK_MENTALITY_SETS, ABSOLUTE_UNIT_SETS } from './armorSetBonuses';

const LISTS = ['weapons', 'armor', 'equipment'];

// Butcher VII exists only through Nature Spirit, so no book shows it: VI's text with the
// user-confirmed 50%.
function butcherLevels() {
  const six = ALPHA.butcher.find((l) => l.level === 6);
  const seven = six.lore.map((line) => line.replace('Butcher VI', 'Butcher VII').replace('40%', '50%'));
  return [...ALPHA.butcher, { level: 7, lore: seven }];
}

// The catalog with the alpha's changed, new and Fragged items, plus Butcher on every melee category
// (the ones that already carry Critical, its alpha book's "Melee Weapon").
export function applyAlphaCatalog(itemData) {
  const lists = {};
  const listOf = new Map();
  for (const key of LISTS) {
    lists[key] = (itemData[key] || []).map((item) => (ALPHA.changed[item.id] ? { ...item, ...ALPHA.changed[item.id] } : item));
    for (const item of lists[key]) listOf.set(item.id, key);
  }
  const byId = (id) => lists[listOf.get(id)]?.find((item) => item.id === id);
  for (const { list, gemstoneSlotsFrom, ...item } of ALPHA.added) {
    const gemstoneSlots = gemstoneSlotsFrom ? byId(gemstoneSlotsFrom)?.gemstone_slots : undefined;
    lists[list].push(gemstoneSlots ? { ...item, gemstone_slots: gemstoneSlots } : item);
    listOf.set(item.id, list);
  }
  // A Fragged item is its base item with its own name and stats, so it keeps the base's category,
  // gemstone slots and star costs.
  for (const fragged of ALPHA.fragged) {
    const base = byId(fragged.base);
    if (!base) continue;
    lists[listOf.get(fragged.base)].push({ ...base, id: fragged.id, name: fragged.name, lore: fragged.lore });
  }
  const categories = Object.fromEntries(
    Object.entries(itemData.enchants?.enchants || {}).map(([cat, ids]) => [cat, ids.includes('critical') ? [...ids, 'butcher'] : ids]),
  );
  return {
    ...itemData,
    ...lists,
    enchants: {
      ...itemData.enchants,
      enchants: categories,
      levelData: { ...itemData.enchants?.levelData, butcher: butcherLevels() },
    },
    alphaChanges: true,
  };
}

// Existing items the alpha rewrites. A loadout keeps its own copy of each item, so BuildContext
// re-reads these from the catalog whenever the switch flips.
const CHANGED_IDS = new Set(Object.keys(ALPHA.changed));
export function refreshAlphaChangedItems(loadout, itemData) {
  let next = loadout;
  for (const [slot, entry] of Object.entries(loadout || {})) {
    const id = entry?.item?.id;
    if (!CHANGED_IDS.has(id)) continue;
    const fresh = LISTS.map((key) => itemData[key]?.find((item) => item.id === id)).find(Boolean);
    if (!fresh || fresh.lore.join('\n') === (entry.item.lore || []).join('\n')) continue;
    if (next === loadout) next = { ...loadout };
    next[slot] = { ...entry, item: { ...entry.item, lore: fresh.lore, tier: fresh.tier } };
  }
  return next;
}

// Fragged id -> base id. Fragged gear keeps its base item's abilities and set bonuses word for word.
export const FRAGGED_BASE_IDS = Object.fromEntries(ALPHA.fragged.map((f) => [f.id, f.base]));

// Items only the alpha has, so no market price exists yet: the Upgrades panel shows their cost as
// pending rather than unpriced.
export const ALPHA_ONLY_IDS = new Set([...ALPHA.added.map((item) => item.id), ...Object.keys(FRAGGED_BASE_IDS)]);

// The damage pipeline reads Fragged gear under its base id, so every id-keyed rule (Terminator's
// Crit Chance split, Final Destination's set bonus, Sting's Arthropod damage) carries over, while
// its stats still come from its own lore.
export function withFraggedBaseIds(loadout) {
  let next = loadout;
  for (const [slot, entry] of Object.entries(loadout || {})) {
    const baseId = FRAGGED_BASE_IDS[entry?.item?.id];
    if (!baseId) continue;
    if (next === loadout) next = { ...loadout };
    next[slot] = { ...entry, item: { ...entry.item, id: baseId } };
  }
  return next;
}

export const SLAYER_BOSS_MOBS = ['Revenant Horror', 'Atoned Horror', 'Tarantula Broodfather', 'Sven Packmaster', 'Voidgloom Seraph', 'Inferno Demonlord'];
export const SLAYER_MINIBOSS_MOBS = [
  'Revenant Sycophant', 'Revenant Champion', 'Deformed Revenant', 'Atoned Champion', 'Atoned Revenant',
  'Tarantula Vermin', 'Tarantula Beast', 'Mutant Tarantula',
  'Pack Enforcer', 'Sven Follower', 'Sven Alpha',
  'Voidling Devotee', 'Voidling Radical', 'Voidcrazed Maniac',
  'Flare Demon', 'Kindleheart Demon', 'Burningsoul Demon',
];

// Annihilation Cloak's Unrelenting Destruction: 1.05x against Slayer Bosses and Minibosses.
export const ANNIHILATION_CLOAK_SLAYER_MULTIPLIER = 1.05;

// The reworked Edible Mace's "+50% Damage to Wolves", user-confirmed as a 1.5x like Pooch Sword's
// and Shaman Sword's flat 2x (damageSources.js's WOLF_DAMAGE_MULTIPLIERS).
export const ALPHA_WOLF_DAMAGE_MULTIPLIERS = { EDIBLE_MACE: 1.5 };

// Wolfhound joins Pack Mentality's sets, and the reworked Armor of the Pack and Wolfhound gain
// Absolute Unit next to Mastiff's, each with its own Defense cap.
export const WOLFHOUND_SET = ['WOLFHOUND_HELMET', 'WOLFHOUND_CHESTPLATE', 'WOLFHOUND_LEGGINGS', 'WOLFHOUND_BOOTS'];
export const ALPHA_PACK_MENTALITY_SETS = [...PACK_MENTALITY_SETS, { name: 'Wolfhound Armor', ids: WOLFHOUND_SET }];
export const ALPHA_ABSOLUTE_UNIT_SETS = [
  { name: 'Armor of the Pack', ids: ARMOR_OF_THE_PACK_SET, defenseCap: 200 },
  ...ABSOLUTE_UNIT_SETS,
  { name: 'Wolfhound Armor', ids: WOLFHOUND_SET, defenseCap: 400 },
];

// Vengeful Monarch Necklace (gloves in the first alpha capture, user-confirmed): every stat on the
// piece is doubled while fighting a Slayer Boss, The One's Strength included.
export const VENGEFUL_MONARCH_ID = 'VENGEFUL_MONARCH_NECKLACE';

// Edible Mace's rework: "+5 Damage to this weapon per Wolf Slayer level you have."
export const ALPHA_WOLF_SLAYER_DAMAGE_PER_LEVEL = { EDIBLE_MACE: 5 };

// The Itchy power's new split (user-confirmed): 30% Attack Speed, 20% Defense, 40% Crit Damage,
// 10% Strength - 0.24 per 1% for Strength/Defense/Crit Damage, Attack Speed unchanged.
export const ALPHA_ITCHY_BASE_STATS = { strength: 2.4, crit_damage: 9.6, defense: 4.8, bonus_attack_speed: 2.15 };

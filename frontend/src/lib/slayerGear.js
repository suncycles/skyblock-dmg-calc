// Sven T5's Slayer gear rules that aren't about wolves (those live in armorSetBonuses.js and
// damageSources.js's wolf multipliers).

// Fragged gear: a Slayer item upgraded with its Slayer's fragment. It shares the STARRED_ id prefix
// with Dungeon-starred gear, and NEU-REPO doesn't mark the two apart, so the Fragged ids are listed
// here (every STARRED_ item the Sven T5 update added). Fragged gear is its base item with higher
// stats: it keeps the base's abilities, set bonuses and stars word for word.
const FRAGGED_IDS = [
  'STARRED_ANNIHILATION_CLOAK', 'STARRED_ATOMSPLIT_KATANA', 'STARRED_AXE_OF_THE_SHREDDED',
  'STARRED_FINAL_DESTINATION_BOOTS', 'STARRED_FINAL_DESTINATION_CHESTPLATE', 'STARRED_FINAL_DESTINATION_HELMET',
  'STARRED_FINAL_DESTINATION_LEGGINGS', 'STARRED_HEARTFIRE_DAGGER', 'STARRED_HEARTMAW_DAGGER', 'STARRED_MOSQUITO_BOW',
  'STARRED_POOCH_SWORD', 'STARRED_PRIMORDIAL_BOOTS', 'STARRED_PRIMORDIAL_CHESTPLATE', 'STARRED_PRIMORDIAL_HELMET',
  'STARRED_PRIMORDIAL_LEGGINGS', 'STARRED_REAPER_BOOTS', 'STARRED_REAPER_CHESTPLATE', 'STARRED_REAPER_LEGGINGS',
  'STARRED_REAPER_MASK', 'STARRED_STING', 'STARRED_TERMINATOR', 'STARRED_THE_PRIMORDIAL',
  'STARRED_VENGEFUL_MONARCH_GLOVES', 'STARRED_WARDEN_HELMET', 'STARRED_WOLFHOUND_BOOTS', 'STARRED_WOLFHOUND_CHESTPLATE',
  'STARRED_WOLFHOUND_HELMET', 'STARRED_WOLFHOUND_LEGGINGS',
];

// Fragged id -> base id.
export const FRAGGED_BASE_IDS = Object.fromEntries(FRAGGED_IDS.map((id) => [id, id.slice('STARRED_'.length)]));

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

// Damage against Slayer Bosses and Minibosses: Annihilation Cloak's Unrelenting Destruction (1.05x)
// and Destruction Cloak's Unending Destruction, the step below it (1.025x, user-confirmed 2026-12-18).
export const SLAYER_CLOAK_MULTIPLIERS = {
  ANNIHILATION_CLOAK: { value: 1.05, ability: 'Unrelenting Destruction' },
  DESTRUCTION_CLOAK: { value: 1.025, ability: 'Unending Destruction' },
};

// Vengeful Monarch Necklace (still the _GLOVES id it had as gloves): every stat on the piece is
// increased by 50% while fighting a Slayer Boss (user-confirmed 1.5x, 2026-12-13).
export const VENGEFUL_MONARCH_ID = 'VENGEFUL_MONARCH_GLOVES';
export const VENGEFUL_MONARCH_SLAYER_BOSS_BONUS = 0.5;

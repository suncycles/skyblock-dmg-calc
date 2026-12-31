// Damage Increase Optimizer: evaluates gear/enchant/pet/power alternatives against the current
// loadout, one change at a time, and ranks each improvement by % damage increase. Coin cost comes
// from lib/pricing.js and gives every result a `ratio` of % increase per coin.
//
// Candidates come in two kinds:
// - Curated progressions (weapons, armor, equipment, pets): hand-authored worst-to-best tiers per
//   mode. Every tier from the current one onward is evaluated. Kuudra-family armor never skips a
//   power tier and only unlocks the next once the current piece is fully starred (see
//   evaluateItemSlotCandidates' maxIndexOverride). A slot may have several independent chains -
//   weapons per Slayer type, the two Mage helmet lines - see resolveChainsToWalk.
// - Brute force over enumerable catalogs: enchant levels, ultimate enchants, Power Stones, Stars,
//   Pet Items, weapon/equipment Reforges, and Gemstones.

import { collectDamageSources } from './damageSources';
import {
  computeAbilityDamage,
  computeDpsBreakdown,
  isBowEquipped,
  computeFinalDamage,
  computeMageStaffBeamDamage,
  simulateHitByHit,
  selectBaseStats,
  MAX_SIMULATED_HITS,
} from './finalDamage';
import { resolveStartingHp } from './mobHp';
import { ENCHANT_ID_MOB_TYPES } from './mobTypes';
import { ARMOR_SLOTS } from './armorSlots';
import { EQUIPMENT_SLOTS } from './equipmentSlots';
import {
  VANQUISHED_SET,
  FINAL_DESTINATION_SET,
  WOLFHOUND_SET,
  ABSOLUTE_UNIT_SETS,
  hasFullSet,
  countSetPieces,
  INFERNAL_CRIMSON_SET,
  INFERNAL_CRIMSON_MIN_PIECES,
  INFERNAL_CRIMSON_MAX_STACKS,
  computeCrimsonSwipeInfo,
} from './armorSetBonuses';
import { resolveGearSummary } from './hypixelImport';
import { lookupCandidateCost, enchantPrice, enchantLevelItem } from './pricing';
import { emptyModifiers, emptyPetModifiers } from './defaultModifiers';
import {
  fetchEnchantLevels,
  isUltimateEnchant,
  titleCaseEnchantId,
  getEnchantCaption,
  toRoman,
  getCategoryEnchantIds,
  resolveEnchantCategory,
  computeConflictingEntries,
} from './enchantEffects';
import { STONE_POWERS, DEFAULT_POWERS } from './accessoryPowers';
import { getMaxStarsForItem, isStarrableItem, MASTER_STAR_MIN_BASE_STARS, MAX_MASTER_STARS } from './starring';
import {
  RULER_ATTRIBUTES,
  STRENGTH_ELEMENTAL_ATTRIBUTES,
  INTELLIGENCE_ELEMENTAL_ATTRIBUTES,
  OTHER_ATTRIBUTES,
  ECHO_ATTRIBUTES,
  getAttributeMaxLevel,
} from './attributes';
import { ARMOR_VARIANT_FAMILIES, getVariantTierIndexForId } from './armorVariants';
import { parseDungeonHead, diamondCounterpartFor, reforgeRarityFor } from './dungeonHeads';
import { FLAT_STAT_PERKS, BANE_PERK, INFUSED_DRAGON_PERK, TWO_HEADED_STRIKE_PERK } from './essencePerks';
import { FORBIDDEN_BLESSING_MAX_LEVEL } from './dungeonBlessing';
import {
  MAX_COMBAT_LEVEL,
  MAX_CATACOMBS_LEVEL,
  MAX_FORAGING_LEVEL,
  MAX_TAMING_LEVEL,
  MAX_ALCHEMY_LEVEL,
  MAX_ENCHANTING_LEVEL,
  MAX_MINING_LEVEL,
  MAX_TARANTULA_SLAYER_LEVEL,
  MAX_BLAZE_SLAYER_LEVEL,
  MAX_VIALS_OF_VENOM,
  MAX_LIQUID_TUNING,
} from './playerStats';
import { isMiningIslandMob } from './miningIslands';

// Essence-shop perks that grant something, for the candidate loop below.
const ALL_ESSENCE_PERKS = [...FLAT_STAT_PERKS, BANE_PERK, INFUSED_DRAGON_PERK, TWO_HEADED_STRIKE_PERK];
import { derivePetDisplayName, getMaxPetLevel, MAX_GOLDEN_DRAGON_BANK_COINS, SHINING_SCALES_MAX_GOLD_COLLECTION } from './petData';
import { formatItemName, formatCoinsShorthand } from './mcText';
import { canRecombobulate } from './recombobulator';
import { MAX_POTATO_BOOKS } from './books';
import { getApplicableReforges, isReforgeApplicable, STAT_LABELS } from './reforgeData';
import { computeOptimalTuningForMp } from './tuningOptimizer';
import { STAT_SYMBOLS } from './damageSymbols';
import { FABLED_REFORGE_NAME, FABLED_CRIT_BONUS_MAX_PERCENT } from './reforges';
import { getSpecialConfig } from './specialWeapons';
import { countGemstoneSlots, getAllowedGemsForSlotType } from './gemstones';
import { GEMSTONE_IDS, GEMSTONES, GEMSTONE_TIERS } from './gemstoneData';
import { FRAGGED_BASE_IDS } from './slayerGear';
import { applyResultToState, canApplyPurely } from './applyResult';
import { isKuudraArmorId } from './slotSelection';

export const OPTIMIZER_MODES = [
  { id: 'slayer', label: 'Slayer', icon: '/images/manual/slayer.webp' },
  { id: 'diana', label: 'Diana', icon: '/images/manual/diana.webp' },
  { id: 'archer', label: 'Archer', icon: '/images/manual/arch_mode.webp' },
  { id: 'mage', label: 'Mage' },
  { id: 'dungeon_archer', label: 'Dungeon / Archer' },
  { id: 'dungeon_mage_beam', label: 'Dungeon / Mage Beam' },
  { id: 'dungeon_mage_ability', label: 'Dungeon / Mage Ability' },
  { id: 'dungeon_berserk', label: 'Dungeon / Berserker' },
  { id: 'dungeon_healer_tank', label: 'Dungeon / Healer-Tank' },
];

// The picked mode persists across reloads. Nothing is picked until the player chooses one, and an
// unrecognized value (including the retired 'auto') reads as unpicked.
const OPTIMIZER_MODE_KEY = 'hexOptimizerModeOverride';
const SELECTABLE_MODE_IDS = new Set(OPTIMIZER_MODES.filter((m) => !m.disabled).map((m) => m.id));

export function loadOptimizerMode() {
  try {
    const stored = localStorage.getItem(OPTIMIZER_MODE_KEY);
    return stored && SELECTABLE_MODE_IDS.has(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function saveOptimizerMode(mode) {
  try {
    localStorage.setItem(OPTIMIZER_MODE_KEY, mode);
  } catch {
    // Storage blocked - the pick still holds for this visit.
  }
}

// The damage number each mode optimizes (lib/finalDamage.js): Slayer and Dungeon/Archer use melee
// Total DPS, Mage and Dungeon/Mage Ability use Ability Damage, Dungeon/Mage Beam uses the Mage
// Staff Beam number. Every Dungeon variant turns on Dungeonized Stats.
const MODE_CONFIG = {
  slayer: { useDungeonizedStats: false, metric: 'dps' },
  // Diana is overworld Mythological combat: melee Total DPS, no Dungeonized Stats.
  diana: { useDungeonizedStats: false, metric: 'dps' },
  // Archer is overworld bow combat: Total DPS (a bow's own fire rate), no Dungeonized Stats.
  archer: { useDungeonizedStats: false, metric: 'dps' },
  mage: { useDungeonizedStats: false, metric: 'ability' },
  dungeon_archer: { useDungeonizedStats: true, metric: 'dps' },
  dungeon_mage_beam: { useDungeonizedStats: true, metric: 'beam' },
  dungeon_mage_ability: { useDungeonizedStats: true, metric: 'ability' },
  // One mode per Catacombs class, each a clone of dungeon_archer for now. Their weapon chains are
  // still dungeon_archer's bow-only list, so a Berserker is offered bows until a melee chain
  // replaces it - the class STATS are unaffected, this only shapes the upgrade candidates.
  dungeon_berserk: { useDungeonizedStats: true, metric: 'dps' },
  dungeon_healer_tank: { useDungeonizedStats: true, metric: 'dps' },
};

// Samples spent on one candidate's fight. The fight average only needs the shape of the HP curve,
// not every hit on it, and this runs per candidate - walking a long fight in full costs 10-40x
// more for a number that lands in the same place.
const OPTIMIZER_FIGHT_SAMPLES = 40;

// Ultimate Swarm mob count assumed while ranking: 5 for a Slayer fight, 1 for a Diana hunt.
// accessoryOptimizer.js assumes the same; the player's own build.swarmMobs is left alone.
const OPTIMIZER_SWARM_MOBS_BY_MODE = { slayer: 5, diana: 1 };
export function withOptimizerSwarmMobs(build, mode) {
  const swarmMobs = OPTIMIZER_SWARM_MOBS_BY_MODE[mode];
  return swarmMobs != null ? { ...build, swarmMobs } : build;
}

// useMasterMode is the live toggle rather than mode config: Master Stars, and every
// masterDungeonized stat, only show an effect while it is on.
export function getModeConfig(mode, useMasterMode = false) {
  return { ...(MODE_CONFIG[mode] || MODE_CONFIG.slayer), useMasterMode };
}

// Slayer helmet chain. "10m/100m/1b coin COA" is Crown of Avarice's Coins Consumed special value
// (lib/specialWeapons.js). One Kuudra family (Crimson in Slayer, Terror in Archer) carries
// Warden/Crown of Avarice equivalents, and its power tiers are separate rungs so one is offered at a
// time; the other families run the same tiers without those two. Terror is excluded from Slayer
// armor, and Archer is Slayer's armor with Terror in Crimson's place (user-set 2026-12-30).
const SLAYER_KUUDRA_FAMILIES = ARMOR_VARIANT_FAMILIES.filter((family) => family !== 'TERROR');
const ARCHER_KUUDRA_FAMILIES = ARMOR_VARIANT_FAMILIES.filter((family) => family !== 'CRIMSON');
function kuudraHelmetTierChain(family) {
  return [
    [{ id: 'TARANTULA_HELMET' }],
    [{ id: `${family}_HELMET` }],
    [{ id: `HOT_${family}_HELMET` }],
    [{ id: `BURNING_${family}_HELMET` }],
    [{ id: `FIERY_${family}_HELMET` }],
    [{ id: `INFERNAL_${family}_HELMET` }],
  ];
}
function crownHelmetTierChain(family) {
  return [
    [{ id: 'TARANTULA_HELMET' }],
    [
      { id: `${family}_HELMET` },
      { id: 'PRIMORDIAL_HELMET' },
      { id: 'CROWN_OF_AVARICE', special: 10_000_000, label: 'Crown of Avarice (10m Coins Consumed)' },
    ],
    [{ id: `HOT_${family}_HELMET` }],
    [{ id: `BURNING_${family}_HELMET` }],
    [{ id: `FIERY_${family}_HELMET` }],
    [{ id: 'CROWN_OF_AVARICE', special: 100_000_000, label: 'Crown of Avarice (100m Coins Consumed)' }, { id: 'WARDEN_HELMET' }],
    [
      { id: 'CROWN_OF_AVARICE', special: 1_000_000_000, label: 'Crown of Avarice (1b Coins Consumed)' },
      { id: `INFERNAL_${family}_HELMET` },
    ],
  ];
}

// Chestplate/leggings/boots: Shadow Assassin -> Necron's Armor -> the family's power tiers, one
// named chain per family over a shared prefix.
function otherArmorProgression(slot, families) {
  const suffix = slot.toUpperCase();
  return Object.fromEntries(
    families.map((family) => [
      family,
      [
        [{ id: `SHADOW_ASSASSIN_${suffix}` }],
        [{ id: `POWER_WITHER_${suffix}` }],
        [{ id: `${family}_${suffix}` }],
        [{ id: `HOT_${family}_${suffix}` }],
        [{ id: `BURNING_${family}_${suffix}` }],
        [{ id: `FIERY_${family}_${suffix}` }],
        [{ id: `INFERNAL_${family}_${suffix}` }],
      ],
    ]),
  );
}

// The crown family's helmet chain comes first.
function slayerArmorProgression(families, crownFamily) {
  const helmetFamilies = [crownFamily, ...families.filter((family) => family !== crownFamily)];
  return {
    helmet: Object.fromEntries(
      helmetFamilies.map((family) => [family, family === crownFamily ? crownHelmetTierChain(family) : kuudraHelmetTierChain(family)]),
    ),
    chestplate: otherArmorProgression('chestplate', families),
    leggings: otherArmorProgression('leggings', families),
    boots: otherArmorProgression('boots', families),
  };
}
// `ids` joined to tier `tierIndex` of one chain, or of every chain of a named-chain slot.
function withTierExtras(chains, tierIndex, ids) {
  const add = (chain) => chain.map((tier, i) => (i === tierIndex ? [...tier, ...ids.map((id) => ({ id }))] : tier));
  return Array.isArray(chains) ? add(chains) : Object.fromEntries(Object.entries(chains).map(([family, chain]) => [family, add(chain)]));
}

// Slayer only, not Archer (user-set 2026-12-30). Helmet extras join the crown chain, where Primordial
// and Warden already sit: Fragged Primordial beside Primordial, Fragged Warden beside Warden.
// Elsewhere they join every family's chain, as Shadow Assassin does: Fragged Primordial at Shadow
// Assassin, the nearest it scores. Wolfhound and Fragged Wolfhound sit beside Infernal in every
// slot (user-set 2026-12-30); that last tier is walked from any Kuudra tier.
const SLAYER_BASE_ARMOR = slayerArmorProgression(SLAYER_KUUDRA_FAMILIES, 'CRIMSON');
const wolfhoundPieces = (suffix) => [`WOLFHOUND_${suffix}`, `STARRED_WOLFHOUND_${suffix}`];
const lastTier = (chain) => chain.length - 1;
const SLAYER_ARMOR_PROGRESSION = {
  helmet: {
    ...SLAYER_BASE_ARMOR.helmet,
    CRIMSON: [
      [1, ['STARRED_PRIMORDIAL_HELMET']],
      [5, ['STARRED_WARDEN_HELMET']],
      [lastTier(SLAYER_BASE_ARMOR.helmet.CRIMSON), wolfhoundPieces('HELMET')],
    ].reduce((chain, [tier, ids]) => withTierExtras(chain, tier, ids), SLAYER_BASE_ARMOR.helmet.CRIMSON),
  },
  ...Object.fromEntries(
    ['chestplate', 'leggings', 'boots'].map((slot) => {
      const suffix = slot.toUpperCase();
      const chains = withTierExtras(SLAYER_BASE_ARMOR[slot], 0, [`STARRED_PRIMORDIAL_${suffix}`]);
      return [slot, Object.fromEntries(Object.entries(chains).map(([family, chain]) => [family, withTierExtras(chain, lastTier(chain), wolfhoundPieces(suffix))]))];
    }),
  ),
};
const ARCHER_ARMOR_PROGRESSION = slayerArmorProgression(ARCHER_KUUDRA_FAMILIES, 'TERROR');

// Equipment: Ender 4-piece -> Molten 4-piece, then a per-slot branch. David's Cloak's Strength is a
// manual Special value, defaulted to its max (50, MYTHIC) so the candidate compares at best case.
// Vengeful Monarch Necklace joins the necklace endcap, and each Fragged piece tops its chain.
const SLAYER_EQUIPMENT_PROGRESSION = {
  necklace: [
    [{ id: 'ENDER_NECKLACE' }],
    [{ id: 'MOLTEN_NECKLACE' }],
    [{ id: 'RIFT_NECKLACE_OUTSIDE' }, { id: 'VENGEFUL_MONARCH_GLOVES' }],
    [{ id: 'STARRED_VENGEFUL_MONARCH_GLOVES' }],
  ],
  cloak: [
    [{ id: 'ENDER_CLOAK' }],
    [{ id: 'MOLTEN_CLOAK' }],
    [{ id: 'DESTRUCTION_CLOAK' }],
    [{ id: 'DAVIDS_CLOAK', special: 50, rarityOverride: 'MYTHIC' }, { id: 'ANNIHILATION_CLOAK' }],
    [{ id: 'STARRED_ANNIHILATION_CLOAK' }],
  ],
  belt: [[{ id: 'ENDER_BELT' }], [{ id: 'MOLTEN_BELT' }], [{ id: 'THE_PRIMORDIAL' }], [{ id: 'STARRED_THE_PRIMORDIAL' }]],
  gloves: [
    [{ id: 'ENDER_GAUNTLET' }],
    [{ id: 'MOLTEN_BRACELET' }, { id: 'SOULWEAVER_GLOVES' }],
    [{ id: 'SHRIVELED_BRACELET' }, { id: 'DEMONLORD_GAUNTLET' }, { id: 'MANTICORE_CLAW' }],
  ],
};

// Slayer pets: one flat sidegrade tier, every pet compared against every other. Tiger and T-Rex
// (Tyrannosaurus) are separate pets.
const SLAYER_PET_PROGRESSION = [
  [
    { petId: 'GRIFFIN' },
    { petId: 'TYRANNOSAURUS' },
    { petId: 'TIGER' },
    { petId: 'ANKYLOSAURUS' },
    { petId: 'LION' },
    { petId: 'BLAZE' },
    { petId: 'ZOMBIE' },
    { petId: 'WITHER_SKELETON' },
    { petId: 'ENDER_DRAGON' },
    { petId: 'GOLDEN_DRAGON' },
  ],
];

// Diana: Griffin only - its Sacred Strength scales Strength with pet level.
const DIANA_PET_PROGRESSION = [[{ petId: 'GRIFFIN' }]];

// Midas' Sword compares at its Price Paid cap (lib/specialWeapons.js), and that 50m is priced into
// its cost (pricing.js's COIN_DENOMINATED_SPECIAL_IDS). Gilded is its item-exclusive reforge stone.
const MIDAS_SWORD_AT_CAP = { id: 'MIDAS_SWORD', forcedReforge: 'Gilded', special: 50_000_000 };

// Slayer weapon rewards: one worst-to-best chain per Slayer type, independent of the others. Each
// chain ends on its Fragged weapon (lib/slayerGear.js). Tormentor, Dark Claymore, the Cleavers and
// Midas' Sword are sidegrades in the Revenant, Tarantula and Sven chains (user-set 2026-12-30), each
// at the tier it scores closest to against that boss; above the whole chain, it joins the top tier.
const SLAYER_WEAPON_PROGRESSION = {
  zombie: [
    [{ id: 'UNDEAD_SWORD' }, { id: 'CLEAVER' }],
    [{ id: 'REVENANT_SWORD' }, { id: 'SUPER_CLEAVER' }, { id: 'HYPER_CLEAVER' }],
    [{ id: 'REAPER_SWORD' }, { id: 'GIANT_CLEAVER' }, MIDAS_SWORD_AT_CAP],
    [{ id: 'AXE_OF_THE_SHREDDED' }],
    [{ id: 'STARRED_AXE_OF_THE_SHREDDED' }, { id: 'TORMENTOR' }, { id: 'DARK_CLAYMORE' }],
  ],
  spider: [
    [{ id: 'SPIDER_SWORD' }, { id: 'CLEAVER' }],
    [{ id: 'RECLUSE_FANG' }, { id: 'SUPER_CLEAVER' }],
    [{ id: 'TARANTULA_FANG' }, { id: 'HYPER_CLEAVER' }, { id: 'GIANT_CLEAVER' }],
    [{ id: 'SCORPION_FOIL' }, MIDAS_SWORD_AT_CAP],
    [{ id: 'STING' }, { id: 'TORMENTOR' }, { id: 'DARK_CLAYMORE' }],
    [{ id: 'STARRED_STING' }],
  ],
  enderman: [
    [{ id: 'VOIDWALKER_KATANA' }],
    [{ id: 'VOIDEDGE_KATANA' }],
    [{ id: 'VORPAL_KATANA' }],
    [{ id: 'ATOMSPLIT_KATANA' }],
    [{ id: 'STARRED_ATOMSPLIT_KATANA' }],
  ],
  blaze_fire: [[{ id: 'FIREDUST_DAGGER' }], [{ id: 'BURSTFIRE_DAGGER' }], [{ id: 'HEARTFIRE_DAGGER' }], [{ id: 'STARRED_HEARTFIRE_DAGGER' }]],
  blaze_maw: [[{ id: 'MAWDUST_DAGGER' }], [{ id: 'BURSTMAW_DAGGER' }], [{ id: 'HEARTMAW_DAGGER' }], [{ id: 'STARRED_HEARTMAW_DAGGER' }]],
  wolf: [
    [{ id: 'EDIBLE_MACE' }, { id: 'CLEAVER' }, { id: 'SUPER_CLEAVER' }],
    [{ id: 'SHAMAN_SWORD' }, { id: 'HYPER_CLEAVER' }],
    [{ id: 'POOCH_SWORD' }, { id: 'GIANT_CLEAVER' }, MIDAS_SWORD_AT_CAP],
    [{ id: 'STARRED_POOCH_SWORD' }, { id: 'TORMENTOR' }, { id: 'DARK_CLAYMORE' }],
  ],
};

// Diana armor (user-set 2026-10-30), one chain per Kuudra family so a worn Kuudra piece walks its
// own. Mythos' Might doubles Challenger's/Mythos stats against Mythological targets
// (armorSetBonuses.js's MYTHOLOGICAL_STAT_DOUBLE_IDS).
// Helmet: the family's base helmet, Primordial, Challenger's and Mythos are one tier, the Kuudra
// power tiers follow, and Crown of Avarice at any Coins Consumed is the endcap. No Warden Helmet.
function dianaHelmetChain(family) {
  return [
    [{ id: 'TARANTULA_HELMET' }],
    [{ id: `${family}_HELMET` }, { id: 'PRIMORDIAL_HELMET' }, { id: 'CHALLENGER_HELMET' }, { id: 'MYTHOS_HELMET' }],
    [{ id: `HOT_${family}_HELMET` }],
    [{ id: `BURNING_${family}_HELMET` }],
    [{ id: `FIERY_${family}_HELMET` }],
    [{ id: `INFERNAL_${family}_HELMET` }],
    [
      { id: 'CROWN_OF_AVARICE', special: 10_000_000, label: 'Crown of Avarice (10m Coins Consumed)' },
      { id: 'CROWN_OF_AVARICE', special: 100_000_000, label: 'Crown of Avarice (100m Coins Consumed)' },
      { id: 'CROWN_OF_AVARICE', special: 1_000_000_000, label: 'Crown of Avarice (1b Coins Consumed)' },
    ],
  ];
}
// Chestplate, leggings, boots: Challenger's sits with the base Kuudra piece; Infernal and Mythos
// are the endcap.
function dianaArmorChain(slot, family) {
  const suffix = slot.toUpperCase();
  return [
    [{ id: `SHADOW_ASSASSIN_${suffix}` }],
    [{ id: `POWER_WITHER_${suffix}` }],
    [{ id: `${family}_${suffix}` }, { id: `CHALLENGER_${suffix}` }],
    [{ id: `HOT_${family}_${suffix}` }],
    [{ id: `BURNING_${family}_${suffix}` }],
    [{ id: `FIERY_${family}_${suffix}` }],
    [{ id: `INFERNAL_${family}_${suffix}` }, { id: `MYTHOS_${suffix}` }],
  ];
}
const DIANA_ARMOR_PROGRESSION = Object.fromEntries(
  ARMOR_SLOTS.map((slot) => [
    slot,
    Object.fromEntries(
      SLAYER_KUUDRA_FAMILIES.map((family) => [family, slot === 'helmet' ? dianaHelmetChain(family) : dianaArmorChain(slot, family)]),
    ),
  ]),
);
// Diana equipment: Slayer's chains with Challenger's/Mythos appended per slot.
const MYTHOLOGICAL_EQUIPMENT_TIER = {
  necklace: [{ id: 'CHALLENGER_NECKLACE' }, { id: 'MYTHOS_NECKLACE' }],
  cloak: [{ id: 'CHALLENGER_CLOAK' }, { id: 'MYTHOS_CLOAK' }],
  belt: [{ id: 'CHALLENGER_BELT' }, { id: 'MYTHOS_BELT' }],
  gloves: [{ id: 'CHALLENGER_BRACELET' }, { id: 'MYTHOS_BRACELET' }],
};
// Equipment chains are flat arrays rather than per-family dicts, so appending is direct.
const DIANA_EQUIPMENT_PROGRESSION = Object.fromEntries(
  EQUIPMENT_SLOTS.map((slot) => [slot, [...SLAYER_EQUIPMENT_PROGRESSION[slot], MYTHOLOGICAL_EQUIPMENT_TIER[slot]]]),
);

// Diana weapons: Sword of Revelations -> Daedalus Blade -> Starred Daedalus Blade. Daedalus Blade's
// "Combined Mythological Bestiary Tiers" is live account data, so evaluateWeaponProgressionCandidates
// stamps it from build.combinedMythologicalBestiaryTiers.
const DIANA_WEAPON_PROGRESSION = {
  sword: [[{ id: 'SWORD_OF_REVELATIONS' }], [{ id: 'DAEDALUS_AXE' }], [{ id: 'STARRED_DAEDALUS_AXE' }]],
};

// Slayer weapon suggestions are limited to the chains matching the target mob's type
// (lib/damageSymbols.js). Infernal maps to both dagger lines. Vampire has no chain, so a Vampire
// target yields no weapon suggestions.
const SLAYER_MOB_TYPE_TO_WEAPON_CHAINS = {
  Undead: ['zombie'],
  Arthropod: ['spider'],
  Ender: ['enderman'],
  Infernal: ['blaze_fire', 'blaze_maw'],
  Animal: ['wolf'],
};

// Dungeon/Archer weapons: every Bow-category weapon in one flat sidegrade tier, ordered by computed
// DPS rather than by a hand-authored list.
const DUNGEON_ARCHER_WEAPON_PROGRESSION = {
  bow: [
    [
      { id: 'BOW' },
      { id: 'MIRRORED_BOW' },
      { id: 'DECENT_BOW' },
      { id: 'PRISMARINE_BOW' },
      { id: 'SAVANA_BOW' },
      { id: 'WITHER_BOW' },
      { id: 'ARTISANAL_SHORTBOW' },
      { id: 'ENDER_BOW' },
      { id: 'BINGBOW' },
      { id: 'DRAGON_SHORTBOW' },
      { id: 'END_STONE_BOW' },
      { id: 'EXPLOSIVE_BOW' },
      { id: 'HURRICANE_BOW' },
      { id: 'JUJU_SHORTBOW' },
      { id: 'MAGMA_BOW' },
      { id: 'SCORPION_BOW' },
      { id: 'SLIME_BOW' },
      { id: 'SOULS_REBOUND' },
      { id: 'SPIDER_QUEENS_STINGER' },
      { id: 'STARRED_SPIDER_QUEENS_STINGER' },
      { id: 'SULPHUR_BOW' },
      { id: 'VENOMS_TOUCH' },
      { id: 'STARRED_VENOMS_TOUCH' },
      { id: 'MOSQUITO_BOW' },
      { id: 'STARRED_MOSQUITO_BOW' }, // Fragged
      { id: 'RUNAANS_BOW' },
      { id: 'TERMINATOR' },
      { id: 'STARRED_TERMINATOR' }, // Fragged
    ],
  ],
};

// Dungeon/Archer armor: Shadow Assassin -> Starred Shadow Assassin -> Necron's Armor on every slot,
// plus Frozen Blaze as a top sidegrade only while a Blaze pet is equipped (requiresPetId).
// Storm's/Goldor's/Maxor's are listed as alsoAtThisTier: they place the player at the wither tier
// without becoming suggestions, so wearing one doesn't restart the walk at Shadow Assassin.
const WITHER_ARMOR_PREFIXES = ['POWER_WITHER', 'WISE_WITHER', 'TANK_WITHER', 'SPEED_WITHER'];

function dungeonArcherArmorProgression(slot) {
  const suffix = slot.toUpperCase();
  return [
    [{ id: `SHADOW_ASSASSIN_${suffix}` }],
    [{ id: `STARRED_SHADOW_ASSASSIN_${suffix}` }],
    [
      { id: `POWER_WITHER_${suffix}`, alsoAtThisTier: WITHER_ARMOR_PREFIXES.map((p) => `${p}_${suffix}`) },
      { id: `FROZEN_BLAZE_${suffix}`, requiresPetId: 'BLAZE' },
    ],
  ];
}
const DUNGEON_ARCHER_ARMOR_PROGRESSION = Object.fromEntries(ARMOR_SLOTS.map((slot) => [slot, dungeonArcherArmorProgression(slot)]));

// Dungeon/Archer pets: Ender Dragon and Golden Dragon as one flat sidegrade tier.
const DUNGEON_ARCHER_PET_PROGRESSION = [[{ petId: 'ENDER_DRAGON' }, { petId: 'GOLDEN_DRAGON' }]];

// Dungeon/Archer alone (user-set 2026-12-30); Berserker and Healer/Tank keep the shared lines above,
// and Archer keeps the bow list. Every Diamond boss head joins the helmet line at the tier it scores
// closest to, Spirit Shortbow (plain and starred, both Dungeon Bows) joins the bows, Skeleton the pets.
const DUNGEON_ARCHER_MODE_ARMOR = {
  ...DUNGEON_ARCHER_ARMOR_PROGRESSION,
  helmet: [
    [0, ['DIAMOND_BONZO_HEAD', 'DIAMOND_SCARF_HEAD']],
    [1, ['DIAMOND_PROFESSOR_HEAD']],
    [2, ['DIAMOND_THORN_HEAD', 'DIAMOND_LIVID_HEAD', 'DIAMOND_SADAN_HEAD', 'DIAMOND_NECRON_HEAD']],
  ].reduce((chain, [tier, ids]) => withTierExtras(chain, tier, ids), DUNGEON_ARCHER_ARMOR_PROGRESSION.helmet),
};
const DUNGEON_ARCHER_MODE_WEAPONS = {
  bow: [[...DUNGEON_ARCHER_WEAPON_PROGRESSION.bow[0], { id: 'ITEM_SPIRIT_BOW' }, { id: 'STARRED_ITEM_SPIRIT_BOW' }]],
};
const DUNGEON_ARCHER_MODE_PETS = [[...DUNGEON_ARCHER_PET_PROGRESSION[0], { petId: 'SKELETON' }]];

// Mage progression, shared by Mage, Dungeon/Mage Beam and Dungeon/Mage Ability. Weapons are the
// exception: Beam scales off melee Final Damage, so it has its own chain below.
const MAGE_WEAPON_PROGRESSION = {
  staff: [
    [{ id: 'CRYPT_DREADLORD_SWORD' }],
    [
      { id: 'FROZEN_SCYTHE' },
      { id: 'BONZO_STAFF' },
      { id: 'GLACIAL_SCYTHE' },
      { id: 'BAT_WAND' }, // Spirit Sceptre
      { id: 'YETI_SWORD' },
      { id: 'MIDAS_STAFF' },
      { id: 'FIRE_VEIL_WAND' },
    ],
    [{ id: 'HYPERION' }],
  ],
};

// Dungeon/Mage Beam weapons: Giant's Sword and Midas Sword as sidegrades, Dark Claymore on top.
// Midas Sword carries its Price Paid cap (MIDAS_SWORD_AT_CAP) so its Greed bonus isn't compared at 0%.
const MAGE_BEAM_WEAPON_PROGRESSION = {
  sword: [
    [{ id: 'GIANTS_SWORD' }, MIDAS_SWORD_AT_CAP],
    [{ id: 'DARK_CLAYMORE' }],
  ],
};

// Mage helmet: Wise Dragon -> Storm's/Aurora, with Aurora's own power tiers climbing past that
// shared rung. dungeonOnly drops Aurora in the Dungeon modes, leaving Storm's on top.
function mageArmorProgression(slot, { dungeonOnly = false } = {}) {
  const suffix = slot.toUpperCase();
  if (dungeonOnly) return [[{ id: `WISE_DRAGON_${suffix}` }], [{ id: `WISE_WITHER_${suffix}` }]]; // Storm's
  return [
    [{ id: `WISE_DRAGON_${suffix}` }],
    [{ id: `AURORA_${suffix}` }, { id: `WISE_WITHER_${suffix}` }], // Storm's
    [{ id: `HOT_AURORA_${suffix}` }],
    [{ id: `BURNING_AURORA_${suffix}` }],
    [{ id: `FIERY_AURORA_${suffix}` }],
    [{ id: `INFERNAL_AURORA_${suffix}` }],
  ];
}

// The helmet's second, independent chain: Dark/Shadow/Wither Goggles (see resolveChainsToWalk).
// Already Dungeon-tagged, so it is identical across the Mage progressions.
const MAGE_HELMET_PROGRESSION = {
  wise_dragon: mageArmorProgression('helmet'),
  goggles: [[{ id: 'DARK_GOGGLES' }], [{ id: 'SHADOW_GOGGLES' }], [{ id: 'WITHER_GOGGLES' }]],
};
const DUNGEON_MAGE_HELMET_PROGRESSION = {
  wise_dragon: mageArmorProgression('helmet', { dungeonOnly: true }),
  goggles: MAGE_HELMET_PROGRESSION.goggles,
};

const MAGE_ARMOR_PROGRESSION = {
  helmet: MAGE_HELMET_PROGRESSION,
  chestplate: mageArmorProgression('chestplate'),
  leggings: mageArmorProgression('leggings'),
  boots: mageArmorProgression('boots'),
};
// Dungeon/Mage Ability armor: as plain Mage, without Aurora.
const MAGE_ABILITY_ARMOR_PROGRESSION = {
  helmet: DUNGEON_MAGE_HELMET_PROGRESSION,
  chestplate: mageArmorProgression('chestplate', { dungeonOnly: true }),
  leggings: mageArmorProgression('leggings', { dungeonOnly: true }),
  boots: mageArmorProgression('boots', { dungeonOnly: true }),
};
// Dungeon/Mage Beam armor: Storm's only, one item per tier. Stars and Master Stars are evaluated
// separately and are the remaining upgrade path.
const MAGE_BEAM_ARMOR_PROGRESSION = {
  helmet: [[{ id: 'WISE_WITHER_HELMET' }]],
  chestplate: [[{ id: 'WISE_WITHER_CHESTPLATE' }]],
  leggings: [[{ id: 'WISE_WITHER_LEGGINGS' }]],
  boots: [[{ id: 'WISE_WITHER_BOOTS' }]],
};

// Balloon Snake and Rift Necklace are real sidegrades despite the rarity gap (RARE vs LEGENDARY)
// - both always compared, not a strict tier order. Only necklace/belt have
// curated Mage picks; cloak/gloves fall through to the brute-forced categories, same as any
// other uncurated slot.
const MAGE_EQUIPMENT_PROGRESSION = {
  necklace: [[{ id: 'BALLOON_SNAKE' }, { id: 'RIFT_NECKLACE_OUTSIDE' }]],
  belt: [[{ id: 'IMPLOSION_BELT' }]],
};

// The curated dungeon equipment picks, and the ONLY equipment any
// dungeon mode suggests. Shared by all three (Archer, Mage Beam, Mage Ability) since the lines are
// the same; the two mage-only entries are layered on below rather than duplicated here.
//
// Each line carries its Starred variant as the tier ABOVE the base, in every dungeon mode: a
// Master Mode drop is a genuinely stronger item rather than a boosted copy (Bone Necklace Defense
// +35 -> Starred +45; Shadow Assassin Cloak EPIC Strength +20 -> Starred LEGENDARY +25). Soulweaver
// Gloves and Balloon Snake have no Starred form, which is why only the other three gain a tier.
//
// Bone Necklace stays on the list for every dungeon mode even though its base block offers only
// Crit Chance and so reads weak next to the rest - it is still the pick.
const DUNGEON_EQUIPMENT_PROGRESSION = {
  necklace: [[{ id: 'BONE_NECKLACE' }], [{ id: 'STARRED_BONE_NECKLACE' }]],
  cloak: [[{ id: 'SHADOW_ASSASSIN_CLOAK' }], [{ id: 'STARRED_SHADOW_ASSASSIN_CLOAK' }]],
  belt: [[{ id: 'ADAPTIVE_BELT' }], [{ id: 'STARRED_ADAPTIVE_BELT' }]],
  gloves: [[{ id: 'SOULWEAVER_GLOVES' }]],
};

// Balloon Snake is a mage-only sidegrade (RARE against Bone Necklace's EPIC - already confirmed a
// real sidegrade despite the rarity gap). It has no Starred form, so it sits in the top tier beside
// Starred Bone Necklace: the walk only climbs from the equipped tier, and in the base tier a Starred
// Bone Necklace wearer would never see it.
const MAGE_BEAM_EQUIPMENT_PROGRESSION = {
  ...DUNGEON_EQUIPMENT_PROGRESSION,
  necklace: [[{ id: 'BONE_NECKLACE' }], [{ id: 'STARRED_BONE_NECKLACE' }, { id: 'BALLOON_SNAKE' }]],
};

// Mage Ability adds the Implosion Belt, whose 1.25x is Ability Damage only (see abilityDamage.js) -
// which is exactly why it belongs here and in no other mode. Offered alongside Adaptive Belt rather
// than above it: they are different builds, not a progression.
const MAGE_ABILITY_EQUIPMENT_PROGRESSION = {
  ...MAGE_BEAM_EQUIPMENT_PROGRESSION,
  belt: [[{ id: 'ADAPTIVE_BELT' }, { id: 'IMPLOSION_BELT' }], [{ id: 'STARRED_ADAPTIVE_BELT' }]],
};

// No clear universal best (situational, like Slayer's pet list) - all 4 real ids sit in one flat
// tier, always compared against each other.
const MAGE_PET_PROGRESSION = [[{ petId: 'GUARDIAN' }, { petId: 'CROW' }, { petId: 'SHEEP' }, { petId: 'GOLDEN_DRAGON' }]];

// Pet Items (Textbook, Minos Relic, Hephaestus Relic - the Mage-relevant ones) get no
// curated list here: evaluatePetItemCandidates already brute-forces every real pet item
// regardless of mode (see this file's header comment), so a hand-authored allowlist would only
// ever narrow that, not improve it - the optimizer already surfaces whichever of these (or
// anything else) is genuinely best for the equipped pet.

// Archer: Slayer's lists apart from armor (above) and weapons, which are every bow.
const ARMOR_PROGRESSION_BY_MODE = {
  slayer: SLAYER_ARMOR_PROGRESSION,
  diana: DIANA_ARMOR_PROGRESSION,
  archer: ARCHER_ARMOR_PROGRESSION,
  mage: MAGE_ARMOR_PROGRESSION,
  dungeon_archer: DUNGEON_ARCHER_MODE_ARMOR,
  dungeon_mage_beam: MAGE_BEAM_ARMOR_PROGRESSION,
  dungeon_mage_ability: MAGE_ABILITY_ARMOR_PROGRESSION,
  dungeon_berserk: DUNGEON_ARCHER_ARMOR_PROGRESSION,
  dungeon_healer_tank: DUNGEON_ARCHER_ARMOR_PROGRESSION,
};
const EQUIPMENT_PROGRESSION_BY_MODE = {
  slayer: SLAYER_EQUIPMENT_PROGRESSION,
  diana: DIANA_EQUIPMENT_PROGRESSION,
  archer: SLAYER_EQUIPMENT_PROGRESSION,
  mage: MAGE_EQUIPMENT_PROGRESSION,
  dungeon_archer: DUNGEON_EQUIPMENT_PROGRESSION,
  dungeon_mage_beam: MAGE_BEAM_EQUIPMENT_PROGRESSION,
  dungeon_mage_ability: MAGE_ABILITY_EQUIPMENT_PROGRESSION,
  dungeon_berserk: DUNGEON_EQUIPMENT_PROGRESSION,
  dungeon_healer_tank: DUNGEON_EQUIPMENT_PROGRESSION,
};
// Dungeon/Archer: while a Catacombs boss head is worn, the only helmet suggested is that boss's own
// Diamond rank; already on Diamond leaves the slot empty. Applied by swapping the helmet chain
// rather than special-casing evaluateItemSlotCandidates, which every mode and slot shares.
function armorProgressionForMode(mode, loadout) {
  const progression = ARMOR_PROGRESSION_BY_MODE[mode];
  if (mode !== 'dungeon_archer' || !progression) return progression;
  const helmetId = loadout.helmet?.item?.id || null;
  if (!parseDungeonHead(helmetId)) return progression;
  const diamond = diamondCounterpartFor(helmetId);
  return { ...progression, helmet: diamond ? [[{ id: diamond }]] : [] };
}

const PET_PROGRESSION_BY_MODE = {
  slayer: SLAYER_PET_PROGRESSION,
  diana: DIANA_PET_PROGRESSION,
  archer: SLAYER_PET_PROGRESSION,
  mage: MAGE_PET_PROGRESSION,
  dungeon_archer: DUNGEON_ARCHER_MODE_PETS,
  dungeon_mage_beam: MAGE_PET_PROGRESSION,
  dungeon_mage_ability: MAGE_PET_PROGRESSION,
  dungeon_berserk: DUNGEON_ARCHER_PET_PROGRESSION,
  dungeon_healer_tank: DUNGEON_ARCHER_PET_PROGRESSION,
};
const WEAPON_PROGRESSION_BY_MODE = {
  slayer: SLAYER_WEAPON_PROGRESSION,
  diana: DIANA_WEAPON_PROGRESSION,
  archer: DUNGEON_ARCHER_WEAPON_PROGRESSION,
  mage: MAGE_WEAPON_PROGRESSION,
  dungeon_archer: DUNGEON_ARCHER_MODE_WEAPONS,
  dungeon_mage_beam: MAGE_BEAM_WEAPON_PROGRESSION,
  dungeon_mage_ability: MAGE_WEAPON_PROGRESSION,
  dungeon_berserk: DUNGEON_ARCHER_WEAPON_PROGRESSION,
  dungeon_healer_tank: DUNGEON_ARCHER_WEAPON_PROGRESSION,
};

export function hasCuratedData(mode) {
  return (
    !!WEAPON_PROGRESSION_BY_MODE[mode] ||
    !!ARMOR_PROGRESSION_BY_MODE[mode] ||
    !!EQUIPMENT_PROGRESSION_BY_MODE[mode] ||
    !!PET_PROGRESSION_BY_MODE[mode]
  );
}

// Coin cost per candidate (lib/pricing.js). '?' rather than 0 when no cost source covers this
// candidate, so it doesn't read as free beside rows with real numbers.
function withCost(result, itemData) {
  if (!result) return result;
  const cost = lookupCandidateCost(result, itemData);
  // A numeric 0 is a confirmed free cost (a Blacksmith reforge, a Power needing no stone); null is
  // unpriced. priceOf treats a 0 price as no price, so every 0 here is a deliberate return 0.
  const hasRealCost = typeof cost === 'number';
  return {
    ...result,
    cost: hasRealCost ? cost : '?',
    // Zero coins makes damage per coin unbounded; Infinity sorts free upgrades to the top of Best Value.
    ratio: hasRealCost ? (cost > 0 ? result.percentIncrease / cost : Infinity) : null,
  };
}

// Drops a candidate when another priced option in the same group - a higher or lower tier of the
// SAME option (the same gem in the same socket, the same enchant on the same item, the same
// attribute; see dominanceGroupKey) - costs no more, gains no less, and is strictly better on one
// axis. Unpriced ('?') candidates never dominate and are never dropped. groupKeyFn is required:
// there is no default group, so a slot's alternatives are never pruned against each other.
function dropDominated(results, groupKeyFn) {
  const byGroup = new Map();
  for (const r of results) {
    if (typeof r.cost !== 'number') continue; // unpriced - can't dominate, can't be judged dominated
    const key = groupKeyFn(r);
    if (key == null) continue; // not a recognized mutually-exclusive group - leave alone
    if (!byGroup.has(key)) byGroup.set(key, []);
    byGroup.get(key).push(r);
  }
  const dominated = new Set();
  for (const group of byGroup.values()) {
    for (const a of group) {
      const isDominated = group.some(
        (b) => b !== a && b.cost <= a.cost && b.percentIncrease >= a.percentIncrease && (b.cost < a.cost || b.percentIncrease > a.percentIncrease),
      );
      if (isDominated) dominated.add(a);
    }
  }
  return dominated.size ? results.filter((r) => !dominated.has(r)) : results;
}

// The group a candidate competes in, or null when it isn't a single-choice group. Most otherResults
// categories are independent of each other (a Sharpness upgrade and a Critical upgrade are both
// taken), and the accessory categories are evaluated in accessoryOptimizer.js instead.
export function dominanceGroupKey(result) {
  switch (result.category) {
    // Keyed by gem as well as socket: two gem types in one socket buy different stats, so which one
    // wins depends on the player's own Strength/Crit Damage. Only tiers of the same gem compete.
    case 'Gemstone': {
      const step = findStep(result.apply, 'setGemstone');
      return step ? `Gemstone:${step.slot}:${step.index}:${step.gem}` : null;
    }
    case 'Enchant':
    case 'Ultimate Enchant': {
      const step = findStep(result.apply, 'applyEnchant');
      return step ? `${result.category}:${step.slot}:${step.id}` : null;
    }
    case 'Attribute': {
      const step = findStep(result.apply, 'setAttributeLevel');
      return step ? `Attribute:${step.id}` : null;
    }
    case 'Essence Perk': {
      const step = findStep(result.apply, 'setEssencePerkLevel') || findStep(result.apply, 'setForbiddenBlessingLevel');
      return step ? `Essence Perk:${result.perkKey}` : null;
    }
    // One row per skill: only the immediate next level is ever offered.
    case 'Skill':
      return `Skill:${result.skillKey}`;
    case 'Potion':
      return `Potion:${result.potionKind}`;
    // One reforge per piece and one Power at a time, so only the best free one (a Blacksmith reforge,
    // a default Power) survives, along with any paid one that beats it.
    case 'Reforge':
      return `Reforge:${result.slot}`;
    case 'Power Stone':
      return 'Power Stone';
    // Everything else is independent of each other (two different enchants, two skills): no group.
    default:
      return null;
  }
}

function findStep(apply, type) {
  return (apply || []).find((s) => s.type === type);
}

// Whether the equipped item is already at this tier - its own id, or one of the equivalent lines a
// tier declares via `alsoAtThisTier`. Separate from evaluateTieredProgression's `isCurrent`, which
// stays id-based so an equivalent-but-different item is still offered the swap.
function candidateCoversId(candidate, currentId) {
  return candidate.id === currentId || !!candidate.alsoAtThisTier?.includes(currentId);
}

function findTierIndex(progression, matches) {
  for (let i = 0; i < progression.length; i++) {
    if (progression[i].some(matches)) return i;
  }
  return -1;
}

// A progression entry is either one flat chain (an array of tiers) or an object of named chains for
// a slot with several independent lines (weapons per Slayer type; the two Mage helmet lines). Only
// chains matching the equipped item are walked; if none match, every chain is walked from tier 0.
function resolveChainsToWalk(progression, currentId) {
  const chains = Array.isArray(progression) ? [progression] : Object.values(progression);
  const owned = chains.filter((chain) => findTierIndex(chain, (c) => candidateCoversId(c, currentId)) !== -1);
  return owned.length > 0 ? owned : chains;
}

// Walks every tier from the player's current position (tier 0 when unrecognized) upward, resolving
// each candidate through `evaluate` (null on a catalog miss, skipped) and keeping every improvement
// over baselineValue. Sidegrades within the current tier are evaluated too.
//
// `maxIndexOverride` caps that window at a tier index even when a later tier scores higher, so
// Kuudra power tiers are earned in order. evaluateItemSlotCandidates sets it to the current tier
// while that tier's stars aren't maxed, and to current+1 once they are. Other progressions pass
// no override.
async function evaluateTieredProgression(
  progression,
  currentIndex,
  isCurrent,
  baselineValue,
  evaluate,
  maxIndexOverride,
  alwaysIncludeLastTier,
) {
  const effectiveIndex = currentIndex === -1 ? 0 : currentIndex;
  const maxIndex = maxIndexOverride != null ? maxIndexOverride : progression.length - 1;
  const lastIndex = progression.length - 1;
  const indices = [];
  for (let i = effectiveIndex; i <= maxIndex && i < progression.length; i++) indices.push(i);
  // A chain's final tier can be independently obtainable (Diana's Challenger's/Mythos armor) rather
  // than another Kuudra step, so it is walked regardless of maxIndexOverride.
  if (alwaysIncludeLastTier && lastIndex > maxIndex && lastIndex >= effectiveIndex) indices.push(lastIndex);
  const evaluated = [];
  for (const i of indices) {
    const tierCandidates = progression[i].filter((c) => !(i === effectiveIndex && currentIndex !== -1 && isCurrent(c)));
    for (const candidate of tierCandidates) {
      // One row, or several for a candidate offered under more than one assumption (Ankylosaurus).
      for (const outcome of [await evaluate(candidate)].flat()) {
        if (!outcome) continue;
        // A 0 baseline (Ability Damage from a weapon with no ability) has no % of baseline to compute;
        // scaling the raw value keeps a positive number that ranks candidates by what they add.
        const percentIncrease = baselineValue > 0 ? ((outcome.value - baselineValue) / baselineValue) * 100 : outcome.value * 100;
        if (percentIncrease > 0.001) evaluated.push({ ...outcome, percentIncrease });
      }
    }
  }
  return evaluated;
}

// Runs the damage pipeline for one candidate loadout and reduces it to the mode's damage number,
// plus the raw sources (the baseline call reads Bonus Attack Speed off them).
//
// For the 'dps' metric against a mob with a known starting HP (lib/mobHp.js), that number is a
// fight average from lib/finalDamage.js's simulateHitByHit rather than a snapshot, so
// Execute/Prosecute's HP ramp and Venomous's stack ramp are priced. `sources` is then built at
// mobHpPercent=100 so the opening-hit entries exist for the simulation to gate per hit, and the
// window is the same 40 hits the graph shows. A mob with no known HP uses the fixed-mobHpPercent
// number. Ability and Beam metrics are unaffected.
export async function computeModeDamageAndSources(loadout, itemData, build, modeConfig, mob) {
  const startingHp =
    modeConfig.metric === 'dps'
      ? resolveStartingHp(mob?.name, modeConfig.useMasterMode, build.mobHpSelections?.[mob?.name])
      : null;
  const mobHpPercent = startingHp ? 100 : build.mobHpPercent;
  // An Infernal/Magmatic target turns the Blaze pet's Crimson Isle bonus on regardless of the manual
  // toggle, so every candidate is compared with it applied.
  const isCrimsonIsleTarget = !!mob?.types && (mob.types.includes('Infernal') || mob.types.includes('Magmatic'));
  const blazeCrimsonIsle = build.blazeCrimsonIsle || isCrimsonIsleTarget;
  // Derived by location: gates the Lonesome Miner perk to Mining Island targets
  // (lib/miningIslands.js).
  const onMiningIsland = isMiningIslandMob(mob?.name);

  const sources = await collectDamageSources(loadout, itemData, {
    playerStats: build.playerStats,
    godPotionActive: build.godPotionActive,
    attributes: build.attributes,
    miscStats: build.miscStats,
    mobHpPercent,
    infernalCrimsonStacks: build.infernalCrimsonStacks,
    useDungeonizedStats: modeConfig.useDungeonizedStats,
    swarmMobs: build.swarmMobs,
    comboKills: build.comboKills,
    legionPlayers: build.legionPlayers,
    blazeCrimsonIsle,
    bestiaryMaxedMobs: build.bestiaryMaxedMobs,
    godPotionMixin: build.godPotionMixin,
    maxedCollectionsCount: build.maxedCollectionsCount,
    blessing: build.blessing,
    essencePerks: build.essencePerks,
    onMiningIsland,
    hasJellyfishPet: build.hasJellyfishPet,
    debuffs: build.debuffs,
    buffs: build.buffs,
    importedWeapons: build.importedWeapons,
    dungeonClass: { id: build.dungeonClass, level: build.dungeonClassLevel },
  });

  // The one hit behind the panel's Per Hit view: the melee or arrow Final Damage, the Beam cut of
  // it, or the Ability hit. First Strike, Triple Strike and Berserker's opener are left out: they land
  // only on a fight's first hits, so Per Hit (and Hits Saved) show an ordinary hit (user direction 2026-12-18).
  const hitFinalDamage = computeFinalDamage(sources, mob, modeConfig.useDungeonizedStats, modeConfig.useMasterMode, true).finalDamage;

  if (modeConfig.metric === 'ability') {
    const ability = computeAbilityDamage(sources, mob, loadout, modeConfig.useDungeonizedStats, modeConfig.useMasterMode);
    const value = ability ? ability.finalDamage : 0;
    return { value, perHit: value, sources };
  }

  if (modeConfig.metric === 'beam') {
    // dps.beamProc is computed off the crit-weighted expected hit, so this metric reflects real Crit
    // Chance and Overload.
    const dps = computeDpsBreakdown(sources, mob, loadout, modeConfig.useDungeonizedStats, modeConfig.useMasterMode);
    const perHit = computeMageStaffBeamDamage(sources, mob, hitFinalDamage, modeConfig.useDungeonizedStats, modeConfig.useMasterMode).finalDamage;
    return { value: dps.beamProc.finalDamage, perHit, sources };
  }

  // A bow fires at its own rate and carries no procs or ramps, so this is the Damage page's Bow DPS.
  if (isBowEquipped(loadout)) {
    const dps = computeDpsBreakdown(sources, mob, loadout, modeConfig.useDungeonizedStats, modeConfig.useMasterMode);
    return { value: dps.bow, perHit: hitFinalDamage, sources };
  }

  // The hit-by-hit simulation only matters when something varies hit to hit: Execute/Prosecute,
  // Venomous, a class bonus that ramps (Lust for Blood), or an opening-hit bonus (First/Triple
  // Strike, or Crimson Swipe's doubled opening proc, which the steady number leaves out entirely). Without any of them every iteration
  // sees identical sources and the fight average equals computeDpsBreakdown's steady number, so the
  // per-candidate cost is skipped.
  //
  // The window is the whole fight rather than a fixed 40 hits: Execute climbs as HP drains while
  // Prosecute falls, so cutting the fight short systematically favours whichever of the two happens
  // to be ahead at hit 40 instead of over the kill the player actually makes.
  const classRamps = (sources.dungeonClassStats?.lustForBloodMeleePerHitPercent || 0) > 0;
  const opensStronger = sources.additiveNonConditional.some((e) => e.firstHitOnly) || !!computeCrimsonSwipeInfo(loadout, ARMOR_SLOTS);
  if (startingHp && (sources.executeProsecuteRate || sources.venomousProc || classRamps || opensStronger)) {
    // A fight no longer than the sample budget is walked hit by hit, as the Damage page walks it, so
    // procs land on whole hits and the two agree; sampling spreads them as fractions, which over a
    // short fight counts the wrong number of Crimson Swipes. Only a longer fight is sampled.
    const runSim = (hitCount, maxSamples) =>
      simulateHitByHit(
        sources,
        mob,
        loadout,
        startingHp,
        100,
        modeConfig.useDungeonizedStats,
        modeConfig.useMasterMode,
        hitCount,
        maxSamples,
      );
    let sim = runSim(OPTIMIZER_FIGHT_SAMPLES, null);
    if (sim.hits.length >= OPTIMIZER_FIGHT_SAMPLES) sim = runSim(MAX_SIMULATED_HITS, OPTIMIZER_FIGHT_SAMPLES);
    return { value: sim.averageDps, perHit: hitFinalDamage, sources };
  }

  const dps = computeDpsBreakdown(sources, mob, loadout, modeConfig.useDungeonizedStats, modeConfig.useMasterMode);
  return { value: dps.total, perHit: hitFinalDamage, sources };
}

// The brute-force evaluators below never await I/O, so their loops would run as one long
// synchronous task and freeze the tab. Yielding on a real macrotask lets the browser paint and
// handle input between chunks.
const MAIN_THREAD_YIELD_INTERVAL_MS = 48;
let lastYieldAt = 0;
async function yieldToMainThread() {
  if (performance.now() - lastYieldAt < MAIN_THREAD_YIELD_INTERVAL_MS) return;
  lastYieldAt = performance.now();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

// The mode's number plus the one hit behind it (`perHit`, see computeModeDamageAndSources).
export async function computeModeScore(loadout, itemData, build, modeConfig, mob) {
  await yieldToMainThread();
  const { value, perHit } = await computeModeDamageAndSources(loadout, itemData, build, modeConfig, mob);
  return { value, perHit };
}

export async function computeModeDamage(loadout, itemData, build, modeConfig, mob) {
  return (await computeModeScore(loadout, itemData, build, modeConfig, mob)).value;
}

// Shared by armor and equipment slots: identical shape, differing only in slot list, progression
// map and result category. A candidate carries over the equipped item's reforge, ultimate enchant,
// gemstones and recombobulator status, so the comparison is "same upgrades, different base item".
// Kuudra armor is ranked at 0 stars and everything else at its own max, normal enchants are left to
// their own evaluator, and rarityOverride (David's Cloak) compares at best case.
//
// Infernal Crimson's combo stacks need 2+ Infernal Crimson pieces and cap at 10. While the current
// loadout is below that threshold the player's stack slider carries no meaning, so a candidate that
// newly crosses it is evaluated at the mechanic's max. The baseline is never changed.
function withRealisticInfernalStacks(build, baselinePieces, candidateLoadout) {
  if (baselinePieces >= INFERNAL_CRIMSON_MIN_PIECES) return build;
  const candidatePieces = countSetPieces(candidateLoadout, ARMOR_SLOTS, INFERNAL_CRIMSON_SET);
  if (candidatePieces < INFERNAL_CRIMSON_MIN_PIECES) return build;
  return { ...build, infernalCrimsonStacks: INFERNAL_CRIMSON_MAX_STACKS };
}

// Gemstones carry over like reforge and recomb, but a candidate can have fewer sockets than the
// item it replaces, or sockets of another type, so a carried gem is kept only where the candidate's
// socket at that index takes it (the same check setGemstone applies) - otherwise the ranking counts
// a gem the candidate cannot hold.
function clipGemstonesToSlots(gemstones, resolved) {
  const slots = resolved?.gemstone_slots || [];
  return gemstones
    .slice(0, slots.length)
    .map((g, i) => (g && getAllowedGemsForSlotType(slots[i]?.slot_type).includes(g.gem) ? g : null));
}

// Dungeon-mode candidates are compared with their Catacombs Boost applied: a candidate built from
// emptyModifiers() defaults to dungeonized:false and would otherwise lose the whole boost.
function withDungeonizedIfRelevant(modifiers, modeConfig) {
  if (modeConfig.useDungeonizedStats) modifiers.dungeonized = true;
  return modifiers;
}

// What of the equipped item's reforge and ultimate enchant the candidate can actually hold -
// selectItem drops both on a cross-family swap (Sword/Bow/Wand) or an item-exclusive reforge. The
// value and the apply steps both read this, so they cannot diverge. An unrecognised reforge name
// carries over unchanged.
export function carriedReforgeName(currentModifiers, item, itemData) {
  const name = currentModifiers?.reforge;
  if (!name) return null;
  const meta = itemData.reforges?.[name] || itemData.reforgeStones?.[name];
  if (!meta) return name;
  return isReforgeApplicable(meta, item) ? name : null;
}

// An item swap's label names what it carries over from the current piece: "Ancient Warden Helmet
// [HAB 5]", the reforge and the ultimate enchant's Enchants-page badge and level.
function upgradedItemLabel(name, reforge, ultimate) {
  const ultimateTag = ultimate ? ` [${getEnchantCaption(ultimate.id).toUpperCase()} ${ultimate.level}]` : '';
  return `${reforge ? `${reforge} ` : ''}${name}${ultimateTag}`;
}

export function carriedUltimateEnchantment(currentModifiers, item, itemData) {
  const ultimate = currentModifiers?.ultimateEnchantment;
  if (!ultimate?.id) return null;
  const ids = getCategoryEnchantIds(itemData.enchants, resolveEnchantCategory(item.category));
  const wanted = ultimate.id.toLowerCase();
  return ids.some((id) => id.toLowerCase() === wanted) ? ultimate : null;
}

// The normal enchants that ride onto a swap candidate, same rule as the ultimate above: only the
// ones the new item's category actually accepts. A swap within one weapon family keeps the lot,
// so an upgrade is ranked against the piece it replaces rather than against a stripped copy.
export function carriedHexEnchantments(currentModifiers, item, itemData) {
  const applied = currentModifiers?.hexEnchantments;
  if (!applied?.length) return [];
  const ids = getCategoryEnchantIds(itemData.enchants, resolveEnchantCategory(item.category));
  const allowed = new Set(ids.map((id) => id.toLowerCase()));
  return applied.filter((entry) => entry?.id && allowed.has(entry.id.toLowerCase()));
}

// applyOptimizerResult replays these against BuildContext, whose selectItem resets the slot - so
// every carried modifier needs its own step or it is lost on the swap-in.
function applyEnchantSteps(slot, enchantments) {
  return enchantments.map((entry) => ({
    type: 'applyEnchant',
    slot,
    id: entry.id,
    level: entry.level,
    maxLevel: entry.maxLevel,
    removeIds: [],
  }));
}

async function evaluateItemSlotCandidates(loadout, itemData, build, modeConfig, mob, baselineValue, slots, progressionBySlot, category, mode) {
  if (!progressionBySlot) return [];
  const baselineInfernalPieces = countSetPieces(loadout, ARMOR_SLOTS, INFERNAL_CRIMSON_SET);
  const results = [];
  for (const slot of slots) {
    const progressionOrChains = progressionBySlot[slot];
    if (!progressionOrChains) continue;
    const currentModifiers = loadout[slot]?.modifiers;
    const currentItem = loadout[slot]?.item || null;
    const currentId = currentItem?.id || null;
    const slotResults = [];
    for (const progression of resolveChainsToWalk(progressionOrChains, currentId)) {
      const currentIndex = findTierIndex(progression, (c) => candidateCoversId(c, currentId));
      // Only a Kuudra-family piece restricts tier skipping: the next power tier unlocks once the
      // current tier's star cap is reached, so until then only that tier and its sidegrades are offered.
      let maxIndexOverride;
      let nextKuudraTier = null;
      let alwaysIncludeLastTier = false;
      const currentKuudraFamily =
        category === 'Armor' ? ARMOR_VARIANT_FAMILIES.find((family) => currentId?.includes(family)) || null : null;
      if (currentKuudraFamily) {
        const effectiveIndex = currentIndex === -1 ? 0 : currentIndex;
        const starsMaxed = currentIndex !== -1 && currentItem && (currentModifiers?.stars || 0) >= getMaxStarsForItem(currentItem);
        if (starsMaxed) nextKuudraTier = getVariantTierIndexForId(currentId, slot) + 1;
        maxIndexOverride = starsMaxed ? effectiveIndex + 1 : effectiveIndex;
        // A chain's final tier can be independently obtainable (Diana's Challenger's/Mythos armor,
        // from the Mythological Ritual) rather than a Kuudra step. The no-skip rule applies within
        // the Kuudra family only, so that tier stays reachable from an early Kuudra tier.
        const lastTier = progression[progression.length - 1];
        alwaysIncludeLastTier = lastTier.some((c) => !ARMOR_VARIANT_FAMILIES.some((family) => c.id?.includes(family)));
      }
      const evaluateCandidate = async (candidate) => {
        // Frozen Blaze (Dungeon/Archer) is only a real sidegrade while a Blaze pet is equipped
        //  - any candidate can carry this gate, not just Frozen Blaze.
        if (candidate.requiresPetId && loadout.pet?.item?.petId !== candidate.requiresPetId) return null;
        // Infernal can share the always-walked last tier with Crown of Avarice or Mythos, so the
        // index window alone would let a Basic piece skip straight to it.
        if (currentKuudraFamily && isKuudraArmorId(candidate.id) && getVariantTierIndexForId(candidate.id, slot) !== nextKuudraTier) return null;
        const resolved = resolveGearSummary({ id: candidate.id }, itemData);
        if (!resolved) return null; // catalog lookup failed - skip rather than guess
        const modifiers = withDungeonizedIfRelevant(emptyModifiers(), modeConfig);
        // A Rift Necklace is valued at the account's own imported Timecharms (lib/specialWeapons.js).
        const special =
          candidate.special ?? (getSpecialConfig(resolved.id)?.kind === 'riftTimecharms' ? (build.playerStats?.riftTimecharms ?? null) : null);
        if (special != null) modifiers.special = special;
        if (candidate.rarityOverride != null) modifiers.rarityOverride = candidate.rarityOverride;
        const carriedReforge = carriedReforgeName(currentModifiers, resolved, itemData);
        const carriedUltimate = carriedUltimateEnchantment(currentModifiers, resolved, itemData);
        if (carriedReforge) modifiers.reforge = carriedReforge;
        if (carriedUltimate) modifiers.ultimateEnchantment = carriedUltimate;
        const carriedHex = carriedHexEnchantments(currentModifiers, resolved, itemData);
        if (carriedHex.length) modifiers.hexEnchantments = carriedHex;
        // Same carry-over as reforge/ultimate enchant above, just missed when this evaluator was
        // first written - a candidate with real gemstones stripped off looked artificially worse
        // than the currently-equipped (gemmed) item, the exact same "understates the swap's true
        // value" bug stars had. Carried over, same as reforge/stars -
        // but clipped to the candidate's own real slot count (see clipGemstonesToSlots) rather
        // than blind, since a socket-count mismatch between old and new item can otherwise
        // overstate a candidate's value enough to flip a real downgrade into an apparent upgrade.
        if (currentModifiers?.gemstones?.length) modifiers.gemstones = clipGemstonesToSlots(currentModifiers.gemstones, resolved);
        if (currentModifiers?.recombobulated) modifiers.recombobulated = true;
        // Books are Health and Defense on armor, and Ankylosaurus turns Defense into Strength.
        const carriedBooks = category === 'Armor' ? currentModifiers?.books || 0 : 0;
        if (carriedBooks) modifiers.books = carriedBooks;
        // Kuudra armor is ranked at the 0 stars it really starts with, since re-starring it costs far
        // more than the piece: each star is then its own row (evaluateStarsCandidates). Anything else
        // is cheap to star, so it is ranked at its max rather than losing to a starred current item.
        const candidateMaxStars = isStarrableItem(resolved) && !isKuudraArmorId(resolved.id) ? getMaxStarsForItem(resolved) : 0;
        if (candidateMaxStars > 0) modifiers.stars = candidateMaxStars;
        const candidateLoadout = { ...loadout, [slot]: { item: resolved, modifiers } };
        const candidateBuild = withRealisticInfernalStacks(build, baselineInfernalPieces, candidateLoadout);
        const { value, perHit } = await computeModeScore(candidateLoadout, itemData, candidateBuild, modeConfig, mob);
        // The stars the value assumed are applied and priced with the swap (lib/pricing.js).
        const apply = [{ type: 'selectItem', slot, item: resolved }];
        if (candidateMaxStars > 0) apply.push({ type: 'setStarCount', slot, count: candidateMaxStars });
        // Keeps the applied outcome matching what the ranked value assumed (withDungeonizedIfRelevant).
        if (modifiers.dungeonized) apply.push({ type: 'setDungeonized', slot, value: true });
        if (special != null) apply.push({ type: 'setSpecialValue', slot, value: special });
        if (candidate.rarityOverride != null) apply.push({ type: 'setRarityOverride', slot, tier: candidate.rarityOverride });
        if (carriedReforge) apply.push({ type: 'applyReforge', slot, name: carriedReforge });
        if (modifiers.gemstones.length) {
          modifiers.gemstones.forEach((g, index) => {
            if (g) apply.push({ type: 'setGemstone', slot, index, gem: g.gem, tier: g.tier });
          });
        }
        if (currentModifiers?.recombobulated) apply.push({ type: 'setRecombobulated', slot, value: true });
        if (carriedUltimate) {
          apply.push({
            type: 'applyEnchant',
            slot,
            id: carriedUltimate.id,
            level: carriedUltimate.level,
            maxLevel: carriedUltimate.maxLevel,
            removeIds: [],
          });
        }
        apply.push(...applyEnchantSteps(slot, carriedHex));
        if (carriedBooks) apply.push({ type: 'setBookCount', slot, count: carriedBooks });
        // A Kuudra tier-up is a craft that consumes the worn piece, so it is priced from its recipe
        // (Essence + Kuudra Teeth + coin fee) rather than the new tier's auction price. Which piece is
        // consumed is stashed for lib/pricing.js to price. Same-family swaps only - leaving the family
        // consumes nothing and is a plain purchase.
        const replaces =
          currentKuudraFamily && resolved.id !== currentId && resolved.id.includes(currentKuudraFamily)
            ? { itemId: currentId }
            : null;
        return {
          category,
          slot,
          label: upgradedItemLabel(candidate.label || formatItemName(resolved.name), carriedReforge, carriedUltimate),
          itemId: resolved.id,
          material: resolved.material,
          color: resolved.color,
          special,
          value,
          perHit,
          replaces,
          apply,
        };
      };
      const evaluated = await evaluateTieredProgression(
        progression,
        currentIndex,
        (c) => c.id === currentId,
        baselineValue,
        evaluateCandidate,
        maxIndexOverride,
        alwaysIncludeLastTier,
      );
      slotResults.push(...evaluated);
      // Slayer and Archer only: the no-skip window covers Kuudra power tiers, but Warden, Primordial
      // and Crown of Avarice are separate helmets the crown family's chain lists as reference points. They are
      // evaluated from any Crimson tier, above or below, and kept only when they beat what is worn.
      // Applies from the chain's first Kuudra tier on: what precedes it (Tarantula Helmet) is the
      // route into Crimson, not an alternative to it. Duplicates are dropped by the dedupe below.
      if ((mode === 'slayer' || mode === 'archer') && currentKuudraFamily) {
        const isKuudra = (c) => ARMOR_VARIANT_FAMILIES.some((family) => c.id?.includes(family));
        const firstKuudraTier = progression.findIndex((tier) => tier.some(isKuudra));
        const tierLockExempt = progression.slice(Math.max(0, firstKuudraTier)).flat().filter((c) => !isKuudra(c));
        slotResults.push(...(await evaluateTieredProgression([tierLockExempt], -1, () => false, baselineValue, evaluateCandidate)));
      }
    }
    // Named chains share prefix tiers (every family's helmet chain starts at Tarantula Helmet, other
    // slots at Shadow Assassin -> Necron's Armor), so a shared step would be evaluated once per
    // matching chain. Deduped by item id plus special value, keeping Crown of Avarice's tiers apart.
    const seenKeys = new Set();
    for (const r of slotResults) {
      const key = `${r.itemId}:${r.special ?? ''}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      results.push(r);
    }
  }
  return results;
}

// Vanquished (Equipment), Final Destination (Armor) and Mythos'/Challenger's (Armor) only pay off
// with every piece worn (armorSetBonuses.js's hasFullSet), and swapping one piece at a time can lose
// damage outright by breaking the set bonus the removed piece was contributing. So each is a single
// candidate that swaps every slot at once, carrying over each slot's own reforge and ultimate
// enchant. Vanquished and Final Destination are offered in Slayer and Archer only (`modes`),
// Mythos'/Challenger's in Diana only, Wolfhound and Fragged Wolfhound (Beast Swipe) in Slayer only.
const FULL_SET_CANDIDATES = [
  {
    category: 'Full Set',
    label: 'Vanquished Equipment (Full Set)',
    slots: EQUIPMENT_SLOTS,
    idsBySlot: { necklace: 'VANQUISHED_MAGMA_NECKLACE', cloak: 'VANQUISHED_GHAST_CLOAK', belt: 'VANQUISHED_BLAZE_BELT', gloves: 'VANQUISHED_GLOWSTONE_GAUNTLET' },
    setIds: VANQUISHED_SET,
    modes: ['slayer', 'archer'],
  },
  {
    category: 'Full Set',
    label: 'Final Destination Armor (Full Set)',
    slots: ARMOR_SLOTS,
    idsBySlot: { helmet: 'FINAL_DESTINATION_HELMET', chestplate: 'FINAL_DESTINATION_CHESTPLATE', leggings: 'FINAL_DESTINATION_LEGGINGS', boots: 'FINAL_DESTINATION_BOOTS' },
    setIds: FINAL_DESTINATION_SET,
    modes: ['slayer', 'archer'],
  },
  ...['', 'STARRED_'].map((prefix) => ({
    category: 'Full Set',
    label: `${prefix ? 'Fragged ' : ''}Wolfhound Armor (Full Set)`,
    slots: ARMOR_SLOTS,
    idsBySlot: Object.fromEntries(ARMOR_SLOTS.map((slot, i) => [slot, `${prefix}${WOLFHOUND_SET[i]}`])),
    setIds: WOLFHOUND_SET.map((id) => `${prefix}${id}`),
    modes: ['slayer'],
  })),
];

// `mode` is the raw id rather than modeConfig, since 'diana' and 'slayer' resolve to an identical
// config: each set is restricted to the content that drops it.
async function evaluateFullSetCandidates(loadout, itemData, build, modeConfig, mob, mode) {
  const results = [];
  for (const set of FULL_SET_CANDIDATES) {
    if (set.modes && !set.modes.includes(mode)) continue;
    if (hasFullSet(loadout, set.slots, set.setIds)) continue; // already wearing it - nothing to suggest
    const candidateLoadout = { ...loadout };
    const apply = [];
    let allResolved = true;
    for (const slot of set.slots) {
      const resolved = resolveGearSummary({ id: set.idsBySlot[slot] }, itemData);
      if (!resolved) {
        allResolved = false;
        break;
      }
      const currentModifiers = loadout[slot]?.modifiers;
      const modifiers = withDungeonizedIfRelevant(emptyModifiers(), modeConfig);
      const carriedReforge = carriedReforgeName(currentModifiers, resolved, itemData);
      if (carriedReforge) modifiers.reforge = carriedReforge;
      const carriedUltimate = carriedUltimateEnchantment(currentModifiers, resolved, itemData);
      if (carriedUltimate) modifiers.ultimateEnchantment = carriedUltimate;
      const carriedHex = carriedHexEnchantments(currentModifiers, resolved, itemData);
      if (carriedHex.length) modifiers.hexEnchantments = carriedHex;
      // Clipped to the sockets the candidate really has (clipGemstonesToSlots).
      if (currentModifiers?.gemstones?.length) modifiers.gemstones = clipGemstonesToSlots(currentModifiers.gemstones, resolved);
      if (currentModifiers?.recombobulated) modifiers.recombobulated = true;
      const carriedBooks = ARMOR_SLOTS.includes(slot) ? currentModifiers?.books || 0 : 0;
      if (carriedBooks) modifiers.books = carriedBooks;
      candidateLoadout[slot] = { item: resolved, modifiers };
      apply.push({ type: 'selectItem', slot, item: resolved });
      // Keeps the applied outcome matching the ranked value (withDungeonizedIfRelevant).
      if (modifiers.dungeonized) apply.push({ type: 'setDungeonized', slot, value: true });
      if (carriedReforge) apply.push({ type: 'applyReforge', slot, name: carriedReforge });
      if (modifiers.gemstones.length) {
        modifiers.gemstones.forEach((g, index) => {
          if (g) apply.push({ type: 'setGemstone', slot, index, gem: g.gem, tier: g.tier });
        });
      }
      if (currentModifiers?.recombobulated) apply.push({ type: 'setRecombobulated', slot, value: true });
      if (carriedUltimate) {
        apply.push({
          type: 'applyEnchant',
          slot,
          id: carriedUltimate.id,
          level: carriedUltimate.level,
          maxLevel: carriedUltimate.maxLevel,
          removeIds: [],
        });
      }
      apply.push(...applyEnchantSteps(slot, carriedHex));
      if (carriedBooks) apply.push({ type: 'setBookCount', slot, count: carriedBooks });
    }
    if (!allResolved) continue; // catalog lookup failed - skip rather than guess
    const { value, perHit } = await computeModeScore(candidateLoadout, itemData, build, modeConfig, mob);
    results.push({ category: set.category, slot: set.slots.join('/'), label: set.label, value, perHit, apply });
  }
  return results;
}

// Weapon choice: several independent chains (SLAYER_WEAPON_PROGRESSION) target the same 'weapon'
// slot, one per Slayer reward track. Once the current weapon is recognized in one chain only that
// chain is walked, so the tracks never cross-suggest; when it matches none, every chain is walked
// from tier 0. Same comparison and apply shape as evaluateItemSlotCandidates, without a slot-keyed
// progression map.
async function evaluateWeaponProgressionCandidates(loadout, itemData, build, modeConfig, mob, mode, baselineValue) {
  let chains = WEAPON_PROGRESSION_BY_MODE[mode];
  if (!chains) return [];
  if (mode === 'slayer') {
    const allowedKeys = new Set((mob?.types || []).flatMap((t) => SLAYER_MOB_TYPE_TO_WEAPON_CHAINS[t] || []));
    chains = Object.fromEntries(Object.entries(chains).filter(([key]) => allowedKeys.has(key)));
    if (Object.keys(chains).length === 0) return [];
  }
  const currentModifiers = loadout.weapon?.modifiers;
  const currentId = loadout.weapon?.item?.id || null;
  const results = [];
  // A mob with two types (Kada Knight: zombie and wolf) walks both chains, which share weapons, so
  // each one is kept once, keyed as the armor walk dedupes.
  const seenKeys = new Set();
  for (const progression of resolveChainsToWalk(chains, currentId)) {
    const currentIndex = findTierIndex(progression, (c) => c.id === currentId);
    const evaluated = await evaluateTieredProgression(progression, currentIndex, (c) => c.id === currentId, baselineValue, async (candidate) => {
      const resolved = resolveGearSummary({ id: candidate.id }, itemData);
      if (!resolved) return null; // catalog lookup failed - skip rather than guess
      // Carries over the current weapon's reforge and ultimate enchant, as evaluateItemSlotCandidates
      // does. `forcedReforge` (Midas Sword's Gilded) replaces that carry-over with the item-exclusive
      // reforge. `special` gives the candidate its own best-case value (Midas Sword's Price Paid cap);
      // Daedalus Blade's 'bestiary' kind has no static value, so it reads
      // build.combinedMythologicalBestiaryTiers, capped at the item's own max.
      const modifiers = withDungeonizedIfRelevant(emptyModifiers(), modeConfig);
      // A forced reforge belongs to the candidate, so it applies by construction; a carried-over one
      // is checked against the new weapon (carriedReforgeName).
      const reforgeName = candidate.forcedReforge || carriedReforgeName(currentModifiers, resolved, itemData);
      if (reforgeName) modifiers.reforge = reforgeName;
      const bestiaryTiersConfig = getSpecialConfig(candidate.id);
      const specialValue =
        bestiaryTiersConfig?.kind === 'bestiary'
          ? Math.min(build.combinedMythologicalBestiaryTiers || 0, bestiaryTiersConfig.max)
          : candidate.special;
      if (specialValue != null) modifiers.special = specialValue;
      const carriedUltimate = carriedUltimateEnchantment(currentModifiers, resolved, itemData);
      if (carriedUltimate) modifiers.ultimateEnchantment = carriedUltimate;
      const carriedHex = carriedHexEnchantments(currentModifiers, resolved, itemData);
      if (carriedHex.length) modifiers.hexEnchantments = carriedHex;
      // Clipped to the sockets the candidate really has (clipGemstonesToSlots).
      if (currentModifiers?.gemstones?.length) modifiers.gemstones = clipGemstonesToSlots(currentModifiers.gemstones, resolved);
      if (currentModifiers?.recombobulated) modifiers.recombobulated = true;
      // Fragging the equipped weapon keeps its Potato Books (user-confirmed 2026-11-28); any other
      // weapon is a fresh item without them.
      const carriedBooks = FRAGGED_BASE_IDS[resolved.id] === currentId ? currentModifiers?.books || 0 : 0;
      if (carriedBooks) modifiers.books = carriedBooks;
      // A starrable weapon candidate is ranked at its max stars, as evaluateItemSlotCandidates does.
      const candidateMaxStars = isStarrableItem(resolved) ? getMaxStarsForItem(resolved) : 0;
      if (candidateMaxStars > 0) modifiers.stars = candidateMaxStars;
      const candidateLoadout = { ...loadout, weapon: { item: resolved, modifiers } };
      const { value, perHit } = await computeModeScore(candidateLoadout, itemData, build, modeConfig, mob);
      // The stars the value assumed are applied and priced with the swap (lib/pricing.js).
      const apply = [{ type: 'selectItem', slot: 'weapon', item: resolved }];
      if (candidateMaxStars > 0) apply.push({ type: 'setStarCount', slot: 'weapon', count: candidateMaxStars });
      // Keeps the applied outcome matching the ranked value (withDungeonizedIfRelevant).
      if (modifiers.dungeonized) apply.push({ type: 'setDungeonized', slot: 'weapon', value: true });
      if (reforgeName) apply.push({ type: 'applyReforge', slot: 'weapon', name: reforgeName });
      if (specialValue != null) apply.push({ type: 'setSpecialValue', slot: 'weapon', value: specialValue });
      if (modifiers.gemstones.length) {
        modifiers.gemstones.forEach((g, index) => {
          if (g) apply.push({ type: 'setGemstone', slot: 'weapon', index, gem: g.gem, tier: g.tier });
        });
      }
      if (currentModifiers?.recombobulated) apply.push({ type: 'setRecombobulated', slot: 'weapon', value: true });
      if (carriedUltimate) {
        apply.push({
          type: 'applyEnchant',
          slot: 'weapon',
          id: carriedUltimate.id,
          level: carriedUltimate.level,
          maxLevel: carriedUltimate.maxLevel,
          removeIds: [],
        });
      }
      apply.push(...applyEnchantSteps('weapon', carriedHex));
      if (carriedBooks) apply.push({ type: 'setBookCount', slot: 'weapon', count: carriedBooks });
      return {
        category: 'Weapon',
        slot: 'weapon',
        label: upgradedItemLabel(formatItemName(resolved.name), reforgeName, carriedUltimate),
        itemId: resolved.id,
        material: resolved.material,
        special: specialValue,
        value,
        perHit,
        apply,
        // Fragging keeps the worn weapon, so its stars are already paid for, like its books (user-confirmed 2026-12-30).
        fromStars: FRAGGED_BASE_IDS[resolved.id] === currentId ? currentModifiers?.stars || 0 : 0,
      };
    });
    for (const r of evaluated) {
      const key = `${r.itemId}:${r.special ?? ''}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      results.push(r);
    }
  }
  return results;
}

// Pet items that only work on one pet, so a swap to another pet can't keep them.
const PET_ITEM_ONLY_ON = {
  FOUR_EYED_FISH: 'GRIFFIN',
  GRANDMAS_KNITTING_NEEDLE: 'GRANDMA_WOLF',
  PET_ITEM_FLYING_PIG: 'PIG',
  CONTRABAND: 'PRECURSOR_DRONE',
  GRUNGLE: 'PRECURSOR_DRONE',
  MINING_OFF_CAMERA: 'PRECURSOR_DRONE',
};

// The worn pet item on a suggested pet: what the pet is scored with, the step that puts it on, and
// its name for the row's label. lib/pricing.js adds its price from the step.
function carriedPetItem(loadout, petId, itemData) {
  const id = loadout.pet?.modifiers?.petItem || null;
  if (!id || (PET_ITEM_ONLY_ON[id] && PET_ITEM_ONLY_ON[id] !== petId)) return { id: null, steps: [], label: '' };
  const name = itemData.petItems?.find((p) => p.id === id)?.name;
  return { id, steps: [{ type: 'setPetItem', slot: 'pet', petItemId: id }], label: name ? ` + ${formatItemName(name)}` : '' };
}

// Pet candidates are compared at max rarity and max level. Golden Dragon's Legendary Treasure and
// Shining Scales are the exception: they scale off the account's bank balance and Gold collection,
// so the imported values are used, falling back to 0/0 without an import.
async function evaluatePetCandidates(loadout, itemData, build, modeConfig, mob, mode, baselineValue) {
  const progression = PET_PROGRESSION_BY_MODE[mode];
  if (!progression) return [];
  const currentPetId = loadout.pet?.item?.petId || null;
  const currentIndex = findTierIndex(progression, (c) => c.petId === currentPetId);
  return evaluateTieredProgression(progression, currentIndex, (c) => c.petId === currentPetId, baselineValue, async (candidate) => {
    const petCatalog = itemData.pets?.[candidate.petId];
    if (!petCatalog) return null; // catalog lookup failed - skip rather than guess
    const tiers = Object.keys(petCatalog);
    const tier = tiers.includes('LEGENDARY') ? 'LEGENDARY' : tiers[tiers.length - 1];
    const petItem = { id: `${candidate.petId}_${tier}`, petId: candidate.petId, name: derivePetDisplayName(candidate.petId), tier, material: 'BONE' };
    // The account's own bank and Gold from the last import, else whatever the current pet carries
    // (an import from before they were kept with the account put them only on the imported pet).
    const carriedBankCoins = build.goldenDragonInputs?.bankCoins ?? (loadout.pet?.modifiers?.bankCoins || 0);
    const carriedGoldCollection = build.goldenDragonInputs?.goldCollection ?? (loadout.pet?.modifiers?.goldCollection || 0);
    const held = carriedPetItem(loadout, candidate.petId, itemData);
    const candidateLoadout = {
      ...loadout,
      pet: {
        item: petItem,
        modifiers: {
          ...emptyPetModifiers(),
          level: getMaxPetLevel(candidate.petId),
          petItem: held.id,
          bankCoins: carriedBankCoins,
          goldCollection: carriedGoldCollection,
        },
      },
    };
    const { value, perHit } = await computeModeScore(candidateLoadout, itemData, build, modeConfig, mob);
    // Ankylosaurus turns Defense into Strength, which this app only estimates, so it gets a second row
    // at 1k Defense (+500 Strength, its cap) priced the same. Not with an Absolute Unit set on, which
    // caps Defense at 400 or less, so 1k can't happen.
    if (candidate.petId === 'ANKYLOSAURUS') {
      const name = `${derivePetDisplayName(candidate.petId)} (${tier})${held.label}`;
      const apply = [{ type: 'selectItem', slot: 'pet', item: petItem }, ...held.steps];
      const row = { category: 'Pet', slot: 'pet', itemId: candidate.petId, material: 'BONE', apply };
      const rows = [{ ...row, label: `${name} [Attempted Defense Calculation]`, value, perHit }];
      if (!ABSOLUTE_UNIT_SETS.some((set) => hasFullSet(loadout, ARMOR_SLOTS, set.ids))) {
        const assumed = { ...candidateLoadout, pet: { ...candidateLoadout.pet, modifiers: { ...candidateLoadout.pet.modifiers, assumedDefense: 1000 } } };
        rows.push({ ...row, label: `${name} [Assumed 1k Defense]`, ...(await computeModeScore(assumed, itemData, build, modeConfig, mob)) });
      }
      return rows;
    }
    // Golden Dragon draws its strength from account state, so it gets two rows: this one at the
    // player's real bank and gold, and evaluateMaxGoldenDragonCandidate's at the ceiling. The apply
    // steps pin those values, since selectItem hands a freshly picked Golden Dragon maxed ones.
    const isGoldenDragon = candidate.petId === 'GOLDEN_DRAGON';
    return {
      category: 'Pet',
      slot: 'pet',
      label: isGoldenDragon
        ? `${derivePetDisplayName(candidate.petId)}${held.label} [Uses your Bank and Gold]`
        : `${derivePetDisplayName(candidate.petId)} (${tier})${held.label}`,
      itemId: candidate.petId,
      material: 'BONE',
      value,
      perHit,
      apply: [
        { type: 'selectItem', slot: 'pet', item: petItem },
        ...held.steps,
        ...(isGoldenDragon
          ? [
              { type: 'setPetBankCoins', slot: 'pet', value: carriedBankCoins },
              { type: 'setPetGoldCollection', slot: 'pet', value: carriedGoldCollection },
            ]
          : []),
      ],
    };
  });
}

// The second Golden Dragon row: the same pet with bank balance and Gold collection maxed, offered in
// every mode. Deliberately unpriced - banking a billion coins isn't a purchase.
async function evaluateMaxGoldenDragonCandidate(loadout, itemData, build, modeConfig, mob, baselineValue) {
  const petCatalog = itemData.pets?.GOLDEN_DRAGON;
  if (!petCatalog) return [];
  const tiers = Object.keys(petCatalog);
  const tier = tiers.includes('LEGENDARY') ? 'LEGENDARY' : tiers[tiers.length - 1];
  const petItem = {
    id: `GOLDEN_DRAGON_${tier}`,
    petId: 'GOLDEN_DRAGON',
    name: derivePetDisplayName('GOLDEN_DRAGON'),
    tier,
    material: 'BONE',
  };
  const held = carriedPetItem(loadout, 'GOLDEN_DRAGON', itemData);
  const modifiers = {
    ...emptyPetModifiers(),
    level: getMaxPetLevel('GOLDEN_DRAGON'),
    petItem: held.id,
    bankCoins: MAX_GOLDEN_DRAGON_BANK_COINS,
    goldCollection: SHINING_SCALES_MAX_GOLD_COLLECTION,
  };
  const { value, perHit } = await computeModeScore({ ...loadout, pet: { item: petItem, modifiers } }, itemData, build, modeConfig, mob);
  const percentIncrease = baselineValue > 0 ? ((value - baselineValue) / baselineValue) * 100 : value * 100;
  const results = [];
  // Already on a Golden Dragon: topping the bank up to 1B is its own row, costing the coins deposited
  // (lib/pricing.js reads `bankDeposit`).
  const current = loadout.pet;
  const bankCoins = current?.modifiers?.bankCoins || 0;
  if (current?.item?.petId === 'GOLDEN_DRAGON' && bankCoins < MAX_GOLDEN_DRAGON_BANK_COINS) {
    const banked = await computeModeScore(
      { ...loadout, pet: { ...current, modifiers: { ...current.modifiers, bankCoins: MAX_GOLDEN_DRAGON_BANK_COINS } } },
      itemData,
      build,
      modeConfig,
      mob,
    );
    const bankedIncrease = baselineValue > 0 ? ((banked.value - baselineValue) / baselineValue) * 100 : banked.value * 100;
    if (bankedIncrease > 0.001) {
      results.push({
        category: 'Pet',
        slot: 'pet',
        label: `${derivePetDisplayName('GOLDEN_DRAGON')} - Put ${formatCoinsShorthand(MAX_GOLDEN_DRAGON_BANK_COINS - bankCoins)} more coins in the bank`,
        itemId: 'GOLDEN_DRAGON',
        material: 'BONE',
        value: banked.value,
        perHit: banked.perHit,
        percentIncrease: bankedIncrease,
        bankDeposit: MAX_GOLDEN_DRAGON_BANK_COINS - bankCoins,
        apply: [{ type: 'setPetBankCoins', slot: 'pet', value: MAX_GOLDEN_DRAGON_BANK_COINS }],
      });
    }
  }
  if (!(percentIncrease > 0.001)) return results;
  return [
    ...results,
    {
      category: 'Pet',
      slot: 'pet',
      // SHINING_SCALES_MAX_GOLD_COLLECTION and MAX_GOLDEN_DRAGON_BANK_COINS, the two inputs it maxes.
      label: `${derivePetDisplayName('GOLDEN_DRAGON')}${held.label} [100M Gold, 1B Bank]`,
      itemId: 'GOLDEN_DRAGON',
      material: 'BONE',
      value,
      perHit,
      percentIncrease,
      unpriced: true,
      apply: [
        { type: 'selectItem', slot: 'pet', item: petItem },
        ...held.steps,
        { type: 'setPetBankCoins', slot: 'pet', value: MAX_GOLDEN_DRAGON_BANK_COINS },
        { type: 'setPetGoldCollection', slot: 'pet', value: SHINING_SCALES_MAX_GOLD_COLLECTION },
      ],
    },
  ];
}

// "Smite VII (Severed Hand)": a level reached with an item rather than a book names the item.
function enchantRowLabel(id, level) {
  const item = enchantLevelItem(id, level);
  return `${titleCaseEnchantId(id)} ${toRoman(level)}${item ? ` (${item.name})` : ''}`;
}

// Brute-forces the next level of each enchant already on the weapon. Enchants that aren't equipped
// are left to the evaluators below, since enchant-slot availability isn't modeled.
async function evaluateEnchantCandidates(loadout, itemData, build, modeConfig, mob) {
  const weapon = loadout.weapon;
  if (!weapon) return [];
  const results = [];
  for (const enchant of weapon.modifiers.hexEnchantments || []) {
    const levels = await fetchEnchantLevels(enchant.id, itemData.enchants);
    if (levels.length === 0) continue;
    const maxLevel = Math.max(...levels.map((l) => l.level));
    if (enchant.level >= maxLevel) continue;
    const nextLevel = enchant.level + 1;
    const newEnchants = (weapon.modifiers.hexEnchantments || []).map((e) =>
      e.id === enchant.id ? { ...e, level: nextLevel, maxLevel } : e,
    );
    const candidateLoadout = { ...loadout, weapon: { ...weapon, modifiers: { ...weapon.modifiers, hexEnchantments: newEnchants } } };
    const { value, perHit } = await computeModeScore(candidateLoadout, itemData, build, modeConfig, mob);
    results.push({
      category: 'Enchant',
      slot: 'weapon',
      label: enchantRowLabel(enchant.id, nextLevel),
      value,
      perHit,
      apply: [{ type: 'applyEnchant', slot: 'weapon', id: enchant.id, level: nextLevel, maxLevel, removeIds: [] }],
    });
  }
  return results;
}

// Recommends a type-bane enchant (Smite/Ender Slayer/Bane of Arthropods/Smoldering/Cubism/Impaling/
// Arcane - mobTypes.js's ENCHANT_ID_MOB_TYPES) that isn't equipped and whose mob-type condition
// matches the target. Separate from evaluateMissingEnchantCandidates below because only the one bane
// relevant to the target is offered. Recommended at the enchant's own max level.
async function evaluateMissingTypeBaneEnchantCandidates(loadout, itemData, build, modeConfig, mob) {
  const weapon = loadout.weapon;
  if (!weapon || !mob?.types?.length) return [];
  const category = resolveEnchantCategory(weapon.item.category);
  const categoryIds = new Set(getCategoryEnchantIds(itemData.enchants, category).map((id) => id.toLowerCase()));
  const equippedIds = new Set((weapon.modifiers.hexEnchantments || []).map((e) => e.id.toLowerCase()));
  const results = [];
  for (const [id, types] of Object.entries(ENCHANT_ID_MOB_TYPES)) {
    if (equippedIds.has(id) || !categoryIds.has(id) || !types.some((t) => mob.types.includes(t))) continue;
    const levels = await fetchEnchantLevels(id, itemData.enchants);
    if (levels.length === 0) continue;
    const maxLevel = Math.max(...levels.map((l) => l.level));
    const removeIds = computeConflictingEntries(id, weapon.item.lore, weapon.modifiers).map((e) => e.id);
    const newEnchants = [
      ...(weapon.modifiers.hexEnchantments || []).filter((e) => !removeIds.includes(e.id)),
      { id, level: maxLevel },
    ];
    // computeConflictingEntries includes One For All's own id when it is the current ultimate, so the
    // ultimate slot is cleared here too: filtering hexEnchantments alone would leave its +500% stacked
    // with the new enchant, which the game doesn't allow.
    const ultimateEnchantment =
      weapon.modifiers.ultimateEnchantment && removeIds.includes(weapon.modifiers.ultimateEnchantment.id)
        ? null
        : weapon.modifiers.ultimateEnchantment;
    const candidateLoadout = {
      ...loadout,
      weapon: { ...weapon, modifiers: { ...weapon.modifiers, hexEnchantments: newEnchants, ultimateEnchantment } },
    };
    const { value, perHit } = await computeModeScore(candidateLoadout, itemData, build, modeConfig, mob);
    results.push({
      category: 'Enchant',
      slot: 'weapon',
      label: enchantRowLabel(id, maxLevel),
      value,
      perHit,
      apply: [{ type: 'applyEnchant', slot: 'weapon', id, level: maxLevel, maxLevel, removeIds }],
    });
  }
  return results;
}

// Recommends any other unequipped hex enchant applicable to the weapon's category, excluding the
// type-banes above. No curated "good ones" list: every candidate is measured against the pipeline, so
// an irrelevant one computes no gain and is filtered downstream. Conflicts come from real lore,
// including One For All's removal when it is the current ultimate.
async function evaluateMissingEnchantCandidates(loadout, itemData, build, modeConfig, mob) {
  const weapon = loadout.weapon;
  if (!weapon) return [];
  const category = resolveEnchantCategory(weapon.item.category);
  const equippedIds = new Set((weapon.modifiers.hexEnchantments || []).map((e) => e.id.toLowerCase()));
  const baneIds = new Set(Object.keys(ENCHANT_ID_MOB_TYPES));
  const candidateIds = getCategoryEnchantIds(itemData.enchants, category).filter(
    (id) => !isUltimateEnchant(id) && !equippedIds.has(id.toLowerCase()) && !baneIds.has(id.toLowerCase()),
  );

  const results = [];
  for (const id of candidateIds) {
    const levels = await fetchEnchantLevels(id, itemData.enchants);
    if (levels.length === 0) continue;
    const maxLevel = Math.max(...levels.map((l) => l.level));
    const levelData = levels.find((l) => l.level === maxLevel);
    const removeIds = computeConflictingEntries(id, levelData.lore, weapon.modifiers).map((e) => e.id);
    const newEnchants = [
      ...(weapon.modifiers.hexEnchantments || []).filter((e) => !removeIds.includes(e.id)),
      { id, level: maxLevel },
    ];
    // Clears One For All as the bane evaluator does: removeIds carries its id, but the ultimate slot
    // needs clearing separately.
    const ultimateEnchantment =
      weapon.modifiers.ultimateEnchantment && removeIds.includes(weapon.modifiers.ultimateEnchantment.id)
        ? null
        : weapon.modifiers.ultimateEnchantment;
    const candidateLoadout = {
      ...loadout,
      weapon: { ...weapon, modifiers: { ...weapon.modifiers, hexEnchantments: newEnchants, ultimateEnchantment } },
    };
    const { value, perHit } = await computeModeScore(candidateLoadout, itemData, build, modeConfig, mob);
    results.push({
      category: 'Enchant',
      slot: 'weapon',
      label: enchantRowLabel(id, maxLevel),
      value,
      perHit,
      apply: [{ type: 'applyEnchant', slot: 'weapon', id, level: maxLevel, maxLevel, removeIds }],
    });
  }
  return results;
}

// One For All's flat +500% weapon damage beats any single enchant swap, so the incremental
// evaluators above can never displace it: dropping it to add one enchant is always a loss, even when
// a full enchant loadout would win. This finds the cheapest loadout that does win:
//  1. Measure every level of every enchant applicable to this weapon (hex enchants + non-OFA
//     ultimates) alone against a bare baseline, for its %DPS per coin. A heuristic, not load-bearing.
//  2. Behind each ultimate (or none), add hex levels most-efficient-first, a level at a time,
//     resolving each addition's "Conflicts:" lore against what is already picked and re-measuring the
//     cumulative total against the pipeline after each addition - never assumed additive, since some
//     enchants land in a multiplicative bucket.
//  3. Stop on the cheapest step that crosses One For All's value, drop picks left unneeded, and keep
//     the cheapest set over every ultimate.
// Approximate rather than provably cheapest. Runs only when One For All is the weapon's current
// ultimate, and for every metric except 'ability', where One For All contributes nothing.
async function evaluateCheapestOneForAllAlternative(loadout, itemData, build, modeConfig, mob, baselineValue) {
  const weapon = loadout.weapon;
  if (!weapon || modeConfig.metric === 'ability') return [];
  if ((weapon.modifiers.ultimateEnchantment?.id || '').toLowerCase() !== 'ultimate_one_for_all') return [];

  const category = resolveEnchantCategory(weapon.item.category);
  const allIds = getCategoryEnchantIds(itemData.enchants, category);
  const itemPrices = itemData.costs?.itemPrices || {};

  // Bare reference: no ultimate, no hex enchants, so every candidate is measured on a common basis.
  const bareModifiers = { ...weapon.modifiers, ultimateEnchantment: null, hexEnchantments: [] };
  const bareValue = await computeModeDamage({ ...loadout, weapon: { ...weapon, modifiers: bareModifiers } }, itemData, build, modeConfig, mob);

  // Applies one pick (id + level, hex or ultimate) to `modifiers`, resolving "Conflicts:" lore and
  // stripping any existing entry for the same id - a paid level replaces that id's free pick rather
  // than stacking with it.
  function applyPick(modifiers, pick) {
    const removeIds = computeConflictingEntries(pick.id, pick.lore, modifiers).map((e) => e.id);
    const hexEnchantments = pick.isUltimate
      ? modifiers.hexEnchantments.filter((e) => !removeIds.includes(e.id))
      : [...modifiers.hexEnchantments.filter((e) => !removeIds.includes(e.id) && e.id !== pick.id), { id: pick.id, level: pick.level, maxLevel: pick.maxLevel }];
    const ultimateEnchantment = pick.isUltimate
      ? { id: pick.id, level: pick.level, maxLevel: pick.maxLevel }
      : modifiers.ultimateEnchantment && removeIds.includes(modifiers.ultimateEnchantment.id)
        ? null
        : modifiers.ultimateEnchantment;
    return { ...modifiers, hexEnchantments, ultimateEnchantment };
  }

  // Phase 1: every level of every id, tested once against the bare baseline rather than max level
  // only - a top level can cost far more for barely more damage.
  const perIdLevels = new Map();
  for (const id of allIds) {
    if (id.toLowerCase() === 'ultimate_one_for_all') continue;
    // Combo is never recommended: its value depends on a per-fight kill streak this app has no fixed
    // assumption for.
    if (id.toLowerCase() === 'ultimate_combo') continue;
    const levels = await fetchEnchantLevels(id, itemData.enchants);
    if (levels.length === 0) continue;
    const maxLevel = Math.max(...levels.map((l) => l.level));
    const isUltimate = isUltimateEnchant(id);

    // A level with no market price is treated as free rather than excluded. Per-level effects only
    // grow, so only the highest free level is worth testing; every paid level is tested on its own.
    // An Enchanting Table level prices at 0, which counts as free here too.
    const priced = levels.map((l) => ({ ...l, cost: enchantPrice(itemPrices, id, l.level) || null }));
    const freeLevels = priced.filter((l) => l.cost == null);
    const highestFree = freeLevels.length > 0 ? freeLevels.reduce((a, b) => (b.level > a.level ? b : a)) : null;
    const testLevels = [...(highestFree ? [highestFree] : []), ...priced.filter((l) => l.cost != null)];

    const results = [];
    for (const levelData of testLevels) {
      const level = levelData.level;
      const testModifiers = {
        ...bareModifiers,
        ultimateEnchantment: isUltimate ? { id, level, maxLevel } : null,
        hexEnchantments: isUltimate ? [] : [{ id, level, maxLevel }],
      };
      const { value, perHit } = await computeModeScore({ ...loadout, weapon: { ...weapon, modifiers: testModifiers } }, itemData, build, modeConfig, mob);
      const marginal = value - bareValue;
      if (marginal <= 0) continue;
      results.push({ id, level, maxLevel, cost: levelData.cost, marginal, lore: levelData.lore, isUltimate });
    }
    if (results.length > 0) perIdLevels.set(id, results);
  }

  const valueOf = (modifiers) => computeModeDamage({ ...loadout, weapon: { ...weapon, modifiers } }, itemData, build, modeConfig, mob);
  const STRIKE_IDS = ['triple_strike', 'first_strike'];

  // Phases 2-6 build the cheapest winning set behind one fixed ultimate.
  async function cheapestSetWith(ultimate) {
    let currentModifiers = ultimate ? applyPick(bareModifiers, ultimate) : bareModifiers;
    let currentValue = await valueOf(currentModifiers);
    const held = new Map(); // id -> the hex pick in the set

    // Phase 2: each id's free tier is taken unconditionally when it adds value, before the paid
    // ranking - otherwise a free level's unbounded efficiency crowds out the paid levels that carry
    // the real gains.
    for (const results of perIdLevels.values()) {
      const free = results.find((r) => r.cost == null);
      if (!free || free.isUltimate) continue;
      currentModifiers = applyPick(currentModifiers, free);
      held.set(free.id, free);
      currentValue = await valueOf(currentModifiers);
    }

    // Phase 3: paid levels compete on cost-efficiency, each a step up from the id's current pick: the
    // standalone gain over that pick, for the price over it. Every higher level stays on offer after
    // each pick, so Critical VII (a Pointy Eye) competes once Critical VI is in rather than losing to
    // VI's 20k price up front. The step that crosses One For All gives way to the cheapest step that
    // also crosses - the most efficient one can cost far more than what was needed.
    while (currentValue <= baselineValue) {
      const steps = [];
      for (const results of perIdLevels.values()) {
        for (const r of results) {
          if (r.cost == null || r.isUltimate) continue;
          const cur = held.get(r.id);
          if (cur && cur.level >= r.level) continue;
          const gain = r.marginal - (cur?.marginal || 0);
          if (gain > 0) steps.push({ pick: r, gain, cost: Math.max(0, r.cost - (cur?.cost || 0)) });
        }
      }
      if (steps.length === 0) break;
      steps.sort((a, b) => b.gain / b.cost - a.gain / a.cost);
      let chosen = { step: steps[0], modifiers: applyPick(currentModifiers, steps[0].pick) };
      chosen.value = await valueOf(chosen.modifiers);
      if (chosen.value > baselineValue) {
        const cheaper = steps.filter((st) => st.cost < chosen.step.cost).sort((a, b) => a.cost - b.cost);
        for (const step of cheaper) {
          const modifiers = applyPick(currentModifiers, step.pick);
          const value = await valueOf(modifiers);
          if (value > baselineValue) {
            chosen = { step, modifiers, value };
            break;
          }
        }
      }
      currentModifiers = chosen.modifiers;
      currentValue = chosen.value;
      held.set(chosen.step.pick.id, chosen.step.pick);
    }

    // Phase 5: the set always carries First Strike or Triple Strike (user-set 2026-11-17). The walk
    // above skips both whenever their opening-hit bonus is worth little over the fight, so one is
    // added here: the cheapest level (a free Enchanting Table level first), then the one adding more,
    // then the higher level, with Triple Strike winning a full tie.
    if (!currentModifiers.hexEnchantments.some((e) => STRIKE_IDS.includes(e.id.toLowerCase()))) {
      let bestStrike = null;
      for (const strikeId of STRIKE_IDS) {
        const id = allIds.find((x) => x.toLowerCase() === strikeId);
        if (!id) continue;
        const levels = await fetchEnchantLevels(id, itemData.enchants);
        if (levels.length === 0) continue;
        const maxLevel = Math.max(...levels.map((l) => l.level));
        for (const l of levels) {
          const testModifiers = applyPick(currentModifiers, { id, level: l.level, maxLevel, lore: l.lore, isUltimate: false });
          const value = await valueOf(testModifiers);
          const cost = enchantPrice(itemPrices, id, l.level) || 0;
          const better =
            !bestStrike ||
            cost < bestStrike.cost ||
            (cost === bestStrike.cost && (value > bestStrike.value || (value === bestStrike.value && l.level > bestStrike.level)));
          if (better) bestStrike = { testModifiers, value, cost, level: l.level };
        }
      }
      if (bestStrike) {
        currentModifiers = bestStrike.testModifiers;
        currentValue = bestStrike.value;
      }
    }

    if (currentValue <= baselineValue) return null; // exhausted every real candidate

    // Phase 6: an early pick can be left unneeded by a later one, so each paid pick still in the set,
    // priciest first, drops to its cheapest level - or out, unless it is the set's strike - that
    // still beats One For All.
    const paidPicks = [...held.values()]
      .filter((p) => p.cost != null && currentModifiers.hexEnchantments.some((e) => e.id === p.id && e.level === p.level))
      .sort((a, b) => b.cost - a.cost);
    for (const pick of paidPicks) {
      const without = { ...currentModifiers, hexEnchantments: currentModifiers.hexEnchantments.filter((e) => e.id !== pick.id) };
      const lower = perIdLevels.get(pick.id).filter((r) => (r.cost ?? 0) < pick.cost).sort((a, b) => (a.cost ?? 0) - (b.cost ?? 0));
      for (const alt of [...(STRIKE_IDS.includes(pick.id.toLowerCase()) ? [] : [null]), ...lower]) {
        const modifiers = alt ? applyPick(without, alt) : without;
        const value = await valueOf(modifiers);
        if (value > baselineValue) {
          currentModifiers = modifiers;
          currentValue = value;
          break;
        }
      }
    }
    return { modifiers: currentModifiers, value: currentValue };
  }

  // The walk runs once per ultimate - none, or any level that adds damage - cheapest first: an
  // ultimate's price doubles per level, too lumpy to walk a level at a time, and the cheapest set
  // behind Chimera III can undercut a Chimera V that crosses alone. An ultimate that costs more than
  // the best set so far can't win.
  const setCost = (m) =>
    [...(m.ultimateEnchantment ? [m.ultimateEnchantment] : []), ...m.hexEnchantments].reduce((sum, e) => sum + (enchantPrice(itemPrices, e.id, e.level) || 0), 0);
  const ultimateOptions = [null, ...[...perIdLevels.values()].flat().filter((r) => r.isUltimate)].sort((a, b) => (a?.cost || 0) - (b?.cost || 0));
  let best = null;
  for (const ultimate of ultimateOptions) {
    if (best && (ultimate?.cost || 0) >= best.cost) break;
    const set = await cheapestSetWith(ultimate);
    if (set && (!best || setCost(set.modifiers) < best.cost)) best = { ...set, cost: setCost(set.modifiers) };
  }
  if (!best) return []; // nothing beats it here
  const currentModifiers = best.modifiers;
  const currentValue = best.value;

  const { perHit } = await computeModeScore({ ...loadout, weapon: { ...weapon, modifiers: currentModifiers } }, itemData, build, modeConfig, mob);

  // Rebuilt from the final winning state rather than the walk's history, so a pick later removed by
  // a conflict leaves no stale entry. Only the first step clears One For All; the final picks are
  // mutually non-conflicting by construction.
  const finalEntries = [...(currentModifiers.ultimateEnchantment ? [currentModifiers.ultimateEnchantment] : []), ...currentModifiers.hexEnchantments];
  const labels = finalEntries.map((e) => enchantRowLabel(e.id, e.level));
  const applySteps = finalEntries.map((e, i) => ({
    type: 'applyEnchant',
    slot: 'weapon',
    id: e.id,
    level: e.level,
    maxLevel: e.maxLevel,
    removeIds: i === 0 ? ['ultimate_one_for_all'] : [],
  }));

  return [
    {
      category: 'Enchant Set',
      slot: 'weapon',
      label: `Re-enchant instead of One For All (${labels.length}): ${labels.join(', ')}`,
      value: currentValue,
      perHit,
      apply: applySteps,
    },
  ];
}

// Ultimate enchant rows for one slot's item, shared by the weapon, armor and equipment searches. Per
// enchant: the cheapest level that beats the current setup plus the max level (two rows at most,
// since every level between them costs more and gains more than the last), and for the enchant
// already equipped just its next level. The max level is scored first, so an enchant that can't beat
// the current setup at all costs one run rather than one per level. Removes whatever
// computeConflictingEntries says the item would lose - most importantly One For All's "removes every
// other enchant" rule, which both the damage number and the swap-in action's removeIds depend on.
export async function evaluateSlotUltimateCandidates(loadout, itemData, build, modeConfig, mob, baselineValue, slot, ids, labelPrefix = '') {
  const equipped = loadout[slot];
  const current = equipped.modifiers.ultimateEnchantment;
  const currentId = current?.id?.toLowerCase() || null;
  const results = [];
  for (const id of ids) {
    const levels = (await fetchEnchantLevels(id, itemData.enchants)).map((l) => l.level).sort((a, b) => a - b);
    if (levels.length === 0) continue;
    const maxLevel = levels[levels.length - 1];
    const isEquipped = id.toLowerCase() === currentId;
    const removeIds = computeConflictingEntries(id, equipped.item.lore, equipped.modifiers).map((e) => e.id);
    const score = async (level) => {
      const candidateLoadout = {
        ...loadout,
        [slot]: {
          ...equipped,
          modifiers: {
            ...equipped.modifiers,
            ultimateEnchantment: { id, level, maxLevel },
            hexEnchantments: (equipped.modifiers.hexEnchantments || []).filter((e) => !removeIds.includes(e.id)),
          },
        },
      };
      return { level, ...(await computeModeScore(candidateLoadout, itemData, build, modeConfig, mob)) };
    };
    const row = ({ level, value, perHit }) => ({
      category: 'Ultimate Enchant',
      slot,
      label: `${labelPrefix}${titleCaseEnchantId(id)} ${toRoman(level)}`,
      value,
      perHit,
      // A tier-up of the equipped enchant only buys the books it lacks (lib/pricing.js).
      fromLevel: isEquipped ? current.level : null,
      apply: [{ type: 'applyEnchant', slot, id, level, maxLevel, removeIds }],
    });
    if (isEquipped) {
      const next = levels.find((level) => level > current.level);
      if (next != null) results.push(row(await score(next)));
      continue;
    }
    const top = await score(maxLevel);
    if (!(top.value > baselineValue)) continue;
    let cheapest = top;
    for (const level of levels) {
      if (level === maxLevel) break;
      const scored = await score(level);
      if (scored.value > baselineValue) {
        cheapest = scored;
        break;
      }
    }
    results.push(row(cheapest));
    if (cheapest.level !== maxLevel) results.push(row(top));
  }
  return results;
}

// Every ultimate enchant applicable to the weapon's category.
async function evaluateUltimateEnchantCandidates(loadout, itemData, build, modeConfig, mob, mode, baselineValue) {
  const weapon = loadout.weapon;
  if (!weapon) return [];
  const category = resolveEnchantCategory(weapon.item.category);
  const ids = getCategoryEnchantIds(itemData.enchants, category)
    .filter(isUltimateEnchant)
    // One For All is never recommended for Diana, and Combo in no mode: its value depends on a
    // per-fight kill streak this app has no fixed assumption for.
    .filter((id) => !(mode === 'diana' && id.toLowerCase() === 'ultimate_one_for_all') && id.toLowerCase() !== 'ultimate_combo');
  return evaluateSlotUltimateCandidates(loadout, itemData, build, modeConfig, mob, baselineValue, 'weapon', ids);
}

// The same search for equipment (Necklace/Cloak/Belt/Gloves). Covers every equipment ultimate
// enchant, not just "The One".
async function evaluateEquipmentUltimateEnchantCandidates(loadout, itemData, build, modeConfig, mob, baselineValue) {
  const results = [];
  for (const slot of EQUIPMENT_SLOTS) {
    const equipped = loadout[slot];
    if (!equipped?.item) continue;
    const ids = getCategoryEnchantIds(itemData.enchants, resolveEnchantCategory(equipped.item.category)).filter(isUltimateEnchant);
    results.push(...(await evaluateSlotUltimateCandidates(loadout, itemData, build, modeConfig, mob, baselineValue, slot, ids)));
  }
  return results;
}

// Slayer considers only these 8 Power Stones; every other one is excluded from the pool rather than
// ranked low, as evaluateGemstoneCandidates' RELEVANT_GEMS_BY_METRIC does. They are sidegrades, so
// the flat brute force below needs no tier structure. Labgrown's Defense counts through the wolf
// sets' Absolute Unit and Ankylosaurus.
const SLAYER_POWER_STONE_IDS = new Set(['BLOODY', 'ITCHY', 'SCORCHING', 'SHADED', 'SILKY', 'STRONG', 'HURTFUL', 'LABGROWN']);

const withTuning = (loadout, tuning) => ({ ...loadout, accessory: { ...loadout.accessory, modifiers: { ...loadout.accessory.modifiers, tuning } } });
const sameTuning = (a = {}, b = {}) => Object.keys({ ...a, ...b }).every((stat) => (a[stat] || 0) === (b[stat] || 0));
// "Scorching [Tune 100 ❁, 56 ☠, 22 ⚔]": the points spent per stat (user-set format, 2026-12-18).
const withTuneLabel = (name, tuning = {}) => {
  const spent = Object.entries(tuning)
    .filter(([, points]) => points > 0)
    .map(([stat, points]) => {
      const label = STAT_LABELS[stat]?.label || stat;
      return `${points} ${STAT_SYMBOLS[label]?.symbol || label}`;
    });
  return spent.length > 0 ? `${name} [Tune ${spent.join(', ')}]` : name;
};

// The accessory's Tuning points spent for damage (lib/tuningOptimizer.js), against the spread worn
// now, or null when that spread already does as well. Re-spending them is free.
async function bestTuningFor(loadout, itemData, build, modeConfig, mob) {
  const { allocation } = await computeOptimalTuningForMp(loadout, itemData, build, modeConfig, mob, loadout.accessory.modifiers.magicalPower);
  if (sameTuning(allocation, loadout.accessory.modifiers.tuning)) return null;
  const tuned = withTuning(loadout, allocation);
  const [score, worn] = await Promise.all([computeModeScore(tuned, itemData, build, modeConfig, mob), computeModeDamage(loadout, itemData, build, modeConfig, mob)]);
  return score.value > worn ? { tuning: allocation, ...score } : null;
}

async function evaluateTuningCandidate(loadout, itemData, build, modeConfig, mob) {
  if (!loadout.accessory) return [];
  const best = await bestTuningFor(loadout, itemData, build, modeConfig, mob);
  if (!best) return [];
  return [
    {
      category: 'Tune Optimize',
      slot: 'accessory',
      label: withTuneLabel(loadout.accessory.item?.name ?? 'Re-spend', best.tuning),
      value: best.value,
      perHit: best.perHit,
      apply: [{ type: 'setAccessoryTuning', tuning: best.tuning }],
    },
  ];
}

// Brute-forces every Power Stone (lib/accessoryPowers.js's STONE_POWERS) against the selected one,
// narrowed to SLAYER_POWER_STONE_IDS for Slayer and Diana. Each is scored with its own best Tuning
// spread, since the Power's stats move where the points do the most.
const POWER_STONE_RESTRICTED_MODES = new Set(['slayer', 'diana']);
async function evaluatePowerStoneCandidates(loadout, itemData, build, modeConfig, mob, mode) {
  if (!loadout.accessory?.item) return [];
  const currentId = loadout.accessory.item.id;
  // DEFAULT_POWERS (Fortuitous, Warrior, the Intermediate tier) need no stone and are always in the
  // pool, including in the modes whose stone list is narrowed.
  const candidatePowers = POWER_STONE_RESTRICTED_MODES.has(mode)
    ? [...DEFAULT_POWERS, ...STONE_POWERS.filter((p) => SLAYER_POWER_STONE_IDS.has(p.id))]
    : [...DEFAULT_POWERS, ...STONE_POWERS];
  const results = [];
  for (const power of candidatePowers) {
    if (power.id === currentId) continue;
    // Same {id, name, iconId, material} shape AccessoryPowerPicker.jsx's own selectItem call uses.
    const powerItem = { id: power.id, name: power.name, iconId: power.sourceItemId || null, material: power.sourceItemId ? 'SKULL' : 'BOOK' };
    const candidateLoadout = { ...loadout, accessory: { ...loadout.accessory, item: { ...loadout.accessory.item, id: power.id, name: power.name } } };
    const retuned = await bestTuningFor(candidateLoadout, itemData, build, modeConfig, mob);
    const { value, perHit } = retuned || (await computeModeScore(candidateLoadout, itemData, build, modeConfig, mob));
    results.push({
      category: 'Power Stone',
      slot: 'accessory',
      label: withTuneLabel(power.name, retuned ? retuned.tuning : loadout.accessory.modifiers.tuning),
      itemId: power.sourceItemId || null,
      material: power.sourceItemId ? 'SKULL' : 'BOOK',
      value,
      perHit,
      apply: [{ type: 'selectItem', slot: 'accessory', item: powerItem }, ...(retuned ? [{ type: 'setAccessoryTuning', tuning: retuned.tuning }] : [])],
    });
  }
  return results;
}

// Stars for the weapon and every equipped armor piece, capped at lib/starring.js's
// getMaxStarsForItem. Armor goes one star at a time (user direction 2026-12-14), so a Kuudra piece
// climbs to its last star, then to the next tier at 0 stars. A weapon gets a single jump to max.
async function evaluateStarsCandidates(loadout, itemData, build, modeConfig, mob) {
  const results = [];
  for (const slot of ['weapon', ...ARMOR_SLOTS]) {
    const equipped = loadout[slot];
    if (!equipped?.item) continue;
    const maxStars = getMaxStarsForItem(equipped.item);
    const currentStars = equipped.modifiers.stars || 0;
    if (currentStars >= maxStars) continue;
    const stars = slot === 'weapon' ? maxStars : currentStars + 1;
    const candidateLoadout = { ...loadout, [slot]: { ...equipped, modifiers: { ...equipped.modifiers, stars } } };
    const { value, perHit } = await computeModeScore(candidateLoadout, itemData, build, modeConfig, mob);
    results.push({
      category: 'Stars',
      slot,
      label: `${formatItemName(equipped.item.name)} - ${stars}✩`,
      // Per-item id and the stars already held, so lib/pricing.js can price just the added ones.
      itemId: equipped.item.id,
      fromStars: currentStars,
      material: equipped.item.material,
      color: equipped.item.color,
      value,
      perHit,
      apply: [{ type: 'setStarCount', slot, count: stars }],
    });
  }
  return results;
}

// Master Stars: Catacombs-only, unlocked per piece at 5 base stars (MASTER_STAR_MIN_BASE_STARS) and
// capped at 5, offered one at a time.
// They only pay out while Master Mode is on (lib/finalDamage.js's selectBaseStats), so candidates
// are valued with Master Mode forced on and measured against runOptimizer's matching
// `masterModeBaseline` - a non-Master baseline would credit one star with the whole mode's boost.
async function evaluateMasterStarsCandidates(loadout, itemData, build, modeConfig, mob) {
  if (!modeConfig.useDungeonizedStats) return [];
  const masterConfig = { ...modeConfig, useMasterMode: true };
  const results = [];
  // Weapon and equipment take Master Stars exactly as armour does: isStarrableItem accepts any
  // DUNGEON category and MASTER_STAR_MIN_BASE_STARS isn't armour-restricted, so only this slot list
  // decides which slots are offered them.
  for (const slot of ['weapon', ...ARMOR_SLOTS, ...EQUIPMENT_SLOTS]) {
    const equipped = loadout[slot];
    if (!equipped?.item || !isStarrableItem(equipped.item)) continue;
    // Master Stars exist only on a dungeonized copy - lib/itemStatTotals.js computes a masterStarred
    // total only when the item's dungeonized flag is set.
    if (!equipped.modifiers.dungeonized) continue;
    if ((equipped.modifiers.stars || 0) < MASTER_STAR_MIN_BASE_STARS) continue;
    const currentMasterStars = equipped.modifiers.masterStars || 0;
    if (currentMasterStars >= MAX_MASTER_STARS) continue;
    const masterStars = currentMasterStars + 1;
    const candidateLoadout = { ...loadout, [slot]: { ...equipped, modifiers: { ...equipped.modifiers, masterStars } } };
    const { value, perHit } = await computeModeScore(candidateLoadout, itemData, build, masterConfig, mob);
    results.push({
      category: 'Master Stars',
      slot,
      label: `${formatItemName(equipped.item.name)} - Master Star ${masterStars}`,
      itemId: equipped.item.id,
      value,
      perHit,
      apply: [{ type: 'setMasterStarCount', slot, count: masterStars }],
    });
  }
  return results;
}

// Pet Items: brute-forced against the full catalog (worker/src/data/petItems.json). No relevance
// allowlist is needed - lib/petItemEffects.js's parsePetItemStatBoost reads combat-stat boosts from
// lore, so an XP or cosmetic item computes no increase and is filtered out below.
async function evaluatePetItemCandidates(loadout, itemData, build, modeConfig, mob) {
  const pet = loadout.pet;
  if (!pet?.item) return [];
  const currentPetItemId = pet.modifiers?.petItem || null;
  const results = [];
  for (const petItem of itemData.petItems || []) {
    if (petItem.id === currentPetItemId) continue;
    const candidateLoadout = { ...loadout, pet: { ...pet, modifiers: { ...pet.modifiers, petItem: petItem.id } } };
    const { value, perHit } = await computeModeScore(candidateLoadout, itemData, build, modeConfig, mob);
    results.push({
      category: 'Pet Item',
      slot: 'pet',
      label: `${derivePetDisplayName(pet.item.petId)} - ${formatItemName(petItem.name)}`,
      itemId: petItem.id,
      material: petItem.material,
      value,
      perHit,
      apply: [{ type: 'setPetItem', slot: 'pet', petItemId: petItem.id }],
    });
  }
  return results;
}

// Armor reforges: a curated worst -> best progression (Pure/Fierce -> Renowned/Ancient), names and
// itemTypes from NEU-REPO's reforges.json and reforgestones.json. Equipment and weapon reforges are
// brute-forced instead, since their applicable sets differ per item and have no single order.
const ARMOR_REFORGE_PROGRESSION = [
  [{ name: 'Pure' }, { name: 'Fierce' }],
  [{ name: 'Renowned' }, { name: 'Ancient' }],
];

// A reforge changes the equipped item rather than swapping it, so results go to `otherResults`
// rather than the per-slot gear picker - same as Stars below.
async function evaluateArmorReforgeCandidates(loadout, itemData, build, modeConfig, mob, baselineValue) {
  const results = [];
  for (const slot of ARMOR_SLOTS) {
    const equipped = loadout[slot];
    if (!equipped?.item) continue;
    const currentName = equipped.modifiers.reforge || null;
    const currentIndex = findTierIndex(ARMOR_REFORGE_PROGRESSION, (c) => c.name === currentName);
    const evaluated = await evaluateTieredProgression(
      ARMOR_REFORGE_PROGRESSION,
      currentIndex,
      (c) => c.name === currentName,
      baselineValue,
      async (candidate) => {
        const candidateLoadout = { ...loadout, [slot]: { ...equipped, modifiers: { ...equipped.modifiers, reforge: candidate.name } } };
        const { value, perHit } = await computeModeScore(candidateLoadout, itemData, build, modeConfig, mob);
        return {
          category: 'Reforge',
          slot,
          label: `${formatItemName(equipped.item.name)} - ${candidate.name}`,
          value,
          perHit,
          apply: [{ type: 'applyReforge', slot, name: candidate.name }],
        };
      },
    );
    results.push(...evaluated);
  }
  return results;
}

// Weapon and equipment reforges: brute-forced against the full catalog (NEU-REPO's reforges.json +
// reforgestones.json, ~130 entries) via getApplicableReforges. Percent increase comes from
// runOptimizer's withPercent rather than being computed here, unlike armor's tiered walk above.
// Fabled's bonus is a random range ("up to +15% extra damage" on crits) rather than a fixed number,
// so a ranked comparison uses its midpoint: a 1.075x multiplier on the 0%-boost value.
const FABLED_MIDPOINT_MULTIPLIER = 1 + FABLED_CRIT_BONUS_MAX_PERCENT / 100 / 2;

// ...and only where a melee hit is measured. Fabled rides on critical hits, so it reaches the 'dps'
// metric directly and 'beam' proportionally (beam scales off the melee hit that procs it), but never
// Ability Damage, which never sees a weapon hit. Applied to candidate and baseline alike, which must
// agree or the Fabled<->other suggestions oscillate.
function fabledMultiplierFor(modeConfig) {
  return modeConfig.metric === 'ability' ? 1 : FABLED_MIDPOINT_MULTIPLIER;
}

// The same midpoint applies to the baseline when Fabled is already equipped: otherwise the baseline
// reads ~7.5% low against Fabled candidates, so every other reforge looks like an upgrade over it
// and Fabled looks like an upgrade right back.
function hasFabledReforgeEquipped(loadout) {
  return ['weapon', ...EQUIPMENT_SLOTS].some((slot) => loadout[slot]?.modifiers?.reforge === FABLED_REFORGE_NAME);
}

// Dungeon/Archer narrows equipment reforges to these for speed - ~130 reforges across 4 slots on
// top of its 26-bow weapon pool is slow. The weapon slot stays fully brute-forced. Bloodshot is
// belt-only, the endcap there.
const DUNGEON_ARCHER_EQUIPMENT_REFORGE_NAMES = new Set(['Blended', 'Waxed', 'Menacing', 'Strengthened', 'Bloodshot']);

async function evaluateWeaponAndEquipmentReforgeCandidates(loadout, itemData, build, modeConfig, mob, mode) {
  const results = [];
  for (const slot of ['weapon', ...EQUIPMENT_SLOTS]) {
    const equipped = loadout[slot];
    if (!equipped?.item) continue;
    const currentName = equipped.modifiers.reforge || null;
    let applicable = [
      ...getApplicableReforges(itemData.reforges, equipped.item),
      ...getApplicableReforges(itemData.reforgeStones, equipped.item),
    ];
    if (mode === 'dungeon_archer' && slot !== 'weapon') {
      applicable = applicable.filter((r) => DUNGEON_ARCHER_EQUIPMENT_REFORGE_NAMES.has(r.name));
    }
    for (const reforge of applicable) {
      if (reforge.name === currentName) continue;
      const candidateLoadout = { ...loadout, [slot]: { ...equipped, modifiers: { ...equipped.modifiers, reforge: reforge.name } } };
      let { value, perHit } = await computeModeScore(candidateLoadout, itemData, build, modeConfig, mob);
      // The same test as the baseline's: an equipment candidate still wears the Fabled weapon.
      if (hasFabledReforgeEquipped(candidateLoadout)) {
        value *= fabledMultiplierFor(modeConfig);
        perHit *= fabledMultiplierFor(modeConfig);
      }
      results.push({
        category: 'Reforge',
        slot,
        label: `${formatItemName(equipped.item.name)} - ${reforge.name}`,
        value,
        perHit,
        apply: [{ type: 'applyReforge', slot, name: reforge.name }],
      });
    }
  }
  return results;
}

// A gemstone slot the catalog describes with no `costs` ships open and needs no unlocking (249 of
// 823 slots, 137 of them first sockets). A MISSING catalog entry is unknown rather than free and
// keeps lib/pricing.js's unpriced treatment.
export function gemstoneSlotShipsOpen(catalogSlot) {
  return !!catalogSlot && !catalogSlot.costs;
}

const GEMSTONE_TIER_LABELS = { rough: 'Rough', flawed: 'Flawed', fine: 'Fine', flawless: 'Flawless', perfect: 'Perfect' };

// Only the gems that feed each mode's optimized number: Jasper (Strength) and Onyx (Crit Damage) for
// melee DPS, Sapphire (Intelligence) for Ability Damage, and both Sapphire and Onyx for the Mage
// Staff Beam, whose formula is MeleeFinalDamage * (0.3 + 0.0009 * Intelligence). Keyed by
// modeConfig.metric, as every other mode-specific formula choice here is.
const RELEVANT_GEMS_BY_METRIC = {
  dps: ['JASPER', 'ONYX'],
  ability: ['SAPPHIRE'],
  beam: ['SAPPHIRE', 'ONYX'],
};
// Fine tier and up; GEMSTONE_TIERS is ascending, so this is everything from 'fine' onward.
const GEMSTONE_TIERS_FINE_UP = GEMSTONE_TIERS.slice(GEMSTONE_TIERS.indexOf('fine'));

// Gemstones: brute-forced per socket across armor and the weapon, over the gems and tiers relevant
// to the mode, narrowed again to what each socket's own slot type accepts (lib/gemstones.js's
// getAllowedGemsForSlotType). A socketed slot skips its own current (gem, tier), and is unlocked by
// construction. Equipment is excluded - 1 of 143 equipment items has a socket at all.
//
// A locked slot also needs its one-time unlock price (coins + specific gem items) on top of the
// gem's market price, stashed as `gemstoneOpen`/`gemstoneUnlockCost` for lib/pricing.js, since only
// this function knows which slots are open. `gemstoneSlotsUnlocked` reflects import data only; a
// fresh item defaults to every slot locked.
async function evaluateGemstoneCandidates(loadout, itemData, build, modeConfig, mob) {
  const relevantGems = RELEVANT_GEMS_BY_METRIC[modeConfig.metric] || [];
  const results = [];
  for (const slot of [...ARMOR_SLOTS, 'weapon']) {
    const equipped = loadout[slot];
    if (!equipped?.item) continue;
    const slotCount = countGemstoneSlots(equipped.item.lore);
    if (slotCount === 0) continue;
    const currentGemstones = equipped.modifiers.gemstones || [];
    const unlockedFlags = equipped.modifiers.gemstoneSlotsUnlocked || [];
    const catalogSlots = equipped.item.gemstone_slots || [];
    for (let index = 0; index < slotCount; index++) {
      const current = currentGemstones[index];
      const allowedGems = getAllowedGemsForSlotType(catalogSlots[index]?.slot_type).filter((g) => relevantGems.includes(g));
      if (allowedGems.length === 0) continue;
      // A slot the catalog describes with no `costs` ships open. A missing catalogSlots entry stays
      // unknown and keeps the unpriced treatment; unpriced results are exempt from dropDominated, so
      // that distinction is what stops two identical sockets disagreeing about the same gem.
      const gemstoneOpen = !!current || !!unlockedFlags[index] || gemstoneSlotShipsOpen(catalogSlots[index]);
      const gemstoneUnlockCost = gemstoneOpen ? null : (itemData.costs?.gemstoneUnlockCosts?.[`${equipped.item.id}_${index}`] ?? null);
      for (const gem of allowedGems) {
        for (const tier of GEMSTONE_TIERS_FINE_UP) {
          if (current && current.gem === gem && current.tier === tier) continue;
          const newGemstones = currentGemstones.slice();
          newGemstones[index] = { gem, tier };
          const candidateLoadout = { ...loadout, [slot]: { ...equipped, modifiers: { ...equipped.modifiers, gemstones: newGemstones } } };
          const { value, perHit } = await computeModeScore(candidateLoadout, itemData, build, modeConfig, mob);
          results.push({
            category: 'Gemstone',
            slot,
            label: `${formatItemName(equipped.item.name)} - Slot ${index + 1}: ${GEMSTONE_TIER_LABELS[tier]} ${GEMSTONES[gem].label}`,
            gem,
            tier,
            value,
            perHit,
            gemstoneOpen,
            gemstoneUnlockCost,
            apply: [{ type: 'setGemstone', slot, index, gem, tier }],
          });
        }
      }
    }
  }
  return results;
}

// Essence-shop perks (lib/essencePerks.js), one candidate per perk at max level: the intermediate
// levels are the same purchase split up, and listing each would bury every other category. Cost is
// the essence ladder from the account's current level to max, resolved by lib/pricing.js.
//
// Forbidden Blessing grants no stat of its own but scales every Dungeon Blessing, so it is a real
// upgrade while blessings are active and scores 0 otherwise. It lives in `build.blessing` rather
// than the perk map, so it has its own candidate shape.
async function evaluateEssencePerkCandidates(loadout, itemData, build, modeConfig, mob) {
  const perks = build.essencePerks || {};
  const results = [];

  for (const perk of ALL_ESSENCE_PERKS) {
    const current = Math.max(0, Math.min(perk.maxLevel, Math.floor(Number(perks[perk.key]) || 0)));
    if (current >= perk.maxLevel) continue;
    const candidateBuild = { ...build, essencePerks: { ...perks, [perk.key]: perk.maxLevel } };
    const { value, perHit } = await computeModeScore(loadout, itemData, candidateBuild, modeConfig, mob);
    results.push({
      category: 'Essence Perk',
      slot: 'accessory',
      label: `${perk.name} ${current} → ${perk.maxLevel}`,
      perkKey: perk.key,
      fromLevel: current,
      toLevel: perk.maxLevel,
      value,
      perHit,
      apply: [{ type: 'setEssencePerkLevel', key: perk.key, level: perk.maxLevel }],
    });
  }

  const forbidden = Math.max(0, Math.min(FORBIDDEN_BLESSING_MAX_LEVEL, build.blessing?.forbiddenBlessingLevel || 0));
  if (forbidden < FORBIDDEN_BLESSING_MAX_LEVEL) {
    const candidateBuild = {
      ...build,
      blessing: { ...(build.blessing || {}), forbiddenBlessingLevel: FORBIDDEN_BLESSING_MAX_LEVEL },
    };
    const { value, perHit } = await computeModeScore(loadout, itemData, candidateBuild, modeConfig, mob);
    results.push({
      category: 'Essence Perk',
      slot: 'accessory',
      label: `Forbidden Blessing ${forbidden} → ${FORBIDDEN_BLESSING_MAX_LEVEL}`,
      perkKey: 'forbidden_blessing',
      fromLevel: forbidden,
      toLevel: FORBIDDEN_BLESSING_MAX_LEVEL,
      value,
      perHit,
      apply: [{ type: 'setForbiddenBlessingLevel', level: FORBIDDEN_BLESSING_MAX_LEVEL }],
    });
  }
  return results;
}

// The potion rows. Inside a dungeon this is the Dungeon Potion, outside it the God Potion
// (lib/godPotion.js) - never both, so the branches are exclusive.
//
// Drinking is free either way, so it ranks with the Skill levels rather than on coins-per-percent,
// and the row is worth whatever the account can reach (Jellyfish VII for a Jellyfish owner).
//
// The two upgrade rows - the Jellyfish pet and the Spider Egg mixin - are measured potion-on in both
// directions; against a potion-off baseline either would be credited with the whole potion.
async function evaluatePotionCandidates(loadout, itemData, build, modeConfig, mob, baselineValue, baselinePerHit) {
  const results = [];
  const relativeToPotionOn = async (over) => {
    const withPot = { ...build, godPotionActive: true };
    const before = await computeModeScore(loadout, itemData, withPot, modeConfig, mob);
    const after = await computeModeScore(loadout, itemData, { ...withPot, ...over }, modeConfig, mob);
    const percent = (a, b) => (a > 0 ? ((b - a) / a) * 100 : 0);
    return { percentIncrease: percent(before.value, after.value), hitPercentIncrease: percent(before.perHit, after.perHit) };
  };

  if (!modeConfig.useDungeonizedStats) {
    if (!build.godPotionActive) {
      const { value, perHit } = await computeModeScore(loadout, itemData, { ...build, godPotionActive: true }, modeConfig, mob);
      results.push({
        category: 'Potion',
        slot: 'accessory',
        label: 'Use God Potion',
        potionKind: 'drink',
        value,
        perHit,
        freeUpgrade: true,
        apply: [{ type: 'setGodPotionActive', value: true }],
      });
    }
    // The mixin is a step up from a plain God Potion and applies the potion too, so clicking it from
    // a potion-off build lands both.
    if (build.godPotionMixin !== 'spider_egg') {
      const { percentIncrease, hitPercentIncrease } = await relativeToPotionOn({ godPotionMixin: 'spider_egg' });
      if (percentIncrease > 0.001) {
        results.push({
          category: 'Potion',
          slot: 'accessory',
          label: 'Use Spider Egg Mixin',
          potionKind: 'mixin',
          percentIncrease,
          value: baselineValue * (1 + percentIncrease / 100),
          perHit: baselinePerHit * (1 + hitPercentIncrease / 100),
          apply: [
            { type: 'setGodPotionActive', value: true },
            { type: 'setGodPotionMixin', value: 'spider_egg' },
          ],
        });
      }
    }
    return results;
  }

  if (!build.godPotionActive) {
    const { value, perHit } = await computeModeScore(loadout, itemData, { ...build, godPotionActive: true }, modeConfig, mob);
    results.push({
      category: 'Potion',
      slot: 'accessory',
      label: 'Drink Dungeon Pot',
      potionKind: 'drink',
      value,
      perHit,
      freeUpgrade: true,
      apply: [{ type: 'setGodPotionActive', value: true }],
    });
  }

  if (!build.hasJellyfishPet) {
    const { percentIncrease, hitPercentIncrease } = await relativeToPotionOn({ hasJellyfishPet: true });
    if (percentIncrease > 0.001) {
      results.push({
        category: 'Potion',
        slot: 'accessory',
        label: 'Jellyfish Pet',
        potionKind: 'jellyfish',
        itemId: 'JELLYFISH',
        material: 'BONE',
        // Already relative to the potion-on baseline, so runOptimizer must not recompute it.
        percentIncrease,
        value: baselineValue * (1 + percentIncrease / 100),
        perHit: baselinePerHit * (1 + hitPercentIncrease / 100),
        apply: [{ type: 'setHasJellyfishPet', value: true }],
      });
    }
  }
  return results;
}

// Player levels cost time rather than coins, so they rank with the free upgrades, and only the
// immediate next level is offered. Which ones move damage isn't hardcoded: each is evaluated and the
// zero-gain ones fall out through the same percentIncrease filter as every other category.
const SKILL_LEVEL_CANDIDATES = [
  { key: 'combatLevel', name: 'Combat', max: MAX_COMBAT_LEVEL },
  { key: 'catacombsLevel', name: 'Catacombs', max: MAX_CATACOMBS_LEVEL },
  { key: 'foragingLevel', name: 'Foraging', max: MAX_FORAGING_LEVEL },
  { key: 'tamingLevel', name: 'Taming', max: MAX_TAMING_LEVEL },
  { key: 'alchemyLevel', name: 'Alchemy', max: MAX_ALCHEMY_LEVEL },
  { key: 'enchantingLevel', name: 'Enchanting', max: MAX_ENCHANTING_LEVEL },
  // Only moves damage with an Ankylosaurus equipped (it feeds Defense, which only that pet reads -
  // lib/playerDefense.js); the shared percentIncrease filter drops it for every other loadout.
  { key: 'miningLevel', name: 'Mining', max: MAX_MINING_LEVEL },
  { key: 'tarantulaSlayerLevel', name: 'Tarantula Slayer', max: MAX_TARANTULA_SLAYER_LEVEL },
  { key: 'blazeSlayerLevel', name: 'Blaze Slayer', max: MAX_BLAZE_SLAYER_LEVEL },
  // No cap - Skyblock Level keeps going, +1 Strength every 5 levels.
  { key: 'skyblockLevel', name: 'Skyblock Level', max: null },
];

// Vials of Venom: drinking the rest of the 5 in one go, priced per vial in lib/pricing.js. The API
// doesn't carry the count, so an imported account reads as 0 until the player enters it; the label says so.
async function evaluateVialOfVenomCandidate(loadout, itemData, build, modeConfig, mob) {
  const current = Math.max(0, Math.min(MAX_VIALS_OF_VENOM, Math.floor(Number(build.playerStats?.vialsOfVenom) || 0)));
  if (current >= MAX_VIALS_OF_VENOM) return [];
  const candidateBuild = { ...build, playerStats: { ...build.playerStats, vialsOfVenom: MAX_VIALS_OF_VENOM } };
  const { value, perHit } = await computeModeScore(loadout, itemData, candidateBuild, modeConfig, mob);
  return [
    {
      category: 'Consumable',
      slot: 'accessory',
      label: `Vial of Venom (Not in API) ${current} → ${MAX_VIALS_OF_VENOM}`,
      consumableId: 'VIAL_OF_VENOM',
      count: MAX_VIALS_OF_VENOM - current,
      value,
      perHit,
      apply: [{ type: 'setPlayerLevel', key: 'vialsOfVenom', value: MAX_VIALS_OF_VENOM }],
    },
  ];
}

// Liquid Tuning: drinking the rest of the 8, priced per bottle, with every Tuning point re-spent for
// the mode. Not in the API either, so an imported account reads as 0 until the player enters it.
async function evaluateLiquidTuningCandidate(loadout, itemData, build, modeConfig, mob) {
  const current = Math.max(0, Math.min(MAX_LIQUID_TUNING, Math.floor(Number(build.playerStats?.liquidTuning) || 0)));
  if (!loadout.accessory || current >= MAX_LIQUID_TUNING) return [];
  const candidateBuild = { ...build, playerStats: { ...build.playerStats, liquidTuning: MAX_LIQUID_TUNING } };
  const best = await bestTuningFor(loadout, itemData, candidateBuild, modeConfig, mob);
  if (!best) return [];
  return [
    {
      category: 'Consumable',
      slot: 'accessory',
      label: withTuneLabel(`Liquid Tuning (Not in API) ${current} → ${MAX_LIQUID_TUNING}`, best.tuning),
      consumableId: 'LIQUID_TUNING',
      count: MAX_LIQUID_TUNING - current,
      value: best.value,
      perHit: best.perHit,
      apply: [
        { type: 'setPlayerLevel', key: 'liquidTuning', value: MAX_LIQUID_TUNING },
        { type: 'setAccessoryTuning', tuning: best.tuning },
      ],
    },
  ];
}

async function evaluateSkillLevelCandidates(loadout, itemData, build, modeConfig, mob) {
  const results = [];
  for (const skill of SKILL_LEVEL_CANDIDATES) {
    const current = Math.max(0, Math.floor(Number(build.playerStats?.[skill.key]) || 0));
    if (skill.max != null && current >= skill.max) continue;
    const next = current + 1;
    const candidateBuild = { ...build, playerStats: { ...build.playerStats, [skill.key]: next } };
    const { value, perHit } = await computeModeScore(loadout, itemData, candidateBuild, modeConfig, mob);
    results.push({
      category: 'Skill',
      slot: 'accessory',
      label: `${skill.name} ${next}`,
      skillKey: skill.key,
      value,
      perHit,
      freeUpgrade: true,
      apply: [{ type: 'setPlayerLevel', key: skill.key, value: next }],
    });
  }
  return results;
}

// "The One" grows with every maxed collection and each counts the same, so only the unmaxed one
// closest to its final tier is offered. Scored through the full pipeline, so the enchant's level,
// a dungeonized piece's Catacombs boost and any doubling of the piece's stats all carry through.
// Needs the per-collection list from a Hypixel import.
export async function evaluateCollectionCandidate(loadout, itemData, build, modeConfig, mob) {
  const slot = Object.keys(loadout).find((s) => loadout[s]?.modifiers?.ultimateEnchantment?.id?.toLowerCase() === 'ultimate_the_one');
  const next = slot && (build.collections || []).filter((c) => c.amount < c.max).sort((a, b) => b.amount / b.max - a.amount / a.max)[0];
  if (!next) return [];
  const candidateBuild = { ...build, maxedCollectionsCount: (build.maxedCollectionsCount || 0) + 1 };
  const { value, perHit } = await computeModeScore(loadout, itemData, candidateBuild, modeConfig, mob);
  return [{ category: 'Collection', slot, label: `Max ${next.name} Collection`, value, perHit, apply: [{ type: 'maxCollection', id: next.id }] }];
}

// Every damage-relevant Attribute with a display name (lib/attributes.js).
const ALL_ATTRIBUTES = [
  ...RULER_ATTRIBUTES,
  ...ECHO_ATTRIBUTES,
  ...STRENGTH_ELEMENTAL_ATTRIBUTES,
  ...INTELLIGENCE_ELEMENTAL_ATTRIBUTES,
  ...OTHER_ATTRIBUTES,
];

// Attributes are compared at max level only - a level jump is bought as one stack of shards rather
// than ground out one at a time. Cost is the Worker-precomputed shard price x the shards from the
// current level to max (worker/src/index.js's computeAttributeCosts, see lib/pricing.js's 'Attribute' case).
async function evaluateAttributeCandidates(loadout, itemData, build, modeConfig, mob) {
  const results = [];
  for (const attribute of ALL_ATTRIBUTES) {
    const currentLevel = build.attributes?.[attribute.id] || 0;
    const maxLevel = getAttributeMaxLevel(attribute.id);
    if (currentLevel >= maxLevel) continue;
    const candidateBuild = { ...build, attributes: { ...build.attributes, [attribute.id]: maxLevel } };
    const { value, perHit } = await computeModeScore(loadout, itemData, candidateBuild, modeConfig, mob);
    results.push({
      category: 'Attribute',
      slot: 'attribute',
      label: `${attribute.name} ${maxLevel}`,
      value,
      perHit,
      fromLevel: currentLevel,
      apply: [{ type: 'setAttributeLevel', id: attribute.id, level: maxLevel }],
    });
  }
  return results;
}

// Recombobulator 3000: a single choice - toggle it on - brute-forced across every weapon, armor and
// equipment slot below its rarity cap. A modifier change rather than a gear swap.
async function evaluateRecombobulatorCandidates(loadout, itemData, build, modeConfig, mob) {
  const results = [];
  for (const slot of ['weapon', ...ARMOR_SLOTS, ...EQUIPMENT_SLOTS]) {
    const equipped = loadout[slot];
    if (!equipped?.item || equipped.modifiers.recombobulated) continue;
    const baseTier = equipped.modifiers.rarityOverride || reforgeRarityFor(equipped.item.id, equipped.item.tier);
    if (!canRecombobulate(baseTier)) continue;
    const candidateLoadout = { ...loadout, [slot]: { ...equipped, modifiers: { ...equipped.modifiers, recombobulated: true } } };
    const { value, perHit } = await computeModeScore(candidateLoadout, itemData, build, modeConfig, mob);
    results.push({
      category: 'Recombobulator',
      slot,
      label: `${formatItemName(equipped.item.name)} - Recombobulator 3000`,
      value,
      perHit,
      apply: [{ type: 'toggleRecombobulated', slot }],
    });
  }
  return results;
}

// NEU-REPO lists 8 ultimates for the armor categories (Bank, Last Stand, Legion, No Pain No Gain,
// Wisdom, Habanero Tactics, Bobbin Time, Refrigerate - Habanero needs lib/enchantEffects.js's
// MISSING_CATEGORY_ENCHANTS patch). Only Habanero Tactics has a damage effect this formula can
// produce, so Slayer prunes to it rather than evaluating all 8 across 4 armor slots at every level.
const SLAYER_ARMOR_ULTIMATE_IDS = new Set(['ultimate_habanero_tactics']);

// Hot/Fuming Potato Books on the weapon: one candidate straight to the 15 cap, like the other
// brute-forced upgrades. Weapon only - a book's armor bonus is Health/Defense. `fromBooks` rides
// along because books 1-10 are Hot and 11-15 Fuming (lib/pricing.js).
async function evaluatePotatoBookCandidates(loadout, itemData, build, modeConfig, mob) {
  const weapon = loadout.weapon;
  const current = weapon?.modifiers?.books || 0;
  if (!weapon?.item || current >= MAX_POTATO_BOOKS) return [];
  const candidateLoadout = { ...loadout, weapon: { ...weapon, modifiers: { ...weapon.modifiers, books: MAX_POTATO_BOOKS } } };
  const { value, perHit } = await computeModeScore(candidateLoadout, itemData, build, modeConfig, mob);
  return [
    {
      category: 'Potato Books',
      slot: 'weapon',
      label: `${formatItemName(weapon.item.name)} - Potato Books ${current} → ${MAX_POTATO_BOOKS}`,
      value,
      perHit,
      fromBooks: current,
      apply: [{ type: 'setBookCount', slot: 'weapon', count: MAX_POTATO_BOOKS }],
    },
  ];
}

// The same search per armor piece, labelled with the piece since four can carry one each.
async function evaluateArmorUltimateEnchantCandidates(loadout, itemData, build, modeConfig, mob, mode, baselineValue) {
  const results = [];
  for (const slot of ARMOR_SLOTS) {
    const equipped = loadout[slot];
    if (!equipped?.item) continue;
    let ids = getCategoryEnchantIds(itemData.enchants, resolveEnchantCategory(equipped.item.category)).filter(isUltimateEnchant);
    if (mode === 'slayer') ids = ids.filter((id) => SLAYER_ARMOR_ULTIMATE_IDS.has(id.toLowerCase()));
    const prefix = `${formatItemName(equipped.item.name)} - `;
    results.push(...(await evaluateSlotUltimateCandidates(loadout, itemData, build, modeConfig, mob, baselineValue, slot, ids, prefix)));
  }
  return results;
}

// Dedicated-slot order for the sidebar's fixed layout, one slot each.
export const OPTIMIZER_GEAR_SLOTS = ['weapon', ...ARMOR_SLOTS, ...EQUIPMENT_SLOTS, 'pet'];

// Runs every evaluator, computes % increase against the current loadout's baseline and keeps the
// genuine upgrades. Two result shapes:
// - `slots`: one array per OPTIMIZER_GEAR_SLOTS slot, holding every candidate from that slot's
//   window (see evaluateTieredProgression) rather than a single best pick, so a tier with several
//   sidegrades shows each. Empty when the slot has nothing configured or nothing beats what's worn.
// - `otherResults`: the brute-forced, non-tiered categories (Enchant, Ultimate Enchant, Power
//   Stone, Stars), sorted by %.
// Every result carries `cost`/`ratio` via withCost and lib/pricing.js - a number when a cost source
// covers that candidate, '?'/null when none does.
// OPTIMIZER_BUILD_KEYS lists every `build` field runOptimizer READS, as opposed to the mutators
// applyOptimizerResult calls. React callers use it as their dependency list, so a new read must be
// added here or the panel silently ignores that input.
// scripts/verify-dungeon-and-enchant-behavior.mjs asserts it stays complete.
export const OPTIMIZER_BUILD_KEYS = [
  'loadout',
  'playerStats',
  'attributes',
  'miscStats',
  'godPotionActive',
  'godPotionMixin',
  'mobHpPercent',
  'mobHpSelections',
  'infernalCrimsonStacks',
  'swarmMobs',
  'comboKills',
  'legionPlayers',
  'blazeCrimsonIsle',
  'bestiaryMaxedMobs',
  'combinedMythologicalBestiaryTiers',
  'maxedCollectionsCount',
  'collections',
  'goldenDragonInputs',
  'useMasterMode',
  'blessing',
  'essencePerks',
  'hasJellyfishPet',
  'debuffs',
  'buffs',
  'importedWeapons',
  'dungeonClass',
  'dungeonClassLevel',
];

export async function runOptimizer(loadout, itemData, build, mode, mob) {
  build = withOptimizerSwarmMobs(build, mode);
  const modeConfig = getModeConfig(mode, build.useMasterMode);
  const { value: baselineValue, perHit: baselinePerHit, sources: baselineSources } = await computeModeDamageAndSources(loadout, itemData, build, modeConfig, mob);
  // Only the weapon/equipment Reforge comparison uses the Fabled-adjusted baseline: no other
  // category's candidates get a Fabled multiplier, so measuring them against an inflated baseline
  // would shrink or negate real upgrades.
  const reforgeFabledFactor = hasFabledReforgeEquipped(loadout) ? fabledMultiplierFor(modeConfig) : 1;
  const reforgeBaselineValue = baselineValue * reforgeFabledFactor;
  // Master Star candidates are valued with Master Mode forced on (evaluateMasterStarsCandidates), so
  // they need a baseline measured the same way, or one star is credited with the whole mode's boost.
  // Only computed when it can differ: outside a dungeon there are no Master Star candidates, and
  // inside one with Master Mode already on the two baselines are identical.
  const masterModeBaseline =
    modeConfig.useDungeonizedStats && !modeConfig.useMasterMode
      ? await computeModeScore(loadout, itemData, build, { ...modeConfig, useMasterMode: true }, mob)
      : { value: baselineValue, perHit: baselinePerHit };

  const [
    weapons,
    armor,
    equipment,
    pets,
    maxGoldenDragon,
    enchants,
    missingTypeBaneEnchants,
    missingEnchants,
    cheapestOneForAllAlternative,
    ultimates,
    armorUltimates,
    equipmentUltimates,
    powers,
    tuning,
    stars,
    masterStars,
    armorReforges,
    weaponAndEquipmentReforges,
    recombs,
    potatoBooks,
    petItems,
    fullSets,
    gemstones,
    attributes,
    essencePerkUpgrades,
    skillLevels,
    collection,
    vialOfVenom,
    liquidTuning,
    dungeonPotion,
    // One name per evaluator below, in the same order: a missing one shifts every later result and
    // silently drops the last ones (how Vial of Venom and the Potion rows went missing).
  ] = await Promise.all([
    evaluateWeaponProgressionCandidates(loadout, itemData, build, modeConfig, mob, mode, baselineValue),
    evaluateItemSlotCandidates(loadout, itemData, build, modeConfig, mob, baselineValue, ARMOR_SLOTS, armorProgressionForMode(mode, loadout), 'Armor', mode),
    evaluateItemSlotCandidates(
      loadout,
      itemData,
      build,
      modeConfig,
      mob,
      baselineValue,
      EQUIPMENT_SLOTS,
      EQUIPMENT_PROGRESSION_BY_MODE[mode],
      'Equipment',
    ),
    evaluatePetCandidates(loadout, itemData, build, modeConfig, mob, mode, baselineValue),
    evaluateMaxGoldenDragonCandidate(loadout, itemData, build, modeConfig, mob, baselineValue),
    evaluateEnchantCandidates(loadout, itemData, build, modeConfig, mob),
    evaluateMissingTypeBaneEnchantCandidates(loadout, itemData, build, modeConfig, mob),
    evaluateMissingEnchantCandidates(loadout, itemData, build, modeConfig, mob),
    evaluateCheapestOneForAllAlternative(loadout, itemData, build, modeConfig, mob, baselineValue),
    evaluateUltimateEnchantCandidates(loadout, itemData, build, modeConfig, mob, mode, baselineValue),
    evaluateArmorUltimateEnchantCandidates(loadout, itemData, build, modeConfig, mob, mode, baselineValue),
    evaluateEquipmentUltimateEnchantCandidates(loadout, itemData, build, modeConfig, mob, baselineValue),
    evaluatePowerStoneCandidates(loadout, itemData, build, modeConfig, mob, mode),
    evaluateTuningCandidate(loadout, itemData, build, modeConfig, mob),
    evaluateStarsCandidates(loadout, itemData, build, modeConfig, mob),
    evaluateMasterStarsCandidates(loadout, itemData, build, modeConfig, mob),
    evaluateArmorReforgeCandidates(loadout, itemData, build, modeConfig, mob, baselineValue),
    evaluateWeaponAndEquipmentReforgeCandidates(loadout, itemData, build, modeConfig, mob, mode),
    evaluateRecombobulatorCandidates(loadout, itemData, build, modeConfig, mob),
    evaluatePotatoBookCandidates(loadout, itemData, build, modeConfig, mob),
    evaluatePetItemCandidates(loadout, itemData, build, modeConfig, mob),
    evaluateFullSetCandidates(loadout, itemData, build, modeConfig, mob, mode),
    evaluateGemstoneCandidates(loadout, itemData, build, modeConfig, mob),
    evaluateAttributeCandidates(loadout, itemData, build, modeConfig, mob),
    evaluateEssencePerkCandidates(loadout, itemData, build, modeConfig, mob),
    evaluateSkillLevelCandidates(loadout, itemData, build, modeConfig, mob),
    evaluateCollectionCandidate(loadout, itemData, build, modeConfig, mob),
    evaluateVialOfVenomCandidate(loadout, itemData, build, modeConfig, mob),
    evaluateLiquidTuningCandidate(loadout, itemData, build, modeConfig, mob),
    evaluatePotionCandidates(loadout, itemData, build, modeConfig, mob, baselineValue, baselinePerHit),
  ]);

  // Armor, equipment, pet and armor-reforge results already carry their own percentIncrease, since
  // evaluateTieredProgression needs it to decide whether to advance a tier. The non-tiered
  // categories below still need it computed here, with the same 0-baseline handling.
  // `perHitIncrease` is the same swap's flat change to one hit, measured against the same baseline
  // as its percent.
  const withHit = (r, baseHit) => ({ ...r, perHitIncrease: typeof r.perHit === 'number' ? r.perHit - baseHit : null });
  const withPercentUsing = (list, base, baseHit) =>
    list
      .map((r) =>
        withHit(
          {
            ...r,
            percentIncrease: base > 0 ? ((r.value - base) / base) * 100 : r.value * 100,
            // Against the same baseline as the %: Master Star and Fabled rows use their own.
            flatIncrease: r.value - base,
          },
          baseHit,
        ),
      )
      .filter((r) => r.percentIncrease > 0.001);
  const withPercent = (list) => withPercentUsing(list, baselineValue, baselinePerHit);

  const slotCandidates = [...weapons, ...armor, ...equipment, ...pets, ...maxGoldenDragon].map((r) => withHit(r, baselinePerHit));
  const slots = {};
  for (const slot of OPTIMIZER_GEAR_SLOTS) {
    slots[slot] = slotCandidates.filter((r) => r.slot === slot);
  }

  const otherResults = [
    ...withPercent([
      ...enchants,
      ...missingTypeBaneEnchants,
      ...missingEnchants,
      ...cheapestOneForAllAlternative,
      ...ultimates,
      ...armorUltimates,
      ...equipmentUltimates,
      ...powers,
      ...tuning,
      ...stars,
      ...recombs,
      ...potatoBooks,
      ...petItems,
      ...fullSets,
      ...gemstones,
      ...attributes,
      ...essencePerkUpgrades,
      ...skillLevels,
      ...collection,
      ...vialOfVenom,
      ...liquidTuning,
      ...dungeonPotion.filter((r) => r.percentIncrease == null),
    ]),
    ...withPercentUsing(weaponAndEquipmentReforges, reforgeBaselineValue, baselinePerHit * reforgeFabledFactor),
    ...dungeonPotion.filter((r) => r.percentIncrease != null).map((r) => withHit(r, baselinePerHit)),
    ...withPercentUsing(masterStars, masterModeBaseline.value, masterModeBaseline.perHit),
    ...armorReforges.map((r) => withHit(r, baselinePerHit)),
  ].sort((a, b) => b.percentIncrease - a.percentIncrease);

  // The panel's Attack Speed readout, selected rather than raw: a Final Destination full set is
  // +20 against an Ender target, and inside a dungeon this is the Catacombs-scaled total.
  const attackSpeedOf = (sources) => selectBaseStats(sources, modeConfig.useDungeonizedStats, modeConfig.useMasterMode, mob).bonus_attack_speed || 0;
  const bonusAttackSpeed = attackSpeedOf(baselineSources);
  const markAttackSpeedOnly = await attackSpeedOnlyMarker(mode, bonusAttackSpeed, { ...build, loadout }, itemData, modeConfig, mob, attackSpeedOf);

  // Priced but never pruned: every gear alternative for a slot is shown, not only those no other
  // pick beats on both cost and % (see dropDominated).
  for (const slot of OPTIMIZER_GEAR_SLOTS) slots[slot] = await markAttackSpeedOnly(slots[slot].map((r) => withCost(r, itemData)));

  return {
    baselineValue,
    baselinePerHit,
    bonusAttackSpeed,
    slots,
    otherResults: await markAttackSpeedOnly(
      dropDominated(
        otherResults.map((r) => withCost(r, itemData)),
        dominanceGroupKey,
      ),
    ),
  };
}

// Reaching 82% Bonus Attack Speed (the 0.25s melee breakpoint) is Slayer's highest priority. While
// the player is under it, a row whose only gain is a faster hit rate says so: it raises Bonus Attack
// Speed and not one hit's damage, so past 82% it would be worth nothing. Only those rows are
// re-scored, by applying their own steps to the baseline state. Not with a bow, which has no
// threshold at 82.
export const SLAYER_ATTACK_SPEED_TARGET = 82;
export const ATTACK_SPEED_ONLY_NOTE = '[REACH 82⚔ ATKSPD]';
async function attackSpeedOnlyMarker(mode, baselineAttackSpeed, baselineState, itemData, modeConfig, mob, attackSpeedOf) {
  if (mode !== 'slayer' || isBowEquipped(baselineState.loadout) || baselineAttackSpeed >= SLAYER_ATTACK_SPEED_TARGET) return async (results) => results;
  return async (results) => {
    const marked = [];
    for (const r of results) {
      if (typeof r.perHitIncrease === 'number' && r.perHitIncrease <= 1e-9 && canApplyPurely(r)) {
        const state = applyResultToState(baselineState, r, itemData);
        const { sources } = await computeModeDamageAndSources(state.loadout, itemData, state, modeConfig, mob);
        if (attackSpeedOf(sources) > baselineAttackSpeed) {
          marked.push({ ...r, label: `${r.label} ${ATTACK_SPEED_ONLY_NOTE}` });
          continue;
        }
      }
      marked.push(r);
    }
    return marked;
  };
}

// Executes one result's `apply` steps against a live BuildContext - the swap-in action. `build` must
// expose selectItem/applyEnchant/setSpecialValue/setStarCount. Steps run in order, since a Crown of
// Avarice candidate needs its item selected before its Special value can be set. Modifier setters
// pass `respectEditAll: false`: the Armor/Equipment Options "Edit All" broadcast is scoped to the
// Hex screen, not to a swap-in.
export function applyOptimizerResult(build, result) {
  for (const step of result.apply) {
    switch (step.type) {
      case 'selectItem':
        build.selectItem(step.slot, step.item);
        break;
      case 'applyEnchant':
        build.applyEnchant(step.slot, step.id, step.level, step.maxLevel, step.removeIds || [], false);
        break;
      case 'setSpecialValue':
        build.setSpecialValue(step.slot, step.value, false);
        break;
      case 'setRarityOverride':
        build.setRarityOverride(step.slot, step.tier, false);
        break;
      case 'setStarCount':
        build.setStarCount(step.slot, step.count, false);
        break;
      case 'setDungeonized':
        build.setDungeonized(step.slot, step.value);
        break;
      case 'setMasterStarCount':
        build.setMasterStars(step.slot, step.count, false);
        break;
      case 'setPetItem':
        build.setPetItem(step.petItemId);
        break;
      // Max Golden Dragon's two inputs (evaluateMaxGoldenDragonCandidate), applied so the swap-in
      // reproduces the number it was ranked at.
      case 'setPetBankCoins':
        build.setPetBankCoins(step.value);
        break;
      case 'setPetGoldCollection':
        build.setPetGoldCollection(step.value);
        break;
      // Essence-shop perks are otherwise import-only, but a clicked suggestion has to take effect.
      case 'setGodPotionActive':
        build.setGodPotionActive(step.value);
        break;
      case 'setGodPotionMixin':
        build.setGodPotionMixin(step.value);
        break;
      case 'setHasJellyfishPet':
        build.setHasJellyfishPet(step.value);
        break;
      case 'setPlayerLevel':
        build.setPlayerLevel(step.key, step.value);
        break;
      case 'maxCollection':
        build.setCollectionMaxed(step.id);
        break;
      case 'setEssencePerkLevel':
        build.setEssencePerkLevel(step.key, step.level);
        break;
      case 'setForbiddenBlessingLevel':
        build.setForbiddenBlessingLevel(step.level);
        break;
      case 'setMasterSkullTier':
        build.setMasterSkullTier(step.tier);
        break;
      case 'setAccessoryMagicalPower':
        build.setAccessoryMagicalPower(step.mp);
        break;
      case 'setAccessoryDungeonMagicalPower':
        build.setAccessoryDungeonMagicalPower(step.mp);
        break;
      case 'setAccessoryTuning':
        build.setAccessoryTuning(step.tuning);
        break;
      case 'applyReforge':
        build.applyReforge(step.slot, step.name, false);
        break;
      case 'toggleRecombobulated':
        build.toggleRecombobulated(step.slot, false);
        break;
      case 'setBookCount':
        build.setBookCount(step.slot, step.count, false);
        break;
      case 'setRecombobulated':
        build.toggleRecombobulated(step.slot, false, step.value);
        break;
      case 'setGemstone':
        build.applyGemstone(step.slot, step.index, step.gem, step.tier, false);
        break;
      case 'setAttributeLevel':
        build.setAttributeLevel(step.id, step.level);
        break;
      case 'setOwnedAccessory':
        build.setOwnedAccessory(step.id, step.tier, step.recombobulated);
        break;
      case 'removeOwnedAccessory':
        build.removeOwnedAccessory(step.id);
        break;
      default:
        break;
    }
  }
}

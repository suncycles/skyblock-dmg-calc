import { rarityColorCode, formatItemName } from './mcText';
import { tiersBelowMax, titleCaseEnchantId, toRoman } from './enchantEffects';
import { mergeStatIntoBase } from './statLines';
import { applyGemstonesToLore } from './gemstones';
import { applyReforgeToLore, applyFabledToLore } from './reforges';
import { applyBooksToLore } from './books';
import { applySpecialToLore } from './specialWeapons';
import { buildStarSuffix, buildMasterStarSuffix } from './starring';
import { bumpRarity, getDisplayTier, applyRecombToLore, applyRarityTagToLore } from './recombobulator';
import { getGearType } from './gearType';
import { applyDungeonizeToLore } from './dungeonize';
import { MYTHOLOGICAL_STAT_DOUBLE_IDS } from './armorSetBonuses';
import { computeItemStatTotals, normalizeAttackSpeedLabel } from './itemStatTotals';
import { MAX_BASE_STAT_BOOST_PERCENTAGE } from './tieredArmorStats';
import { parseBaseStatValue } from './starring';

// Past this many normal enchants they pack three to a line, comma-separated, as the in-game
// tooltip does for a heavily enchanted item; one per line ran long lists off the screen.
const PACK_ENCHANTS_OVER = 6;
const ENCHANTS_PER_PACKED_LINE = 3;

// Applied enchants, formatted for the tooltip: ultimate first (bold pink, on its own line), then
// normal enchants alphabetically, colored as in the hex: chroma at max tier, gold one below,
// dark blue otherwise. Exported (only for
// scripts/verify-dungeon-and-enchant-behavior.mjs's own use) so "the imported enchant list is
// always OUR OWN rendering, never Hypixel's raw imported text" can be regression-tested directly.
export function buildAppliedEnchantLines(modifiers) {
  if (!modifiers) return [];
  const name = (e) => `${titleCaseEnchantId(e.id)} ${toRoman(e.level)}`;
  const lines = modifiers.ultimateEnchantment ? [`§d§l${name(modifiers.ultimateEnchantment)}`] : [];
  const normals = (modifiers.hexEnchantments || [])
    .slice()
    .sort((a, b) => titleCaseEnchantId(a.id).localeCompare(titleCaseEnchantId(b.id)))
    .map((e) => `§${['z', '6'][tiersBelowMax(e)] || '9'}${name(e)}`);
  if (normals.length <= PACK_ENCHANTS_OVER) return [...lines, ...normals];
  for (let i = 0; i < normals.length; i += ENCHANTS_PER_PACKED_LINE) {
    lines.push(normals.slice(i, i + ENCHANTS_PER_PACKED_LINE).join('§7, '));
  }
  return lines;
}

// Splices applied-enchant lines in at the first blank line, matching where real tooltips show
// them. Exported for the same regression-test reason as buildAppliedEnchantLines above.
export function insertEnchantLines(lore, enchantLines) {
  if (enchantLines.length === 0) return lore;
  const blankIdx = lore.indexOf('');
  if (blankIdx === -1) return [...lore, '', ...enchantLines];
  return [...lore.slice(0, blankIdx + 1), ...enchantLines, '', ...lore.slice(blankIdx + 1)];
}

// Builds the exact real-item tooltip (title + lore) with every applied modifier baked in -
// gemstones, reforge, books/Art of War, special-weapon numbers, enchant stat bonuses and
// name lines, and recombobulation - resolved off the item's current rarity. Shared by every
// screen showing an equipped item's tooltip. Async because of the enchant stat-bonus lookup;
// callers should capture the hover anchor before awaiting.
export async function buildFullItemTooltipLines(
  item,
  modifiers,
  itemData,
  catacombsLevel,
  tamingLevel,
  wolfSlayerLevel,
  chimeraBonus,
  generalsMedallionDigits,
  manticoreClawBonus,
  // The equipped pet's effects on this item's stats - lib/petData.js's petItemStatContext(pet), the
  // same object lib/damageSources.js feeds its own stat totals, so the tooltip and the damage
  // number can't disagree (Legendary Blaze's doubled Potato Books, Blaze's Bling Armor).
  petItemCtx,
  isMythologicalTarget,
  maxedCollectionsCount,
  // The account's Essence-shop perks, which lib/damageSources.js reads too (Two-Headed Strike on
  // Renowned and Spiked).
  essencePerks = null,
) {
  if (!item || !modifiers) return [];
  const { potatoBookDoubled = false, blingArmorPercent = 0 } = petItemCtx || {};
  // rarityOverride corrects for the item's real current tier when it differs from the bundled data (e.g. David's Cloak, which upgrades via Hunting milestones rather than a real recomb).
  const baseTier = modifiers.rarityOverride || item.tier;
  const displayTier = getDisplayTier(item, modifiers);
  const gearType = getGearType(item.category);

  // The single canonical computation (lib/itemStatTotals.js) - every number this tooltip shows
  // for a stat comes from here, never re-derived by parsing rendered lore text back out.
  const totals = await computeItemStatTotals(item, modifiers, itemData, {
    catacombsLevel,
    tamingLevel,
    wolfSlayerLevel,
    chimeraBonus,
    generalsMedallionDigits,
    manticoreClawBonus,
    potatoBookDoubled,
    maxedCollectionsCount,
    blingArmorPercent,
    essencePerks,
  });
  const isMythological = isMythologicalTarget && MYTHOLOGICAL_STAT_DOUBLE_IDS.has(item.id);

  // Sets every stat line's leading number exactly once, from the already-computed total - on
  // still-pristine lore, before any of the annotate-only passes below run, so each of them finds
  // the real final number already in place and only ever appends an informational "(+X)" next to
  // it (never re-adds into it). A stat the pristine item doesn't show at all gets a brand-new line
  // here (mergeStatIntoBase's own fallback) with no separate annotation, same as before.
  let lore = normalizeAttackSpeedLabel(item.lore);
  const finalValues = {};
  for (const [statKey, t] of Object.entries(totals)) {
    const finalValue = isMythological ? t.mythologicalNonDungeonStarred : t.nonDungeonStarred;
    // mergeStatIntoBase ADDS this delta onto whatever number is literally printed in the lore
    // text below - that's the catalog's raw baseline, NOT necessarily t.pristine. The two match
    // for an ordinary item (computeItemStatTotals' own pristine IS a parse of this same text), but
    // diverge for a Gear-Score tiered-stat item (lib/tieredArmorStats.js): its bundled catalog
    // lore permanently shows the tier-1 tiered_stats value while t.pristine is the real per-copy
    // tiered value, so subtracting t.pristine here under-counts the real total by exactly that
    // gap (a Skeleton Master Chestplate would show Crit Damage 73.8% instead of its real 119.8%).
    const textPristine = parseBaseStatValue(lore, statKey) || 0;
    if (finalValue !== textPristine) finalValues[statKey] = finalValue - textPristine;
  }
  lore = mergeStatIntoBase(lore, finalValues, lore.indexOf(''));

  lore = applyGemstonesToLore(lore, modifiers.gemstones, displayTier);
  // Reforge could be a free blacksmith one or a stone-exclusive one - check both maps.
  const reforge = modifiers.reforge
    ? itemData.reforges?.[modifiers.reforge] || itemData.reforgeStones?.[modifiers.reforge]
    : null;
  lore = applyReforgeToLore(lore, modifiers.reforge, reforge, displayTier, lore.indexOf(''), catacombsLevel, essencePerks);
  lore = applyBooksToLore(lore, modifiers.books, modifiers.artOfWar, modifiers.artOfPeace, lore.indexOf(''), gearType, potatoBookDoubled);
  lore = applySpecialToLore(lore, item.id, modifiers.special);

  // Dungeonize: a dark-grey "Catacombs Boost" annotation for every stat the item already has, a
  // dark-blue second one adding Master Stars on top (shown only when the item actually has Master
  // Stars) - both already-computed totals (lib/itemStatTotals.js), just formatted here.
  if (modifiers.dungeonized) {
    lore = applyDungeonizeToLore(lore, totals, modifiers.masterStars, isMythological);
  }

  lore = insertEnchantLines(lore, buildAppliedEnchantLines(modifiers));
  if (modifiers.rarityOverride) lore = applyRarityTagToLore(lore, item.tier, baseTier);
  // Real Gear-Score tiered-stat item (Skeleton Master/Zombie Knight - lib/tieredArmorStats.js) at
  // its max boost bumps rarity +1 tier, independent of and BEFORE any Recombobulator bump (mirrors
  // getDisplayTier's own ordering above: catalog Epic -> this bump -> Legendary -> recomb bump ->
  // Mythic).
  let tierAfterBoostBump = baseTier;
  if (modifiers.baseStatBoostPercentage === MAX_BASE_STAT_BOOST_PERCENTAGE) {
    tierAfterBoostBump = bumpRarity(baseTier);
    lore = applyRarityTagToLore(lore, baseTier, tierAfterBoostBump);
  }
  if (modifiers.recombobulated) lore = applyRecombToLore(lore, tierAfterBoostBump);
  lore = applyFabledToLore(lore, modifiers.reforge);

  const reforgePrefix = modifiers.reforge ? `${modifiers.reforge} ` : '';
  const starSuffix = buildStarSuffix(modifiers.stars) + buildMasterStarSuffix(modifiers.masterStars);
  const title = `§${rarityColorCode(displayTier)}§l${reforgePrefix}${formatItemName(item.name)}${starSuffix ? ` ${starSuffix}` : ''}`;
  return [title, ...lore];
}

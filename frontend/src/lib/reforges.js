import { annotateStatLines } from './statLines';
import { getReforgeStatBonus } from './reforgeData';
import { computeAncientReforgeCritDamage, computeWitheredReforgeStrength } from './playerStats';
import { LOVING_REFORGE_NAME } from './abilityDamage';
import { computeTwoHeadedStrikeAttackSpeed } from './essencePerks';

// §9 (blue) - distinct from Gemstones' pink and Books' green.
export const REFORGE_COLOR = '9';

// The Ancient reforge's real mechanic is +1 Crit Damage per Catacombs level at every
// rarity - its bundled reforgeStats table is a stale snapshot, so always overridden here.
const ANCIENT_REFORGE_NAME = 'Ancient';

// Withered (Wither Blood stone): flat per-rarity Strength (its bundled reforgeStats table is
// correct) PLUS a separate "Withered Bonus" of +1 Strength/Catacombs level, stacked on top.
const WITHERED_REFORGE_NAME = 'Withered';

// Coldfused (Entropy Suppressor, Blaze daggers): its "While a Wisp Pet is active" bonus now applies
// unconditionally (user-confirmed), on top of the per-rarity table. NEU-REPO's text still carries
// the old condition, so the numbers live here.
export const COLDFUSED_REFORGE_NAME = 'Coldfused';
export const COLDFUSED_BONUS = { strength: 75, crit_damage: 55 };

// Fabled (Dragon Claw stone, any Sword): "Critical hits have a chance to deal up to +15% extra damage," fixed at every rarity.
export const FABLED_REFORGE_NAME = 'Fabled';
export const FABLED_CRIT_BONUS_MAX_PERCENT = 15;

// Fabled's crit-chance bonus makes real output damage a range, not a fixed number - shown as
// an explainer block at the bottom of the tooltip. The item's own "Damage:" line is left
// untouched; the range itself is computed separately via the multiplicative bucket.
export function applyFabledToLore(lore, reforgeName) {
  if (reforgeName !== FABLED_REFORGE_NAME) return lore;
  const factor = 1 + FABLED_CRIT_BONUS_MAX_PERCENT / 100;

  const explainer = [
    '',
    '§6Fabled Bonus',
    '§7Critical hits have a chance to deal up to',
    `§a+${FABLED_CRIT_BONUS_MAX_PERCENT}% §7extra damage §7(${factor}x).`,
    `§7Final Damage: §a(0% boost) ~ (+${FABLED_CRIT_BONUS_MAX_PERCENT}% boost)`,
  ];
  const insertAt = lore.findIndex((l) => l.includes('This item can be reforged'));
  if (insertAt === -1) return [...lore, ...explainer];
  const cut = insertAt > 0 && lore[insertAt - 1] === '' ? insertAt - 1 : insertAt;
  return [...lore.slice(0, cut), ...explainer, ...lore.slice(cut)];
}

// The Suspicious Vial's own lore promises a flat +15 Damage, but the real bonus scales with rarity:
// its reforgeStats table (5 at Common up to 17 at Divine), which the calculation already uses. Its
// stone tooltip gets that scale in place of the flat number.
const SUSPICIOUS_REFORGE_NAME = 'Suspicious';

export function fixReforgeStoneLore(reforgeName, reforge, lore) {
  if (reforgeName === COLDFUSED_REFORGE_NAME) return lore.filter((l) => !l.includes('While a Wisp Pet is active'));
  if (reforgeName !== SUSPICIOUS_REFORGE_NAME) return lore;
  const start = lore.findIndex((l) => l.includes('Suspicious Bonus'));
  const end = lore.findIndex((l, i) => start !== -1 && i > start && l.includes('base stats'));
  const rarities = (reforge?.requiredRarities || []).filter((r) => reforge.reforgeStats?.[r]?.damage != null);
  if (end === -1 || rarities.length === 0) return lore;
  const title = (r) => r.charAt(0) + r.slice(1).toLowerCase();
  return [
    ...lore.slice(0, start + 1),
    `§7Adds §c+${rarities.map((r) => reforge.reforgeStats[r].damage).join('/')} Damage §7to this`,
    `§7item's base stats, ${title(rarities[0])} to ${title(rarities[rarities.length - 1])}.`,
    ...lore.slice(end + 1),
  ];
}

// The real stat bonus a given reforge grants on a given item - every name-specific override
// (Ancient/Withered/Loving) lives here so both applyReforgeToLore and lib/itemStatTotals.js's
// hidden-base computation share one answer.
export function computeReforgeStatBonus(reforgeName, reforge, itemTier, catacombsLevel, essencePerks) {
  if (!reforge) return {};
  const bonus = { ...getReforgeStatBonus(reforge, itemTier) };

  // Two-Headed Strike (Dragon essence shop) adds Bonus Attack Speed to the Renowned and Spiked
  // reforges specifically - folded into the reforge's own stat block rather than added to the
  // player afterwards, so it inherits everything a reforge stat already gets downstream.
  // See lib/essencePerks.js.
  const twoHeaded = computeTwoHeadedStrikeAttackSpeed(essencePerks, reforgeName);
  if (twoHeaded > 0) bonus.bonus_attack_speed = (bonus.bonus_attack_speed || 0) + twoHeaded;

  if (reforgeName === ANCIENT_REFORGE_NAME) {
    const critDamage = computeAncientReforgeCritDamage(catacombsLevel);
    if (critDamage > 0) bonus.crit_damage = critDamage;
    else delete bonus.crit_damage;
  }

  if (reforgeName === WITHERED_REFORGE_NAME) {
    const witheredBonus = computeWitheredReforgeStrength(catacombsLevel);
    if (witheredBonus > 0) bonus.strength = (bonus.strength || 0) + witheredBonus;
  }

  if (reforgeName === COLDFUSED_REFORGE_NAME) {
    for (const [stat, value] of Object.entries(COLDFUSED_BONUS)) bonus[stat] = (bonus[stat] || 0) + value;
  }

  // Loving's bundled reforgeStats table lists a flat "+5 Ability Damage" stat, but that's really
  // a 1.05x Ability Damage multiplier - applied separately via abilityMultiplicative
  // (lib/damageSources.js) so it stacks correctly on top of any other real Ability Damage stat
  // instead of just summing with it. Stripped here so it isn't double-counted as a base stat.
  if (reforgeName === LOVING_REFORGE_NAME) delete bonus.ability_damage;

  return bonus;
}

// The leading stat number itself is set once, elsewhere, from lib/itemStatTotals.js's computed
// hidden base (which includes this same reforge bonus) - this function only ever annotates.
export function applyReforgeToLore(lore, reforgeName, reforge, itemTier, insertBeforeLineIdx, catacombsLevel, essencePerks) {
  if (!reforge) return lore;
  const bonus = computeReforgeStatBonus(reforgeName, reforge, itemTier, catacombsLevel, essencePerks);
  if (Object.keys(bonus).length === 0) return lore;
  return annotateStatLines(lore, bonus, REFORGE_COLOR, insertBeforeLineIdx);
}

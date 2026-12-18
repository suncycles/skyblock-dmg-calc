// Auto-spends Stat Tuning points through the damage pipeline, always from the gear alone: whatever is
// spent now is left out, so pressing Auto-Spend again gives the same answer.
//
// Strength, Crit Damage, Crit Chance and Intelligence go one point at a time to whichever adds the
// most, since each one multiplies into the Final Damage formula and the best stat can shift after a
// point or two lands elsewhere. Once one has won several rounds in a row it is lump-spent (see
// STREAK_THRESHOLD and BATCH_SIZE).
//
// Attack Speed only pays at fixed thresholds (lib/finalDamage.js's attackSpeedThresholds), so a
// point-by-point search never sees it coming. Every threshold the points can reach is tried instead:
// that many points into Attack Speed, the rest into the other stats in the order they were picked.
//
// Enchant-level lookups are cached per id (enchantEffects.js's fetchEnchantLevels), so repeated
// computeModeDamage calls stay cheap once the first pass warms that cache.
//
// health/defense/speed are Tuning-eligible but never reach out.baseStats and can't affect damage,
// so they are excluded from the search rather than evaluated to confirm a zero.
import { emptyAccessoryModifiers } from './defaultModifiers';
import { computeModeDamage, computeModeDamageAndSources } from './optimizer';
import { computeTotalTuningPoints, TUNING_RATE_PER_POINT } from './accessoryPowers';
import { attackSpeedThresholds, selectBaseStats } from './finalDamage';

const SMOOTH_TUNING_STATS = ['strength', 'crit_damage', 'crit_chance', 'intelligence'];
const ALL_TUNING_STATS = ['health', 'defense', 'speed', 'strength', 'crit_damage', 'crit_chance', 'bonus_attack_speed', 'intelligence'];

// Points that carry the gear's Attack Speed to each threshold still ahead of it, dropping any that
// cost more than there is to spend.
function attackSpeedSpends(gearAttackSpeed, totalPoints, loadout) {
  return attackSpeedThresholds(loadout)
    .filter((threshold) => threshold > gearAttackSpeed)
    .map((threshold) => Math.ceil((threshold - gearAttackSpeed) / TUNING_RATE_PER_POINT.bonus_attack_speed - 1e-6))
    .filter((points) => points <= totalPoints);
}

// The candidate stats for a mode, excluding the smooth stats its formula provably never reads, so
// the search never spends a pipeline call confirming a guaranteed zero:
//   - 'ability': computeAbilityDamage reads Intelligence and nothing else here - no Strength or Crit
//     Damage term, and abilities don't crit. The search short-circuits this case entirely.
//   - 'dps' (melee/arrow): computeFinalDamage has no Intelligence term; that stat only feeds Ability
//     Damage.
//   - 'beam': computeMageStaffBeamDamage scales off both the melee hit and Intelligence, so every
//     smooth stat stays in.
function relevantSmoothStats(metric) {
  if (metric === 'ability') return ['intelligence'];
  if (metric === 'beam') return SMOOTH_TUNING_STATS;
  return SMOOTH_TUNING_STATS.filter((s) => s !== 'intelligence');
}

// Crit Chance clamps past its cap - 100%, or 200% with an Overload bow (see computeDpsBreakdown's
// megaCritChance) - so once gear plus spent points cross it, further Crit Chance points are worth 0.
// Checked with the same per-point rate the formula applies, rather than re-confirming a zero with a
// pipeline call every round.
function isCritChanceCapped(gearCritChance, allocation, hasOverload) {
  const current = gearCritChance + allocation.crit_chance * TUNING_RATE_PER_POINT.crit_chance;
  return current >= (hasOverload ? 200 : 100);
}

// Once a stat has won this many consecutive rounds, it is lump-spent rather than re-confirmed a
// point at a time. This is exact for Strength, Crit Damage and Intelligence: every formula that
// reads them multiplies them in as a bare (1 + stat/100[*scaling]) factor with the other stats held
// fixed during the batch, so each one's marginal rate is constant and batching can't change the
// final allocation.
const STREAK_THRESHOLD = 6;
const BATCH_SIZE = 24;

// Returns { allocation, nextStat }. `allocation` is a full {statKey: points} map over all 8
// TUNING_STATS keys - 0 for the three damage-irrelevant ones - maximizing computeModeDamage for the
// loadout, mode and mob while spending exactly `totalPoints`. `nextStat` is where one more point
// would go, reused by accessoryOptimizer.js's topUpTuning instead of re-testing every stat.
// `loadout.accessory` may be absent: spending Tuning points works without a Power selected, as
// Magical Power itself does.
export async function computeOptimalTuning(loadout, itemData, build, modeConfig, mob, totalPoints) {
  const unspent = Object.fromEntries(ALL_TUNING_STATS.map((s) => [s, 0]));
  if (totalPoints <= 0) return { allocation: unspent, nextStat: null };

  // Ability Damage doesn't crit and has no hit-rate dependency, and Intelligence is the only stat
  // that moves it, so every point goes there with no comparison.
  if (modeConfig.metric === 'ability') return { allocation: { ...unspent, intelligence: totalPoints }, nextStat: 'intelligence' };

  const accessorySlot = loadout.accessory || { item: null, modifiers: emptyAccessoryModifiers() };
  const withTuning = (tuning) => ({ ...loadout, accessory: { ...accessorySlot, modifiers: { ...accessorySlot.modifiers, tuning } } });
  const valueOf = (tuning) => computeModeDamage(withTuning(tuning), itemData, build, modeConfig, mob);

  const gear = await computeModeDamageAndSources(withTuning(unspent), itemData, build, modeConfig, mob);
  // Through selectBaseStats, not the raw block: that one misses Final Destination's +20 Bonus
  // Attack Speed against Ender mobs and the Catacombs-scaled totals, which would aim at a threshold
  // the gear has already crossed.
  const gearStats = selectBaseStats(gear.sources, modeConfig.useDungeonizedStats, modeConfig.useMasterMode, mob);
  const gearCritChance = gearStats.crit_chance || 0;
  const hasOverload = (gear.sources.overloadBonusPercent || 0) > 0;
  const smoothStats = relevantSmoothStats(modeConfig.metric);

  // The stat each point goes to, best first, with nothing in Attack Speed. Attack Speed scales every
  // hit alike, so spending some of the points there just cuts this list short.
  const order = [];
  const spent = { ...unspent };
  let currentValue = gear.value;
  let streak = 0;
  while (order.length < totalPoints) {
    const remaining = totalPoints - order.length;
    const last = order.at(-1);
    let pick;
    if (streak >= STREAK_THRESHOLD) {
      let points = Math.min(BATCH_SIZE, remaining);
      // Crit Chance is the one smooth stat with a real cap - don't lump past the point it stops
      // helping (the other smooth stats are uncapped, so this clamp only ever applies here).
      if (last === 'crit_chance') {
        const currentCritChance = gearCritChance + spent.crit_chance * TUNING_RATE_PER_POINT.crit_chance;
        points = Math.min(points, Math.max(1, Math.ceil(((hasOverload ? 200 : 100) - currentCritChance) / TUNING_RATE_PER_POINT.crit_chance)));
      }
      pick = { stat: last, points, value: await valueOf({ ...spent, [last]: spent[last] + points }) };
      // One comparison round re-validates rather than restarting the streak: if the same stat wins
      // again the next batch goes out.
      streak = STREAK_THRESHOLD - 1;
    } else {
      for (const stat of smoothStats) {
        if (stat === 'crit_chance' && isCritChanceCapped(gearCritChance, spent, hasOverload)) continue;
        const value = await valueOf({ ...spent, [stat]: spent[stat] + 1 });
        if (!pick || value > pick.value) pick = { stat, points: 1, value };
      }
      streak = pick.stat === last ? streak + 1 : 1;
    }
    spent[pick.stat] += pick.points;
    currentValue = pick.value;
    for (let i = 0; i < pick.points; i++) order.push(pick.stat);
  }

  let best = { allocation: spent, nextStat: order.at(-1), value: currentValue };
  // The Beam metric is one Beam's damage, which Attack Speed never moves.
  const spends = modeConfig.metric === 'dps' ? attackSpeedSpends(gearStats.bonus_attack_speed || 0, totalPoints, loadout) : [];
  for (const points of spends) {
    const allocation = { ...unspent, bonus_attack_speed: points };
    for (const stat of order.slice(0, totalPoints - points)) allocation[stat] += 1;
    const value = await valueOf(allocation);
    if (value > best.value) best = { allocation, nextStat: order[totalPoints - points], value };
  }
  return { allocation: best.allocation, nextStat: best.nextStat };
}

// Derives the total point budget (Magical Power's 1-per-10 rate plus the Tuning Box attribute's flat
// grant, see lib/accessoryPowers.js's computeTotalTuningPoints) and runs the search.
export async function computeOptimalTuningForMp(loadout, itemData, build, modeConfig, mob, magicalPower) {
  const totalPoints = computeTotalTuningPoints(
    magicalPower,
    build.attributes?.tuning_box,
    build.attributes?.echo_of_boxes,
    build.attributes?.echo_of_echoes,
    loadout.accessory?.modifiers?.enrichmentCount,
    build.playerStats?.liquidTuning,
  );
  return computeOptimalTuning(loadout, itemData, build, modeConfig, mob, totalPoints);
}

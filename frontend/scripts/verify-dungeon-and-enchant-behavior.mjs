#!/usr/bin/env node
// Regression guard for behaviours that have broken before: item Stars stay at a flat 2%/star
// outside a dungeon and become a separate 10%/star Catacombs Boost inside one; Master Stars stay an
// additive-only term applying only in Master Mode; an imported item's dungeonized flag follows
// lib/hypixelImport.js's resolveDungeonizedFlag; every displayed stat comes from
// lib/itemStatTotals.js rather than re-parsed lore text; an imported item's enchant list comes from
// this app's own parsing of summary.enchantments; and Gear-Score tiered stats replace the catalog
// pristine value and bump rarity. Plain assert-based checks, no framework - run `npm run verify`.
//
// Uses Vite's module graph (ssrLoadModule) rather than plain node, since lib/*.js use extensionless
// relative imports only Vite's resolver understands - so the checks run against the shipped code.

import { readFile } from 'node:fs/promises';
import { readFileSync, readdirSync } from 'node:fs';
import { extname } from 'node:path';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, err });
  }
}

// Minimal, self-contained itemData for the synthetic-item checks below - no real catalog lookup
// needed since these items are passed in directly, not resolved by id.
const EMPTY_ITEM_DATA = { weapons: [], armor: [], equipment: [], reforges: {}, reforgeStones: {}, enchants: {} };
const BARE_MODIFIERS = {
  stars: 0,
  masterStars: 0,
  dungeonized: false,
  reforge: null,
  recombobulated: false,
  books: 0,
  artOfWar: false,
  artOfPeace: false,
  gemstones: [],
  hexEnchantments: [],
  ultimateEnchantment: null,
  special: null,
  itemTier: null,
  baseStatBoostPercentage: 0,
};

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
try {
  const starring = await server.ssrLoadModule('/src/lib/starring.js');
  const dungeonize = await server.ssrLoadModule('/src/lib/dungeonize.js');
  const finalDamage = await server.ssrLoadModule('/src/lib/finalDamage.js');
  const hypixelImport = await server.ssrLoadModule('/src/lib/hypixelImport.js');
  const itemTooltip = await server.ssrLoadModule('/src/lib/itemTooltip.js');
  const itemStatTotals = await server.ssrLoadModule('/src/lib/itemStatTotals.js');
  const tieredArmorStats = await server.ssrLoadModule('/src/lib/tieredArmorStats.js');
  const dungeonHeads = await server.ssrLoadModule('/src/lib/dungeonHeads.js');
  const dungeonBlessing = await server.ssrLoadModule('/src/lib/dungeonBlessing.js');
  const miningIslands = await server.ssrLoadModule('/src/lib/miningIslands.js');
  const optimizerModule = await server.ssrLoadModule('/src/lib/optimizer.js');
  const applyResult = await server.ssrLoadModule('/src/lib/applyResult.js');
  const essencePerks = await server.ssrLoadModule('/src/lib/essencePerks.js');
  const masterSkull = await server.ssrLoadModule('/src/lib/masterSkull.js');
  const recombobulator = await server.ssrLoadModule('/src/lib/recombobulator.js');
  const petData = await server.ssrLoadModule('/src/lib/petData.js');
  const playerStatsModule = await server.ssrLoadModule('/src/lib/playerStats.js');
  const playerDefense = await server.ssrLoadModule('/src/lib/playerDefense.js');
  const armorSetBonuses = await server.ssrLoadModule('/src/lib/armorSetBonuses.js');
  const godPotion = await server.ssrLoadModule('/src/lib/godPotion.js');
  const dungeonClass = await server.ssrLoadModule('/src/lib/dungeonClass.js');
  const mobDebuffs = await server.ssrLoadModule('/src/lib/mobDebuffs.js');
  const buffsModule = await server.ssrLoadModule('/src/lib/buffs.js');
  const mobDefenses = await server.ssrLoadModule('/src/lib/mobDefenses.js');
  const armorSlots = await server.ssrLoadModule('/src/lib/armorSlots.js');
  const optimizer = await server.ssrLoadModule('/src/lib/optimizer.js');
  const pricing = await server.ssrLoadModule('/src/lib/pricing.js');

  // 1. Item stars, Dungeon toggle OFF: flat 2%/star of the item's own pristine base stat.
  await check('stars out of a dungeon = 2%/star', () => {
    const lore = ['§7Damage: §c+200', '§7Strength: §c+100'];
    const bonus5 = starring.computeStarBonuses(lore, 5);
    assert.equal(bonus5.damage, 20, `5 stars on +200 Damage should add +20 (2%/star), got ${bonus5.damage}`);
    assert.equal(bonus5.strength, 10, `5 stars on +100 Strength should add +10 (2%/star), got ${bonus5.strength}`);
    const bonus0 = starring.computeStarBonuses(lore, 0);
    assert.deepEqual(bonus0, {}, '0 stars should add nothing');
  });

  // 2. Item stars, Dungeon toggle ON: 10%/star, a separate Catacombs Boost percentage.
  await check('stars in a dungeon = 10%/star', () => {
    assert.equal(starring.CATACOMBS_STAR_PERCENT_PER_STAR, 10);
    const zero = dungeonize.computeCatacombsBoostPercent(0, false, 0, 0, 0).withoutMaster;
    const five = dungeonize.computeCatacombsBoostPercent(0, false, 5, 0, 0).withoutMaster;
    assert.equal(five - zero, 50, `5 stars should add +50% (10%/star) to the Catacombs Boost, got +${five - zero}%`);
  });

  // 3a. Master Stars: a separate, additive-only term in the Catacombs Boost formula (5%/star),
  // independent of Catacombs Level / base Stars / General's Medallion.
  await check('Master Stars formula is independent (+5%/star, additive)', () => {
    const { withoutMaster, withMaster } = dungeonize.computeCatacombsBoostPercent(10, false, 3, 2, 4);
    assert.equal(withMaster - withoutMaster, 20, `4 Master Stars should add exactly +20% (5%/star) on top, got +${withMaster - withoutMaster}%`);
  });

  // 3b. Master Stars apply only while Master Mode is on: with the Dungeon toggle on and Master Stars
  // present, useMasterMode=false must still return the withoutMaster total.
  await check('Master Stars gated behind the Master Mode toggle', () => {
    const sources = {
      baseStats: { damage: 100 },
      dungeonizedBaseStats: { damage: 150 },
      masterDungeonizedBaseStats: { damage: 200 },
      mythologicalBaseStats: {},
      mythologicalDungeonizedBaseStats: {},
      mythologicalMasterDungeonizedBaseStats: {},
      hasFinalDestinationFullSet: false,
      bestiaryMaxedMobs: null,
    };
    assert.equal(finalDamage.selectBaseStats(sources, false, false, null).damage, 100, 'Dungeon off -> plain baseStats');
    assert.equal(finalDamage.selectBaseStats(sources, false, true, null).damage, 100, 'Master Mode alone (Dungeon off) must NOT leak Master Stars in');
    assert.equal(finalDamage.selectBaseStats(sources, true, false, null).damage, 150, 'Dungeon on, Master Mode off -> dungeonized total WITHOUT Master Stars');
    assert.equal(finalDamage.selectBaseStats(sources, true, true, null).damage, 200, 'Dungeon on + Master Mode on -> full Master Star total');
  });

  // 4. How an item's `modifiers.dungeonized` flag is decided, in order: Hypixel's NBT flag, still
  // real on weapons; an explicit list of pieces that come pre-dungeonized; a STARRED_ id; and stars
  // on a DUNGEON-category piece. The category alone is not evidence.
  await check('per-item dungeonized flag uses every real signal', () => {
    assert.equal(hypixelImport.resolveDungeonizedFlag({ id: 'POWER_WITHER_LEGGINGS', dungeonized: true }), true, 'a real dungeonized copy must resolve to true');
    // Necron's, Maxor's, Storm's and Goldor's, Shadow Assassin, Spirit and Bonzo Mask, Bone Necklace,
    // Shadow Assassin Cloak, Adaptive Belt and Soulweaver Gloves come pre-dungeonized, so they need
    // no per-copy evidence at all, not even stars.
    assert.equal(hypixelImport.resolveDungeonizedFlag({ id: 'POWER_WITHER_LEGGINGS', stars: 0 }), true, "Necron's is pre-dungeonized");
    assert.equal(hypixelImport.resolveDungeonizedFlag({ id: 'SPEED_WITHER_BOOTS', stars: 0 }), true, "Maxor's is pre-dungeonized");
    assert.equal(hypixelImport.resolveDungeonizedFlag({ id: 'BONZO_MASK', stars: 0 }), true, 'Bonzo Mask is pre-dungeonized');
    assert.equal(hypixelImport.resolveDungeonizedFlag({ id: 'SOULWEAVER_GLOVES', stars: 0 }), true, 'Soulweaver Gloves are pre-dungeonized');
    // A DUNGEON-category piece NOT on that list still needs real evidence - the category marks
    // gear as eligible, and a crafted-but-unconverted copy is a real thing.
    assert.equal(hypixelImport.resolveDungeonizedFlag({ id: 'ADAPTIVE_BOOTS', stars: 0 }, { category: 'DUNGEON BOOTS' }), false, 'category alone is not proof');
    assert.equal(hypixelImport.resolveDungeonizedFlag({ id: 'ADAPTIVE_BOOTS', stars: 5 }, { category: 'DUNGEON BOOTS' }), true, 'stars on dungeon gear are');
    assert.equal(hypixelImport.resolveDungeonizedFlag({ id: 'BOUNCY_BOOTS', stars: 0 }, { category: 'DUNGEON BOOTS' }), true, 'Bouncy Boots is a mob drop');
    // Gear-Score tiered-stat items are mob-drop-only with no non-dungeon variant, so they are always
    // dungeonized even when the per-copy NBT carries no `dungeon_item` key.
    assert.equal(hypixelImport.resolveDungeonizedFlag({ id: 'SKELETON_MASTER_CHESTPLATE', dungeonized: false }), true, 'a tiered-stat item must resolve dungeonized even without the NBT flag');

    // A STARRED_ id is a Master Mode drop - dungeon gear by definition, no stars needed.
    assert.equal(hypixelImport.resolveDungeonizedFlag({ id: 'STARRED_BONE_NECKLACE', stars: 0 }), true, 'a STARRED_ id is dungeon gear');
    // Kuudra armour also uses upgrade_level for its stars but is not dungeon gear - the category
    // gate is what keeps it out.
    assert.equal(hypixelImport.resolveDungeonizedFlag({ id: 'INFERNAL_CRIMSON_CHESTPLATE', stars: 10 }, { category: 'CHESTPLATE' }), false, 'Kuudra stars are not dungeon stars');
  });

  // Live-captured Necron's Leggings lore, used below to pin that an imported item's per-account lore
  // is ignored for stat purposes.
  const REAL_NECRONS_LEGGINGS_LORE = [
    '§7Gear Score: §d1068 §8(5000)',
    '§7Health: §c+410 §e(+60) §9(+7) §8(+2,279.43)',
    '§7Defense: §a+199.5 §e(+30) §9(+7) §8(+1,101.43)',
    '§7Strength: §c+111 §9(+35) §d(+32) §8(+630.23)',
    '§7Crit Chance: §9+15% §9(+15%) §8(+23.1%)',
    '§7Crit Damage: §9+78% §9(+45%) §8(+441.75%)',
    '§7Intelligence: §b+61 §9(+25) §8(+353.4)',
    '§7Health Regen: §c+5 §8(+5.2)',
    '§7Gemstones: §6[§d§6] §6[§d⚔§6]',
    '',
    '§d§l§d§lLegion V, §9Growth VI, §9Protection VI',
    '§9Rejuvenate V, §9Smarty Pants V',
    '',
  ];

  // 5. An imported item is rebuilt from the catalog's pristine lore plus this app's own pipeline, so
  // resolveGearSummary always returns the catalog's lore and ignores summary.lore. The accepted
  // consequence is that Gear-Score-scaled stats on an imported item show the catalog baseline rather
  // than the player's in-game number, pinned here as expected behaviour.
  await check('resolveGearSummary always returns catalog lore, ignoring summary.lore', () => {
    const catalogLore = ['§7Gear Score: §d574', '§7Strength: §c+40'];
    const itemData = { weapons: [], armor: [{ id: 'POWER_WITHER_LEGGINGS', category: 'DUNGEON LEGGINGS', tier: 'LEGENDARY', lore: catalogLore }], equipment: [] };
    const resolved = hypixelImport.resolveGearSummary({ id: 'POWER_WITHER_LEGGINGS', lore: REAL_NECRONS_LEGGINGS_LORE }, itemData);
    assert.ok(resolved, 'should resolve a real catalog id');
    assert.deepEqual(resolved.lore, catalogLore, "must return the catalog's own lore unconditionally, never summary.lore");
    assert.ok(!('liveLore' in resolved), 'no liveLore flag - the live-lore swap mechanism is gone');
  });

  // 6. hiddenBase through to the three shown tiers, computed rather than parsed from rendered text.
  // Synthetic numbers pin the formula: pristine=100, no reforge/gems/books, 5 Stars, Catacombs 0.
  await check('computeItemStatTotals: hidden base -> three shown tiers', async () => {
    const item = { id: 'TEST_SWORD', tier: 'LEGENDARY', category: 'SWORD', lore: ['§7Damage: §c+100'] };
    const modifiers = { ...BARE_MODIFIERS, stars: 5, dungeonized: true };
    const totals = await itemStatTotals.computeItemStatTotals(item, modifiers, EMPTY_ITEM_DATA, { catacombsLevel: 0 });
    const t = totals.damage;
    assert.equal(t.pristine, 100);
    assert.equal(t.hiddenBase, 100, 'no reforge/gems/books -> hiddenBase equals pristine');
    assert.equal(t.nonDungeonStarred, 110, '5 Stars x 2% x pristine(100) = +10 -> 110');
    // Catacombs Level 0 curve = 10%, +10%/star x 5 Stars = 50% -> 60% total boost on hiddenBase.
    assert.equal(t.dungeonStarred, 160, 'hiddenBase(100) x 1.60 = 160');
  });

  // 7. Text is a RENDER of computed numbers, never a source parsed back into numbers - the
  // tooltip's leading number for a stat must exactly equal computeItemStatTotals's own
  // nonDungeonStarred for that same stat.
  await check('tooltip leading number matches computeItemStatTotals exactly', async () => {
    const item = { id: 'TEST_SWORD', tier: 'LEGENDARY', category: 'SWORD', lore: ['§7Damage: §c+100', '§7Strength: §c+50'] };
    const modifiers = { ...BARE_MODIFIERS, stars: 5 };
    const totals = await itemStatTotals.computeItemStatTotals(item, modifiers, EMPTY_ITEM_DATA, { catacombsLevel: 0 });
    const lines = await itemTooltip.buildFullItemTooltipLines(item, modifiers, EMPTY_ITEM_DATA, 0, 0, 0, undefined, 0, undefined, false, false, 0);
    for (const [statKey, label] of [['damage', 'Damage'], ['strength', 'Strength']]) {
      const line = lines.find((l) => l.replace(/§./g, '').startsWith(`${label}:`));
      assert.ok(line, `tooltip must have a ${label} line`);
      const afterLabel = line.replace(/§./g, '').slice(label.length + 1);
      const leading = parseFloat(/^\s*([+-]?[\d.]+)/.exec(afterLabel)[1]);
      assert.equal(leading, totals[statKey].nonDungeonStarred, `${label} leading number must equal computeItemStatTotals's nonDungeonStarred`);
    }
  });

  // 8. Same consistency check for the Dungeonize dark-grey/dark-blue annotations - they must
  // exactly equal the already-computed dungeonStarred/masterStarred, never re-derived.
  await check('Dungeonize annotations match computed dungeonStarred/masterStarred', async () => {
    const item = { id: 'TEST_SWORD', tier: 'LEGENDARY', category: 'SWORD', lore: ['§7Damage: §c+100'] };
    const modifiers = { ...BARE_MODIFIERS, stars: 5, masterStars: 3, dungeonized: true };
    const totals = await itemStatTotals.computeItemStatTotals(item, modifiers, EMPTY_ITEM_DATA, { catacombsLevel: 0 });
    const lines = await itemTooltip.buildFullItemTooltipLines(item, modifiers, EMPTY_ITEM_DATA, 0, 0, 0, undefined, 0, undefined, false, false, 0);
    const line = lines.find((l) => l.replace(/§./g, '').startsWith('Damage:'));
    const noMaster = /§8\(([+-]?[\d.]+)\)/.exec(line);
    const withMaster = /§q\(([+-]?[\d.]+)\)/.exec(line);
    assert.ok(noMaster, 'dark-grey Catacombs Boost annotation must be present');
    assert.ok(withMaster, 'dark-blue Master Star annotation must be present (masterStars > 0)');
    assert.equal(parseFloat(noMaster[1]), totals.damage.dungeonStarred, 'dark-grey annotation must equal computed dungeonStarred');
    assert.equal(parseFloat(withMaster[1]), totals.damage.masterStarred, 'dark-blue annotation must equal computed masterStarred');
  });

  // 9. Positive check: the SYNTHESIZED enchant list (our own implementation) is what actually
  // determines display content, sourced from summary.enchantments via this app's own
  // id->display-name table - and each enchant appears exactly once in a final, assembled tooltip.
  await check('displayed enchant list is built from our own parsing, exactly once', () => {
    const modifiers = {
      ultimateEnchantment: { id: 'ultimate_wise', level: 5, maxLevel: 5 },
      hexEnchantments: [
        { id: 'syphon', level: 4, maxLevel: 4 }, // real display-name override -> "Drain"
        { id: 'critical', level: 6, maxLevel: 7 },
        { id: 'smite', level: 5, maxLevel: 7 },
        // Levels up through use: the catalog only has level I, so its recorded max is 1.
        { id: 'champion', level: 10, maxLevel: 1 },
        { id: 'expertise', level: 1, maxLevel: 1 },
      ],
    };
    const lines = itemTooltip.buildAppliedEnchantLines(modifiers);
    assert.equal(lines[0], '§d§lUltimate Wise V', 'ultimate must render first, bold pink');
    assert.ok(lines.includes('§zDrain IV'), 'maxed hex enchant (syphon, our own display-name override) must render chroma');
    assert.ok(lines.includes('§6Critical VI'), 'one tier below max must render gold');
    assert.ok(lines.includes('§9Smite V'), 'anything lower must render dark blue');
    assert.ok(lines.includes('§zChampion X'), 'a use-leveled enchant maxes at X, not its recorded max of 1');
    assert.ok(lines.includes('§9Expertise I'), 'a use-leveled enchant at level I is not maxed');

    const baseLore = ['§7Damage: §c+100', '', '§7Ability text.', ''];
    const finalLore = itemTooltip.insertEnchantLines(baseLore, lines);
    const criticalOccurrences = finalLore.filter((l) => l.includes('Critical VI')).length;
    assert.equal(criticalOccurrences, 1, 'each enchant must appear exactly once in the final tooltip');

    // A long list packs three to a line, the ultimate still alone on the first.
    const many = { ...modifiers, hexEnchantments: ['sharpness', 'critical', 'smite', 'looting', 'luck', 'scavenger', 'vampirism'].map((id) => ({ id, level: 5, maxLevel: 5 })) };
    const packed = itemTooltip.buildAppliedEnchantLines(many);
    assert.equal(packed.length, 1 + 3, '7 enchants pack into 3 lines under the ultimate');
    assert.equal(packed[0], '§d§lUltimate Wise V');
    assert.equal(packed[1].split('§7, ').length, 3);
  });

  // 10. Dungeon mob drops: a per-copy item_tier plus baseStatBoostPercentage replaces the catalog's
  // pristine value for the stats Hypixel's tiered_stats table covers. Rarity never moves with
  // quality (user-confirmed 2026-12-30): Skeleton Master is Legendary, and only a Recombobulator
  // raises it. Pinned with self-contained numbers.
  await check('Gear-Score tiered stats replace catalog pristine, rarity unchanged', async () => {
    const catalogItem = {
      id: 'SKELETON_MASTER_CHESTPLATE',
      tier: 'LEGENDARY',
      category: 'DUNGEON CHESTPLATE',
      lore: ['§7Gear Score: §d142', '§7Health: §c+26', '§7Defense: §a+42', '', '§6§lLEGENDARY DUNGEON CHESTPLATE'],
    };
    const itemData = { weapons: [], armor: [catalogItem], equipment: [], reforges: {}, reforgeStones: {}, enchants: {} };
    const modifiers = { ...BARE_MODIFIERS, stars: 5, recombobulated: true, itemTier: 10, baseStatBoostPercentage: tieredArmorStats.MAX_BASE_STAT_BOOST_PERCENTAGE };
    const totals = await itemStatTotals.computeItemStatTotals(catalogItem, modifiers, itemData, { catacombsLevel: 0 });
    // Real tiered_stats[item_tier-1]: HEALTH=56, DEFENSE=88, x(1+50/100)=1.5 -> 84 / 132 hiddenBase
    // (no reforge/gems/books/enchants here), + 2%/star x 5 stars on that same tiered pristine.
    assert.equal(totals.health.nonDungeonStarred, 92.4, `expected 56*1.5=84 hiddenBase + 2%*5*84=8.4 star bonus = 92.4, got ${totals.health.nonDungeonStarred}`);
    assert.equal(totals.defense.nonDungeonStarred, 145.2, `expected 88*1.5=132 hiddenBase + 2%*5*132=13.2 star bonus = 145.2, got ${totals.defense.nonDungeonStarred}`);

    const lines = await itemTooltip.buildFullItemTooltipLines(catalogItem, modifiers, itemData, 0, 0, 0, undefined, 0, undefined, false, false, 0);
    // applyRecombToLore appends a trailing "§8Rarity Upgraded" line after the actual tag line.
    const tagLine = lines[lines.length - 2];
    assert.ok(tagLine.includes('MYTHIC'), `Recombobulator alone takes Legendary to Mythic, got: ${tagLine}`);
    const unrecombed = await itemTooltip.buildFullItemTooltipLines(catalogItem, { ...modifiers, recombobulated: false }, itemData, 0, 0, 0, undefined, 0, undefined, false, false, 0);
    assert.ok(unrecombed.at(-1).includes('LEGENDARY'), `quality 50 keeps Legendary, got: ${unrecombed.at(-1)}`);
    assert.equal(recombobulator.getDisplayTier(catalogItem, { ...modifiers, recombobulated: false }), 'LEGENDARY');

    // A copy with no floor or quality reads as floor 1, the catalog's own printed row.
    const manualTotals = await itemStatTotals.computeItemStatTotals(catalogItem, { ...modifiers, itemTier: null, baseStatBoostPercentage: 0 }, itemData, { catacombsLevel: 0 });
    assert.notEqual(manualTotals.health.nonDungeonStarred, 92.4, 'a manually-built item must NOT get the real per-copy tiered total');
  });

  // 11. The tiered pristine is ceiled rather than left a float: Hypixel's displayed base stat is
  // always whole even when tiered_stats[i] x pieceBoost isn't (45 x 1.5 = 67.5), and without it
  // every downstream total drifts by up to half a point.
  await check('Gear-Score tiered pristine is ceil()d, not a raw float', () => {
    assert.equal(tieredArmorStats.computeTieredPristineStat('SKELETON_MASTER_CHESTPLATE', 'crit_damage', 10, 50), 68, 'ceil(45 x 1.5 = 67.5) must be 68');
  });

  // 12. End-to-end pin against a live Skeleton Master Chestplate: Ancient reforge (+1 Crit Damage per
  // Catacombs level, at level 45), 5 base Stars plus 5 Master Stars, General's Medallion 4 digits.
  // The formula "[ceil(BASE x pieceBoost) + reforge bonus] x totalboost" reproduces Hypixel's own
  // displayed Crit Damage: 119.8% outside a dungeon, 665.6% inside a non-master one.
  await check('Gear-Score tiered item reproduces real Crit Damage exactly (119.8 / 665.6)', async () => {
    const catalogItem = {
      id: 'SKELETON_MASTER_CHESTPLATE',
      tier: 'LEGENDARY',
      category: 'DUNGEON CHESTPLATE',
      lore: ['§7Gear Score: §d142', '§7Crit Damage: §9+22', '', '§6§lLEGENDARY DUNGEON CHESTPLATE'],
    };
    const itemData = {
      weapons: [], armor: [catalogItem], equipment: [],
      reforges: { Ancient: { reforgeStats: { MYTHIC: {} } } },
      reforgeStones: {}, enchants: {},
    };
    const modifiers = {
      ...BARE_MODIFIERS,
      stars: 5,
      masterStars: 5,
      dungeonized: true, // resolveDungeonizedFlag's real job (checked separately above); computeItemStatTotals just trusts it
      reforge: 'Ancient',
      recombobulated: true,
      itemTier: 10,
      baseStatBoostPercentage: 50,
    };
    const totals = await itemStatTotals.computeItemStatTotals(catalogItem, modifiers, itemData, { catacombsLevel: 45, generalsMedallionDigits: 4 });
    assert.equal(totals.crit_damage.nonDungeonStarred, 119.8, `expected the real 119.8, got ${totals.crit_damage.nonDungeonStarred}`);
    assert.equal(totals.crit_damage.dungeonStarred, 665.6, `expected the real 665.57 (rounded to 665.6), got ${totals.crit_damage.dungeonStarred}`);

    // The rendered tooltip must match computeItemStatTotals, not just the totals themselves. The
    // catalog's bundled lore for this item carries a "Crit Damage: +22" line (Hypixel's tier-1
    // tiered_stats baseline) while the real per-copy pristine is 68, so a leading-number merge
    // that assumes the text and the computed pristine agree under-counts the rendered total by 46
    // (73.8% instead of 119.8%) even when the totals are correct.
    const tooltipLines = await itemTooltip.buildFullItemTooltipLines(catalogItem, modifiers, itemData, 45, 0, 0, undefined, 4, undefined, false, false, 0);
    const critDamageLine = tooltipLines.find((l) => l.replace(/§./g, '').startsWith('Crit Damage:'));
    assert.ok(critDamageLine, 'rendered tooltip must have a Crit Damage line');
    const afterLabel = critDamageLine.replace(/§./g, '').slice('Crit Damage:'.length);
    const leading = parseFloat(/^\s*([+-]?[\d.]+)/.exec(afterLabel)[1]);
    assert.equal(leading, 119.8, `rendered Crit Damage leading number must be the real 119.8, got ${leading} (line: ${critDamageLine})`);
  });
  // Chimera and Manticore Claw both copy the equipped pet's stat spread, and both read the SAME
  // PET_STAT_KEY_MAP - a stat missing from that map is silently dropped by both at once, with no
  // error anywhere. Ability Damage was missing exactly that way even though the
  // pet catalog carries it and the rest of the pipeline already tracked it end to end. This area
  // has also drifted before via a duplicated definition (see the [[project_chimera_base_stats]]
  // note), so it gets a guard rather than trusting the map to stay complete.
  await check('Chimera/Manticore Claw copy Ability Damage and Intelligence', () => {
    // Crow's real level-100 numbers from the live catalog.
    const petStats = { ABILITY_DAMAGE: 20, INTELLIGENCE: 150, STRENGTH: 40 };

    const chimeraMax = petData.computeChimeraStatBonus(petStats, 5); // V = 100%
    assert.equal(chimeraMax.ability_damage, 20, "Chimera V must copy the pet's full Ability Damage");
    assert.equal(chimeraMax.intelligence, 150, "Chimera V must copy the pet's full Intelligence");

    const chimeraOne = petData.computeChimeraStatBonus(petStats, 1); // I = 20%
    assert.equal(chimeraOne.ability_damage, 4, 'Chimera I must copy 20% of Ability Damage');
    assert.equal(chimeraOne.intelligence, 30, 'Chimera I must copy 20% of Intelligence');

    // Manticore Claw is a flat 10% of the same spread.
    const claw = petData.computeManticoreClawBonus({ item: { id: 'MANTICORE_CLAW' }, modifiers: {} }, petStats);
    assert.equal(claw.ability_damage, 2, 'Manticore Claw must copy 10% of Ability Damage');
    assert.equal(claw.intelligence, 15, 'Manticore Claw must copy 10% of Intelligence');

    // A pet without the stat must not gain a phantom entry.
    const noAbility = petData.computeChimeraStatBonus({ STRENGTH: 100 }, 5);
    assert.equal(noAbility.ability_damage, undefined, 'a pet with no Ability Damage must not gain one');
    assert.equal(noAbility.strength, 100, 'unrelated stats must still be copied');
  });
  // Skeleton Master stacks PER PIECE and adds a separate full-set bonus on top, so the full set
  // is 1.05^4 * 1.25 = 1.5194x - not 1.25x, and not 1.05*1.25. It's also bow-only. Both are easy
  // to get subtly wrong (a single flat multiplier, or forgetting the weapon gate), and neither
  // fails loudly.
  await check('Skeleton Master is 1.05x per piece plus 1.25x at 4, bow-only', () => {
    const { SKELETON_MASTER_SET, SKELETON_MASTER_PER_PIECE_MULTIPLIER, SKELETON_MASTER_FULL_SET_MULTIPLIER,
            SKELETON_MASTER_FULL_SET_PIECES, countSetPieces } = armorSetBonuses;
    const { ARMOR_SLOTS } = armorSlots;

    const wear = (n) => Object.fromEntries(ARMOR_SLOTS.slice(0, n).map((slot, i) => [slot, { item: { id: SKELETON_MASTER_SET[i] } }]));

    assert.equal(countSetPieces(wear(4), ARMOR_SLOTS, SKELETON_MASTER_SET), 4, 'a full set must count 4 pieces');
    assert.equal(countSetPieces(wear(3), ARMOR_SLOTS, SKELETON_MASTER_SET), 3, 'a partial set must count its real pieces');

    assert.equal(SKELETON_MASTER_PER_PIECE_MULTIPLIER, 1.05, 'per-piece multiplier');
    assert.equal(SKELETON_MASTER_FULL_SET_MULTIPLIER, 1.25, 'full-set multiplier');
    const fullSet = SKELETON_MASTER_PER_PIECE_MULTIPLIER ** SKELETON_MASTER_FULL_SET_PIECES * SKELETON_MASTER_FULL_SET_MULTIPLIER;
    assert.ok(Math.abs(fullSet - 1.5193828125) < 1e-9, `full set must be 1.5194x, got ${fullSet}`);

    // The bow gate: same armour, different weapon category.
    const bow = { weapon: { item: { category: 'BOW' } } };
    const dungeonBow = { weapon: { item: { category: 'DUNGEON BOW' } } };
    const sword = { weapon: { item: { category: 'DUNGEON SWORD' } } };
    assert.equal(godPotion.isBowEquipped(bow), true, 'BOW counts as a bow');
    assert.equal(godPotion.isBowEquipped(dungeonBow), true, 'DUNGEON BOW counts as a bow');
    assert.equal(godPotion.isBowEquipped(sword), false, 'a sword must not trigger the bow-only bonus');
  });
  // A gemstone slot with no `costs` in Hypixel's catalog ships already unlocked. Reading that
  // absence as "price unknown" instead made every candidate for such a slot unpriced - and
  // unpriced results are exempt from dropDominated, so two identical COMBAT slots on the same
  // weapon disagreed about the same gem (Perfect Onyx surfaced for socket 1 while socket 2
  // correctly dropped it as dominated). Nothing about that failed loudly.
  await check('a gemstone slot with no unlock costs counts as already open', () => {
    const { gemstoneSlotShipsOpen } = optimizer;
    assert.equal(gemstoneSlotShipsOpen({ slot_type: 'COMBAT' }), true, 'no costs block = ships open');
    assert.equal(
      gemstoneSlotShipsOpen({ slot_type: 'COMBAT', costs: [{ type: 'COINS', coins: 100000 }] }),
      false,
      'a real costs block means it must be unlocked first',
    );
    // A missing catalog entry is genuinely unknown, NOT confirmed-free - it has to keep the
    // unpriced treatment rather than being silently priced as gem-cost-only.
    assert.equal(gemstoneSlotShipsOpen(undefined), false, 'no catalog data is unknown, not free');
    assert.equal(gemstoneSlotShipsOpen(null), false, 'null catalog data is unknown, not free');
  });

  // 17. Two DIFFERENT gems in the same socket are different upgrade paths, not redundant options.
  // Grouping them together let a cheaper Flawless Jasper delete every Perfect Onyx row from the
  // list at low Strength, so a Crit-Damage build was never offered the Onyx it was working toward.
  // Same gem + same socket must still share a group
  // so a real bazaar price inversion is still filtered.
  await check('gemstone dominance is scoped per gem, not per socket', () => {
    const { dominanceGroupKey } = optimizer;
    const row = (index, gem, tier) => ({
      category: 'Gemstone',
      apply: [{ type: 'setGemstone', slot: 'chestplate', index, gem, tier }],
    });
    assert.notEqual(
      dominanceGroupKey(row(1, 'ONYX', 'perfect')),
      dominanceGroupKey(row(1, 'JASPER', 'flawless')),
      'Jasper must not dominate Onyx in the same socket',
    );
    assert.equal(
      dominanceGroupKey(row(1, 'ONYX', 'perfect')),
      dominanceGroupKey(row(1, 'ONYX', 'fine')),
      'two tiers of the same gem in the same socket are still one group',
    );
    assert.notEqual(
      dominanceGroupKey(row(0, 'ONYX', 'perfect')),
      dominanceGroupKey(row(1, 'ONYX', 'perfect')),
      'separate sockets stay separate groups',
    );
  });

  // 18. A Kuudra armor tier-up is CRAFTED from the piece already worn, so the Optimizer must price
  // it from its real recipe (Essence + Kuudra Teeth + coin fee, precomputed per hop by the Worker)
  // - never from either tier's auction price. Synthetic cost bundle so
  // the arithmetic is checked, not the live bazaar.
  await check('a Kuudra tier-up is priced from its prestige recipe, not the auction price', () => {
    const { lookupCandidateCost, prestigeUpgradeCost } = pricing;
    const itemData = {
      costs: {
        itemPrices: { BURNING_CRIMSON_CHESTPLATE: 32_000_000, FIERY_CRIMSON_CHESTPLATE: 85_000_000 },
        prestigeCosts: {
          BURNING_CRIMSON_CHESTPLATE: { to: 'FIERY_CRIMSON_CHESTPLATE', coins: 15_200_654 },
          FIERY_CRIMSON_CHESTPLATE: { to: 'INFERNAL_CRIMSON_CHESTPLATE', coins: 37_996_737 },
        },
      },
    };
    const row = (replaces, toId) => ({
      category: 'Armor',
      replaces,
      apply: [{ type: 'selectItem', slot: 'chestplate', item: { id: toId } }],
    });
    assert.equal(
      lookupCandidateCost(row({ itemId: 'BURNING_CRIMSON_CHESTPLATE' }, 'FIERY_CRIMSON_CHESTPLATE'), itemData),
      15_200_654,
      "one hop costs that hop's recipe, not Fiery's 85M auction price",
    );
    // A jump past a tier really does pay for every hop along the way.
    assert.equal(
      lookupCandidateCost(row({ itemId: 'BURNING_CRIMSON_CHESTPLATE' }, 'INFERNAL_CRIMSON_CHESTPLATE'), itemData),
      15_200_654 + 37_996_737,
      'a multi-tier jump sums every hop',
    );
    // Every other gear swap is bought outright - no `replaces`, so the market price still stands.
    assert.equal(
      lookupCandidateCost(row(null, 'FIERY_CRIMSON_CHESTPLATE'), itemData),
      85_000_000,
      'a non-craft swap keeps its market price',
    );
    // A chain that never reaches the target (different family, non-Kuudra item) must not invent a
    // number - it falls back to the market price rather than summing the whole ladder.
    assert.equal(prestigeUpgradeCost('BURNING_CRIMSON_CHESTPLATE', 'FIERY_HOLLOW_CHESTPLATE', itemData.costs.prestigeCosts), null);
    assert.equal(prestigeUpgradeCost('NECRON_CHESTPLATE', 'FIERY_CRIMSON_CHESTPLATE', itemData.costs.prestigeCosts), null);
  });

  // 19. Inferno Demonlord's Hellion Shield doesn't block Venomous, it cuts it to 1% - it sat in the
  // outright-immune set until, so both halves are pinned here: the survivor multiplier
  // AND the fact that Atoned Horror is still genuinely immune.
  await check("Venomous is cut to 1% by Hellion Shield, not zeroed", () => {
    const { computeVenomousProcDamage } = finalDamage;
    const sources = {
      venomousProc: { id: 'Weapon-venomous', label: 'Venomous VII', level: 7, percent: 60 },
      additiveNonConditional: [],
      additiveConditional: [],
      abilityMultiplicative: [],
    };
    const at = (name, types) => computeVenomousProcDamage(sources, { name, types }, 1_000_000);
    const normal = at('Blaze', ['Infernal']);
    const demonlord = at('Inferno Demonlord', ['Infernal', 'Boss']);
    assert.equal(normal.finalDamage, 600000, 'an ordinary mob takes the full 60% proc');
    assert.equal(demonlord.finalDamage, 6000, 'Inferno Demonlord takes exactly 1% of that');
    assert.equal(demonlord.reductionLabel, 'Hellion Shield', 'the reduction names its real mechanic');
    assert.equal(normal.reductionLabel, null, 'an unreduced mob carries no label');
    // Fully immune, as distinct from Inferno Demonlord's reduced-but-present case above - the two
    // treatments live in separate tables and must not drift into each other.
    for (const immune of ['Atoned Horror', 'Quazii', 'Typhoeus']) {
      const r = at(immune, ['Boss']);
      assert.equal(r.finalDamage, 0, `${immune} stays fully immune`);
      assert.equal(r.reductionLabel, undefined, `${immune} is immune, not labelled as reduced`);
    }
  });

  // 20. A Catacombs boss head's real base stat is its printed lore value DOUBLED, and every later
  // boost compounds on the doubled figure. Checked through the real
  // computeItemStatTotals pipeline rather than the helper alone, since the whole point is where in
  // that pipeline the doubling lands - and a non-head helmet must be left completely alone.
  await check('Catacombs boss heads double their printed base stats', async () => {
    const { diamondCounterpartFor, parseDungeonHead } = dungeonHeads;
    const head = { id: 'GOLD_BONZO_HEAD', name: 'Gold Bonzo Head', tier: 'SPECIAL', lore: ['§7Health: §c+20', '§7Strength: §c+5'] };
    const plain = { id: 'SHADOW_ASSASSIN_HELMET', name: 'Shadow Assassin Helmet', tier: 'EPIC', lore: ['§7Health: §c+160', '§7Strength: §c+25'] };
    const headTotals = await itemStatTotals.computeItemStatTotals(head, { ...BARE_MODIFIERS }, EMPTY_ITEM_DATA, {});
    assert.equal(headTotals.health.pristine, 40, '+20 Health prints, +40 applies');
    assert.equal(headTotals.strength.pristine, 10, '+5 Strength prints, +10 applies');
    const plainTotals = await itemStatTotals.computeItemStatTotals(plain, { ...BARE_MODIFIERS }, EMPTY_ITEM_DATA, {});
    assert.equal(plainTotals.health.pristine, 160, 'a non-head helmet is untouched');

    // The head family's other rule: a head only ever upgrades to its OWN boss's Diamond rank.
    assert.equal(diamondCounterpartFor('GOLD_BONZO_HEAD'), 'DIAMOND_BONZO_HEAD');
    assert.equal(diamondCounterpartFor('GOLD_NECRON_HEAD'), 'DIAMOND_NECRON_HEAD');
    assert.equal(diamondCounterpartFor('DIAMOND_BONZO_HEAD'), null, 'Diamond is the top rank');
    assert.equal(parseDungeonHead('SHADOW_ASSASSIN_HELMET'), null, 'ordinary helmets are not heads');
  });

  // 21. Dungeon Blessing effectiveness: four independent sources, multiplicative with each other,
  // landing on exactly 1.815 when all four are maxed ( - that figure is
  // the whole spec, so it's pinned here). The Mimic Shard's level comes off the Epic 32-cap shard
  // ladder, and the multiplier scales a blessing's own numbers BEFORE they reach the base stats.
  await check('Dungeon Blessing multiplier and Mimic ladder', () => {
    const { computeBlessingMultiplier, computeBlessingEffects } = dungeonBlessing;
    assert.equal(Number(computeBlessingMultiplier({}).toFixed(4)), 1.2, 'the automatic +20% is always on');
    assert.equal(
      Number(computeBlessingMultiplier({ forbiddenBlessingLevel: 10, paulBuff: true }, { mimic: 10 }).toFixed(4)),
      1.815,
      '1.10 * 1.10 * 1.20 * 1.25',
    );
    // Mimic is a normal attribute (lib/attributes.js's OTHER_ATTRIBUTES), so it reaches the
    // multiplier through the attributes map - never off the blessing block, which doesn't carry
    // it. A stale `mimicShardLevel` on the blessing must be ignored, not silently honoured.
    assert.equal(
      Number(computeBlessingMultiplier({ mimicShardLevel: 10 }, {}).toFixed(4)),
      1.2,
      'the blessing block no longer carries the Mimic level',
    );
    const effects = computeBlessingEffects({ power: 30 }, 1.815);
    assert.equal(effects.length, 1, 'only levelled blessings produce an effect');
    // 30 x 4 x 1.815 flat, then 30 x 2% x 1.815 - the boost scales the blessing, not the stat.
    assert.equal(Number(effects[0].flat.strength.toFixed(1)), 217.8);
    assert.equal(Number(effects[0].percent.crit_damage.toFixed(1)), 108.9);
    assert.deepEqual(computeBlessingEffects({ power: 0, time: 0, stone: 0, wisdom: 0 }, 1.815), [], 'level 0 is inert');
    // Stone is the flat-only one.
    const stone = computeBlessingEffects({ stone: 10 }, 1)[0];
    assert.equal(stone.flat.damage, 60);
    assert.deepEqual(stone.percent, {}, 'Stone has no percentage clause');
  });

  // 22. Essence-shop perk effects have no public data source, so every per-level figure is pinned
  // here at both ends of its range. The three Catacombs (Undead) ones exist only inside a dungeon;
  // the rest are permanent.
  await check('essence-shop perks grant their real per-level stats', () => {
    const { computeFlatPerkStats, computeBanePercent, computeInfusedDragonCritDamage, computeTwoHeadedStrikeAttackSpeed } = essencePerks;
    const at = (level, dungeon) => {
      const perks = Object.fromEntries(essencePerks.TRACKED_PERK_KEYS.map((k) => [k, level]));
      return Object.fromEntries(computeFlatPerkStats(perks, dungeon).map((e) => [`${e.label}|${e.stat}`, e.value]));
    };
    const max = at(99, true);
    assert.equal(max['Forbidden Strength 5|strength'], 5, '1-5 Strength');
    assert.equal(max['Forbidden Intelligence 5|intelligence'], 10, '2-10 Intelligence');
    assert.equal(max['Sun Gecko - Blessing of Time 3|strength'], 6, '2/4/6 Strength');
    assert.equal(max['Sun Gecko - Blessing of Time 3|intelligence'], 6, '2/4/6 Intelligence');
    assert.equal(max['Strength Essence 5|strength'], 50, '10-50 Strength');
    assert.equal(max['Intelligence Essence 5|intelligence'], 75, '15-75 Intelligence');
    assert.equal(max['Critical Essence 5|crit_damage'], 50, '10-50 Crit Damage');
    const min = at(1, true);
    assert.equal(min['Forbidden Strength 1|strength'], 1);
    assert.equal(min['Forbidden Intelligence 1|intelligence'], 2);
    assert.equal(min['Strength Essence 1|strength'], 10);
    assert.equal(min['Intelligence Essence 1|intelligence'], 15);
    assert.equal(min['Critical Essence 1|crit_damage'], 10);

    // The Catacombs line is dungeon-only; the permanent ones are not.
    const outside = at(99, false);
    assert.equal(outside['Strength Essence 5|strength'], undefined, 'Strength Essence is dungeon-only');
    assert.equal(outside['Intelligence Essence 5|intelligence'], undefined, 'Intelligence Essence is dungeon-only');
    assert.equal(outside['Critical Essence 5|crit_damage'], undefined, 'Critical Essence is dungeon-only');
    assert.equal(outside['Forbidden Strength 5|strength'], 5, 'Forbidden Strength applies everywhere');

    const maxed = Object.fromEntries(essencePerks.TRACKED_PERK_KEYS.map((k) => [k, 99]));
    assert.equal(computeBanePercent(maxed), 15, '3-15% vs Arachnids');
    assert.equal(computeBanePercent({ bane: 1 }), 3);
    assert.equal(computeInfusedDragonCritDamage(maxed, 'ENDER_DRAGON'), 10, '2-10 Crit Damage');
    assert.equal(computeInfusedDragonCritDamage(maxed, 'GOLDEN_DRAGON'), 0, 'Ender Dragon only');
    assert.equal(computeTwoHeadedStrikeAttackSpeed(maxed, 'Renowned'), 10, '2-10 Attack Speed');
    assert.equal(computeTwoHeadedStrikeAttackSpeed(maxed, 'Spiked'), 10);
    assert.equal(computeTwoHeadedStrikeAttackSpeed(maxed, 'Ancient'), 0, 'Renowned/Spiked only');
    // A manually-built loadout has no perk map at all - that must be inert, not a crash.
    assert.deepEqual(computeFlatPerkStats(null, true), []);
    assert.equal(computeBanePercent(null), 0);
    assert.equal(computeTwoHeadedStrikeAttackSpeed(null, 'Renowned'), 0);
  });

  // 23. Master Skull's Strength multiplier is MULTIPLICATIVE with the Dungeon Blessings, not summed
  // into them - the distinction is the whole point, so both the ladder
  // and the compounding are pinned. The ladder changes slope at tier 4, which is exactly the kind
  // of thing a "clever" formula would quietly get wrong.
  await check('Master Skull tiers compound with blessings', () => {
    const { masterSkullStrengthMultiplier, masterSkullStrengthPercent, masterSkullTierFromItemId } = masterSkull;
    assert.deepEqual(
      [0, 1, 2, 3, 4, 5, 6, 7].map(masterSkullStrengthMultiplier),
      [1, 1.01, 1.02, 1.03, 1.04, 1.06, 1.08, 1.1],
      'tiers 1-4 step by 1 point, 5-7 by 2',
    );
    assert.equal(masterSkullStrengthMultiplier(0), 1, 'not owned is inert');
    assert.equal(masterSkullStrengthMultiplier(99), 1.1, 'capped at tier 7');
    assert.equal(Number(masterSkullStrengthPercent(7).toFixed(4)), 10, '1.10x is +10%');
    assert.equal(masterSkullTierFromItemId('MASTER_SKULL_TIER_7'), 7);
    assert.equal(masterSkullTierFromItemId('HEGEMONY_ARTIFACT'), 0, 'other accessories are not skulls');

    // Power 5 at effectiveness 1.5 is x1.15; Master Skull 7 is x1.10. Together they must compound
    // to x1.265 on top of the flat grant, NOT sum to x1.25.
    const blessingMult = dungeonBlessing.computeBlessingMultiplier({ paulBuff: true });
    const powerPercent = dungeonBlessing.computeBlessingEffects({ power: 5 }, blessingMult)[0].percent.strength;
    assert.equal(Number(powerPercent.toFixed(4)), 15, 'Power 5 at 1.5x effectiveness is +15%');
    const compounded = (1 + powerPercent / 100) * masterSkullStrengthMultiplier(7);
    assert.equal(Number(compounded.toFixed(4)), 1.265);
    assert.notEqual(Number(compounded.toFixed(4)), 1.25, 'summing the percentages would be wrong');
  });

  // 24. A Catacombs boss head's own rarity is SPECIAL, which appears in no reforge's
  // requiredRarities and in no rarity ladder - so heads matched zero reforges and couldn't be
  // recombobulated. They read a stand-in rarity for both. Pins the
  // BEHAVIOUR rather than the stand-in's value, which is a separate, still-open question.
  await check('boss heads reforge and recombobulate like helmets', () => {
    const { reforgeRarityFor, DUNGEON_HEAD_REFORGE_RARITY } = dungeonHeads;
    assert.equal(reforgeRarityFor('GOLD_BONZO_HEAD', 'SPECIAL'), DUNGEON_HEAD_REFORGE_RARITY);
    assert.equal(reforgeRarityFor('DIAMOND_NECRON_HEAD', 'SPECIAL'), DUNGEON_HEAD_REFORGE_RARITY);
    // Every other item keeps its own tier - the stand-in must not leak.
    assert.equal(reforgeRarityFor('POWER_WITHER_HELMET', 'LEGENDARY'), 'LEGENDARY');
    assert.equal(reforgeRarityFor('HYPERION', 'MYTHIC'), 'MYTHIC');
    assert.equal(reforgeRarityFor(null, 'EPIC'), 'EPIC');

    // The stand-in has to be a rarity the reforge tables actually carry, or a head matches nothing
    // again - which was the whole bug.
    assert.ok(
      ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY', 'MYTHIC'].includes(DUNGEON_HEAD_REFORGE_RARITY),
      'stand-in must be a real reforge-table column',
    );
    const head = { id: 'DIAMOND_BONZO_HEAD', tier: 'SPECIAL' };
    assert.equal(recombobulator.getDisplayTier(head, {}), DUNGEON_HEAD_REFORGE_RARITY);
  });

  // 25. David's Cloak's Hunting-milestone Strength is imported from the item's own lore, but that
  // lore's leading number ALREADY includes the reforge - and this app applies the reforge itself,
  // so taking the leading number whole double-counted it. Confirmed against a real Strengthened
  // copy reading "§7Strength: §c+7 §9(+7)": milestone 0, reforge 7, app said 14.
  await check("David's Cloak imports milestone Strength without the reforge", () => {
    const { parseDavidsCloakFromLore } = hypixelImport;
    const realStrengthened = ['§7Health: §c+50', '§7Strength: §c+7 §9(+7)', '§d§lMYTHIC CLOAK'];
    assert.equal(parseDavidsCloakFromLore(realStrengthened).special, 0, 'an all-reforge +7 is milestone 0');
    assert.equal(parseDavidsCloakFromLore(realStrengthened).rarityOverride, 'MYTHIC');
    // A real milestone value with no reforge survives untouched.
    assert.equal(parseDavidsCloakFromLore(['§7Strength: §c+34', '§d§lMYTHIC CLOAK']).special, 34);
    // ...and with one, only the reforge's share comes off.
    assert.equal(parseDavidsCloakFromLore(['§7Strength: §c+41 §9(+7)', '§d§lLEGENDARY CLOAK']).special, 34);
    // The §8 parenthetical is the Catacombs Stats Boost preview - it is NOT part of the leading
    // number, so subtracting it too would swing the milestone value wildly negative.
    assert.equal(parseDavidsCloakFromLore(['§7Strength: §c+41 §9(+7) §8(+99)', '§d§lMYTHIC CLOAK']).special, 34);
    assert.equal(parseDavidsCloakFromLore(['§7Health: §c+50', '§d§lMYTHIC CLOAK']).special, 0, 'no Strength line is 0');
    assert.deepEqual(parseDavidsCloakFromLore(null), { special: 0, rarityOverride: null });
  });
  // 26. Mining Islands: the HotM Lonesome Miner perk's location gate. Its rate is pinned here because
  // it was quoted off before being checked against NEU-REPO's hotmlayout.json "(+ (* level 0.5) 4.5)".
  // Mithril Golem's second perk was a % boost on the same gate until it became flat Speed only
  // (user-confirmed 2026-12-18), so a Golem there must add no Strength or Crit Damage.
  await check('Mining Island boosts and their location gate', async () => {
    const { lonesomeMinerPercent, isMiningIslandMob, anyMiningIslandTarget } = miningIslands;

    // Level 0 is "perk unbought" - NOT the formula's 4.5% intercept, the easy off-by-one here.
    assert.equal(lonesomeMinerPercent(0), 0, 'an unbought perk grants nothing');
    assert.equal(lonesomeMinerPercent(1), 5, 'level 1 is +5%');
    assert.equal(lonesomeMinerPercent(45), 27, 'level 45 caps at +27%, not +27.5%');
    assert.equal(lonesomeMinerPercent(999), 27, 'level is clamped to the cap');
    assert.equal(lonesomeMinerPercent(null), 0);

    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const damageSources = await server.ssrLoadModule('/src/lib/damageSources.js');
    const sword = { id: 'TEST_SWORD', name: 'Test Sword', material: 'STONE', category: 'SWORD', tier: 'EPIC', lore: ['§7Damage: §c+100', '§7Strength: §c+100', '§7Crit Damage: §9+100%'] };
    const golemLoadout = {
      weapon: { item: sword, modifiers: defaults.emptyModifiers() },
      pet: { item: { id: 'MITHRIL_GOLEM;4', petId: 'MITHRIL_GOLEM', name: 'Mithril Golem', tier: 'LEGENDARY' }, modifiers: { ...defaults.emptyPetModifiers(), level: 100 } },
    };
    const statsOn = async (onMiningIsland, playerStats = {}) =>
      finalDamage.selectBaseStats(await damageSources.collectDamageSources(golemLoadout, EMPTY_ITEM_DATA, { attributes: {}, playerStats, onMiningIsland }), false, false, { name: 'Automaton', types: [] });
    const [off, on, miner] = await Promise.all([statsOn(false), statsOn(true), statsOn(true, { lonesomeMinerLevel: 45 })]);
    assert.equal(on.strength, off.strength, 'a Mithril Golem adds no Strength on a Mining Island');
    assert.equal(on.crit_damage, off.crit_damage, 'nor Crit Damage');
    assert.ok(miner.strength > on.strength, 'while Lonesome Miner still does, so the gate is on');

    // The gate is by LOCATION, not by mob type - all three islands count, nothing else does.
    assert.equal(isMiningIslandMob('Diamond Goblin'), true, 'Dwarven Mines');
    assert.equal(isMiningIslandMob('Automaton'), true, 'Crystal Hollows');
    assert.equal(isMiningIslandMob('Emerald Slime'), true, 'Deep Caverns');
    assert.equal(isMiningIslandMob('Bonzo'), false, 'the Catacombs is not a Mining Island');
    assert.equal(isMiningIslandMob('Nonexistent Mob'), false, 'an unlocated mob is not on one');
    assert.equal(anyMiningIslandTarget(['Bonzo', 'Automaton']), true, 'any selected target counts');
    assert.equal(anyMiningIslandTarget([]), false);
  });
  // 27. OPTIMIZER_BUILD_KEYS must list every build field runOptimizer reads. Both React callers
  // build their effect's dependency array from it, so a field missing here is a recommendation
  // panel that silently never updates when that input changes - how Dungeon Blessings, essence
  // perks, Master Mode and three Bestiary/collection inputs went stale.
  // Source-scanned rather than called, since the omission is invisible at runtime.
  await check('OPTIMIZER_BUILD_KEYS covers every build field the optimizer reads', async () => {
    const { OPTIMIZER_BUILD_KEYS } = optimizerModule;
    const src = await readFile(new URL('../src/lib/optimizer.js', import.meta.url), 'utf8');
    // The set*/apply*/toggle*/remove*/selectItem members are BuildContext mutators that
    // applyOptimizerResult calls - actions, not inputs, so they are deliberately not dependencies.
    const isMutator = (f) => /^(set|apply|toggle|remove)[A-Z]/.test(f) || f === 'selectItem';
    const read = [...new Set([...src.matchAll(/\bbuild\.([a-zA-Z_][a-zA-Z0-9_]*)/g)].map((m) => m[1]))]
      .filter((f) => !isMutator(f))
      .sort();
    const missing = read.filter((f) => !OPTIMIZER_BUILD_KEYS.includes(f));
    assert.deepEqual(missing, [], `add these to OPTIMIZER_BUILD_KEYS: ${missing.join(', ')}`);
    // ...and nothing stale in the other direction, which would be a wasted re-run per change.
    // 'loadout' is the one legitimate extra: runOptimizer takes it as its own first argument
    // rather than off `build`, but the callers still pass build.loadout and must depend on it.
    const unread = OPTIMIZER_BUILD_KEYS.filter((f) => f !== 'loadout' && !read.includes(f));
    assert.deepEqual(unread, [], `these are listed but never read: ${unread.join(', ')}`);
  });
  // 28. Two Optimizer carry-over rules. (a) A reforge/ultimate enchant only rides onto a swap
  // candidate the new item can actually take: BuildContext's selectItem clears both across a
  // weapon-family boundary, and the Optimizer's own steps must not re-apply them - a Sword's
  // Fabled and One For All landing on a Bow would rank that Bow as if it had them.
  // (b) Fabled's midpoint is melee-only.
  await check('Optimizer carries only what the new item can take', () => {
    const { carriedReforgeName, carriedUltimateEnchantment } = optimizerModule;
    const sword = { id: 'ASPECT_OF_THE_END', category: 'SWORD', tier: 'LEGENDARY' };
    const bow = { id: 'JUJU_SHORTBOW', category: 'BOW', tier: 'LEGENDARY' };
    const mods = { reforge: 'Fabled', ultimateEnchantment: { id: 'ultimate_one_for_all', level: 5, maxLevel: 5 } };
    // Same shape lib/reforgeData.js's isReforgeApplicable really reads: a single itemTypes string
    // matched through CATEGORY_TO_REFORGE_TYPES, plus the rarities the reforge is sold for.
    const data = {
      reforges: { Fabled: { name: 'Fabled', itemTypes: 'SWORD', requiredRarities: ['LEGENDARY'] } },
      reforgeStones: {},
      // getCategoryEnchantIds reads enchantsMeta.enchants[CATEGORY] - the nesting is real.
      enchants: { enchants: { SWORD: ['ultimate_one_for_all', 'sharpness'], BOW: ['power', 'ultimate_soul_eater'] } },
    };
    assert.equal(carriedReforgeName(mods, sword, data), 'Fabled', 'a sword keeps a sword reforge');
    assert.equal(carriedReforgeName(mods, bow, data), null, 'a bow cannot take a sword-only reforge');
    assert.equal(carriedUltimateEnchantment(mods, sword, data)?.id, 'ultimate_one_for_all');
    assert.equal(carriedUltimateEnchantment(mods, bow, data), null, "a bow cannot take the sword's ultimate");
    // An unrecognised reforge name carries over rather than being guessed invalid - same
    // permissive fallback selectItem uses when a name is in neither real table.
    assert.equal(carriedReforgeName({ reforge: 'Unknown' }, bow, data), 'Unknown');
    assert.equal(carriedReforgeName({}, bow, data), null);
    assert.equal(carriedUltimateEnchantment({}, bow, data), null);
  });
  // 29. Maxor's: +5% ADDITIVE arrow damage per piece, bow-only. The
  // set's real ids are SPEED_WITHER_*, Hypixel's internal name for it - a set keyed on MAXOR_*
  // would silently never match. Additive, so a full set is +20% summed, not 1.05^4 compounded the
  // way Skeleton Master's per-piece multiplier is; keeping those two straight is the point here.
  await check("Maxor's stacks additively per piece, bows only", () => {
    const { MAXOR_SET, MAXOR_ARROW_DAMAGE_PERCENT_PER_PIECE, countSetPieces } = armorSetBonuses;
    assert.deepEqual(MAXOR_SET, ['SPEED_WITHER_HELMET', 'SPEED_WITHER_CHESTPLATE', 'SPEED_WITHER_LEGGINGS', 'SPEED_WITHER_BOOTS']);
    assert.equal(MAXOR_SET.length * MAXOR_ARROW_DAMAGE_PERCENT_PER_PIECE, 20, 'a full set is +20%, additive');

    // countSetPieces aligns setIds to ARMOR_SLOTS by INDEX, so the array order above is load
    // bearing - a helmet id sitting in the chestplate position would count zero pieces.
    const slots = ['helmet', 'chestplate', 'leggings', 'boots'];
    const wear = (n) => Object.fromEntries(slots.slice(0, n).map((slot, i) => [slot, { item: { id: MAXOR_SET[i] } }]));
    assert.equal(countSetPieces(wear(0), slots, MAXOR_SET), 0);
    assert.equal(countSetPieces(wear(2), slots, MAXOR_SET), 2);
    assert.equal(countSetPieces(wear(4), slots, MAXOR_SET), 4);
    assert.equal(
      countSetPieces({ helmet: { item: { id: 'POWER_WITHER_HELMET' } } }, slots, MAXOR_SET),
      0,
      "Necron's is a different Wither set",
    );
  });
  // 30. The pure apply (lib/applyResult.js) is what lets a planner apply a candidate, re-rank
  // against the outcome, and continue - optimizer.js's applyOptimizerResult can't, since it writes
  // through BuildContext's setters. The two have to agree or a planned sequence gets ranked
  // against a state a real click never produces, so the shared rules live in lib/slotSelection.js
  // and the checks below pin the ones with real logic behind them.
  await check('Pure apply reproduces BuildContext\'s own swap rules', () => {
    const { applyResultToState, canApplyPurely } = applyResult;
    const sword = { id: 'ASPECT_OF_THE_END', name: 'AotE', category: 'SWORD', tier: 'LEGENDARY', lore: [] };
    const bow = { id: 'JUJU_SHORTBOW', name: 'Juju', category: 'BOW', tier: 'LEGENDARY', lore: [] };
    const base = {
      loadout: {
        weapon: {
          item: sword,
          modifiers: {
            reforge: 'Fabled',
            stars: 3,
            masterStars: 0,
            dungeonized: false,
            hexEnchantments: [{ id: 'sharpness', level: 5, maxLevel: 5 }],
            ultimateEnchantment: { id: 'ultimate_one_for_all', level: 5, maxLevel: 5 },
            gemstones: [],
            gemstoneSlotsUnlocked: [],
          },
        },
      },
      attributes: {},
      essencePerks: {},
      blessing: {},
    };
    const data = { reforges: { Fabled: { name: 'Fabled', itemTypes: 'SWORD', requiredRarities: ['LEGENDARY'] } }, reforgeStones: {} };

    // Crossing the weapon family drops every persisted upgrade - the rule BuildContext's own
    // selectItem applies, now shared rather than reimplemented.
    const swapped = applyResultToState(base, { apply: [{ type: 'selectItem', slot: 'weapon', item: bow }] }, data);
    assert.equal(swapped.loadout.weapon.item.id, 'JUJU_SHORTBOW');
    assert.equal(swapped.loadout.weapon.modifiers.reforge, null, 'a sword reforge does not survive onto a bow');
    assert.equal(swapped.loadout.weapon.modifiers.ultimateEnchantment, null, "nor does the sword's ultimate");
    assert.deepEqual(swapped.loadout.weapon.modifiers.hexEnchantments, [], 'nor its hex enchants');
    assert.equal(swapped.loadout.weapon.modifiers.stars, 0, 'nor its stars');
    // ...and the original state is untouched, which is what makes it safe to loop over.
    assert.equal(base.loadout.weapon.item.id, 'ASPECT_OF_THE_END', 'apply is pure');
    assert.equal(base.loadout.weapon.modifiers.reforge, 'Fabled');

    // Master Stars clear whenever the base stars drop below the eligibility threshold, and again
    // when dungeonized is turned off - both mirror their setters.
    const starred = applyResultToState(
      { ...base, loadout: { weapon: { ...base.loadout.weapon, modifiers: { ...base.loadout.weapon.modifiers, dungeonized: true, stars: 5, masterStars: 3 } } } },
      { apply: [{ type: 'setStarCount', slot: 'weapon', count: 1 }] },
      data,
    );
    assert.equal(starred.loadout.weapon.modifiers.masterStars, 0, 'dropping below the threshold clears Master Stars');

    // One For All's removeIds clear the hex list AND a named ultimate, same as applyEnchant.
    const ofa = applyResultToState(
      base,
      { apply: [{ type: 'applyEnchant', slot: 'weapon', id: 'ultimate_soul_eater', level: 5, maxLevel: 5, removeIds: ['sharpness', 'ultimate_one_for_all'] }] },
      data,
    );
    assert.equal(ofa.loadout.weapon.modifiers.ultimateEnchantment.id, 'ultimate_soul_eater');
    assert.deepEqual(ofa.loadout.weapon.modifiers.hexEnchantments, [], 'removeIds clears the hex list');

    // Build-level steps land outside the loadout but still inside the state a planner re-ranks on.
    const perked = applyResultToState(base, { apply: [{ type: 'setEssencePerkLevel', key: 'bane', level: 5 }, { type: 'setAttributeLevel', id: 'mimic', level: 10 }] }, data);
    assert.equal(perked.essencePerks.bane, 5);
    assert.equal(perked.attributes.mimic, 10);

    // A result touching the owned-accessory inventory isn't purely applicable - a planner must
    // skip it rather than apply it partially and rank the rest against a state that never exists.
    assert.equal(canApplyPurely({ apply: [{ type: 'selectItem', slot: 'weapon', item: bow }] }), true);
    assert.equal(canApplyPurely({ apply: [{ type: 'setOwnedAccessory', id: 'X', tier: 'RARE' }] }), false);
  });
  // 31. A bow's fire rate uses its own Attack Speed breakpoints, reached later than melee's, but
  // shares melee's cap exactly. Both tables are pinned: 0.5s to 0-11, 0.45s to 12-24, 0.4s to
  // 25-42, 0.35s to 43-66, 0.3s to 67-99, 0.25s to 100-149, 0.2s to 150+.
  await check('Bow fire rate has its own breakpoints under the shared cap', () => {
    const { computeBowShotsPerSecond, computeMeleeHitsPerSecond } = finalDamage;
    const bare = {};
    const rate = (as) => Number(computeBowShotsPerSecond(as, bare).toFixed(3));

    // Each row holds from its own threshold up to one below the next - a lookup, not a curve.
    assert.equal(rate(0), 2, '0 is 0.5s per shot');
    assert.equal(rate(11), 2, '11 is still 0.5s');
    assert.equal(rate(12), Number((1 / 0.45).toFixed(3)), '12 crosses to 0.45s');
    assert.equal(rate(24), Number((1 / 0.45).toFixed(3)));
    assert.equal(rate(25), 2.5, '25 crosses to 0.4s');
    assert.equal(rate(42), 2.5);
    assert.equal(rate(43), Number((1 / 0.35).toFixed(3)), '43 crosses to 0.35s');
    assert.equal(rate(66), Number((1 / 0.35).toFixed(3)));
    assert.equal(rate(67), Number((1 / 0.3).toFixed(3)), '67 crosses to 0.3s');
    assert.equal(rate(99), Number((1 / 0.3).toFixed(3)));
    assert.equal(rate(100), 4, '100 crosses to 0.25s');

    // The cap is 100, so nothing past it moves the rate...
    assert.equal(rate(149), 4, 'Attack Speed is capped at 100');
    assert.equal(rate(10000), 4, 'and the cap is a clamp, not a bug to overflow past');

    // ...which makes the 0.2s row reachable only through Thermodynamic's raised 150 cap - the one
    // real exception, and the same one melee already has.
    const thermo = {
      helmet: { item: { id: 'THERMODYNAMIC_HELMET' } },
      chestplate: { item: { id: 'THERMODYNAMIC_CHESTPLATE' } },
      leggings: { item: { id: 'THERMODYNAMIC_LEGGINGS' } },
      boots: { item: { id: 'THERMODYNAMIC_BOOTS' } },
    };
    assert.equal(Number(computeBowShotsPerSecond(150, thermo).toFixed(3)), 5, 'Thermodynamic reaches 0.2s');
    assert.equal(Number(computeBowShotsPerSecond(149, thermo).toFixed(3)), 4, 'one short of it does not');

    // The whole point of a separate table: the same stat fires slower from a bow. At 82 a melee
    // weapon is already at 0.25s while a bow is still at 0.3s.
    assert.equal(Number(computeMeleeHitsPerSecond(82, bare).toFixed(3)), 4);
    assert.equal(rate(82), Number((1 / 0.3).toFixed(3)), 'the same Attack Speed is slower on a bow');
  });
  // 32. Free upgrades. A Skill level costs time, not coins, so it prices to a real 0 rather than
  // null - the UI splits on exactly that (0 is free, '?' is unpriced, and they are different
  // claims). The step also has to survive the pure apply, or a planner would rank a Catacombs
  // level it can't actually take.
  await check('Skill levels are free and applicable', () => {
    const { applyResultToState, canApplyPurely } = applyResult;
    const step = { type: 'setPlayerLevel', key: 'catacombsLevel', value: 48 };
    assert.equal(pricing.lookupCandidateCost({ category: 'Skill', apply: [step] }, { costs: {} }), 0, 'a skill level costs no coins');
    assert.notEqual(pricing.lookupCandidateCost({ category: 'Skill', apply: [step] }, { costs: {} }), null, '0 is not the same as unpriced');
    assert.equal(canApplyPurely({ apply: [step] }), true);
    const before = { loadout: {}, playerStats: { catacombsLevel: 47 }, attributes: {}, essencePerks: {}, blessing: null };
    const after = applyResultToState(before, { apply: [step] }, {});
    assert.equal(after.playerStats.catacombsLevel, 48);
    assert.equal(before.playerStats.catacombsLevel, 47, 'apply stays pure');
  });
  // 33. Inside a dungeon the God Potion is REPLACED by the Dungeon Potion - different stats, no
  // mixin, and two tiers decided by owning a Jellyfish pet rather than by anything drunk. Both
  // tiers are pinned.
  await check('Dungeon Potion replaces the God Potion at two tiers', () => {
    const { DUNGEON_POTION_TIERS, dungeonPotionEffects, GOD_POTION_STRENGTH_POTION } = godPotion;
    assert.deepEqual(DUNGEON_POTION_TIERS.tier7, { label: 'Tier VII', strength: 40, critChance: 20, critDamage: 30, arrowDamage: 50 });
    assert.deepEqual(DUNGEON_POTION_TIERS.jellyfish, { label: 'Jellyfish VII', strength: 60, critChance: 30, critDamage: 45, arrowDamage: 75 });
    // Ownership picks the tier, and owning one is strictly better on every stat.
    assert.equal(dungeonPotionEffects(false).label, 'Tier VII');
    assert.equal(dungeonPotionEffects(true).label, 'Jellyfish VII');
    for (const key of ['strength', 'critChance', 'critDamage', 'arrowDamage']) {
      assert.ok(DUNGEON_POTION_TIERS.jellyfish[key] > DUNGEON_POTION_TIERS.tier7[key], `Jellyfish VII must beat Tier VII on ${key}`);
    }
    // It is weaker than the God Potion it replaces, which is the whole reason it can't just be a
    // scaled copy - a dungeon run is not a God Potion run.
    assert.ok(DUNGEON_POTION_TIERS.jellyfish.strength < GOD_POTION_STRENGTH_POTION, 'even the top dungeon tier trails the God Potion on Strength');
  });
  // 34. Last Breath and Lethality cut the mob's Defense STAT. Last Breath applies first, then each
  // Lethality stack takes 9% of the Defense left after the one before (0.91^n), not a flat 9% per
  // stack and not added to Last Breath. Also pins that a Defense cut feeds `1 - Def/(100+Def)`
  // rather than scaling damage directly.
  await check('Defense debuffs compound in order and feed the Defense curve', () => {
    const { mobDefenseDebuffMultiplier, finalDamageDebuffMultiplier, ICE_SPRAY_MULTIPLIER, TWILIGHT_ARROW_POISON_MULTIPLIER } = mobDebuffs;
    const { computeMobDefenseMultiplier } = mobDefenses;
    const maxed = { iceSpray: false, lastBreath: 5, lethality: 4 };
    // 0.5 * 0.91^4 - NOT 0.5 * 0.64 (flat per stack) and NOT 1 - (0.5 + 0.36) (additive).
    assert.ok(Math.abs(mobDefenseDebuffMultiplier(maxed) - 0.5 * 0.91 ** 4) < 1e-9, 'max debuffs leave ~34.3% of Defense');
    assert.ok(Math.abs(mobDefenseDebuffMultiplier({ lastBreath: 5 }) - 0.5) < 1e-9);
    assert.ok(Math.abs(mobDefenseDebuffMultiplier({ lethality: 1 }) - 0.91) < 1e-9);
    assert.ok(Math.abs(mobDefenseDebuffMultiplier({ lethality: 4 }) - 0.91 ** 4) < 1e-9, 'each stack compounds');
    assert.equal(mobDefenseDebuffMultiplier(null), 1, 'no debuffs is an exact no-op');
    // Out-of-range input clamps rather than inverting the multiplier.
    assert.equal(mobDefenseDebuffMultiplier({ lastBreath: 99, lethality: 99 }), mobDefenseDebuffMultiplier(maxed));

    // The curve, not the damage: Master Necron's 2100 Defense at 0.3429 is 720, and
    // 1 - 720/820 = 0.1219 - a 2.68x gain over the undebuffed 1 - 2100/2200 = 0.0455.
    const necron = { name: 'Necron', types: [] };
    const plain = computeMobDefenseMultiplier(necron, true);
    const shredded = computeMobDefenseMultiplier(necron, true, mobDefenseDebuffMultiplier(maxed));
    assert.ok(Math.abs(plain - (1 - 2100 / 2200)) < 1e-9);
    const shreddedDefense = 2100 * 0.5 * 0.91 ** 4;
    assert.ok(Math.abs(shredded - (1 - shreddedDefense / (100 + shreddedDefense))) < 1e-9);
    assert.ok(shredded / plain > 2.6 && shredded / plain < 2.8, 'max Defense shred is worth ~2.68x');

    // A mob with no published Defense is untouched however far the sliders go - the honest result
    // for the 200-odd mobs with no real number, and the reason the panel says so.
    const zombie = { name: 'Zombie', types: [] };
    assert.equal(computeMobDefenseMultiplier(zombie, true, mobDefenseDebuffMultiplier(maxed)), 1);

    // The two flat multipliers are the debuffs that apply to every target, Defense or not - and
    // they are multiplicative with each other, so both on is 1.21 x 1.1 = 1.331 rather than 1.31.
    assert.equal(finalDamageDebuffMultiplier({ iceSpray: true }), ICE_SPRAY_MULTIPLIER);
    assert.equal(finalDamageDebuffMultiplier({ twilightPoison: true }), TWILIGHT_ARROW_POISON_MULTIPLIER);
    assert.equal(ICE_SPRAY_MULTIPLIER, 1.21, 'Ice Spray is bugged in-game and lands as 1.21x');
    assert.ok(Math.abs(finalDamageDebuffMultiplier({ iceSpray: true, twilightPoison: true }) - 1.331) < 1e-9, 'both flat debuffs compose to 1.331');
    assert.equal(finalDamageDebuffMultiplier({ iceSpray: false, twilightPoison: false }), 1);
    assert.equal(finalDamageDebuffMultiplier(null), 1);
  });
  // 34b. Each mob's own fixed damage reduction: 10% for every Catacombs mob, and a further 90% for the
  // Catacombs bosses on top (0.9 * 0.1 = 0.09x). It applies to every hit, melee and ability alike,
  // and no debuff touches it. The old Catacombs 10% Magic Resistance is gone, replaced by this.
  await check('Catacombs mobs and bosses carry their fixed damage reduction', () => {
    const { computeMobInnateDamageReduction, computeMobDamageReduction, computeMobMagicResistance } = mobDefenses;
    const mob = (name, types = []) => ({ name, types });
    for (const boss of ['Necron', 'Storm', 'Goldor', 'Maxor', 'Wither Dragon', 'Livid', 'Sadan', 'Bonzo', 'The Professor', 'Spirit Bear']) {
      assert.equal(computeMobInnateDamageReduction(mob(boss)), 91, boss);
    }
    assert.equal(computeMobInnateDamageReduction(mob('Zombie Grunt')), 10, 'an ordinary Catacombs mob');
    assert.equal(computeMobInnateDamageReduction(mob('Zombie')), 0, 'outside the Catacombs');
    assert.equal(computeMobDamageReduction(mob('Necron'), false), 91);
    assert.equal(computeMobDamageReduction(mob('Minos Inquisitor', ['Mythological']), false), 100, 'Mythological immunity is unchanged');
    assert.equal(computeMobMagicResistance(mob('Zombie Grunt')), 0, 'no extra Catacombs Magic Resistance');
    assert.equal(computeMobMagicResistance(mob('Minos Inquisitor', ['Mythological'])), 50);

    // Through the real pipeline: the same synthetic hit lands at 0.09x on Necron and 0.9x on a
    // Catacombs mob, with every debuff maxed changing nothing about that share.
    const sources = {
      baseStats: { damage: 100, strength: 0, crit_damage: 0 }, dungeonizedBaseStats: { damage: 100, strength: 0, crit_damage: 0 },
      masterDungeonizedBaseStats: { damage: 100, strength: 0, crit_damage: 0 },
      additiveNonConditional: [], additiveConditional: [], multiplicative: [], abilityMultiplicative: [],
      weaponBonusNonConditional: [], weaponBonusConditional: [],
    };
    const hit = (name) => finalDamage.computeFinalDamage(sources, mob(name), false, false).finalDamageNonCrit;
    const open = hit('Zombie');
    assert.equal(hit('Zombie Grunt'), Math.floor(open * 0.9));
    assert.equal(hit('Livid'), Math.floor(open * 0.09));
  });

  // 35. Potato Books on the weapon are priced as two different items: books 1-10 are Hot Potato
  // Books and 11-15 Fuming (lib/books.js), so where you START decides the cost. Also pins that an
  // unpriced half makes the row '?' instead of a total that quietly leaves those books out, and that
  // the new setBookCount step applies purely like every other planner step.
  await check('Potato Books price as Hot to 10 and Fuming beyond', () => {
    const { lookupCandidateCost } = pricing;
    const priced = { costs: { itemPrices: { HOT_POTATO_BOOK: 100, FUMING_POTATO_BOOK: 1000 } } };
    const row = (from) => ({ category: 'Potato Books', fromBooks: from, apply: [{ type: 'setBookCount', slot: 'weapon', count: 15 }] });
    assert.equal(lookupCandidateCost(row(0), priced), 10 * 100 + 5 * 1000);
    assert.equal(lookupCandidateCost(row(7), priced), 3 * 100 + 5 * 1000);
    assert.equal(lookupCandidateCost(row(12), priced), 3 * 1000, 'past 10, only Fuming books are left to buy');
    assert.equal(lookupCandidateCost(row(0), { costs: { itemPrices: { HOT_POTATO_BOOK: 100 } } }), null, 'a missing Fuming price is ?, not 0');
    assert.equal(lookupCandidateCost(row(12), { costs: { itemPrices: { FUMING_POTATO_BOOK: 1000 } } }), 3 * 1000, 'an unneeded Hot price does not matter');

    const { applyResultToState, canApplyPurely } = applyResult;
    const step = { type: 'setBookCount', slot: 'weapon', count: 15 };
    assert.equal(canApplyPurely({ apply: [step] }), true);
    const before = { loadout: { weapon: { item: { id: 'HYPERION' }, modifiers: { books: 3 } } } };
    const after = applyResultToState(before, { apply: [step] }, {});
    assert.equal(after.loadout.weapon.modifiers.books, 15);
    assert.equal(before.loadout.weapon.modifiers.books, 3, 'apply stays pure');
  });
  // 37. Item buffs (lib/buffs.js): flat grants in every mode. Ragnarock
  // copies 1.5x the axe's own Strength (so nothing without an axe), Sword of Bad Health is its +100
  // cap, and the Weirder Tuba grants three stats. Also pins which Ragnarock the buff reads.
  await check('Item buffs grant their stats, Ragnarock from the axe itself', () => {
    const { computeBuffGrants, findRagnarock, RAGNAROCK_ID } = buffsModule;
    const sum = (grants) => grants.reduce((m, g) => ({ ...m, [g.stat]: (m[g.stat] || 0) + g.value }), {});
    assert.deepEqual(computeBuffGrants(null), []);
    assert.deepEqual(computeBuffGrants({ ragnarock: false, swordOfBadHealth: false, weirderTuba: false }, 300), [], 'toggled off is inert');
    assert.deepEqual(sum(computeBuffGrants({ ragnarock: true }, 240)), { strength: 360 }, '1.5x the axe Strength');
    assert.deepEqual(computeBuffGrants({ ragnarock: true }, 0), [], 'no axe to copy, no Ragnarock buff');
    assert.deepEqual(sum(computeBuffGrants({ swordOfBadHealth: true })), { strength: 100 });
    assert.deepEqual(sum(computeBuffGrants({ weirderTuba: true })), { strength: 40, crit_damage: 10, bonus_attack_speed: 5 });
    assert.deepEqual(
      sum(computeBuffGrants({ ragnarock: true, swordOfBadHealth: true, weirderTuba: true }, 100)),
      { strength: 290, crit_damage: 10, bonus_attack_speed: 5 },
      'they stack',
    );
    const imported = { item: { id: RAGNAROCK_ID }, modifiers: {} };
    const equipped = { item: { id: RAGNAROCK_ID }, modifiers: { reforge: 'fabled' } };
    assert.equal(findRagnarock([{ item: { id: 'HYPERION' } }, imported], { weapon: equipped }), imported, 'the imported axe wins');
    assert.equal(findRagnarock([], { weapon: equipped }), equipped, 'an equipped one when nothing is imported');
    assert.equal(findRagnarock(null, { weapon: { item: { id: 'HYPERION' } } }), null);
  });
  // 38. Blaze pet's Bling Armor (lib/petData.js): +0.4% per pet level to
  // Blaze and Frozen Blaze Armor's RAW base stats, for a Rare/Epic/Legendary Blaze (NEU petnums has
  // the perk from Rare up). Applied to pristine, so it only ever touches those eight pieces.
  await check('Blaze Bling Armor scales Blaze and Frozen Blaze armor base stats', async () => {
    const { computeBlingArmorPercent, petItemStatContext } = petData;
    const blaze = (tier, level) => ({ item: { petId: 'BLAZE', tier }, modifiers: { level } });
    assert.equal(computeBlingArmorPercent(blaze('LEGENDARY', 100)), 40);
    assert.equal(computeBlingArmorPercent(blaze('RARE', 50)), 20);
    assert.equal(computeBlingArmorPercent(blaze('UNCOMMON', 100)), 0, 'Common/Uncommon Blaze has no Bling Armor');
    assert.equal(computeBlingArmorPercent({ item: { petId: 'GOLDEN_DRAGON', tier: 'LEGENDARY' }, modifiers: { level: 100 } }), 0);
    assert.equal(computeBlingArmorPercent(null), 0);
    assert.deepEqual(petItemStatContext(blaze('LEGENDARY', 100)), { potatoBookDoubled: true, blingArmorPercent: 40 });
    assert.deepEqual(petItemStatContext(blaze('EPIC', 100)), { potatoBookDoubled: false, blingArmorPercent: 40 }, 'books double only at Legendary');

    const lore = ['§7Defense: §a+180', '§7Strength: §c+40', '§7Speed: §a+2'];
    const frozen = { id: 'FROZEN_BLAZE_CHESTPLATE', tier: 'LEGENDARY', category: 'CHESTPLATE', lore };
    const t = await itemStatTotals.computeItemStatTotals(frozen, { ...BARE_MODIFIERS }, EMPTY_ITEM_DATA, { blingArmorPercent: 40 });
    assert.equal(t.strength.pristine, 56, '40 Strength x 1.4');
    assert.equal(t.defense.nonDungeonStarred, 252, '180 Defense x 1.4');
    const plain = await itemStatTotals.computeItemStatTotals({ ...frozen, id: 'SHADOW_ASSASSIN_CHESTPLATE' }, { ...BARE_MODIFIERS }, EMPTY_ITEM_DATA, { blingArmorPercent: 40 });
    assert.equal(plain.strength.pristine, 40, 'no other armor is touched');
    const noPet = await itemStatTotals.computeItemStatTotals(frozen, { ...BARE_MODIFIERS }, EMPTY_ITEM_DATA, {});
    assert.equal(noPet.strength.pristine, 40, 'no Blaze pet, no boost');
  });
  // 38b. A Golden Dragon picked after an import uses the account's own bank and Gold, which the
  // import keeps with the account; with nothing imported it starts maxed.
  await check("A Golden Dragon picked after an import uses the account's bank and Gold", async () => {
    const slotSelection = await server.ssrLoadModule('/src/lib/slotSelection.js');
    const dragon = { id: 'GOLDEN_DRAGON_LEGENDARY', petId: 'GOLDEN_DRAGON', tier: 'LEGENDARY' };
    const pick = (goldenDragonInputs) => slotSelection.buildSlotEntry({ slot: 'pet', item: dragon, itemData: EMPTY_ITEM_DATA, goldenDragonInputs }).modifiers;
    assert.deepEqual([pick({ bankCoins: 250_000_000, goldCollection: 4_200_000 }).bankCoins, pick({ bankCoins: 250_000_000, goldCollection: 4_200_000 }).goldCollection], [250_000_000, 4_200_000]);
    assert.deepEqual([pick(null).bankCoins, pick(null).goldCollection], [1_000_000_000, 100_000_000], 'no import, maxed');
    assert.equal(pick({ bankCoins: null, goldCollection: 0 }).goldCollection, 0, 'a real 0 stays 0');
    assert.equal(pick({ bankCoins: null, goldCollection: 0 }).bankCoins, 1_000_000_000, 'a hidden bank stays maxed');
  });
  // 39. Tier Boost pet item (lib/petData.js): raises the pet's rarity by
  // one; a pet already at its highest rarity is unchanged. Applied at read time, so it must be
  // idempotent - collectDamageSources applies it, then calls helpers that apply it again.
  await check('Tier Boost raises pet rarity by one, capped at the pet\'s highest rarity', async () => {
    const { applyTierBoost, computeBasePetStats, petItemStatContext, TIER_BOOST_ID } = petData;
    const levels = (strength) => ({ 1: { statNums: { STRENGTH: strength / 100 }, otherNums: [] }, 100: { statNums: { STRENGTH: strength }, otherNums: [] } });
    const itemData = { pets: { BLAZE: { EPIC: levels(10), LEGENDARY: levels(20) }, BAT: { LEGENDARY: levels(30), MYTHIC: levels(40) } }, petItems: [] };
    const pet = (petId, tier, petItem = TIER_BOOST_ID) => ({ item: { petId, tier }, modifiers: { level: 100, petItem } });

    const boosted = applyTierBoost(pet('BLAZE', 'EPIC'), itemData);
    assert.equal(boosted.item.tier, 'LEGENDARY');
    assert.equal(applyTierBoost(boosted, itemData).item.tier, 'LEGENDARY', 'applying twice must not boost twice');
    assert.equal(applyTierBoost(pet('BLAZE', 'LEGENDARY'), itemData).item.tier, 'LEGENDARY', 'highest rarity: no change');
    assert.equal(applyTierBoost(pet('BAT', 'LEGENDARY'), itemData).item.tier, 'MYTHIC', 'Legendary goes to Mythic when the pet has one');
    const unboosted = pet('BLAZE', 'EPIC', null);
    assert.equal(applyTierBoost(unboosted, itemData), unboosted, 'no Tier Boost: untouched');
    assert.equal(applyTierBoost(null, itemData), null);

    assert.equal(computeBasePetStats({ pet: pet('BLAZE', 'EPIC') }, itemData).STRENGTH, 20, 'stats come from the boosted rarity');
    assert.equal(petItemStatContext(pet('BLAZE', 'EPIC'), itemData).potatoBookDoubled, true, 'Epic Blaze + Tier Boost doubles books like a Legendary');
  });
  // 40. Crimson Swipe's opening proc (lib/finalDamage.js's simulateHitByHit): the fight's first
  // hit always procs Swipe, at double damage; every later Swipe keeps the 1/s cadence at the
  // normal amount.
  await check('Crimson Swipe procs on the first hit at double damage', () => {
    const { simulateHitByHit } = finalDamage;
    const stats = { damage: 100, strength: 100, crit_damage: 100, crit_chance: 100, bonus_attack_speed: 0 };
    const sources = {
      baseStats: stats,
      dungeonizedBaseStats: stats,
      masterDungeonizedBaseStats: stats,
      mythologicalBaseStats: stats,
      mythologicalDungeonizedBaseStats: stats,
      mythologicalMasterDungeonizedBaseStats: stats,
      additiveNonConditional: [{ id: 'flat', value: 100 }],
      additiveConditional: [],
      multiplicative: [],
      hasFinalDestinationFullSet: false,
      bestiaryMaxedMobs: null,
    };
    const crimson = Object.fromEntries(['helmet', 'chestplate', 'leggings', 'boots'].map((slot) => [slot, { item: { id: `INFERNAL_CRIMSON_${slot.toUpperCase()}` } }]));
    const mob = { name: 'Zombie', types: [] };
    const swipes = simulateHitByHit(sources, mob, crimson, null, 100).hits.map((h) => h.crimsonSwipeDamage);
    const later = swipes.slice(1).filter((d) => d > 0);
    assert.ok(swipes[0] > 0, 'hit 1 procs Swipe');
    assert.ok(later.length > 0, 'Swipe keeps proccing after the first hit');
    assert.ok(later.every((d) => d === later[0]), 'every later Swipe is the normal amount');
    assert.equal(swipes[0], later[0] * 2, 'only the opening Swipe is doubled');
    assert.ok(simulateHitByHit(sources, mob, {}, null, 100).hits.every((h) => h.crimsonSwipeDamage === 0), 'no Crimson armor, no Swipe');

    // The graph's x axis is 0-based: x=0 is the opening hit, against a
    // mob still at full HP, so the HP line drops at x=1 instead of x=2. Numbering only - the
    // doubled opening Swipe above still lands on that first recorded row.
    const sim = simulateHitByHit(sources, mob, crimson, 10_000_000, 100);
    assert.equal(sim.hits[0].hit, 0, 'the hit counter starts at 0');
    assert.equal(sim.hits[0].hpPercent, 100, 'and the mob is at full HP there');
    assert.equal(sim.hits[1].hit, 1, 'the next hit is 1, with damage already applied');
    assert.ok(sim.hits[1].hpPercent < 100, 'the HP line drops at x=1');
    assert.ok(sim.hits[0].crimsonSwipeDamage > 0, 'the doubled opening Swipe is on the x=0 row');
  });
  // 41. The player's Defense (lib/playerDefense.js) - Mining Level
  // (+1/level to 14, +2 after: 106 at 60), God Potion's 66, armor, and Unlimited Fortitude's
  // +0.2%/level on the total. Nothing on screen shows it; its only consumer is Ankylosaurus's
  // Armored Tank, whose own lore is "Gain {0}% of your Defense as Strength. (Max +500)".
  await check('Player Defense feeds Ankylosaurus Armored Tank, capped at +500 Strength', () => {
    const { computeMiningDefenseBonus, MAX_MINING_LEVEL } = playerStatsModule;
    const { combinePlayerDefense, GOD_POTION_DEFENSE, UNLIMITED_FORTITUDE_RATE } = playerDefense;
    const { computeAnkylosaurusStrength, ANKYLOSAURUS_MAX_STRENGTH } = petData;

    assert.equal(computeMiningDefenseBonus(MAX_MINING_LEVEL), 106, 'Mining 60 grants 106 Defense');
    assert.equal(computeMiningDefenseBonus(14), 14, '+1/level through 14');
    assert.equal(computeMiningDefenseBonus(15), 16, '+2/level from 15');
    assert.equal(GOD_POTION_DEFENSE, 66);
    assert.equal(UNLIMITED_FORTITUDE_RATE, 0.2);

    assert.equal(combinePlayerDefense(0, { miningLevel: 60 }, null, false), 106, 'Mining alone');
    assert.equal(combinePlayerDefense(0, null, null, true), 66, 'God Potion alone');
    assert.equal(combinePlayerDefense(828, { miningLevel: 60 }, null, true), 1000, 'armor + Mining + God Potion');
    assert.equal(combinePlayerDefense(100, null, { fortitude: 10 }, false), 102, 'Unlimited Fortitude 10 is +2%');

    // otherNums[0] is the pet's own rate: 0.5 at level 1, 50 at level 100 (0.5% per pet level).
    assert.equal(computeAnkylosaurusStrength(1000, [50]), 500, '1000 Defense at level 100 lands exactly on the cap');
    assert.equal(computeAnkylosaurusStrength(500, [50]), 250, 'half the Defense, half the Strength');
    assert.equal(computeAnkylosaurusStrength(1000, [25]), 250, 'half the pet level, half the conversion');
    assert.equal(computeAnkylosaurusStrength(4000, [50]), ANKYLOSAURUS_MAX_STRENGTH, 'never past +500');
    assert.equal(computeAnkylosaurusStrength(1000, []), 0, 'no pet numbers, no Strength');
  });
  // 42. Picking a Slayer boss defaults to its highest tier - the Tier
  // I-V ladder only. Every other tiered mob is tiered by spawn rarity or variant, where there's no
  // "highest" to assume, so those still need an explicit pick.
  await check('Slayer bosses default to their highest tier, other tiered mobs do not', async () => {
    const { resolveStartingHp, defaultTierSelection } = await server.ssrLoadModule('/src/lib/mobHp.js');

    assert.equal(defaultTierSelection('Voidgloom Seraph'), 'Tier IV');
    assert.equal(defaultTierSelection('Revenant Horror'), 'Tier V');
    assert.equal(defaultTierSelection('Tarantula Broodfather'), 'Tier V');
    assert.equal(defaultTierSelection('Sven Packmaster'), 'Tier IV');
    assert.equal(defaultTierSelection('Inferno Demonlord'), 'Tier IV');
    assert.equal(defaultTierSelection('Quazii'), 'Tier IV', 'the Attunement variants count too');
    assert.equal(defaultTierSelection('Typhoeus'), 'Tier IV');

    assert.equal(resolveStartingHp('Voidgloom Seraph', false, ''), 210_000_000, 'no pick -> Tier IV HP');
    assert.equal(resolveStartingHp('Revenant Horror', false, undefined), 10_000_000, 'no pick -> Tier V HP');
    assert.equal(resolveStartingHp('Voidgloom Seraph', false, 'Tier II'), 12_000_000, 'an explicit pick still wins');
    assert.equal(resolveStartingHp('Voidgloom Seraph', false, 'Tier IX'), 210_000_000, 'a stale pick falls back to the default');

    // Rarity/variant-tiered mobs are untouched: no default, still null without a pick.
    assert.equal(defaultTierSelection('Minos Inquisitor'), null, 'spawn rarities are not a Slayer ladder');
    assert.equal(defaultTierSelection('Zealot'), null, 'nor are variants');
    assert.equal(resolveStartingHp('Minos Inquisitor', false, ''), null);
    assert.equal(resolveStartingHp('Zealot', false, ''), null);
    assert.equal(resolveStartingHp('Minos Inquisitor', false, 'Mythic'), 80_000_000, 'an explicit pick still resolves');
    // Flat and dungeon mobs are unaffected by any of this.
    assert.equal(resolveStartingHp('Conjoined Brood', false, ''), 20_000_000, 'flat HP still resolves');
    assert.equal(resolveStartingHp('Necron', true, ''), 1_400_000_000, 'single-floor dungeon HP still resolves');
  });
  // 43. Final Destination's set bonus has to reach the DPS hit rate (the
  // Optimizer ignored its +20 Attack Speed). selectBaseStats grants it against Ender mobs only, so
  // every DPS path must read the stat through that rather than off the raw sources.baseStats block.
  await check("Final Destination's +20 Attack Speed reaches the DPS hit rate", () => {
    const { computeDpsBreakdown, simulateHitByHit, selectBaseStats, computeMeleeHitsPerSecond } = finalDamage;
    const stats = { damage: 100, strength: 0, crit_damage: 0, crit_chance: 100, bonus_attack_speed: 0 };
    const sources = {
      baseStats: stats,
      dungeonizedBaseStats: stats,
      masterDungeonizedBaseStats: stats,
      mythologicalBaseStats: stats,
      mythologicalDungeonizedBaseStats: stats,
      mythologicalMasterDungeonizedBaseStats: stats,
      additiveNonConditional: [],
      additiveConditional: [],
      multiplicative: [],
      hasFinalDestinationFullSet: true,
      bestiaryMaxedMobs: null,
    };
    const ender = { name: 'Voidgloom Seraph', types: ['Ender'] };
    const undead = { name: 'Revenant Horror', types: ['Undead'] };

    assert.equal(selectBaseStats(sources, false, false, ender).bonus_attack_speed, 20, 'the set grants +20 vs Ender');
    assert.equal(selectBaseStats(sources, false, false, undead).bonus_attack_speed, 0, 'and nothing vs anything else');

    // 0 Attack Speed is 0.5s per hit; +20 crosses two breakpoints to 0.4s, i.e. 2/s -> 2.5/s.
    assert.equal(computeMeleeHitsPerSecond(20, {}), 2.5);
    assert.equal(computeDpsBreakdown(sources, ender, {}).meleeHitsPerSecond, 2.5, 'Ender target: the boosted rate');
    assert.equal(computeDpsBreakdown(sources, undead, {}).meleeHitsPerSecond, 2, 'non-Ender target: the bare rate');
    assert.equal(simulateHitByHit(sources, ender, {}, null, 100).meleeHitsPerSecond, 2.5, 'the fight simulation reads it too');
  });
  // 44. Accessory Bag slots (lib/accessorySlots.js): a new accessory needs
  // a slot, so when none is free its price carries the cheapest slot on the market. Accessory Size
  // (~1.3M/slot) undercuts Jacobus (5M/slot at the top band) until it is maxed.
  await check('A new accessory pays for its bag slot only when none is free', async () => {
    const { readSlotState, slotCostForNewAccessory, nextSlotPurchase, jacobusPurchaseCost } =
      await server.ssrLoadModule('/src/lib/accessorySlots.js');

    // Jacobus's own table: 100k, 250k, 500k, 1M, then +500k a purchase to 10M at the 22nd.
    const jacobusTable = [100, 250, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5500, 6000, 6500, 7000, 7500, 8000, 8500, 9000, 9500];
    jacobusTable.forEach((k, i) => assert.equal(jacobusPurchaseCost(i + 1), k * 1000, `purchase ${i + 1}`));
    assert.equal(jacobusPurchaseCost(22), 10_000_000);
    assert.equal(jacobusPurchaseCost(99), 10_000_000);
    assert.equal(jacobusPurchaseCost(100), null, '99 purchases is the cap');
    let jacobusTotal = 0;
    for (let n = 1; n <= 99; n++) jacobusTotal += jacobusPurchaseCost(n);
    assert.equal(jacobusTotal, 875_350_000, 'all 99 cost 875.35M');

    // 18 base + 42 (collection tier 8) + 16 free + 70 (35 Jacobus) + 10 (Accessory Size) = 156.
    const loadout = (owned) => ({
      accessory: { modifiers: { ownedAccessories: owned, bagUpgradesPurchased: 35, redstoneCollection: 245_887 } },
    });
    const maxed = { accessory_size: 10 };
    const full = readSlotState(loadout(new Array(156).fill({ id: 'X' })), maxed);
    assert.equal(full.total, 156);
    assert.equal(full.used, 156);
    assert.equal(full.free, 0);

    const roomy = readSlotState(loadout(new Array(149).fill({ id: 'X' })), maxed);
    assert.equal(roomy.free, 7);
    assert.equal(slotCostForNewAccessory(roomy, {}).coins, 0, 'free slots cost nothing');

    // Bag full, Accessory Size maxed -> the next slot is a Jacobus purchase, halved across its 2 slots.
    assert.equal(slotCostForNewAccessory(full, {}).coins, 5_000_000);

    // Accessory Size not maxed -> its next level is cheaper, so that is what gets charged.
    const ladder = { costs: { attributeCostsByLevel: { accessory_size: [275_000, 825_000, 1_650_000, 2_475_000, 3_575_000, 4_675_000, 6_050_000, 7_700_000, 9_900_000, 13_200_000] } } };
    const lowSize = readSlotState(loadout(new Array(149).fill({ id: 'X' })), { accessory_size: 3 });
    assert.equal(lowSize.total, 149, '3 levels instead of 10 is 7 fewer slots');
    assert.equal(lowSize.free, 0);
    const charged = slotCostForNewAccessory(lowSize, ladder);
    assert.equal(charged.coins, 825_000, 'level 4 costs the gap between rungs 3 and 4');
    assert.match(charged.note, /Accessory Size 4/, 'and the note names where the slot comes from');
    assert.equal(nextSlotPurchase(lowSize, ladder).source, 'Accessory Size 4', 'cheaper than Jacobus, so it wins');

    // No import on file: no bag data, so nothing is charged and nothing is claimed.
    const noImport = readSlotState({ accessory: { modifiers: {} } }, maxed);
    assert.equal(noImport, null);
    // An import made before the Worker sent the bag fields: absent is not zero, or a maxed account
    // would compute a 44-slot bag, read as full, and pay for a slot on every accessory.
    const staleImport = readSlotState({ accessory: { modifiers: { ownedAccessories: new Array(146).fill({ id: 'X' }) } } }, maxed);
    assert.equal(staleImport, null, 'missing bag fields keep slots out of the pricing');
    assert.deepEqual(slotCostForNewAccessory(null, ladder), { coins: 0, free: true, note: null });

    // The bag's real slot count from an import beats the estimate, and later Accessory Size levels
    // still add to it.
    const { mapHypixelImportToLoadout } = await server.ssrLoadModule('/src/lib/hypixelImport.js');
    const importBag = async (bagSlots) => (await mapHypixelImportToLoadout(
      { accessory: { owned: new Array(160).fill({ id: 'X' }), bagUpgradesPurchased: 38, redstoneCollection: 250_000, bagSlots }, attributeLevels: { accessory_size: 4 } },
      EMPTY_ITEM_DATA,
    )).loadout;
    const real = await importBag(165);
    assert.deepEqual([readSlotState(real, { accessory_size: 4 }).total, readSlotState(real, { accessory_size: 4 }).free], [165, 5]);
    assert.equal(readSlotState(real, maxed).total, 171, '6 more Accessory Size levels');
    assert.equal(readSlotState(await importBag(null), { accessory_size: 4 }).total, 162, 'an unreadable bag falls back to the estimate');
  });

  // 45. A gear swap carries the normal enchants the new item can take, not just the ultimate.
  // BuildContext's selectItem resets the slot, so every carried modifier needs both a ranked
  // value and an explicit apply step; a candidate evaluated stripped of the enchants the worn
  // piece has is ranked against a weaker copy of itself, and the swap-in then really does drop
  // them. Same category rule as the ultimate: melee enchants never ride onto a bow.
  await check('A weapon swap carries normal enchants the candidate accepts', () => {
    const { carriedHexEnchantments } = optimizerModule;
    const sword = { category: 'SWORD' };
    const bow = { category: 'BOW' };
    // itemData.enchants is itself the meta object getCategoryEnchantIds reads, so the per-category
    // lists sit one level further in: itemData.enchants.enchants[CATEGORY].
    const enchantData = {
      enchants: {
        enchants: {
          SWORD: ['sharpness', 'critical', 'ender_slayer'],
          BOW: ['power', 'ender_slayer'],
        },
      },
    };
    const worn = {
      hexEnchantments: [
        { id: 'sharpness', level: 7, maxLevel: 7 },
        { id: 'critical', level: 7, maxLevel: 7 },
        { id: 'power', level: 7, maxLevel: 7 },
        { id: 'ender_slayer', level: 7, maxLevel: 7 },
      ],
    };

    const ontoSword = carriedHexEnchantments(worn, sword, enchantData).map((e) => e.id);
    assert.ok(ontoSword.includes('sharpness'), 'a melee enchant rides onto another melee weapon');
    assert.ok(ontoSword.includes('ender_slayer'), 'and so does one both families share');
    assert.ok(!ontoSword.includes('power'), 'a Bow-only enchant does not');

    const ontoBow = carriedHexEnchantments(worn, bow, enchantData).map((e) => e.id);
    assert.ok(!ontoBow.includes('sharpness') && !ontoBow.includes('critical'), 'melee enchants never reach a bow');
    assert.ok(ontoBow.includes('power'), 'the Bow enchant does');

    // Levels ride along untouched - a carried enchant is the same enchant, not a re-rolled one.
    assert.deepEqual(
      carriedHexEnchantments(worn, sword, enchantData).find((e) => e.id === 'sharpness'),
      { id: 'sharpness', level: 7, maxLevel: 7 },
    );
    // Nothing applied, nothing carried.
    assert.deepEqual(carriedHexEnchantments({ hexEnchantments: [] }, sword, enchantData), []);
    assert.deepEqual(carriedHexEnchantments(undefined, sword, enchantData), []);
  });

  // 46. The five Catacombs classes (lib/dungeonClass.js). Stats are pinned at levels 0, 25 and 50,
  // and every one of them is gated on the Dungeon toggle: the classes exist only inside Catacombs,
  // so with it off a class grants nothing and every non-dungeon number is untouched.
  await check('Dungeon classes grant their real stats, and only inside a dungeon', () => {
    const { dungeonClassStats, lustForBloodCap, MAX_DUNGEON_CLASS_LEVEL, DEFAULT_DUNGEON_CLASS } = dungeonClass;
    const at = (id, level) => dungeonClassStats(id, level, true);

    // Mage: +500/+10 at level 0, +5 Intelligence per level and +1 Ability Damage per 5 levels.
    assert.equal(at('mage', 0).intelligence, 500);
    assert.equal(at('mage', 0).ability_damage, 10);
    assert.equal(at('mage', 50).intelligence, 750);
    assert.equal(at('mage', 50).ability_damage, 20);
    assert.equal(at('mage', 25).intelligence, 625);
    assert.equal(at('mage', 25).ability_damage, 15);
    // Mage grants no multiplier at all - its whole contribution is two flat stats.
    assert.equal(at('mage', 50).meleeMultiplier, 1);
    assert.equal(at('mage', 50).arrowMultiplier, 1);

    // Archer: arrows x3.0 -> x3.8, melee a flat x0.75 at every level, bonus arrow 50% -> 100%.
    assert.equal(at('archer', 0).arrowMultiplier, 3);
    assert.equal(Number(at('archer', 50).arrowMultiplier.toFixed(2)), 3.8);
    assert.equal(at('archer', 0).meleeMultiplier, 0.75);
    assert.equal(at('archer', 50).meleeMultiplier, 0.75, 'the melee penalty does not scale');
    assert.equal(at('archer', 0).bonusArrowChance, 0.5);
    assert.equal(Number(at('archer', 50).bonusArrowChance.toFixed(2)), 1);
    assert.ok(at('archer', 50).bonusArrowChance <= 1, 'bonus arrow chance never exceeds one extra arrow');

    // Berserker: melee x1.8 -> x2.175, opening hit x1.4 -> x1.775.
    assert.equal(Number(at('berserk', 0).meleeMultiplier.toFixed(3)), 1.8);
    assert.equal(Number(at('berserk', 50).meleeMultiplier.toFixed(3)), 2.175);
    assert.equal(Number(at('berserk', 0).firstHitMultiplier.toFixed(3)), 1.4);
    assert.equal(Number(at('berserk', 50).firstHitMultiplier.toFixed(3)), 1.775);

    // Lust for Blood: 30% per kill at level 0, +3% per level, melee 5x and ranged 1x, both clamped
    // at a cap that grows +70 every 5 levels. Melee is over the cap from level 0 on; ranged never
    // reaches it, which is what makes the two scale so differently.
    assert.equal(lustForBloodCap(0), 250);
    assert.equal(lustForBloodCap(4), 250, 'the cap steps every 5 levels, not every level');
    assert.equal(lustForBloodCap(5), 320);
    assert.equal(lustForBloodCap(50), 950);
    assert.equal(at('berserk', 0).lustForBloodMeleePercent, 150, '30 x 5, under the 250 cap');
    assert.equal(at('berserk', 0).lustForBloodRangedPercent, 30, '30 x 1');
    assert.equal(at('berserk', 50).lustForBloodMeleePercent, 900, '180 x 5, under the 950 cap');
    assert.equal(at('berserk', 50).lustForBloodRangedPercent, 180, '180 x 1');
    // A level whose melee value would exceed the cap is clamped to it rather than running past.
    const capped = at('berserk', 30);
    assert.equal(capped.lustForBloodMeleePercent, Math.min(lustForBloodCap(30), (30 + 3 * 30) * 5));

    // Healer/Tank grants nothing, which is also why it is the safe default for a build that has
    // never picked a class.
    assert.deepEqual(at('healer_tank', 50), at('healer_tank', 0));
    assert.equal(at('healer_tank', 50).meleeMultiplier, 1);
    assert.equal(at('healer_tank', 50).intelligence, 0);
    assert.equal(DEFAULT_DUNGEON_CLASS, 'healer_tank');

    // The Dungeon gate: outside a dungeon every class is inert, whatever its level.
    for (const id of ['mage', 'archer', 'berserk', 'healer_tank']) {
      assert.deepEqual(
        dungeonClassStats(id, MAX_DUNGEON_CLASS_LEVEL, false),
        dungeonClassStats('healer_tank', 0, true),
        `${id} grants nothing with the Dungeon toggle off`,
      );
    }
    // An unrecognised id is inert too, so a stale stored value can never inflate a number.
    assert.deepEqual(dungeonClassStats('paladin', 50, true), dungeonClassStats('healer_tank', 0, true));
    // Levels clamp rather than extrapolating past the real ceiling.
    assert.deepEqual(at('mage', 999), at('mage', MAX_DUNGEON_CLASS_LEVEL));
    assert.deepEqual(at('mage', -5), at('mage', 0));
  });

  // 47. The class stats reach the damage pipeline. Two halves that have to hold together: a class
  // flat stat rides on selectBaseStats' post-selection layer, where the Catacombs Boost can't scale
  // it, and Berserker's opening-hit multiplier is gated by the same excludeFirstHitOnly flag the
  // additive loop already honours - the multiplicative loop did not check it before classes existed.
  await check('Class stats reach Final Damage, and the opening-hit one is gated', () => {
    const { selectBaseStats, computeFinalDamage } = finalDamage;
    const { dungeonClassStats } = dungeonClass;
    const mob = { name: 'Test Dummy', types: [] };
    const baseStats = { damage: 100, strength: 100, crit_damage: 0, intelligence: 50, ability_damage: 0 };
    const sourcesWith = (classStats, multiplicative = []) => ({
      baseStats,
      dungeonizedBaseStats: baseStats,
      masterDungeonizedBaseStats: baseStats,
      mythologicalBaseStats: baseStats,
      mythologicalDungeonizedBaseStats: baseStats,
      mythologicalMasterDungeonizedBaseStats: baseStats,
      additiveNonConditional: [],
      additiveConditional: [],
      weaponBonusNonConditional: [],
      weaponBonusConditional: [],
      multiplicative,
      abilityMultiplicative: [],
      dungeonClassStats: classStats,
    });

    // Mage's Intelligence lands on top of the selected block, whichever block that is.
    const mageStats = dungeonClassStats('mage', 50, true);
    const mageSources = sourcesWith(mageStats);
    assert.equal(selectBaseStats(mageSources, true, false, mob).intelligence, 50 + 750);
    assert.equal(selectBaseStats(mageSources, true, false, mob).ability_damage, 20);
    // A class that grants no flat stat leaves the block exactly as it was.
    const bareSources = sourcesWith(dungeonClassStats('healer_tank', 50, true));
    assert.equal(selectBaseStats(bareSources, true, false, mob).intelligence, 50);

    // Berserker's opening-hit multiplier applies to the headline hit and is dropped from a steady
    // one, so a fight's later hits never carry it.
    const berserk = dungeonClassStats('berserk', 0, true);
    const firstHitEntry = { id: 'dungeon-class-first-hit', label: 'First Hit', value: berserk.firstHitMultiplier, firstHitOnly: true };
    const meleeEntry = { id: 'dungeon-class-weapon', label: 'Melee', value: berserk.meleeMultiplier };
    const withBoth = sourcesWith(berserk, [meleeEntry, firstHitEntry]);
    const opening = computeFinalDamage(withBoth, mob, true, false, false);
    const steady = computeFinalDamage(withBoth, mob, true, false, true);
    assert.equal(Number(opening.multiplicativeMultiplier.toFixed(4)), Number((1.8 * 1.4).toFixed(4)));
    assert.equal(Number(steady.multiplicativeMultiplier.toFixed(4)), 1.8, 'the steady hit keeps the melee multiplier and drops the opening one');
    assert.ok(opening.finalDamage > steady.finalDamage, 'the opening hit really is the bigger number');

    // An ordinary multiplicative entry carries no firstHitOnly flag, so the new gate leaves every
    // pre-existing source untouched on both kinds of hit.
    const plain = sourcesWith(dungeonClassStats('healer_tank', 0, true), [{ id: 'skyblock-level', label: 'Skyblock Level', value: 1.05 }]);
    assert.equal(computeFinalDamage(plain, mob, true, false, false).multiplicativeMultiplier, 1.05);
    assert.equal(computeFinalDamage(plain, mob, true, false, true).multiplicativeMultiplier, 1.05);
  });

  // 48. The DPS graph runs a whole fight, and Lust for Blood BUILDS across it. Melee gains 5x the
  // per-stack scaling and ranged 1x against the same cap, which is the entire reason the two scale
  // so differently: melee is capped by hit 2, ranged climbs for most of a fight.
  await check('Lust for Blood ramps per hit and the fight runs to 0% HP', () => {
    const { simulateHitByHit, MAX_SIMULATED_HITS } = finalDamage;
    const { dungeonClassStats } = dungeonClass;
    const mob = { name: 'Dummy', types: [] };
    const baseStats = { damage: 100, strength: 100, crit_damage: 0, crit_chance: 0, intelligence: 0, ability_damage: 0, bonus_attack_speed: 0 };
    const sourcesFor = (classStats) => ({
      baseStats,
      dungeonizedBaseStats: baseStats,
      masterDungeonizedBaseStats: baseStats,
      mythologicalBaseStats: baseStats,
      mythologicalDungeonizedBaseStats: baseStats,
      mythologicalMasterDungeonizedBaseStats: baseStats,
      additiveNonConditional: [],
      additiveConditional: [],
      weaponBonusNonConditional: [],
      weaponBonusConditional: [],
      multiplicative: [],
      abilityMultiplicative: [],
      dungeonClassStats: classStats,
    });
    const run = (category, classId, hp) =>
      simulateHitByHit(
        sourcesFor(dungeonClassStats(classId, 0, true)),
        mob,
        { weapon: { item: { category }, modifiers: {} } },
        hp,
        100,
        true,
        false,
        MAX_SIMULATED_HITS,
      );

    // Melee: 30 x 5 = 150% on hit 1, 300% on hit 2 clamped to the 250% cap, flat from there. The
    // damage ratio between the two is the additive multiplier's, (1 + 250/100) / (1 + 150/100).
    const melee = run('SWORD', 'berserk', 2_000_000).hits.map((h) => h.meleeDamage);
    assert.ok(melee[1] > melee[0], 'hit 2 gains another stack');
    assert.equal(Number((melee[1] / melee[0]).toFixed(3)), Number((3.5 / 2.5).toFixed(3)));
    assert.equal(melee[2], melee[1], 'hit 3 is already capped');
    assert.equal(melee[9], melee[1], 'and stays there');

    // Ranged: 30% a hit against the same 250% cap, so it climbs until hit 9 instead of hit 2.
    const ranged = run('BOW', 'berserk', 2_000_000).hits.map((h) => h.meleeDamage);
    for (let i = 1; i < 8; i++) assert.ok(ranged[i] > ranged[i - 1], `ranged hit ${i + 1} is still climbing`);
    assert.equal(ranged[9], ranged[8], 'and caps at hit 9');
    assert.ok(ranged[1] / ranged[0] < melee[1] / melee[0], 'ranged climbs slower than melee per hit');

    // Healer/Tank grants no Lust for Blood, so every hit is identical.
    const flat = run('SWORD', 'healer_tank', 2_000_000).hits.map((h) => h.meleeDamage);
    assert.equal(flat[0], flat[5], 'no class bonus means a flat line');

    // The window is the mob's health, not a hit count: a fight that takes more than the old 40-hit
    // cap runs all the way down, and the last recorded hit leaves the mob dead. HP is chosen to die
    // inside MAX_SIMULATED_HITS, which is a runaway guard rather than a window.
    const long = run('SWORD', 'healer_tank', 300_000);
    assert.ok(long.hits.length > 40, `a real fight runs past the old 40-hit window, got ${long.hits.length}`);
    assert.equal(long.hits[0].hpPercent, 100, 'and starts at full HP');
    assert.ok(long.hits[long.hits.length - 1].hpPercent < 1, 'ending with the mob all but dead');
  });

  // 49. The Execute vs Prosecute dilemma. Execute's bonus climbs as the mob's HP drains and
  // Prosecute's falls, so at equal rates they are worth the same over a whole kill - but a window
  // truncated at the fight's first 40 hits sees only the top of the HP bar and hands Prosecute a
  // ~25% edge it does not have. The optimizer ranks on a sampled WHOLE fight for exactly this
  // reason: samples spread across the HP curve cost what 40 hits cost and land within ~1% of
  // walking every hit.
  await check('A sampled whole fight prices Execute and Prosecute evenly', () => {
    const { simulateHitByHit } = finalDamage;
    const mob = { name: 'Dummy', types: [] };
    const baseStats = { damage: 100, strength: 100, crit_damage: 0, crit_chance: 0, intelligence: 0, ability_damage: 0, bonus_attack_speed: 0 };
    const sourcesFor = (type) => ({
      baseStats,
      dungeonizedBaseStats: baseStats,
      masterDungeonizedBaseStats: baseStats,
      mythologicalBaseStats: baseStats,
      mythologicalDungeonizedBaseStats: baseStats,
      mythologicalMasterDungeonizedBaseStats: baseStats,
      additiveNonConditional: [],
      additiveConditional: [],
      weaponBonusNonConditional: [],
      weaponBonusConditional: [],
      multiplicative: [],
      abilityMultiplicative: [],
      dungeonClassStats: null,
      executeProsecuteRate: { id: type, label: type, source: 'Weapon', type, ratePerLevel: 0.25 },
    });
    const HP = 3_000_000;
    const fightAverage = (type, hitCount, samples) => {
      const sim = simulateHitByHit(
        sourcesFor(type),
        mob,
        { weapon: { item: { category: 'SWORD' }, modifiers: {} } },
        HP,
        100,
        true,
        false,
        hitCount,
        samples,
      );
      return sim.averageDps;
    };

    // Truncated: Prosecute wins by a wide margin purely because the window never leaves full HP.
    const truncatedRatio = fightAverage('execute', 40, null) / fightAverage('prosecute', 40, null);
    assert.ok(truncatedRatio < 0.85, `a 40-hit window should skew hard to Prosecute, got ${truncatedRatio}`);

    // Whole fight, walked hit by hit: the two are worth the same.
    const exactRatio = fightAverage('execute', 40_000, null) / fightAverage('prosecute', 40_000, null);
    assert.ok(Math.abs(exactRatio - 1) < 0.01, `over a whole kill the two should tie, got ${exactRatio}`);

    // Sampled, which is what the optimizer runs: the same answer for the cost of the truncated one.
    const sampledRatio = fightAverage('execute', finalDamage.MAX_SIMULATED_HITS, 40) / fightAverage('prosecute', finalDamage.MAX_SIMULATED_HITS, 40);
    assert.ok(Math.abs(sampledRatio - exactRatio) < 0.03, `sampling should track the exact fight, got ${sampledRatio} vs ${exactRatio}`);

    // And a sampled run really does cover the whole fight, not just its budget in hits.
    const sampled = simulateHitByHit(
      sourcesFor('execute'),
      mob,
      { weapon: { item: { category: 'SWORD' }, modifiers: {} } },
      HP,
      100,
      true,
      false,
      finalDamage.MAX_SIMULATED_HITS,
      40,
    );
    assert.ok(sampled.hits.length <= 40, 'the budget bounds the work');
    assert.ok(sampled.hits.reduce((sum, h) => sum + h.weight, 0) > 1000, 'while standing in for the whole fight');
    // An unsampled run weights every hit at 1, so nothing above changes the graph's own numbers.
    const plain = simulateHitByHit(sourcesFor('execute'), mob, { weapon: { item: { category: 'SWORD' }, modifiers: {} } }, HP, 100, true, false, 40);
    assert.ok(plain.hits.every((h) => h.weight === 1), 'the graph walks real hits, one for one');
  });

  // 49b. More damage always averages more DPS. Counting the killing hit whole made the average fall
  // each time a kill got a hit shorter, so the Optimizer read one more star as a loss and hid every
  // star row (kiab27: Fiery Crimson at 2/1/1 stars against Voidgloom, 2026-12-18).
  await check('A stronger hit always raises the fight average', () => {
    const { simulateHitByHit, MAX_SIMULATED_HITS } = finalDamage;
    const mob = { name: 'Dummy', types: [] };
    const sourcesFor = (type, damage, extra = {}) => {
      const baseStats = { damage, strength: 100, crit_damage: 0, crit_chance: 0, intelligence: 0, ability_damage: 0, bonus_attack_speed: 40 };
      return {
        baseStats,
        dungeonizedBaseStats: baseStats,
        masterDungeonizedBaseStats: baseStats,
        mythologicalBaseStats: baseStats,
        mythologicalDungeonizedBaseStats: baseStats,
        mythologicalMasterDungeonizedBaseStats: baseStats,
        additiveNonConditional: [],
        additiveConditional: [],
        weaponBonusNonConditional: [],
        weaponBonusConditional: [],
        multiplicative: [],
        abilityMultiplicative: [],
        dungeonClassStats: null,
        executeProsecuteRate: { id: type, label: type, source: 'Weapon', type, ratePerLevel: 1 },
        ...extra,
      };
    };
    const sword = { weapon: { item: { category: 'SWORD' }, modifiers: {} } };
    const average = (sources, hp, samples) => simulateHitByHit(sources, mob, sword, hp, 100, false, false, MAX_SIMULATED_HITS, samples).averageDps;
    for (const type of ['execute', 'prosecute']) {
      for (const hp of [300_000, 1_500_000, 5_000_000, 40_000_000]) {
        for (const samples of [null, 40]) {
          let last = 0;
          for (let step = 0; step <= 60; step++) {
            const dps = average(sourcesFor(type, 10_000 * 1.0015 ** step), hp, samples);
            assert.ok(dps > last, `${type}, ${hp} HP, ${samples ?? 'every hit'}: step ${step} fell from ${last} to ${dps}`);
            last = dps;
          }
        }
      }
    }

    // First Strike lands once however long the fight is, not once per sampled stride.
    const firstStrike = { additiveNonConditional: [{ id: 'weapon-first_strike', label: 'First Strike', source: 'Weapon', value: 300, firstHitOnly: true }] };
    const gain = (samples) => average(sourcesFor('execute', 10_000, firstStrike), 40_000_000, samples) / average(sourcesFor('execute', 10_000), 40_000_000, samples) - 1;
    assert.ok(gain(null) > 0 && Math.abs(gain(40) / gain(null) - 1) < 0.25, `First Strike is worth ${gain(null)} over the fight, got ${gain(40)} sampled`);
  });

  // 50. No em-dashes or en-dashes in source. User direction, and a rule nobody can hold in their
  // head across 140 files - so the harness holds it instead. Plain hyphens only.
  await check('No em-dashes or en-dashes in source', () => {
    const roots = ['src', 'functions', 'scripts', '../worker/src', '../worker/scripts'];
    const exts = new Set(['.js', '.jsx', '.mjs', '.css', '.json', '.html']);
    const offenders = [];
    const walk = (dir) => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return; // a root that does not exist here is not a failure
      }
      for (const entry of entries) {
        const full = `${dir}/${entry.name}`;
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules' && entry.name !== 'dist') walk(full);
          continue;
        }
        if (!exts.has(extname(entry.name))) continue;
        // This file is the one place the forbidden characters must appear, to look for them.
        if (entry.name === 'verify-dungeon-and-enchant-behavior.mjs') continue;
        const lines = readFileSync(full, 'utf8').split('\n');
        lines.forEach((line, i) => {
          // The character, and the HTML entities that render as it - &mdash; slipped past the
          // first sweep because it is plain ASCII in source but an em-dash on screen.
          if (/[\u2014\u2013]|&mdash;|&ndash;|&#8212;|&#8211;/.test(line)) offenders.push(`${full}:${i + 1}`);
        });
      }
    };
    for (const root of roots) walk(root);
    assert.deepEqual(offenders, [], `use a plain hyphen instead:\n  ${offenders.slice(0, 10).join('\n  ')}`);
  });

  // 50b. Titan Killer: +rate% for every full 100 of the target's listed Defense (before Last Breath
  // and Lethality), up to its cap, parsed from the real enchant text. It was parsed but never applied.
  await check("Titan Killer scales with the target's Defense up to its cap", async () => {
    const damageSources = await server.ssrLoadModule('/src/lib/damageSources.js');
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const lore = (level, rate, cap) => ['§8Combinable in Anvil', '', `§9Titan Killer ${level === 1 ? 'I' : 'VII'}`, `§7Increases damage dealt by §a${rate}%`, '§7for every 100 defense your', `§7target has up to §a${cap}%§7.`];
    const itemData = { ...EMPTY_ITEM_DATA, enchants: { levelData: { titan_killer: [{ level: 1, lore: lore(1, 2, 6) }, { level: 7, lore: lore(7, 20, 80) }] } } };
    const sourcesAt = async (level) => {
      const loadout = { weapon: { item: { id: 'TEST_SWORD', name: 'Test Sword', tier: 'LEGENDARY', category: 'SWORD', lore: ['§7Damage: §c+100'] }, modifiers: { ...defaults.emptyModifiers(), hexEnchantments: [{ id: 'titan_killer', level, maxLevel: 7 }] } } };
      return damageSources.collectDamageSources(loadout, itemData, { attributes: {} });
    };
    const vii = await sourcesAt(7);
    const i = await sourcesAt(1);
    assert.deepEqual([vii.titanKiller.ratePerLevel, vii.titanKiller.cap], [20, 80]);
    const mob = (name) => ({ name, types: [] });
    assert.equal(finalDamage.titanKillerPercent(vii, mob('Lost Adventurer'), false), 20, '100 Defense is one full 100');
    assert.equal(finalDamage.titanKillerPercent(vii, mob('Necron'), true), 80, 'Master Necron 2,100 caps at 80%');
    assert.equal(finalDamage.titanKillerPercent(vii, mob('Necron'), false), 0, 'Normal Necron has no Defense');
    assert.equal(finalDamage.titanKillerPercent(i, mob('Angry Archaeologist'), false), 6, 'level I caps at 6%');
    assert.equal(finalDamage.titanKillerPercent(vii, mob('Zombie'), false), 0);
    // Counted in the additive bucket of the real hit, and unaffected by Defense-shredding debuffs.
    const withDebuffs = { ...vii, debuffs: { lastBreath: 5, lethality: 4 } };
    const hit = finalDamage.computeFinalDamage(withDebuffs, mob('Lost Adventurer'), false, false);
    assert.ok(hit.appliedIds.has(vii.titanKiller.id));
    const without = finalDamage.computeFinalDamage({ ...withDebuffs, titanKiller: undefined }, mob('Lost Adventurer'), false, false);
    assert.ok(Math.abs(hit.additivePercent - without.additivePercent - 20) < 1e-9, '+20% additive against Lost Adventurer');
    assert.equal(vii.situational.some((e) => /titan/i.test(e.label)), false, 'no longer parked as situational');
  });

  // 50c. Reaper Armor's Enrage, ticked in MISC: +100 Damage and +100 Strength, only while the
  // Reaper chestplate, leggings and boots are all worn.
  await check('Reaper Armor Ability needs the 3-piece set and adds 100 Damage and Strength', async () => {
    const damageSources = await server.ssrLoadModule('/src/lib/damageSources.js');
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const piece = (id, category) => ({ item: { id, name: id, tier: 'LEGENDARY', category, lore: [] }, modifiers: defaults.emptyModifiers() });
    const reaper = { chestplate: piece('REAPER_CHESTPLATE', 'CHESTPLATE'), leggings: piece('REAPER_LEGGINGS', 'LEGGINGS'), boots: piece('REAPER_BOOTS', 'BOOTS') };
    const stats = async (loadout, reaperEnrage) =>
      (await damageSources.collectDamageSources(loadout, EMPTY_ITEM_DATA, { attributes: {}, buffs: { reaperEnrage } })).baseStats;
    const off = await stats(reaper, false);
    const on = await stats(reaper, true);
    assert.equal(on.damage - off.damage, 100);
    assert.equal(on.strength - off.strength, 100);
    const twoPieces = { chestplate: reaper.chestplate, leggings: reaper.leggings };
    assert.deepEqual(await stats(twoPieces, true), await stats(twoPieces, false), 'no effect without all three pieces');
  });

  // 50d. The Damage page's Final Damage calculation shows computeFinalDamage's own factors, so
  // multiplying them back out must land on the displayed number exactly.
  await check('Final Damage calculation steps reproduce the Final Damage', () => {
    const stats = { damage: 335, strength: 2038.5, crit_damage: 1971.6 };
    const base = {
      baseStats: stats, dungeonizedBaseStats: stats, masterDungeonizedBaseStats: stats,
      additiveNonConditional: [{ id: 'a', value: 1084 }], additiveConditional: [],
      weaponBonusNonConditional: [{ id: 'w', value: 300 }], weaponBonusConditional: [],
      multiplicative: [{ id: 'm', value: 1.2075 }], abilityMultiplicative: [],
      debuffs: { iceSpray: true, lastBreath: 5, lethality: 4 },
    };
    for (const [name, master] of [['Zombie', false], ['Zombie Grunt', false], ['Necron', true]]) {
      for (const sources of [base, { ...base, multiplicative: [...base.multiplicative, { id: 'fabled', value: 1.15 }] }]) {
        const fd = finalDamage.computeFinalDamage(sources, { name, types: [] }, true, master);
        const steps =
          ((5 + fd.damageStat) * (1 + fd.strength / 100) * fd.additiveMultiplier * fd.weaponBonusMultiplier * fd.multiplicativeMultiplier + fd.bonusModifiers) *
          (1 + fd.critDamagePercent / 100) * (1 - fd.damageReductionPercent / 100) * fd.mobDefenseMultiplier * fd.debuffMultiplier;
        assert.equal(Math.floor(steps), fd.finalDamage, name);
      }
    }
  });

  // 50e. The same for Ability, Beam and Bow DPS: the factors the page shows multiply back out to
  // the number it headlines.
  await check('Ability, Beam and Bow calculation steps reproduce their numbers', () => {
    const stats = { damage: 335, strength: 2000, crit_damage: 1000, crit_chance: 130, intelligence: 2500, ability_damage: 45, bonus_attack_speed: 70 };
    const sources = {
      baseStats: stats, dungeonizedBaseStats: stats, masterDungeonizedBaseStats: stats,
      mythologicalBaseStats: stats, mythologicalDungeonizedBaseStats: stats, mythologicalMasterDungeonizedBaseStats: stats,
      additiveNonConditional: [{ id: 'a', value: 200, abilityEligible: true }], additiveConditional: [],
      weaponBonusNonConditional: [], weaponBonusConditional: [],
      multiplicative: [{ id: 'm', value: 1.2 }], abilityMultiplicative: [{ id: 'i', value: 1.25 }],
      abilityBaseDamageBoost: { withoutMaster: 50, withMaster: 60 },
      overloadBonusPercent: 10, dungeonClassStats: { bonusArrowChance: 0.2 }, isGriffinPet: true,
      debuffs: { iceSpray: true, lastBreath: 5 },
    };
    for (const mob of [{ name: 'Necron', types: [] }, { name: 'Zombie', types: ['Undead'] }, { name: 'Minos Champion', types: ['Mythological'] }]) {
      const ad = finalDamage.computeAbilityDamage(sources, mob, { weapon: { item: { id: 'HYPERION' } } }, true, true);
      const adSteps =
        ad.baseDamage * ad.catacombsBoostMultiplier * (1 + (ad.intelligence / 100) * ad.scaling) * (1 + ad.abilityDamageStat / 100) *
        ad.additiveMultiplier * ad.multiplicativeMultiplier * (1 - ad.damageReductionPercent / 100) *
        (1 - ad.magicResistancePercent / 100) * ad.mobDefenseMultiplier * ad.debuffMultiplier;
      assert.equal(Math.floor(adSteps), ad.finalDamage, `ability vs ${mob.name}`);

      const beam = finalDamage.computeMageStaffBeamDamage(sources, mob, 123456, true, true);
      assert.equal(Math.floor(123456 * beam.beamMultiplier), beam.finalDamage, `beam vs ${mob.name}`);

      for (const id of ['TERMINATOR', 'JUJU_SHORTBOW']) {
        for (const level of [0, 5]) {
          const ultimateEnchantment = level ? { id: 'ultimate_reiterate', level } : null;
          const dps = finalDamage.computeDpsBreakdown(sources, mob, { weapon: { item: { id, category: 'BOW' }, modifiers: { ultimateEnchantment } } }, true, true);
          const arrow =
            dps.meleeFinalDamageNonCrit * dps.nonCritChance + dps.meleeFinalDamage * dps.normalCritChance +
            dps.meleeFinalDamage * (1 + sources.overloadBonusPercent / 100) * dps.megaCritChance;
          assert.ok(Math.abs(arrow - dps.expectedArrowDamage) < 1e-6, `arrow ${id} ${level}`);
          const bow = (arrow * dps.volleyArrows + arrow * dps.bonusArrowChance) * dps.bowShotsPerSecond;
          assert.ok(dps.bow > 0 && Math.abs(bow - dps.bow) < 1e-6 * dps.bow, `bow ${id} ${level} vs ${mob.name}: ${bow} ${dps.bow}`);
        }
      }
    }
  });

  // 50f. In Beam mode the fight simulation (the graph) hits with the Beam, Intelligence scaling
  // included, not the plain swing, and Venomous, Thunderlord and Fire Aspect scale off that Beam hit.
  await check('Beam mode simulates Beam hits, and Venomous, Thunderlord and Fire Aspect scale off them', () => {
    const stats = { damage: 335, strength: 2000, crit_damage: 1000, crit_chance: 80, intelligence: 2500, bonus_attack_speed: 70 };
    const sources = {
      baseStats: stats, dungeonizedBaseStats: stats, masterDungeonizedBaseStats: stats,
      additiveNonConditional: [{ id: 'a', value: 200 }], additiveConditional: [],
      weaponBonusNonConditional: [], weaponBonusConditional: [],
      multiplicative: [], abilityMultiplicative: [], debuffs: { iceSpray: true },
      venomousProc: { id: 'v', label: 'Venomous', percent: 10 },
      thunderlordProc: { id: 't', label: 'Thunderlord', percent: 60 },
      fireAspectProc: { id: 'f', label: 'Fire Aspect', percent: 9 },
    };
    const mob = { name: 'Zombie', types: ['Undead'] };
    const loadout = { weapon: { item: { id: 'HYPERION', category: 'SWORD' }, modifiers: {} } };
    const dps = finalDamage.computeDpsBreakdown(sources, mob, loadout, true, false);
    const [swing] = finalDamage.simulateHitByHit(sources, mob, loadout, null, 100, true, false, 1).hits;
    const [beam] = finalDamage.simulateHitByHit(sources, mob, loadout, null, 100, true, false, 1, null, true).hits;
    assert.equal(beam.meleeDamage, dps.beamProc.finalDamage);
    assert.equal(beam.meleeDamage, Math.floor(swing.meleeDamage * (0.3 + 0.0009 * 2500)));
    const venomousOnBeam = finalDamage.computeVenomousProcDamage(sources, mob, dps.beamProc.finalDamage).finalDamage;
    assert.ok(venomousOnBeam > dps.venomousProc.finalDamage, 'the Beam hit is the bigger base');
    assert.equal(dps.venomousBeam, venomousOnBeam);
    // One stack on the opening hit, amortized over the swing interval.
    assert.equal(beam.venomousDamage, venomousOnBeam / dps.meleeHitsPerSecond);
    assert.equal(swing.venomousDamage, dps.venomousProc.finalDamage / dps.meleeHitsPerSecond);
    const beamHit = dps.beamProc.finalDamage;
    assert.equal(dps.thunderlordBeam, Math.floor(beamHit * 0.6) * 0.6);
    assert.equal(dps.fireAspectBeam, Math.floor(beamHit * 0.09) * 1);
    assert.equal(dps.beamTotal, dps.beam + dps.venomousBeam + dps.thunderlordBeam + dps.fireAspectBeam + dps.crimsonSwipe);
    // Each proc fires on its own cadence across the fight; the first that lands carries the Beam's cut.
    const hits = finalDamage.simulateHitByHit(sources, mob, loadout, null, 100, true, false, 20, null, true).hits;
    assert.equal(hits.find((h) => h.thunderlordDamage > 0).thunderlordDamage, Math.floor(beamHit * 0.6));
    assert.equal(hits.find((h) => h.fireAspectDamage > 0).fireAspectDamage, Math.floor(beamHit * 0.09));
  });

  // 50g. Suspicious adds Damage by rarity, 5 at Common to 17 at Divine, not the flat +15 its stone's
  // lore claims: the calculation reads the rarity table, and the stone's tooltip says so.
  await check('Suspicious adds 5 to 17 Damage by rarity, and its stone tooltip says so', async () => {
    const reforges = await server.ssrLoadModule('/src/lib/reforges.js');
    const rarities = ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY', 'MYTHIC', 'DIVINE'];
    const damage = [5, 7, 9, 11, 13, 15, 17];
    const reforge = {
      requiredRarities: rarities,
      reforgeStats: Object.fromEntries(rarities.map((r, i) => [r, { damage: damage[i], crit_chance: 1, crit_damage: 30 }])),
    };
    rarities.forEach((r, i) => assert.equal(reforges.computeReforgeStatBonus('Suspicious', reforge, r).damage, damage[i], r));
    const lore = ['§7Grants the following stats', '', '§9Suspicious Bonus', '§7Adds §c+15 Damage §7to this item\'s', '§7base stats.', '', '§eRight-click'];
    const fixed = reforges.fixReforgeStoneLore('Suspicious', reforge, lore).join('\n');
    assert.ok(fixed.includes('+5/7/9/11/13/15/17 Damage') && fixed.includes('Common to Divine'), fixed);
    assert.ok(!fixed.includes('+15 Damage') && fixed.includes('§eRight-click'), fixed);
    assert.deepEqual(reforges.fixReforgeStoneLore('Fabled', reforge, lore), lore);
  });

  // 50h. Only one member of an accessory family is active, so Magical Power and accessory stats
  // count its best member; dungeon accessories' share is reported apart and counts twice inside a
  // dungeon, for the Accessory Power's stats too.
  await check('Accessory families are exclusive and dungeon accessories count twice in dungeons', async () => {
    const workerFamilies = await server.ssrLoadModule(new URL('../../worker/src/accessoryFamilies.js', import.meta.url).pathname);
    assert.equal(workerFamilies.accessoryFamilyKey('TREASURE_TALISMAN'), 'TREASURE_ARTIFACT');
    assert.equal(workerFamilies.accessoryFamilyKey('MASTER_SKULL_TIER_3'), 'MASTER_SKULL_TIER_7');
    assert.equal(workerFamilies.accessoryFamilyKey('POWDER_OF_ONE'), 'POWDER_OF_THE_PEOPLE');
    assert.equal(workerFamilies.accessoryFamilyKey('HOTSPOT_RING'), 'HOTSPOT_ARTIFACT');
    assert.equal(workerFamilies.accessoryFamilyKey('ABICASE_REZAR'), 'ABICASE');
    const totals = workerFamilies.sumActiveAccessories([
      { id: 'TREASURE_TALISMAN', magicalPower: 8, stats: { strength: 1 }, enrichment: 'strength' },
      { id: 'TREASURE_ARTIFACT', magicalPower: 16, stats: { strength: 3 }, enrichment: 'critical_damage' },
      { id: 'MASTER_SKULL_TIER_6', magicalPower: 16, enrichment: 'strength' },
      { id: 'MASTER_SKULL_TIER_7', magicalPower: 22 },
      { id: 'WITHER_ARTIFACT', magicalPower: 12 },
      { id: 'HOTSPOT_TALISMAN', magicalPower: 3 },
      { id: 'HOTSPOT_RING', magicalPower: 5, enrichment: 'strength' },
      { id: 'HOTSPOT_RING', magicalPower: 5, enrichment: 'strength' },
      { id: 'PARTY_HAT_CRAB', family: 'HAT', magicalPower: 3, enrichment: 'strength' },
      { id: 'SOME_OTHER_HAT', family: 'HAT', magicalPower: 5 },
    ]);
    assert.deepEqual(totals, {
      magicalPower: 16 + 22 + 12 + 5 + 5,
      dungeonMagicalPower: 16 + 22,
      stats: { strength: 3 },
      // The Talisman's and T6's enrichments sit on inactive members; the second Hotspot Ring is a copy.
      enrichments: { critical_damage: 1, strength: 1 },
    });

    const damageSources = await server.ssrLoadModule('/src/lib/damageSources.js');
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const accessory = (dungeonMagicalPower) => ({
      accessory: { item: { id: 'FORTUITOUS' }, modifiers: { ...defaults.emptyAccessoryModifiers(), magicalPower: 1000, dungeonMagicalPower } },
    });
    const powers = await server.ssrLoadModule('/src/lib/accessoryPowers.js');
    const at = (mp) => powers.computeAccessoryTotalStats('FORTUITOUS', mp, defaults.emptyAccessoryModifiers().tuning);
    const r = await damageSources.collectDamageSources(accessory(200), EMPTY_ITEM_DATA, { attributes: {} });
    const plain = await damageSources.collectDamageSources(accessory(0), EMPTY_ITEM_DATA, { attributes: {} });
    for (const key of ['strength', 'crit_damage']) {
      if (!at(1000)[key]) continue;
      assert.equal(r.baseStats[key], plain.baseStats[key], `${key}: no change outside a dungeon`);
      assert.ok(Math.abs(r.dungeonizedBaseStats[key] - plain.dungeonizedBaseStats[key] - (at(1200)[key] - at(1000)[key])) < 1e-9, `${key} in a dungeon`);
      assert.ok(Math.abs(r.masterDungeonizedBaseStats[key] - plain.masterDungeonizedBaseStats[key] - (at(1200)[key] - at(1000)[key])) < 1e-9, `${key} in Master Mode`);
    }

    const optimizer = await server.ssrLoadModule('/src/lib/accessoryOptimizer.js');
    const families = JSON.parse(readFileSync(new URL('../../worker/src/data/accessoryFamilies.json', import.meta.url), 'utf8'));
    const mp = optimizer.MAGICAL_POWER_BY_RARITY;
    const candidates = optimizer.buildAccessoryCandidates(
      [
        { id: 'WITHER_ARTIFACT', tier: 'EPIC', recombobulated: false },
        { id: 'TREASURE_TALISMAN', tier: 'UNCOMMON', recombobulated: false },
      ],
      families,
    );
    const relic = candidates.find((c) => c.id === 'WITHER_RELIC');
    assert.equal(relic.dungeonMpGain, mp[relic.rarity], 'the whole Relic counts twice; the Artifact never did');
    const treasure = candidates.find((c) => c.id === 'TREASURE_ARTIFACT');
    assert.equal(treasure.dungeonMpGain, treasure.mpGain);
    assert.ok(candidates.filter((c) => !families.dungeon_accessory_ids.includes(c.id)).every((c) => c.dungeonMpGain === 0));
  });

  // 50i. An ultimate enchant's level N costs 2^(N-1) tier I books, and a tier-up of the equipped one
  // only buys the books it lacks (user-set). The One has no tier I book and keeps its own prices.
  await check('Ultimate enchants price as doubled tier I books, tier-ups as the books they lack', async () => {
    const pricing = await server.ssrLoadModule('/src/lib/pricing.js');
    const itemPrices = { ENCHANTMENT_ULTIMATE_SWARM_1: 1_000_000, ENCHANTMENT_ULTIMATE_THE_ONE_4: 60_000_000, ENCHANTMENT_ULTIMATE_THE_ONE_5: 150_000_000 };
    [1, 2, 4, 8, 16].forEach((books, i) => assert.equal(pricing.enchantPrice(itemPrices, 'ultimate_swarm', i + 1), books * 1_000_000));
    assert.equal(pricing.enchantPrice(itemPrices, 'ultimate_the_one', 5), 150_000_000);
    const itemData = { costs: { itemPrices } };
    const ultimate = (level, fromLevel) => ({ category: 'Ultimate Enchant', fromLevel, apply: [{ type: 'applyEnchant', slot: 'weapon', id: 'ultimate_swarm', level }] });
    assert.equal(pricing.lookupCandidateCost(ultimate(3, 2), itemData), 2_000_000, 'Swarm II to III is two more Swarm I');
    assert.equal(pricing.lookupCandidateCost(ultimate(5, null), itemData), 16_000_000, 'a fresh Swarm V');
  });

  // 50j. The ultimate search offers, per enchant, the cheapest level that beats the current setup plus
  // the max level, nothing for one that can't beat it, and only the next level of the equipped one.
  // Swarm (+2%/mob per level) and Combo (+1%/kill per level) are flat additive, so the winners are
  // known: Combo II at 10 kills is +20%, and at 6 mobs Swarm II (+24%) is the first level past it.
  await check('Ultimate search offers the cheapest winning level, the max, and the next equipped level', async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const enchantEffects = await server.ssrLoadModule('/src/lib/enchantEffects.js');
    const levels = [1, 2, 3, 4, 5].map((level) => ({ level, lore: [] }));
    const itemData = { ...EMPTY_ITEM_DATA, enchants: { levelData: { ultimate_swarm: levels, ultimate_combo: levels } } };
    const loadout = {
      weapon: {
        item: { id: 'TEST_SWORD', name: 'Test Sword', tier: 'LEGENDARY', category: 'SWORD', lore: ['§7Damage: §c+100', '§7Strength: §c+200'] },
        modifiers: { ...defaults.emptyModifiers(), ultimateEnchantment: { id: 'ultimate_combo', level: 2, maxLevel: 5 } },
      },
    };
    const modeConfig = optimizer.getModeConfig('slayer');
    const mob = { name: 'Zombie', types: ['Undead'] };
    const rowsAt = async (swarmMobs) => {
      const build = { playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [], swarmMobs, comboKills: 10 };
      const { value } = await optimizer.computeModeScore(loadout, itemData, build, modeConfig, mob);
      const rows = await optimizer.evaluateSlotUltimateCandidates(loadout, itemData, build, modeConfig, mob, value, 'weapon', ['ultimate_swarm', 'ultimate_combo']);
      return rows.map((r) => [r.label, r.fromLevel]);
    };
    assert.deepEqual(await rowsAt(6), [['Swarm II', null], ['Swarm V', null], ['Combo III', 2]]);
    assert.deepEqual(await rowsAt(1), [['Combo III', 2]], 'Swarm V at 1 mob (+10%) never beats Combo II');
    assert.equal(enchantEffects.getEnchantCaption('ultimate_wise'), 'wis', 'badge and swap tag skip "Ultimate "');
  });

  // 50k. Beastslayer's Codex is never recombobulated; its next rarity comes from Bestiary Milestones,
  // offered as an unpriced Accessory Upgrade one tier at a time, with the stats that tier adds.
  await check("Beastslayer's Codex offers its next Bestiary rarity, never a Recombobulator", async () => {
    const accessoryOptimizer = await server.ssrLoadModule('/src/lib/accessoryOptimizer.js');
    const families = JSON.parse(readFileSync(new URL('../../worker/src/data/accessoryFamilies.json', import.meta.url), 'utf8'));
    const codexRows = (tier) =>
      accessoryOptimizer.buildAccessoryCandidates([{ id: 'BEASTSLAYERS_CODEX', tier, recombobulated: false }], families).filter((c) => c.id === 'BEASTSLAYERS_CODEX');
    assert.deepEqual(
      codexRows('EPIC').map((c) => [c.kind, c.rarity, c.mpGain, c.statDelta]),
      [['bestiary-upgrade', 'LEGENDARY', 4, { strength: 1, intelligence: 1, crit_damage: 1, ability_damage: 1 }]],
    );
    assert.deepEqual(codexRows('COMMON')[0].statDelta, { strength: 1, intelligence: 1 }, 'Uncommon adds its first Intelligence');
    assert.deepEqual(codexRows('MYTHIC'), [], 'nothing past Mythic');
  });

  // 50l. 0.27.3's damage changes, every number user-confirmed: Sorrow and Mythos/Challenger's tiers,
  // Spider pet, Legion, Shining Scales, enrichments as Tuning Points, SPECIAL accessories without
  // Magical Power, Smoldering I-V free and VI at 40%, no Book of Progression damage, bane coverage.
  await check('0.27.3 damage changes', async () => {
    const damageSources = await server.ssrLoadModule('/src/lib/damageSources.js');
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const accessoryPowers = await server.ssrLoadModule('/src/lib/accessoryPowers.js');
    const accessoryOptimizer = await server.ssrLoadModule('/src/lib/accessoryOptimizer.js');
    const enchantEffects = await server.ssrLoadModule('/src/lib/enchantEffects.js');
    const mobTypes = await server.ssrLoadModule('/src/lib/mobTypes.js');
    const near = (a, b) => Math.abs(a - b) < 1e-9;

    assert.deepEqual([1, 2, 3, 4].map(armorSetBonuses.gravekeeperMultiplier).map((m) => +m.toFixed(2)), [1, 1.1, 1.2, 1.3]);
    assert.deepEqual([1, 2, 3, 8].map(armorSetBonuses.unearthedMultiplier).map((m) => +m.toFixed(2)), [1, 1.1, 1.15, 1.4]);

    const piece = (id, category = 'HELMET', lore = []) => ({ item: { id, name: id, tier: 'LEGENDARY', category, lore }, modifiers: defaults.emptyModifiers() });
    const sets = await damageSources.collectDamageSources(
      {
        helmet: piece('MYTHOS_HELMET'),
        chestplate: piece('MYTHOS_CHESTPLATE', 'CHESTPLATE'),
        necklace: piece('CHALLENGER_NECKLACE', 'NECKLACE'),
        cloak: piece('CHALLENGER_CLOAK', 'CLOAK'),
        belt: piece('CHALLENGER_BELT', 'BELT'),
      },
      EMPTY_ITEM_DATA,
      { attributes: {} },
    );
    const unearthed = sets.multiplicative.filter((e) => e.id.startsWith('unearthed'));
    assert.deepEqual(unearthed.map((e) => [e.label, +e.value.toFixed(2), e.condition]), [
      ['Mythos (2 pieces, Unearthed)', 1.1, 'Mythological'],
      ["Challenger's (3 pieces, Unearthed)", 1.15, 'Mythological'],
    ], 'each set is its own multiplier: 2 Mythos and 3 Challenger\'s is 1.1x and 1.15x');
    const mob = { name: 'Minos Inquisitor', types: ['Mythological'] };
    const applied = finalDamage.computeFinalDamage(sets, mob, false, false, true).appliedIds;
    assert.ok(['unearthed-mythos', 'unearthed-challenger'].every((id) => [...applied].includes(id)), 'both apply to a Mythological mob');
    const sorrow = await damageSources.collectDamageSources(
      Object.fromEntries(armorSlots.ARMOR_SLOTS.map((slot, i) => [slot, piece(armorSetBonuses.SORROW_SET[i], slot.toUpperCase())])),
      EMPTY_ITEM_DATA,
      { attributes: {} },
    );
    const gravekeeper = sorrow.multiplicative.find((e) => e.id === 'sorrow-gravekeeper');
    assert.ok(gravekeeper && near(gravekeeper.value, 1.3) && gravekeeper.condition === 'Ghost');

    const legionAt = async (players) =>
      (await damageSources.collectDamageSources(
        { helmet: { ...piece('TEST_HELMET', 'HELMET', ['§7Strength: §c+100']), modifiers: { ...defaults.emptyModifiers(), ultimateEnchantment: { id: 'ultimate_legion', level: 5, maxLevel: 5 } } } },
        EMPTY_ITEM_DATA,
        { attributes: {}, legionPlayers: players },
      )).baseStats.strength;
    assert.ok(near((await legionAt(10)) / (await legionAt(0)), 1.05), 'Legion V: 0.5% per player');

    assert.equal(petData.SHINING_SCALES_STRENGTH_PER_DIGIT, 15);
    assert.equal(accessoryPowers.computeTotalTuningPoints(1000, 0, 0, 0, 7), 107, 'each enrichment is a flat Tuning Point');
    assert.equal(accessoryOptimizer.MAGICAL_POWER_BY_RARITY.SPECIAL, 0);
    assert.equal(accessoryOptimizer.MAGICAL_POWER_BY_RARITY.VERY_SPECIAL, 0);

    const prices = { ENCHANTMENT_SMOLDERING_5: 41_000_000, ENCHANTMENT_SMOLDERING_6: 60_000_000 };
    assert.equal(pricing.enchantPrice(prices, 'smoldering', 5), 0, 'Smoldering V comes off the Enchanting Table');
    assert.equal(pricing.enchantPrice(prices, 'smoldering', 6), 60_000_000);
    const fiveLore = ['§9Smoldering V', '§7Increases damage dealt to §4♨', '§4Infernal§7 mobs by §a30%§7.'];
    const smoldering = await enchantEffects.fetchEnchantLevels('smoldering', { levelData: { smoldering: [{ level: 5, lore: fiveLore }] } });
    assert.deepEqual(smoldering.at(-1), { level: 6, lore: ['§9Smoldering VI', '§7Increases damage dealt to §4♨', '§4Infernal§7 mobs by §a40%§7.'] });

    const player = await damageSources.collectDamageSources({}, EMPTY_ITEM_DATA, { attributes: {}, playerStats: { skyblockLevel: 500 } });
    assert.ok(!player.multiplicative.some((e) => e.id === 'skyblock-level'), 'Book of Progression damage is gone');

    // Rift Necklace: the catalog lore is 8/8; fewer Timecharms means the user's table, not 8/8 stats.
    const specialWeapons = await server.ssrLoadModule('/src/lib/specialWeapons.js');
    const riftLore = ['§7Health: §c+150', '§7Defense: §a+30', '§7True Defense: §f+4', '§7Strength: §c+25', '§7Intelligence: §b+85', '', '§7Obtained: §c8/8 Timecharms', '', '§d§lMYTHIC NECKLACE'];
    const rift = { id: 'RIFT_NECKLACE_OUTSIDE', name: 'Rift Necklace', tier: 'LEGENDARY', category: 'NECKLACE', lore: riftLore };
    const riftAt = async (charms) => itemStatTotals.computeItemStatTotals(rift, { ...defaults.emptyModifiers(), special: charms }, EMPTY_ITEM_DATA, {});
    const three = await riftAt(3);
    assert.deepEqual([three.strength.nonDungeonStarred, three.intelligence.nonDungeonStarred, three.health.nonDungeonStarred], [5, 30, 40]);
    const unknown = await riftAt(null);
    assert.deepEqual([unknown.strength.nonDungeonStarred, unknown.intelligence.nonDungeonStarred], [25, 85], 'no count reads as the 8/8 catalog item');
    assert.ok(specialWeapons.applySpecialToLore(riftLore, 'RIFT_NECKLACE_OUTSIDE', 3).includes('§7Obtained: §c3/8 Timecharms'));

    // Golden Dragon's Attack Speed is ATTACK_SPEED in NEU-REPO, Griffin's BONUS_ATTACK_SPEED: either is
    // the one stat, on the Pet line and in a Chimera copy.
    const gdLevels = { 1: { statNums: { ATTACK_SPEED: 25, STRENGTH: 25 } }, 100: { statNums: { ATTACK_SPEED: 50, STRENGTH: 50 } } };
    assert.equal(petData.computeAllPetStats(gdLevels, 100).BONUS_ATTACK_SPEED, 50);
    const chimeraSword = { item: { id: 'TEST_SWORD' }, modifiers: { ultimateEnchantment: { id: 'ultimate_chimera', level: 5 } } };
    assert.equal(petData.computeItemChimeraBonus(chimeraSword, petData.computeAllPetStats(gdLevels, 100)).bonus_attack_speed, 50);

    for (const [id, type] of [['smite', 'Undead'], ['bane_of_arthropods', 'Arthropod'], ['ender_slayer', 'Ender'], ['cubism', 'Cubic'], ['smoldering', 'Infernal']]) {
      assert.ok(mobTypes.ENCHANT_ID_MOB_TYPES[id]?.includes(type), `${id} counts against ${type} mobs`);
    }
  });

  // 50m. Wolf Slayer gear, user-confirmed 2026-12-13: Pooch Sword 2.5x, Shaman Sword 2x and Edible
  // Mace 1.5x against wolves, Pack Mentality a second multiplier of the same size with a full Pack,
  // Mastiff or Wolfhound set, and each set's Absolute Unit (+1 Crit Damage per 2 Defense, Defense
  // capped at 200/300/400). Defense counts equipment and the Accessory Power, Labgrown included.
  await check('Wolf Slayer gear bonuses', async () => {
    const damageSources = await server.ssrLoadModule('/src/lib/damageSources.js');
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const gear = (id, category, lore = []) => ({ item: { id, name: id, tier: 'EPIC', category, lore }, modifiers: defaults.emptyModifiers() });
    const set = (ids, lore) => Object.fromEntries(armorSlots.ARMOR_SLOTS.map((slot, i) => [slot, gear(ids[i], slot.toUpperCase(), i === 0 ? lore : [])]));
    const collect = (loadout, opts = {}) => damageSources.collectDamageSources(loadout, EMPTY_ITEM_DATA, { attributes: {}, ...opts });
    const byId = (s, id) => s.multiplicative.find((e) => e.id === id);

    for (const [id, value] of [['POOCH_SWORD', 2.5], ['SHAMAN_SWORD', 2], ['EDIBLE_MACE', 1.5]]) {
      const key = id.toLowerCase().replace(/_/g, '-');
      const alone = await collect({ weapon: gear(id, 'SWORD') });
      assert.equal(byId(alone, `${key}-wolf-damage`)?.value, value, `${id} vs wolves`);
      assert.equal(byId(alone, `${key}-wolf-damage`).conditionLabel, 'Wolves');
      assert.equal(byId(alone, `${key}-pack-mentality`), undefined, 'no set, no Pack Mentality');
      for (const armorSet of [armorSetBonuses.ARMOR_OF_THE_PACK_SET, armorSetBonuses.MASTIFF_SET, armorSetBonuses.WOLFHOUND_SET]) {
        assert.equal(byId(await collect({ weapon: gear(id, 'SWORD'), ...set(armorSet) }), `${key}-pack-mentality`)?.value, value, `${id} Pack Mentality with ${armorSet[0]}`);
      }
    }
    const fragged = await collect({ weapon: gear('STARRED_POOCH_SWORD', 'SWORD'), ...set(armorSetBonuses.WOLFHOUND_SET) });
    assert.equal(byId(fragged, 'pooch-sword-pack-mentality')?.value, 2.5, 'Fragged Pooch keeps both');
    assert.equal(byId(await collect({ weapon: gear('ASPECT_OF_THE_END', 'SWORD'), ...set(armorSetBonuses.MASTIFF_SET) }), 'aspect-of-the-end-pack-mentality'), undefined, 'wolf swords only');

    // God Potion's 66 Defense: +33 Crit Damage on every set. 500 more Defense on the helmet: capped.
    const bare = await collect({}, { godPotionActive: true });
    for (const [armorSet, cap] of [[armorSetBonuses.ARMOR_OF_THE_PACK_SET, 200], [armorSetBonuses.MASTIFF_SET, 300], [armorSetBonuses.WOLFHOUND_SET, 400]]) {
      const worn = await collect(set(armorSet), { godPotionActive: true });
      assert.equal(worn.baseStats.crit_damage - bare.baseStats.crit_damage, 33, `${armorSet[0]} Absolute Unit`);
      const tank = await collect(set(armorSet, ['§7Defense: §a+500']), { godPotionActive: true });
      assert.equal(tank.playerDefense, cap, `${armorSet[0]} caps Defense at ${cap}`);
      assert.equal(tank.baseStats.crit_damage - bare.baseStats.crit_damage, cap / 2);
    }
    // A cloak's Defense and Labgrown's (24 x 9.642 at 250 Accessory Power) count toward it.
    const withAccessories = await collect(
      {
        ...set(armorSetBonuses.WOLFHOUND_SET),
        cloak: gear('TEST_CLOAK', 'CLOAK', ['§7Defense: §a+100']),
        accessory: { item: { id: 'LABGROWN', name: 'Labgrown' }, modifiers: { ...defaults.emptyAccessoryModifiers(), magicalPower: 250 } },
      },
      { godPotionActive: true },
    );
    assert.ok(Math.abs(withAccessories.playerDefense - (66 + 100 + 231.41)) < 0.05, `cloak and Labgrown Defense count, got ${withAccessories.playerDefense}`);
  });

  // 50n. Coldfused's Wisp bonus (+75 Strength, +55 Crit Damage) applies with no Wisp pet, on top of
  // its per-rarity stats (user-confirmed).
  await check('Coldfused grants its Wisp bonus unconditionally', async () => {
    const reforges = await server.ssrLoadModule('/src/lib/reforges.js');
    const stone = { requiredRarities: ['LEGENDARY'], reforgeStats: { LEGENDARY: { strength: 45, crit_damage: 60, magic_find: 2 } } };
    assert.deepEqual(reforges.computeReforgeStatBonus('Coldfused', stone, 'LEGENDARY', 0), { strength: 120, crit_damage: 115, magic_find: 2 });
    assert.deepEqual(reforges.computeReforgeStatBonus('Fierce', stone, 'LEGENDARY', 0), { strength: 45, crit_damage: 60, magic_find: 2 }, 'other reforges unchanged');

    // NEU-REPO lists only the plain Blaze daggers for the stone; the starred ones take it too.
    const { isReforgeApplicable } = await server.ssrLoadModule('/src/lib/reforgeData.js');
    const byId = { ...stone, itemTypes: { internalName: ['HEARTFIRE_DAGGER', 'HEARTMAW_DAGGER'] } };
    const takes = (id) => isReforgeApplicable(byId, { id, category: 'SWORD', tier: 'LEGENDARY' });
    assert.deepEqual(['STARRED_HEARTFIRE_DAGGER', 'STARRED_HEARTMAW_DAGGER', 'HEARTMAW_DAGGER', 'STARRED_STING'].map(takes), [true, true, true, false]);
  });

  await check('Import links preview the player', async () => {
    const { buildImportDescription } = await import(new URL('../functions/import/[username].js', import.meta.url));
    const data = { username: 'Sammui', profile: { cute_name: 'Mango' }, accessory: { magicalPower: 1742 }, skills: { skyblock: 420 } };
    assert.equal(buildImportDescription('sammui', data), 'Sammui needs to get their damage up.\n🏷️ Profile: Mango\n🔮 Magical Power: 1,742\n⭐ Skyblock Level: 420');
    assert.equal(buildImportDescription('sammui', { ...data, accessory: { magicalPower: 0 } }), 'Sammui needs to get their damage up.\n🏷️ Profile: Mango\n⭐ Skyblock Level: 420', 'hidden inventory');
    assert.equal(buildImportDescription('sammui', null), 'sammui needs to get their damage up.', 'lookup failed');
  });

  // The One and the Accessory Bag's Redstone slots go by co-op collections: every member added
  // together, and when someone hides theirs, at least the highest tier the profile lists as unlocked.
  await check('Collections are counted co-op wide', async () => {
    const { listCollections } = await server.ssrLoadModule(new URL('../../worker/src/collections.js', import.meta.url).pathname);
    const tiers = [{ tier: 1, amountRequired: 50 }, { tier: 2, amountRequired: 100 }];
    const resource = { collections: { FARMING: { items: { WHEAT: { name: 'Wheat', tiers }, CARROT: { name: 'Carrot', tiers }, MELON: { name: 'Melon', tiers }, CACTUS: { name: 'Cactus', tiers } } } } };
    const maxed = (members) => listCollections(resource, members)?.filter((c) => c.amount >= c.max).map((c) => c.id) ?? null;
    const me = { collection: { WHEAT: 60, CARROT: 100, MELON: 20, CACTUS: 10 } };
    assert.deepEqual(maxed({ me }), ['CARROT'], 'a solo profile uses your own');
    assert.deepEqual(maxed({ me, mate: { collection: { WHEAT: 40 } } }), ['WHEAT', 'CARROT'], 'a co-op adds up');
    assert.deepEqual(maxed({ me, hidden: { player_data: { unlocked_coll_tiers: ['MELON_2', 'CACTUS_1'] } } }), ['CARROT', 'MELON'], 'unlocked to the top counts, a lower tier does not');
    assert.deepEqual(maxed({ me: { ...me, player_data: { unlocked_coll_tiers: ['MELON_2'] } } }), ['CARROT'], 'an old unlock does not beat a visible total');
    assert.deepEqual(maxed({ me, left: { profile: { deletion_notice: { timestamp: 1 } }, collection: { WHEAT: 40 } } }), ['WHEAT', 'CARROT'], 'a member who left still counts');
    const cactus = listCollections(resource, { me, hidden: { player_data: { unlocked_coll_tiers: ['CACTUS_1'] } } }).find((c) => c.id === 'CACTUS');
    assert.equal(cactus.amount, 50, "an unlocked middle tier counts for that tier's amount");
    assert.equal(maxed({ me: {} }), null, 'nobody shares collections');
  });

  // 50o. The One: the Optimizer offers maxing the unmaxed collection closest to its final tier, for
  // free, scored through the full pipeline (a dungeonized necklace's Catacombs boost included), and
  // applying it marks that collection maxed and counts it.
  await check('The One offers the nearest collection to max, free', async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const theOne = { ultimateEnchantment: { id: 'ULTIMATE_THE_ONE', level: 5 } };
    const loadoutWith = (necklaceModifiers) => ({
      // A huge Damage line, so a 0.2 Strength step isn't lost to Final Damage's whole-number rounding.
      weapon: { item: { id: 'TEST_SWORD', name: 'Test Sword', tier: 'LEGENDARY', category: 'SWORD', lore: ['§7Damage: §c+1000000', '§7Strength: §c+200'] }, modifiers: defaults.emptyModifiers() },
      necklace: { item: { id: 'TEST_NECKLACE', name: 'Test Necklace', tier: 'LEGENDARY', category: 'NECKLACE', lore: ['§7Strength: §c+25'] }, modifiers: { ...defaults.emptyModifiers(), ...necklaceModifiers } },
    });
    const collections = [
      { id: 'CACTUS', name: 'Cactus', amount: 10, max: 100000 },
      { id: 'WHEAT', name: 'Wheat', amount: 90000, max: 100000 },
      { id: 'OAK_LOG', name: 'Oak Log', amount: 50000, max: 30000 },
    ];
    const build = { playerStats: { catacombsLevel: 50 }, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [], maxedCollectionsCount: 50, collections };
    const mob = { name: 'Zombie', types: ['Undead'] };
    const slayer = optimizer.getModeConfig('slayer');

    const [row] = await optimizer.evaluateCollectionCandidate(loadoutWith(theOne), EMPTY_ITEM_DATA, build, slayer, mob);
    assert.equal(row.label, 'Max Wheat Collection', 'the closest unmaxed one, never a maxed one');
    assert.equal(row.slot, 'necklace');
    assert.deepEqual(row.apply, [{ type: 'maxCollection', id: 'WHEAT' }]);
    assert.equal(pricing.lookupCandidateCost(row, { costs: {} }), 0, 'free, not unpriced');
    assert.deepEqual(await optimizer.evaluateCollectionCandidate(loadoutWith({}), EMPTY_ITEM_DATA, build, slayer, mob), [], 'no The One, no row');
    assert.deepEqual(await optimizer.evaluateCollectionCandidate(loadoutWith(theOne), EMPTY_ITEM_DATA, { ...build, collections: null }, slayer, mob), [], 'needs an import');

    const dungeon = optimizer.getModeConfig('dungeon_archer');
    const gain = async (dungeonized) => {
      const loadout = loadoutWith({ ...theOne, dungeonized });
      const [r] = await optimizer.evaluateCollectionCandidate(loadout, EMPTY_ITEM_DATA, build, dungeon, mob);
      return r.value - (await optimizer.computeModeScore(loadout, EMPTY_ITEM_DATA, build, dungeon, mob)).value;
    };
    const plainGain = await gain(false);
    assert.ok(plainGain > 0 && (await gain(true)) > plainGain * 1.5, "a dungeonized necklace's Catacombs boost scales The One's next collection too");

    const before = { loadout: {}, playerStats: {}, attributes: {}, essencePerks: {}, blessing: null, collections, maxedCollectionsCount: 50 };
    const after = applyResult.applyResultToState(before, row, {});
    assert.equal(after.maxedCollectionsCount, 51);
    assert.equal(after.collections.find((c) => c.id === 'WHEAT').amount, 100000);
    assert.equal(applyResult.applyResultToState(after, row, {}), after, 'an already maxed collection is not counted twice');
    assert.equal(before.collections[1].amount, 90000, 'apply stays pure');
  });

  // 50p. Sven T5 gear (lib/slayerGear.js): Fragged gear reads as its base, keeps its Potato Books and
  // stars, Annihilation Cloak's 1.05x, Vengeful Monarch's +50% against a Slayer Boss, Itchy's new
  // split and Labgrown, Butcher and Critical VII pricing, and the catalog refresh for saved builds.
  await check('Sven T5 gear', async () => {
    const slayerGear = await server.ssrLoadModule('/src/lib/slayerGear.js');
    const slotSelection = await server.ssrLoadModule('/src/lib/slotSelection.js');
    const damageSources = await server.ssrLoadModule('/src/lib/damageSources.js');
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const accessoryPowers = await server.ssrLoadModule('/src/lib/accessoryPowers.js');
    const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
    const item = (id, category, tier, lore) => ({ id, name: id, material: 'STONE', category, tier, lore });
    const gear = (entry) => ({ item: entry, modifiers: defaults.emptyModifiers() });

    // A Fragged Terminator is a Terminator to every id-keyed rule, with its own 320 Damage.
    const term = await damageSources.collectDamageSources({ weapon: gear(item('STARRED_TERMINATOR', 'BOW', 'LEGENDARY', ['§7Damage: §c+320'])) }, EMPTY_ITEM_DATA, { attributes: {} });
    assert.equal(term.weaponId, 'TERMINATOR');
    assert.equal(term.baseStats.damage, 320);
    assert.equal(slayerGear.withFraggedBaseIds({ weapon: gear(item('STARRED_STING', 'SWORD', 'LEGENDARY', [])) }).weapon.item.id, 'STING');
    assert.equal(Object.keys(slayerGear.FRAGGED_BASE_IDS).length, 28);
    assert.equal(hypixelImport.resolveDungeonizedFlag({ id: 'STARRED_TERMINATOR' }, {}), false, 'Fragged slayer gear is not dungeon gear');
    assert.equal(hypixelImport.resolveDungeonizedFlag({ id: 'STARRED_BONZO_STAFF' }, {}), true);

    const cloakSources = await damageSources.collectDamageSources({ cloak: gear(item('ANNIHILATION_CLOAK', 'CLOAK', 'LEGENDARY', [])) }, EMPTY_ITEM_DATA, { attributes: {} });
    const cloak = cloakSources.multiplicative.find((e) => e.id === 'annihilation-cloak-slayer-damage');
    assert.ok(cloak && near(cloak.value, 1.05) && cloak.condition.includes('Inferno Demonlord') && cloak.condition.includes('Sven Alpha'));
    // Destruction Cloak is the step below it: 1.025x against the same targets.
    const destruction = (await damageSources.collectDamageSources({ cloak: gear(item('DESTRUCTION_CLOAK', 'CLOAK', 'EPIC', [])) }, EMPTY_ITEM_DATA, { attributes: {} }))
      .multiplicative.find((e) => e.id === 'destruction-cloak-slayer-damage');
    assert.ok(destruction && near(destruction.value, 1.025) && destruction.condition === cloak.condition);

    // Vengeful Monarch: 35 Strength plus The One V's 0.2 per maxed collection (50 here, +10), +50%.
    const vengeful = (id) => ({
      item: item(id, 'NECKLACE', 'LEGENDARY', ['§7Strength: §c+35']),
      modifiers: { ...defaults.emptyModifiers(), ultimateEnchantment: { id: 'ULTIMATE_THE_ONE', level: 5 } },
    });
    for (const id of ['VENGEFUL_MONARCH_GLOVES', 'STARRED_VENGEFUL_MONARCH_GLOVES']) {
      const s = await damageSources.collectDamageSources({ necklace: vengeful(id) }, EMPTY_ITEM_DATA, { attributes: {}, maxedCollectionsCount: 50 });
      const boss = finalDamage.selectBaseStats(s, false, false, { name: 'Sven Packmaster', types: ['Animal', 'Boss'] });
      const mob = finalDamage.selectBaseStats(s, false, false, { name: 'Zombie', types: ['Undead'] });
      assert.equal(boss.strength - mob.strength, 22.5, `${id}: +50% of the piece against a Slayer Boss`);
    }
    // ...so Max Collection is worth 1.5x as much against a Slayer Boss.
    const theOneLoadout = { weapon: gear(item('TEST_SWORD', 'SWORD', 'LEGENDARY', ['§7Damage: §c+1000000'])), necklace: vengeful('VENGEFUL_MONARCH_GLOVES') };
    const collectionGain = async (target) => {
      const b = { playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [], maxedCollectionsCount: 50, collections: [{ id: 'WHEAT', name: 'Wheat', amount: 1, max: 2 }] };
      const cfg = optimizer.getModeConfig('slayer');
      const [r] = await optimizer.evaluateCollectionCandidate(theOneLoadout, EMPTY_ITEM_DATA, b, cfg, target);
      return r.value - (await optimizer.computeModeScore(theOneLoadout, EMPTY_ITEM_DATA, b, cfg, target)).value;
    };
    const bossGain = await collectionGain({ name: 'Sven Packmaster', types: ['Animal', 'Boss'] });
    const mobGain = await collectionGain({ name: 'Test Dummy', types: ['Undead'] });
    assert.ok(mobGain > 0 && near(bossGain / mobGain, 1.5, 0.01), `Max Collection is worth 1.5x against a Slayer Boss, got ${bossGain} vs ${mobGain}`);

    // Itchy's new split matches the live Furball tooltip, whose "At 250" lines leave out the flat
    // +15/+15 Unique Power Bonus; Labgrown is Diamond Flesh's +231.41 Defense.
    const itchy = accessoryPowers.computeAccessoryTotalStats('ITCHY', 250, null);
    const scaled = (k) => +(itchy[k] - (accessoryPowers.getPowerById('ITCHY').uniqueBonus[k] || 0)).toFixed(2);
    assert.deepEqual(['strength', 'crit_damage', 'defense'].map(scaled), [23.14, 92.56, 46.28]);
    assert.ok(!('speed' in itchy));
    assert.equal(+accessoryPowers.computeAccessoryTotalStats('LABGROWN', 250, null).defense.toFixed(2), 231.41);

    // Butcher I-V come from the Enchanting Table; Critical VII is a Pointy Eye.
    const prices = { ENCHANTMENT_BUTCHER_6: 448000, POINTY_EYE: 17000000, ENCHANTMENT_CRITICAL_7: 137000000 };
    assert.equal(pricing.enchantPrice(prices, 'butcher', 5), 0);
    assert.equal(pricing.enchantPrice(prices, 'butcher', 6), 448000);
    assert.equal(pricing.enchantPrice(prices, 'critical', 7), 17000000);

    // A saved build picks up the catalog's new text; an unchanged one comes back as the same object.
    const catalog = { ...EMPTY_ITEM_DATA, weapons: [item('POOCH_SWORD', 'SWORD', 'LEGENDARY', ['§7Damage: §c+180'])] };
    const saved = { weapon: gear(item('POOCH_SWORD', 'SWORD', 'LEGENDARY', ['§7Damage: §c+160'])) };
    const refreshed = slotSelection.refreshGearFromCatalog(saved, catalog);
    assert.ok(refreshed.weapon.item.lore.includes('§7Damage: §c+180'));
    assert.equal(slotSelection.refreshGearFromCatalog(refreshed, catalog), refreshed);

    // Fragging keeps Potato Books and stars, so a fully upgraded base is still offered its Fragged
    // form, and the swap re-applies the books.
    const build = { playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [] };
    const fraggedCatalog = {
      ...EMPTY_ITEM_DATA,
      weapons: [
        item('POOCH_SWORD', 'SWORD', 'LEGENDARY', ['§7Damage: §c+180', '§7Strength: §c+80']),
        item('STARRED_POOCH_SWORD', 'SWORD', 'LEGENDARY', ['§7Damage: §c+190', '§7Strength: §c+90']),
        item('STING', 'SWORD', 'LEGENDARY', ['§7Damage: §c+120']),
        item('STARRED_STING', 'SWORD', 'LEGENDARY', ['§7Damage: §c+160']),
      ],
    };
    const withMods = (id, mods) => ({ weapon: { item: fraggedCatalog.weapons.find((w) => w.id === id), modifiers: { ...defaults.emptyModifiers(), ...mods } } });
    const { slots } = await optimizer.runOptimizer(withMods('POOCH_SWORD', { books: 15 }), fraggedCatalog, build, 'slayer', { name: 'Sven Packmaster', types: ['Animal', 'Boss'] });
    const fragged = slots.weapon.find((r) => r.itemId === 'STARRED_POOCH_SWORD');
    assert.ok(fragged, 'a booked Pooch Sword is offered its Fragged form');
    assert.deepEqual(fragged.apply.find((s) => s.type === 'setBookCount'), { type: 'setBookCount', slot: 'weapon', count: 15 });
    assert.equal(starring.getMaxStarsForItem({ id: 'STARRED_TERMINATOR', category: 'BOW' }), 5, 'Fragged Terminator stars like Terminator');
    assert.equal(starring.getMaxStarsForItem({ id: 'STARRED_POOCH_SWORD', category: 'SWORD' }), 0, 'and Fragged Pooch like Pooch');
    const stingRun = await optimizer.runOptimizer(withMods('STING', { books: 15, stars: 5 }), fraggedCatalog, build, 'slayer', { name: 'Tarantula Broodfather', types: ['Arthropod', 'Boss'] });
    assert.ok(stingRun.slots.weapon.some((r) => r.itemId === 'STARRED_STING'), 'a booked 5-star Sting is offered Fragged Sting');
  });

  // 50q. Under 82% Bonus Attack Speed, a Slayer recommendation whose only gain is a faster hit rate
  // says [REACH 82⚔ ATKSPD]; one that also hits harder doesn't, and at 82% nothing is marked.
  await check('Attack-Speed-only recommendations say so under 82%', async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const item = (id, category, lore) => ({ id, name: id, material: 'STONE', category, tier: 'LEGENDARY', lore });
    const catalog = {
      ...EMPTY_ITEM_DATA,
      equipment: [item('MOLTEN_NECKLACE', 'NECKLACE', ['§7Attack Speed: §e+30%']), item('MOLTEN_BELT', 'BELT', ['§7Strength: §c+50', '§7Attack Speed: §e+30%'])],
    };
    const weapon = { item: item('TEST_SWORD', 'SWORD', ['§7Damage: §c+100']), modifiers: defaults.emptyModifiers() };
    const build = { playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [] };
    const mob = { name: 'Test Dummy', types: ['Undead'] };
    const run = (miscStats) => optimizer.runOptimizer({ weapon }, catalog, { ...build, miscStats }, 'slayer', mob);
    const low = await run({});
    assert.ok(low.bonusAttackSpeed < optimizer.SLAYER_ATTACK_SPEED_TARGET);
    assert.ok(low.slots.necklace.find((r) => r.itemId === 'MOLTEN_NECKLACE')?.label.endsWith('[REACH 82⚔ ATKSPD]'), 'Attack Speed alone is marked');
    assert.ok(!low.slots.belt.find((r) => r.itemId === 'MOLTEN_BELT')?.label.includes('ATKSPD'), 'a harder hit is not');
  });

  // 50s. Every Attack Speed source lands on bonus_attack_speed. NEU-REPO's reforge tables call it
  // `attack_speed`, and the game's lore says "Attack Speed:" where it once said "Bonus Attack Speed:",
  // so a reader expecting one name silently dropped the other (every reforge's Attack Speed was 0).
  await check('Attack Speed counts under either name', async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const damageSources = await server.ssrLoadModule('/src/lib/damageSources.js');
    const { getReforgeStatBonus } = await server.ssrLoadModule('/src/lib/reforgeData.js');
    const { parseEnchantStatBonus } = await server.ssrLoadModule('/src/lib/enchantStats.js');
    const blended = { reforgeName: 'Blended', itemTypes: 'EQUIPMENT', requiredRarities: ['EPIC'], reforgeStats: { EPIC: { strength: 1, attack_speed: 1 } } };
    assert.deepEqual(getReforgeStatBonus(blended, 'EPIC'), { strength: 1, bonus_attack_speed: 1 });
    const attackSpeedOf = async (item, reforge) => {
      const loadout = { [item.slot]: { item, modifiers: { ...defaults.emptyModifiers(), reforge } } };
      const sources = await damageSources.collectDamageSources(loadout, { ...EMPTY_ITEM_DATA, reforges: { Blended: blended } }, { attributes: {}, playerStats: {} });
      return finalDamage.selectBaseStats(sources, false, false, { name: 'Zombie', types: ['Undead'] }).bonus_attack_speed || 0;
    };
    const belt = { slot: 'belt', id: 'TEST_BELT', name: 'Test Belt', material: 'STONE', category: 'BELT', tier: 'EPIC', lore: ['§7Strength: §c+10'] };
    assert.equal(await attackSpeedOf(belt, 'Blended'), 1, 'a reforge adds its Attack Speed');
    for (const label of ['Attack Speed', 'Bonus Attack Speed']) {
      const sword = { slot: 'weapon', id: 'TEST_SWORD', name: 'Test Sword', material: 'STONE', category: 'SWORD', tier: 'EPIC', lore: ['§7Damage: §c+100', `§7${label}: §e+40%`] };
      assert.equal(await attackSpeedOf(sword, null), 40, `an item's own "${label}:" line`);
    }
    assert.deepEqual(parseEnchantStatBonus(['§7Grants §a+5 §7Attack Speed.']), null, 'a percent stat never parses as flat');
    assert.deepEqual(parseEnchantStatBonus(['§7Increases Attack Speed by 5%.']), { bonus_attack_speed: 5 });
  });

  // 50t. The re-enchant set that replaces One For All once cut each enchant to its best-value level up
  // front, so Critical VI (20k) always beat Critical VII (an 18M Pointy Eye), and VII never got a look
  // before a pricier enchant crossed. Sharpness is inflated so plain enchants can reach One For All.
  await check('The One For All alternative offers Critical VII before a pricier enchant', async () => {
    const { emptyModifiers } = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const levelLore = (name, line, pct) => ['', `§9${name}`, `§7${line}`, `§a${pct}%§7.`, ''];
    const crit = (level, pct) => ({ level, lore: levelLore(`Critical ${level}`, 'Increases §9☠ Crit Damage §7by', pct) });
    const sharp = (level, pct) => ({ level, lore: levelLore(`Sharpness ${level}`, 'Increases melee damage dealt by', pct) });
    const itemData = {
      ...EMPTY_ITEM_DATA,
      enchants: {
        enchants: { SWORD: ['ultimate_one_for_all', 'critical', 'sharpness'] },
        levelData: {
          ultimate_one_for_all: [{ level: 1, lore: ['§7Removes all other enchants but', '§7increases your weapon damage by', '§a500%§7.'] }],
          critical: [crit(5, 50), crit(6, 70), crit(7, 100)],
          sharpness: [sharp(6, 280), sharp(7, 330)],
        },
      },
      // Critical V and Sharpness VI are unpriced, so free. Sharpness VII is the better buy per coin,
      // but Critical VII alone is enough and cheaper.
      costs: { itemPrices: { ENCHANTMENT_CRITICAL_6: 20_000, POINTY_EYE: 18_000_000, ENCHANTMENT_SHARPNESS_7: 30_000_000 } },
    };
    const item = { id: 'TEST_SWORD', name: 'Test Sword', material: 'STONE', category: 'SWORD', tier: 'EPIC', lore: ['§7Damage: §c+100', '§7Crit Chance: §9+70%'] };
    const ofa = { id: 'ultimate_one_for_all', level: 1, maxLevel: 1 };
    const loadout = { weapon: { item, modifiers: { ...emptyModifiers(), ultimateEnchantment: ofa, hexEnchantments: [] } } };
    const build = { playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [], collections: [] };
    const { otherResults } = await optimizerModule.runOptimizer(loadout, itemData, build, 'slayer', { name: 'Zombie', types: ['Undead'] });
    const set = otherResults.find((r) => r.category === 'Enchant Set');
    assert.ok(set, 'a set beats One For All');
    assert.deepEqual(set.apply.map((s) => `${s.id} ${s.level}`).sort(), ['critical 7', 'sharpness 6'], set.label);
    assert.equal(set.cost, 18_000_000);
    assert.ok(set.label.includes('Critical VII (Pointy Eye)'), 'and names the item');
  });

  // 50ab. A level VII reached with an item instead of a book names that item in its row, whether the
  // enchant is already on the weapon or missing, and the Worker sends the item's price.
  await check('Level VII enchant rows name the item that gives them', async () => {
    const { emptyModifiers } = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const worker = readFileSync(new URL('../../worker/src/index.js', import.meta.url), 'utf8');
    const items = {
      ender_slayer: ['ENDSTONE_IDOL', 'Ender Slayer VII (End Stone Idol)', 'Ender'],
      smite: ['SEVERED_HAND', 'Smite VII (Severed Hand)', 'Undead'],
      venomous: ['FATEFUL_STINGER', 'Venomous VII (Fateful Stinger)', 'Undead'],
      bane_of_arthropods: ['ENSNARED_SNAIL', 'Bane Of Arthropods VII (Ensnared Snail)', 'Arthropod'],
      critical: ['POINTY_EYE', 'Critical VII (Pointy Eye)', 'Undead'],
      butcher: ['NATURE_SPIRIT', 'Butcher VII (Nature Spirit)', 'Animal'],
      sharpness: ['ENCHANTMENT_SHARPNESS_7', 'Sharpness VII', 'Undead'],
    };
    const levels = (id) => [6, 7].map((level) => ({ level, lore: ['', `§9${id} ${level}`, '§7Increases melee damage dealt by', `§a${level * 10}%§7.`, ''] }));
    const itemData = {
      ...EMPTY_ITEM_DATA,
      enchants: { enchants: { SWORD: Object.keys(items) }, levelData: Object.fromEntries(Object.keys(items).map((id) => [id, levels(id)])) },
      costs: { itemPrices: Object.fromEntries(Object.values(items).map(([itemId], i) => [itemId, (i + 1) * 1_000_000])) },
    };
    const item = { id: 'TEST_SWORD', name: 'Test Sword', material: 'STONE', category: 'SWORD', tier: 'EPIC', lore: ['§7Damage: §c+100', '§7Crit Chance: §9+70%'] };
    const build = { playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [], collections: [] };
    for (const [id, [itemId, label, type]] of Object.entries(items)) {
      for (const hexEnchantments of [[{ id, level: 6, maxLevel: 7 }], []]) {
        const loadout = { weapon: { item, modifiers: { ...emptyModifiers(), hexEnchantments } } };
        const { otherResults } = await optimizerModule.runOptimizer(loadout, itemData, build, 'slayer', { name: 'Test Dummy', types: [type] });
        const row = otherResults.find((r) => r.category === 'Enchant' && r.apply[0].id === id);
        assert.equal(row?.label, label, `${id} from ${hexEnchantments.length ? 'VI' : 'nothing'}`);
        assert.equal(row.cost, itemData.costs.itemPrices[itemId], `${id} costs its item`);
      }
      if (id !== 'sharpness') assert.ok(worker.includes(`"${itemId}"`), `the Worker prices ${itemId}`);
    }
  });

  // 50u. Tuning points in the Optimizer: a free Tune Optimize row of its own re-spends the worn spread, and every Power Stone is
  // scored with its own best spread, labeled "Strong [Tune 30 ☠, 20 ⚔]", its % measured from the
  // worn setup so it includes the re-spend (user-set 2026-12-18), and applying it sets that spread.
  await check('The Optimizer re-spends Tuning points, per Power Stone too', async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const { applyResultToState } = await server.ssrLoadModule('/src/lib/applyResult.js');
    const item = { id: 'TEST_SWORD', name: 'Test Sword', material: 'STONE', category: 'SWORD', tier: 'EPIC', lore: ['§7Damage: §c+100', '§7Strength: §c+50', '§7Crit Chance: §9+70%'] };
    // 50 points (500 Magical Power), all in Intelligence, which a sword never reads.
    const tuning = { ...defaults.emptyAccessoryModifiers().tuning, intelligence: 50 };
    const loadout = {
      weapon: { item, modifiers: defaults.emptyModifiers() },
      accessory: { item: { id: 'FORTUITOUS', name: 'Fortuitous' }, modifiers: { ...defaults.emptyAccessoryModifiers(), magicalPower: 500, tuning } },
    };
    const build = { playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [], collections: [] };
    const mob = { name: 'Zombie', types: ['Undead'] };
    const modeConfig = optimizerModule.getModeConfig('slayer');
    const { otherResults } = await optimizerModule.runOptimizer(loadout, EMPTY_ITEM_DATA, build, 'slayer', mob);
    const worn = await optimizerModule.computeModeDamage(loadout, EMPTY_ITEM_DATA, build, modeConfig, mob);
    const valueAfter = (row) => optimizerModule.computeModeDamage(applyResultToState({ loadout }, row, EMPTY_ITEM_DATA).loadout, EMPTY_ITEM_DATA, build, modeConfig, mob);
    const spentOn = (row) => row.apply.find((s) => s.type === 'setAccessoryTuning')?.tuning;
    const near = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));

    const respend = otherResults.find((r) => r.category === 'Tune Optimize');
    assert.ok(respend, 'a free re-spend row');
    assert.equal(respend.cost, 0);
    assert.match(respend.label, /^Fortuitous \[Tune \d+ /);
    const points = spentOn(respend);
    assert.equal(points.intelligence, 0, 'nothing left in Intelligence');
    assert.equal(Object.values(points).reduce((a, b) => a + b, 0), 50, 'every point spent');
    assert.ok(near(await valueAfter(respend), respend.value), 'applying it reaches its value');

    const stones = otherResults.filter((r) => r.category === 'Power Stone');
    assert.ok(stones.length > 0);
    for (const row of stones) {
      assert.ok(spentOn(row), `${row.label} sets its own spread`);
      assert.match(row.label, / \[Tune .+\]$/);
      assert.ok(near(await valueAfter(row), row.value), `${row.label} reaches its value`);
      assert.ok(near(row.percentIncrease, (row.value / worn - 1) * 100), `${row.label} is measured from the worn setup`);
    }
  });

  // 50v. Ankylosaurus gets two Optimizer rows at one price: its Defense-to-Strength estimate, and the
  // same pet at 1k Defense (+500 Strength, the cap). An Absolute Unit set caps Defense at 400 or less,
  // so that second row is dropped there (user direction 2026-12-18).
  await check('Ankylosaurus has an Assumed 1k Defense row, except under an Absolute Unit set', async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const damageSources = await server.ssrLoadModule('/src/lib/damageSources.js');
    const catalog = {
      ...EMPTY_ITEM_DATA,
      pets: { ANKYLOSAURUS: { LEGENDARY: { 1: { statNums: { DEFENSE: 0.5 }, otherNums: [0.5] }, 100: { statNums: { DEFENSE: 50 }, otherNums: [50] } } } },
      costs: { petCosts: { ANKYLOSAURUS: 50_000_000 } },
    };
    const sword = { id: 'TEST_SWORD', name: 'Test Sword', material: 'STONE', category: 'SWORD', tier: 'EPIC', lore: ['§7Damage: §c+100', '§7Strength: §c+100', '§7Crit Damage: §9+100%'] };
    // 100 Defense a piece: a real Defense estimate for the normal row, and the Wolfhound set's ids.
    const armorSet = (prefix) => Object.fromEntries(
      ['helmet', 'chestplate', 'leggings', 'boots'].map((slot) => [slot, { item: { id: `${prefix}_${slot.toUpperCase()}`, name: prefix, material: 'LEATHER', category: slot.toUpperCase(), tier: 'LEGENDARY', lore: ['§7Defense: §a+100'] }, modifiers: defaults.emptyModifiers() }]),
    );
    const weapon = { item: sword, modifiers: defaults.emptyModifiers() };
    const base = { weapon, ...armorSet('TEST') };
    const build = { playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [], collections: [] };
    const mob = { name: 'Zombie', types: ['Undead'] };
    const ankyRows = async (loadout) => (await optimizerModule.runOptimizer(loadout, catalog, build, 'slayer', mob)).slots.pet.filter((r) => r.itemId === 'ANKYLOSAURUS');

    const rows = await ankyRows(base);
    assert.equal(rows.length, 2);
    const attempted = rows.find((r) => r.label === 'Ankylosaurus (LEGENDARY) [Attempted Defense Calculation]');
    const assumed = rows.find((r) => r.label === 'Ankylosaurus (LEGENDARY) [Assumed 1k Defense]');
    assert.ok(attempted && assumed, rows.map((r) => r.label).join(' / '));
    assert.equal(attempted.cost, 50_000_000);
    assert.equal(assumed.cost, attempted.cost, 'priced the same as the normal row');
    assert.ok(assumed.value > attempted.value, 'a low-Defense build gains more at 1k Defense');

    const strengthAt = async (gear, assumedDefense) => {
      const pet = { item: { id: 'ANKYLOSAURUS_LEGENDARY', petId: 'ANKYLOSAURUS', name: 'Ankylosaurus', tier: 'LEGENDARY' }, modifiers: { ...defaults.emptyPetModifiers(), level: 100, assumedDefense } };
      const sources = await damageSources.collectDamageSources({ ...gear, pet }, catalog, { attributes: {}, playerStats: {} });
      return finalDamage.selectBaseStats(sources, false, false, mob).strength;
    };
    assert.equal((await strengthAt(base, 1000)) - (await strengthAt(base, 0)), 500, '1k Defense is +500 Strength');
    const wolf = { weapon, ...armorSet('WOLFHOUND') };
    assert.equal((await strengthAt(wolf, 1000)) - (await strengthAt(wolf, 0)), 200, "Wolfhound's 400 Defense cap still applies");

    const wolfRows = await ankyRows(wolf);
    assert.deepEqual(wolfRows.map((r) => r.label), ['Ankylosaurus (LEGENDARY) [Attempted Defense Calculation]'], 'no 1k row under a Defense cap');
  });

  // 50w. The Optimizer's Per Hit is an ordinary hit: First Strike fires only on a fight's opening hit,
  // so it raises the fight's DPS but not Per Hit (user direction 2026-12-18).
  await check("The Optimizer's Per Hit leaves out First Strike", async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const lore = ['§9First Strike V', '§7Increases melee damage dealt by', '§a125% §7for the first hit on a', '§7mob.'];
    const itemData = { ...EMPTY_ITEM_DATA, enchants: { levelData: { first_strike: [{ level: 5, lore }] } } };
    const sword = { id: 'TEST_SWORD', name: 'Test Sword', material: 'STONE', category: 'SWORD', tier: 'EPIC', lore: ['§7Damage: §c+100', '§7Strength: §c+100'] };
    const withEnchants = (hexEnchantments) => ({ weapon: { item: sword, modifiers: { ...defaults.emptyModifiers(), hexEnchantments } } });
    const build = { playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [], collections: [] };
    const modeConfig = optimizerModule.getModeConfig('slayer');
    const mob = { name: 'Zombie', types: ['Undead'] };
    const score = (loadout) => optimizerModule.computeModeDamageAndSources(loadout, itemData, build, modeConfig, mob);
    const plain = await score(withEnchants([]));
    const strike = await score(withEnchants([{ id: 'first_strike', level: 5, maxLevel: 5 }]));
    assert.ok(strike.sources.additiveNonConditional.some((e) => e.firstHitOnly), 'First Strike V parsed');
    assert.equal(strike.perHit, plain.perHit, 'Per Hit is unchanged by an opening-hit bonus');
    assert.ok(strike.value > plain.value, "while the fight's DPS still counts it");
  });

  // 50x. Liquid Tuning: +1 Tuning point per bottle, up to 8, not in the API (user direction
  // 2026-12-18). The Optimizer offers drinking the rest, priced per bottle, with every point re-spent.
  await check('Liquid Tuning adds Tuning points, and the Optimizer offers the rest', async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const { applyResultToState } = await server.ssrLoadModule('/src/lib/applyResult.js');
    const { computeTotalTuningPoints } = await server.ssrLoadModule('/src/lib/accessoryPowers.js');
    assert.equal(computeTotalTuningPoints(500, 0, 0, 0, 0, 3), 53, '500 Magical Power is 50 points, plus 3 bottles');
    assert.equal(computeTotalTuningPoints(500, 0, 0, 0, 0, 12), 58, 'only 8 bottles count');

    const item = { id: 'TEST_SWORD', name: 'Test Sword', material: 'STONE', category: 'SWORD', tier: 'EPIC', lore: ['§7Damage: §c+100', '§7Strength: §c+50', '§7Crit Chance: §9+70%'] };
    const tuning = { ...defaults.emptyAccessoryModifiers().tuning, strength: 53 };
    const loadout = {
      weapon: { item, modifiers: defaults.emptyModifiers() },
      accessory: { item: { id: 'FORTUITOUS', name: 'Fortuitous' }, modifiers: { ...defaults.emptyAccessoryModifiers(), magicalPower: 500, tuning } },
    };
    const playerStats = { liquidTuning: 3, vialsOfVenom: 2 };
    const build = { playerStats, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [], collections: [] };
    const itemData = { ...EMPTY_ITEM_DATA, costs: { itemPrices: { LIQUID_TUNING: 18_000_000, VIAL_OF_VENOM: 1_400_000 } } };
    const mob = { name: 'Zombie', types: ['Undead'] };
    const modeConfig = optimizerModule.getModeConfig('slayer');
    const { otherResults } = await optimizerModule.runOptimizer(loadout, itemData, build, 'slayer', mob);

    const liquid = otherResults.find((r) => r.consumableId === 'LIQUID_TUNING');
    assert.ok(liquid, 'a Liquid Tuning row');
    assert.match(liquid.label, /^Liquid Tuning \(Not in API\) 3 → 8 \[Tune \d+ /);
    assert.equal(liquid.cost, 5 * 18_000_000, 'the 5 bottles left');
    const spread = liquid.apply.find((s) => s.type === 'setAccessoryTuning').tuning;
    assert.equal(Object.values(spread).reduce((a, b) => a + b, 0), 58, 'all 58 points spent');
    const applied = applyResultToState({ loadout, playerStats }, liquid, itemData);
    assert.equal(applied.playerStats.liquidTuning, 8);
    const after = await optimizerModule.computeModeDamage(applied.loadout, itemData, { ...build, playerStats: applied.playerStats }, modeConfig, mob);
    assert.ok(Math.abs(after - liquid.value) <= 1e-9 * liquid.value, 'applying it reaches its value');

    const vial = otherResults.find((r) => r.consumableId === 'VIAL_OF_VENOM');
    assert.equal(vial?.cost, 3 * 1_400_000, 'Vial of Venom is still priced per vial');
    // The Potion evaluator runs last, so its God Potion row is the first to go missing when
    // runOptimizer's result names fall out of step with its evaluators.
    assert.ok(otherResults.some((r) => r.category === 'Potion'), 'the God Potion row survives');
  });

  // 50y. Auto-Spend measures from the gear alone, so clicking it again gives the same spread, and it
  // reaches the weapon's Attack Speed threshold whenever the points can: 82 for a sword, 100 for a bow.
  // The kiab27 case: 51% from gear and 114 points is 104 into Attack Speed and 10 elsewhere.
  await check('Auto-Spend is repeatable and fills Attack Speed to the threshold', async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const { computeOptimalTuning } = await server.ssrLoadModule('/src/lib/tuningOptimizer.js');
    const build = { playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [], collections: [] };
    const mob = { name: 'Zombie', types: ['Undead'] };
    const modeConfig = optimizerModule.getModeConfig('slayer');
    const spend = async (category, attackSpeed, points) => {
      const item = { id: 'TEST_WEAPON', name: 'Test', material: 'STONE', category, tier: 'EPIC', lore: ['§7Damage: §c+300', '§7Strength: §c+1700', '§7Crit Damage: §9+1200%', '§7Crit Chance: §9+140%', `§7Attack Speed: §e+${attackSpeed}%`] };
      let loadout = { weapon: { item, modifiers: defaults.emptyModifiers() }, accessory: { item: { id: 'STRONG', name: 'Strong' }, modifiers: defaults.emptyAccessoryModifiers() } };
      const spreads = [];
      for (let click = 0; click < 3; click++) {
        const { allocation } = await computeOptimalTuning(loadout, EMPTY_ITEM_DATA, build, modeConfig, mob, points);
        spreads.push(allocation);
        loadout = { ...loadout, accessory: { ...loadout.accessory, modifiers: { ...loadout.accessory.modifiers, tuning: allocation } } };
      }
      assert.deepEqual(spreads[1], spreads[0], `${category}: the second click changes nothing`);
      assert.deepEqual(spreads[2], spreads[0], `${category}: nor the third`);
      assert.equal(Object.values(spreads[0]).reduce((a, b) => a + b, 0), points, 'every point spent');
      return spreads[0].bonus_attack_speed;
    };
    assert.equal(await spend('SWORD', 51, 114), 104, '51 + 104 x 0.3 = 82.2');
    assert.equal(await spend('SWORD', 10, 309), 240, '10 + 240 x 0.3 = 82, through three thresholds');
    assert.equal(await spend('BOW', 65, 309), 117, '65 + 117 x 0.3 = 100.1');
    assert.equal(await spend('SWORD', 82, 114), 0, 'nothing left to reach');
    assert.equal(finalDamage.computeMeleeHitsPerSecond(81.99999999999999, {}), 4, 'float error still counts as 82');
  });

  // 50z. A suggested pet keeps the worn pet item: applying the row puts it on, and the price is the
  // pet plus a second copy (user direction 2026-12-18). One that only fits another pet stays behind.
  await check('Pet suggestions keep and price the worn pet item', async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const { applyResultToState } = await server.ssrLoadModule('/src/lib/applyResult.js');
    const catalog = {
      ...EMPTY_ITEM_DATA,
      pets: { ANKYLOSAURUS: { LEGENDARY: { 1: { statNums: { DEFENSE: 0.5 }, otherNums: [0.5] }, 100: { statNums: { DEFENSE: 50 }, otherNums: [50] } } } },
      petItems: [{ id: 'CROCHET_TIGER_PLUSHIE', name: 'Crochet Tiger Plushie', lore: ['§7Grants §e+35 Attack Speed§7.'] }, { id: 'FOUR_EYED_FISH', name: 'Four-Eyed Fish', lore: [] }],
      costs: { petCosts: { ANKYLOSAURUS: 35_000_000 }, itemPrices: { CROCHET_TIGER_PLUSHIE: 300_000, FOUR_EYED_FISH: 1_000_000_000 } },
    };
    const item = { id: 'TEST_SWORD', name: 'Test Sword', material: 'STONE', category: 'SWORD', tier: 'EPIC', lore: ['§7Damage: §c+100', '§7Strength: §c+100', '§7Crit Damage: §9+100%'] };
    const build = { playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [], collections: [] };
    const mob = { name: 'Zombie', types: ['Undead'] };
    const modeConfig = optimizerModule.getModeConfig('slayer');
    const wearing = (petItem, itemData = catalog) => {
      const loadout = { weapon: { item, modifiers: defaults.emptyModifiers() }, pet: { item: { id: 'GRIFFIN_LEGENDARY', petId: 'GRIFFIN', name: 'Griffin', tier: 'LEGENDARY' }, modifiers: { ...defaults.emptyPetModifiers(), level: 100, petItem } } };
      return optimizerModule.runOptimizer(loadout, itemData, build, 'slayer', mob).then(({ slots }) => ({ loadout, row: slots.pet.find((r) => r.label.includes('[Assumed 1k Defense]')) }));
    };
    const { loadout, row } = await wearing('CROCHET_TIGER_PLUSHIE');
    assert.equal(row.label, 'Ankylosaurus (LEGENDARY) + Crochet Tiger Plushie [Assumed 1k Defense]');
    assert.equal(row.cost, 35_300_000, 'the pet plus its item');
    const applied = applyResultToState({ loadout }, row, catalog).loadout;
    assert.equal(applied.pet.modifiers.petItem, 'CROCHET_TIGER_PLUSHIE', 'applying it puts the item on');
    applied.pet.modifiers.assumedDefense = 1000;
    const value = await optimizerModule.computeModeDamage(applied, catalog, build, modeConfig, mob);
    assert.ok(Math.abs(value - row.value) <= 1e-9 * row.value, 'applying it reaches its value');
    assert.equal((await wearing(null)).row.cost, 35_000_000, 'no pet item, no extra cost');
    const locked = (await wearing('FOUR_EYED_FISH')).row;
    assert.equal(locked.cost, 35_000_000, "a Griffin's fish can't go on an Ankylosaurus");
    assert.ok(!locked.apply.some((s) => s.type === 'setPetItem'));
    const unpriced = { ...catalog, costs: { ...catalog.costs, itemPrices: {} } };
    assert.equal((await wearing('CROCHET_TIGER_PLUSHIE', unpriced)).row.cost, '?', 'an unpriced item makes the total unknown');
  });

  // 50aa. An armor swap keeps the worn piece's Potato Books, like its reforge and enchants. They are
  // Defense, which Ankylosaurus turns into Strength: without them a 1B Crown of Avarice ranked below a
  // booked Primordial Helmet and vanished.
  await check('Armor suggestions keep the worn Potato Books', async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const { applyResultToState } = await server.ssrLoadModule('/src/lib/applyResult.js');
    const item = (id, category, lore) => ({ id, name: id, material: 'STONE', category, tier: 'LEGENDARY', lore });
    const catalog = {
      ...EMPTY_ITEM_DATA,
      pets: { ANKYLOSAURUS: { LEGENDARY: { 1: { statNums: { DEFENSE: 0.5 }, otherNums: [0.5] }, 100: { statNums: { DEFENSE: 50 }, otherNums: [50] } } } },
      armor: [item('CROWN_OF_AVARICE', 'HELMET', ['§7Health: §c+200', '§7Defense: §a+100'])],
    };
    const loadout = {
      weapon: { item: item('TEST_SWORD', 'SWORD', ['§7Damage: §c+100', '§7Strength: §c+100', '§7Crit Damage: §9+100%']), modifiers: defaults.emptyModifiers() },
      helmet: { item: item('PRIMORDIAL_HELMET', 'HELMET', ['§7Defense: §a+100', '§7Strength: §c+20']), modifiers: { ...defaults.emptyModifiers(), books: 15 } },
      pet: { item: { id: 'ANKYLOSAURUS_LEGENDARY', petId: 'ANKYLOSAURUS', name: 'Ankylosaurus', tier: 'LEGENDARY' }, modifiers: { ...defaults.emptyPetModifiers(), level: 100 } },
    };
    const build = { playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [], collections: [] };
    const mob = { name: 'Zombie', types: ['Undead'] };
    const modeConfig = optimizerModule.getModeConfig('slayer');
    const { slots } = await optimizerModule.runOptimizer(loadout, catalog, build, 'slayer', mob);
    const crown = slots.helmet.find((r) => r.itemId === 'CROWN_OF_AVARICE' && r.special === 1_000_000_000);
    assert.ok(crown, 'the 1B Crown is offered');
    const applied = applyResultToState({ loadout }, crown, catalog).loadout;
    assert.equal(applied.helmet.modifiers.books, 15, 'applying it keeps the books');
    const valueWith = (books) => optimizerModule.computeModeDamage({ ...applied, helmet: { ...applied.helmet, modifiers: { ...applied.helmet.modifiers, books } } }, catalog, build, modeConfig, mob);
    assert.ok(Math.abs((await valueWith(15)) - crown.value) <= 1e-9 * crown.value, 'and reaches its value');
    assert.ok((await valueWith(0)) < crown.value, 'books count through Ankylosaurus');
  });

  // 50r. Kuudra armor climbs one star at a time, then from its last star to the next tier at 0
  // stars, and each row shows the gain and the price of that one step.
  await check('Kuudra armor upgrades one star at a time, then to the next tier at 0 stars', async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const { applyResultToState } = await server.ssrLoadModule('/src/lib/applyResult.js');
    const item = (id, category, strength) => ({ id, name: id, material: 'STONE', category, tier: 'LEGENDARY', lore: [`§7Strength: §c+${strength}`] });
    const catalog = {
      ...EMPTY_ITEM_DATA,
      armor: [item('FIERY_CRIMSON_CHESTPLATE', 'CHESTPLATE', 100), item('INFERNAL_CRIMSON_CHESTPLATE', 'CHESTPLATE', 130)],
      costs: {
        itemPrices: {},
        starCosts: { FIERY_CRIMSON_CHESTPLATE_9: 70, FIERY_CRIMSON_CHESTPLATE_10: 100, INFERNAL_CRIMSON_CHESTPLATE_1: 40 },
        prestigeCosts: { FIERY_CRIMSON_CHESTPLATE: { to: 'INFERNAL_CRIMSON_CHESTPLATE', coins: 53 } },
      },
    };
    const build = { playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [] };
    const mob = { name: 'Test Dummy', types: ['Undead'] };
    let state = {
      loadout: {
        weapon: { item: { ...item('TEST_SWORD', 'SWORD', 100), lore: ['§7Damage: §c+100'] }, modifiers: defaults.emptyModifiers() },
        chestplate: { item: catalog.armor[0], modifiers: { ...defaults.emptyModifiers(), stars: 9 } },
      },
    };
    const steps = [];
    for (let i = 0; i < 3; i++) {
      const { slots, otherResults } = await optimizer.runOptimizer(state.loadout, catalog, build, 'slayer', mob);
      const next = [...slots.chestplate, ...otherResults.filter((r) => r.category === 'Stars')];
      assert.equal(next.length, 1, `one next step, got ${next.map((r) => r.label)}`);
      state = applyResultToState(state, next[0], catalog);
      const applied = await optimizer.computeModeScore(state.loadout, catalog, build, optimizer.getModeConfig('slayer'), mob);
      assert.equal(next[0].value, applied.value, 'the gain shown is the gain you get');
      steps.push([state.loadout.chestplate.item.id, state.loadout.chestplate.modifiers.stars, next[0].cost]);
    }
    assert.deepEqual(steps, [
      ['FIERY_CRIMSON_CHESTPLATE', 10, 30],
      ['INFERNAL_CRIMSON_CHESTPLATE', 0, 53],
      ['INFERNAL_CRIMSON_CHESTPLATE', 1, 40],
    ]);
    // Infernal shares a Slayer helmet box with Crown of Avarice, and Diana's chestplate's last box
    // with Mythos. Neither lets a lower piece skip to it.
    const helmets = { ...catalog, armor: ['', 'HOT_', 'INFERNAL_'].flatMap((p, n) => ['HELMET', 'CHESTPLATE'].map((c) => item(`${p}CRIMSON_${c}`, c, 100 + 60 * n))) };
    for (const [mode, slot] of [['slayer', 'helmet'], ['diana', 'chestplate']]) {
      const offered = async (stars) => {
        const worn = { item: helmets.armor.find((a) => a.id === `CRIMSON_${slot.toUpperCase()}`), modifiers: { ...defaults.emptyModifiers(), stars } };
        return (await optimizer.runOptimizer({ weapon: state.loadout.weapon, [slot]: worn }, helmets, build, mode, mob)).slots[slot].map((r) => r.itemId);
      };
      assert.deepEqual(await offered(9), [], `${mode} ${slot}: no tier before the last star`);
      assert.deepEqual(await offered(10), [`HOT_CRIMSON_${slot.toUpperCase()}`], `${mode} ${slot}: only the next tier after it`);
    }
  });

  // 50ac. Archer is Slayer's armor with Terror in Crimson's place, Warden and Crown of Avarice
  // included, and every bow as its weapons.
  await check("Archer mode uses Slayer's armor with Terror in Crimson's place", async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const item = (id, category, strength) => ({ id, name: id, material: 'STONE', category, tier: 'LEGENDARY', lore: [`§7Strength: §c+${strength}`] });
    const catalog = {
      ...EMPTY_ITEM_DATA,
      armor: [
        ...['', 'HOT_'].flatMap((p, n) => ['TERROR', 'CRIMSON'].map((f) => item(`${p}${f}_HELMET`, 'HELMET', 100 + 60 * n))),
        item('WARDEN_HELMET', 'HELMET', 400),
      ],
    };
    const build = { playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [] };
    const weapon = { item: { ...item('TEST_SWORD', 'SWORD', 100), lore: ['§7Damage: §c+100'] }, modifiers: defaults.emptyModifiers() };
    const offered = async (mode, id) => {
      const helmet = { item: catalog.armor.find((a) => a.id === id), modifiers: { ...defaults.emptyModifiers(), stars: 10 } };
      return (await optimizer.runOptimizer({ weapon, helmet }, catalog, build, mode, { name: 'Test Dummy', types: ['Undead'] })).slots.helmet.map((r) => r.itemId).sort();
    };
    assert.deepEqual(await offered('archer', 'TERROR_HELMET'), ['HOT_TERROR_HELMET', 'WARDEN_HELMET']);
    assert.deepEqual(await offered('slayer', 'CRIMSON_HELMET'), ['HOT_CRIMSON_HELMET', 'WARDEN_HELMET']);
    assert.ok(!(await offered('archer', 'CRIMSON_HELMET')).includes('HOT_CRIMSON_HELMET'), 'no Crimson line in Archer');
    assert.ok(optimizer.OPTIMIZER_MODES.some((m) => m.id === 'archer') && optimizer.getModeConfig('archer').metric === 'dps');
  });

  // 50ad. Wolfhound's Beast Swipe: a full set, Fragged pieces included, lands every melee hit twice.
  await check("Wolfhound's Beast Swipe lands every melee hit twice", async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const damageSources = await server.ssrLoadModule('/src/lib/damageSources.js');
    const piece = (id, category, lore = []) => ({ item: { id, name: id, tier: 'LEGENDARY', category, lore }, modifiers: defaults.emptyModifiers() });
    const set = (prefix, count = 4) =>
      Object.fromEntries(['helmet', 'chestplate', 'leggings', 'boots'].slice(0, count).map((slot) => [slot, piece(`${prefix}_${slot.toUpperCase()}`, slot.toUpperCase())]));
    const sword = piece('TEST_SWORD', 'SWORD', ['§7Damage: §c+100', '§7Strength: §c+100']);
    const bow = piece('TEST_BOW', 'BOW', ['§7Damage: §c+100']);
    const sourcesFor = (loadout) => damageSources.collectDamageSources(loadout, EMPTY_ITEM_DATA, { attributes: {} });
    const mob = { name: 'Zombie', types: [] };

    const loadout = { ...set('WOLFHOUND'), weapon: sword };
    const sources = await sourcesFor(loadout);
    assert.equal(sources.hasBeastSwipe, true, 'a full Wolfhound set');
    assert.equal((await sourcesFor({ ...set('STARRED_WOLFHOUND'), weapon: sword })).hasBeastSwipe, true, 'Fragged Wolfhound counts');
    assert.equal((await sourcesFor({ ...set('WOLFHOUND', 3), weapon: sword })).hasBeastSwipe, false, 'three pieces do not');

    const dps = finalDamage.computeDpsBreakdown(sources, mob, loadout);
    assert.ok(dps.melee > 0 && Math.abs(dps.beastSwipe - dps.melee) < 1e-6, 'the second hit equals the first');
    const parts = dps.melee + dps.venomous + dps.thunderlord + dps.fireAspect + dps.crimsonSwipe + dps.beastSwipe;
    assert.ok(Math.abs(dps.total - parts) < 1e-6, 'and counts in the total');
    const hits = finalDamage.simulateHitByHit(sources, mob, loadout, null, 100).hits;
    assert.ok(hits.length > 0 && hits.every((h) => h.meleeDamage > 0 && h.beastSwipeDamage === h.meleeDamage), 'the fight simulation hits twice too');
    const bowLoadout = { ...set('WOLFHOUND'), weapon: bow };
    assert.equal(finalDamage.computeDpsBreakdown(await sourcesFor(bowLoadout), mob, bowLoadout).beastSwipe, 0, 'a bow fires no swing');
  });

  // 50af. Crawlers see real pages: every app route (and only those) serves the shell, anything else
  // gets 404.html's real 404, and the sitemap lists exactly the indexed pages (AdSense review 2026-12-30).
  await check('Route rules, 404 page and sitemap match the app', async () => {
    const file = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
    const appRoutes = [...file('../src/App.jsx').matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1]).filter((p) => p !== '*');
    const rules = file('../public/_redirects').split('\n').filter((l) => l.trim() && !l.startsWith('#')).map((l) => l.trim().split(/\s+/));
    assert.ok(rules.every(([, to, status]) => to === '/' && status === '200'), 'every rule serves the shell');
    assert.ok(!rules.some(([from]) => from.includes('*')), 'no catch-all, so unknown URLs 404');
    const shape = (path) => path.replace(/:\w+/g, ':');
    assert.deepEqual(rules.map(([from]) => shape(from)).sort(), appRoutes.map(shape).sort(), '_redirects lists every App.jsx route');
    for (const [from] of rules) {
      const names = from.match(/:\w+/g) || [];
      assert.ok(names.every((n, i) => names.every((m, j) => i === j || !m.startsWith(n))), `${from}: no placeholder name starts another`);
    }
    assert.ok(/<title>Page not found/.test(file('../public/404.html')), '404.html exists');
    const { INDEXED_PAGES, SITE_ORIGIN } = await server.ssrLoadModule('/src/lib/pageMeta.js');
    const locs = [...file('../public/sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    assert.deepEqual(locs.sort(), Object.keys(INDEXED_PAGES).map((p) => SITE_ORIGIN + p).sort(), 'sitemap lists the indexed pages');
    for (const p of Object.keys(INDEXED_PAGES)) assert.ok(appRoutes.includes(p), `indexed page ${p} is a real route`);
    assert.ok(file('../public/robots.txt').includes(`Sitemap: ${SITE_ORIGIN}/sitemap.xml`), 'robots.txt points at the sitemap');
  });

  // 50ag. The optimizer ranks Crimson armor on the same fight the Damage page shows. Its steady DPS
  // left out Crimson Swipe's doubled opening proc, about 8% short on a quick Slayer kill, and its
  // sampled fight spread Swipes as fractions where the page lands them on whole hits.
  await check("The optimizer counts Crimson Swipe's opening proc and agrees with the Damage page", async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const damageSources = await server.ssrLoadModule('/src/lib/damageSources.js');
    const { resolveStartingHp } = await server.ssrLoadModule('/src/lib/mobHp.js');
    const piece = (id, category, lore = []) => ({ item: { id, name: id, tier: 'LEGENDARY', category, lore }, modifiers: defaults.emptyModifiers() });
    const set = (prefix) => Object.fromEntries(['helmet', 'chestplate', 'leggings', 'boots'].map((slot) => [slot, piece(`${prefix}_${slot.toUpperCase()}`, slot.toUpperCase())]));
    const swordWith = (damage) => piece('TEST_SWORD', 'SWORD', [`§7Damage: §c+${damage}`, '§7Strength: §c+100']);
    // Swipe divides by the summed additive %, so the build needs some: Combat Level's.
    const playerStats = { combatLevel: 50 };
    const build = { playerStats, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [] };
    const sourcesFor = (loadout) => damageSources.collectDamageSources(loadout, EMPTY_ITEM_DATA, { attributes: {}, playerStats });
    const modeConfig = optimizer.getModeConfig('slayer');
    const mob = { name: 'Sven Packmaster', types: ['Animal', 'Boss'] };
    const hp = resolveStartingHp(mob.name, false, '');
    // The Damage page walks the whole fight hit by hit (DamageSources.jsx's runSim).
    const pageAverage = async (loadout) =>
      finalDamage.simulateHitByHit(await sourcesFor(loadout), mob, loadout, hp, 100, false, false, finalDamage.MAX_SIMULATED_HITS).averageDps;
    const score = async (loadout) => (await optimizer.computeModeScore(loadout, EMPTY_ITEM_DATA, build, modeConfig, mob)).value;

    const quick = { ...set('FIERY_CRIMSON'), weapon: swordWith(100_000) };
    const steady = finalDamage.computeDpsBreakdown(await sourcesFor(quick), mob, quick).total;
    const page = await pageAverage(quick);
    assert.ok(page > steady, 'the opening Swipe lifts a short fight above the steady number');
    assert.ok(Math.abs((await score(quick)) - page) < 1e-6, 'a short fight scores what the Damage page shows');

    const slow = { ...set('FIERY_CRIMSON'), weapon: swordWith(100) };
    const slowScore = await score(slow);
    assert.ok(Math.abs(slowScore / (await pageAverage(slow)) - 1) < 0.01, 'a long fight is sampled, within 1% of the page');

    const plain = { ...set('TEST_ARMOR'), weapon: swordWith(100_000) };
    assert.ok(Math.abs((await score(plain)) - (await pageAverage(plain))) < 1e-6, 'no Crimson, no change');
  });

  // 50ae. The 2026-12-30 sidegrades land only where they were approved: Slayer and Dungeon/Bow, plus
  // Fragged Warden in Archer from the user's later Archer lines. Berserker and Healer/Tank modes are gone.
  await check('New sidegrades reach Slayer and Dungeon/Bow only', async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const pricing = await server.ssrLoadModule('/src/lib/pricing.js');
    const item = (id, category, strength) => ({ id, name: id, material: 'STONE', category, tier: 'LEGENDARY', lore: [`§7Damage: §c+100`, `§7Strength: §c+${strength}`] });
    const catalog = {
      ...EMPTY_ITEM_DATA,
      weapons: [item('POOCH_SWORD', 'SWORD', 100), item('TORMENTOR', 'SWORD', 400), item('TERMINATOR', 'BOW', 100), item('STARRED_ITEM_SPIRIT_BOW', 'DUNGEON BOW', 400)],
      armor: [
        item('WARDEN_HELMET', 'HELMET', 100), item('STARRED_WARDEN_HELMET', 'HELMET', 400), item('SHADOW_ASSASSIN_HELMET', 'DUNGEON HELMET', 100), item('DIAMOND_NECRON_HEAD', 'DUNGEON HELMET', 400),
        item('CRIMSON_CHESTPLATE', 'CHESTPLATE', 100), item('INFERNAL_CRIMSON_CHESTPLATE', 'CHESTPLATE', 900), item('WOLFHOUND_CHESTPLATE', 'CHESTPLATE', 400), item('STARRED_WOLFHOUND_CHESTPLATE', 'CHESTPLATE', 400),
      ],
    };
    const build = { playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [] };
    const worn = (id, stars = 0) => ({ item: [...catalog.weapons, ...catalog.armor].find((x) => x.id === id), modifiers: { ...defaults.emptyModifiers(), stars } });
    const offered = async (mode, loadout, slot, mob = { name: 'Test Dummy', types: ['Animal'] }) =>
      (await optimizer.runOptimizer(loadout, catalog, build, mode, mob)).slots[slot].map((r) => r.itemId);

    assert.ok((await offered('slayer', { weapon: worn('POOCH_SWORD') }, 'weapon')).includes('TORMENTOR'), 'Slayer: Tormentor in the Sven chain');
    assert.ok((await offered('slayer', { weapon: worn('POOCH_SWORD'), helmet: worn('WARDEN_HELMET') }, 'helmet')).includes('STARRED_WARDEN_HELMET'), 'Slayer: Fragged Warden');
    assert.ok((await offered('archer', { weapon: worn('TERMINATOR'), helmet: worn('WARDEN_HELMET') }, 'helmet')).includes('STARRED_WARDEN_HELMET'), 'Archer too, from its own lines');
    // Wolfhound sits beside Infernal, in the last tier, so a Basic Crimson piece reaches it while Infernal stays a step away.
    const fromBasic = await offered('slayer', { weapon: worn('POOCH_SWORD'), chestplate: worn('CRIMSON_CHESTPLATE') }, 'chestplate');
    assert.ok(fromBasic.includes('WOLFHOUND_CHESTPLATE') && fromBasic.includes('STARRED_WOLFHOUND_CHESTPLATE'), `Wolfhound from Basic Crimson: ${fromBasic}`);
    assert.ok(!fromBasic.includes('INFERNAL_CRIMSON_CHESTPLATE'), 'Infernal still needs the tiers before it');
    assert.deepEqual(optimizer.OPTIMIZER_MODES.filter((m) => m.id.startsWith('dungeon_')).map((m) => m.label), ['Dungeon / Bow', 'Dungeon / Mage Beam', 'Dungeon / Mage Ability']);
    for (const [mode, wanted] of [['dungeon_archer', true]]) {
      const loadout = { weapon: worn('TERMINATOR', 5), helmet: worn('SHADOW_ASSASSIN_HELMET', 5) };
      assert.equal((await offered(mode, loadout, 'helmet')).includes('DIAMOND_NECRON_HEAD'), wanted, `${mode}: Diamond heads`);
      // From a weapon outside every bow line, so each line is walked from its start: Dungeon/Archer
      // ranks Spirit Shortbow below Terminator (user-set 2026-12-30).
      assert.equal((await offered(mode, { weapon: worn('POOCH_SWORD') }, 'weapon')).includes('STARRED_ITEM_SPIRIT_BOW'), wanted, `${mode}: Spirit Shortbow`);
    }
    assert.ok(!(await offered('archer', { weapon: worn('TERMINATOR') }, 'weapon')).includes('STARRED_ITEM_SPIRIT_BOW'), 'Archer keeps its bow list');
    const midas = pricing.lookupCandidateCost({ category: 'Weapon', itemId: 'MIDAS_SWORD', special: 50_000_000 }, { costs: { itemPrices: { MIDAS_SWORD: 1_000_000 } } });
    assert.equal(midas, 51_000_000, "Midas' Sword costs its price plus the 50m Price Paid");
  });

  const loadoutCode = await server.ssrLoadModule('/src/lib/loadoutCode.js');

  // 51. A share link or saved loadout carries the Dungeon class and its level. Before this, only the
  // old mageMode flag was encoded, so an Archer or Berserker build opened as Healer/Tank.
  await check('Share links keep the Dungeon class and level', async () => {
    const code = await loadoutCode.encodeLoadout({ loadout: {}, dungeonClass: 'archer', dungeonClassLevel: 37 });
    const decoded = await loadoutCode.decodeLoadoutCode(code, EMPTY_ITEM_DATA);
    assert.equal(decoded.dungeonClass, 'archer');
    assert.equal(decoded.dungeonClassLevel, 37);
    const legacy = await loadoutCode.decodeLoadoutCode(await loadoutCode.encodeLoadout({ loadout: {}, mageMode: true }), EMPTY_ITEM_DATA);
    assert.equal(legacy.dungeonClass, undefined, 'a link without the class leaves it to the mageMode fallback');
    assert.equal(legacy.mageMode, true);
  });

  // 52. Decoding untrusted links: a crafted blob stops at the size cap instead of inflating to
  // gigabytes, and a short id tried as a blob first fails without an unhandled promise rejection.
  // 53. Blessing of Time caps at 5, in the math as well as the slider; the others keep the shared cap.
  await check('Blessing of Time caps at level 5', () => {
    assert.equal(dungeonBlessing.blessingMaxLevel('time'), 5);
    assert.equal(dungeonBlessing.blessingMaxLevel('power'), dungeonBlessing.BLESSING_MAX_LEVEL);
    const [time] = dungeonBlessing.computeBlessingEffects({ time: 30 }, 1);
    assert.equal(time.label, 'Time Blessing 5');
    assert.equal(time.flat.strength, 4 * 5);
  });

  // 54. A recommended Master Skull tier-up is valued with its Strength multiplier in Master Mode, not
  // by its Magical Power alone, and applying it raises the tier the pipeline reads. Anywhere else the
  // skull does nothing, so it is worth exactly its Magical Power.
  await check('Master Skull recommendations include its Strength in Master Mode', async () => {
    const accessoryOptimizer = await server.ssrLoadModule('/src/lib/accessoryOptimizer.js');
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const loadout = {
      weapon: { item: { id: 'TEST_SWORD', name: 'Test Sword', tier: 'LEGENDARY', category: 'SWORD', lore: ['§7Damage: §c+100', '§7Strength: §c+200'] }, modifiers: defaults.emptyModifiers() },
      accessory: { item: { id: 'WARRIOR', name: 'Warrior' }, modifiers: { ...defaults.emptyAccessoryModifiers(), magicalPower: 500 } },
    };
    const itemData = { ...EMPTY_ITEM_DATA, costs: { itemPrices: {} }, accessoryInnateStats: {} };
    const skull = { id: 'MASTER_SKULL_TIER_7', name: 'Master Skull - Tier 7', rarity: 'LEGENDARY', mpGain: 8, kind: 'upgrade', fromId: 'MASTER_SKULL_TIER_5', nextRecombobulated: false };
    const generic = { id: 'generic-8', name: '+8 Magical Power', mpGain: 8, kind: 'generic' };
    const mob = { name: 'Zombie', types: ['Undead'] };
    const gainFor = async (inDungeon, master) => {
      const build = {
        loadout, useDungeonizedStats: inDungeon, useMasterMode: master, dungeonClass: 'healer_tank', dungeonClassLevel: 0, mageMode: false,
        playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [],
        blessing: { levels: dungeonBlessing.emptyBlessingLevels(), forbiddenBlessingLevel: 0, masterSkullTier: 5, paulBuff: false },
      };
      const mode = inDungeon ? 'dungeon_archer' : 'slayer';
      const { results } = await accessoryOptimizer.evaluateAccessoryCandidates(loadout, itemData, build, mode, mob, [skull, generic]);
      return { skull: results.find((r) => r.id === skull.id), generic: results.find((r) => r.id === generic.id) };
    };
    const master = await gainFor(true, true);
    assert.ok(master.skull.percentIncrease > master.generic.percentIncrease + 1, `skull ${master.skull.percentIncrease}% vs plain MP ${master.generic.percentIncrease}%`);
    assert.deepEqual(master.skull.apply.find((s) => s.type === 'setMasterSkullTier'), { type: 'setMasterSkullTier', tier: 7 });
    for (const [inDungeon, label] of [[true, 'a normal dungeon'], [false, 'outside a dungeon']]) {
      const { skull: sk, generic: gen } = await gainFor(inDungeon, false);
      assert.ok(Math.abs(sk.percentIncrease - gen.percentIncrease) < 1e-9, `in ${label} the skull is worth its Magical Power only`);
    }
  });

  // 55. The skull's Strength reaches the Master Mode totals and no others, and its breakdown line
  // survives even though it is worth nothing outside Master Mode.
  await check('Master Skull Strength applies only in Master Mode', async () => {
    const damageSources = await server.ssrLoadModule('/src/lib/damageSources.js');
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const loadout = { weapon: { item: { id: 'TEST_SWORD', name: 'Test Sword', tier: 'LEGENDARY', category: 'SWORD', lore: ['§7Damage: §c+100', '§7Strength: §c+200'] }, modifiers: defaults.emptyModifiers() } };
    const strengthAt = async (tier) => {
      const sources = await damageSources.collectDamageSources(loadout, EMPTY_ITEM_DATA, {
        useDungeonizedStats: true,
        attributes: {},
        blessing: { levels: dungeonBlessing.emptyBlessingLevels(), forbiddenBlessingLevel: 0, masterSkullTier: tier, paulBuff: false },
      });
      const pick = (dungeon, master) => finalDamage.selectBaseStats(sources, dungeon, master, { name: 'Zombie', types: ['Undead'] }).strength;
      return { sources, normal: pick(false, false), dungeon: pick(true, false), master: pick(true, true) };
    };
    const without = await strengthAt(0);
    const withSkull = await strengthAt(7);
    assert.equal(withSkull.normal, without.normal, 'no effect outside a dungeon');
    assert.equal(withSkull.dungeon, without.dungeon, 'no effect in a normal dungeon');
    assert.equal(Number((withSkull.master / without.master).toFixed(6)), 1.1, 'x1.10 in Master Mode');
    const line = withSkull.sources.baseStatSources.strength.find((e) => e.label === 'Master Skull Tier 7');
    assert.ok(line && line.value === 0 && line.dungeonizedValue === 0 && line.masterDungeonizedValue > 0, 'breakdown line carries the Master amount only');
  });

  // Names are compared against the directory listing, not existsSync: macOS ignores case, Pages doesn't.
  await check('Every catalog item has an icon file', async () => {
    const { getManualIcon, getSkyblockIcon, getWeaponIcon } = await server.ssrLoadModule('/src/lib/icons.js');
    const files = new Set(['manual', 'skyblock', 'vanilla'].flatMap((dir) =>
      readdirSync(new URL(`../public/images/${dir}`, import.meta.url)).map((file) => `/images/${dir}/${file}`)));
    const data = (name) => JSON.parse(readFileSync(new URL(`../../worker/src/data/${name}.json`, import.meta.url), 'utf8'));
    const items = ['weapons', 'armor', 'equipment', 'petItems', 'powerStones'].flatMap(data);
    // Accessory rows only know the id, so there's no material icon to fall back on.
    const accessories = [...data('accessories').map((item) => item.id), ...Object.keys(data('accessoryFamilies').talismans)].map((id) => ({ id }));
    const missing = [...items, ...accessories]
      .filter((item) => ![getManualIcon(item.id), getSkyblockIcon(item.id), getWeaponIcon(item.material)].some((icon) => files.has(icon.split('?')[0])))
      .map((item) => item.id);
    assert.deepEqual(missing, []);
  });

  await check('Share link decoding is capped and leaves no unhandled rejections', async () => {
    const realFetch = globalThis.fetch;
    let unhandled = 0;
    const onUnhandled = () => unhandled++;
    process.on('unhandledRejection', onUnhandled);
    // The Worker fallback for short ids is stubbed out: this check never touches the network.
    globalThis.fetch = async () => new Response('{}', { status: 404 });
    try {
      const zeros = new Blob([new Uint8Array(5_000_000)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      const bomb = new Uint8Array(await new Response(zeros).arrayBuffer());
      let binary = '';
      for (const b of bomb) binary += String.fromCharCode(b);
      const bombCode = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      await assert.rejects(loadoutCode.decodeLoadoutCode(bombCode, EMPTY_ITEM_DATA), /too large/);
      await assert.rejects(loadoutCode.decodeLoadoutCode('Ab3dE9xz', EMPTY_ITEM_DATA));
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(unhandled, 0, 'no unhandled rejections');
    } finally {
      globalThis.fetch = realFetch;
      process.off('unhandledRejection', onUnhandled);
    }
  });

  // 55. A share link carries each item's gemstone socket types (the Optimizer suggested Onyx for a
  // Sapphire-only socket after one), an Accessory slot with Magical Power but no Power Stone (it was
  // dropped whole), and only reforges the catalog knows: the name prints in the link's preview.
  await check('Share links keep gem sockets and a stoneless Accessory slot, and drop unknown reforges', async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const sword = { id: 'TEST_SWORD', name: 'Test Sword', material: 'STONE', category: 'SWORD', tier: 'LEGENDARY', lore: [], gemstone_slots: [{ slot_type: 'JASPER' }] };
    const itemData = { ...EMPTY_ITEM_DATA, weapons: [sword], reforges: { Fabled: {} } };
    const roundTrip = async (loadout) => (await loadoutCode.decodeLoadoutCode(await loadoutCode.encodeLoadout({ loadout }), itemData)).loadout;
    const decoded = await roundTrip({
      weapon: { item: sword, modifiers: { ...defaults.emptyModifiers(), reforge: 'Fabled' } },
      accessory: { item: null, modifiers: { ...defaults.emptyAccessoryModifiers(), magicalPower: 1500 } },
    });
    assert.deepEqual(decoded.weapon.item.gemstone_slots, sword.gemstone_slots);
    assert.equal(decoded.weapon.modifiers.reforge, 'Fabled');
    assert.equal(decoded.accessory?.item, null);
    assert.equal(decoded.accessory?.modifiers.magicalPower, 1500);
    const spoofed = await roundTrip({ weapon: { item: sword, modifiers: { ...defaults.emptyModifiers(), reforge: 'Account flagged, verify at x' } } });
    assert.equal(spoofed.weapon.modifiers.reforge, null, 'a reforge the catalog lacks is dropped');
  });

  // 56. Bracelets are equipment: no Potato Books and no Art of War. They were read as weapons, so 15
  // books and Art of War added 35 Strength and 30 Damage to a Molten Bracelet.
  await check('Bracelets take no Potato Books or Art of War', async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const { getGearType } = await server.ssrLoadModule('/src/lib/gearType.js');
    assert.equal(getGearType('BRACELET'), 'equipment');
    const bracelet = { id: 'MOLTEN_BRACELET', name: 'Molten Bracelet', category: 'BRACELET', tier: 'EPIC', lore: ['§7Strength: §c+20'] };
    const totals = await itemStatTotals.computeItemStatTotals(bracelet, { ...defaults.emptyModifiers(), books: 15, artOfWar: true }, EMPTY_ITEM_DATA, {});
    assert.equal(totals.strength.nonDungeonStarred, 20);
    assert.ok(!totals.damage?.nonDungeonStarred, 'no Damage either');
  });

  // 57. Every "Grants" sentence counts (Reflection has two), with negatives and "and" pairs (Small
  // Brain), while a grant with a condition on it still counts for nothing.
  await check('Enchant stat grants: every sentence, negatives and pairs, never a conditional one', async () => {
    const { parseEnchantStatBonus } = await server.ssrLoadModule('/src/lib/enchantStats.js');
    assert.deepEqual(parseEnchantStatBonus(['§7Grants §b+10✎ Intelligence§7.', '§7Grants §f+5❂ True Defense§7.', '§7When damaged by an arrow, deal 30x your Intelligence.']), { intelligence: 10, true_defense: 5 });
    assert.deepEqual(parseEnchantStatBonus(['§7Grants §c-15✎ Intelligence §7and §a+3❂ True Defense§7.']), { intelligence: -15, true_defense: 3 });
    assert.equal(parseEnchantStatBonus(['§7Grants §a+1❤ Health §7and §a+0.5❂ True Defense §7per digit in your Accessory Power.']), null);
    assert.equal(parseEnchantStatBonus(['§7Grants §c+15❣ Health Regen §7while out of combat.']), null);
    assert.deepEqual(parseEnchantStatBonus(['§7Grants §a+30❈ Defense§7.']), { defense: 30 });
    assert.deepEqual(parseEnchantStatBonus(['§7Gain §a3% §7extra Combat XP. Grants §9+3.7☣ Crit Chance§7.']), { crit_chance: 3.7 }, 'Toxophilite');
  });

  // 58. Optimizer rows are priced and applied as they are scored: an attribute from the level held,
  // a swap with the max stars it is ranked at, gems only where the new item's sockets take them,
  // each weapon once for a two-type mob, and the Flat gain against the row's own baseline.
  await check('Optimizer rows are priced and applied the way they are scored', async () => {
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const costs = {
      itemPrices: { TORMENTOR: 1000 },
      starCosts: { TORMENTOR_5: 200, TORMENTOR_10: 500 },
      attributeCosts: { ruler_animal: 600 },
      attributeCostsByLevel: { ruler_animal: [10, 30, 60, 100, 150, 210, 280, 360, 480, 600] },
    };
    const attribute = (fromLevel) => ({ category: 'Attribute', fromLevel, apply: [{ type: 'setAttributeLevel', id: 'ruler_animal', level: 10 }] });
    assert.equal(pricing.lookupCandidateCost(attribute(9), { costs }), 120, '9 to 10 costs the last level only');
    assert.equal(pricing.lookupCandidateCost(attribute(0), { costs }), 600);
    const swap = (fromStars) => ({ category: 'Weapon', fromStars, apply: [{ type: 'selectItem', slot: 'weapon', item: { id: 'TORMENTOR' } }, { type: 'setStarCount', slot: 'weapon', count: 10 }] });
    assert.equal(pricing.lookupCandidateCost(swap(0), { costs }), 1500, 'a swap ranked at 10 stars pays for them');
    assert.equal(pricing.lookupCandidateCost(swap(5), { costs }), 1300, 'stars already held come off');

    const weapon = (id, slotType) => ({ id, name: id, material: 'STONE', category: 'SWORD', tier: 'LEGENDARY', lore: ['§7Damage: §c+100', '§7Strength: §c+100'], gemstone_slots: [{ slot_type: slotType }] });
    const build = { playerStats: {}, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [] };
    const worn = { weapon: { item: weapon('CLEAVER', 'JASPER'), modifiers: { ...defaults.emptyModifiers(), gemstones: [{ gem: 'JASPER', tier: 'perfect' }] } } };
    const rowsFor = async (tormentorSocket, types) => {
      const catalog = { ...EMPTY_ITEM_DATA, weapons: [weapon('CLEAVER', 'JASPER'), weapon('TORMENTOR', tormentorSocket)] };
      return (await optimizer.runOptimizer(worn, catalog, build, 'slayer', { name: 'Test Dummy', types })).slots.weapon.filter((r) => r.itemId === 'TORMENTOR');
    };
    const refused = await rowsFor('RUBY', ['Animal']);
    assert.equal(refused.length, 1);
    assert.ok(!refused[0].apply.some((step) => step.type === 'setGemstone'), 'a Ruby-only socket gets no Jasper');
    const kept = await rowsFor('JASPER', ['Animal']);
    assert.ok(kept[0].apply.some((step) => step.type === 'setGemstone' && step.gem === 'JASPER'), 'a Jasper socket keeps it');
    assert.equal((await rowsFor('JASPER', ['Undead', 'Animal'])).length, 1, 'the zombie and wolf chains share Tormentor, listed once');
  });

  // 59. Infused Dragon's Crit Damage reaches the player's own Ender Dragon, not only Chimera's copy.
  await check("Infused Dragon adds to the Ender Dragon's Crit Damage", async () => {
    const damageSourcesModule = await server.ssrLoadModule('/src/lib/damageSources.js');
    const pet = { item: { id: 'ENDER_DRAGON_EPIC', petId: 'ENDER_DRAGON', name: 'Ender Dragon', tier: 'EPIC' }, modifiers: { level: 100 } };
    const critDamage = async (perks) =>
      (await damageSourcesModule.collectDamageSources({ pet }, EMPTY_ITEM_DATA, { attributes: {}, playerStats: {}, essencePerks: perks })).baseStats.crit_damage || 0;
    assert.equal((await critDamage({ edrag_cd: 5 })) - (await critDamage({})), 10);
  });

  // 60. Berserker's First Hit multiplier is the opening hit's alone: a Venomous tick never gets it.
  await check("Venomous ticks leave out Berserker's First Hit multiplier", () => {
    const sources = {
      venomousProc: { percent: 10 },
      additiveNonConditional: [],
      additiveConditional: [],
      abilityMultiplicative: [{ id: 'first-hit', value: 2, firstHitOnly: true }, { id: 'other', value: 1.5 }],
    };
    const proc = finalDamage.computeVenomousProcDamage(sources, { name: 'Zombie', types: ['Undead'] }, 1000);
    assert.equal(proc.multiplicativeMultiplier, 1.5);
  });

  // 61. Importing an account clears the armor and equipment slots it has empty, and the pet when it
  // has none, so a previously imported account's gear can't linger in them.
  await check('An import clears the slots the account has empty', async () => {
    const { loadout } = await hypixelImport.mapHypixelImportToLoadout({ armor: {}, equipment: {}, pets: [], weapons: [] }, EMPTY_ITEM_DATA, {});
    for (const slot of ['helmet', 'chestplate', 'leggings', 'boots', 'necklace', 'cloak', 'belt', 'gloves', 'pet']) {
      assert.equal(loadout[slot], null, `${slot} is cleared`);
    }
    assert.ok(!('weapon' in loadout), 'the weapon is a pick, so no weapon leaves it as it was');
    const unticked = await hypixelImport.mapHypixelImportToLoadout({ armor: {}, equipment: {}, pets: [], weapons: [] }, EMPTY_ITEM_DATA, { excludedSlots: new Set(['gloves']) });
    assert.ok(!('gloves' in unticked.loadout), 'an unticked slot is left alone');
  });

  // 62. Star caps follow Hypixel's own star costs (upgrade_costs, user-confirmed 2026-12-30): 48
  // items with costs were unstarrable, so an imported star became a Master Star, and Reaper and
  // Unstable Dragon were capped at 10 where Hypixel lists 5. Elite counts against every Boss.
  await check("Star caps match Hypixel's star costs, and Elite reaches every Boss", async () => {
    const fs = await import('node:fs');
    const mismatched = [];
    for (const file of ['weapons', 'armor', 'equipment']) {
      const raw = JSON.parse(fs.readFileSync(new URL(`../../worker/src/data/${file}.json`, import.meta.url), 'utf8'));
      for (const item of Array.isArray(raw) ? raw : Object.values(raw)[0]) {
        if (!item.upgrade_costs?.length) continue;
        const cap = starring.getMaxStarsForItem(item);
        if (cap !== item.upgrade_costs.length) mismatched.push(`${item.id} ${cap}/${item.upgrade_costs.length}`);
      }
    }
    assert.deepEqual(mismatched, []);
    const damageSourcesModule = await server.ssrLoadModule('/src/lib/damageSources.js');
    const sources = await damageSourcesModule.collectDamageSources({}, EMPTY_ITEM_DATA, { attributes: { elite: 10 }, playerStats: {} });
    const elite = sources.additiveConditional.find((e) => e.id === 'attr-elite');
    for (const mob of [{ name: 'Atoned Horror', types: ['Undead', 'Boss'] }, { name: 'Necron', types: ['Undead', 'Boss'] }]) {
      assert.ok(finalDamage.conditionMatchesMob(elite.condition, mob), `${mob.name} counts`);
    }
    assert.ok(!finalDamage.conditionMatchesMob(elite.condition, { name: 'Zombie', types: ['Undead'] }), 'a plain mob does not');
  });

  // 63. Low performance mode can't pause an animated image, so each animated mob render has a still
  // first frame that getMobModelIcon swaps in. A new animated render needs one too: draw frame 0 onto
  // the full canvas (Pillow: Image.open(f).seek(0), then save as WEBP) into mob_images/still/.
  await check('Every animated mob image has a still copy for low performance mode', async () => {
    const fs = await import('node:fs');
    const { ANIMATED_MOB_IMAGES, getMobModelIcon } = await server.ssrLoadModule('/src/lib/mobIcons.js');
    const dir = new URL('../public/images/mob_images/', import.meta.url);
    const isAnimated = (file) => {
      const head = fs.readFileSync(file).subarray(0, 21);
      return head.toString('ascii', 12, 16) === 'VP8X' && (head[20] & 0x02) !== 0;
    };
    const animated = fs.readdirSync(dir).filter((f) => f.endsWith('.webp') && isAnimated(new URL(f, dir)));
    assert.deepEqual(animated.sort(), [...ANIMATED_MOB_IMAGES].sort());
    for (const f of animated) assert.ok(!isAnimated(new URL(`still/${f}`, dir)), `${f} has a still copy`);
    assert.equal(getMobModelIcon('Ashfang', true), '/images/mob_images/still/ashfang.webp');
    assert.equal(getMobModelIcon('Ashfang'), '/images/mob_images/ashfang.webp');
  });

  // 64. Several Kuudra power tiers can share one gear-lines box (Slayer's helmet, Diana's armor,
  // user-set 2026-12-30). The tier lock still offers only the next power tier once the worn piece's
  // stars are maxed, and a non-Kuudra drop in a shared box (Mythos) is never held behind those stars.
  await check('Kuudra tiers sharing a box still unlock one at a time, and Mythos is not locked behind them', async () => {
    const fs = await import('node:fs');
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const read = (file) => {
      const raw = JSON.parse(fs.readFileSync(new URL(`../../worker/src/data/${file}.json`, import.meta.url), 'utf8'));
      return Array.isArray(raw) ? raw : Object.values(raw)[0];
    };
    const catalog = { ...EMPTY_ITEM_DATA, weapons: read('weapons'), armor: read('armor'), equipment: read('equipment') };
    const find = (id) => [...catalog.weapons, ...catalog.armor, ...catalog.equipment].find((i) => i.id === id);
    const wear = (id, stars = 0) => ({ item: find(id), modifiers: { ...defaults.emptyModifiers(), stars } });
    const build = { playerStats: { combatLevel: 50 }, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [] };
    const others = { chestplate: wear('SHADOW_ASSASSIN_CHESTPLATE'), leggings: wear('SHADOW_ASSASSIN_LEGGINGS'), boots: wear('SHADOW_ASSASSIN_BOOTS') };
    const kuudraRows = async (helmet, stars) => {
      const r = await optimizer.runOptimizer({ weapon: wear('REAPER_SWORD'), helmet: wear(helmet, stars), ...others }, catalog, build, 'slayer', { name: 'Revenant Horror', types: ['Undead', 'Boss'] });
      return r.slots.helmet.map((x) => x.itemId).filter((id) => /CRIMSON_HELMET$/.test(id));
    };
    // Hot, Fiery and Burning Crimson share Slayer's second helmet box.
    assert.deepEqual(await kuudraRows('CRIMSON_HELMET', 0), [], 'nothing until the worn piece is maxed');
    assert.deepEqual(await kuudraRows('HOT_CRIMSON_HELMET', 10), ['BURNING_CRIMSON_HELMET'], 'Hot steps to Burning, in its own box');
    assert.deepEqual(await kuudraRows('FIERY_CRIMSON_HELMET', 10), ['INFERNAL_CRIMSON_HELMET']);
    // Diana: Mythos Helmet shares the Hot Crimson box. Boosted so it would win wherever it is offered.
    const mythos = find('MYTHOS_HELMET');
    const boosted = { ...catalog, armor: catalog.armor.map((i) => (i === mythos ? { ...i, lore: ['§7Strength: §c+5000', ...i.lore] } : i)) };
    const griffin = { item: { id: 'GRIFFIN_LEGENDARY', petId: 'GRIFFIN', name: 'Griffin', tier: 'LEGENDARY' }, modifiers: { ...defaults.emptyPetModifiers(), level: 100 } };
    const r = await optimizer.runOptimizer(
      { weapon: wear('SWORD_OF_REVELATIONS'), helmet: wear('CRIMSON_HELMET', 0), ...others, pet: griffin },
      boosted, build, 'diana', { name: 'Minos Inquisitor', types: ['Elusive', 'Humanoid', 'Mythological'] },
    );
    assert.ok(r.slots.helmet.some((x) => x.itemId === 'MYTHOS_HELMET'), 'Mythos offered from an unstarred Crimson helmet');
  });

  // 65. Item Quality for every dungeon mob drop (user-set 2026-12-30): the 67 Hypixel tables, floor 1
  // equal to what the catalog prints, the optimizer scoring a suggested drop at floor 10 quality 50
  // and applying the same, and Kalhuiki Mask (a tribe mask, not a dungeon drop) left out.
  await check('Dungeon mob drops use their floor and quality tables', async () => {
    const fs = await import('node:fs');
    const defaults = await server.ssrLoadModule('/src/lib/defaultModifiers.js');
    const tables = JSON.parse(fs.readFileSync(new URL('../src/lib/tieredStats.json', import.meta.url), 'utf8'));
    const read = (file) => {
      const raw = JSON.parse(fs.readFileSync(new URL(`../../worker/src/data/${file}.json`, import.meta.url), 'utf8'));
      return Array.isArray(raw) ? raw : Object.values(raw)[0];
    };
    const catalog = { ...EMPTY_ITEM_DATA, weapons: read('weapons'), armor: read('armor'), equipment: read('equipment') };
    const find = (id) => [...catalog.weapons, ...catalog.armor].find((i) => i.id === id);
    assert.equal(Object.keys(tables).length, 67);
    assert.ok(!tieredArmorStats.isTieredArmorStatItem('KALHUIKI_MASK') && tieredArmorStats.isTieredArmorStatItem('MACHINE_GUN_BOW'));
    let compared = 0;
    for (const [id, stats] of Object.entries(tables)) {
      const item = find(id);
      if (!item) continue; // Skeleton Lord Bow isn't in the catalog
      for (const stat of Object.keys(stats)) {
        assert.equal(tieredArmorStats.computeTieredPristineStat(id, stat, 1, 0), starring.parseBaseStatValue(item.lore, stat), `${id} ${stat}: floor 1 is what the catalog prints`);
        compared++;
      }
    }
    assert.ok(compared > 180, `${compared} stats compared`);
    assert.equal(tieredArmorStats.computeTieredPristineStat('SKELETON_MASTER_CHESTPLATE', 'defense', null, 50), 63, 'quality without a floor reads floor 1: ceil(42 x 1.5)');
    assert.equal(tieredArmorStats.computeTieredPristineStat('CRYPT_BOW', 'strength', 10, 50), 75, "a one-value table holds on every floor");
    assert.equal(recombobulator.getDisplayTier(find('SKELETON_MASTER_CHESTPLATE'), { baseStatBoostPercentage: 50 }), 'LEGENDARY');

    const wear = (id, stars = 0) => ({ item: find(id), modifiers: { ...defaults.emptyModifiers(), stars } });
    const build = { playerStats: { combatLevel: 50, catacombsLevel: 50 }, attributes: {}, miscStats: {}, essencePerks: {}, bestiaryMaxedMobs: [] };
    const loadout = { weapon: wear('TERMINATOR'), chestplate: wear('SHADOW_ASSASSIN_CHESTPLATE') };
    const r = await optimizer.runOptimizer(loadout, catalog, build, 'dungeon_archer', { name: 'Zombie', types: ['Undead'] });
    const row = r.slots.chestplate.find((x) => x.itemId === 'SKELETON_MASTER_CHESTPLATE');
    assert.ok(row, `Skeleton Master offered: ${r.slots.chestplate.map((x) => x.itemId)}`);
    assert.deepEqual(row.apply.find((s) => s.type === 'setItemQuality'), { type: 'setItemQuality', slot: 'chestplate', itemTier: 10, baseStatBoostPercentage: 50 });
    assert.ok(applyResult.canApplyPurely(row), 'the planner can apply it too');
    const after = applyResult.applyResultToState({ loadout }, row, catalog);
    assert.equal(after.loadout.chestplate.modifiers.itemTier, 10);
    assert.equal(after.loadout.chestplate.modifiers.baseStatBoostPercentage, 50);
    // Not on a piece that isn't a mob drop.
    const sa = applyResult.applyResultToState({ loadout }, { apply: [{ type: 'setItemQuality', slot: 'chestplate', itemTier: 10, baseStatBoostPercentage: 50 }] }, catalog);
    assert.equal(sa.loadout.chestplate.modifiers.itemTier, null);

    // Share links keep both.
    const code = await loadoutCode.encodeLoadout({ loadout: after.loadout });
    const decoded = await loadoutCode.decodeLoadoutCode(code, catalog);
    assert.equal(decoded.loadout.chestplate.modifiers.itemTier, 10);
    assert.equal(decoded.loadout.chestplate.modifiers.baseStatBoostPercentage, 50);
  });
} finally {
  await server.close();
}

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  console.log(`${r.ok ? '✓' : '✗'} ${r.name}`);
  if (!r.ok) console.error(`    ${r.err.message}`);
}
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length > 0 ? 1 : 0);

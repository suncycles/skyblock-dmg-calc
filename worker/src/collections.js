// Every collection with its total and its final tier's requirement: "The One" scales with how many
// are maxed, the Optimizer names which one to max next, and Redstone sizes the Accessory Bag
// (frontend/src/lib/accessorySlots.js). `collectionsResource` is Hypixel's collections resource
// (amountRequired per tier); `members` is the profile's members map.
//
// All of those go by the co-op's collections, not the player's own (user direction 2026-12-14), and
// the API only has each member's share, so they are added up. That includes members who left: a
// co-op with one member remaining shows more maxed in game than that member has alone.
//
// Someone who hides their collections leaves a gap in the sum, so only then does the highest tier in
// unlocked_coll_tiers (always visible) raise the total to what that tier needs. It isn't used
// otherwise because old profiles unlocked some tiers back when they needed less. Checked against the
// enchant's own "You have N collections maxed" lore on real co-ops.
//
// null when nobody on the profile shares their collections.
export function listCollections(collectionsResource, members) {
  const all = Object.values(members || {});
  const hidden = all.some((m) => !m.collection);
  if (all.every((m) => !m.collection)) return null;
  const unlockedTiers = new Set(hidden ? all.flatMap((m) => m.player_data?.unlocked_coll_tiers || []) : []);
  const list = [];
  for (const category of Object.values(collectionsResource?.collections || {})) {
    for (const [id, meta] of Object.entries(category.items || {})) {
      const tiers = meta.tiers || [];
      if (tiers.length === 0) continue;
      const total = all.reduce((sum, m) => sum + (m.collection?.[id] || 0), 0);
      const unlocked = tiers.findLast((t) => unlockedTiers.has(`${id}_${t.tier}`))?.amountRequired || 0;
      list.push({ id, name: meta.name || id, amount: Math.max(total, unlocked), max: tiers.at(-1).amountRequired });
    }
  }
  return list;
}

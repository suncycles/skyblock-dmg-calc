import { STAT_LABELS } from './reforgeData';

// Some enchants grant a flat/percent stat bonus per level (e.g. "Increases Crit Damage by
// 10%.", "Grants +3 Health.") - parsed generically from the two real NEU-REPO phrasings
// rather than a hardcoded per-enchant table, so any stat-granting enchant picks this up for
// free. Returns null for anything that doesn't resolve to one fixed number on one known stat
// (e.g. Cayenne's Magical-Power-scaled bonus, which this calculator has no input for).
function stripToPlainText(loreLines) {
  return loreLines
    .join(' ')
    .replace(/§./g, '')
    .replace(/[^\x00-\x7F]/g, '') // drop decorative glyphs (❤ ☠ ❈ ✎ etc.)
    .replace(/\s+/g, ' ')
    .trim();
}

function findStatKeyByLabel(label) {
  const target = label.trim().toLowerCase();
  return Object.keys(STAT_LABELS).find((key) => STAT_LABELS[key].label.toLowerCase() === target) || null;
}

export function parseEnchantStatBonus(descriptionLines) {
  if (!descriptionLines || descriptionLines.length === 0) return null;
  const text = stripToPlainText(descriptionLines);

  // Two-stat phrasing (e.g. Overload: "Increases Crit Damage by 1% and Crit Chance by 1%.").
  let m = /Increases ([A-Za-z ]+?) by ([\d.]+)% and ([A-Za-z ]+?) by ([\d.]+)%/i.exec(text);
  if (m) {
    const result = {};
    const key1 = findStatKeyByLabel(m[1]);
    const key2 = findStatKeyByLabel(m[3]);
    if (key1 && STAT_LABELS[key1].isPercent) result[key1] = parseFloat(m[2]);
    if (key2 && STAT_LABELS[key2].isPercent) result[key2] = (result[key2] || 0) + parseFloat(m[4]);
    if (Object.keys(result).length > 0) return result;
  }

  m = /Increases ([A-Za-z ]+?) by ([\d.]+)%/i.exec(text);
  if (m) {
    const statKey = findStatKeyByLabel(m[1]);
    if (statKey && STAT_LABELS[statKey].isPercent) return { [statKey]: parseFloat(m[2]) };
  }

  // Every "Grants" sentence, one stat or two ("Grants -15 Intelligence and +3 True Defense."), so
  // Reflection's two sentences both count. A sentence is all or nothing: one condition on it
  // ("per digit in your Accessory Power", "while out of combat") leaves a label that is no stat.
  const grants = {};
  for (const sentence of text.split(/\.(?:\s+|$)/)) {
    m = /^Grants ([+-][\d.]+) ([A-Za-z ]+?)(?: and ([+-][\d.]+) ([A-Za-z ]+?))?$/i.exec(sentence.trim());
    if (!m) continue;
    const parts = m[3] ? [[m[1], m[2]], [m[3], m[4]]] : [[m[1], m[2]]];
    const keys = parts.map(([, label]) => findStatKeyByLabel(label));
    // Crit Chance is the one percent stat granted this way (Toxophilite, user-confirmed 2026-12-30).
    if (keys.some((key) => !key || (STAT_LABELS[key].isPercent && key !== 'crit_chance'))) continue;
    keys.forEach((key, i) => (grants[key] = (grants[key] || 0) + parseFloat(parts[i][0])));
  }
  return Object.keys(grants).length > 0 ? grants : null;
}

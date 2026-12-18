// The last confirmed Hypixel import, so the toolbar's Loadouts button can reopen it. The profile
// itself and the picks made on it are kept for this visit only; after a reload just who it was is
// left, and the page fetches the profile again.
const LAST_IMPORT_KEY = 'skydmgLastImport';
let thisVisit = null;

// `who` is { uuid, username, profileId }.
export function rememberImport(who, raw, picks) {
  thisVisit = { ...who, raw, picks };
  localStorage.setItem(LAST_IMPORT_KEY, JSON.stringify(who));
}

export function loadLastImport() {
  if (thisVisit) return thisVisit;
  try {
    const who = JSON.parse(localStorage.getItem(LAST_IMPORT_KEY) || 'null');
    return who?.uuid ? who : null;
  } catch {
    return null;
  }
}

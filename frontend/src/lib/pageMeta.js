// What search engines see per page. Only these pages are indexed and listed in public/sitemap.xml
// (the verify harness keeps the two in step). Every other screen - the item, enchant, reforge,
// gemstone and pet pickers, mostly Hypixel's own item text, plus settings screens and personal
// share links - is noindex, and AdSense Auto ads excludes the same paths (AdSense's replicated
// content policy, 2026-12-30).
export const SITE_ORIGIN = 'https://skydmg.dev';
export const DEFAULT_TITLE = 'SkyDmg - Skyblock Damage Calculator';
export const DEFAULT_DESCRIPTION = 'Build a Hypixel Skyblock loadout, pick a mob and see where every point of your damage comes from.';

export const INDEXED_PAGES = {
  '/': { title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION },
  '/damage-sources': { title: 'Damage Breakdown - SkyDmg', description: 'Every source behind your Final Damage, per hit and per second.' },
  '/optimizer': { title: 'Damage Optimizer - SkyDmg', description: 'Upgrades ranked by damage per coin, for Slayer, Dungeons, Diana and more.' },
  '/compare': { title: 'Compare Loadouts - SkyDmg', description: 'Put loadouts side by side and see which one hits harder.' },
  '/hypixel-import': { title: 'Import from Hypixel - SkyDmg', description: 'Load your real gear from Hypixel by username.' },
  '/tutorial': { title: 'Tutorial - SkyDmg', description: 'How to build a loadout, pick a target and read your damage.' },
  '/examples': { title: 'Example Builds - SkyDmg', description: 'Builds from early game to endgame, ready to open and tweak.' },
  '/resources': { title: 'Calculations - SkyDmg', description: 'How SkyDmg works out damage, with worked comparisons between real items.' },
  '/credits': { title: 'Credits - SkyDmg', description: 'Where SkyDmg gets its item, price and mob data.' },
  '/privacy': { title: 'Privacy - SkyDmg', description: 'What SkyDmg stores and what it sends.' },
  '/patches': { title: 'Patches - SkyDmg', description: 'Every change to SkyDmg, newest first.' },
  '/contact': { title: 'Contact - SkyDmg', description: 'Join the SkyDmg Discord or report a bug, a wrong number or a missing item.' },
};

function setHeadTag(selector, create, attr, value) {
  let el = document.head.querySelector(selector);
  if (!el) {
    el = create();
    document.head.appendChild(el);
  }
  el.setAttribute(attr, value);
}

// Sets the title, description, robots and canonical tags for a path. Canonical always names
// skydmg.dev, so www and skydmg.pages.dev (kept up for saved builds) don't count as copies.
export function applyPageMeta(pathname) {
  const page = INDEXED_PAGES[pathname];
  document.title = page?.title || DEFAULT_TITLE;
  const meta = (name) => () => Object.assign(document.createElement('meta'), { name });
  setHeadTag('meta[name="description"]', meta('description'), 'content', page?.description || DEFAULT_DESCRIPTION);
  setHeadTag('meta[name="robots"]', meta('robots'), 'content', page ? 'index, follow' : 'noindex, follow');
  setHeadTag('link[rel="canonical"]', () => Object.assign(document.createElement('link'), { rel: 'canonical' }), 'href', `${SITE_ORIGIN}${pathname}`);
}

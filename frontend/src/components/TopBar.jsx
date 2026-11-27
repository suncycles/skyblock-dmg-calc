import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { getPageLabel } from '../lib/pageTitles';
import { ENTRY_DISMISSED_KEY, SHOW_ENTRY_EVENT } from '../lib/entryScreen';
import { useItemData } from '../context/ItemDataContext';
import { useBuild } from '../context/BuildContext';

// Build tools (Compare/Optimize/Import) first, then the reference pages.
const MENU_SECTIONS = [
  {
    title: 'Build',
    links: [
      { to: '/hypixel-import', label: 'Import from Hypixel', icon: '/images/manual/cmd.webp' },
      { to: '/compare', label: 'Compare', icon: '/images/manual/Armor_Stand.webp' },
      { to: '/optimizer', label: 'Damage Optimizer', icon: '/images/manual/dmg.webp' },
    ],
  },
  {
    title: 'Guides',
    links: [
      { to: '/tutorial', label: 'Tutorial', icon: '/images/manual/tutorial_icon.webp' },
      { to: '/examples', label: 'Examples', icon: '/images/manual/Armor_Stand.webp' },
      { to: '/resources', label: 'Calculations', icon: '/images/manual/calculations_icon.webp' },
    ],
  },
];

// Persistent (survives browser restarts, unlike entryScreen.js's ENTRY_DISMISSED_KEY which is
// sessionStorage-scoped) - tracks whether this browser has ever opened the app before, so the
// "check the menu/Tutorial" nudge below only ever shows once, on a genuinely first visit.
const FIRST_LAUNCH_KEY = 'skydmgFirstLaunchSeen';

// The game-version notice stays until dismissed, once per browser. A new key per notice, so people who
// closed an earlier one still see it.
const NOTICE_SEEN_KEY = 'skydmgNotice0273UpdatedSeen';

// Stacking: the bar (z-[1100]), the drawer's scrim (z-[1100]) and the drawer itself (z-[1110]) sit
// above everything on the page, the Armor/Equipment Options dialogs (z-[999]) included - the app
// chrome has to win, since it's how you navigate away.
//
// Single persistent top bar, mounted once at the App root (see App.jsx) so it's present on every
// route without each page re-declaring it. Deliberately a plain modern navbar rather than the
// chunky Minecraft chest-GUI bevel used everywhere below it - the contrast reads as "app chrome"
// vs. "in-game panel". Solid, not translucent: the bar and the drawer sit ON TOP of the page, and
// at any alpha the scrolled content underneath reads through them.
export default function TopBar() {
  const { pathname } = useLocation();
  const pageLabel = getPageLabel(pathname);
  const { undo, redo, canUndo, canRedo } = useBuild();
  const { alphaChanges, setAlphaChanges } = useItemData();
  const [menuOpen, setMenuOpen] = useState(false);
  const [showFirstLaunchHint, setShowFirstLaunchHint] = useState(
    () => localStorage.getItem(FIRST_LAUNCH_KEY) !== '1',
  );
  const [showNotice, setShowNotice] = useState(() => localStorage.getItem(NOTICE_SEEN_KEY) !== '1');

  function dismissNotice() {
    localStorage.setItem(NOTICE_SEEN_KEY, '1');
    setShowNotice(false);
  }

  // Closes the drawer on any navigation (a menu link, the brand, or Back/browser nav) rather than
  // requiring every nav item to remember to close it itself.
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  function dismissFirstLaunchHint() {
    localStorage.setItem(FIRST_LAUNCH_KEY, '1');
    setShowFirstLaunchHint(false);
  }

  // Opening the menu at all counts as "found it" - no need to keep nudging once they've seen
  // what's inside (the Tutorial link among it).
  function handleMenuToggle() {
    setMenuOpen((v) => !v);
    if (showFirstLaunchHint) dismissFirstLaunchHint();
  }

  // "Home" means the actual landing page (the SkyCrypt-style username-entry gate,
  // components/EntryScreen.jsx), not the loadout grid - un-dismisses it so a fresh page load
  // shows it again, and fires SHOW_ENTRY_EVENT so an already-mounted Landing.jsx (navigating to
  // "/" while already on "/" is a no-op) shows it immediately too.
  function handleBrandClick() {
    sessionStorage.removeItem(ENTRY_DISMISSED_KEY);
    window.dispatchEvent(new Event(SHOW_ENTRY_EVENT));
  }

  return (
    <>
      {/* fixed (not sticky) - sticky's top:0 still lets the bar get dragged along during
          rubber-band overscroll past the top of the page, briefly revealing blank space above it
          since it's the very first element in the document. fixed pins it to the viewport
          regardless of scroll/overscroll; App.jsx adds matching top padding to the routed content
          below to compensate for the space this no longer reserves in normal flow. */}
      <header className="fixed top-0 inset-x-0 z-[1100] bg-[rgb(16,17,22)] border-b border-white/10">
        <div className="max-w-[900px] mx-auto px-4 h-12 flex items-center gap-2.5">
          <div className="relative shrink-0 -ml-1.5">
            <button
              type="button"
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={menuOpen}
              onClick={handleMenuToggle}
              className="w-8 h-8 flex items-center justify-center text-white/70 hover:text-white hover:bg-white/10 rounded-md transition-colors cursor-pointer"
            >
              <StackIcon open={menuOpen} />
              {showFirstLaunchHint && (
                <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              )}
            </button>
            {showNotice && !menuOpen && <NoticeBubble onDismiss={dismissNotice} />}
          </div>
          <Link
            to="/"
            onClick={handleBrandClick}
            className="flex items-center gap-2 text-[15px] font-extrabold tracking-tight text-white hover:opacity-80 transition-opacity shrink-0"
          >
            <img src="/icons/favicon.webp" alt="" className="w-[18px] h-[18px] shrink-0 pixelated" />
            SkyDmg
          </Link>
          {pageLabel && (
            <>
              {/* The brand itself deliberately opens the entry screen (see handleBrandClick), so
                  it can't double as "back to my build" - without this crumb there was no one-click
                  way back to the loadout grid from any picker. A plain Link to "/" leaves
                  ENTRY_DISMISSED_KEY alone, so Landing renders the grid. */}
              <span className="text-white/25 text-sm select-none">/</span>
              <Link
                to="/"
                className="hidden sm:inline text-[13px] font-medium text-white/50 hover:text-white transition-colors shrink-0"
              >
                Loadout
              </Link>
              <span className="hidden sm:inline text-white/25 text-sm select-none">/</span>
              <span className="min-w-0 text-[13px] font-medium text-white/65 truncate">{pageLabel}</span>
            </>
          )}
          {/* Fills the space between the crumbs and the nav and centers itself in it, so it never
              covers either; the crumbs truncate first on a narrow screen. */}
          <div className="flex-1 flex justify-center">
            <label
              className={`flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-semibold whitespace-nowrap cursor-pointer select-none transition-colors ${
                alphaChanges ? 'bg-amber-400/15 text-amber-300' : 'text-white/55 hover:text-white/80'
              }`}
              title="Preview the upcoming update's changes before they go live"
            >
              <input type="checkbox" checked={alphaChanges} onChange={(e) => setAlphaChanges(e.target.checked)} className="accent-amber-400 cursor-pointer" />
              <span className="hidden lg:inline">Toggle Alpha Changes (Sven T5)</span>
              <span className="hidden md:inline lg:hidden">Alpha (Sven T5)</span>
              <span className="md:hidden">Alpha</span>
            </label>
          </div>
          <nav className="flex items-center gap-4 text-[12px] font-medium shrink-0">
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Undo"
                title="Undo"
                disabled={!canUndo}
                onClick={undo}
                className={`w-7 h-7 flex items-center justify-center rounded-md transition-colors ${
                  canUndo ? 'text-white/70 hover:text-white hover:bg-white/10 cursor-pointer' : 'text-white/20 cursor-not-allowed'
                }`}
              >
                <UndoIcon />
              </button>
              <button
                type="button"
                aria-label="Redo"
                title="Redo"
                disabled={!canRedo}
                onClick={redo}
                className={`w-7 h-7 flex items-center justify-center rounded-md transition-colors ${
                  canRedo ? 'text-white/70 hover:text-white hover:bg-white/10 cursor-pointer' : 'text-white/20 cursor-not-allowed'
                }`}
              >
                <RedoIcon />
              </button>
            </div>
            {/* Damage carries the emphasis, not Credits - it's the app's whole point, and the
                previous weighting had the least-used link rendered boldest. */}
            {pathname === '/damage-sources' ? (
              <span className="font-bold text-white/60 cursor-default">Damage</span>
            ) : (
              <Link to="/damage-sources" className="font-bold text-white hover:text-white/80 transition-colors">
                Damage
              </Link>
            )}
            {pathname === '/credits' ? (
              <span className="text-white/30 cursor-default">Credits</span>
            ) : (
              <Link to="/credits" className="hidden sm:inline text-white/50 hover:text-white transition-colors">
                Credits
              </Link>
            )}
          </nav>
        </div>
      </header>

      {menuOpen && (
        <div
          className="fixed inset-0 z-[1100] bg-black/50 backdrop-blur-[1px]"
          onClick={() => setMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside
        // The shadow only while open: parked off-screen it still fell across the page's left edge.
        className={`fixed left-0 top-0 z-[1110] h-full w-72 max-w-[80vw] bg-[rgb(16,17,22)] border-r border-white/10 transition-transform duration-300 ease-out ${
          menuOpen ? 'translate-x-0 shadow-[8px_0_24px_rgba(0,0,0,0.4)]' : '-translate-x-full'
        }`}
      >
        <div className="h-12 px-4 flex items-center justify-between border-b border-white/10">
          <span className="text-[13px] font-bold uppercase tracking-wide text-white/70">Menu</span>
          <button
            type="button"
            aria-label="Close menu"
            onClick={() => setMenuOpen(false)}
            className="w-7 h-7 flex items-center justify-center text-white/60 hover:text-white hover:bg-white/10 rounded-md transition-colors cursor-pointer"
          >
            ✕
          </button>
        </div>
        <nav className="p-2 flex flex-col gap-0.5 overflow-y-auto">
          {MENU_SECTIONS.map((section) => (
            <div key={section.title} className="flex flex-col gap-0.5">
              <span className="px-3 pt-3 pb-1 text-[11px] font-bold uppercase tracking-wide text-white/35">
                {section.title}
              </span>
              {section.links.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  className="flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-[14px] font-medium text-white/80 hover:text-white hover:bg-white/10 transition-colors"
                >
                  <img src={item.icon} alt="" className="w-5 h-5 shrink-0 pixelated" />
                  {item.label}
                </Link>
              ))}
            </div>
          ))}
        </nav>
      </aside>
    </>
  );
}

function UndoIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M3 5v4h4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.5 9a6 6 0 1 1 1.8 4.3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
    </svg>
  );
}

function RedoIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M15 5v4h-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M14.5 9a6 6 0 1 0-1.8 4.3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
    </svg>
  );
}

// A thought bubble trailing off the menu button: two small circles lead from the button to the cloud.
function NoticeBubble({ onDismiss }) {
  return (
    <div className="absolute left-0 top-full pointer-events-none select-none" role="status">
      <span className="absolute left-[15px] top-[3px] w-1.5 h-1.5 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.5)]" />
      <span className="absolute left-[21px] top-[10px] w-2.5 h-2.5 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.5)]" />
      <div className="pointer-events-auto absolute left-[18px] top-[21px] flex items-start gap-2 whitespace-nowrap rounded-[20px] bg-white px-3.5 py-2 text-neutral-900 shadow-[0_4px_14px_rgba(0,0,0,0.55)]">
        <div className="flex flex-col leading-tight">
          <span className="text-[12px] font-semibold">Updated to 0.27.3 (MF Rework)!</span>
        </div>
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onDismiss}
          className="-mr-1 -mt-0.5 w-5 h-5 flex items-center justify-center rounded-full text-neutral-400 hover:text-neutral-900 hover:bg-neutral-200 text-[14px] leading-none cursor-pointer"
        >
          ×
        </button>
      </div>
    </div>
  );
}

function StackIcon({ open }) {
  if (open) {
    return (
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M4 4L14 14M14 4L4 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M2.5 4.5H15.5M2.5 9H15.5M2.5 13.5H15.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

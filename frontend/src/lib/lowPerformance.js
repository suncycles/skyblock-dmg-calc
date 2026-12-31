// Low performance mode turns off every animation and transition (index.css). Touch devices start
// with it on (the same test as TooltipContext's isTouchDevice); a toggle in the top bar is remembered.
const LOW_PERFORMANCE_KEY = 'skydmgLowPerformance';

export function initialLowPerformance() {
  const stored = localStorage.getItem(LOW_PERFORMANCE_KEY);
  if (stored != null) return stored === '1';
  return window.matchMedia('(hover: none)').matches;
}

export function applyLowPerformance(on, remember = false) {
  document.documentElement.toggleAttribute('data-low-perf', on);
  if (remember) localStorage.setItem(LOW_PERFORMANCE_KEY, on ? '1' : '0');
}

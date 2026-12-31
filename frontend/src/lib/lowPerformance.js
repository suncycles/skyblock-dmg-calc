import { useSyncExternalStore } from 'react';

// Low performance mode turns off every animation and transition (index.css), and keeps the Hub
// backdrop and theme instead of switching them to the target mob's zone (PageBackground.jsx).
// Touch devices start with it on (the same test as TooltipContext's isTouchDevice); a toggle in
// the top bar is remembered.
const LOW_PERFORMANCE_KEY = 'skydmgLowPerformance';
const CHANGE_EVENT = 'skydmg-low-performance';

export function initialLowPerformance() {
  const stored = localStorage.getItem(LOW_PERFORMANCE_KEY);
  if (stored != null) return stored === '1';
  return window.matchMedia('(hover: none)').matches;
}

export function applyLowPerformance(on, remember = false) {
  document.documentElement.toggleAttribute('data-low-perf', on);
  if (remember) localStorage.setItem(LOW_PERFORMANCE_KEY, on ? '1' : '0');
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange) {
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => window.removeEventListener(CHANGE_EVENT, onChange);
}

const isOn = () => document.documentElement.hasAttribute('data-low-perf');

export function useLowPerformance() {
  return useSyncExternalStore(subscribe, isOn);
}

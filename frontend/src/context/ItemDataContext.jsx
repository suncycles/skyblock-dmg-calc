import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { WORKER_BASE_URL } from '../lib/apiConfig';
import { applyAlphaCatalog } from '../lib/alphaSvenT5';

const EMPTY = { weapons: [], armor: [], equipment: [], enchants: {}, costs: {}, lastFetched: null };

// The top bar's "Toggle Alpha Changes" switch for the not-yet-live update (Sven T5). Lives here
// because it swaps the catalog itself (lib/alphaSvenT5.js); everything downstream reads the
// overlaid catalog's `alphaChanges` flag, so the live rules stay the default until it merges.
const ALPHA_CHANGES_KEY = 'skydmgAlphaChanges';

const ItemDataContext = createContext(null);

function describeStatus(data) {
  const date = data.lastFetched ? new Date(data.lastFetched).toLocaleString() : 'unknown';
  return `Item data: from shared cache, ${date} (${data.weapons.length} weapons, ${data.armor.length} armor)`;
}

export function ItemDataProvider({ children }) {
  const [itemData, setItemData] = useState(EMPTY);
  const [status, setStatus] = useState('Item data: not loaded');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [alphaChanges, setAlphaChangesState] = useState(() => localStorage.getItem(ALPHA_CHANGES_KEY) === 'true');
  const setAlphaChanges = useCallback((value) => {
    setAlphaChangesState(!!value);
    localStorage.setItem(ALPHA_CHANGES_KEY, String(!!value));
  }, []);
  const shownItemData = useMemo(() => (alphaChanges ? applyAlphaCatalog(itemData) : itemData), [itemData, alphaChanges]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setStatus('Loading...');
    try {
      const res = await fetch(`${WORKER_BASE_URL}/api/items`);
      if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
      const data = await res.json();
      setItemData(data);
      setStatus(describeStatus(data));
    } catch (err) {
      console.error('Failed to load item data:', err);
      setError(err.message);
      setStatus('Item data: fetch failed (see console)');
    } finally {
      setLoading(false);
    }
  }, []);

  const refresh = useCallback(async () => {
    setStatus('Refreshing...');
    try {
      // Re-reads the catalog, skipping the browser's cached copy. POST /api/refresh is admin-only.
      const res = await fetch(`${WORKER_BASE_URL}/api/items`, { cache: 'reload' });
      if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
      const data = await res.json();
      setItemData(data);
      setStatus(describeStatus(data));
    } catch (err) {
      console.error('Failed to refresh item data:', err);
      setStatus('Item data: refresh failed (see console)');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <ItemDataContext.Provider value={{ itemData: shownItemData, status, loading, error, refresh, alphaChanges, setAlphaChanges }}>
      {children}
    </ItemDataContext.Provider>
  );
}

export function useItemData() {
  const ctx = useContext(ItemDataContext);
  if (!ctx) throw new Error('useItemData must be used within ItemDataProvider');
  return ctx;
}

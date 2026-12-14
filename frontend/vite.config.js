import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Changes whenever any item icon does. Cloudflare and browsers cache /images/ for a week, and a missing
// icon is cached as index.html, so lib/icons.js puts this in every item icon URL.
const iconHash = createHash('sha256');
for (const dir of ['gemstones', 'manual', 'reforgestones', 'skyblock', 'vanilla']) {
  for (const file of readdirSync(new URL(`public/images/${dir}`, import.meta.url)).sort()) {
    iconHash.update(`${dir}/${file}`).update(readFileSync(new URL(`public/images/${dir}/${file}`, import.meta.url)));
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    // Baked in at build time (not runtime "now") - shown as a "Latest
    // deploy" footer so it's obvious in prod whether a change actually
    // shipped, without needing to check the Pages dashboard.
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __ICON_VERSION__: JSON.stringify(iconHash.digest('hex').slice(0, 8)),
  },
  build: {
    rollupOptions: {
      output: {
        // Default chunking splits every src/lib and src/context module that's shared between the
        // eager Landing bundle and a lazy page into its OWN tiny chunk (measured: ~20 separate
        // requests, many under 1KB, just to render Landing) - each one is a real network round
        // trip on the deployed site, and every page navigation that touches a not-yet-loaded lib
        // module pays for another. None of these files are large or independently cacheable in a
        // way that benefits from staying split (they all change together on every deploy anyway,
        // same as the rest of the app), so folding them into one "shared" chunk trades zero bytes
        // for far fewer requests - the dominant cost on a real network, not the byte count.
        manualChunks(id) {
          if (id.includes('/src/lib/') || id.includes('/src/context/')) return 'shared';
        },
      },
    },
  },
});

// Cloudflare Pages Function - gives /import/:username links a preview with the player's profile,
// Magical Power and Skyblock Level. Same idea as ../loadout/[code].js.
import { WORKER_BASE_URL } from '../../src/lib/apiConfig.js';
import { withPreview } from '../_preview.js';

// Same shape the Worker accepts. Anything else keeps the generic preview, so a link can't put
// arbitrary text in a SkyDmg embed.
const USERNAME_RE = /^[A-Za-z0-9_]{1,16}$/;

// Only link unfurlers get the stats. Looking them up costs a Hypixel request, and a real visitor is
// about to run the same import in the browser anyway.
const UNFURLER_RE = /bot|preview|facebookexternalhit|whatsapp|cardyb|iframely|embedly/i;

// Unfurlers give up on slow pages, so a slow lookup falls back to the line without stats.
const LOOKUP_TIMEOUT_MS = 4000;

export function buildImportDescription(username, data) {
  return [
    `${data?.username || username} needs to get their damage up.`,
    data?.profile && `🏷️ Profile: ${data.profile.cute_name}`,
    // 0 when the account hides its inventory, so left out rather than shown.
    data?.accessory?.magicalPower && `🔮 Magical Power: ${data.accessory.magicalPower.toLocaleString('en-US')}`,
    data?.skills?.skyblock && `⭐ Skyblock Level: ${data.skills.skyblock}`,
  ]
    .filter(Boolean)
    .join('\n');
}

export async function onRequestGet({ request, params, env }) {
  const shell = await env.ASSETS.fetch(request);
  const { username } = params;
  if (!USERNAME_RE.test(username)) return shell;

  let data = null;
  if (UNFURLER_RE.test(request.headers.get('User-Agent') || '')) {
    // The Worker rate-limits by caller, and from here it would see Cloudflare's shared address, so
    // the visitor's own is passed along with the secret that lets the Worker trust it.
    const headers = env.PREVIEW_KEY
      ? { 'X-SkyDmg-Preview-Key': env.PREVIEW_KEY, 'X-SkyDmg-Client-IP': request.headers.get('CF-Connecting-IP') || '' }
      : {};
    data = await fetch(`${WORKER_BASE_URL}/api/hypixel/import?username=${username}`, { headers, signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) })
      .then((r) => r.json())
      .catch(() => null);
    if (data?.code === 'invalid_username') return shell;
  }

  return withPreview(shell, {
    title: 'SkyDmg - Skyblock Damage Optimizer',
    description: buildImportDescription(username, data),
    url: request.url,
  });
}

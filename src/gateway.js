// Sprites connector gateway. The Sprite never holds a provider key: every call goes
// through http://sprite.internal/v1/gateway/<provider>/<connection_id>/<path> and the
// gateway attaches the credential on the way out.

const GATEWAY = process.env.SPRITES_GATEWAY || 'http://sprite.internal/v1/gateway';

let cache = null;
let cachedAt = 0;

export async function listConnectors() {
  if (cache && Date.now() - cachedAt < 60_000) return cache;
  const res = await fetch(`${GATEWAY}/list`);
  if (!res.ok) throw new Error(`gateway list failed: ${res.status}`);
  cache = await res.json();
  cachedAt = Date.now();
  return cache;
}

// Returns the base URL for a ready connection of one of the given providers, or null.
export async function connectorBase(...providers) {
  const list = await listConnectors();
  for (const p of providers) {
    const c = (list.connections || []).find((x) => x.provider === p);
    if (c) {
      const id = c.id || c.connection_id;
      const scopes = Array.isArray(c.scopes) ? c.scopes : c.scopes ? String(c.scopes).split(/[ ,]+/) : [];
      return { provider: p, id, base: c.gateway_base_url || c.base_url || `${GATEWAY}/${p}/${id}`, scopes, account: c.provider_account_name || null };
    }
  }
  return null;
}

export async function connectorSummary() {
  try {
    const list = await listConnectors();
    return (list.connections || []).map((c) => ({
      provider: c.provider,
      name: c.provider === 'box' ? 'Box' : c.provider === 'gemini' ? 'Google Gemini' : (c.display_name || c.provider),
      scopes: Array.isArray(c.scopes) ? c.scopes : c.scopes ? String(c.scopes).split(/[ ,]+/) : [],
    }));
  } catch {
    return [];
  }
}

export function gatewayUrl() {
  return GATEWAY;
}

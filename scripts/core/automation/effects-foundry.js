/**
 * Foundry-side glue for the automation engines.
 *
 * automateDocumentData() runs the right engine for the current system on item or
 * actor source data, then materializePendingEffects() creates the companion
 * effect Items (Aura payloads, selfEffects, "apply to target" links) in a world
 * folder and swaps their placeholders for real UUIDs. Anything that can't be
 * created is stripped so the document still validates.
 */

import { automatePf2eItem, automatePf2eActor, effectItemSource, PENDING_PREFIX } from './pf2e-rules.js';
import { automateDnd5eItem, automateDnd5eActor } from './dnd5e-effects.js';

const FOLDER_NAME = 'Cfer Automation Effects';
const PF2E_LIKE = new Set(['pf2e', 'sf2e']);

function collectPending(data) {
  const out = [];
  const take = (doc) => { if (Array.isArray(doc?.__cferPending)) { out.push(...doc.__cferPending); delete doc.__cferPending; } };
  take(data);
  for (const it of data?.items || []) take(it);
  return out;
}

/** Remove every reference to a placeholder that never got a real Item. */
export function stripPending(data) {
  const scrub = (item) => {
    const sys = item?.system;
    if (!sys) return;
    if (typeof sys.selfEffect?.uuid === 'string' && sys.selfEffect.uuid.startsWith(PENDING_PREFIX)) delete sys.selfEffect;
    if (Array.isArray(sys.rules)) {
      for (const r of sys.rules) {
        if (r?.key === 'Aura' && Array.isArray(r.effects)) r.effects = r.effects.filter(e => !String(e?.uuid || '').startsWith(PENDING_PREFIX));
      }
    }
    if (typeof sys.description?.value === 'string') {
      sys.description.value = sys.description.value.replace(/\n?<p>[^<]*@UUID\[__cfer:[^\]]+\]\{[^}]*\}<\/p>/g, '');
    }
  };
  delete data.__cferPending;
  scrub(data);
  for (const it of data?.items || []) { delete it.__cferPending; scrub(it); }
  return data;
}

async function ensureFolder() {
  const existing = game.folders?.find(f => f.type === 'Item' && f.name === FOLDER_NAME);
  if (existing) return existing.id;
  try {
    const f = await Folder.create({ name: FOLDER_NAME, type: 'Item', color: '#4b2a7a' });
    return f?.id ?? null;
  } catch { return null; }
}

/**
 * Create the pending effect Items and rewrite placeholders in `data` (item or actor source).
 * @returns {Promise<number>} number of effect Items created
 */
export async function materializePendingEffects(data, { createItems } = {}) {
  const pending = collectPending(data);
  if (!pending.length) return 0;
  const make = createItems || (async (sources) => {
    const folder = await ensureFolder();
    return Item.createDocuments(sources.map(s => ({ ...s, folder })));
  });
  const map = new Map();
  // Pending effects can reference each other (a timed effect that carries an Aura);
  // create in order and resolve earlier placeholders before each create.
  for (const p of pending) {
    let src = effectItemSource(p);
    let json = JSON.stringify(src);
    for (const [id, uuid] of map) json = json.split(PENDING_PREFIX + id).join(uuid);
    src = JSON.parse(json);
    if (json.includes(PENDING_PREFIX)) {
      for (const r of src.system.rules) if (r.key === 'Aura') r.effects = (r.effects || []).filter(e => !String(e.uuid).startsWith(PENDING_PREFIX));
    }
    try {
      const [doc] = await make([src]);
      if (doc?.uuid) map.set(p.id, doc.uuid);
    } catch (err) {
      console.warn('[Cfer Automation] could not create effect', p.name, err);
    }
  }
  let json = JSON.stringify(data);
  for (const [id, uuid] of map) json = json.split(PENDING_PREFIX + id).join(uuid);
  const resolved = JSON.parse(json);
  for (const k of Object.keys(data)) delete data[k];
  Object.assign(data, resolved);
  stripPending(data);
  return map.size;
}

/**
 * Run automation for the active system on item or actor source data, in place.
 * Safe to call on any system: unknown systems are left untouched.
 */
export async function automateDocumentData(data, { systemId = game.system?.id, kind = data?.items ? 'actor' : 'item', materialize = true } = {}) {
  let summary = { added: 0 };
  try {
    if (PF2E_LIKE.has(systemId)) {
      summary = kind === 'actor' ? automatePf2eActor(data) : automatePf2eItem(data);
    } else if (systemId === 'dnd5e') {
      summary = kind === 'actor' ? automateDnd5eActor(data) : automateDnd5eItem(data);
    } else {
      return summary;
    }
    if (materialize && PF2E_LIKE.has(systemId)) summary.effectsCreated = await materializePendingEffects(data);
    else stripPending(data);
  } catch (err) {
    console.warn('[Cfer Automation] automation skipped:', err);
    stripPending(data);
  }
  if (summary.added || summary.effectsCreated) console.log('[Cfer Automation]', data?.name, summary);
  return summary;
}

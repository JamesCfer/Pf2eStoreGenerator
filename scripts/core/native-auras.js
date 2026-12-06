/**
 * Native D&D 5e auras — stands in for the Active Auras module (dnd5e has no
 * aura support). Effects built by automation/dnd5e-effects.js carry
 * flags.cfer.aura; this copies them onto tokens inside the radius and removes
 * the copies when the token moves out. Does nothing when Active Auras is active.
 */

const FLAG = 'cfer';

export function auraApplies(aura, sourceDisposition, targetDisposition, isSelf) {
  if (isSelf) return !aura.ignoreSelf;
  if (aura.aura === 'Allies') return sourceDisposition === targetDisposition;
  if (aura.aura === 'Enemy') return sourceDisposition !== targetDisposition;
  return true;
}

function distance(a, b) {
  const grid = canvas.grid;
  if (typeof grid.measurePath === 'function') return grid.measurePath([a.center, b.center]).distance;
  return grid.measureDistance(a.center, b.center);
}

function auraEffectsOf(token) {
  const out = [];
  for (const e of token.actor?.allApplicableEffects?.() ?? token.actor?.effects ?? []) {
    const aura = e.flags?.[FLAG]?.aura;
    if (aura && !e.disabled) out.push({ effect: e, aura });
  }
  return out;
}

function copyData(effect) {
  const data = effect.toObject();
  delete data._id;
  data.transfer = false;
  data.flags = { [FLAG]: { automation: true, auraFrom: effect.uuid } };
  return data;
}

async function sync() {
  if (!canvas?.ready || !canvas.scene) return;
  const tokens = canvas.tokens.placeables.filter(t => t.actor);
  const wanted = new Map(tokens.map(t => [t.actor.id, new Map()]));
  for (const src of tokens) {
    for (const { effect, aura } of auraEffectsOf(src)) {
      for (const tgt of tokens) {
        const isSelf = tgt === src;
        if (!auraApplies(aura, src.document.disposition, tgt.document.disposition, isSelf)) continue;
        if (!isSelf && distance(src, tgt) > aura.radius) continue;
        wanted.get(tgt.actor.id).set(effect.uuid, effect);
      }
    }
  }
  for (const tgt of tokens) {
    const want = wanted.get(tgt.actor.id);
    const have = tgt.actor.effects.filter(e => e.flags?.[FLAG]?.auraFrom);
    const haveKeys = new Set(have.map(e => e.flags[FLAG].auraFrom));
    const stale = have.filter(e => !want.has(e.flags[FLAG].auraFrom)).map(e => e.id);
    const fresh = [...want].filter(([uuid]) => !haveKeys.has(uuid)).map(([, e]) => copyData(e));
    if (stale.length) await tgt.actor.deleteEmbeddedDocuments('ActiveEffect', stale);
    if (fresh.length) await tgt.actor.createEmbeddedDocuments('ActiveEffect', fresh);
  }
}

export function registerNativeAuras() {
  if (globalThis.__cferNativeAuras) return;
  globalThis.__cferNativeAuras = true;

  const isCopy = e => !!e.flags?.[FLAG]?.auraFrom;
  let timer = null;
  const queue = () => {
    if (game.modules.get('active-auras')?.active || !game.users.activeGM?.isSelf) return;
    clearTimeout(timer);
    timer = setTimeout(() => sync().catch(err => console.warn('[Cfer Auras] sync failed', err)), 150);
  };

  Hooks.on('canvasReady', queue);
  Hooks.on('createToken', queue);
  Hooks.on('deleteToken', queue);
  Hooks.on('updateToken', (_t, change) => {
    if ('x' in change || 'y' in change || 'disposition' in change) queue();
  });
  for (const hook of ['createActiveEffect', 'updateActiveEffect', 'deleteActiveEffect']) {
    Hooks.on(hook, e => { if (!isCopy(e)) queue(); });
  }

  Hooks.once('ready', () => {
    const proto = CONFIG.ActiveEffect.documentClass.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'isSuppressed');
    if (!desc?.get) return;
    Object.defineProperty(proto, 'isSuppressed', {
      configurable: true,
      get() {
        const aura = this.flags?.[FLAG]?.aura;
        if (aura?.ignoreSelf && !game.modules.get('active-auras')?.active) return true;
        return desc.get.call(this);
      },
    });
  });
}

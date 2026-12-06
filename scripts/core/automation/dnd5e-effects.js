/**
 * D&D 5e (dnd5e 4.x/5.x) automation.
 *
 * Fills in what a generated item or NPC feature needs to work on the sheet:
 *   - Active Effects (transfer) for constant benefits: AC, saves, checks, skills,
 *     attack/damage, spell DC, resistances/immunities, speeds, senses, advantage.
 *   - Aura effects tagged for the Active Auras module, applied natively by core/native-auras.js when it is absent.
 *   - Activities for features whose text has a save or a damage roll, so the
 *     button on the sheet rolls the right thing instead of a blank utility card.
 *
 * Pure: no Foundry globals.
 */

import { slugify, plainText, sentences } from './text.js';

const MODE = { CUSTOM: 0, MULTIPLY: 1, ADD: 2, DOWNGRADE: 3, UPGRADE: 4, OVERRIDE: 5 };

const SKILLS = { acrobatics: 'acr', 'animal handling': 'ani', arcana: 'arc', athletics: 'ath',
  deception: 'dec', history: 'his', insight: 'ins', intimidation: 'itm', investigation: 'inv',
  medicine: 'med', nature: 'nat', perception: 'prc', performance: 'prf', persuasion: 'per',
  religion: 'rel', 'sleight of hand': 'slt', stealth: 'ste', survival: 'sur' };
const ABILITIES = { strength: 'str', dexterity: 'dex', constitution: 'con', intelligence: 'int', wisdom: 'wis', charisma: 'cha' };
const DAMAGE = ['acid', 'bludgeoning', 'cold', 'fire', 'force', 'lightning', 'necrotic', 'piercing',
  'poison', 'psychic', 'radiant', 'slashing', 'thunder'];
const CONDITIONS = ['blinded', 'charmed', 'deafened', 'exhaustion', 'frightened', 'grappled',
  'incapacitated', 'invisible', 'paralyzed', 'petrified', 'poisoned', 'prone', 'restrained', 'stunned', 'unconscious'];

function change(key, mode, value) { return { key, mode, value: String(value), priority: 20 }; }
function signed(n) { return (n >= 0 ? '+' : '') + n; }

function bonusChanges(n, phrase, { ownWeapon }) {
  const p = phrase.toLowerCase();
  const out = [];
  if (/\b(armor class|ac)\b/.test(p)) out.push(change('system.attributes.ac.bonus', MODE.ADD, signed(n)));
  let abilityHit = false;
  for (const [word, abl] of Object.entries(ABILITIES)) {
    if (new RegExp(`\\b${word}\\b[^,.]*?\\b(saving throws?|saves?)\\b`).test(p)) { out.push(change(`system.abilities.${abl}.bonuses.save`, MODE.ADD, signed(n))); abilityHit = true; }
    else if (new RegExp(`\\b${word}\\b[^,.]*?\\bchecks?\\b`).test(p) && !Object.keys(SKILLS).some(s => p.includes(s))) { out.push(change(`system.abilities.${abl}.bonuses.check`, MODE.ADD, signed(n))); abilityHit = true; }
  }
  if (!abilityHit && /\b(saving throws?|saves)\b/.test(p)) out.push(change('system.bonuses.abilities.save', MODE.ADD, signed(n)));
  let skillHit = false;
  for (const [word, sk] of Object.entries(SKILLS)) {
    if (new RegExp(`\\b${word}\\b`).test(p) && !(word === 'perception' && /passive perception/.test(p))) { out.push(change(`system.skills.${sk}.bonuses.check`, MODE.ADD, signed(n))); skillHit = true; }
  }
  if (/passive perception/.test(p)) out.push(change('system.skills.prc.bonuses.passive', MODE.ADD, signed(n)));
  if (!skillHit && !abilityHit && /\bability checks?\b/.test(p)) out.push(change('system.bonuses.abilities.check', MODE.ADD, signed(n)));
  if (!skillHit && /\bskill checks?\b/.test(p)) out.push(change('system.bonuses.abilities.skill', MODE.ADD, signed(n)));
  if (/\binitiative\b/.test(p)) out.push(change('system.attributes.init.bonus', MODE.ADD, signed(n)));
  if (/\bspell save dc|\bspell dc|\bsave dc of (your|its) spells/.test(p)) out.push(change('system.bonuses.spell.dc', MODE.ADD, signed(n)));
  const spellAtk = /\bspell attack/.test(p);
  const atk = /\battack rolls?\b|\battacks?\b/.test(p.replace(/spell attack rolls?/g, ''));
  const dmg = /\bdamage rolls?\b|\bdamage\b/.test(p);
  if (ownWeapon && (atk || dmg)) return [...out, { magicalBonus: n }];
  const melee = /\bmelee\b/.test(p), ranged = /\branged\b/.test(p);
  const kinds = melee && !ranged ? ['mwak'] : ranged && !melee ? ['rwak'] : ['mwak', 'rwak'];
  if (atk) kinds.forEach(k => out.push(change(`system.bonuses.${k}.attack`, MODE.ADD, signed(n))));
  if (spellAtk) ['msak', 'rsak'].forEach(k => out.push(change(`system.bonuses.${k}.attack`, MODE.ADD, signed(n))));
  if (dmg && !/\bspell\b/.test(p)) kinds.forEach(k => out.push(change(`system.bonuses.${k}.damage`, MODE.ADD, signed(n))));
  return out;
}

function sentenceChanges(s, opts) {
  const t = s.toLowerCase();
  const out = [];
  for (const m of t.matchAll(/([+-]\s?\d+)\s+bonus\s+to\s+([^.;]+?)(?=[.;]|\bwhile\b|\bwhen\b|$)/g)) {
    out.push(...bonusChanges(Number(m[1].replace(/\s/g, '')), m[2], opts));
  }
  for (const m of t.matchAll(/\bbonus to ([a-z ,]+?) (?:rolls? |checks? |saving throws? )?(?:equal to|of) \+?(\d+)/g)) {
    out.push(...bonusChanges(Number(m[2]), m[1], opts));
  }
  const res = t.match(/\bresistan(?:ce|t) to ([a-z ,]+?) damage\b/);
  if (res && !/\bnonmagical\b/.test(res[1])) DAMAGE.filter(d => res[1].includes(d)).forEach(d => out.push(change('system.traits.dr.value', MODE.ADD, d)));
  const imm = t.match(/\bimmun(?:e|ity) to ([a-z ,]+?) damage\b/);
  if (imm) DAMAGE.filter(d => imm[1].includes(d)).forEach(d => out.push(change('system.traits.di.value', MODE.ADD, d)));
  const vul = t.match(/\bvulnerab(?:le|ility) to ([a-z ,]+?) damage\b/);
  if (vul) DAMAGE.filter(d => vul[1].includes(d)).forEach(d => out.push(change('system.traits.dv.value', MODE.ADD, d)));
  const ci = t.match(/\b(?:can't be|cannot be|immune to (?:being |the )?)\s*((?:[a-z]+(?:, | or | and |, or |, and ))*[a-z]+)(?: condition)?/);
  if (ci) CONDITIONS.filter(c => new RegExp(`\\b${c}\\b`).test(ci[1])).forEach(c => out.push(change('system.traits.ci.value', MODE.ADD, c)));
  const dv = t.match(/\bdarkvision (?:out )?to a range of (\d+) feet|\bdarkvision (?:out to |with a range of )?(\d+) (?:feet|ft)|\b(\d+)[- ]f(?:oo|ee)t darkvision/);
  if (dv) out.push(change('system.attributes.senses.ranges.darkvision', MODE.UPGRADE, dv[1] || dv[2] || dv[3]));
  for (const sense of ['blindsight', 'tremorsense', 'truesight']) {
    const m = t.match(new RegExp(`\\b${sense} (?:out )?(?:to a range of |with a range of |out to )?(\\d+) (?:feet|ft)`));
    if (m) out.push(change(`system.attributes.senses.ranges.${sense}`, MODE.UPGRADE, m[1]));
  }
  const walk = t.match(/\b(?:walking )?speed (?:increases|is increased) by (\d+) feet|\b\+(\d+) (?:feet|ft\.?) to (?:your|its) (?:walking )?speed/);
  if (walk) out.push(change('system.attributes.movement.walk', MODE.ADD, '+' + (walk[1] || walk[2])));
  for (const mv of ['fly', 'swim', 'climb', 'burrow']) {
    const re1 = new RegExp(`\\b(?:a |an )?${mv}(?:ing)? speed (?:of |equal to )?(\\d+) feet`);
    const re2 = new RegExp(`\\b(\\d+)[- ]f(?:oo|ee)t ${mv}(?:ing)? speed`);
    const m = t.match(re1) || t.match(re2);
    if (m) out.push(change(`system.attributes.movement.${mv}`, MODE.UPGRADE, m[1]));
    else if (new RegExp(`\\b${mv}(?:ing)? speed equal to (?:your|its) walking speed`).test(t)) out.push(change(`system.attributes.movement.${mv}`, MODE.UPGRADE, '@attributes.movement.walk'));
  }
  const score = t.match(/\byour (strength|dexterity|constitution|intelligence|wisdom|charisma) score (?:is|becomes|changes to) (\d+)/);
  if (score) out.push(change(`system.abilities.${ABILITIES[score[1]]}.value`, MODE.UPGRADE, score[2]));
  const adv = t.match(/\b(advantage|disadvantage) on ([^.;]+?)(?=[.;]|\bmade\b|\bagainst\b|$)/);
  if (adv && !/\battack rolls? against (it|you|the wearer)\b|\bagainst (it|you)\b/.test(t)) {
    const v = adv[1] === 'advantage' ? 1 : -1;
    const phrase = adv[2];
    let hit = false;
    for (const [word, sk] of Object.entries(SKILLS)) if (new RegExp(`\\b${word}\\b`).test(phrase)) { out.push(change(`system.skills.${sk}.roll.mode`, MODE.UPGRADE, v)); hit = true; }
    for (const [word, abl] of Object.entries(ABILITIES)) {
      if (new RegExp(`\\b${word}\\b[^,]*\\bsaving throws?\\b`).test(phrase)) { out.push(change(`system.abilities.${abl}.save.roll.mode`, MODE.UPGRADE, v)); hit = true; }
      else if (!hit && new RegExp(`\\b${word}\\b[^,]*\\bchecks?\\b`).test(phrase)) { out.push(change(`system.abilities.${abl}.check.roll.mode`, MODE.UPGRADE, v)); hit = true; }
    }
    if (/\binitiative\b/.test(phrase)) out.push(change('system.attributes.init.roll.mode', MODE.UPGRADE, v));
    if (/\bconcentration\b/.test(phrase)) out.push(change('system.attributes.concentration.roll.mode', MODE.UPGRADE, v));
    if (!hit && /\bsaving throws?\b/.test(phrase) && !/\bagainst\b/.test(t.slice(adv.index))) {
      Object.values(ABILITIES).forEach(abl => out.push(change(`system.abilities.${abl}.save.roll.mode`, MODE.UPGRADE, v)));
    }
  }
  return out;
}

function auraOf(s) {
  const t = s.toLowerCase();
  const m = t.match(/\b(allies|ally|creatures?|each creature|enemies|hostile creatures|friendly creatures|you and (?:your )?allies|each (?:friendly|hostile) creature)\b[^.]*?\bwithin (\d+) (?:feet|ft)/)
    || t.match(/\b(\d+)-foot (?:aura|radius|emanation)\b[^.]*?\b(allies|creatures|enemies)\b/);
  if (!m) return null;
  const who = isNaN(Number(m[1])) ? m[1] : m[2];
  const radius = Number(isNaN(Number(m[1])) ? m[2] : m[1]);
  const aura = /enem|hostile/.test(who) ? 'Enemy' : /all(y|ies)|friendly|of (?:your|its) choice/.test(who + t) ? 'Allies' : 'All';
  return { radius, aura, ignoreSelf: !/\byou and\b|\bincluding (?:you|yourself|itself)\b/.test(t) };
}

/* ── Activities for NPC features ─────────────────────────────── */

function rid(seed) {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let h = 0;
  for (const c of String(seed)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  let out = '';
  for (let i = 0; i < 16; i++) { h = (h * 1103515245 + 12345) >>> 0; out += chars[h % chars.length]; }
  return out;
}

function damageParts(t) {
  const parts = [];
  const re = /(?:\d+\s*\()?(\d+)d(\d+)\s*(?:([+-])\s*(\d+))?\)?\s+(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)?\s*damage/g;
  for (const m of t.matchAll(re)) {
    if ([4, 6, 8, 10, 12, 20].includes(Number(m[2]))) {
      parts.push({ number: Number(m[1]), denomination: Number(m[2]), bonus: m[3] ? `${m[3] === '-' ? '-' : ''}${m[4]}` : '', types: m[5] ? [m[5]] : [], custom: { enabled: false, formula: '' }, scaling: { mode: '', number: 1 } });
    }
  }
  return parts;
}

function baseActivity(type, seed, extra) {
  return {
    _id: rid(seed), type, name: '', img: null,
    activation: { type: 'action', value: 1, condition: '', override: false },
    consumption: { scaling: { allowed: false }, spellSlot: true, targets: [] },
    description: {}, duration: { units: 'inst', concentration: false, override: false },
    effects: [], flags: {}, range: { units: 'self', override: false },
    target: { template: { contiguous: false, units: 'ft', stationary: false }, affects: { choice: false }, override: false, prompt: true },
    uses: { spent: 0, recovery: [] }, sort: 0,
    visibility: { level: {}, requireAttunement: false, requireIdentification: false, requireMagic: false },
    ...extra,
  };
}

function activityFromText(item, text) {
  const t = text.toLowerCase();
  const name = String(item.name || '').toLowerCase();
  const save = t.match(/\bdc (\d+) (strength|dexterity|constitution|intelligence|wisdom|charisma) saving throw/);
  const parts = damageParts(t);
  const activation = /\bbonus action\b/.test(t) ? { type: 'bonus', value: 1 }
    : /\breaction\b/.test(t) && !/\bsaving throw\b/.test(t.split('reaction')[0]) ? { type: 'reaction', value: 1 }
    : /^legendary|\blegendary action\b/.test(name) ? { type: 'legendary', value: 1 }
    : { type: 'action', value: 1 };
  const template = t.match(/\b(\d+)-foot[- ](cone|line|cube|sphere|radius|emanation|cylinder)/);
  const target = template ? { template: { type: template[2] === 'radius' || template[2] === 'emanation' ? 'radius' : template[2], size: template[1], units: 'ft', contiguous: false, stationary: false }, affects: { type: 'creature', choice: false }, override: false, prompt: true } : undefined;
  if (save) {
    return baseActivity('save', item.name + 'save', {
      activation: { ...activation, condition: '', override: false },
      ...(target ? { target } : {}),
      save: { ability: [ABILITIES[save[2]]], dc: { calculation: '', formula: save[1] } },
      damage: { onSave: /half as much/.test(t) ? 'half' : 'none', parts },
    });
  }
  if (parts.length && /^sneak attack|\bextra\b|\badditional\b/.test(name + ' ' + t)) {
    return baseActivity('damage', item.name + 'dmg', {
      activation: { type: /sneak attack|once (?:per|on each of its) turns?/.test(name + t) ? 'special' : activation.type, value: 1, condition: '', override: false },
      damage: { critical: { allow: true, bonus: '' }, parts },
    });
  }
  const heal = t.match(/\bregains? (?:\d+\s*\()?(\d+)d(\d+)\s*(?:\+\s*(\d+))?\)? hit points/);
  if (heal) {
    return baseActivity('heal', item.name + 'heal', {
      activation: { ...activation, condition: '', override: false },
      healing: { number: Number(heal[1]), denomination: Number(heal[2]), bonus: heal[3] || '', types: ['healing'], custom: { enabled: false, formula: '' }, scaling: { mode: '', number: 1 } },
    });
  }
  return null;
}

function recharge(name) {
  const m = String(name || '').match(/\(recharge (\d)(?:\s*[-–]\s*6)?\)/i);
  if (m) return { max: '1', spent: 0, recovery: [{ period: 'recharge', type: 'recoverAll', formula: m[1] }] };
  const d = String(name || '').match(/\((\d+)\/day\)/i);
  if (d) return { max: d[1], spent: 0, recovery: [{ period: 'day', type: 'recoverAll' }] };
  return null;
}

/* ── Main entry ───────────────────────────────────────────────── */

const PASSIVE_TYPES = new Set(['equipment', 'weapon', 'tool', 'container', 'feat']);
const ACTION_WORDS = /\b(as an action|as a bonus action|as a reaction|use an action|uses? (?:its|your) action|takes? the attack action|\(recharge|\/day\)|you can use|it can use|the [a-z]+ (?:exhales|breathes|unleashes|casts))\b/i;

/**
 * @param {object} item  dnd5e item source data.
 * @param {object} [opts] { onActor }
 */
export function automateDnd5eItem(item, opts = {}) {
  const report = { added: 0, activities: 0 };
  if (!item || typeof item !== 'object' || ['spell', 'class', 'subclass', 'background', 'race', 'species'].includes(item.type)) return report;
  item.system ??= {};
  item.effects = Array.isArray(item.effects) ? item.effects : [];
  const text = plainText(item.system.description?.value || '');
  if (!text) return report;
  const ownWeapon = item.type === 'weapon';
  const isFeat = item.type === 'feat';
  const passiveFeat = isFeat && !ACTION_WORDS.test(item.name + ' ' + text) && !/\bdc \d+ [a-z]+ saving throw/i.test(text);

  const existingKeys = new Set(item.effects.flatMap(e => (e.changes || []).map(c => c.key)));
  const constant = [];
  const auraEffects = [];
  let activationPart = false;
  for (const para of text.split('\n')) {
    if (/\b(as an action|as a bonus action|you can use an action|while active|for (?:1|one|10|ten) (?:minute|hour)s?|until (?:the end|dawn)|charges?\b|expend)/i.test(para) && !isFeat) activationPart = true;
    for (const s of sentences(para)) {
      const ch = sentenceChanges(s, { ownWeapon });
      if (!ch.length) continue;
      const aura = auraOf(s);
      const plain = ch.filter(c => !c.magicalBonus);
      const mb = ch.find(c => c.magicalBonus);
      if (mb && ownWeapon && !item.system.magicalBonus) { item.system.magicalBonus = String(Math.min(3, mb.magicalBonus)); report.added++; }
      if (aura) auraEffects.push({ aura, changes: plain, text: s });
      else if (isFeat ? passiveFeat || !/\bfor (?:1|one) minute|until\b/i.test(s) : !activationPart) constant.push(...plain);
    }
  }
  const fresh = constant.filter(c => !existingKeys.has(c.key) || /traits\.(dr|di|dv|ci)/.test(c.key));
  const seen = new Set(item.effects.flatMap(e => (e.changes || []).map(c => `${c.key}|${c.value}`)));
  const uniq = fresh.filter(c => { const k = `${c.key}|${c.value}`; if (seen.has(k)) return false; seen.add(k); return true; });
  if (uniq.length) {
    item.effects.push({
      _id: rid(item.name + 'fx'), name: item.name, img: item.img || 'icons/svg/aura.svg', type: 'base',
      changes: uniq, disabled: false, transfer: true, duration: { startTime: null }, statuses: [],
      description: '', flags: { cfer: { automation: true } },
    });
    report.added += uniq.length;
  }
  for (const a of auraEffects) {
    if (!a.changes.length) continue;
    item.effects.push({
      _id: rid(item.name + 'aura' + a.aura.radius), name: `${item.name} (Aura)`, img: item.img || 'icons/svg/aura.svg', type: 'base',
      changes: a.changes, disabled: false, transfer: true, duration: { startTime: null }, statuses: [],
      description: `<p>Aura, ${a.aura.radius} ft. Applied to creatures in range by Active Auras, or natively when it is absent.</p>`,
      flags: {
        cfer: { automation: true, aura: a.aura },
        ActiveAuras: { isAura: true, aura: a.aura.aura, radius: String(a.aura.radius), alignment: '', type: '', ignoreSelf: a.aura.ignoreSelf, height: false, hidden: false, displayTemp: false, hostile: a.aura.aura === 'Enemy', onlyOnce: false, wallsBlock: 'system' },
      },
    });
    report.added += a.changes.length;
  }

  if (isFeat && opts.onActor) {
    const acts = item.system.activities && typeof item.system.activities === 'object' ? item.system.activities : {};
    const list = Object.values(acts);
    const onlyUtility = list.every(a => a?.type === 'utility');
    if (onlyUtility) {
      const act = activityFromText(item, text);
      if (act) { item.system.activities = { [act._id]: act }; report.activities++; }
      else if (passiveFeat && list.length) item.system.activities = {};
    }
    const uses = recharge(item.name);
    if (uses && !(item.system.uses?.max)) item.system.uses = uses;
    if (uses?.recovery?.[0]?.period === 'recharge') {
      for (const a of Object.values(item.system.activities || {})) a.consumption = { scaling: { allowed: false }, spellSlot: true, targets: [{ type: 'itemUses', target: '', value: '1', scaling: {} }] };
    }
  }
  return report;
}

export function automateDnd5eActor(actorData) {
  const summary = { added: 0, activities: 0 };
  for (const item of actorData?.items || []) {
    const r = automateDnd5eItem(item, { onActor: true });
    summary.added += r.added; summary.activities += r.activities;
  }
  return summary;
}

export { slugify };

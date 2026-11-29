/**
 * PF2e / SF2e rule-element automation.
 *
 * Reads an item's description (and any rule elements the AI already wrote), then
 * fills in system.rules so the item actually works on the sheet: typed bonuses,
 * damage riders, resistances, speeds, senses, toggles for conditional bonuses,
 * Auras that hand an effect to allies/enemies, and self/target effects for
 * activated abilities.
 *
 * Effects that must live in their own Item (Aura payloads, selfEffect, "apply to
 * target" links) are emitted as pending placeholders ("__cfer:pN") and turned
 * into real world Items by materializePendingEffects() in effects-foundry.js.
 *
 * Pure: no Foundry globals, so it runs in tests and in the Roll20 port.
 */

import { slugify, plainText, sentences, parseDuration, toNumber, DIE_SIZES } from './text.js';

export const PENDING_PREFIX = '__cfer:';

const SKILLS = ['acrobatics', 'arcana', 'athletics', 'crafting', 'deception', 'diplomacy',
  'intimidation', 'medicine', 'nature', 'occultism', 'performance', 'religion', 'society',
  'stealth', 'survival', 'thievery', 'computers', 'piloting'];

const ACTIONS = ['grapple', 'trip', 'shove', 'disarm', 'reposition', 'climb', 'swim', 'high jump',
  'long jump', 'leap', 'hide', 'sneak', 'demoralize', 'feint', 'recall knowledge', 'seek',
  'sense motive', 'treat wounds', 'treat poison', 'treat disease', 'administer first aid', 'escape',
  'balance', 'tumble through', 'make an impression', 'request', 'lie', 'coerce',
  'create a diversion', 'pick a lock', 'disable a device', 'steal', 'palm an object', 'force open',
  'gather information', 'track', 'subsist', 'identify magic', 'decipher writing', 'perform',
  'impersonate', 'squeeze', 'maneuver in flight', 'hack', 'access infosphere'];

const DAMAGE_TYPES = ['acid', 'bludgeoning', 'cold', 'electricity', 'fire', 'force', 'mental',
  'piercing', 'poison', 'slashing', 'sonic', 'spirit', 'vitality', 'void', 'bleed', 'untyped'];
const LEGACY_DAMAGE = { negative: 'void', positive: 'vitality', good: 'spirit', evil: 'spirit',
  lawful: 'spirit', chaotic: 'spirit', lightning: 'electricity', necrotic: 'void', radiant: 'vitality',
  thunder: 'sonic', psychic: 'mental' };

const IWR_TYPES = new Set(['acid', 'air', 'alchemical', 'all-damage', 'area-damage', 'auditory', 'bleed',
  'blinded', 'bludgeoning', 'clumsy', 'cold', 'confused', 'controlled', 'critical-hits', 'curse',
  'dazzled', 'deafened', 'death-effects', 'detection', 'disease', 'doomed', 'drained', 'earth',
  'electricity', 'emotion', 'energy', 'enfeebled', 'fascinated', 'fatigued', 'fear-effects', 'fire',
  'fleeing', 'force', 'fortune-effects', 'frightened', 'grabbed', 'healing', 'illusion', 'immobilized',
  'inhaled', 'light', 'magic', 'magical', 'mental', 'metal', 'misfortune-effects', 'non-magical',
  'nonlethal-attacks', 'off-guard', 'olfactory', 'paralyzed', 'persistent-damage', 'petrified',
  'physical', 'piercing', 'plant', 'poison', 'polymorph', 'possession', 'precision', 'prediction',
  'prone', 'radiation', 'restrained', 'scrying', 'sickened', 'slashing', 'sleep', 'slowed', 'sonic',
  'spell-deflection', 'spells', 'spirit', 'splash-damage', 'stunned', 'stupefied', 'swarm-attacks',
  'swarm-mind', 'time', 'trip', 'unarmed-attacks', 'unconscious', 'visual', 'vitality', 'void',
  'water', 'wood', 'wounded', 'ghost-touch', 'cold-iron', 'silver', 'adamantine', 'custom']);
const IWR_ALIASES = { 'all damage': 'all-damage', 'all': 'all-damage', 'physical damage': 'physical',
  'death': 'death-effects', 'death effects': 'death-effects', 'fear': 'fear-effects',
  'fear effects': 'fear-effects', 'critical hits': 'critical-hits', 'persistent damage': 'persistent-damage',
  'precision damage': 'precision', 'area damage': 'area-damage', 'splash damage': 'splash-damage',
  'magic': 'magic', 'spells': 'spells', 'cold iron': 'cold-iron', 'nonlethal attacks': 'nonlethal-attacks',
  'off-guard': 'off-guard', 'flat-footed': 'off-guard', 'mind-affecting': 'mental' };

const MOD_TYPES = new Set(['item', 'status', 'circumstance', 'untyped', 'ability', 'proficiency']);
const SPEEDS = new Set(['land', 'fly', 'swim', 'climb', 'burrow']);
const SENSES = ['greater darkvision', 'darkvision', 'low-light vision', 'see invisibility', 'tremorsense',
  'scent', 'echolocation', 'lifesense', 'wavesense', 'thoughtsense', 'motion sense', 'heatsight',
  'infrared vision'];

const KNOWN_KEYS = new Set(['ActiveEffectLike', 'ActorTraits', 'AdjustDegreeOfSuccess', 'AdjustModifier',
  'AdjustStrike', 'Aura', 'BaseSpeed', 'BattleForm', 'ChoiceSet', 'CraftingAbility', 'CreatureSize',
  'CriticalSpecialization', 'DamageAlteration', 'DamageDice', 'DexterityModifierCap', 'EphemeralEffect',
  'FastHealing', 'FlatModifier', 'GrantItem', 'Immunity', 'ItemAlteration', 'LoseHitPoints',
  'MartialProficiency', 'MultipleAttackPenalty', 'Note', 'Resistance', 'RollOption', 'RollTwice',
  'Sense', 'SpecialResource', 'SpecialStatistic', 'Strike', 'SubstituteRoll', 'TempHP',
  'TokenEffectIcon', 'TokenImage', 'TokenLight', 'TokenMark', 'TokenName', 'Weakness']);

/* ── Phrase parsing ─────────────────────────────────────────────── */

function normDamageType(t) {
  const s = String(t || '').toLowerCase().trim();
  return LEGACY_DAMAGE[s] || (DAMAGE_TYPES.includes(s) ? s : null);
}

function normIwr(t) {
  let s = String(t || '').toLowerCase().replace(/\bdamage\b$/, '').trim();
  if (IWR_ALIASES[s]) return IWR_ALIASES[s];
  s = LEGACY_DAMAGE[s] || s;
  s = s.replace(/\s+/g, '-');
  if (IWR_TYPES.has(s)) return s;
  if (IWR_TYPES.has(s.replace(/-effects$/, ''))) return s.replace(/-effects$/, '');
  return null;
}

function splitList(s) {
  return String(s).split(/,\s*(?:and\s+|or\s+)?|\s+and\s+|\s+or\s+/).map(x => x.trim()).filter(Boolean);
}

const TRAIT_WORDS = ['fear', 'emotion', 'mental', 'poison', 'disease', 'death', 'sleep', 'illusion',
  'curse', 'auditory', 'visual', 'olfactory', 'incapacitation', 'possession', 'polymorph', 'charm',
  'linguistic', 'detection', 'scrying', 'fire', 'cold', 'electricity', 'acid', 'sonic', 'void',
  'vitality', 'arcane', 'divine', 'occult', 'primal', 'inhaled', 'radiation', 'tech'];

/** "against X" qualifier → predicate terms. `forSave` picks the origin-trait form PF2e uses on saves. */
function againstPredicate(phrase, forSave) {
  const m = phrase.match(/\bagainst ([^,;]+)/);
  if (!m) return [];
  const t = m[1].toLowerCase();
  const out = [];
  if (/off-guard|flat-footed/.test(t)) out.push('target:condition:off-guard');
  if (/\b(spells?)\b/.test(t)) out.push('item:type:spell');
  else if (/\bmagic(al)?\b/.test(t)) out.push('item:magical');
  const traitHits = TRAIT_WORDS.filter(w => new RegExp(`\\b${w}(s|es)?\\b`).test(t));
  if (traitHits.length) {
    const terms = traitHits.flatMap(w => forSave ? [`item:trait:${w}`, w] : [`target:trait:${w}`]);
    out.push(terms.length === 1 ? terms[0] : { or: terms });
  }
  const creature = t.match(/\b([a-z-]+?)s?\b(?= creatures?\b)|\b(undead|dragons?|fiends?|demons?|devils?|giants?|constructs?|aberrations?|beasts?|celestials?|elementals?|fey|oozes?|plants?|spirits?|humanoids?|animals?|aliens?|robots?)\b/);
  if (creature && !forSave) {
    const word = (creature[1] || creature[2] || '').replace(/s$/, '');
    if (word && !['off-guard', 'flat-footed', 'all', 'other', 'enemy', 'hostile', 'such'].includes(word)) {
      out.push(`target:trait:${word === 'dragon' ? 'dragon' : word}`);
    }
  }
  return out;
}

function actionPredicate(phrase) {
  const hits = [];
  const lower = phrase.toLowerCase();
  const tail = lower.replace(/^.*?\b(?:to|when you|to attempt to|made to|for|when attempting to)\b/, ' ');
  if (tail === lower) return [];
  for (const a of ACTIONS) {
    if (new RegExp(`\\b${a}\\b`).test(tail)) hits.push(`action:${slugify(a)}`);
  }
  if (!hits.length) return [];
  return hits.length === 1 ? [hits[0]] : [{ or: hits }];
}

/**
 * Turn the object of "bonus to ___" into rule selectors.
 * @returns {{selectors:string[], predicate:any[]}}
 */
export function parseTarget(phrase, { speedBonus = false, ownWeapon = false } = {}) {
  const raw = String(phrase || '').trim();
  const p = raw.toLowerCase();
  const head = p.split(/\bagainst\b/)[0];
  if (/^\s*(?:flat checks?|checks? to recover|the dc|dcs? of)\b/.test(head)) return { selectors: [], predicate: [] };
  const sel = new Set();
  if (speedBonus || /\bspeeds?\b/.test(head)) {
    const kinds = ['fly', 'swim', 'climb', 'burrow'].filter(k => head.includes(k));
    if (kinds.length) kinds.forEach(k => sel.add(`${k}-speed`));
    else if (/\b(all|its|your|their)? ?speeds\b|all speeds/.test(head)) sel.add('all-speeds');
    else sel.add('land-speed');
    return { selectors: [...sel], predicate: [] };
  }
  if (/\b(armor class|ac)\b/.test(head)) sel.add('ac');
  const saves = ['fortitude', 'reflex', 'will'].filter(s => new RegExp(`\\b${s}\\b`).test(head));
  if (saves.length) saves.forEach(s => sel.add(s));
  else if (/\b(saving throws?|saves?)\b/.test(head)) sel.add('saving-throw');
  if (/\bperception\b/.test(head)) sel.add('perception');
  if (/\binitiative\b/.test(head)) sel.add('initiative');
  const actionTail = head.replace(/^.*?\b(?:checks?|rolls?)\s+(?:made\s+)?to\b/, '');
  const skillHead = actionTail === head ? head : head.slice(0, head.length - actionTail.length);
  const skills = SKILLS.filter(s => new RegExp(`\\b${s}\\b`).test(skillHead));
  skills.forEach(s => sel.add(s));
  if (/\blore\b/.test(skillHead)) sel.add('lore-skill-check');
  if (!skills.length && /\bskill checks?\b|\bskills\b/.test(head)) sel.add('skill-check');
  if (/\bspell attack/.test(head)) sel.add('spell-attack-roll');
  if (/\bspell (dc|save dc)s?\b|\bspell dcs\b/.test(head)) sel.add('spell-dc');
  if (/\bclass dc\b/.test(head)) sel.add('class');
  const mentionsAttack = /\battack(s| rolls?)?\b|\bstrikes?\b/.test(head) && !/\bspell attack/.test(head);
  const mentionsDamage = /\bdamage\b/.test(head);
  const melee = /\bmelee\b/.test(head), ranged = /\branged\b/.test(head);
  if (mentionsAttack && !(mentionsDamage && !/attack rolls?|attacks? and/.test(head))) {
    if (ownWeapon) sel.add('{item|_id}-attack');
    else if (melee && !ranged) sel.add('melee-attack-roll');
    else if (ranged && !melee) sel.add('ranged-attack-roll');
    else if (/\bstrikes?\b/.test(head)) sel.add('strike-attack-roll');
    else sel.add('attack-roll');
  }
  if (mentionsDamage) {
    if (ownWeapon) sel.add('{item|_id}-damage');
    else if (/\bspell/.test(head)) sel.add('spell-damage');
    else if (melee && !ranged) sel.add('melee-strike-damage');
    else if (ranged && !melee) sel.add('ranged-strike-damage');
    else if (/\b(strikes?|weapons?|attacks?|unarmed)\b/.test(head) || mentionsAttack) sel.add('strike-damage');
    else sel.add('damage');
  }
  if (!sel.size && /\ball checks and dcs\b/.test(head)) sel.add('all');
  else if (!sel.size && /\b(all )?checks\b/.test(head)) sel.add('check');
  const forSave = [...sel].some(s => ['saving-throw', 'fortitude', 'reflex', 'will'].includes(s));
  const predicate = [...actionPredicate(head), ...againstPredicate(p, forSave)];
  return { selectors: [...sel], predicate };
}

/* ── Sentence analysis ──────────────────────────────────────────── */

const CLAUSE_CUT = /,?\s+(?:but|while|whenever|when|if|unless|until|as long as|for (?:\d+|an?|one|two|three|ten) (?:rounds?|minutes?|hours?|days?)|and (?:can|is|are|has|gains?|takes?|deals?|loses?|becomes?|must)\b)/i;

function modifiersIn(sentence, opts) {
  const out = [];
  const re = /([+-]?\s?\d+)(-foot)?\s+(?:(item|status|circumstance|untyped)\s+)?(bonus|penalty|bonuses|penalties)\s+(?:to|on)\s+/gi;
  const matches = [...sentence.matchAll(re)];
  matches.forEach((m, i) => {
    const end = i + 1 < matches.length ? matches[i + 1].index : sentence.length;
    let phrase = sentence.slice(m.index + m[0].length, end);
    phrase = phrase.split(CLAUSE_CUT)[0].replace(/\s*\(.*$/, '').replace(/,?\s+and an?\s*$/i, '').trim();
    const num = toNumber(m[1]);
    if (num === null || num === 0) return;
    const isPenalty = /penalt/i.test(m[4]);
    const value = isPenalty ? -Math.abs(num) : Math.abs(num);
    const type = (m[3] || 'untyped').toLowerCase();
    // "Stealth checks and Deception checks to Feint" → two targets with their own qualifiers.
    const parts = phrase.split(/(?<=\b(?:checks|rolls|saves|throws|ac|perception|initiative|dcs?))\s*(?:,\s*(?:and\s+)?|\s+and\s+)(?=\S)/i);
    for (const part of parts) {
      const { selectors, predicate } = parseTarget(part, { speedBonus: !!m[2], ownWeapon: opts.ownWeapon });
      if (!selectors.length) continue;
      out.push({ kind: 'mod', selectors, type, value, predicate, phrase: part });
    }
  });
  return out;
}

function damageDiceIn(sentence, opts) {
  const out = [];
  const re = /(?:an?\s+)?(?:extra|additional)\s+(\d+)d(\d+)\s+((?:persistent\s+|precision\s+|splash\s+)?(?:[a-z]+\s+)?)damage/gi;
  for (const m of sentence.matchAll(re)) {
    const dieSize = `d${m[2]}`;
    if (!DIE_SIZES.has(dieSize)) continue;
    const words = m[3].toLowerCase().trim().split(/\s+/).filter(Boolean);
    const rule = { key: 'DamageDice', diceNumber: Number(m[1]), dieSize };
    if (words.includes('persistent')) rule.category = 'persistent';
    if (words.includes('precision')) rule.category = 'precision';
    if (words.includes('splash')) rule.category = 'splash';
    const dt = words.map(normDamageType).find(Boolean);
    if (dt && rule.category !== 'precision') rule.damageType = dt;
    const before = sentence.slice(0, m.index).toLowerCase();
    const after = sentence.slice(m.index + m[0].length).toLowerCase();
    const scope = before.slice(-120);
    if (opts.ownWeapon && !/\b(all|your|its) strikes\b/.test(scope)) rule.selector = '{item|_id}-damage';
    else if (/\bspells?\b/.test(scope) && !/\bstrikes?\b/.test(scope)) rule.selector = 'spell-damage';
    else if (/\bmelee\b/.test(scope) && !/\branged\b/.test(scope)) rule.selector = 'melee-strike-damage';
    else if (/\branged\b/.test(scope) && !/\bmelee\b/.test(scope)) rule.selector = 'ranged-strike-damage';
    else rule.selector = 'strike-damage';
    const pred = [...againstPredicate(after.split(/[.;]/)[0], false), ...againstPredicate(scope.split(/[.;]/).pop(), false)];
    if (/\bto off-guard (creatures|targets|foes|enemies)\b|\boff-guard (creatures|targets)\b/.test(after + ' ' + scope) && !pred.includes('target:condition:off-guard')) pred.push('target:condition:off-guard');
    if (/\bunarmed\b/.test(scope)) pred.push('item:category:unarmed');
    if (/critical (hit|success)/.test(scope + after)) rule.critical = true;
    if (pred.length) rule.predicate = [...new Set(pred.map(p => typeof p === 'string' ? p : JSON.stringify(p)))].map(p => p.startsWith('{') ? JSON.parse(p) : p);
    out.push({ kind: 'rule', rule, forceSelf: true });
  }
  const crit = sentence.match(/on a critical (?:hit|success|strike)[^.]*?\b(\d+)d(\d+)\s+(persistent\s+)?([a-z]+)\s+damage/i);
  if (crit && !/\b(?:extra|additional)\b/i.test(crit[0]) && DIE_SIZES.has(`d${crit[2]}`)) {
    const rule = { key: 'DamageDice', selector: opts.ownWeapon ? '{item|_id}-damage' : 'strike-damage', diceNumber: Number(crit[1]), dieSize: `d${crit[2]}`, critical: true };
    if (crit[3]) rule.category = 'persistent';
    const dt = normDamageType(crit[4]);
    if (dt) rule.damageType = dt;
    out.push({ kind: 'rule', rule, forceSelf: true });
  }
  return out;
}

function iwrIn(sentence) {
  const out = [];
  const s = sentence.toLowerCase();
  if (/\b(lose|loses|lost|ignore|ignores|bypass|bypasses|reduce|reduces)\b[^.]*\b(resistance|immunity)/.test(s)) return out;
  for (const key of ['resistance', 'weakness']) {
    const Key = key === 'resistance' ? 'Resistance' : 'Weakness';
    for (const m of s.matchAll(new RegExp(`\\b${key} (\\d+) to ([a-z ,-]+?)(?=[.;(]|$| damage| for | until | while |, but| and (?:a|an|the|can|is|gains?)\\b)`, 'g'))) {
      for (const t of splitList(m[2])) { const type = normIwr(t); if (type) out.push({ kind: 'rule', rule: { key: Key, type, value: Number(m[1]) } }); }
    }
    for (const m of s.matchAll(new RegExp(`\\b((?:[a-z-]+(?:, | and | or ))*[a-z-]+) ${key} (\\d+)`, 'g'))) {
      for (const t of splitList(m[1].replace(/^(gains?|has|have|with|grants?|gain a|a|an)\s+/, ''))) {
        const type = normIwr(t.split(' ').pop());
        if (type && !out.some(o => o.rule.key === Key && o.rule.type === type)) out.push({ kind: 'rule', rule: { key: Key, type, value: Number(m[2]) } });
      }
    }
  }
  for (const m of s.matchAll(/\b(?:immune|immunity) to ([a-z ,-]+?)(?=[.;(]|$| for | until | while |, but)/g)) {
    for (const t of splitList(m[1].replace(/\b(the|being)\b/g, ''))) {
      const type = normIwr(t.replace(/ condition$/, ''));
      if (type) out.push({ kind: 'rule', rule: { key: 'Immunity', type } });
    }
  }
  return out;
}

function speedsIn(sentence) {
  const out = [];
  for (const m of sentence.matchAll(/\b(?:gains?|has|have|grants?(?: you)?|with)\s+an?\s+(\d+)-foot\s+(fly|swim|climb|burrow)(?:ing)?\s+speed/gi)) {
    out.push({ kind: 'rule', rule: { key: 'BaseSpeed', selector: m[2].toLowerCase(), value: Number(m[1]) } });
  }
  for (const m of sentence.matchAll(/\b(?:an?|its|your)\s+(\d+)-foot\s+(fly|swim|climb|burrow)(?:ing)?\s+speed/gi)) {
    if (/\b(?:gains?|has|have|grants?|with|and)\b/i.test(sentence.slice(0, m.index)) && !out.some(o => o.rule.selector === m[2].toLowerCase())) {
      out.push({ kind: 'rule', rule: { key: 'BaseSpeed', selector: m[2].toLowerCase(), value: Number(m[1]) } });
    }
  }
  for (const m of sentence.matchAll(/\b(fly|swim|climb|burrow)\s+speed\s+(?:of|equal to)\s+(\d+)\s+feet/gi)) {
    out.push({ kind: 'rule', rule: { key: 'BaseSpeed', selector: m[1].toLowerCase(), value: Number(m[2]) } });
  }
  return out;
}

function sensesIn(sentence) {
  const out = [];
  const s = sentence.toLowerCase();
  if (!/\b(gains?|grants?|have|has|gain|you can see|benefit)\b/.test(s)) return out;
  for (const sense of SENSES) {
    const m = s.match(new RegExp(`\\b${sense}\\b(?: \\((precise|imprecise|vague)\\))?(?:[^.]*?\\b(\\d+) (?:feet|ft))?`));
    if (!m) continue;
    if (sense === 'darkvision' && /greater darkvision/.test(s) && out.some(o => o.rule.selector === 'greater-darkvision')) continue;
    const rule = { key: 'Sense', selector: slugify(sense) };
    if (!['darkvision', 'greater darkvision', 'low-light vision', 'see invisibility'].includes(sense)) {
      rule.acuity = m[1] || (sense === 'thoughtsense' || sense === 'lifesense' ? 'imprecise' : 'imprecise');
      rule.range = Number(m[2]) || 30;
    }
    out.push({ kind: 'rule', rule });
  }
  return out;
}

function healingIn(sentence) {
  const out = [];
  const s = sentence.toLowerCase();
  const fh = s.match(/\bfast healing (\d+)/);
  if (fh) out.push({ kind: 'rule', rule: { key: 'FastHealing', value: Number(fh[1]) } });
  const rg = s.match(/\bregeneration (\d+)(?: \(deactivated by ([a-z ,-]+)\))?/);
  if (rg) {
    const rule = { key: 'FastHealing', type: 'regeneration', value: Number(rg[1]) };
    if (rg[2]) rule.deactivatedBy = splitList(rg[2]).map(normIwr).filter(Boolean);
    out.push({ kind: 'rule', rule });
  }
  const th = s.match(/\b(?:gains?|grants?(?: you)?|receive|receives)\s+(\d+)\s+temporary hit points/);
  if (th) out.push({ kind: 'rule', rule: { key: 'TempHP', value: Number(th[1]) }, activationOnly: true });
  return out;
}

function lightIn(sentence) {
  const s = sentence.toLowerCase();
  const m = s.match(/\bsheds? (?:bright )?light in an? (\d+)-foot (?:radius|emanation)(?:[^.]*?dim light[^.]*?(\d+) (?:feet|ft))?/);
  if (!m) return [];
  const bright = Number(m[1]);
  const dim = Number(m[2]) || bright * 2;
  return [{ kind: 'rule', rule: { key: 'TokenLight', value: { bright, dim: Math.max(dim, bright) } } }];
}

/** Who does this sentence's benefit land on? */
export function scopeOf(sentence, ctx = {}) {
  const s = sentence.toLowerCase();
  const aura = s.match(/\b(allies|ally|creatures?|enemies|enemy|foes?|everyone|each (?:ally|creature|enemy)|you and (?:your )?allies|other creatures|living creatures|hostile creatures|party members)\b[^.]*?\bwithin (\d+) (?:feet|ft)/)
    || s.match(/\b(allies|creatures|enemies|foes)\b[^.]*?\bin (?:an?|the) (\d+)-foot (?:emanation|aura|radius)/)
    || s.match(/\b(\d+)-foot (?:emanation|aura)\b[^.]*?\b(allies|creatures|enemies|foes)\b/);
  if (aura) {
    const who = isNaN(Number(aura[1])) ? aura[1] : aura[2];
    const radius = Number(isNaN(Number(aura[1])) ? aura[2] : aura[1]);
    const affects = /enem|foe|hostile/.test(who) ? 'enemies' : /all(y|ies)|party/.test(who) ? 'allies' : 'all';
    const includesSelf = /\byou and\b|\bincluding (?:you|yourself|itself|the [a-z]+)\b|\band (?:yourself|itself|you)\b/.test(s) || who === 'everyone';
    return { kind: 'aura', radius, affects, includesSelf };
  }
  if (/\b(the target|target creature|creature (?:it )?hits?|struck creature|that creature|the creature|the foe|the enemy|targets)\b[^.]*\b(take|takes|is|are|becomes?|suffers?|gets?)\b/.test(s) && !/\byou (?:gain|get|have)\b/.test(s)) {
    return { kind: 'target' };
  }
  if (ctx.ally && /\b(an ally|one ally|target ally|the ally|willing creature|touched creature)\b/.test(s)) return { kind: 'target' };
  return { kind: 'self' };
}

const CONSTANT_CONDITION = /\b(?:while|when|whenever|if|as long as)\s+(?:you(?:'re| are)?\s+)?(?:wear|wearing|worn|invest|invested|wield|wielding|holding|hold|carry|carrying|equipped|affixed|attached)\b/;

function conditional(sentence) {
  const s = sentence.toLowerCase();
  if (CONSTANT_CONDITION.test(s) && !/\b(?:while|when|whenever|if)\b(?![^,]*\b(?:wear|wield|hold|carry|invest|equipped)\w*)/.test(s.replace(CONSTANT_CONDITION, ''))) return false;
  if (/\b(?:to|against) (?:any |a |each )?(?:creature|target|foe|enemy|enemies|creatures|targets)s? (?:that|who|which|that's|adjacent|within|in|flanked|under)\b/.test(s)) return true;
  return /^(?:while|when|whenever|if|as long as|after|on a turn|during)\b|\b(?:while|whenever|as long as)\b|\bwhen (?:it|you|they|the [a-z]+) (?:is|are|has|have)\b|\bif (?:it|you|they|the [a-z]+)\b/.test(s);
}

/* ── Rule construction ──────────────────────────────────────────── */

function modRules(effect) {
  const rules = [];
  for (const selector of effect.selectors) {
    const r = { key: 'FlatModifier', selector, type: effect.type, value: effect.value };
    if (effect.predicate?.length) r.predicate = effect.predicate;
    if (selector.endsWith('-speed') || selector === 'all-speeds') {
      if (effect.type === 'untyped') delete r.type;
    }
    rules.push(r);
  }
  return rules;
}

function ruleSignature(r) {
  const sel = Array.isArray(r.selector) ? r.selector.join('+') : (r.selector || '');
  return [r.key, sel, r.type || '', r.damageType || '', r.category || ''].join('|');
}

function analyze(sentence, opts) {
  const found = [
    ...modifiersIn(sentence, opts).map(e => ({ ...e, rules: modRules(e) })),
    ...damageDiceIn(sentence, opts).map(e => ({ ...e, rules: [e.rule] })),
    ...iwrIn(sentence).map(e => ({ ...e, rules: [e.rule] })),
    ...speedsIn(sentence).map(e => ({ ...e, rules: [e.rule] })),
    ...healingIn(sentence).map(e => ({ ...e, rules: [e.rule] })),
  ];
  if (opts.allowSenses) found.push(...sensesIn(sentence).map(e => ({ ...e, rules: [e.rule] })));
  if (opts.allowLight) found.push(...lightIn(sentence).map(e => ({ ...e, rules: [e.rule] })));
  return found;
}

/* ── Named NPC abilities (mirrors the Bestiary Ability Glossary) ─── */

const NO_RULE_ABILITIES = /^(attack of opportunity|reactive strike|ferocity|shield block|grab|improved grab|knockdown|improved knockdown|push|improved push|pull|constrict|greater constrict|trample|swallow whole|engulf|rend|throw rock|change shape|at-will spells|constant spells|darkvision|greater darkvision|low-light vision|scent|tremorsense|telepathy|lifesense|wavesense|thoughtsense|light blindness|coven|swarm mind|retributive strike|buck|disease|poison)\b/i;

function libraryRules(name, text) {
  const n = String(name || '').toLowerCase().trim();
  const t = text.toLowerCase();
  if (/^sneak attack\b/.test(n) || /\bextra (\d+)d(\d+) precision damage to off-guard\b/.test(t)) {
    const m = t.match(/(\d+)d(\d+) precision/);
    const dieSize = m && DIE_SIZES.has(`d${m[2]}`) ? `d${m[2]}` : 'd6';
    return [
      { key: 'DamageDice', selector: 'strike-damage', category: 'precision', diceNumber: m ? Number(m[1]) : 1, dieSize, predicate: ['target:condition:off-guard'] },
      { key: 'RollOption', option: 'target:condition:off-guard', toggleable: 'totm', label: 'PF2E.SpecificRule.TOTMToggle.OffGuard' },
    ];
  }
  if (/^nimble dodge\b/.test(n)) {
    const v = Number((t.match(/\+(\d+) circumstance bonus to ac/) || [])[1]) || 2;
    return [
      { key: 'RollOption', domain: 'ac', option: 'nimble-dodge', toggleable: true },
      { key: 'FlatModifier', selector: 'ac', type: 'circumstance', value: v, predicate: ['nimble-dodge'] },
    ];
  }
  if (/^power attack\b/.test(n)) {
    return [
      { key: 'RollOption', domain: 'damage', option: 'power-attack', toggleable: true },
      { key: 'DamageDice', selector: 'melee-strike-damage', diceNumber: /two extra|2 extra/.test(t) ? 2 : 1, predicate: ['power-attack'] },
    ];
  }
  if (/^catch rock\b/.test(n)) {
    return [
      { key: 'RollOption', option: 'catch-rock', toggleable: true },
      { key: 'FlatModifier', selector: ['ac', 'saving-throw'], type: 'circumstance', value: 4, predicate: ['catch-rock'] },
    ];
  }
  if (/^(void|negative) healing\b/.test(n)) return [{ key: 'ActiveEffectLike', mode: 'override', path: 'system.attributes.hp.negativeHealing', value: true }];
  if (/^all-around vision\b/.test(n)) return [{ key: 'ActiveEffectLike', mode: 'override', path: 'system.attributes.flanking.flankable', value: false }];
  const saves = n.match(/^([+-]\d+) status (?:bonus )?to all saves vs\.? (.+)$/);
  if (saves) {
    const v = Number(saves[1]);
    const what = saves[2].trim();
    let predicate;
    if (/^magic/.test(what)) predicate = ['item:magical'];
    else if (/^(arcane|divine|occult|primal|mental)$/.test(what)) predicate = [`item:trait:${what}`];
    else if (/^death/.test(what)) predicate = ['death'];
    else predicate = [slugify(what.replace(/ effects?$/, ''))];
    return [{ key: 'FlatModifier', selector: 'saving-throw', type: 'status', value: v, predicate }];
  }
  if (NO_RULE_ABILITIES.test(n)) return [];
  return null;
}

/* ── Description segmentation ───────────────────────────────────── */

const ACTIVATION_MARK = /^(?:activate|activation|effect|frequency|trigger|requirements?)\b|\bactivate\b\s*[-:–(]|\b(?:when|after) you activate\b|\bonce per (?:day|hour|minute|round)\b.*\byou can\b|^\s*\(?\s*(?:\d|one|two|three|single|free|reaction)\b[^.]*\baction/i;

function segment(text, mode) {
  const paras = text.split('\n');
  const out = [];
  let activation = mode === 'activation';
  for (const para of paras) {
    if (mode === 'item' && ACTIVATION_MARK.test(para)) activation = true;
    for (const s of sentences(para)) {
      const sAct = activation || (mode === 'item' && /\b(?:when you activate|after activating|on activation)\b/i.test(s));
      out.push({ text: s, activation: sAct });
    }
  }
  return out;
}

/* ── Validation of AI-written rules ─────────────────────────────── */

function cleanPredicate(p) {
  if (p === undefined) return undefined;
  if (!Array.isArray(p)) return undefined;
  return p.filter(x => typeof x === 'string' || (x && typeof x === 'object'));
}

/**
 * Keep the AI's rule elements that will load, repair the common slips, and
 * convert inline effect payloads ({ effects:[{ rules:[...] }] }) into pending effects.
 */
export function validateRules(rules, ctx) {
  if (!Array.isArray(rules)) return [];
  const out = [];
  for (const raw of rules.slice(0, 24)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const r = { ...raw };
    if (!KNOWN_KEYS.has(r.key)) { ctx.warnings.push(`Dropped unknown rule key "${r.key}"`); continue; }
    if (r.predicate !== undefined) { r.predicate = cleanPredicate(r.predicate); if (!r.predicate?.length) delete r.predicate; }
    let ok = true;
    switch (r.key) {
      case 'FlatModifier': {
        if (!r.selector) ok = false;
        if (typeof r.value === 'string' && /^[+-]?\d+$/.test(r.value.trim())) r.value = Number(r.value);
        if (r.value === undefined || r.value === null || r.value === '' || r.value === 0) ok = false;
        if (r.type && !MOD_TYPES.has(String(r.type).toLowerCase())) r.type = 'untyped';
        else if (r.type) r.type = String(r.type).toLowerCase();
        break;
      }
      case 'DamageDice': {
        if (!r.selector) r.selector = 'strike-damage';
        if (r.dieSize) { const d = String(r.dieSize).toLowerCase().replace(/^(\d)/, 'd$1'); if (DIE_SIZES.has(d)) r.dieSize = d; else ok = false; }
        if (r.damageType) { const dt = normDamageType(r.damageType); if (dt) r.damageType = dt; else delete r.damageType; }
        if (r.category && !['persistent', 'precision', 'splash'].includes(r.category)) delete r.category;
        break;
      }
      case 'Resistance': case 'Weakness': case 'Immunity': {
        const types = Array.isArray(r.type) ? r.type : [r.type];
        const norm = types.map(normIwr).filter(Boolean);
        if (!norm.length) { ok = false; break; }
        r.type = norm.length === 1 ? norm[0] : norm;
        if (r.key !== 'Immunity') { const v = Number(r.value); if (Number.isFinite(v) && v > 0) r.value = v; else if (typeof r.value !== 'string') ok = false; }
        else delete r.value;
        break;
      }
      case 'BaseSpeed': {
        const sel = String(r.selector || '').toLowerCase().replace(/-speed$/, '');
        if (!SPEEDS.has(sel)) ok = false; else r.selector = sel;
        if (!(Number(r.value) > 0) && typeof r.value !== 'string') ok = false;
        break;
      }
      case 'Sense': if (!r.selector) ok = false; else r.selector = slugify(r.selector); break;
      case 'FastHealing': case 'TempHP': if (r.value === undefined || r.value === null || r.value === '') ok = false; break;
      case 'Note': if (!r.text || !r.selector) ok = false; break;
      case 'RollOption': if (!r.option) ok = false; else { r.option = String(r.option); if (!r.domain) r.domain = 'all'; } break;
      case 'TokenLight': if (!r.value || typeof r.value !== 'object') ok = false; break;
      case 'ActiveEffectLike': if (!r.path || !r.mode || r.value === undefined) ok = false; break;
      case 'AdjustDegreeOfSuccess': if (!r.selector || !r.adjustment) ok = false; break;
      case 'EphemeralEffect': if (!r.uuid || !r.selectors) ok = false; break;
      case 'GrantItem': if (!r.uuid) ok = false; break;
      case 'Aura': {
        const radius = Number(r.radius);
        if (!(radius > 0)) { ok = false; break; }
        r.radius = radius;
        if (!r.slug) r.slug = slugify(ctx.itemName) + '-aura';
        const effects = [];
        for (const e of Array.isArray(r.effects) ? r.effects : []) {
          if (!e || typeof e !== 'object') continue;
          const affects = ['allies', 'enemies', 'all'].includes(e.affects) ? e.affects : 'all';
          if (Array.isArray(e.rules) && e.rules.length) {
            const inner = validateRules(e.rules, { ...ctx, itemName: ctx.itemName });
            if (!inner.length) continue;
            const id = ctx.addPending({ name: e.name || `Effect: ${ctx.itemName} (Aura)`, rules: inner, aura: true, description: e.description });
            effects.push({ affects, includesSelf: e.includesSelf === true, uuid: PENDING_PREFIX + id, ...(e.events ? { events: e.events } : {}) });
          } else if (typeof e.uuid === 'string' && e.uuid) {
            effects.push({ ...e, affects });
          }
        }
        r.effects = effects;
        if (!Array.isArray(r.traits)) r.traits = [];
        break;
      }
      default: break;
    }
    if (!ok) { ctx.warnings.push(`Dropped malformed ${r.key} rule`); continue; }
    out.push(r);
  }
  return out;
}

/* ── Main entry ─────────────────────────────────────────────────── */

const SKIP_TYPES = new Set(['spell', 'spellcastingEntry', 'lore', 'effect', 'condition', 'ancestry',
  'heritage', 'background', 'class', 'deity', 'kit', 'melee']);

/**
 * Add rule elements to one PF2e/SF2e item's source data, in place.
 *
 * @param {object} item               Item source data (type, name, system…).
 * @param {object} [opts]
 * @param {boolean} [opts.onActor]    Item is embedded on an NPC.
 * @param {number}  [opts.level]
 * @returns {{added:number, pending:object[], warnings:string[]}}
 */
export function automatePf2eItem(item, opts = {}) {
  const report = { added: 0, pending: [], warnings: [] };
  if (!item || typeof item !== 'object' || SKIP_TYPES.has(item.type)) return report;
  item.system ??= {};
  const sys = item.system;
  sys.description ??= { value: '' };
  const name = item.name || 'Item';
  const level = Number(sys.level?.value ?? opts.level ?? 1) || 1;
  const pendingBase = item.__cferPending || [];
  let counter = pendingBase.length;
  const addPending = (eff) => {
    const id = `${slugify(name).slice(0, 24)}-${++counter}-${Math.random().toString(36).slice(2, 7)}`;
    pendingBase.push({ id, level, img: item.img, sourceName: name, ...eff });
    return id;
  };
  const ctx = { warnings: report.warnings, itemName: name, addPending };

  const existing = validateRules(sys.rules, ctx);
  const flagged = item.flags?.cfer?.selfEffect;
  if (flagged && !sys.selfEffect) sys.selfEffect = flagged;
  if (item.flags?.cfer?.selfEffect) delete item.flags.cfer.selfEffect;
  if (sys.selfEffect && Array.isArray(sys.selfEffect.rules)) {
    const inner = validateRules(sys.selfEffect.rules, ctx);
    if (inner.length) {
      const id = addPending({ name: sys.selfEffect.name || `Effect: ${name}`, rules: inner, duration: sys.selfEffect.duration });
      sys.selfEffect = { uuid: PENDING_PREFIX + id, name: sys.selfEffect.name || `Effect: ${name}` };
    } else delete sys.selfEffect;
  } else if (sys.selfEffect && !(typeof sys.selfEffect.uuid === 'string' && sys.selfEffect.uuid)) delete sys.selfEffect;

  const text = plainText(sys.description.value);
  const isAction = item.type === 'action' || item.type === 'feat';
  const actionType = sys.actionType?.value || (sys.actions?.value ? 'action' : 'passive');
  const passive = isAction && actionType === 'passive';
  const mode = isAction ? (passive ? 'constant' : 'activation') : (item.type === 'consumable' ? 'activation' : 'item');
  const ownWeapon = item.type === 'weapon';
  const traits = (sys.traits?.value || []).map(t => String(t).toLowerCase());

  const constant = [], toggled = [], selfAct = [], target = [], auras = new Map(), actAuras = new Map();
  let lib = isAction ? libraryRules(name, text) : null;
  if (lib) constant.push(...lib);
  // "Fast Healing 10" / "Regeneration 15 (Deactivated by Fire)" carry the number in the name.
  if (!lib && isAction && passive && /^(fast healing|regeneration) \d+/i.test(name)) {
    lib = healingIn(name).map(f => f.rule);
    constant.push(...lib);
  }
  const nameMod = isAction && passive && !lib && name.match(/^([+-]\d+) (?:(status|circumstance|item) )?(?:bonus )?to (.+)$/i);
  if (nameMod) {
    const { selectors, predicate } = parseTarget(nameMod[3]);
    const sel = selectors.length ? selectors : (/sense motive|seek/i.test(nameMod[3]) ? ['perception'] : []);
    if (sel.length) {
      lib = sel.map(selector => ({ key: 'FlatModifier', selector, ...(nameMod[2] ? { type: nameMod[2].toLowerCase() } : {}), value: Number(nameMod[1]), ...(predicate.length ? { predicate } : {}) }));
      constant.push(...lib);
    }
  }

  if (!lib) {
    for (const seg of segment(text, mode)) {
      const scope = scopeOf(seg.text, { ally: true });
      const found = analyze(seg.text, { ownWeapon, allowSenses: !isAction || !opts.onActor, allowLight: !opts.onActor });
      if (!found.length) continue;
      for (const f of found) {
        const rules = f.rules;
        if (f.forceSelf) {
          if (seg.activation) selfAct.push(...rules);
          else if (conditional(seg.text) && !(rules[0]?.predicate?.length)) toggled.push(...rules);
          else constant.push(...rules);
        } else if (scope.kind === 'aura' && seg.activation) {
          const k = `act|${scope.radius}|${scope.affects}|${scope.includesSelf}`;
          if (!actAuras.has(k)) actAuras.set(k, { ...scope, rules: [], text: seg.text });
          actAuras.get(k).rules.push(...rules);
        } else if (scope.kind === 'aura') {
          const k = `${scope.radius}|${scope.affects}|${scope.includesSelf}`;
          if (!auras.has(k)) auras.set(k, { ...scope, rules: [] });
          auras.get(k).rules.push(...rules);
        } else if (scope.kind === 'target') {
          target.push(...rules);
        } else if (seg.activation || f.activationOnly) {
          selfAct.push(...rules);
        } else if (conditional(seg.text) && !(f.rules[0]?.predicate?.length)) {
          toggled.push(...rules);
        } else {
          constant.push(...rules);
        }
      }
    }
  }

  // Auras without a payload (Frightful Presence, Stench, "aura" trait abilities).
  if (!auras.size && (traits.includes('aura') || /^(frightful presence|stench)\b|\baura\b/i.test(name))) {
    const m = text.match(/\b(\d+) (?:feet|ft)\b/i);
    if (m) auras.set('bare', { kind: 'aura', radius: Number(m[1]), affects: 'all', includesSelf: false, rules: [] });
  }

  const have = new Set(existing.map(ruleSignature));
  const haveKeys = new Set(existing.map(r => r.key));
  const fresh = (r) => {
    const sig = ruleSignature(r);
    if (have.has(sig)) return false;
    if (['FlatModifier', 'DamageDice', 'Resistance', 'Weakness', 'Immunity', 'BaseSpeed', 'FastHealing', 'Sense', 'TokenLight'].includes(r.key) && haveKeys.has(r.key) && existing.length) return false;
    have.add(sig);
    return true;
  };

  const added = [];
  for (const r of constant) if (fresh(r)) added.push(r);
  if (toggled.length) {
    const option = slugify(name);
    const kept = toggled.filter(fresh);
    if (kept.length) {
      added.push({ key: 'RollOption', domain: 'all', option, toggleable: true, label: name });
      for (const r of kept) added.push({ ...r, predicate: [...(r.predicate || []), option] });
    }
  }
  if (!haveKeys.has('Aura')) {
    for (const a of auras.values()) {
      const aura = { key: 'Aura', radius: a.radius, slug: slugify(name), traits: traits.filter(t => ['aura', 'emotion', 'mental', 'fear', 'olfactory', 'auditory', 'visual', 'magical', 'arcane', 'divine', 'occult', 'primal', 'fire', 'cold', 'electricity', 'tech'].includes(t)).filter(t => t !== 'aura'), effects: [] };
      if (a.rules.length) {
        const id = addPending({ name: `Effect: ${name}${a.affects === 'enemies' ? ' (Enemies)' : ''}`, rules: a.rules, aura: true });
        aura.effects.push({ affects: a.affects, includesSelf: a.includesSelf, uuid: PENDING_PREFIX + id });
      }
      added.push(aura);
    }
  }
  // Activated "allies within N feet gain…" — the user gets a timed effect that
  // carries an Aura, and the Aura hands the bonus to everyone in range.
  for (const a of actAuras.values()) {
    const inner = addPending({ name: `Effect: ${name}${a.affects === 'enemies' ? ' (Enemies)' : ' (Allies)'}`, rules: a.rules, aura: true });
    selfAct.push({ key: 'Aura', radius: a.radius, slug: slugify(name), traits: [], effects: [{ affects: a.affects, includesSelf: a.includesSelf, uuid: PENDING_PREFIX + inner }] });
  }
  if (selfAct.length && !sys.selfEffect) {
    const id = addPending({ name: `Effect: ${name}`, rules: selfAct, duration: parseDuration(text) });
    if (isAction && !passive) sys.selfEffect = { uuid: PENDING_PREFIX + id, name: `Effect: ${name}` };
    else sys.description.value += `\n<p>@UUID[${PENDING_PREFIX}${id}]{Effect: ${name}}</p>`;
  }
  if (target.length) {
    const id = addPending({ name: `Effect: ${name} (Target)`, rules: target, duration: parseDuration(text) });
    sys.description.value += `\n<p>Apply to target: @UUID[${PENDING_PREFIX}${id}]{Effect: ${name} (Target)}</p>`;
  }

  sys.rules = [...existing, ...added];
  report.added = added.length;
  if (pendingBase.length) item.__cferPending = pendingBase;
  report.pending = pendingBase;
  return report;
}

/** Run automatePf2eItem over every item on an NPC's source data. */
export function automatePf2eActor(actorData) {
  const summary = { added: 0, items: 0, pending: 0, warnings: [] };
  for (const item of actorData?.items || []) {
    const r = automatePf2eItem(item, { onActor: true, level: actorData.system?.details?.level?.value });
    if (r.added) { summary.added += r.added; summary.items++; }
    summary.pending += r.pending.length;
    summary.warnings.push(...r.warnings);
  }
  return summary;
}

/** Build the source data for a world effect Item from a pending effect. */
export function effectItemSource(p, { folder = null } = {}) {
  const d = p.duration || (p.aura ? null : null);
  return {
    name: String(p.name || 'Effect').slice(0, 120),
    type: 'effect',
    img: p.img || 'systems/pf2e/icons/default-icons/effect.svg',
    folder,
    system: {
      description: { value: p.description || `<p>Granted by ${p.sourceName || 'a generated item'}.</p>` },
      duration: d ? { value: d.value, unit: d.unit, expiry: d.expiry || 'turn-start', sustained: false }
                   : { value: -1, unit: 'unlimited', expiry: null, sustained: false },
      level: { value: Number(p.level) || 1 },
      rules: p.rules,
      start: { value: 0, initiative: null },
      tokenIcon: { show: true },
      traits: { value: [] },
      publication: { title: 'JamesCfer', license: 'ORC', remaster: true },
    },
    ownership: { default: 2 },
    flags: { cfer: { automation: true, pendingId: p.id } },
  };
}

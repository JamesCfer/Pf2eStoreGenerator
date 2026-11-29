/**
 * Text helpers shared by the automation engines. Pure functions, no Foundry globals.
 */

export function slugify(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'effect';
}

/** Strip HTML and Foundry inline links down to readable prose, keeping paragraph breaks as \n. */
export function plainText(html) {
  let t = String(html || '');
  t = t.replace(/<\s*(br|hr)\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n');
  t = t.replace(/<[^>]*>/g, ' ');
  t = t.replace(/@UUID\[[^\]]*\]\{([^}]*)\}/g, '$1');
  t = t.replace(/@Check\[([a-z-]+)\|[^\]]*?dc:(\d+)[^\]]*\](?:\{([^}]*)\})?/gi,
    (m, stat, dc, label) => label || `DC ${dc} ${stat}`);
  t = replaceDamageLinks(t);
  t = t.replace(/@Template\[[^\]]*\](?:\{([^}]*)\})?/gi, (m, l) => l || '');
  t = t.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
       .replace(/&#39;|&rsquo;/g, "'").replace(/&ndash;|&mdash;|&minus;/g, '-');
  t = t.replace(/[‒-―−]/g, '-');
  return t.split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

/** "@Damage[(2d6+4)[persistent,fire]]{label}" → "2d6+4 persistent fire damage" (brackets nest). */
function replaceDamageLinks(t) {
  let out = '', i = 0;
  while (true) {
    const at = t.indexOf('@Damage[', i);
    if (at < 0) return out + t.slice(i);
    out += t.slice(i, at);
    let j = at + 8, depth = 1;
    while (j < t.length && depth) { if (t[j] === '[') depth++; else if (t[j] === ']') depth--; j++; }
    const inner = t.slice(at + 8, j - 1);
    let label = null;
    if (t[j] === '{') { const e = t.indexOf('}', j); if (e > 0) { label = t.slice(j + 1, e); j = e + 1; } }
    out += label || (inner.replace(/[()]/g, '').replace(/\[([a-z, ]+)\]/gi, (m, types) => ' ' + types.split(',').map(s => s.trim()).join(' ')) + ' damage');
    i = j;
  }
}

/** Split prose into sentences, keeping parenthesised text intact. */
export function sentences(text) {
  const out = [];
  for (const para of String(text || '').split('\n')) {
    let depth = 0, start = 0;
    for (let i = 0; i < para.length; i++) {
      const c = para[i];
      if (c === '(') depth++;
      else if (c === ')') depth = Math.max(0, depth - 1);
      else if ((c === '.' || c === ';') && depth === 0) {
        const next = para[i + 1];
        if (next === undefined || next === ' ') {
          const prev = para.slice(Math.max(0, i - 4), i);
          if (/\b(ft|vs|e\.g|i\.e|etc)$/i.test(prev)) continue;
          out.push(para.slice(start, i).trim());
          start = i + 1;
        }
      }
    }
    const rest = para.slice(start).trim();
    if (rest) out.push(rest);
  }
  return out.filter(Boolean);
}

export function toNumber(s) {
  const n = Number(String(s).replace(/[^0-9+-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

const WORD_NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, ten: 10 };

/** "for 1 minute" → { value, unit, expiry } or null. Unit names follow pf2e effect durations. */
export function parseDuration(text) {
  const t = String(text || '').toLowerCase();
  if (/until the end of [a-z' -]{0,40}?next turn/.test(t)) return { value: 1, unit: 'rounds', expiry: 'turn-end' };
  if (/until the (?:start|beginning) of [a-z' -]{0,40}?next turn/.test(t)) return { value: 1, unit: 'rounds', expiry: 'turn-start' };
  if (/until the end of (?:your|its|their|the) (?:current )?turn/.test(t)) return { value: 0, unit: 'rounds', expiry: 'turn-end' };
  const m = t.match(/\bfor (\d+|an?|one|two|three|four|five|six|ten) (round|minute|hour|day)s?\b/);
  if (m) {
    const n = /^\d+$/.test(m[1]) ? Number(m[1]) : (WORD_NUMBERS[m[1]] ?? 1);
    return { value: n, unit: m[2] + 's', expiry: 'turn-start' };
  }
  return null;
}

export const DIE_SIZES = new Set(['d4', 'd6', 'd8', 'd10', 'd12']);

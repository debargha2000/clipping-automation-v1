function tryParseClipContainer(raw) {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return null;
  for (const variant of [cleaned, cleaned.replace(/,\s*([}\]])/g, '$1')]) {
    try {
      const parsed = JSON.parse(variant);
      if (Array.isArray(parsed)) return parsed;
      if (Array.isArray(parsed?.clips)) return parsed.clips;
      if (Array.isArray(parsed?.items)) return parsed.items;
      if (Array.isArray(parsed?.results)) return parsed.results;
    } catch {}
  }
  return null;
}

function scanBalancedJsonArrays(text) {
  const arrays = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '[') continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '[') depth++;
      else if (ch === ']') {
        depth--;
        if (depth === 0) {
          const parsed = tryParseClipContainer(text.slice(i, j + 1));
          if (Array.isArray(parsed)) arrays.push(parsed);
          break;
        }
      }
    }
  }
  return arrays;
}

export function extractJsonArray(text) {
  const cleaned = String(text || '').trim();
  const candidates = [];

  const direct = tryParseClipContainer(cleaned);
  if (direct) candidates.push(direct);

  for (const m of cleaned.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const inner = tryParseClipContainer(m[1]);
    if (inner) candidates.push(inner);
  }
  for (const arr of scanBalancedJsonArrays(cleaned)) {
    candidates.push(arr);
  }

  const clipLike = candidates.find(arr => arr.some(x => x && typeof x === 'object' && ('start_sec' in x || 'start' in x || 'hook' in x)));
  if (clipLike) return clipLike;
  const emptyExplicit = candidates.find(arr => arr.length === 0);
  if (emptyExplicit) return emptyExplicit;
  const anyNonStringObj = candidates.find(arr => arr.some(x => x && typeof x === 'object'));
  if (anyNonStringObj) return anyNonStringObj;

  throw new Error('Hermes response did not contain a valid JSON array of clips');
}

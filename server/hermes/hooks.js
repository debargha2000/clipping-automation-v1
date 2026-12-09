export function countHookWords(hook) {
  return String(hook || '').trim().split(/\s+/).filter(Boolean).length;
}

export const HOOK_MAX_WORDS = 8;
export const HOOK_MAX_CHARS = 90;

export function normalizeHookText(rawHook, { maxWords = HOOK_MAX_WORDS, maxChars = HOOK_MAX_CHARS } = {}) {
  const cleaned = String(rawHook || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const words = cleaned.split(' ').filter(Boolean);
  let hook = words.slice(0, Math.max(1, maxWords)).join(' ');
  if (hook.length > maxChars) hook = hook.slice(0, Math.max(1, maxChars)).trim();
  return hook;
}

export const ALLOWED_TAGS = [
  'laughter_spike', 'clutch_play', 'rage_moment', 'surprise_reveal', 'storytime',
  'hot_take', 'quotable_line', 'chat_explosion', 'tutorial_tip', 'meme_reference',
];

const TAG_KEYWORDS = {
  laughter_spike: ['haha', 'laugh', 'funny', 'joke', 'hilarious', 'bro', 'dead', 'lol', 'lmao'],
  clutch_play: ['clutch', 'insane', 'win', 'won', 'ace', 'comeback', 'last second', 'crazy', 'sick'],
  rage_moment: ['what', 'no way', 'impossible', 'hate', 'broken', 'rigged', 'why', 'unbelievable'],
  surprise_reveal: ['wait', 'hold on', 'reveal', 'twist', 'secret', 'shocked', 'actually', 'turns out'],
  storytime: ['remember', 'yesterday', 'story', 'happened', 'told me', 'first time', 'used to'],
  hot_take: ['honestly', 'unpopular', 'overrated', 'underrated', 'everyone thinks', 'truth is', 'better than'],
  quotable_line: ['always', 'never', 'rule', 'secret to', 'best advice', 'lesson'],
  chat_explosion: ['chat', 'everyone', 'look at', 'right now', 'watch this', 'omg'],
  tutorial_tip: ['tip', 'step', 'how to', 'trick', 'setting', 'make sure', 'pro tip', 'guide'],
  meme_reference: ['meme', 'literally', 'pov', 'npc', 'canon', 'sigma', 'vibe'],
};

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function inferTagsFromText(text, preset) {
  const lower = String(text || '').toLowerCase();
  const matched = [];
  for (const [tag, words] of Object.entries(TAG_KEYWORDS)) {
    if (words.some(w => new RegExp(`\\b${escapeRegExp(w)}\\b`).test(lower))) {
      matched.push(tag);
    }
  }
  if (matched.length === 0) {
    if (preset === 'podcast') matched.push('hot_take', 'quotable_line');
    else if (preset === 'reaction') matched.push('surprise_reveal', 'quotable_line');
    else matched.push('storytime', 'quotable_line');
  }
  return matched.slice(0, 3);
}

const HOOK_FILLER_PREFIX_RE = /^(?:(?:so|well|like|um+|uh+|okay|ok|alright|yeah|anyway|right|just|literally)[,\s]+)+/i;
const HOOK_SALIENCE_RE = /\b(wait|what|no way|oh my god|omg|bro|crazy|insane|unbelievable|actually|secret|truth|honestly|never|always|best|worst|clutch|lost|exploded|reveal)\b/i;
const HOOK_META_CHATTER_RE = /\b(moving over to|next menu option|watching quietly|sitting in the lobby|right here either)\b/i;
const HOOK_DANGLING_WORD_RE = /^(?:oh|my|your|our|their|his|her|its|than|the|a|an|to|of|in|on|at|for|with|and|or|but|so|that|this|is|was|are|when|while|if|as|until|very)$/i;

function scoreHookClause(clause) {
  const words = clause.split(/\s+/).filter(Boolean);
  if (words.length < 2) return -10;
  let s = 0;
  if (clause.includes('!')) s += 4;
  if (clause.includes('?')) s += 2.5;
  if (HOOK_SALIENCE_RE.test(clause)) s += 3.5;
  if (words.filter(w => w.length >= 2 && w === w.toUpperCase() && /[A-Z]/.test(w)).length >= 2) s += 2.5;
  if (words.length >= 3 && words.length <= 9) s += 2;
  if (HOOK_META_CHATTER_RE.test(clause)) s -= 5;
  return s;
}

export function buildHookFromText(text, preset) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) {
    return preset === 'podcast' ? 'The point nobody expected' : 'Watch this moment closely';
  }
  const rawClauses = clean.split(/(?<=[.!?])\s+/).map(c => c.replace(HOOK_FILLER_PREFIX_RE, '').trim()).filter(Boolean);
  const candidates = rawClauses.length > 0 ? rawClauses : [clean.replace(HOOK_FILLER_PREFIX_RE, '').trim() || clean];

  let bestClause = candidates[0];
  let bestScore = -Infinity;
  for (const clause of candidates) {
    const score = scoreHookClause(clause);
    if (score > bestScore) {
      bestScore = score;
      bestClause = clause;
    }
  }

  const allWords = bestClause.split(' ').filter(Boolean);
  const words = allWords.slice(0, HOOK_MAX_WORDS);
  if (allWords.length > HOOK_MAX_WORDS) {
    while (words.length > 3 && HOOK_DANGLING_WORD_RE.test(words[words.length - 1].replace(/[,.;:!?]+$/, ''))) {
      words.pop();
    }
  }
  let hook = words.join(' ').replace(/[,.;:]+$/, '');
  if (!hook) hook = clean.split(' ').slice(0, 6).join(' ').replace(/[,.;:]+$/, '');
  if (hook.length > 52) hook = hook.slice(0, 49).trim() + '...';
  return hook;
}

import fs from 'node:fs';
import { getConfig } from '../config.js';
import { runProcess } from '../infra/process.js';
import { resolveBinaries } from '../paths.js';

export const DUB_LANGUAGES = [
  'en', 'es', 'pt', 'hi', 'id', 'fr', 'de', 'ja', 'ko',
  'zh', 'ar', 'ru', 'it', 'tr', 'vi', 'th', 'pl', 'nl', 'sv',
];

function loadGlossary(glossaryPath = getConfig().dubbing?.glossaryPath) {
  if (!glossaryPath || !fs.existsSync(glossaryPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(glossaryPath, 'utf8'));
    const raw = parsed?.terms && typeof parsed.terms === 'object' ? parsed.terms : parsed;
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

export function protectGlossaryTerms(text, glossary = {}) {
  let out = String(text || '');
  const tokens = [];
  for (const [srcTerm, replacement] of Object.entries(glossary || {})) {
    if (!srcTerm) continue;
    const token = `__GLOSS_${tokens.length}__`;
    const re = new RegExp(srcTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    if (re.test(out)) {
      out = out.replace(re, token);
      tokens.push({ token, target: String(replacement || srcTerm) });
    }
  }
  return { masked: out, tokens };
}

export function restoreGlossaryTerms(text, tokens = []) {
  let out = String(text || '');
  for (const { token, target } of tokens) {
    out = out.split(token).join(target);
  }
  return out;
}

export async function translateSegments({
  segments = [],
  targetLanguage = 'es',
  glossaryPath = null,
  hermesInvoke = null,
} = {}) {
  const lang = DUB_LANGUAGES.includes(String(targetLanguage || '').toLowerCase())
    ? String(targetLanguage).toLowerCase()
    : 'es';
  const glossary = loadGlossary(glossaryPath);
  const cfg = getConfig().dubbing;
  const { hermes } = resolveBinaries();

  const maskedRows = (segments || []).map((seg, idx) => {
    const { masked, tokens } = protectGlossaryTerms(seg.text || '', glossary);
    return { idx, start_sec: Number(seg.start_sec ?? seg.start ?? 0), end_sec: Number(seg.end_sec ?? seg.end ?? 0), masked, tokens, rawText: String(seg.text || '') };
  });

  let translatedList = null;
  if (cfg.translationBackend === 'hermes' && (hermesInvoke || hermes) && maskedRows.length > 0) {
    const prompt = [
      `Translate these video transcript lines into language "${lang}". Preserve __GLOSS_N__ tokens verbatim. Return ONLY a JSON array of strings of length ${maskedRows.length}.`,
      JSON.stringify(maskedRows.map(r => r.masked)),
    ].join('\n');
    try {
      const rawOut = hermesInvoke
        ? await hermesInvoke(prompt)
        : (await runProcess(hermes, ['chat', '--query-file', '-', '--oneshot', '-Q'], { stdinText: prompt, timeoutMs: 45_000 })).stdout;
      const m = String(rawOut || '').match(/\[[\s\S]*\]/);
      if (m) {
        const parsed = JSON.parse(m[0]);
        if (Array.isArray(parsed) && parsed.length === maskedRows.length) translatedList = parsed.map(String);
      }
    } catch {
      translatedList = null;
    }
  }

  return maskedRows.map((row, i) => {
    const candidate = translatedList?.[i] || (lang === 'en' ? row.masked : `[${lang}] ${row.masked}`);
    const finalTxt = restoreGlossaryTerms(candidate, row.tokens);
    return {
      idx: row.idx,
      start_sec: row.start_sec,
      end_sec: row.end_sec,
      original_text: row.rawText,
      text: finalTxt,
      language: lang,
    };
  });
}

import crypto from 'node:crypto';

const STOPWORDS = new Set(['that', 'this', 'with', 'from', 'have', 'they', 'what', 'when', 'where', 'your', 'about', 'just', 'like', 'know', 'right', 'here', 'there', 'really', 'gonna', 'yeah', 'guys', 'okay', 'well', 'been', 'were', 'then', 'than', 'them', 'into', 'over', 'some', 'more', 'very', 'also', 'look', 'back']);

export function extractCreatorSignalsFromTranscript({ title = '', segments = [] } = {}) {
  const fullText = (segments || []).map(s => String(s.text || '')).join(' ');
  const wordCounts = new Map();
  const bigramCounts = new Map();
  const words = fullText.toLowerCase().replace(/[^a-z0-9\s']/g, ' ').split(/\s+/).filter(w => w.length >= 4 && !STOPWORDS.has(w));
  for (let i = 0; i < words.length; i++) {
    wordCounts.set(words[i], (wordCounts.get(words[i]) || 0) + 1);
    if (i + 1 < words.length) {
      const bg = `${words[i]} ${words[i + 1]}`;
      bigramCounts.set(bg, (bigramCounts.get(bg) || 0) + 1);
    }
  }
  const topics = [...wordCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([keyword, count]) => ({ keyword, count, status: 'active' }));
  const catchphrases = [...bigramCounts.entries()].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([phrase, count]) => ({ phrase, count }));

  const collaborators = [];
  const colMatches = [...String(title).matchAll(/(?:with|feat\.?|ft\.?|vs\.?|w\/)\s+([A-Z][a-zA-Z0-9_-]{2,}(?:\s+[A-Z][a-zA-Z0-9_-]{2,})?)/gi)];
  for (const m of colMatches) collaborators.push({ name: m[1].trim(), count: 1, role: 'guest' });

  const series = [];
  const serMatch = String(title).match(/([A-Za-z0-9\s]{3,32}?)\s*(?:#|ep\.?\s*|episode\s+|part\s+|day\s+)(\d+)/i);
  if (serMatch) series.push({ title: serMatch[1].trim(), episode: Number(serMatch[2]), count: 1 });

  const jokes = /\[?(?:laughter|laugh|haha|lmao)\]?/i.test(fullText)
    ? [{ trigger: 'audience_laugh', punchline: 'recurring comedic beat', count: 1 }]
    : [];

  return { topics, catchphrases, collaborators, series, running_jokes: jokes };
}

function mergeRankedList(existing = [], incoming = [], keyField, limit = 20) {
  const map = new Map();
  const now = new Date().toISOString();
  for (const item of existing) {
    const k = String(item?.[keyField] || '').toLowerCase();
    if (k) map.set(k, { ...item });
  }
  for (const item of incoming) {
    const k = String(item?.[keyField] || '').toLowerCase();
    if (!k) continue;
    const prev = map.get(k);
    if (prev) {
      prev.count = (Number(prev.count) || 1) + (Number(item.count) || 1);
      prev.weight = Math.min(2.0, Number(((Number(prev.weight) || 1.0) + 0.08).toFixed(3)));
      prev.last_seen = now;
    } else {
      map.set(k, { ...item, weight: Number(item.weight || 1.05), last_seen: now });
    }
  }
  return [...map.values()].sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0)).slice(0, limit);
}

export function upsertCreatorProfile(db, { creatorKey, displayName = '', topics = [], catchphrases = [], collaborators = [], series = [], running_jokes = [] } = {}) {
  const key = String(creatorKey || '').trim().slice(0, 120);
  if (!key) throw new Error('creator_key is required');
  const existing = db.prepare('SELECT * FROM creator_profiles WHERE creator_key = ?').get(key);
  const parseArr = s => { try { return JSON.parse(s || '[]'); } catch { return []; } };
  const mergedTopics = mergeRankedList(parseArr(existing?.topics_json), topics, 'keyword', 24);
  const mergedPhrases = mergeRankedList(parseArr(existing?.catchphrases_json), catchphrases, 'phrase', 16);
  const mergedCollabs = mergeRankedList(parseArr(existing?.collaborators_json), collaborators, 'name', 16);
  const mergedSeries = mergeRankedList(parseArr(existing?.series_json), series, 'title', 12);
  const mergedJokes = mergeRankedList(parseArr(existing?.running_jokes_json), running_jokes, 'trigger', 12);
  const now = new Date().toISOString();
  const id = existing?.id || `creator_${crypto.createHash('sha1').update(key).digest('hex').slice(0, 12)}`;
  const name = String(displayName || existing?.display_name || key).slice(0, 120);

  db.prepare(`
    INSERT INTO creator_profiles (id, creator_key, display_name, topics_json, catchphrases_json, collaborators_json, series_json, running_jokes_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(creator_key) DO UPDATE SET
      display_name = excluded.display_name, topics_json = excluded.topics_json,
      catchphrases_json = excluded.catchphrases_json, collaborators_json = excluded.collaborators_json,
      series_json = excluded.series_json, running_jokes_json = excluded.running_jokes_json, updated_at = excluded.updated_at
  `).run(id, key, name, JSON.stringify(mergedTopics), JSON.stringify(mergedPhrases), JSON.stringify(mergedCollabs), JSON.stringify(mergedSeries), JSON.stringify(mergedJokes), now);

  return getCreatorProfile(db, key);
}

function getCreatorProfile(db, creatorKey) {
  const r = db.prepare('SELECT * FROM creator_profiles WHERE creator_key = ?').get(creatorKey);
  if (!r) return null;
  const p = s => { try { return JSON.parse(s || '[]'); } catch { return []; } };
  return {
    id: r.id, creator_key: r.creator_key, display_name: r.display_name, updated_at: r.updated_at,
    topics: p(r.topics_json), catchphrases: p(r.catchphrases_json),
    collaborators: p(r.collaborators_json), series: p(r.series_json), running_jokes: p(r.running_jokes_json),
  };
}

export function listCreatorProfiles(db, limit = 30) {
  return db.prepare('SELECT creator_key FROM creator_profiles ORDER BY updated_at DESC LIMIT ?').all(limit).map(r => getCreatorProfile(db, r.creator_key));
}

export function updateCreatorProfileFromJob(db, { job, segments }) {
  const key = job?.creator_key || job?.source_key;
  if (!key || !segments?.length) return null;
  const sigs = extractCreatorSignalsFromTranscript({ title: job?.title || '', segments });
  return upsertCreatorProfile(db, { creatorKey: key, displayName: job?.title || key, ...sigs });
}

export function formatCreatorContextNote(profile) {
  if (!profile) return null;
  const topTopics = (profile.topics || []).slice(0, 5).map(t => t.keyword).join(', ');
  const phrases = (profile.catchphrases || []).slice(0, 3).map(c => c.phrase).join(', ');
  const collabs = (profile.collaborators || []).slice(0, 3).map(c => c.name).join(', ');
  const parts = [topTopics && `topics=[${topTopics}]`, phrases && `catchphrases=[${phrases}]`, collabs && `guests=[${collabs}]`].filter(Boolean);
  return parts.length > 0 ? `Creator(${profile.display_name}): ${parts.join(' ')}` : null;
}

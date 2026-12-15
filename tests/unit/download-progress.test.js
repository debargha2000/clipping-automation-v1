import assert from 'node:assert/strict';
import test from 'node:test';
import { createYtdlpProgressParser } from '../../server/pipeline/progress.js';

test('Download progress reports estimated received bytes alongside speed and ETA', () => {
  const events = [];
  const parser = createYtdlpProgressParser((progress, note) => events.push({ progress, note }));
  parser('[download] Destination: source.f137.mp4\n[download]  50.0% of    1.00GiB at    2.50MiB/s ETA 03:20\n');
  const download = events.find(event => event.note.includes('2.50MiB/s'));
  assert.ok(download);
  assert.match(download.note, /~512\.0 MiB received/);
  assert.match(download.note, /ETA 03:20/);
});

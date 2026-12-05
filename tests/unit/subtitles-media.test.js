import assert from 'node:assert/strict';
import test from 'node:test';
import { buildVideoFilter } from '../../server/pipeline.js';
import {
  buildAssContent,
  buildClipCaptionCues,
  buildSrtContent,
  escapeFfmpegFilterPath,
} from '../../server/subtitles.js';

test('Subtitle timing aligns to clip start and escapes Windows FFmpeg paths', () => {
  const segments = [
    {
      start_sec: 10.0,
      end_sec: 14.0,
      text: 'Hello everyone welcome to this clip',
      words: [
        { start: 10.0, end: 10.5, word: 'Hello' },
        { start: 10.5, end: 11.1, word: 'everyone' },
        { start: 11.1, end: 11.6, word: 'welcome' },
        { start: 11.6, end: 12.1, word: 'to' },
        { start: 12.1, end: 12.6, word: 'this' },
        { start: 12.6, end: 13.2, word: 'clip.' },
      ],
    },
  ];
  const cues = buildClipCaptionCues({ segments, clipStart: 10.0, clipEnd: 15.0 });
  assert.ok(cues.length >= 2);
  assert.equal(cues[0].start, 0);
  assert.ok(cues[cues.length - 1].end <= 5.0);

  const ass = buildAssContent({ cues, hook: 'Watch this', clipDuration: 5 });
  assert.ok(ass.includes('PlayResX: 1080'));
  assert.ok(ass.includes('Dialogue: 1,0:00:00.00'));

  const srt = buildSrtContent({ cues });
  assert.ok(srt.includes('00:00:00,000 -->'));

  assert.equal(
    escapeFfmpegFilterPath('C:\\Users\\test\\subs\\a.ass'),
    'C\\:/Users/test/subs/a.ass'
  );
});

test('Subtitle builders escape ASS backslashes, support karaoke & clean modes, and build split_screen filtergraph', () => {
  const cues = [{ start: 0, end: 1, text: 'a \\pos(10,10) b --> c' }];
  const ass = buildAssContent({ cues, hook: 'h\\{x}', clipDuration: 2 });
  assert.ok(/\\\\pos/.test(ass), `expected escaped backslash in ASS, got: ${ass.split('\n').at(-2)}`);
  const srt = buildSrtContent({ cues });
  assert.ok(srt.includes('a \\pos(10,10) b - -> c'), `SRT arrow must be neutralized: ${srt}`);

  const wordSegs = [{
    start_sec: 5, end_sec: 9, text: 'Hello awesome world!',
    words: [
      { start: 5.0, end: 5.4, word: 'Hello' },
      { start: 5.4, end: 5.9, word: 'awesome' },
      { start: 5.9, end: 6.5, word: 'world!' },
    ],
  }];
  const wordCues = buildClipCaptionCues({ segments: wordSegs, clipStart: 5, clipEnd: 10 });
  const karaokeAss = buildAssContent({ cues: wordCues, hook: 'Big moment', clipDuration: 5, subtitleStyle: 'karaoke', showHookBanner: true });
  assert.ok(karaokeAss.includes('{\\kf'), 'Expected ASS karaoke \\kf timing tags');
  assert.ok(karaokeAss.includes('Dialogue: 1,0:00:00.00'), 'Expected Hook dialogue when showHookBanner=true');

  const cleanAss = buildAssContent({ cues: wordCues, hook: 'Big moment', clipDuration: 5, subtitleStyle: 'clean', showHookBanner: false });
  assert.ok(!cleanAss.includes('Hook,,0,0,0,,Big moment'), 'Clean style must omit burned top hook banner');
  assert.ok(!cleanAss.includes('{\\kf'), 'Clean style uses crisp static lines instead of karaoke tags');

  const splitFilter = buildVideoFilter({ isPortrait: false, reframeMode: 'split_screen', escapedAss: 'a.ass' });
  assert.ok(splitFilter.includes('crop=1080:680') && splitFilter.includes('crop=1080:1240') && splitFilter.includes('vstack=inputs=2'));
});

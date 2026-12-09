# ClipSmith benchmark corpora

This directory holds labeled benchmark cases for the clipping workflow.
The shipped contents are **synthetic labels by construction**
(`npm run corpus` regenerates them; see `manifest.json`). To measure on
real recordings, add your own cases in the layouts below — the
benchmark harness consumes them unchanged:

```bash
npm run benchmark -- --only transcription-cases --cases-dir benchmarks/transcription
npm run benchmark -- --only scoring-cases --cases-dir benchmarks/scoring
npm run validate-corpus   # structure/provenance checks for a human corpus
```

> Only add recordings you have permission to store and process, with
> speaker consent where required. Keep personal data out of any corpus
> you commit or share.

## Transcription cases (`transcription/`)

One audio file plus a same-stem reference transcript per case:

```text
transcription/
  interview-es-01.wav     # human recording (any container yt-dlp/FFmpeg can decode:
                          # .wav .mp3 .m4a .mp4)
  interview-es-01.txt     # exact reference transcript (plain text)
```

- Reference text is compared after lowercasing and punctuation
  stripping (WER/CER in `server/infra/benchmark-metrics.js`), so write
  what was actually said; punctuation/casing differences do not count.
- For overlapping speech, transcribe all intelligible speech in order;
  optionally note overlaps in the manifest `conditions` (below) rather
  than inventing markup inside the reference.
- Keep clips reasonably short (clean segmentation around 3–30 s keeps
  realtime-factor measurements meaningful).

## Scoring cases (`scoring/`)

One JSON file per case:

```json
{
  "durationSec": 240,
  "preset": "podcast",
  "targetCount": 2,
  "segments": [
    {"start_sec": 88, "end_sec": 94, "text": "...", "words": [{"start": 88, "end": 88.4, "word": "...", "probability": 0.9}]}
  ],
  "audioTimeline": [{"t": 92, "rms_db": -12, "peak_db": -3}],
  "visualTimeline": [{"t": 92, "mafd": 4.5, "sceneScore": 9}],
  "heatmap": [{"start_sec": 90, "end_sec": 100, "value": 0.8}],
  "goldenWindows": [{"start_sec": 88, "end_sec": 104}]
}
```

Generation from a real recording: run a ClipSmith job on it, then copy
the job’s `transcript_segments`, `audio_peaks.json` timeline data, and
`signals.json` timelines (see `docs/ARCHITECTURE.md` for on-disk
layout) into this shape, and hand-label `goldenWindows` for the moments
a human editor would clip. Keep a held-out split: tune on some cases,
report on cases you did not tune against.

## Manifest & provenance

`manifest.json` at the corpus root is optional but recommended for
human corpora. The validator (`npm run validate-corpus`) merges entries
by filename and reports provenance per case:

```json
{
  "version": 1,
  "transcription": {
    "cases": [
      {
        "file": "interview-es-01.wav",
        "source": "human",
        "language": "es",
        "conditions": ["noisy", "accented"],
        "speakers": 2
      }
    ]
  },
  "scoring": {
    "cases": [
      {"file": "stream-highlight.json", "source": "human", "language": "en", "conditions": ["overlapping"]}
    ]
  }
}
```

Condition tags are free-form strings for slicing results later
(e.g. `noisy`, `accented`, `overlapping`, `multilingual`,
`code-switching`, `far-field`, `music-bed`). The generated synthetic
corpus uses `method` instead of `source` and is reported as
`source: "synthetic"`.

## Validation

```bash
npm run validate-corpus
npm run validate-corpus -- --transcription-dir <dir> --scoring-dir <dir>
```

The validator checks sibling references, decodable audio + durations,
golden-window bounds, segment ordering, and JSON/schema errors per
case, and exits non-zero when any case has errors.

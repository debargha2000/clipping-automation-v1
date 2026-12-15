import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase, createJobRecord, getJobBundle, updateJob, updateStage } from '../../server/db.js';
import { persistUnexpectedPipelineFailure } from '../../server/pipeline/runner-errors.js';

test('An exception between stages is persisted as a resumable job failure', () => {
  const db = createDatabase(':memory:');
  try {
    const job = createJobRecord(db, { source_type: 'file', stream_url: '', source_path: '', title: 'Runner recovery', target_count: 1 }).job;
    updateStage(db, job.id, 'ingest', { status: 'done' });
    updateStage(db, job.id, 'transcribe', { status: 'queued' });
    updateJob(db, job.id, { status: 'processing', current_stage: 'ingest' });
    persistUnexpectedPipelineFailure(db, job.id, new Error('post-ingest bundle read failed'), {});
    const bundle = getJobBundle(db, job.id, { includeClips: false, includeTranscript: false, includeRuns: false });
    assert.equal(bundle.job.status, 'failed');
    assert.equal(bundle.job.current_stage, 'transcribe');
    assert.equal(bundle.stages.find(stage => stage.key === 'transcribe').status, 'failed');
  } finally {
    db.close();
  }
});

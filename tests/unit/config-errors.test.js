import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { getConfig } from '../../server/config.js';
import { PROJECT_ROOT } from '../../server/paths.js';
import {
  BadRequestError,
  ConflictError,
  HttpError,
  isHttpError,
  NotFoundError,
} from '../../server/http/errors.js';
import { computeResourcePlan, getSystemResourcesOverview } from '../../server/pipeline.js';

test('getConfig validates ranges and applies safe defaults', () => {
  const cfg = getConfig({
    PORT: '4050',
    HOST: '0.0.0.0',
    HERMES_REASONING: 'HIGH',
    HERMES_VISION: '1',
    WHISPER_TIMEOUT_MS: '0',
    CLIPSMITH_MAX_UPLOAD_BYTES: '-5',
  });
  assert.equal(cfg.server.port, 4050);
  assert.equal(cfg.server.host, '0.0.0.0');
  assert.equal(cfg.hermes.reasoning, 'high');
  assert.equal(cfg.hermes.vision, true);
  assert.equal(cfg.whisper.timeoutMs, 0);
  assert.equal(cfg.server.maxUploadBytes, 4 * 1024 * 1024 * 1024);

  const fallbackCfg = getConfig({ PORT: '999999', HERMES_REASONING: 'invalid' });
  assert.equal(fallbackCfg.server.port, 3001);
  assert.equal(fallbackCfg.hermes.reasoning, 'medium');
  assert.equal(fallbackCfg.server.archiveRetentionDays, 14);
  assert.equal(fallbackCfg.server.tempRetentionHours, 24);
  const optOutCfg = getConfig({ CLIPSMITH_ARCHIVE_RETENTION_DAYS: '0', CLIPSMITH_TEMP_RETENTION_HOURS: '0' });
  assert.equal(optOutCfg.server.archiveRetentionDays, 0);
  assert.equal(optOutCfg.server.tempRetentionHours, 0);
});

test('Typed HttpError classes expose status codes and codes', () => {
  const bad = new BadRequestError('Missing field');
  const notFound = new NotFoundError('Job missing');
  const conflict = new ConflictError('Busy');

  assert.equal(bad.statusCode, 400);
  assert.equal(notFound.statusCode, 404);
  assert.equal(conflict.statusCode, 409);
  assert.equal(isHttpError(bad), true);
  assert.equal(isHttpError(new HttpError(422, 'Unprocessable')), true);
  assert.equal(isHttpError(new Error('Generic crash')), false);
});

test('All Hermes reasoning levels validate cleanly and adaptive resource planner scales to host CPU/GPU/RAM', async () => {
  for (const level of ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']) {
    const cfg = getConfig({ HERMES_REASONING: level, CLIPSMITH_RESOURCE_MODE: 'max', YTDLP_MAX_HEIGHT: '720' });
    assert.equal(cfg.hermes.reasoning, level);
    assert.equal(cfg.media.resourceMode, 'max');
    assert.equal(cfg.media.ytdlpMaxHeight, 720);
  }

  const plan = await computeResourcePlan();
  assert.ok(plan.cpuCount >= 1 && plan.totalRamMb > 0);
  assert.ok(plan.renderWorkers >= 1 && plan.framingWorkers >= 1 && plan.whisperWorkers >= 1 && plan.jobConcurrency >= 1);

  const summary = await getSystemResourcesOverview();
  assert.equal(summary.cpuCount, plan.cpuCount);
  assert.ok(summary.renderWorkers >= 1);
});

test('all source modules in server, src, and scripts stay at or under 250 lines', () => {
  const roots = ['server', 'src', 'scripts'];
  const exts = new Set(['.js', '.mjs', '.ts', '.tsx', '.py']);
  const oversized = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (exts.has(path.extname(entry.name))) {
        const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/).length;
        if (lines > 250) oversized.push(`${path.relative(PROJECT_ROOT, full)} (${lines})`);
      }
    }
  };
  for (const r of roots) walk(path.join(PROJECT_ROOT, r));
  assert.deepEqual(oversized, [], `Modules exceeding 250 lines: ${oversized.join(', ')}`);
});

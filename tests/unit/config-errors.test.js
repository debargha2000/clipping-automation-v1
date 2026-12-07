import assert from 'node:assert/strict';
import test from 'node:test';
import { getConfig } from '../../server/config.js';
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

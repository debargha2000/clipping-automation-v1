import { seedHermesMemoryOn } from '../../db/connection.js';
import { getHermesOverview } from '../../db/repositories.js';
import {
  exportAnonymizedWeights, importCommunityWeights,
  listBenchmarkRuns, listScoringExperiments, recordBenchmarkRun, runAbScoringComparison,
} from '../../hermes/ab-leaderboard.js';
import { listCreatorProfiles, upsertCreatorProfile } from '../../hermes/creator-profile.js';
import { probeHermesCli } from '../../hermes/cli.js';
import { restoreHermesWeightSnapshot } from '../../hermes/memory.js';
import { BadRequestError, NotFoundError } from '../errors.js';
import { readJsonBody, sendJson } from '../io.js';
import { requireUuid } from '../validators.js';

export async function handleHermesRoutes({ req, res, reqUrl, pathname, db }) {
  if (pathname === '/api/hermes' && req.method === 'GET') {
    const forceRefresh = reqUrl.searchParams.get('refresh') === '1';
    const [overview, cli] = [getHermesOverview(db), await probeHermesCli({ force: forceRefresh })];
    sendJson(res, 200, { ...overview, cli });
    return true;
  }

  if (pathname === '/api/seed-hermes' && req.method === 'POST') {
    sendJson(res, 200, seedHermesMemoryOn(db));
    return true;
  }

  if (pathname === '/api/hermes/rollback' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const snapshotId = requireUuid(body.snapshot_id, 'snapshot_id is required');
    try {
      const result = restoreHermesWeightSnapshot(db, snapshotId);
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      if (String(err?.message || '').includes('not found')) throw new NotFoundError(err.message);
      throw new BadRequestError(err?.message || 'Weight rollback failed');
    }
    return true;
  }

  if (pathname === '/api/hermes/experiments' && req.method === 'GET') {
    sendJson(res, 200, { experiments: listScoringExperiments(db, 25) });
    return true;
  }
  if (pathname === '/api/hermes/experiments' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const exp = runAbScoringComparison(db, {
      name: body.name || 'Calibration A/B',
      jobId: body.job_id || null,
      armALabel: body.arm_a_label || 'baseline',
      armBLabel: body.arm_b_label || 'tuned',
      armAMultiplier: Number(body.arm_a_multiplier ?? 1.0),
      armBMultiplier: Number(body.arm_b_multiplier ?? 1.35),
      candidates: Array.isArray(body.candidates) ? body.candidates : [],
    });
    sendJson(res, 201, exp);
    return true;
  }

  if (pathname === '/api/hermes/leaderboard' && req.method === 'GET') {
    sendJson(res, 200, { runs: listBenchmarkRuns(db, 30) });
    return true;
  }
  if (pathname === '/api/hermes/leaderboard' && req.method === 'POST') {
    const body = await readJsonBody(req);
    sendJson(res, 201, recordBenchmarkRun(db, body));
    return true;
  }

  if (pathname === '/api/hermes/weights/export' && req.method === 'GET') {
    sendJson(res, 200, exportAnonymizedWeights(db));
    return true;
  }
  if (pathname === '/api/hermes/weights/import' && req.method === 'POST') {
    const body = await readJsonBody(req);
    try {
      sendJson(res, 200, { ok: true, ...importCommunityWeights(db, body, body.label || 'Community Import') });
    } catch (err) {
      throw new BadRequestError(err.message);
    }
    return true;
  }

  if (pathname === '/api/hermes/creator-profiles' && req.method === 'GET') {
    sendJson(res, 200, { profiles: listCreatorProfiles(db, 30) });
    return true;
  }

  const cpMatch = pathname.match(/^\/api\/hermes\/creator-profiles\/([^/]+)$/);
  if (cpMatch && req.method === 'PUT') {
    const body = await readJsonBody(req);
    const key = decodeURIComponent(cpMatch[1]);
    try {
      sendJson(res, 200, { profile: upsertCreatorProfile(db, { ...body, creatorKey: key }) });
    } catch (err) {
      throw new BadRequestError(err.message);
    }
    return true;
  }

  return false;
}

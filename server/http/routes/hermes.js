import { seedHermesMemoryOn } from '../../db/connection.js';
import { getHermesOverview, listWeightSnapshots } from '../../db/repositories.js';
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

  if (pathname === '/api/hermes/snapshots' && req.method === 'GET') {
    sendJson(res, 200, { snapshots: listWeightSnapshots(db, 30) });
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

  return false;
}

import {
  deleteWatchedChannel,
  listWatchedChannels,
  pollWatchedChannel,
  upsertWatchedChannel,
} from '../../infra/watch-channels.js';
import { BadRequestError, NotFoundError } from '../errors.js';
import { readJsonBody, sendJson } from '../io.js';

export async function handleWatchChannelRoutes({ req, res, pathname, db }) {
  if (pathname === '/api/watched-channels' && req.method === 'GET') {
    sendJson(res, 200, { channels: listWatchedChannels(db) });
    return true;
  }

  if (pathname === '/api/watched-channels' && req.method === 'POST') {
    const body = await readJsonBody(req);
    try {
      const created = upsertWatchedChannel(db, body);
      sendJson(res, 201, { channel: created });
    } catch (err) {
      throw new BadRequestError(err.message);
    }
    return true;
  }

  const pollMatch = pathname.match(/^\/api\/watched-channels\/([^/]+)\/poll$/);
  if (pollMatch && req.method === 'POST') {
    const row = db.prepare('SELECT * FROM watched_channels WHERE id = ?').get(pollMatch[1]);
    if (!row) throw new NotFoundError('Watched channel not found');
    try {
      sendJson(res, 200, await pollWatchedChannel(db, row));
    } catch (err) {
      throw new BadRequestError(err.message);
    }
    return true;
  }

  const chMatch = pathname.match(/^\/api\/watched-channels\/([^/]+)$/);
  if (chMatch && req.method === 'PATCH') {
    const row = db.prepare('SELECT * FROM watched_channels WHERE id = ?').get(chMatch[1]);
    if (!row) throw new NotFoundError('Watched channel not found');
    const body = await readJsonBody(req);
    const updated = upsertWatchedChannel(db, { ...row, ...body, id: row.id });
    sendJson(res, 200, { channel: updated });
    return true;
  }
  if (chMatch && req.method === 'DELETE') {
    if (!deleteWatchedChannel(db, chMatch[1])) throw new NotFoundError('Watched channel not found');
    sendJson(res, 200, { deleted: true, id: chMatch[1] });
    return true;
  }

  return false;
}

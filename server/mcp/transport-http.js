import { readJsonBody, sendJson } from '../http/io.js';
import { handleMcpRequest } from './protocol.js';

export async function handleMcpHttpRoute({ req, res, pathname, db, dirs, coordinator, disableWorker }) {
  if (pathname !== '/mcp') return false;
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'MCP endpoint accepts POST JSON-RPC 2.0 requests' });
    return true;
  }
  const body = await readJsonBody(req);
  const ctx = { db, dirs, coordinator, disableWorker };
  if (Array.isArray(body)) {
    const responses = [];
    for (const msg of body) {
      const out = await handleMcpRequest(msg, ctx);
      if (out) responses.push(out);
    }
    if (responses.length === 0) {
      res.writeHead(202).end();
      return true;
    }
    sendJson(res, 200, responses);
    return true;
  }
  const out = await handleMcpRequest(body, ctx);
  if (!out) {
    res.writeHead(202).end();
    return true;
  }
  sendJson(res, 200, out);
  return true;
}

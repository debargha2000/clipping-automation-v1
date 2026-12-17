import { getJobBundle, listJobs, listSocialAccounts } from '../db/repositories.js';
import { CLIP_TOOL_DEFS, executeClipTool } from './tools-clips.js';
import { executeJobTool, JOB_TOOL_DEFS } from './tools-jobs.js';
import { CLOUD_TOOL_DEFS, executeCloudTool } from './tools-cloud.js';
import { executeStudioTool, STUDIO_TOOL_DEFS } from './tools-studio.js';

const ALL_TOOLS = [...JOB_TOOL_DEFS, ...CLIP_TOOL_DEFS, ...STUDIO_TOOL_DEFS, ...CLOUD_TOOL_DEFS];

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id, code, message, data = undefined) {
  return { jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } };
}

function listResourcesForDb(db) {
  const jobs = listJobs(db, 30);
  return [
    { uri: 'clipsmith://jobs', name: 'All Jobs', mimeType: 'application/json', description: 'Recent ClipSmith pipeline jobs.' },
    { uri: 'clipsmith://accounts', name: 'Social Accounts', mimeType: 'application/json', description: 'Connected social accounts.' },
    ...jobs.map(j => ({
      uri: `clipsmith://jobs/${j.id}`,
      name: j.title,
      mimeType: 'application/json',
      description: `Job ${j.id} (${j.status}, ${j.preset})`,
    })),
  ];
}

function readResourceForDb(db, uri) {
  if (uri === 'clipsmith://jobs') return JSON.stringify(listJobs(db, 50), null, 2);
  if (uri === 'clipsmith://accounts') return JSON.stringify(listSocialAccounts(db), null, 2);
  const m = String(uri || '').match(/^clipsmith:\/\/jobs\/([^/]+)$/);
  if (m) {
    const bundle = getJobBundle(db, m[1], { includeTranscript: false, includeRuns: false });
    if (!bundle) throw new Error(`Resource not found: ${uri}`);
    return JSON.stringify(bundle, null, 2);
  }
  throw new Error(`Unknown resource URI: ${uri}`);
}

export async function handleMcpRequest(msg, ctx) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return rpcError(msg?.id ?? null, -32600, 'Invalid JSON-RPC 2.0 request');
  }
  const hasId = Object.hasOwn(msg, 'id') && msg.id !== undefined;
  const { id, method, params = {} } = msg;

  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return hasId ? rpcResult(id, {}) : null;
  }
  if (method === 'initialize') {
    return rpcResult(id, {
      protocolVersion: '2025-03-26',
      capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
      serverInfo: { name: 'clipsmith-mcp', version: '3.5.0' },
    });
  }
  if (method === 'ping') return rpcResult(id, {});
  if (method === 'tools/list') return rpcResult(id, { tools: ALL_TOOLS });
  if (method === 'resources/list') return rpcResult(id, { resources: listResourcesForDb(ctx.db) });
  if (method === 'resources/read') {
    try {
      const text = readResourceForDb(ctx.db, params.uri);
      return rpcResult(id, { contents: [{ uri: params.uri, mimeType: 'application/json', text }] });
    } catch (err) {
      return rpcError(id, -32002, err.message);
    }
  }
  if (method === 'tools/call') {
    const toolName = String(params?.name || '');
    const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    const exists = ALL_TOOLS.some(t => t.name === toolName);
    if (!exists) return rpcError(id, -32601, `Unknown MCP tool: ${toolName}`);
    try {
      const out = (await executeJobTool(toolName, args, ctx))
        ?? (await executeClipTool(toolName, args, ctx))
        ?? (await executeStudioTool(toolName, args, ctx))
        ?? (await executeCloudTool(toolName, args, ctx));
      return rpcResult(id, {
        content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
        structuredContent: out,
        isError: false,
      });
    } catch (err) {
      return rpcResult(id, {
        content: [{ type: 'text', text: JSON.stringify({ error: err?.message || String(err) }) }],
        isError: true,
      });
    }
  }
  return hasId ? rpcError(id, -32601, `Method not found: ${method}`) : null;
}

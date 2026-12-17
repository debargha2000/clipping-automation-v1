export const growthRoutes = [
  { method: 'get', path: '/api/webhooks/dead-letter', tags: ['system'], summary: 'List dead-letter webhook deliveries', responses: { '200': { description: 'Dead-letter queue' } } },
  { method: 'post', path: '/api/webhooks/deliveries/{id}/retry', tags: ['system'], summary: 'Retry a dead-letter webhook delivery', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Retried delivery' } } },
  { method: 'get', path: '/api/watched-channels', tags: ['jobs'], summary: 'List RSS watched channels', responses: { '200': { description: 'Watched feeds' } } },
  { method: 'post', path: '/api/watched-channels', tags: ['jobs'], summary: 'Create or update a watched channel feed', responses: { '201': { description: 'Saved channel' } } },
  { method: 'post', path: '/api/watched-channels/{id}/poll', tags: ['jobs'], summary: 'Poll a watched channel immediately', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Poll result' } } },
  { method: 'get', path: '/api/hermes/creator-profiles', tags: ['hermes'], summary: 'List learned creator profiles', responses: { '200': { description: 'Creator profiles' } } },
  { method: 'post', path: '/api/clips/{id}/dub', tags: ['clips'], summary: 'Generate multilingual AI dubbing for clip', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '201': { description: 'Dubbing result' } } },
  { method: 'post', path: '/api/cloud/burst', tags: ['system'], summary: 'Dispatch render burst to cloud GPU worker', responses: { '202': { description: 'Burst dispatched' } } },
  { method: 'get', path: '/api/plugins/registry', tags: ['system'], summary: 'Fetch signed plugin marketplace index', responses: { '200': { description: 'Registry index' } } },
  { method: 'post', path: '/api/plugins/install', tags: ['system'], summary: 'Install signed plugin from registry', responses: { '201': { description: 'Installed plugin' } } },
  { method: 'get', path: '/api/api-keys', tags: ['workspaces'], summary: 'List scoped workspace API keys', responses: { '200': { description: 'API keys' } } },
  { method: 'post', path: '/api/api-keys', tags: ['workspaces'], summary: 'Issue scoped workspace API key', responses: { '201': { description: 'Issued key' } } },
];

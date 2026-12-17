/**
 * Social API Routes for ClipSmith
 */

export const socialRoutes = [
  // Social Accounts
  {
    method: 'get',
    path: '/api/social/accounts',
    tags: ['social'],
    summary: 'List connected social accounts',
    responses: {
      '200': { description: 'Social accounts', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } } } } }
    }
  },
  {
    method: 'post',
    path: '/api/social/accounts',
    tags: ['social'],
    summary: 'Connect new social account (starts OAuth)',
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/SocialAccountConnect' } } } },
    responses: {
      '200': { description: 'OAuth URL', content: { 'application/json': { schema: { type: 'object', properties: { authUrl: { type: 'string', format: 'uri' } } } } } },
      '400': { description: 'Invalid platform or config missing', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'delete',
    path: '/api/social/accounts/{id}',
    tags: ['social'],
    summary: 'Disconnect social account',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    responses: {
      '200': { description: 'Account disconnected', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' } } } } } },
      '404': { description: 'Account not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'get',
    path: '/api/social/accounts/{id}/template',
    tags: ['social'],
    summary: 'Get publish template for account',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    responses: {
      '200': { description: 'Publish template', content: { 'application/json': { schema: { type: 'object' } } } },
      '404': { description: 'Account not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'patch',
    path: '/api/social/accounts/{id}/template',
    tags: ['social'],
    summary: 'Update publish template for account',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
    responses: {
      '200': { description: 'Template updated', content: { 'application/json': { schema: { type: 'object' } } } },
      '404': { description: 'Account not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },

  // Social Publish
  {
    method: 'get',
    path: '/api/social/publish/queue',
    tags: ['publish'],
    summary: 'List publish queue targets',
    parameters: [
      { name: 'status', in: 'query', schema: { type: 'string' } },
      { name: 'limit', in: 'query', schema: { type: 'integer', default: 50 } }
    ],
    responses: {
      '200': { description: 'Publish targets', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } } } } }
    }
  },
  {
    method: 'post',
    path: '/api/social/publish/targets',
    tags: ['publish'],
    summary: 'Create publish target (queue clip for publishing)',
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/PublishTargetRequest' } } } },
    responses: {
      '201': { description: 'Target queued', content: { 'application/json': { schema: { type: 'object' } } } },
      '400': { description: 'Invalid input', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
      '404': { description: 'Clip or account not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'post',
    path: '/api/social/publish/targets/{id}/retry',
    tags: ['publish'],
    summary: 'Retry failed publish target',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    responses: {
      '200': { description: 'Retry queued', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' } } } } } },
      '404': { description: 'Target not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'post',
    path: '/api/social/publish/targets/{id}/cancel',
    tags: ['publish'],
    summary: 'Cancel pending publish target',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    responses: {
      '200': { description: 'Target cancelled', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' } } } } } },
      '404': { description: 'Target not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'get',
    path: '/api/social/publish/metrics',
    tags: ['publish'],
    summary: 'Get post-publish metrics for clips',
    parameters: [
      { name: 'clip_id', in: 'query', schema: { type: 'string', format: 'uuid' } },
      { name: 'account_id', in: 'query', schema: { type: 'string', format: 'uuid' } }
    ],
    responses: {
      '200': { description: 'Metrics', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } } } } }
    }
  }
];
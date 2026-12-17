/**
 * System API Routes for ClipSmith
 */

export const systemRoutes = [
  // System
  {
    method: 'get',
    path: '/api/health',
    tags: ['system'],
    summary: 'Health check endpoint',
    responses: {
      '200': { description: 'Health status', content: { 'application/json': { schema: { $ref: '#/components/schemas/HealthResponse' } } } },
      '503': { description: 'Service degraded', content: { 'application/json': { schema: { $ref: '#/components/schemas/HealthResponse' } } } }
    }
  },
  {
    method: 'get',
    path: '/api/diagnostics',
    tags: ['system'],
    summary: 'Full system diagnostics export (redacted)',
    responses: {
      '200': { description: 'Diagnostics', content: { 'application/json': { schema: { $ref: '#/components/schemas/DiagnosticsResponse' } } } }
    }
  },
  {
    method: 'get',
    path: '/api/jobs/{id}/diagnostics',
    tags: ['system'],
    summary: 'Job-specific diagnostics export',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    responses: {
      '200': { description: 'Job diagnostics', content: { 'application/json': { schema: { type: 'object' } } } },
      '404': { description: 'Job not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },

  // Webhooks
  {
    method: 'get',
    path: '/api/webhooks',
    tags: ['system'],
    summary: 'List webhooks',
    responses: {
      '200': { description: 'Webhooks', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Webhook' } } } } }
    }
  },
  {
    method: 'post',
    path: '/api/webhooks',
    tags: ['system'],
    summary: 'Create webhook',
    requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['name', 'url'], properties: { name: { type: 'string' }, url: { type: 'string', format: 'uri' }, events: { type: 'array', items: { type: 'string' }, default: ['*'] }, active: { type: 'boolean', default: true } } } } } },
    responses: {
      '201': { description: 'Webhook created', content: { 'application/json': { schema: { $ref: '#/components/schemas/Webhook' } } } },
      '400': { description: 'Invalid input', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'patch',
    path: '/api/webhooks/{id}',
    tags: ['system'],
    summary: 'Update webhook',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string' }, url: { type: 'string', format: 'uri' }, events: { type: 'array', items: { type: 'string' } }, active: { type: 'boolean' } } } } } },
    responses: {
      '200': { description: 'Webhook updated', content: { 'application/json': { schema: { $ref: '#/components/schemas/Webhook' } } } },
      '404': { description: 'Webhook not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'delete',
    path: '/api/webhooks/{id}',
    tags: ['system'],
    summary: 'Delete webhook',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    responses: {
      '200': { description: 'Webhook deleted', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' } } } } } },
      '404': { description: 'Webhook not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  }
];
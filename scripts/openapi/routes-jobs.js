/**
 * Jobs API Routes for ClipSmith
 */

export const jobsRoutes = [
  {
    method: 'get',
    path: '/api/jobs',
    tags: ['jobs'],
    summary: 'List all jobs',
    parameters: [
      { name: 'id', in: 'query', schema: { type: 'string', format: 'uuid' }, description: 'Get single job by ID' },
      { name: 'workspace_id', in: 'header', schema: { type: 'string', format: 'uuid' }, description: 'Filter by workspace' }
    ],
    responses: {
      '200': { description: 'Job list or single job', content: { 'application/json': { schema: { $ref: '#/components/schemas/JobListResponse' } } } },
      '400': { description: 'Invalid ID', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
      '404': { description: 'Job not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'get',
    path: '/api/jobs/{id}',
    tags: ['jobs'],
    summary: 'Get job detail with stages, clips, transcript, signals',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    responses: {
      '200': { description: 'Job detail', content: { 'application/json': { schema: { $ref: '#/components/schemas/JobDetail' } } } },
      '400': { description: 'Invalid ID', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
      '404': { description: 'Job not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'post',
    path: '/api/jobs',
    tags: ['jobs'],
    summary: 'Create new job',
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateJobRequest' } } } },
    responses: {
      '201': { description: 'Job created', content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'string', format: 'uuid' }, job: { $ref: '#/components/schemas/JobSummary' } } } } } },
      '400': { description: 'Invalid input', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
      '409': { description: 'Data quota exceeded', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'delete',
    path: '/api/jobs/{id}',
    tags: ['jobs'],
    summary: 'Delete job and all associated files',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    responses: {
      '200': { description: 'Job deleted', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' } } } } } },
      '400': { description: 'Invalid ID', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },

  // Job Actions
  {
    method: 'post',
    path: '/api/jobs/{id}/pause',
    tags: ['jobs'],
    summary: 'Pause active job',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    responses: {
      '200': { description: 'Job paused', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' } } } } } },
      '400': { description: 'Invalid ID or job not active', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
      '409': { description: 'Job not in pausable state', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'post',
    path: '/api/jobs/{id}/resume',
    tags: ['jobs'],
    summary: 'Resume paused job',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    responses: {
      '200': { description: 'Job resumed', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' } } } } } },
      '400': { description: 'Invalid ID', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
      '409': { description: 'Job not paused', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'post',
    path: '/api/jobs/{id}/retry',
    tags: ['jobs'],
    summary: 'Retry failed job (optionally from specific stage)',
    parameters: [
      { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
      { name: 'stage', in: 'query', schema: { type: 'string' }, description: 'Specific stage to retry from' }
    ],
    responses: {
      '200': { description: 'Job requeued', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' } } } } } },
      '400': { description: 'Invalid ID', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'post',
    path: '/api/jobs/{id}/cancel',
    tags: ['jobs'],
    summary: 'Cancel queued/running job',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    responses: {
      '200': { description: 'Job cancelled', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' } } } } } },
      '400': { description: 'Invalid ID', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'post',
    path: '/api/jobs/{id}/rescore',
    tags: ['jobs'],
    summary: 'Re-score clips with updated Hermes memory weights',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    responses: {
      '200': { description: 'Re-scoring started', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' } } } } } },
      '400': { description: 'Invalid ID', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
      '409': { description: 'Job not in scorable state', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  }
];
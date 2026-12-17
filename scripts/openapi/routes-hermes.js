/**
 * Hermes API Routes for ClipSmith
 */

export const hermesRoutes = [
  {
    method: 'get',
    path: '/api/hermes/status',
    tags: ['hermes'],
    summary: 'Get Hermes CLI status and available models',
    responses: {
      '200': { description: 'Hermes status', content: { 'application/json': { schema: { type: 'object', properties: { available: { type: 'boolean' }, version: { type: 'string' }, model: { type: 'string' }, models: { type: 'array', items: { type: 'object' } } } } } } }
    }
  },
  {
    method: 'get',
    path: '/api/hermes/memory',
    tags: ['hermes'],
    summary: 'Get learned Hermes memory weights',
    responses: {
      '200': { description: 'Memory weights', content: { 'application/json': { schema: { type: 'array', items: { type: 'object', properties: { tag: { type: 'string' }, weight: { type: 'number' }, confidence: { type: 'number' }, sample_size: { type: 'integer' }, observed_lift: { type: 'number' } } } } } } }
    }
  },
  {
    method: 'get',
    path: '/api/hermes/runs',
    tags: ['hermes'],
    summary: 'Get recent Hermes scoring runs',
    responses: {
      '200': { description: 'Hermes runs', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/HermesRun' } } } } }
    }
  },
  {
    method: 'get',
    path: '/api/hermes/calibration',
    tags: ['hermes'],
    summary: 'Get scoring calibration report',
    parameters: [{ name: 'job', in: 'query', schema: { type: 'string', format: 'uuid' }, description: 'Optional job ID for job-specific calibration' }],
    responses: {
      '200': { description: 'Calibration report', content: { 'application/json': { schema: { type: 'object' } } } }
    }
  }
];
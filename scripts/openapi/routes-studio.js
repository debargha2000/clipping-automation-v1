/**
 * Studio API Routes for ClipSmith
 */

export const studioRoutes = [
  {
    method: 'get',
    path: '/api/studio/brand-kits',
    tags: ['studio'],
    summary: 'List brand kits',
    responses: {
      '200': { description: 'Brand kits', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } } } } }
    }
  },
  {
    method: 'post',
    path: '/api/studio/brand-kits',
    tags: ['studio'],
    summary: 'Create brand kit',
    requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
    responses: {
      '201': { description: 'Brand kit created', content: { 'application/json': { schema: { type: 'object' } } } },
      '400': { description: 'Invalid input', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  }
];
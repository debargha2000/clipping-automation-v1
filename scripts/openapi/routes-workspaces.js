/**
 * Workspaces API Routes for ClipSmith (Enterprise)
 */

export const workspacesRoutes = [
  {
    method: 'get',
    path: '/api/workspaces',
    tags: ['workspaces'],
    summary: 'List workspaces',
    responses: {
      '200': { description: 'Workspaces', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } } } } }
    }
  }
];
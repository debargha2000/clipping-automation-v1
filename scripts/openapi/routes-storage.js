/**
 * Storage API Routes for ClipSmith
 */

export const storageRoutes = [
  {
    method: 'post',
    path: '/api/upload',
    tags: ['storage'],
    summary: 'Upload video file (streaming, multipart or octet-stream)',
    requestBody: {
      required: true,
      content: {
        'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
        'multipart/form-data': { schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } }
      }
    },
    responses: {
      '201': { description: 'Upload complete', content: { 'application/json': { schema: { $ref: '#/components/schemas/UploadResponse' } } } },
      '400': { description: 'Invalid file', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
      '413': { description: 'File too large', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'get',
    path: '/api/jobs/{id}/export',
    tags: ['storage'],
    summary: 'Export job as ZIP with manifest',
    parameters: [
      { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
      { name: 'include_source', in: 'query', schema: { type: 'boolean', default: false } }
    ],
    responses: {
      '200': { description: 'ZIP stream', content: { 'application/zip': {} } },
      '404': { description: 'Job not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  }
];
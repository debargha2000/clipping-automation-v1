/**
 * Core API Schemas for ClipSmith
 */
export const coreSchemas = {
  CreateJobRequest: {
    type: 'object',
    required: ['source_type', 'title'],
    properties: {
      source_type: { type: 'string', enum: ['url', 'file'], default: 'url' },
      stream_url: { type: 'string', format: 'uri', description: 'Required for URL jobs' },
      source_path: { type: 'string', description: 'Required for file jobs (uploaded file path)' },
      title: { type: 'string', maxLength: 200 },
      preset: { type: 'string', enum: ['gaming', 'irl', 'podcast', 'reaction'], default: 'gaming' },
      reframe_mode: { type: 'string', enum: ['dynamic_crop', 'blur_fit', 'center_crop', 'split_screen'], default: 'blur_fit' },
      discovery_mode: { type: 'string', enum: ['fixed', 'all_best', 'episodic'], default: 'fixed' },
      render_policy: { type: 'string', enum: ['top_n', 'on_demand', 'all'], default: 'top_n' },
      render_top_n: { type: 'integer', minimum: 1, maximum: 50, default: 6 },
      min_score: { type: 'integer', minimum: 0, maximum: 100, default: 55 },
      hermes_reasoning: { type: 'string', enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'], default: 'medium' },
      hermes_model: { type: 'string', maxLength: 120, nullable: true },
      source_quality: { type: 'string', enum: ['360', '480', '720', '1080'], default: '1080' },
      subtitle_style: { type: 'string', enum: ['karaoke', 'bold', 'clean', 'pop', 'glow', 'box', 'highlight'], default: 'karaoke' },
      show_hook_banner: { type: 'boolean', default: true },
      auto_delete_source: { type: 'boolean', default: false },
      vocabulary_prompt: { type: 'string', maxLength: 500, nullable: true },
      source_language: { type: 'string', pattern: '^[a-z]{2,8}(?:-[a-z0-9]{1,8})?$', nullable: true },
      target_count: { type: 'integer', minimum: 1, maximum: 200, default: 6 },
      workspace_id: { type: 'string', format: 'uuid', nullable: true }
    }
  },

  JobListResponse: {
    type: 'array',
    items: { $ref: '#/components/schemas/JobSummary' }
  },

  JobSummary: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      source_type: { type: 'string', enum: ['url', 'file'] },
      stream_url: { type: 'string' },
      source_path: { type: 'string', nullable: true },
      title: { type: 'string' },
      preset: { type: 'string' },
      reframe_mode: { type: 'string' },
      discovery_mode: { type: 'string' },
      render_policy: { type: 'string' },
      render_top_n: { type: 'integer' },
      min_score: { type: 'integer' },
      hermes_reasoning: { type: 'string' },
      hermes_model: { type: 'string', nullable: true },
      source_quality: { type: 'string' },
      subtitle_style: { type: 'string' },
      show_hook_banner: { type: 'boolean' },
      auto_delete_source: { type: 'boolean' },
      target_count: { type: 'integer' },
      status: { type: 'string', enum: ['queued', 'processing', 'paused', 'done', 'error', 'cancelled'] },
      current_stage: { type: 'string' },
      error_message: { type: 'string', nullable: true },
      duration_sec: { type: 'number', nullable: true },
      video_width: { type: 'integer', nullable: true },
      video_height: { type: 'integer', nullable: true },
      clips_generated: { type: 'integer' },
      progress_pct: { type: 'integer' },
      created_at: { type: 'string', format: 'date-time' },
      updated_at: { type: 'string', format: 'date-time' },
      workspace_id: { type: 'string', format: 'uuid', nullable: true }
    }
  },

  JobDetail: {
    type: 'object',
    properties: {
      job: { $ref: '#/components/schemas/JobSummary' },
      stages: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            job_id: { type: 'string', format: 'uuid' },
            position: { type: 'integer' },
            key: { type: 'string' },
            label: { type: 'string' },
            requires_worker: { type: 'boolean' },
            note: { type: 'string' },
            status: { type: 'string', enum: ['queued', 'running', 'done', 'error', 'skipped'] },
            progress: { type: 'integer' },
            error: { type: 'string', nullable: true },
            started_at: { type: 'string', format: 'date-time', nullable: true },
            finished_at: { type: 'string', format: 'date-time', nullable: true }
          }
        }
      },
      clips: {
        type: 'array',
        items: { $ref: '#/components/schemas/Clip' }
      },
      transcript: {
        type: 'array',
        items: { $ref: '#/components/schemas/TranscriptSegment' }
      },
      hermes_runs: {
        type: 'array',
        items: { $ref: '#/components/schemas/HermesRun' }
      },
      signals: { $ref: '#/components/schemas/SignalsOverview' }
    }
  },

  Clip: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      job_id: { type: 'string', format: 'uuid' },
      batch_index: { type: 'integer' },
      hook: { type: 'string' },
      caption: { type: 'string' },
      rationale: { type: 'string' },
      excerpt: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' } },
      score: { type: 'integer' },
      base_score: { type: 'integer' },
      feedback_boost: { type: 'number' },
      duration_sec: { type: 'number' },
      start_sec: { type: 'number' },
      end_sec: { type: 'number' },
      start_label: { type: 'string' },
      end_label: { type: 'string' },
      thumbnail_concept: { type: 'string' },
      framing_x: { type: 'number', nullable: true },
      status: { type: 'string', enum: ['pending', 'approved', 'rejected'] },
      rejection_reason: { type: 'string', nullable: true },
      render_status: { type: 'string', enum: ['queued', 'rendering', 'rendered', 'error'] },
      render_path: { type: 'string', nullable: true },
      render_url: { type: 'string', nullable: true },
      render_check_json: { type: 'string', nullable: true },
      render_checksum: { type: 'string', nullable: true },
      subtitle_path: { type: 'string', nullable: true },
      error_message: { type: 'string', nullable: true },
      created_at: { type: 'string', format: 'date-time' }
    }
  },

  TranscriptSegment: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      job_id: { type: 'string', format: 'uuid' },
      idx: { type: 'integer' },
      start_sec: { type: 'number' },
      end_sec: { type: 'number' },
      text: { type: 'string' },
      words: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            start: { type: 'number' },
            end: { type: 'number' },
            word: { type: 'string' },
            probability: { type: 'number' }
          }
        }
      }
    }
  },

  HermesRun: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      job_id: { type: 'string', format: 'uuid' },
      mode: { type: 'string' },
      model: { type: 'string', nullable: true },
      prompt_summary: { type: 'string' },
      raw_response: { type: 'string', nullable: true },
      duration_ms: { type: 'integer' },
      error: { type: 'string', nullable: true },
      created_at: { type: 'string', format: 'date-time' }
    }
  },

  SignalsOverview: {
    type: 'object',
    properties: {
      audioPeaks: {
        type: 'array',
        items: { type: 'object', properties: { t: { type: 'number' }, prominence: { type: 'number' } } }
      },
      visualTimeline: {
        type: 'array',
        items: { type: 'object', properties: { t: { type: 'number' }, mafd: { type: 'number' }, sceneScore: { type: 'number' } } }
      },
      heatmap: {
        type: 'array',
        items: { type: 'object', properties: { t: { type: 'number' }, value: { type: 'number' } } }
      },
      chapters: {
        type: 'array',
        items: { type: 'object', properties: { startSec: { type: 'number' }, endSec: { type: 'number' }, title: { type: 'string' } } }
      },
      multimodalProfile: {
        type: 'object',
        properties: {
          hotspots: {
            type: 'array',
            items: { type: 'object', properties: { peak_sec: { type: 'number' }, peak_score: { type: 'number' }, signal_count: { type: 'integer' } } }
          }
        }
      }
    }
  },

  ClipUpdateRequest: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['pending', 'approved', 'rejected'] },
      rejection_reason: { type: 'string', nullable: true },
      start_sec: { type: 'number' },
      end_sec: { type: 'number' },
      framing_x: { type: 'number', nullable: true },
      hook: { type: 'string' },
      caption: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' } }
    }
  },

  ManualClipRequest: {
    type: 'object',
    required: ['start_sec', 'end_sec'],
    properties: {
      start_sec: { type: 'number', minimum: 0 },
      end_sec: { type: 'number', minimum: 0 },
      hook: { type: 'string' },
      caption: { type: 'string' }
    }
  },

  MoreClipsRequest: {
    type: 'object',
    properties: {
      count: { type: 'integer', minimum: 1, maximum: 50, default: 8 },
      discovery_mode: { type: 'string', enum: ['fixed', 'all_best', 'episodic'] },
      target_count: { type: 'integer', minimum: 1, maximum: 200 },
      min_score: { type: 'integer', minimum: 0, maximum: 100 }
    }
  }
};
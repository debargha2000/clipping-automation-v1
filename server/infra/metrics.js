const HTTP_COUNTS = new Map();
let _httpDurationSum = 0;
let _httpDurationCount = 0;

export function recordHttpMetric(method, statusCode, durationMs) {
  const m = String(method || 'GET').toUpperCase();
  const cls = `${Math.floor((Number(statusCode) || 200) / 100)}xx`;
  const k = `${m}|${cls}`;
  HTTP_COUNTS.set(k, (HTTP_COUNTS.get(k) || 0) + 1);
  _httpDurationSum += Math.max(0, Number(durationMs) || 0);
  _httpDurationCount += 1;
}

function promLine(name, labels, val) {
  const entries = Object.entries(labels || {});
  if (entries.length === 0) return `${name} ${Number(val) || 0}`;
  const l = entries.map(([k, v]) => `${k}="${String(v).replace(/["\\\n]/g, '')}"`).join(',');
  return `${name}{${l}} ${Number(val) || 0}`;
}

function groupRows(db, sql) {
  try { return db.prepare(sql).all(); } catch { return []; }
}

/** Formats Prometheus text-format v0.0.4 runtime, queue, job, render, Hermes, and webhook metrics. */
export function formatPrometheusMetrics({ db, coordinator = null, queueDepth = null } = {}) {
  const lines = [
    '# HELP clipsmith_http_requests_total Total HTTP requests by method and status class',
    '# TYPE clipsmith_http_requests_total counter',
  ];
  for (const [k, count] of HTTP_COUNTS.entries()) {
    const [method, status_class] = k.split('|');
    lines.push(promLine('clipsmith_http_requests_total', { method, status_class }, count));
  }
  lines.push(
    '# HELP clipsmith_http_request_duration_ms_sum Total HTTP request duration in ms',
    '# TYPE clipsmith_http_request_duration_ms_sum counter',
    promLine('clipsmith_http_request_duration_ms_sum', null, _httpDurationSum.toFixed(2)),
    promLine('clipsmith_http_request_duration_ms_count', null, _httpDurationCount),
  );

  const q = queueDepth || { active: 0, waiting: 0, activeRenders: 0 };
  lines.push(
    '# HELP clipsmith_pipeline_queue Runtime pipeline concurrency depth',
    '# TYPE clipsmith_pipeline_queue gauge',
    promLine('clipsmith_pipeline_queue', { state: 'active' }, q.active),
    promLine('clipsmith_pipeline_queue', { state: 'waiting' }, q.waiting),
    promLine('clipsmith_pipeline_queue', { state: 'render_active' }, q.activeRenders || coordinator?.activeCount?.() || 0),
  );

  if (db) {
    lines.push('# HELP clipsmith_jobs_total Jobs grouped by status', '# TYPE clipsmith_jobs_total gauge');
    for (const r of groupRows(db, 'SELECT status, COUNT(*) AS n FROM jobs GROUP BY status')) {
      lines.push(promLine('clipsmith_jobs_total', { status: r.status }, r.n));
    }
    lines.push('# HELP clipsmith_clips_total Clips grouped by render_status', '# TYPE clipsmith_clips_total gauge');
    for (const r of groupRows(db, 'SELECT render_status, COUNT(*) AS n FROM clips GROUP BY render_status')) {
      lines.push(promLine('clipsmith_clips_total', { render_status: r.render_status }, r.n));
    }
    lines.push('# HELP clipsmith_hermes_runs_total Hermes invocations by mode', '# TYPE clipsmith_hermes_runs_total counter');
    for (const r of groupRows(db, 'SELECT mode, COUNT(*) AS n, COALESCE(SUM(duration_ms),0) AS ms FROM hermes_runs GROUP BY mode')) {
      lines.push(promLine('clipsmith_hermes_runs_total', { mode: r.mode }, r.n));
      lines.push(promLine('clipsmith_hermes_duration_ms_sum', { mode: r.mode }, r.ms));
    }
    lines.push('# HELP clipsmith_publish_targets_total Social publish targets by status', '# TYPE clipsmith_publish_targets_total gauge');
    for (const r of groupRows(db, 'SELECT status, COUNT(*) AS n FROM publish_targets GROUP BY status')) {
      lines.push(promLine('clipsmith_publish_targets_total', { status: r.status }, r.n));
    }
    lines.push('# HELP clipsmith_webhook_deliveries_total Webhook deliveries by status', '# TYPE clipsmith_webhook_deliveries_total gauge');
    for (const r of groupRows(db, 'SELECT status, COUNT(*) AS n FROM webhook_deliveries GROUP BY status')) {
      lines.push(promLine('clipsmith_webhook_deliveries_total', { status: r.status }, r.n));
    }
  }
  return `${lines.join('\n')}\n`;
}

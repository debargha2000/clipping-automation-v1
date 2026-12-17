#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { closeDb, getDb } from '../server/db/connection.js';
import { createRenderCoordinator } from '../server/http/render-coordinator.js';
import { executeClipTool } from '../server/mcp/tools-clips.js';
import { executeJobTool } from '../server/mcp/tools-jobs.js';
import { ensureDataDirs } from '../server/paths.js';
import { runJobPipeline } from '../server/pipeline/stages/runner.js';
import { listLoadedPlugins } from '../server/plugins/manager.js';
import { fetchPluginRegistry, installPluginFromRegistry } from '../server/plugins/registry.js';

function parseCliArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) flags[token.slice(2, eq)] = token.slice(eq + 1);
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) flags[token.slice(2)] = argv[++i];
      else flags[token.slice(2)] = true;
    } else if (token === '-h') {
      flags.help = true;
    } else {
      positional.push(token);
    }
  }
  return { cmd: positional[0] || 'help', target: positional[1] || null, rest: positional.slice(1), flags };
}

function usage() {
  console.log(`Usage: clipsmith <command> [args] [flags]

Commands:
  run <url_or_file>     Create a job (pass --wait to run headless pipeline to completion)
  status <jobId>        Print job status and pipeline stage progress
  clips <jobId>         List generated clips (--status pending|approved|rejected, --min-score N)
  render <clipId>       Render a clip vertically (--wait to await completion)
  export <jobId>        Package rendered MP4s + SRTs into a ZIP (--scope all|approved, --out PATH)
  publish <jobId>       Queue rendered clips to a connected account (--account ID, --clip ID)
  watch <dir>           Forward to watch-folder daemon
  plugin <cmd> [arg]    Manage registry plugins (list | install <name>@<ver>)
  mcp                   Run ClipSmith native MCP server over STDIO`);
}

function printOut(data, asJson) {
  console.log(asJson ? JSON.stringify(data, null, 2) : JSON.stringify(data, null, 2));
}

async function main() {
  const { cmd, target, rest, flags } = parseCliArgs(process.argv.slice(2));
  if (flags.help || cmd === 'help') {
    usage();
    return 0;
  }
  if (cmd === 'mcp') {
    await import(pathToFileURL(path.resolve(import.meta.dirname, 'mcp-stdio.mjs')).href);
    return 0;
  }
  if (cmd === 'plugin') {
    const sub = target || 'list';
    if (sub === 'install') {
      const nameVer = rest[1] || flags.name;
      if (!nameVer) throw new Error('Usage: clipsmith plugin install <name>@<version>');
      printOut(await installPluginFromRegistry({ nameVersion: nameVer }), flags.json);
    } else if (sub === 'registry') {
      printOut(await fetchPluginRegistry(), flags.json);
    } else {
      printOut({ loaded: listLoadedPlugins() }, flags.json);
    }
    return 0;
  }

  const db = getDb();
  const dirs = ensureDataDirs();
  const coordinator = createRenderCoordinator({ db, dirs });
  const ctx = { db, dirs, coordinator, disableWorker: Boolean(flags['no-worker']) };

  try {
    if (cmd === 'run') {
      if (!target) throw new Error('Source URL or local file path is required');
      const isUrl = /^https?:\/\//i.test(target);
      const wait = Boolean(flags.wait);
      const res = await executeJobTool('process_video', {
        source_type: isUrl ? 'url' : 'file',
        ...(isUrl ? { stream_url: target } : { source_path: path.resolve(target) }),
        title: flags.title || undefined,
        preset: flags.preset || 'gaming',
        reframe_mode: flags.reframe || 'dynamic_crop',
        discovery_mode: flags.mode || 'all_best',
        render_policy: flags.policy || 'top_n',
        min_score: flags['min-score'] !== undefined ? Number(flags['min-score']) : 55,
        subtitle_style: flags.style || 'karaoke',
        target_count: flags['target-count'] !== undefined ? Number(flags['target-count']) : 6,
        enqueue: !wait,
      }, ctx);
      if (wait) {
        await runJobPipeline(db, res.job_id);
        printOut(await executeJobTool('get_job_status', { job_id: res.job_id }, ctx), flags.json);
      } else {
        printOut(res, flags.json);
      }
      return 0;
    }

    if (cmd === 'status') {
      if (!target) throw new Error('jobId is required');
      printOut(await executeJobTool('get_job_status', { job_id: target }, ctx), flags.json);
      return 0;
    }

    if (cmd === 'clips') {
      if (!target) throw new Error('jobId is required');
      printOut(await executeClipTool('list_clips', { job_id: target, status: flags.status, min_score: flags['min-score'] }, ctx), flags.json);
      return 0;
    }

    if (cmd === 'render') {
      if (!target) throw new Error('clipId is required');
      const wait = flags.wait === undefined ? true : flags.wait !== 'false';
      printOut(await executeClipTool('render_clip', { clip_id: target, wait }, ctx), flags.json);
      return 0;
    }

    if (cmd === 'export') {
      if (!target) throw new Error('jobId is required');
      printOut(await executeJobTool('export_job', { job_id: target, scope: flags.scope || 'all', out_path: flags.out }, ctx), flags.json);
      return 0;
    }

    if (cmd === 'publish') {
      if (!target || !flags.account) throw new Error('Usage: clipsmith publish <jobId> --account <accountId> [--clip <clipId>]');
      const targets = [];
      if (flags.clip) {
        targets.push(await executeClipTool('publish_clip', { clip_id: flags.clip, account_id: flags.account, caption: flags.caption, allow_public: Boolean(flags['allow-public']) }, ctx));
      } else {
        const { clips } = await executeClipTool('list_clips', { job_id: target }, ctx);
        for (const c of clips.filter(x => x.render_status === 'rendered')) {
          targets.push(await executeClipTool('publish_clip', { clip_id: c.id, account_id: flags.account, allow_public: Boolean(flags['allow-public']) }, ctx));
        }
      }
      printOut({ queued: targets.length, targets }, flags.json);
      return 0;
    }

    throw new Error(`Unknown command "${cmd}". Run "clipsmith --help" for usage.`);
  } finally {
    await coordinator.waitForIdle().catch(() => {});
    coordinator.dispose();
    closeDb();
  }
}

if (import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().then(code => { if (code) process.exitCode = code; }).catch(err => {
    console.error(`[clipsmith] ${err.message}`);
    process.exitCode = 1;
  });
}

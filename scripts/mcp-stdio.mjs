#!/usr/bin/env node
import readline from 'node:readline';
process.env.CLIPSMITH_LOG_STDERR = '1';
const origLog = console.log;
console.log = (...args) => console.error(...args);

import { getDb, closeDb } from '../server/db/connection.js';
import { createRenderCoordinator } from '../server/http/render-coordinator.js';
import { handleMcpRequest } from '../server/mcp/protocol.js';
import { ensureDataDirs } from '../server/paths.js';
import '../server/pipeline/stages/runner.js';

const db = getDb();
const dirs = ensureDataDirs();
const coordinator = createRenderCoordinator({ db, dirs });
const ctx = { db, dirs, coordinator, disableWorker: false };

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let chain = Promise.resolve();

rl.on('line', line => {
  const trimmed = line.trim();
  if (!trimmed) return;
  chain = chain.then(async () => {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: `Parse error: ${err.message}` } })}\n`);
      return;
    }
    const resp = await handleMcpRequest(parsed, ctx);
    if (resp) process.stdout.write(`${JSON.stringify(resp)}\n`);
  });
});

rl.once('close', async () => {
  await chain;
  await coordinator.waitForIdle().catch(() => {});
  coordinator.dispose();
  closeDb();
  console.log = origLog;
});

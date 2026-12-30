import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { promptOverhead, runSideKick } from './agent.js';
import { executeTool, toolDefinitions } from './tools.js';
import { searchStatus } from './search.js';
import { embeddingStatus } from './embeddings.js';
import { getDefaultStore } from './vectorstore.js';
import { buildTasteProfile, syncShelfHistory } from './history.js';
import { activeModel, geminiApiKey, resolveLlmProvider } from './gemini.js';
import { listPersonas } from './personas.js';
import { fetchOffer } from './offers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST_DIR = path.resolve(__dirname, '../../web/dist');

const envFile = new URL('../.env', import.meta.url);
// Variables the shell, Cloud Run, or Codespaces injected always win over .env.
const shellKeys = new Set(Object.keys(process.env));
const fileKeys = new Set();
let envFileStamp = null;

/**
 * Load backend/.env, and load it again whenever it changes, so switching
 * GEMINI_MODEL / OPENAI_MODEL takes effect on the next request without restarting.
 */
function refreshEnv() {
  let stamp;
  try {
    stamp = statSync(envFile).mtimeMs;
  } catch {
    stamp = null;
  }
  if (stamp === envFileStamp) return;
  envFileStamp = stamp;

  let parsed = {};
  if (stamp !== null) {
    try {
      parsed = parseEnv(readFileSync(envFile, 'utf8'));
    } catch (error) {
      console.warn('Could not read backend/.env:', error.message);
      return;
    }
  }
  for (const key of fileKeys) {
    if (!(key in parsed)) delete process.env[key];
  }
  fileKeys.clear();
  for (const [key, value] of Object.entries(parsed)) {
    if (shellKeys.has(key)) continue;
    process.env[key] = value;
    fileKeys.add(key);
  }
}

refreshEnv();

const port = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS'
  });
  res.end(payload);
}

function serveStatic(res, pathname) {
  if (!existsSync(WEB_DIST_DIR)) return false;

  let decoded;
  try {
    decoded = decodeURIComponent(pathname.split('?')[0]);
  } catch {
    return false; // Malformed percent-encoding: answer 404 instead of crashing.
  }
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  let candidate = path.resolve(WEB_DIST_DIR, relative);

  // Prevent path traversal outside web/dist (the separator stops a sibling like web/dist-x matching).
  if (candidate !== WEB_DIST_DIR && !candidate.startsWith(WEB_DIST_DIR + path.sep)) return false;

  const isFile = existsSync(candidate) && statSync(candidate).isFile();
  if (!isFile) {
    // SPA fallback for client routes such as /shelf/:id (skip paths with extensions).
    if (path.extname(relative)) return false;
    candidate = path.join(WEB_DIST_DIR, 'index.html');
    if (!existsSync(candidate)) return false;
  }

  const ext = path.extname(candidate).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const data = readFileSync(candidate);
  const cacheControl = ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': data.length,
    'Cache-Control': cacheControl
  });
  res.end(data);
  return true;
}

function isAuthorized(req) {
  const expected = process.env.SIDEBUYSIDE_TOKEN;
  if (!expected) return true;
  return req.headers.authorization === `Bearer ${expected}`;
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) {
      const error = new Error('Request body is too large.');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('Invalid JSON body.');
    error.statusCode = 400;
    throw error;
  }
}

const SAFE_QUICK_TOOLS = new Set([
  'compare_items',
  'rank_items',
  'price_summary',
  'find_duplicates',
  'organize_items'
]);

const server = http.createServer((req, res) => {
  // Any error that escapes a route becomes a 500 instead of an unhandled rejection,
  // which would otherwise take the whole Node process down.
  handleRequest(req, res).catch((error) => {
    console.error(error);
    if (!res.headersSent) sendJson(res, error.statusCode || 500, { error: 'Unexpected server error' });
    else res.end();
  });
});

async function handleRequest(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS'
    });
    return res.end();
  }

  refreshEnv();
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    if (!isAuthorized(req)) return sendJson(res, 401, { error: 'Unauthorized' });
    const search = searchStatus(process.env);
    const memory = (await getDefaultStore(process.env)).stats();
    const provider = resolveLlmProvider(process.env);
    const geminiConfigured = Boolean(geminiApiKey(process.env));
    const openaiConfigured = Boolean(process.env.OPENAI_API_KEY);
    return sendJson(res, 200, {
      ok: true,
      service: 'SideBuySide',
      provider,
      aiConfigured: geminiConfigured || openaiConfigured,
      geminiConfigured,
      openaiConfigured,
      model: activeModel(process.env),
      personas: listPersonas(),
      search,
      embeddings: embeddingStatus(process.env),
      memory,
      promptOverhead: promptOverhead({ env: process.env, memory }),
      tools: toolDefinitions.map((tool) => tool.function.name)
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/personas') {
    return sendJson(res, 200, { ok: true, personas: listPersonas() });
  }

  if (req.method === 'POST' && url.pathname === '/api/extract') {
    if (!isAuthorized(req)) return sendJson(res, 401, { error: 'Unauthorized' });
    try {
      const body = await readJson(req);
      const targetUrl = String(body?.url || '').trim();
      if (!targetUrl) return sendJson(res, 400, { error: 'url is required' });
      const offer = await fetchOffer(targetUrl);
      if (!offer.ok) {
        return sendJson(res, 422, { ok: false, error: offer.error || 'Could not inspect product URL.' });
      }
      return sendJson(res, 200, {
        ok: true,
        item: {
          name: offer.title || 'Saved Product',
          price: offer.price,
          currency: offer.currency || 'USD',
          url: offer.url || targetUrl,
          image: offer.image || '',
          brand: offer.brand || '',
          seller: offer.seller || '',
          availability: offer.availability || '',
          rating: offer.rating ?? null,
          ratingCount: offer.ratingCount ?? null,
          site: offer.site || ''
        }
      });
    } catch (error) {
      return sendJson(res, error.statusCode || 500, { error: error.message || 'Could not extract product.' });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/tools/quick') {
    if (!isAuthorized(req)) return sendJson(res, 401, { error: 'Unauthorized' });
    try {
      const body = await readJson(req);
      const tool = String(body?.tool || '');
      if (!SAFE_QUICK_TOOLS.has(tool)) {
        return sendJson(res, 400, { error: 'Unsupported quick tool.' });
      }
      const items = Array.isArray(body?.items) ? body.items : [];
      const args = body?.args && typeof body.args === 'object' ? body.args : {};
      const executed = await executeTool(tool, args, items, { env: process.env });
      return sendJson(res, 200, { ok: true, ...executed });
    } catch (error) {
      return sendJson(res, error.statusCode || 500, { error: error.message || 'Tool execution failed.' });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/chat') {
    if (!isAuthorized(req)) return sendJson(res, 401, { error: 'Unauthorized' });
    try {
      const body = await readJson(req);
      const history = Array.isArray(body?.history) ? body.history : [];
      const items = Array.isArray(body?.items) ? body.items : [];
      const events = Array.isArray(body?.shelfHistory) ? body.shelfHistory : [];
      const persona = String(body?.persona || 'default');
      const shelfContext = body?.shelfContext && typeof body.shelfContext === 'object' ? body.shelfContext : null;
      if (!history.length) return sendJson(res, 400, { error: 'history is required' });

      const store = await getDefaultStore(process.env);
      let memory = null;
      try {
        // Index before answering so SideKick's memory includes what was just saved.
        memory = await syncShelfHistory({ items, events, store });
      } catch (error) {
        console.warn('Shelf history sync failed:', error.message);
      }

      const result = await runSideKick({ history, items, persona, shelfContext, store, env: process.env });
      return sendJson(res, 200, { ...result, memory });
    } catch (error) {
      console.error(error);
      return sendJson(res, error.statusCode || 500, { error: error.message || 'Unexpected server error' });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/history/sync') {
    if (!isAuthorized(req)) return sendJson(res, 401, { error: 'Unauthorized' });
    try {
      const body = await readJson(req);
      const store = await getDefaultStore(process.env);
      const memory = await syncShelfHistory({
        items: Array.isArray(body?.items) ? body.items : [],
        events: Array.isArray(body?.shelfHistory) ? body.shelfHistory : [],
        store
      });
      return sendJson(res, 200, { ok: true, memory });
    } catch (error) {
      console.error(error);
      return sendJson(res, error.statusCode || 500, { error: error.message || 'Unexpected server error' });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/history/stats') {
    if (!isAuthorized(req)) return sendJson(res, 401, { error: 'Unauthorized' });
    const store = await getDefaultStore(process.env);
    const profile = buildTasteProfile(store);
    const { vector, negativeVector, ...readable } = profile;
    return sendJson(res, 200, {
      ok: true,
      memory: store.stats(),
      embeddings: embeddingStatus(process.env),
      profile: readable
    });
  }

  if (req.method === 'DELETE' && url.pathname === '/api/history') {
    if (!isAuthorized(req)) return sendJson(res, 401, { error: 'Unauthorized' });
    const store = await getDefaultStore(process.env);
    const cleared = store.clear();
    await store.save();
    return sendJson(res, 200, { ok: true, cleared });
  }

  if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
    if (serveStatic(res, url.pathname)) return;
  }

  return sendJson(res, 404, { error: 'Not found' });
}

server.listen(port, host, () => {
  console.log(`SideBuySide server listening on http://localhost:${port} (provider: ${resolveLlmProvider(process.env)}, model: ${activeModel(process.env)})`);
});

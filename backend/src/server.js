import crypto from 'node:crypto';
import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { promptOverhead, runSideKick } from './agent.js';
import { executeTool, toolDefinitions } from './tools.js';
import { searchStatus } from './search.js';
import { embeddingStatus } from './embeddings.js';
import { getDefaultStore, VectorStore } from './vectorstore.js';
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

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY'
};

export function isCloudRun(env = process.env) {
  return Boolean(String(env.K_SERVICE || '').trim());
}

/**
 * Refuse to boot an unauthenticated Cloud Run service unless the operator
 * explicitly configured SIDEBUYSIDE_TOKEN or enabled Cloud Run IAM auth.
 */
export function validateStartupConfig(env = process.env) {
  if (!isCloudRun(env)) return { ok: true };
  const token = String(env.SIDEBUYSIDE_TOKEN || '').trim();
  const iamAuth = String(env.CLOUD_RUN_IAM_AUTH || '').trim().toLowerCase() === 'true';
  if (!token && !iamAuth) {
    return {
      ok: false,
      error:
        'Refusing to start on Cloud Run (K_SERVICE is set) without SIDEBUYSIDE_TOKEN. ' +
        'Set SIDEBUYSIDE_TOKEN via Secret Manager, or set CLOUD_RUN_IAM_AUTH=true when Cloud Run IAM authentication is enforced.'
    };
  }
  return { ok: true };
}

export function resolveCorsOrigin(req, env = process.env) {
  const origin = typeof req?.headers?.origin === 'string' ? req.headers.origin.trim() : '';
  if (!origin) return { origin: '', allowed: true };

  const configured = String(env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (configured.includes(origin)) return { origin, allowed: true };

  const hostHeader = typeof req?.headers?.host === 'string' ? req.headers.host.trim() : '';
  if (hostHeader) {
    const sameOriginHttps = `https://${hostHeader}`;
    const sameOriginHttp = `http://${hostHeader}`;
    if (origin === sameOriginHttps || (!isCloudRun(env) && origin === sameOriginHttp)) {
      return { origin, allowed: true };
    }
  }

  if (!isCloudRun(env)) {
    const port = Number(env.PORT || 8080);
    const localOrigins = new Set([
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'http://localhost:8080',
      'http://127.0.0.1:8080',
      `http://localhost:${port}`,
      `http://127.0.0.1:${port}`
    ]);
    if (localOrigins.has(origin)) return { origin, allowed: true };
    if (/^chrome-extension:\/\/[a-p]{32}$/i.test(origin)) return { origin, allowed: true };
  }

  return { origin, allowed: false };
}

function corsHeadersFor(req, env = process.env) {
  const { origin, allowed } = resolveCorsOrigin(req, env);
  const headers = { ...SECURITY_HEADERS };
  if (origin) {
    headers.Vary = 'Origin';
    if (allowed) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
      headers['Access-Control-Allow-Methods'] = 'GET, POST, DELETE, OPTIONS';
    }
  }
  return { headers, allowed };
}

function sendJson(req, res, status, body, env = process.env) {
  const payload = JSON.stringify(body);
  const { headers } = corsHeadersFor(req, env);
  res.writeHead(status, {
    ...headers,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload)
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
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Length': data.length,
    'Cache-Control': cacheControl
  });
  res.end(data);
  return true;
}

export function isAuthorized(req, env = process.env) {
  const expected = String(env.SIDEBUYSIDE_TOKEN || '').trim();
  if (!expected) {
    if (isCloudRun(env) && String(env.CLOUD_RUN_IAM_AUTH || '').trim().toLowerCase() !== 'true') {
      return false;
    }
    return true;
  }
  const provided = typeof req?.headers?.authorization === 'string' ? req.headers.authorization : '';
  const target = `Bearer ${expected}`;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(target, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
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

const CLOUD_HISTORY_DISABLED_ERROR =
  'Persistent shelf vector memory is local-only and disabled on Cloud Run to prevent cross-user data sharing.';

export function createRequestHandler({ env = process.env, reloadEnv = false } = {}) {
  return async function handleRequest(req, res) {
    if (req.method === 'OPTIONS') {
      const { headers, allowed } = corsHeadersFor(req, env);
      if (!allowed) {
        res.writeHead(403, headers);
        return res.end();
      }
      res.writeHead(204, headers);
      return res.end();
    }

    if (reloadEnv) refreshEnv();
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const cloudMode = isCloudRun(env);

    if (req.method === 'GET' && url.pathname === '/health') {
      if (!isAuthorized(req, env)) return sendJson(req, res, 401, { error: 'Unauthorized' }, env);
      const search = searchStatus(env);
      const memory = cloudMode
        ? { ...new VectorStore().stats(), mode: 'ephemeral-per-request' }
        : (await getDefaultStore(env)).stats();
      const provider = resolveLlmProvider(env);
      const geminiConfigured = Boolean(geminiApiKey(env));
      const openaiConfigured = Boolean(env.OPENAI_API_KEY);
      return sendJson(req, res, 200, {
        ok: true,
        service: 'SideBuySide',
        provider,
        aiConfigured: geminiConfigured || openaiConfigured,
        geminiConfigured,
        openaiConfigured,
        model: activeModel(env),
        personas: listPersonas(),
        search,
        embeddings: embeddingStatus(env),
        memory,
        promptOverhead: promptOverhead({ env, memory }),
        tools: toolDefinitions.map((tool) => tool.function.name)
      }, env);
    }

    if (req.method === 'GET' && url.pathname === '/api/personas') {
      return sendJson(req, res, 200, { ok: true, personas: listPersonas() }, env);
    }

    if (req.method === 'POST' && url.pathname === '/api/extract') {
      if (!isAuthorized(req, env)) return sendJson(req, res, 401, { error: 'Unauthorized' }, env);
      try {
        const body = await readJson(req);
        const targetUrl = String(body?.url || '').trim();
        if (!targetUrl) return sendJson(req, res, 400, { error: 'url is required' }, env);
        const offer = await fetchOffer(targetUrl);
        if (!offer.ok) {
          return sendJson(req, res, 422, { ok: false, error: offer.error || 'Could not inspect product URL.' }, env);
        }
        return sendJson(req, res, 200, {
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
        }, env);
      } catch (error) {
        return sendJson(req, res, error.statusCode || 500, { error: error.message || 'Could not extract product.' }, env);
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/tools/quick') {
      if (!isAuthorized(req, env)) return sendJson(req, res, 401, { error: 'Unauthorized' }, env);
      try {
        const body = await readJson(req);
        const tool = String(body?.tool || '');
        if (!SAFE_QUICK_TOOLS.has(tool)) {
          return sendJson(req, res, 400, { error: 'Unsupported quick tool.' }, env);
        }
        const items = Array.isArray(body?.items) ? body.items : [];
        const args = body?.args && typeof body.args === 'object' ? body.args : {};
        const executed = await executeTool(tool, args, items, { env });
        return sendJson(req, res, 200, { ok: true, ...executed }, env);
      } catch (error) {
        return sendJson(req, res, error.statusCode || 500, { error: error.message || 'Tool execution failed.' }, env);
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/chat') {
      if (!isAuthorized(req, env)) return sendJson(req, res, 401, { error: 'Unauthorized' }, env);
      try {
        const body = await readJson(req);
        const history = Array.isArray(body?.history) ? body.history : [];
        const items = Array.isArray(body?.items) ? body.items : [];
        const events = Array.isArray(body?.shelfHistory) ? body.shelfHistory : [];
        const persona = String(body?.persona || 'default');
        const shelfContext = body?.shelfContext && typeof body.shelfContext === 'object' ? body.shelfContext : null;
        if (!history.length) return sendJson(req, res, 400, { error: 'history is required' }, env);

        // On Cloud Run, never share one on-disk vector store across callers: isolate
        // shelf memory to an ephemeral in-memory store scoped to this single request.
        const store = cloudMode ? new VectorStore() : await getDefaultStore(env);
        let memory = null;
        try {
          // Index before answering so SideKick's memory includes what was just saved.
          memory = await syncShelfHistory({ items, events, store });
        } catch (error) {
          console.warn('Shelf history sync failed:', error.message);
        }

        const result = await runSideKick({ history, items, persona, shelfContext, store, env });
        return sendJson(req, res, 200, { ...result, memory }, env);
      } catch (error) {
        console.error(error);
        return sendJson(req, res, error.statusCode || 500, { error: error.message || 'Unexpected server error' }, env);
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/history/sync') {
      if (!isAuthorized(req, env)) return sendJson(req, res, 401, { error: 'Unauthorized' }, env);
      if (cloudMode) return sendJson(req, res, 501, { ok: false, error: CLOUD_HISTORY_DISABLED_ERROR }, env);
      try {
        const body = await readJson(req);
        const store = await getDefaultStore(env);
        const memory = await syncShelfHistory({
          items: Array.isArray(body?.items) ? body.items : [],
          events: Array.isArray(body?.shelfHistory) ? body.shelfHistory : [],
          store
        });
        return sendJson(req, res, 200, { ok: true, memory }, env);
      } catch (error) {
        console.error(error);
        return sendJson(req, res, error.statusCode || 500, { error: error.message || 'Unexpected server error' }, env);
      }
    }

    if (req.method === 'GET' && url.pathname === '/api/history/stats') {
      if (!isAuthorized(req, env)) return sendJson(req, res, 401, { error: 'Unauthorized' }, env);
      if (cloudMode) return sendJson(req, res, 501, { ok: false, error: CLOUD_HISTORY_DISABLED_ERROR }, env);
      const store = await getDefaultStore(env);
      const profile = buildTasteProfile(store);
      const { vector, negativeVector, ...readable } = profile;
      return sendJson(req, res, 200, {
        ok: true,
        memory: store.stats(),
        embeddings: embeddingStatus(env),
        profile: readable
      }, env);
    }

    if (req.method === 'DELETE' && url.pathname === '/api/history') {
      if (!isAuthorized(req, env)) return sendJson(req, res, 401, { error: 'Unauthorized' }, env);
      if (cloudMode) return sendJson(req, res, 501, { ok: false, error: CLOUD_HISTORY_DISABLED_ERROR }, env);
      const store = await getDefaultStore(env);
      const cleared = store.clear();
      await store.save();
      return sendJson(req, res, 200, { ok: true, cleared }, env);
    }

    if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
      if (serveStatic(res, url.pathname)) return;
    }

    return sendJson(req, res, 404, { error: 'Not found' }, env);
  };
}

export function createAppServer({ env = process.env, reloadEnv = false } = {}) {
  const handleRequest = createRequestHandler({ env, reloadEnv });
  return http.createServer((req, res) => {
    // Any error that escapes a route becomes a 500 instead of an unhandled rejection,
    // which would otherwise take the whole Node process down.
    handleRequest(req, res).catch((error) => {
      console.error(error);
      if (!res.headersSent) sendJson(req, res, error.statusCode || 500, { error: 'Unexpected server error' }, env);
      else res.end();
    });
  });
}

const isEntryPoint = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntryPoint) {
  refreshEnv();
  const startup = validateStartupConfig(process.env);
  if (!startup.ok) {
    console.error(startup.error);
    process.exit(1);
  }

  const port = Number(process.env.PORT || 8080);
  const host = isCloudRun(process.env) ? '0.0.0.0' : '127.0.0.1';
  const server = createAppServer({ env: process.env, reloadEnv: true });
  server.listen(port, host, () => {
    console.log(`SideBuySide server listening on http://${host}:${port} (provider: ${resolveLlmProvider(process.env)}, model: ${activeModel(process.env)})`);
  });
}

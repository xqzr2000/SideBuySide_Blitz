import { parsePriceFromText } from './currency.js';
import { openAiModel } from './openai.js';

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
export const DEFAULT_GEMINI_EMBEDDING_MODEL = 'gemini-embedding-001';

export function geminiApiKey(env = process.env) {
  return String(env.GEMINI_API_KEY || env.GOOGLE_API_KEY || '').trim();
}

export function geminiBaseUrl(env = process.env) {
  return String(env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
}

export function geminiModel(env = process.env) {
  return String(env.GEMINI_MODEL || '').trim() || DEFAULT_GEMINI_MODEL;
}

/**
 * Resolve which LLM provider should answer SideKick chat turns.
 * Explicit LLM_PROVIDER wins; otherwise Gemini if GEMINI_API_KEY/GOOGLE_API_KEY is set,
 * else OpenAI if OPENAI_API_KEY is set, else Gemini as the default provider.
 */
export function resolveLlmProvider(env = process.env) {
  const explicit = String(env.LLM_PROVIDER || '').trim().toLowerCase();
  if (explicit === 'gemini' || explicit === 'openai') return explicit;
  if (geminiApiKey(env)) return 'gemini';
  if (env.OPENAI_API_KEY) return 'openai';
  if (env.OPENAI_MODEL) return 'openai';
  return 'gemini';
}

export function activeModel(env = process.env) {
  return resolveLlmProvider(env) === 'gemini' ? geminiModel(env) : openAiModel(env);
}

/**
 * Convert OpenAI-style JSON Schema parameters into a clean Gemini Schema object.
 * Strips unsupported keys like `additionalProperties` and ensures valid types.
 */
export function sanitizeGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object') return { type: 'OBJECT', properties: {} };
  const out = {};
  if (schema.type) {
    out.type = String(schema.type).toUpperCase();
  }
  if (schema.description) out.description = String(schema.description);
  if (Array.isArray(schema.enum)) out.enum = schema.enum.map(String);
  if (schema.items) out.items = sanitizeGeminiSchema(schema.items);
  if (schema.properties && typeof schema.properties === 'object') {
    out.properties = {};
    for (const [key, value] of Object.entries(schema.properties)) {
      out.properties[key] = sanitizeGeminiSchema(value);
    }
  }
  if (Array.isArray(schema.required) && schema.required.length) {
    out.required = schema.required.filter((key) => typeof key === 'string');
  }
  return out;
}

export function toGeminiFunctionDeclarations(toolDefinitions = []) {
  return toolDefinitions
    .filter((tool) => tool?.function?.name)
    .map((tool) => ({
      name: tool.function.name,
      description: tool.function.description || '',
      parameters: sanitizeGeminiSchema(tool.function.parameters)
    }));
}

export function geminiErrorMessage(data, status, label = 'Gemini request') {
  return data?.error?.message || `${label} failed (${status}).`;
}

export function extractGeminiUsage(data) {
  const meta = data?.usageMetadata;
  if (!meta || typeof meta !== 'object') return null;
  const prompt = Number(meta.promptTokenCount) || 0;
  const completion = Number(meta.candidatesTokenCount) || 0;
  const total = Number(meta.totalTokenCount) || prompt + completion;
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: total
  };
}

/**
 * Call Gemini generateContent for one round of SideKick chat + optional function tools.
 */
export async function callGeminiChat({ systemPrompt, contents, tools }, env = process.env, fetchImpl = globalThis.fetch) {
  const apiKey = geminiApiKey(env);
  if (!apiKey) {
    const error = new Error('GEMINI_API_KEY is not configured on the backend (set it, or set LLM_PROVIDER=openai with OPENAI_API_KEY).');
    error.statusCode = 503;
    throw error;
  }

  const model = geminiModel(env);
  const body = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents
  };

  if (tools?.length) {
    body.tools = [{ functionDeclarations: toGeminiFunctionDeclarations(tools) }];
    body.toolConfig = { functionCallingConfig: { mode: 'AUTO' } };
  }

  const temperature = Number(env.GEMINI_TEMPERATURE);
  if (env.GEMINI_TEMPERATURE !== undefined && env.GEMINI_TEMPERATURE !== '' && Number.isFinite(temperature)) {
    body.generationConfig = { ...(body.generationConfig || {}), temperature };
  }

  const url = `${geminiBaseUrl(env)}/models/${encodeURIComponent(model)}:generateContent`;
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify(body)
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(geminiErrorMessage(data, response.status));
    error.statusCode = response.status;
    throw error;
  }

  return data;
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * Search the web for retail offers using Gemini's native Google Search grounding tool.
 */
export async function geminiSearch(query, maxResults = 6, env = process.env, fetchImpl = globalThis.fetch) {
  const apiKey = geminiApiKey(env);
  if (!apiKey) throw new Error('GEMINI_API_KEY is not configured for Gemini web search.');

  const model = String(env.GEMINI_SEARCH_MODEL || '').trim() || geminiModel(env);
  const countryHint = env.GEMINI_SEARCH_COUNTRY || env.OPENAI_SEARCH_COUNTRY || '';
  const marketText = countryHint ? ` Focus on retailers shipping to ${String(countryHint).toUpperCase()}.` : '';
  const url = `${geminiBaseUrl(env)}/models/${encodeURIComponent(model)}:generateContent`;

  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify({
      contents: [{
        role: 'user',
        parts: [{
          text: `Search the web for current retail listings of: ${query}.${marketText} Give one line per listing with the retailer, exact product name, and current price.`
        }]
      }],
      tools: [{ google_search: {} }]
    })
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(geminiErrorMessage(data, response.status, 'Gemini web search'));
  }

  const candidate = data?.candidates?.[0] || {};
  const summary = (candidate.content?.parts || [])
    .map((part) => part.text || '')
    .filter(Boolean)
    .join('\n')
    .trim();

  const grounding = candidate.groundingMetadata || {};
  const chunks = grounding.groundingChunks || [];
  const supports = grounding.groundingSupports || [];

  // Map chunk index to the grounded text segment that cited it so price parsing finds the store's price.
  const snippetByChunk = new Map();
  for (const support of supports) {
    const segText = String(support?.segment?.text || '').trim();
    if (!segText) continue;
    for (const idx of support.groundingChunkIndices || []) {
      if (!snippetByChunk.has(idx)) snippetByChunk.set(idx, segText);
    }
  }

  const seen = new Set();
  const results = [];
  chunks.forEach((chunk, index) => {
    const web = chunk?.web;
    const uri = String(web?.uri || '').trim();
    if (!uri || seen.has(uri)) return;
    seen.add(uri);
    const title = String(web?.title || '').slice(0, 220);
    const snippet = String(snippetByChunk.get(index) || '').slice(0, 600);
    const fromSnippet = parsePriceFromText(`${title} ${snippet}`);
    results.push({
      title,
      url: uri,
      site: hostOf(uri),
      snippet,
      price: fromSnippet.price,
      currency: String(fromSnippet.currency || '').toUpperCase(),
      priceSource: fromSnippet.price != null ? 'snippet' : 'none'
    });
  });

  return {
    results: results.slice(0, maxResults),
    summary: summary.slice(0, 1200)
  };
}

/**
 * Embed texts with Gemini batchEmbedContents.
 */
export async function geminiEmbed(texts, { apiKey, model = DEFAULT_GEMINI_EMBEDDING_MODEL, fetchImpl = globalThis.fetch, env = process.env }) {
  const modelName = model.startsWith('models/') ? model : `models/${model}`;
  const url = `${geminiBaseUrl(env)}/${modelName}:batchEmbedContents`;
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify({
      requests: texts.map((text) => ({
        model: modelName,
        content: { parts: [{ text }] }
      }))
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(geminiErrorMessage(data, response.status, 'Gemini embedding'));
  }
  const vectors = (data.embeddings || []).map((entry) => entry.values);
  if (vectors.length !== texts.length) {
    throw new Error('Gemini returned a different number of vectors than inputs.');
  }
  return vectors;
}

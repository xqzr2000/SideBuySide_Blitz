import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSystemPrompt, runSideKick } from '../src/agent.js';
import { activeModel, resolveLlmProvider, sanitizeGeminiSchema } from '../src/gemini.js';
import { listPersonas, resolvePersona } from '../src/personas.js';
import { clearSearchCache, resolveProvider, searchWeb } from '../src/search.js';
import { clearEmbeddingCache, embedTexts, resolveEmbeddingProvider } from '../src/embeddings.js';
import { localAnswer } from '../src/local-answers.js';

const items = [
  { id: 'a', name: 'Sony WH-1000XM5 Headphones', price: 349.99, currency: 'USD', site: 'bestbuy.com', rating: 4.7, ratingCount: 1200 },
  { id: 'b', name: 'Bose QuietComfort Ultra', price: 399.00, currency: 'USD', site: 'amazon.com', rating: 4.6, ratingCount: 840 }
];

test('listPersonas exposes all 5 SideBuySide business plan personas', () => {
  const ids = listPersonas().map((p) => p.id);
  assert.deepEqual(ids, ['default', 'expert', 'bestie', 'mom', 'financial_advisor']);
  assert.equal(resolvePersona('financial-advisor').id, 'financial_advisor');
  assert.equal(resolvePersona('unknown').id, 'default');
});

test('buildSystemPrompt includes persona voice and collaborative shelf context', () => {
  const prompt = buildSystemPrompt({
    items,
    persona: 'mom',
    shelfContext: {
      title: 'Fall Dorm Essentials',
      budget: 500,
      currency: 'USD',
      comments: [{ authorName: 'Maya', vote: 'up', text: 'The Sony ones are lighter for study sessions' }]
    },
    env: { GEMINI_API_KEY: 'gk' }
  });
  assert.match(prompt, /Active Persona: Mom/);
  assert.match(prompt, /Fall Dorm Essentials/);
  assert.match(prompt, /Target budget: 500 USD/);
  assert.match(prompt, /Maya \[up\]: The Sony ones are lighter/);
  assert.match(prompt, /gemini provider/);
});

test('resolveLlmProvider and activeModel prefer Gemini when GEMINI_API_KEY is present', () => {
  assert.equal(resolveLlmProvider({ GEMINI_API_KEY: 'gk' }), 'gemini');
  assert.equal(activeModel({ GEMINI_API_KEY: 'gk' }), 'gemini-2.5-flash');
  assert.equal(activeModel({ GEMINI_API_KEY: 'gk', GEMINI_MODEL: 'gemini-2.5-pro' }), 'gemini-2.5-pro');
  assert.equal(resolveLlmProvider({ OPENAI_API_KEY: 'ok' }), 'openai');
  assert.equal(resolveLlmProvider({ GEMINI_API_KEY: 'gk', OPENAI_API_KEY: 'ok', LLM_PROVIDER: 'openai' }), 'openai');
});

test('sanitizeGeminiSchema converts JSON schema types cleanly', () => {
  const schema = sanitizeGeminiSchema({
    type: 'object',
    additionalProperties: false,
    properties: {
      strategy: { type: 'string', enum: ['store', 'brand'] },
      ids: { type: 'array', items: { type: 'string' } }
    },
    required: ['strategy']
  });
  assert.equal(schema.type, 'OBJECT');
  assert.equal('additionalProperties' in schema, false);
  assert.equal(schema.properties.strategy.type, 'STRING');
  assert.equal(schema.properties.ids.items.type, 'STRING');
  assert.deepEqual(schema.required, ['strategy']);
});

test('runSideKick executes multi-round Gemini function calling with usage metering and personas', async () => {
  const requests = [];
  let round = 0;
  const fetchImpl = async (url, options) => {
    requests.push({ url, headers: options.headers, body: JSON.parse(options.body) });
    round += 1;
    if (round === 1) {
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            role: 'model',
            parts: [{ functionCall: { name: 'compare_items', args: {} } }]
          }
        }],
        usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 20, totalTokenCount: 220 }
      }), { headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      candidates: [{
        content: {
          role: 'model',
          parts: [{ text: 'From a budget standpoint, the Sony WH-1000XM5 saves you $49.01 with a slightly higher rating.' }]
        }
      }],
      usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 35, totalTokenCount: 335 }
    }), { headers: { 'Content-Type': 'application/json' } });
  };

  const result = await runSideKick({
    history: [{ role: 'user', content: 'compare my shelf for budget value' }],
    items,
    persona: 'financial_advisor',
    env: { GEMINI_API_KEY: 'gem-test-key' },
    fetchImpl
  });

  assert.equal(result.provider, 'gemini');
  assert.equal(result.model, 'gemini-2.5-flash');
  assert.equal(result.persona, 'financial_advisor');
  assert.match(result.message, /Sony WH-1000XM5/);
  assert.equal(result.orchestration[0].tool, 'compare_items');
  assert.deepEqual(result.usage, { promptTokens: 500, completionTokens: 55, totalTokens: 555, requests: 2 });
  assert.equal(requests[0].headers['x-goog-api-key'], 'gem-test-key');
  assert.match(requests[0].url, /models\/gemini-2\.5-flash:generateContent$/);
  assert.equal(requests[1].body.contents.at(-1).parts[0].functionResponse.name, 'compare_items');
});

test('searchWeb uses Gemini Google Search grounding when GEMINI_API_KEY is configured', async () => {
  clearSearchCache();
  assert.equal(resolveProvider({ GEMINI_API_KEY: 'gk' }), 'gemini');

  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    assert.deepEqual(body.tools, [{ google_search: {} }]);
    return new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{ text: 'Best Buy lists Sony WH-1000XM5 for $329.99 today.' }]
        },
        groundingMetadata: {
          groundingChunks: [
            { web: { uri: 'https://www.bestbuy.com/sony-xm5', title: 'Sony WH-1000XM5 - Best Buy' } }
          ],
          groundingSupports: [
            { segment: { text: 'Best Buy lists Sony WH-1000XM5 for $329.99 today.' }, groundingChunkIndices: [0] }
          ]
        }
      }]
    }), { headers: { 'Content-Type': 'application/json' } });
  };

  const result = await searchWeb({ query: 'Sony WH-1000XM5' }, { env: { GEMINI_API_KEY: 'gk' }, fetchImpl });
  assert.equal(result.provider, 'gemini');
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].price, 329.99);
  assert.equal(result.results[0].currency, 'USD');
  assert.equal(result.results[0].site, 'bestbuy.com');
});

test('embedTexts uses Gemini batchEmbedContents when GEMINI_API_KEY is set', async () => {
  clearEmbeddingCache();
  assert.equal(resolveEmbeddingProvider({ GEMINI_API_KEY: 'gk' }), 'gemini');

  const fetchImpl = async (url, options) => {
    assert.match(url, /batchEmbedContents$/);
    assert.equal(options.headers['x-goog-api-key'], 'gk');
    return new Response(JSON.stringify({
      embeddings: [{ values: [3, 4] }]
    }), { headers: { 'Content-Type': 'application/json' } });
  };

  const out = await embedTexts(['Sony headphones'], { env: { GEMINI_API_KEY: 'gk' }, fetchImpl });
  assert.equal(out.provider, 'gemini');
  assert.equal(out.model, 'gemini-embedding-001');
  assert.equal(out.dimensions, 2);
  assert.ok(Math.abs(out.vectors[0][0] - 0.6) < 1e-6);
});

test('localAnswer adapts to active persona and Gemini model', () => {
  const bestieHi = localAnswer('hi', { items, persona: 'bestie', env: { GEMINI_API_KEY: 'gk' } });
  assert.match(bestieHi.message, /Bestie mode/);
  const modelReply = localAnswer('which model are you?', { env: { GEMINI_API_KEY: 'gk' } });
  assert.match(modelReply.message, /gemini-2\.5-flash/);
});

import { executeTool, normalizeItems, toolDefinitions } from './tools.js';
import { searchStatus } from './search.js';
import { embeddingStatus } from './embeddings.js';
import { addUsage, emptyUsage, estimateTokens, openAiBaseUrl, openAiErrorMessage, openAiHeaders, openAiModel } from './openai.js';
import { activeModel, callGeminiChat, extractGeminiUsage, geminiBaseUrl, resolveLlmProvider } from './gemini.js';
import { localAnswer } from './local-answers.js';
import { resolvePersona } from './personas.js';

const MAX_ROUNDS = 8;

function parseToolArgs(value) {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

/**
 * Only user and assistant text turns come from the panel. Anything else (a stray
 * "system" turn, a malformed entry) is dropped rather than forwarded to the model.
 */
function sanitizeHistory(history = []) {
  return history
    .filter((message) => (message?.role === 'user' || message?.role === 'assistant') && typeof message.content === 'string')
    .map(({ role, content }) => ({ role, content }))
    .slice(-20);
}

/**
 * Echo an assistant turn back with only the fields the Chat Completions API accepts
 * as input. Response-only fields such as `annotations` are rejected if sent back.
 */
function assistantTurn(message) {
  const turn = { role: 'assistant', content: message.content ?? null };
  if (message.tool_calls?.length) {
    turn.tool_calls = message.tool_calls.map((call) => ({
      id: call.id,
      type: call.type || 'function',
      function: { name: call.function?.name, arguments: call.function?.arguments ?? '{}' }
    }));
  }
  return turn;
}

async function callOpenAI({ messages, tools }, env = process.env, fetchImpl = globalThis.fetch) {
  if (!env.OPENAI_API_KEY) {
    const error = new Error('Neither GEMINI_API_KEY nor OPENAI_API_KEY is configured on the backend.');
    error.statusCode = 503;
    throw error;
  }

  const body = { model: openAiModel(env), messages };
  // Tool definitions cost thousands of prompt tokens, so they are only attached
  // when the turn might need them.
  if (tools?.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }
  // GPT-5 and o-series models reject any temperature but the default, so it is
  // only sent when explicitly configured for a model that accepts it.
  const temperature = Number(env.OPENAI_TEMPERATURE);
  if (env.OPENAI_TEMPERATURE !== undefined && env.OPENAI_TEMPERATURE !== '' && Number.isFinite(temperature)) {
    body.temperature = temperature;
  }
  if (env.OPENAI_REASONING_EFFORT) body.reasoning_effort = env.OPENAI_REASONING_EFFORT;

  const response = await fetchImpl(`${openAiBaseUrl(env)}/chat/completions`, {
    method: 'POST',
    headers: openAiHeaders(env),
    body: JSON.stringify(body)
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(openAiErrorMessage(data, response.status));
    error.statusCode = response.status;
    throw error;
  }

  return data;
}

function formatShelfContext(shelfContext) {
  if (!shelfContext || typeof shelfContext !== 'object') return [];
  const lines = [];
  if (shelfContext.title) lines.push(`Active SideShelf: "${String(shelfContext.title).slice(0, 120)}".`);
  if (shelfContext.budget != null && Number.isFinite(Number(shelfContext.budget))) {
    lines.push(`Target budget: ${Number(shelfContext.budget)} ${shelfContext.currency || 'USD'}.`);
  }
  if (Array.isArray(shelfContext.comments) && shelfContext.comments.length) {
    const recent = shelfContext.comments.slice(-6).map((c) => {
      const who = String(c.authorName || 'Friend').slice(0, 40);
      const vote = c.vote && c.vote !== 'none' ? ` [${c.vote}]` : '';
      return `- ${who}${vote}: ${String(c.text || '').slice(0, 180)}`;
    });
    lines.push('Recent collaborator comments on this shared shelf:', ...recent);
  }
  return lines;
}

export function buildSystemPrompt({ items = [], env = process.env, memory = null, persona = 'default', shelfContext = null } = {}) {
  const search = searchStatus(env);
  const embeddings = embeddingStatus(env);
  const activePersona = resolvePersona(persona);
  const lines = [
    'You are SideKick, the shopping agent inside SideBuySide (Chrome side panel and web companion).',
    'You do three jobs: organize the Side Shelf, compare what is on it, and search the internet for a better deal on it.',
    '',
    `Active Persona: ${activePersona.name} (${activePersona.badge}).`,
    activePersona.prompt,
    '',
    'Tools:',
    '- list_items, compare_items, price_summary: read the shelf. Call them before any claim about what is saved.',
    '- organize_items and tag_items change the real cards in the side panel, so only call them when the user wants the shelf rearranged or labelled.',
    '- find_duplicates spots the same product saved from two stores; rank_items scores a shortlist on weighted criteria.',
    '- search_deals looks for cheaper listings, fetch_offer opens one listing and reads its live price, evaluate_deal does the savings math.',
    '- search_history, similar_items, taste_profile and recommend_products read the shelf-history vector database: every product ever saved, including cards the user later removed.',
    '',
    'Recommending:',
    '- Ground every recommendation in the history tools. Name the saved products that justify it instead of asserting a preference.',
    '- Items recommended from history are things the user already saved and did not keep; say so rather than passing them off as new finds.',
    '- Say when the profile is thin, and never infer sensitive traits about the user from their shopping history.',
    '',
    'Rules:',
    '- Never invent a price, spec, discount, rating, or stock level. If a field is missing, say it is missing.',
    '- A price is only a fact once fetch_offer or the search provider returned it. Snippet prices are leads; label them as unconfirmed.',
    '- Converted prices come from an offline rate table. Call converted figures approximate whenever you quote one.',
    '- A lower price alone does not make an item better. Weigh rating, review volume, seller, condition, and shipping, and say what you could not check.',
    '- Before recommending an offer, check it is the same model and not used, refurbished, or a bundle.',
    '- You cannot buy anything or add anything to a retailer cart; the side panel and Checkout Hub handle that.',
    '- Be concise by default: a short verdict, then the few facts behind it. Expand only when asked.'
  ];

  lines.push(
    '',
    search.configured
      ? `Web search is available through the ${search.provider} provider.`
      : 'Web search is NOT configured on this backend. If the user asks for better deals, say so plainly and share the setup hint from the tool result instead of guessing at prices.'
  );

  lines.push(embeddings.semantic
    ? `Shelf memory is embedded with ${embeddings.provider} (${embeddings.model}).`
    : 'Shelf memory uses the built-in offline encoder, which matches wording rather than meaning: near-synonyms will not match, so do not read too much into a weak similarity score.');

  const withoutPrice = items.filter((item) => item.price === null).length;
  lines.push(
    '',
    `Shelf right now: ${items.length} saved item${items.length === 1 ? '' : 's'}${withoutPrice ? `, ${withoutPrice} without a price` : ''}.`
  );
  if (memory?.records) {
    lines.push(`Shelf history indexed: ${memory.records} product${memory.records === 1 ? '' : 's'} (${memory.pastItems} no longer on the shelf).`);
  }

  const contextLines = formatShelfContext(shelfContext);
  if (contextLines.length) {
    lines.push('', ...contextLines);
  }

  return lines.join('\n');
}

/** A trimmed prompt for turns that run without tools, so small talk stays cheap. */
export function buildChatOnlyPrompt({ items = [], persona = 'default' } = {}) {
  const activePersona = resolvePersona(persona);
  return [
    'You are SideKick, the shopping agent inside SideBuySide.',
    `Active Persona: ${activePersona.name} (${activePersona.badge}). ${activePersona.prompt}`,
    'You organize the Side Shelf, compare what is on it, and search the internet for better deals on it.',
    'No tools are attached to this turn, so you cannot see shelf details, prices, or the web right now.',
    'Never invent a price, spec, or deal. If answering needs the shelf or a web search, say what you would check and ask the user to request it (for example "compare my shelf" or "find deals").',
    'Be concise.',
    `Shelf right now: ${items.length} saved item${items.length === 1 ? '' : 's'}.`
  ].join('\n');
}

// Words that point at the shelf, its history, prices, or the web: any of these and
// the turn gets the full toolset.
const TOOL_INTENT = new RegExp([
  'shelf', 'items?', 'products?', 'sav(e|ed|ing)', 'compar', '\\bvs\\.?\\b', 'versus', 'cheap', 'pric', 'cost', 'deals?',
  'discount', 'sale', 'offers?', 'coupon', 'buy', 'purchas', 'worth', 'total', 'spend', 'budget', 'afford',
  'organi[sz]e', 'sort', 'group', 'categor', 'tag', 'label', 'rank', 'best', 'better', 'worse', 'top', 'finalist',
  'duplicate', 'same', 'recommend', 'suggest', 'history', 'taste', 'prefer', 'search', 'find', 'look ?up', 'check',
  'https?:', 'www\\.', '\\.com', 'store', 'shop', 'seller', 'brand', 'rating', 'review', 'stock', 'ship',
  'cart', 'order', 'warranty', 'spec', '[$€£¥]', '\\d'
].join('|'), 'i');

// Follow-ups that point back at earlier results ("which one?", "and the second?").
const FOLLOW_UP = /\b(it|its|this|that|these|those|them|they|one|ones|first|second|third|last|which|other|another|cheaper|more|again)\b/i;

/** Decide whether this turn might call a tool before paying to send their definitions. */
export function needsTools(history = []) {
  const turns = sanitizeHistory(history);
  const last = [...turns].reverse().find((turn) => turn.role === 'user')?.content || '';
  if (TOOL_INTENT.test(last)) return true;
  const hasEarlierTurns = turns.length > 1;
  return hasEarlierTurns && FOLLOW_UP.test(last);
}

/** Wrap fetch so every OpenAI or Gemini response, including tool web searches, is tallied. */
function meteredFetch(fetchImpl, env, usage) {
  const openAiBase = openAiBaseUrl(env);
  const gemBase = geminiBaseUrl(env);
  return async (url, options) => {
    const response = await fetchImpl(url, options);
    const strUrl = String(url);
    if (response?.ok && typeof response.clone === 'function') {
      if (strUrl.startsWith(openAiBase)) {
        try {
          addUsage(usage, (await response.clone().json())?.usage);
        } catch {
          // Non-JSON response has no usage.
        }
      } else if (strUrl.startsWith(gemBase)) {
        try {
          const json = await response.clone().json();
          const gemUsage = extractGeminiUsage(json);
          if (gemUsage) addUsage(usage, gemUsage);
        } catch {
          // Non-JSON response has no usage.
        }
      }
    }
    return response;
  };
}

async function runGeminiLoop({ systemPrompt, turns, useTools, safeItems, env, fetchMetered, store, orchestration, actions }) {
  const contents = turns.map((turn) => ({
    role: turn.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: turn.content }]
  }));

  let lastText = '';

  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const result = await callGeminiChat(
      { systemPrompt, contents, tools: useTools ? toolDefinitions : null },
      env,
      fetchMetered
    );
    const candidate = result?.candidates?.[0];
    const parts = candidate?.content?.parts || [];
    if (!parts.length) throw new Error('Gemini returned no assistant message.');

    contents.push({ role: 'model', parts });

    const text = parts.filter((part) => typeof part.text === 'string').map((part) => part.text).join('\n').trim();
    if (text) lastText = text;

    const calls = parts.filter((part) => part.functionCall?.name);
    if (!calls.length) {
      return text || lastText || 'I could not produce a response.';
    }

    const responseParts = [];
    for (const part of calls) {
      const name = part.functionCall.name;
      const args = parseToolArgs(part.functionCall.args);
      let output;
      try {
        const executed = await executeTool(name, args, safeItems, { env, fetchImpl: fetchMetered, store });
        output = executed.result;
        actions.push(...executed.actions);
      } catch (error) {
        output = { error: error.message || 'The tool failed.' };
      }
      orchestration.push({ tool: name, args, output });
      responseParts.push({
        functionResponse: {
          name,
          response: { result: output }
        }
      });
    }
    contents.push({ role: 'user', parts: responseParts });
  }

  return lastText || 'I reached the tool-orchestration limit. Try asking a narrower comparison question.';
}

async function runOpenAiLoop({ systemPrompt, turns, useTools, safeItems, env, fetchMetered, store, orchestration, actions }) {
  const messages = [{ role: 'system', content: systemPrompt }, ...turns];
  let lastText = '';

  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const result = await callOpenAI({ messages, tools: useTools ? toolDefinitions : null }, env, fetchMetered);
    const assistant = result?.choices?.[0]?.message;
    if (!assistant) throw new Error('OpenAI returned no assistant message.');

    messages.push(assistantTurn(assistant));
    if (assistant.content) lastText = assistant.content;

    const calls = assistant.tool_calls || [];
    if (!calls.length) {
      return assistant.content || lastText || 'I could not produce a response.';
    }

    for (const call of calls) {
      const name = call?.function?.name;
      const args = parseToolArgs(call?.function?.arguments);
      let output;
      try {
        const executed = await executeTool(name, args, safeItems, { env, fetchImpl: fetchMetered, store });
        output = executed.result;
        actions.push(...executed.actions);
      } catch (error) {
        // A failing tool should degrade the answer, not the whole conversation.
        output = { error: error.message || 'The tool failed.' };
      }
      orchestration.push({ tool: name, args, output });
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(output)
      });
    }
  }

  return lastText || 'I reached the tool-orchestration limit. Try asking a narrower comparison question.';
}

export async function runSideKick({
  history = [],
  items = [],
  persona = 'default',
  shelfContext = null,
  env = process.env,
  fetchImpl,
  store = null
} = {}) {
  const safeItems = normalizeItems(items);
  const provider = resolveLlmProvider(env);
  const model = activeModel(env);
  const activePersona = resolvePersona(persona);
  const turns = sanitizeHistory(history);
  const lastUser = [...turns].reverse().find((turn) => turn.role === 'user')?.content || '';

  const canned = localAnswer(lastUser, { items: safeItems, env, persona: activePersona });
  if (canned) {
    return {
      message: canned.message,
      orchestration: [],
      actions: [],
      usage: emptyUsage(),
      model,
      provider,
      persona: activePersona.id,
      local: true,
      toolsOffered: false
    };
  }

  const useTools = needsTools(turns);
  const systemPrompt = useTools
    ? buildSystemPrompt({ items: safeItems, env, memory: store?.stats?.() || null, persona: activePersona.id, shelfContext })
    : buildChatOnlyPrompt({ items: safeItems, persona: activePersona.id });

  const orchestration = [];
  const actions = [];
  const usage = emptyUsage();
  const fetchMetered = meteredFetch(fetchImpl || globalThis.fetch, env, usage);

  const message = provider === 'gemini'
    ? await runGeminiLoop({ systemPrompt, turns, useTools, safeItems, env, fetchMetered, store, orchestration, actions })
    : await runOpenAiLoop({ systemPrompt, turns, useTools, safeItems, env, fetchMetered, store, orchestration, actions });

  return {
    message,
    orchestration,
    actions,
    usage,
    model,
    provider,
    persona: activePersona.id,
    local: false,
    toolsOffered: useTools
  };
}

/** Token overhead the panel adds to its own estimate: system prompt plus tool definitions. */
export function promptOverhead({ items = [], env = process.env, memory = null, persona = 'default' } = {}) {
  const safeItems = normalizeItems(items);
  return {
    systemTokens: estimateTokens(buildSystemPrompt({ items: safeItems, env, memory, persona })),
    chatOnlySystemTokens: estimateTokens(buildChatOnlyPrompt({ items: safeItems, persona })),
    toolTokens: estimateTokens(toolDefinitions)
  };
}

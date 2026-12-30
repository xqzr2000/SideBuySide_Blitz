import React, { useEffect, useRef, useState } from 'react';
import { Send, Share2, Sparkles, Trash2 } from 'lucide-react';

const PROMPT_CHIPS = [
  { label: 'Compare all', prompt: 'Compare everything on my shelf and tell me which is the best buy and why.' },
  { label: 'Find deals', prompt: 'Search the web for better deals on my saved items, verify prices, and tell me which actually beat what I saved.' },
  { label: 'Budget check', prompt: 'How does my shelf fit my budget, and where can I save money without giving up quality?' },
  { label: 'Organize by store', prompt: 'Organize my shelf by store so checkout is easier.' },
  { label: 'Spot duplicates', prompt: 'Are any of my saved items the same product from different stores?' },
  { label: 'Rank & tag finalists', prompt: 'Rank my shelf on value for money and tag the top two as finalists.' }
];

function formatMoney(value, currency = 'USD') {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return 'Price unavailable';
  try {
    return new Intl.NumberFormat(undefined, {
      style: currency ? 'currency' : 'decimal',
      currency: currency || undefined,
      maximumFractionDigits: 2
    }).format(Number(value));
  } catch {
    return `${currency} ${Number(value).toFixed(2)}`.trim();
  }
}

export default function ChatView({
  shelf,
  personas,
  activePersonaId,
  onSelectPersona,
  messages,
  sending,
  error,
  tokenTotals,
  aiStatus,
  onSendMessage,
  onClearChat,
  onShareToThread,
  isSavedShelf,
  canEdit = false
}) {
  const [input, setInput] = useState('');
  const [sharedIndex, setSharedIndex] = useState(-1);
  const bottomRef = useRef(null);

  const activePersona = personas.find((p) => p.id === activePersonaId) || personas[0];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  async function handleSubmit(e) {
    e.preventDefault();
    const text = input.trim();
    if (!text || sending) return;
    setInput('');
    await onSendMessage(text);
  }

  async function handleShare(msg, idx) {
    await onShareToThread(msg.content, msg.persona || activePersonaId);
    setSharedIndex(idx);
    setTimeout(() => setSharedIndex(-1), 2500);
  }

  return (
    <div className="chat-page card-surface">
      <div className="chat-topbar">
        <div>
          <div className="small-label">CONSULT A SIDEKICK PERSONA</div>
          <h2>SideKick Chat — {activePersona?.name}</h2>
          <p className="muted small">{activePersona?.tagline}</p>
        </div>
        <div className="chat-top-right">
          <div className="token-pill" title="Tokens used in this conversation">
            Chat: <strong>{tokenTotals.dialogue.toLocaleString()}</strong> · Total: <strong>{tokenTotals.lifetime.toLocaleString()}</strong>
          </div>
          <button type="button" className="btn btn-soft" onClick={onClearChat}>
            <Trash2 size={14} /> Clear
          </button>
        </div>
      </div>

      <div className="persona-switcher" role="tablist" aria-label="SideKick Personas">
        {personas.map((p) => {
          const active = p.id === activePersonaId;
          return (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`persona-card ${active ? 'active' : ''}`}
              style={{ '--p-accent': p.accent }}
              onClick={() => onSelectPersona(p.id)}
            >
              <div className="persona-card-head">
                <span className="persona-dot" />
                <strong>{p.name}</strong>
              </div>
              <span className="persona-badge">{p.badge}</span>
            </button>
          );
        })}
      </div>

      {aiStatus && !aiStatus.aiConfigured && (
        <div className="inline-alert warn">
          SideKick AI key is not active on this server yet. You can still ask local questions ("who are you?", "what can you do?") or use the instant Side-by-Side Comparison Matrix on the SideShelf tab.
        </div>
      )}

      <div className="chat-stream">
        {messages.length === 0 ? (
          <div className="chat-welcome">
            <div className="welcome-badge" style={{ background: activePersona?.accent }}>
              <Sparkles size={18} />
            </div>
            <h3>{activePersona?.name} is ready</h3>
            <p className="muted">{activePersona?.greeting}</p>
            <p className="muted small">
              Looking at <strong>{shelf.title}</strong> ({(shelf.items || []).length} saved items).
            </p>
          </div>
        ) : (
          messages.map((msg, idx) => {
            const pMeta = personas.find((p) => p.id === msg.persona) || activePersona;
            return (
              <div key={idx} className={`chat-row ${msg.role}`}>
                <div className={`chat-bubble ${msg.role}`}>
                  {msg.role === 'assistant' && pMeta && (
                    <div className="bubble-persona" style={{ color: pMeta.accent }}>
                      {pMeta.name} · {pMeta.badge}
                    </div>
                  )}
                  <div className="bubble-content">{msg.content}</div>

                  {msg.actions?.filter((a) => a.type === 'offers' && a.offers?.length).map((action, aIdx) => (
                    <div key={aIdx} className="inline-offers">
                      <div className="offers-title">Deals checked for {action.itemName}</div>
                      <ul>
                        {action.offers.slice(0, 4).map((offer, oIdx) => (
                          <li key={oIdx}>
                            <a href={offer.url} target="_blank" rel="noreferrer">{offer.title || offer.site}</a>
                            <span>
                              {offer.landedPrice ? formatMoney(offer.landedPrice.value, offer.landedPrice.currency) : 'Price TBD'}
                              {offer.savings > 0 ? ` · saves ${formatMoney(offer.savings, offer.landedPrice?.currency)}` : ''}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}

                  {msg.role === 'assistant' && (
                    <div className="bubble-foot">
                      <span>
                        {msg.meta?.local
                          ? 'Answered locally · 0 tokens'
                          : `${(msg.meta?.totalTokens || 0).toLocaleString()} tokens`}
                      </span>
                      {isSavedShelf && canEdit && (
                        <button
                          type="button"
                          className="share-reply-btn"
                          onClick={() => handleShare(msg, idx)}
                        >
                          <Share2 size={12} /> {sharedIndex === idx ? 'Posted to Shelf!' : 'Post to Group Thread'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}

        {sending && (
          <div className="chat-row assistant">
            <div className="chat-bubble assistant pending">
              {activePersona?.name} is analyzing your shelf…
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {error && <div className="inline-alert error">{error}</div>}

      <div className="chat-composer-wrap">
        <div className="chips-row">
          {PROMPT_CHIPS.map((chip) => (
            <button
              key={chip.label}
              type="button"
              className="prompt-chip"
              disabled={sending}
              onClick={() => onSendMessage(chip.prompt)}
            >
              {chip.label}
            </button>
          ))}
        </div>
        <form className="chat-composer" onSubmit={handleSubmit}>
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit(e);
              }
            }}
            placeholder={`Ask ${activePersona?.name} to compare options, check value, or find better deals…`}
            disabled={sending}
          />
          <button type="submit" className="btn btn-primary send-btn" disabled={sending || !input.trim()}>
            <Send size={15} /> Send
          </button>
        </form>
      </div>
    </div>
  );
}

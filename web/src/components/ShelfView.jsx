import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Globe,
  Link2,
  Lock,
  MessageSquare,
  Plus,
  Search,
  Share2,
  ShoppingCart,
  Sparkles,
  Star,
  Table2,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Award
} from 'lucide-react';
import { SHELF_CATEGORIES } from '../data/starters.js';

function formatMoney(value, currency = 'USD') {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return 'Price TBD';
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

export default function ShelfView({
  shelf,
  isSavedShelf,
  canEdit,
  user,
  comments,
  personas,
  onSaveStarter,
  onUpdateShelf,
  onAddItem,
  onRemoveItem,
  onUpdateItem,
  onOpenChatWithPrompt,
  onToggleCheckout,
  onPostComment,
  onDeleteComment,
  onAskPersonaInThread,
  selectedCheckoutIds
}) {
  const [urlInput, setUrlInput] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState('');
  const [showManual, setShowManual] = useState(false);
  const [manual, setManual] = useState({ name: '', price: '', currency: shelf.currency || 'USD', site: '', brand: '', url: '', rating: '', note: '' });

  const [showCompare, setShowCompare] = useState(false);
  const [compareData, setCompareData] = useState(null);
  const [comparing, setComparing] = useState(false);

  const [commentText, setCommentText] = useState('');
  const [commentItemId, setCommentItemId] = useState('');
  const [commentVote, setCommentVote] = useState('none');
  const [postingComment, setPostingComment] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [askingPersonaId, setAskingPersonaId] = useState('');

  const items = shelf.items || [];

  const totals = useMemo(() => {
    let sum = 0;
    let pricedCount = 0;
    const stores = new Set();
    for (const item of items) {
      if (item.site) stores.add(item.site);
      if (typeof item.price === 'number' && Number.isFinite(item.price)) {
        sum += item.price * (item.quantity || 1);
        pricedCount += 1;
      }
    }
    return { sum, pricedCount, storeCount: stores.size };
  }, [items]);

  const votesByItem = useMemo(() => {
    const map = {};
    for (const c of comments || []) {
      if (!c.itemId || !c.vote || c.vote === 'none') continue;
      map[c.itemId] ||= { up: 0, down: 0, pick: 0 };
      if (c.vote === 'up') map[c.itemId].up += 1;
      if (c.vote === 'down') map[c.itemId].down += 1;
      if (c.vote === 'pick') map[c.itemId].pick += 1;
    }
    return map;
  }, [comments]);

  const budgetPct = shelf.budget && shelf.budget > 0
    ? Math.min(100, Math.round((totals.sum / shelf.budget) * 100))
    : null;

  async function handleExtractUrl(e) {
    e.preventDefault();
    const cleaned = urlInput.trim();
    if (!cleaned) return;
    setExtracting(true);
    setExtractError('');
    try {
      const response = await fetch('/api/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: cleaned })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) {
        throw new Error(data.error || 'Could not extract details from that link. Try Quick Add instead.');
      }
      await onAddItem(data.item);
      setUrlInput('');
    } catch (err) {
      setExtractError(err.message);
    } finally {
      setExtracting(false);
    }
  }

  async function handleManualSubmit(e) {
    e.preventDefault();
    if (!manual.name.trim()) return;
    let site = manual.site.trim();
    if (!site && manual.url.trim()) {
      try {
        site = new URL(manual.url.trim()).hostname.replace(/^www\./, '');
      } catch {
        site = '';
      }
    }
    await onAddItem({
      name: manual.name.trim(),
      price: manual.price === '' ? null : Number(manual.price),
      currency: manual.currency || shelf.currency || 'USD',
      site: site || 'Retailer',
      brand: manual.brand.trim(),
      url: manual.url.trim(),
      rating: manual.rating === '' ? null : Number(manual.rating),
      note: manual.note.trim(),
      tags: []
    });
    setManual({ name: '', price: '', currency: shelf.currency || 'USD', site: '', brand: '', url: '', rating: '', note: '' });
    setShowManual(false);
  }

  async function handleToggleCompare() {
    if (showCompare) {
      setShowCompare(false);
      return;
    }
    setShowCompare(true);
    if (!items.length) return;
    setComparing(true);
    try {
      const [compRes, rankRes] = await Promise.all([
        fetch('/api/tools/quick', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tool: 'compare_items', items, args: { currency: shelf.currency || 'USD' } })
        }).then((r) => r.json()),
        fetch('/api/tools/quick', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tool: 'rank_items', items, args: { focus: 'balanced' } })
        }).then((r) => r.json())
      ]);
      setCompareData({
        comparison: compRes.result,
        ranking: rankRes.result
      });
    } catch {
      setCompareData(null);
    } finally {
      setComparing(false);
    }
  }

  async function handleCopyShareLink() {
    if (!isSavedShelf) {
      await onSaveStarter(true);
      return;
    }
    if (!shelf.isShared && canEdit) {
      await onUpdateShelf({ isShared: true });
    }
    const shareUrl = `${window.location.origin}/shelf/${shelf.id}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      window.prompt('Copy this shareable SideShelf link:', shareUrl);
    }
  }

  async function handleCommentSubmit(e) {
    e.preventDefault();
    if (!commentText.trim()) return;
    setPostingComment(true);
    try {
      await onPostComment({
        text: commentText.trim(),
        itemId: commentItemId,
        vote: commentVote
      });
      setCommentText('');
      setCommentVote('none');
      setCommentItemId('');
    } finally {
      setPostingComment(false);
    }
  }

  async function handlePersonaChimeIn(personaId) {
    setAskingPersonaId(personaId);
    try {
      await onAskPersonaInThread(personaId);
    } finally {
      setAskingPersonaId('');
    }
  }

  const categoryLabel = SHELF_CATEGORIES.find((c) => c.id === shelf.category)?.label || 'Shopping Shelf';

  return (
    <div className="shelf-layout">
      <div className="shelf-primary">
        <section className="shelf-hero card-surface">
          <div className="shelf-hero-top">
            <div>
              <div className="pill-row">
                <span className="pill pill-accent">{categoryLabel}</span>
                {isSavedShelf ? (
                  <span className={`pill ${shelf.isShared ? 'pill-green' : 'pill-muted'}`}>
                    {shelf.isShared ? <><Globe size={12} /> Shared link active</> : <><Lock size={12} /> Private shelf</>}
                  </span>
                ) : (
                  <span className="pill pill-amber">Starter Template — Save to customize &amp; share</span>
                )}
              </div>
              <h1 className="shelf-title">{shelf.title}</h1>
              {shelf.description && <p className="shelf-desc">{shelf.description}</p>}
            </div>

            <div className="hero-actions">
              {!isSavedShelf ? (
                <button className="btn btn-primary" onClick={() => onSaveStarter(false)}>
                  <Plus size={15} /> Save to My Shelves
                </button>
              ) : (
                <>
                  {canEdit && (
                    <button
                      className="btn btn-outline"
                      onClick={() => onUpdateShelf({ isShared: !shelf.isShared })}
                      title="Toggle public link sharing"
                    >
                      {shelf.isShared ? <Lock size={14} /> : <Globe size={14} />}
                      {shelf.isShared ? 'Make Private' : 'Enable Sharing'}
                    </button>
                  )}
                  <button className="btn btn-primary" onClick={handleCopyShareLink}>
                    {copiedLink ? <Check size={14} /> : <Share2 size={14} />}
                    {copiedLink ? 'Link Copied!' : 'Share Shelf'}
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="stats-strip">
            <div className="stat-box">
              <span className="stat-label">Items Saved</span>
              <strong>{items.length}</strong>
            </div>
            <div className="stat-box">
              <span className="stat-label">Retailers</span>
              <strong>{totals.storeCount}</strong>
            </div>
            <div className="stat-box">
              <span className="stat-label">Shelf Total</span>
              <strong>{formatMoney(totals.sum, shelf.currency)}</strong>
            </div>
            <div className="stat-box">
              <span className="stat-label">Budget</span>
              <strong>{shelf.budget ? formatMoney(shelf.budget, shelf.currency) : 'Open'}</strong>
              {budgetPct !== null && (
                <div className="budget-bar">
                  <div
                    className={`budget-fill ${totals.sum > shelf.budget ? 'over' : ''}`}
                    style={{ width: `${budgetPct}%` }}
                  />
                </div>
              )}
            </div>
          </div>
        </section>

        <section className="toolbar-panel card-surface">
          <form className="extract-form" onSubmit={handleExtractUrl}>
            <div className="input-icon-wrap">
              <Link2 size={15} className="input-icon" />
              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="Paste any product URL (Amazon, Target, Best Buy, IKEA…) to add a card"
                disabled={extracting}
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={extracting || !urlInput.trim()}>
              {extracting ? 'Extracting…' : 'Add Link'}
            </button>
            <button type="button" className="btn btn-soft" onClick={() => setShowManual((v) => !v)}>
              <Plus size={14} /> Quick Add
            </button>
            <button
              type="button"
              className={`btn ${showCompare ? 'btn-primary' : 'btn-outline'}`}
              onClick={handleToggleCompare}
              disabled={!items.length}
            >
              <Table2 size={14} /> {showCompare ? 'Hide Matrix' : 'Side-by-Side Matrix'}
            </button>
          </form>

          {extractError && <div className="inline-alert error">{extractError}</div>}

          {showManual && (
            <form className="manual-grid" onSubmit={handleManualSubmit}>
              <input
                required
                placeholder="Product name *"
                value={manual.name}
                onChange={(e) => setManual({ ...manual, name: e.target.value })}
              />
              <input
                type="number"
                step="0.01"
                placeholder="Price (e.g. 129.99)"
                value={manual.price}
                onChange={(e) => setManual({ ...manual, price: e.target.value })}
              />
              <input
                placeholder="Store (e.g. bestbuy.com)"
                value={manual.site}
                onChange={(e) => setManual({ ...manual, site: e.target.value })}
              />
              <input
                placeholder="Brand (optional)"
                value={manual.brand}
                onChange={(e) => setManual({ ...manual, brand: e.target.value })}
              />
              <input
                type="url"
                placeholder="Product URL (optional)"
                value={manual.url}
                onChange={(e) => setManual({ ...manual, url: e.target.value })}
              />
              <input
                placeholder="Short note (optional)"
                value={manual.note}
                onChange={(e) => setManual({ ...manual, note: e.target.value })}
              />
              <div className="manual-actions">
                <button type="submit" className="btn btn-primary">Save Product Card</button>
                <button type="button" className="btn btn-soft" onClick={() => setShowManual(false)}>Cancel</button>
              </div>
            </form>
          )}
        </section>

        {showCompare && (
          <section className="card-surface matrix-panel">
            <div className="section-head">
              <div>
                <h2>Side-by-Side Comparison Matrix</h2>
                <p className="muted">Deterministic price, rating, and value-score comparison across stores.</p>
              </div>
              <button
                className="btn btn-soft"
                onClick={() => onOpenChatWithPrompt('Compare everything on my shelf and tell me which is the best buy and why.', 'expert')}
              >
                <Sparkles size={14} /> Ask The Expert
              </button>
            </div>
            {comparing ? (
              <p className="muted">Calculating side-by-side matrix…</p>
            ) : compareData?.ranking?.ranked?.length ? (
              <div className="table-scroll">
                <table className="compare-table">
                  <thead>
                    <tr>
                      <th>Rank</th>
                      <th>Product</th>
                      <th>Store</th>
                      <th>Price</th>
                      <th>Rating</th>
                      <th>Value Score</th>
                      <th>Confidence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {compareData.ranking.ranked.map((entry, idx) => {
                      const source = items.find((i) => i.id === entry.id) || entry;
                      return (
                        <tr key={entry.id}>
                          <td><span className={`rank-badge ${idx === 0 ? 'top' : ''}`}>#{idx + 1}</span></td>
                          <td>
                            <strong>{entry.name}</strong>
                            {entry.missingFields?.length > 0 && (
                              <div className="muted small">Missing: {entry.missingFields.join(', ')}</div>
                            )}
                          </td>
                          <td>{source.site || '—'}</td>
                          <td><strong>{formatMoney(source.price, source.currency)}</strong></td>
                          <td>{source.rating ? `${source.rating} ★ (${source.ratingCount || 0})` : '—'}</td>
                          <td><strong>{entry.score}/100</strong></td>
                          <td><span className="chip">{entry.confidence}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted">Add at least two products to compare them side by side.</p>
            )}
          </section>
        )}

        <section className="cards-grid">
          {items.length === 0 ? (
            <div className="empty-card card-surface">
              <h3>Your SideShelf is empty</h3>
              <p className="muted">Paste a product URL above, click Quick Add, or use the Chrome extension to add products from any retailer.</p>
            </div>
          ) : (
            items.map((item) => {
              const votes = votesByItem[item.id] || { up: 0, down: 0, pick: 0 };
              const inCheckout = selectedCheckoutIds.has(item.id);
              return (
                <article key={item.id} className={`product-card card-surface ${inCheckout ? 'selected-checkout' : ''}`}>
                  <div className="product-card-top">
                    {item.image ? (
                      <img src={item.image} alt="" className="product-thumb" referrerPolicy="no-referrer" />
                    ) : (
                      <div className="product-thumb placeholder">
                        {(item.brand || item.site || item.name || 'S').slice(0, 2).toUpperCase()}
                      </div>
                    )}
                    <div className="product-card-info">
                      <div className="store-row">
                        <span className="store-badge">{item.site || 'Retailer'}</span>
                        {item.rating && (
                          <span className="rating-badge">
                            <Star size={11} fill="currentColor" /> {item.rating}
                            {item.ratingCount ? ` (${item.ratingCount.toLocaleString()})` : ''}
                          </span>
                        )}
                      </div>
                      <h3 className="product-name">{item.name}</h3>
                      <div className="product-price-row">
                        <span className="product-price">{formatMoney(item.price, item.currency)}</span>
                        {item.availability && <span className="avail-tag">{item.availability}</span>}
                      </div>
                    </div>
                  </div>

                  {(item.tags?.length > 0 || item.note) && (
                    <div className="product-notes">
                      {item.tags?.length > 0 && (
                        <div className="tag-list">
                          {item.tags.map((tag) => <span key={tag} className="tag-chip">{tag}</span>)}
                        </div>
                      )}
                      {item.note && <p className="note-text">{item.note}</p>}
                    </div>
                  )}

                  {(votes.up > 0 || votes.pick > 0 || votes.down > 0) && (
                    <div className="vote-summary">
                      {votes.pick > 0 && <span className="vote-pill pick"><Award size={12} /> {votes.pick} Top Pick</span>}
                      {votes.up > 0 && <span className="vote-pill up"><ThumbsUp size={12} /> {votes.up}</span>}
                      {votes.down > 0 && <span className="vote-pill down"><ThumbsDown size={12} /> {votes.down}</span>}
                    </div>
                  )}

                  <div className="product-card-actions">
                    <button
                      type="button"
                      className={`card-btn ${inCheckout ? 'active' : ''}`}
                      onClick={() => onToggleCheckout(item.id)}
                    >
                      <ShoppingCart size={13} /> {inCheckout ? 'In Checkout' : 'Checkout'}
                    </button>
                    <button
                      type="button"
                      className="card-btn"
                      onClick={() => onOpenChatWithPrompt(
                        `Search the web for a better deal on "${item.name}" (item id ${item.id}). Verify prices and tell me if any offer beats ${formatMoney(item.price, item.currency)}.`,
                        'default'
                      )}
                    >
                      <Search size={13} /> Find Deals
                    </button>
                    {item.url && (
                      <a className="card-btn" href={item.url} target="_blank" rel="noreferrer">
                        <ExternalLink size={13} /> Store
                      </a>
                    )}
                    {canEdit && (
                      <button
                        type="button"
                        className="card-btn danger"
                        onClick={() => onRemoveItem(item.id)}
                        title="Remove from shelf"
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </section>
      </div>

      <aside className="collab-sidebar card-surface">
        <div className="collab-head">
          <div className="collab-title">
            <MessageSquare size={16} />
            <h2>Group Decisions &amp; Personas</h2>
          </div>
          <p className="muted small">
            {isSavedShelf
              ? 'Invite friends or roommates with your Share link to vote, comment, or ask a SideKick persona.'
              : 'Save this shelf to unlock shareable links and live friend comments.'}
          </p>
        </div>

        {(!isSavedShelf || canEdit) && (
          <div className="persona-quick-box">
            <div className="small-label">Invite a SideKick Persona to weigh in</div>
            <div className="persona-mini-grid">
              {personas.filter((p) => p.id !== 'default').map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="persona-mini-btn"
                  style={{ '--p-accent': p.accent }}
                  disabled={askingPersonaId === p.id}
                  onClick={() => handlePersonaChimeIn(p.id)}
                >
                  <span className="persona-dot" />
                  <span>{askingPersonaId === p.id ? 'Thinking…' : p.shortName}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="comments-feed">
          {!isSavedShelf ? (
            <div className="empty-comments">
              <p className="muted small">Click <strong>Save to My Shelves</strong> to start a live collaborative thread with friends and roommates.</p>
            </div>
          ) : comments.length === 0 ? (
            <div className="empty-comments">
              <p className="muted small">No comments or votes yet. Drop a note or tap a persona above for a second opinion.</p>
            </div>
          ) : (
            comments.map((c) => {
              const targetItem = items.find((i) => i.id === c.itemId);
              const personaMeta = personas.find((p) => p.id === c.persona);
              return (
                <div key={c.id} className={`comment-bubble ${c.authorRole === 'sidekick' ? 'ai' : ''}`}>
                  <div className="comment-meta">
                    <strong style={c.authorRole === 'sidekick' && personaMeta ? { color: personaMeta.accent } : undefined}>
                      {c.authorRole === 'sidekick' && personaMeta ? `${personaMeta.name} (SideKick)` : c.authorName}
                    </strong>
                    {c.vote && c.vote !== 'none' && (
                      <span className={`vote-pill ${c.vote}`}>
                        {c.vote === 'pick' ? 'Top Pick' : c.vote === 'up' ? 'Upvote' : 'Pass'}
                      </span>
                    )}
                    {user && c.authorId === user.uid && (
                      <button
                        type="button"
                        className="icon-tiny"
                        onClick={() => onDeleteComment(c.id)}
                        title="Delete comment"
                      >
                        <Trash2 size={11} />
                      </button>
                    )}
                  </div>
                  {targetItem && <div className="comment-target">On: {targetItem.name}</div>}
                  <p className="comment-text">{c.text}</p>
                </div>
              );
            })
          )}
        </div>

        <form className="comment-form" onSubmit={handleCommentSubmit}>
          <div className="comment-controls">
            <select value={commentItemId} onChange={(e) => setCommentItemId(e.target.value)}>
              <option value="">General shelf note</option>
              {items.map((item) => (
                <option key={item.id} value={item.id}>Re: {item.name.slice(0, 36)}</option>
              ))}
            </select>
            <select value={commentVote} onChange={(e) => setCommentVote(e.target.value)}>
              <option value="none">No vote</option>
              <option value="pick">Top Pick</option>
              <option value="up">Upvote</option>
              <option value="down">Pass</option>
            </select>
          </div>
          <textarea
            rows={2}
            value={commentText}
            onChange={(e) => setCommentText(e.target.value)}
            placeholder={isSavedShelf ? 'Share your opinion or ask your roommate…' : 'Save shelf first to post comments…'}
            disabled={postingComment}
          />
          <button type="submit" className="btn btn-primary full" disabled={postingComment || !commentText.trim()}>
            {postingComment ? 'Posting…' : (user ? 'Post Opinion' : 'Sign in with Google & Post')}
          </button>
        </form>
      </aside>
    </div>
  );
}

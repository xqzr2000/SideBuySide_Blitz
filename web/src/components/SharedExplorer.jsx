import React, { useState } from 'react';
import { Copy, Globe, Lock, Plus, Trash2, Users } from 'lucide-react';
import { SHELF_CATEGORIES, STARTER_SHELVES } from '../data/starters.js';

function formatMoney(value, currency = 'USD') {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return 'Open';
  try {
    return new Intl.NumberFormat(undefined, {
      style: currency ? 'currency' : 'decimal',
      currency: currency || undefined,
      maximumFractionDigits: 0
    }).format(Number(value));
  } catch {
    return `${currency} ${value}`;
  }
}

export default function SharedExplorer({
  user,
  myShelves,
  sharedShelves,
  activeShelfId,
  onSelectShelf,
  onSelectStarter,
  onCreateShelf,
  onCloneShelf,
  onDeleteShelf
}) {
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({
    title: '',
    description: '',
    category: 'dorm',
    budget: '',
    currency: 'USD',
    isShared: true
  });
  const [creating, setCreating] = useState(false);

  async function handleCreate(e) {
    e.preventDefault();
    if (!form.title.trim()) return;
    setCreating(true);
    try {
      await onCreateShelf({
        ...form,
        budget: form.budget === '' ? null : Number(form.budget)
      });
      setForm({ title: '', description: '', category: 'dorm', budget: '', currency: 'USD', isShared: true });
      setShowCreate(false);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="explorer-page">
      <section className="card-surface explorer-header">
        <div>
          <div className="small-label">COLLABORATIVE SIDESHELVES</div>
          <h1>Your Shelves &amp; Campus Collections</h1>
          <p className="muted">
            Organize shopping projects by goal, share shelves with friends or roommates, or clone a starter list to customize your own.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setShowCreate((v) => !v)}>
          <Plus size={15} /> New SideShelf
        </button>
      </section>

      {showCreate && (
        <form className="card-surface create-shelf-form" onSubmit={handleCreate}>
          <h2>Create a New SideShelf</h2>
          <div className="form-grid">
            <label>
              Shelf Title *
              <input
                required
                maxLength={100}
                placeholder="e.g. Fall Dorm Move-In, Apartment Kitchen, Laptop Shortlist"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
              />
            </label>
            <label>
              Category
              <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                {SHELF_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>{c.label}</option>
                ))}
              </select>
            </label>
            <label>
              Target Budget (optional)
              <input
                type="number"
                min="0"
                step="1"
                placeholder="e.g. 500"
                value={form.budget}
                onChange={(e) => setForm({ ...form, budget: e.target.value })}
              />
            </label>
            <label>
              Currency
              <select value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
                <option value="USD">USD ($)</option>
                <option value="CAD">CAD (CA$)</option>
                <option value="EUR">EUR (€)</option>
                <option value="GBP">GBP (£)</option>
              </select>
            </label>
          </div>
          <label>
            Description / Goal
            <textarea
              rows={2}
              maxLength={400}
              placeholder="What are you shopping for, or who are you splitting this with?"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={form.isShared}
              onChange={(e) => setForm({ ...form, isShared: e.target.checked })}
            />
            <span>Make shareable so friends and roommates with the link can view, vote, and comment</span>
          </label>
          <div className="manual-actions">
            <button type="submit" className="btn btn-primary" disabled={creating || !form.title.trim()}>
              {creating ? 'Creating…' : (user ? 'Create SideShelf' : 'Sign in with Google & Create')}
            </button>
            <button type="button" className="btn btn-soft" onClick={() => setShowCreate(false)}>Cancel</button>
          </div>
        </form>
      )}

      <section className="explorer-section">
        <h2>My Saved Shelves</h2>
        {!user ? (
          <div className="card-surface muted-box">
            Sign in with Google to save unlimited private or shared SideShelves and sync your shopping decisions.
          </div>
        ) : myShelves.length === 0 ? (
          <div className="card-surface muted-box">
            You have not saved a shelf yet. Create one above or clone one of the starter templates below.
          </div>
        ) : (
          <div className="shelf-list-grid">
            {myShelves.map((s) => (
              <article key={s.id} className={`shelf-mini-card card-surface ${activeShelfId === s.id ? 'active' : ''}`}>
                <div className="pill-row">
                  <span className="pill pill-accent">{s.category}</span>
                  <span className={`pill ${s.isShared ? 'pill-green' : 'pill-muted'}`}>
                    {s.isShared ? <><Globe size={11} /> Shared</> : <><Lock size={11} /> Private</>}
                  </span>
                </div>
                <h3>{s.title}</h3>
                {s.description && <p className="muted small">{s.description}</p>}
                <div className="muted small">
                  {(s.items || []).length} items · Budget {formatMoney(s.budget, s.currency)}
                </div>
                <div className="shelf-mini-actions">
                  <button type="button" className="btn btn-primary" onClick={() => onSelectShelf(s)}>Open Shelf</button>
                  <button type="button" className="btn btn-soft" onClick={() => onDeleteShelf(s.id)} title="Delete shelf">
                    <Trash2 size={14} />
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="explorer-section">
        <div className="section-head">
          <h2><Users size={18} /> Shared Community &amp; Campus Shelves</h2>
        </div>
        <div className="shelf-list-grid">
          {sharedShelves.map((s) => (
            <article key={s.id} className={`shelf-mini-card card-surface ${activeShelfId === s.id ? 'active' : ''}`}>
              <div className="pill-row">
                <span className="pill pill-green"><Globe size={11} /> Shared by {s.ownerName}</span>
                <span className="pill pill-muted">{s.category}</span>
              </div>
              <h3>{s.title}</h3>
              {s.description && <p className="muted small">{s.description}</p>}
              <div className="muted small">
                {(s.items || []).length} items · Budget {formatMoney(s.budget, s.currency)}
              </div>
              <div className="shelf-mini-actions">
                <button type="button" className="btn btn-primary" onClick={() => onSelectShelf(s)}>View &amp; Collaborate</button>
                <button type="button" className="btn btn-outline" onClick={() => onCloneShelf(s)}>
                  <Copy size={13} /> Clone
                </button>
              </div>
            </article>
          ))}

          {STARTER_SHELVES.map((starter) => (
            <article key={starter.id} className={`shelf-mini-card card-surface ${activeShelfId === starter.id ? 'active' : ''}`}>
              <div className="pill-row">
                <span className="pill pill-amber">Starter Template</span>
                <span className="pill pill-muted">{starter.category}</span>
              </div>
              <h3>{starter.title}</h3>
              <p className="muted small">{starter.description}</p>
              <div className="muted small">
                {starter.items.length} items · Budget {formatMoney(starter.budget, starter.currency)}
              </div>
              <div className="shelf-mini-actions">
                <button type="button" className="btn btn-primary" onClick={() => onSelectStarter(starter)}>Explore</button>
                <button type="button" className="btn btn-outline" onClick={() => onCloneShelf(starter)}>
                  <Copy size={13} /> Save Copy
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}

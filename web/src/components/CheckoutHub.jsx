import React, { useMemo, useState } from 'react';
import { CheckCircle2, ExternalLink, PackageCheck, ShoppingBag, Store, Trash2 } from 'lucide-react';

function formatMoney(value, currency = 'USD') {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return 'TBD';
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

export default function CheckoutHub({
  shelf,
  selectedCheckoutIds,
  onToggleCheckout,
  onSelectAllCheckout,
  batches,
  user,
  onSaveBatch,
  onUpdateBatch,
  onDeleteBatch
}) {
  const [saving, setSaving] = useState(false);
  const [retailerStatus, setRetailerStatus] = useState({});

  const items = shelf.items || [];
  const chosenItems = useMemo(() => {
    if (selectedCheckoutIds.size === 0) return items;
    return items.filter((item) => selectedCheckoutIds.has(item.id));
  }, [items, selectedCheckoutIds]);

  const groupedRetailers = useMemo(() => {
    const map = new Map();
    for (const item of chosenItems) {
      const site = item.site || 'Direct Merchant';
      if (!map.has(site)) {
        map.set(site, {
          site,
          items: [],
          subtotal: 0,
          currency: item.currency || shelf.currency || 'USD',
          status: retailerStatus[site] || 'pending'
        });
      }
      const group = map.get(site);
      group.items.push(item);
      if (typeof item.price === 'number' && Number.isFinite(item.price)) {
        group.subtotal += item.price * (item.quantity || 1);
      }
    }
    return [...map.values()].map((g) => ({
      ...g,
      itemCount: g.items.reduce((acc, i) => acc + (i.quantity || 1), 0),
      subtotal: Math.round(g.subtotal * 100) / 100
    }));
  }, [chosenItems, retailerStatus, shelf.currency]);

  const grandTotal = useMemo(
    () => Math.round(groupedRetailers.reduce((sum, g) => sum + g.subtotal, 0) * 100) / 100,
    [groupedRetailers]
  );

  function launchRetailer(group) {
    const urls = group.items.map((i) => i.url).filter(Boolean);
    urls.slice(0, 5).forEach((url) => window.open(url, '_blank', 'noopener,noreferrer'));
    setRetailerStatus((prev) => ({ ...prev, [group.site]: 'launched' }));
  }

  function markRetailerOrdered(site) {
    setRetailerStatus((prev) => ({
      ...prev,
      [site]: prev[site] === 'ordered' ? 'pending' : 'ordered'
    }));
  }

  async function handleSavePlan() {
    if (!groupedRetailers.length) return;
    setSaving(true);
    try {
      const allOrdered = groupedRetailers.every((g) => g.status === 'ordered');
      await onSaveBatch({
        shelfId: shelf.id || 'starter',
        shelfTitle: shelf.title,
        retailers: groupedRetailers,
        totalEstimate: grandTotal,
        currency: shelf.currency || 'USD',
        status: allOrdered ? 'completed' : 'in_progress'
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleSavedRetailerStatus(batch, site) {
    const nextRetailers = (batch.retailers || []).map((r) =>
      r.site === site
        ? { ...r, status: r.status === 'ordered' ? 'pending' : 'ordered' }
        : r
    );
    const allOrdered = nextRetailers.length > 0 && nextRetailers.every((r) => r.status === 'ordered');
    await onUpdateBatch(batch.id, {
      retailers: nextRetailers,
      status: allOrdered ? 'completed' : 'in_progress'
    });
  }

  return (
    <div className="checkout-page">
      <section className="card-surface checkout-hero">
        <div>
          <div className="small-label">CONSOLIDATED MULTI-RETAILER CHECKOUT</div>
          <h1>One Checkout Hub Across Every Store</h1>
          <p className="muted">
            Group items from <strong>{shelf.title}</strong> by merchant, launch each store cart in one click, and track your orders in one place.
          </p>
        </div>
        <div className="checkout-summary-box">
          <div className="muted small">Estimated Combined Total</div>
          <div className="checkout-grand-total">{formatMoney(grandTotal, shelf.currency)}</div>
          <div className="muted small">{chosenItems.length} item{chosenItems.length === 1 ? '' : 's'} across {groupedRetailers.length} retailer{groupedRetailers.length === 1 ? '' : 's'}</div>
          <button
            type="button"
            className="btn btn-primary full"
            onClick={handleSavePlan}
            disabled={saving || !groupedRetailers.length}
          >
            <PackageCheck size={15} /> {saving ? 'Saving…' : (user ? 'Save & Track Checkout Plan' : 'Sign in with Google & Save Plan')}
          </button>
        </div>
      </section>

      <section className="card-surface checkout-selector">
        <div className="section-head">
          <h2>Choose Items for This Checkout</h2>
          <button type="button" className="btn btn-soft" onClick={onSelectAllCheckout}>
            {selectedCheckoutIds.size === items.length ? 'Reset Selection' : 'Select All Items'}
          </button>
        </div>
        <div className="checkout-item-chips">
          {items.map((item) => {
            const active = selectedCheckoutIds.size === 0 || selectedCheckoutIds.has(item.id);
            return (
              <button
                key={item.id}
                type="button"
                className={`checkout-toggle-chip ${active ? 'active' : ''}`}
                onClick={() => onToggleCheckout(item.id)}
              >
                <span className="chip-check">{active ? '✓' : '+'}</span>
                <span>{item.name.slice(0, 40)}</span>
                <strong>{formatMoney(item.price, item.currency)}</strong>
              </button>
            );
          })}
        </div>
      </section>

      <section className="retailer-grid">
        {groupedRetailers.map((group) => (
          <article key={group.site} className={`retailer-card card-surface ${group.status}`}>
            <div className="retailer-head">
              <div className="retailer-name">
                <Store size={16} />
                <h3>{group.site}</h3>
              </div>
              <span className={`status-pill ${group.status}`}>
                {group.status === 'ordered' ? 'Ordered' : group.status === 'launched' ? 'Cart Opened' : 'Ready'}
              </span>
            </div>

            <ul className="retailer-items">
              {group.items.map((item) => (
                <li key={item.id}>
                  <div>
                    <strong>{item.name}</strong>
                    <div className="muted small">Qty {item.quantity || 1}</div>
                  </div>
                  <span>{formatMoney(item.price, item.currency)}</span>
                </li>
              ))}
            </ul>

            <div className="retailer-foot">
              <div>
                <span className="muted small">Store Subtotal</span>
                <div className="retailer-subtotal">{formatMoney(group.subtotal, group.currency)}</div>
              </div>
              <div className="retailer-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => launchRetailer(group)}
                  disabled={!group.items.some((i) => i.url)}
                >
                  <ExternalLink size={14} /> Open Store
                </button>
                <button
                  type="button"
                  className={`btn ${group.status === 'ordered' ? 'btn-success' : 'btn-outline'}`}
                  onClick={() => markRetailerOrdered(group.site)}
                >
                  <CheckCircle2 size={14} /> {group.status === 'ordered' ? 'Ordered' : 'Mark Ordered'}
                </button>
              </div>
            </div>
          </article>
        ))}
      </section>

      <section className="card-surface saved-batches">
        <div className="section-head">
          <div>
            <h2>Saved Checkout Plans &amp; Order Tracker</h2>
            <p className="muted small">Track multi-store purchases across every retailer in one checklist.</p>
          </div>
        </div>

        {!user ? (
          <p className="muted">Sign in with Google and save a checkout plan above to track your multi-store orders here.</p>
        ) : batches.length === 0 ? (
          <p className="muted">No saved checkout plans yet. Click <strong>Save &amp; Track Checkout Plan</strong> above to start tracking.</p>
        ) : (
          <div className="batch-list">
            {batches.map((batch) => (
              <div key={batch.id} className="batch-card">
                <div className="batch-head">
                  <div>
                    <div className="batch-title-row">
                      <ShoppingBag size={15} />
                      <strong>{batch.shelfTitle}</strong>
                      <span className={`status-pill ${batch.status}`}>{batch.status.replace('_', ' ')}</span>
                    </div>
                    <div className="muted small">
                      {formatMoney(batch.totalEstimate, batch.currency)} · {(batch.retailers || []).length} stores · {new Date(batch.createdAt).toLocaleDateString()}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-soft"
                    onClick={() => onDeleteBatch(batch.id)}
                    title="Delete checkout plan"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
                <div className="batch-retailers">
                  {(batch.retailers || []).map((r) => (
                    <button
                      key={r.site}
                      type="button"
                      className={`batch-store-pill ${r.status}`}
                      onClick={() => handleToggleSavedRetailerStatus(batch, r.site)}
                    >
                      <CheckCircle2 size={13} />
                      <span>{r.site}</span>
                      <strong>{formatMoney(r.subtotal, r.currency)}</strong>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

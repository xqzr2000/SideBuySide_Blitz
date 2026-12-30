import React, { useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  ExternalLink,
  Layers,
  LogIn,
  LogOut,
  MessageCircle,
  ShoppingBag,
  Sparkles,
  Users
} from 'lucide-react';
import {
  auth,
  getStandaloneUrl,
  isEmbeddedFrame,
  signInWithGoogle,
  signOutUser
} from './firebase.js';
import { DEFAULT_PERSONAS, STARTER_SHELVES } from './data/starters.js';
import {
  createShelf,
  deleteCheckoutBatch,
  deleteShelf,
  deleteShelfComment,
  postShelfComment,
  sanitizeItem,
  saveCheckoutBatch,
  subscribeSharedShelves,
  subscribeShelfById,
  subscribeShelfComments,
  subscribeUserCheckoutBatches,
  subscribeUserShelves,
  updateCheckoutBatch,
  updateShelf
} from './services/shelves.js';
import ShelfView from './components/ShelfView.jsx';
import ChatView from './components/ChatView.jsx';
import CheckoutHub from './components/CheckoutHub.jsx';
import SharedExplorer from './components/SharedExplorer.jsx';

function parseRouteShelfId() {
  const match = window.location.pathname.match(/^\/shelf\/([a-zA-Z0-9_-]+)/);
  return match ? match[1] : null;
}

function parseExtensionImport() {
  try {
    const hash = window.location.hash || '';
    const match = hash.match(/import=([^&]+)/);
    if (!match) return null;
    const decoded = JSON.parse(decodeURIComponent(escape(atob(decodeURIComponent(match[1])))));
    if (!Array.isArray(decoded?.items) || !decoded.items.length) return null;
    return {
      id: 'extension-import',
      title: String(decoded.title || 'My Chrome Extension Shelf').slice(0, 100),
      description: 'Imported from your SideBuySide Chrome extension. Save it to share with friends or use the Checkout Hub.',
      category: 'general',
      budget: null,
      currency: decoded.items[0]?.currency || 'USD',
      isShared: false,
      items: decoded.items.map(sanitizeItem)
    };
  } catch {
    return null;
  }
}

export default function App() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [authNotice, setAuthNotice] = useState('');
  const [showOpenInBrowser, setShowOpenInBrowser] = useState(false);

  const [activeTab, setActiveTab] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const t = params.get('tab');
    return ['shelf', 'chat', 'checkout', 'shelves'].includes(t) ? t : 'shelf';
  });

  const [myShelves, setMyShelves] = useState([]);
  const [sharedShelves, setSharedShelves] = useState([]);
  const [routeShelfId, setRouteShelfId] = useState(() => parseRouteShelfId());
  const [routeShelf, setRouteShelf] = useState(null);

  const [starterShelf, setStarterShelf] = useState(() => parseExtensionImport() || STARTER_SHELVES[0]);
  const [activeSavedShelfId, setActiveSavedShelfId] = useState(() => parseRouteShelfId());
  const [comments, setComments] = useState([]);
  const [batches, setBatches] = useState([]);

  const [personas, setPersonas] = useState(DEFAULT_PERSONAS);
  const [activePersonaId, setActivePersonaId] = useState('default');
  const [chatMessages, setChatMessages] = useState([]);
  const [chatSending, setChatSending] = useState(false);
  const [chatError, setChatError] = useState('');
  const [tokenTotals, setTokenTotals] = useState({ dialogue: 0, lifetime: 0 });
  const [aiStatus, setAiStatus] = useState(null);

  const [selectedCheckoutIds, setSelectedCheckoutIds] = useState(new Set());
  const [toast, setToast] = useState('');

  function flash(msg) {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 3500);
  }

  useEffect(() => {
    if (isEmbeddedFrame()) {
      setShowOpenInBrowser(true);
    }

    fetch('/health')
      .then((r) => r.json())
      .then((data) => {
        setAiStatus(data);
        if (Array.isArray(data.personas) && data.personas.length) {
          setPersonas(data.personas);
        }
      })
      .catch(() => {});
  }, []);

  // Auth listener + gated personal Firestore subscriptions
  useEffect(() => {
    let unsubMyShelves = null;
    let unsubBatches = null;

    const unsubAuth = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);

      unsubMyShelves?.();
      unsubMyShelves = null;
      unsubBatches?.();
      unsubBatches = null;

      if (!currentUser) {
        setMyShelves([]);
        setBatches([]);
        return;
      }

      setAuthNotice('');
      unsubMyShelves = subscribeUserShelves(
        currentUser.uid,
        (docs) => setMyShelves(docs),
        (err) => setAuthNotice(`Could not load your shelves: ${err.message}`)
      );

      unsubBatches = subscribeUserCheckoutBatches(
        currentUser.uid,
        (docs) => setBatches(docs),
        (err) => setAuthNotice(`Could not load checkout plans: ${err.message}`)
      );
    });

    return () => {
      unsubAuth();
      unsubMyShelves?.();
      unsubBatches?.();
    };
  }, []);

  // Public shared shelves subscription (explicitly filtered by isShared == true)
  useEffect(() => {
    const unsub = subscribeSharedShelves(
      (docs) => setSharedShelves(docs),
      () => {}
    );
    return () => unsub();
  }, []);

  // Direct /shelf/:id subscription when visiting a shared or private shelf link
  useEffect(() => {
    if (!authReady || !routeShelfId) {
      if (!routeShelfId) setRouteShelf(null);
      return undefined;
    }
    const unsub = subscribeShelfById(
      routeShelfId,
      (docData) => {
        if (docData) {
          setRouteShelf(docData);
          setActiveSavedShelfId(docData.id);
        } else {
          setRouteShelf(null);
        }
      },
      () => setRouteShelf(null)
    );
    return () => unsub();
  }, [authReady, routeShelfId, user?.uid]);

  const activeShelf = useMemo(() => {
    if (activeSavedShelfId) {
      const found =
        myShelves.find((s) => s.id === activeSavedShelfId) ||
        sharedShelves.find((s) => s.id === activeSavedShelfId) ||
        (routeShelf?.id === activeSavedShelfId ? routeShelf : null);
      if (found) return found;
    }
    return starterShelf;
  }, [activeSavedShelfId, myShelves, sharedShelves, routeShelf, starterShelf]);

  const isSavedShelf = Boolean(activeSavedShelfId && activeShelf?.ownerId);
  const canEdit = !isSavedShelf || Boolean(user && activeShelf.ownerId === user.uid);

  // Subscribe to comments on the currently viewed saved shelf
  useEffect(() => {
    if (!isSavedShelf || !activeShelf?.id) {
      setComments([]);
      return undefined;
    }
    const unsub = subscribeShelfComments(
      activeShelf.id,
      (docs) => setComments(docs),
      () => setComments([])
    );
    return () => unsub();
  }, [isSavedShelf, activeShelf?.id]);

  async function requireSignedInUser() {
    if (auth.currentUser) return auth.currentUser;
    try {
      const signedIn = await signInWithGoogle();
      if (signedIn) {
        setAuthNotice('');
        return signedIn;
      }
      return null;
    } catch (err) {
      const code = err?.code || '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/unauthorized-domain'
      ) {
        setShowOpenInBrowser(true);
        setAuthNotice('Sign-in popup could not complete here. Open the app in a standalone browser tab to sign in with Google.');
      } else {
        setAuthNotice(err?.message || 'Sign-in failed.');
      }
      return null;
    }
  }

  function navigateToShelf(shelfDoc) {
    setActiveSavedShelfId(shelfDoc.id);
    setRouteShelfId(shelfDoc.id);
    setSelectedCheckoutIds(new Set());
    window.history.replaceState({}, '', `/shelf/${shelfDoc.id}`);
    setActiveTab('shelf');
  }

  function selectStarter(starter) {
    setActiveSavedShelfId(null);
    setRouteShelfId(null);
    setStarterShelf(starter);
    setSelectedCheckoutIds(new Set());
    window.history.replaceState({}, '', '/');
    setActiveTab('shelf');
  }

  async function handleSaveStarter(enableShare = false) {
    const signedIn = await requireSignedInUser();
    if (!signedIn) return null;
    const created = await createShelf(signedIn, {
      ...starterShelf,
      isShared: enableShare ? true : Boolean(starterShelf.isShared)
    });
    navigateToShelf(created);
    flash(enableShare ? 'Shelf saved & ready to share!' : 'Shelf saved to your account.');
    return created;
  }

  async function handleCreateShelf(input) {
    const signedIn = await requireSignedInUser();
    if (!signedIn) return;
    const created = await createShelf(signedIn, input);
    navigateToShelf(created);
    flash(`Created "${created.title}".`);
  }

  async function handleCloneShelf(source) {
    const signedIn = await requireSignedInUser();
    if (!signedIn) return;
    const created = await createShelf(signedIn, {
      title: `${source.title} (Copy)`.slice(0, 100),
      description: source.description || '',
      category: source.category || 'general',
      budget: source.budget ?? null,
      currency: source.currency || 'USD',
      isShared: false,
      items: source.items || []
    });
    navigateToShelf(created);
    flash(`Cloned "${source.title}" into your shelves.`);
  }

  async function handleUpdateActiveShelf(updates) {
    if (!isSavedShelf) {
      setStarterShelf((prev) => ({ ...prev, ...updates }));
      return;
    }
    if (!canEdit) return;
    await updateShelf(activeShelf.id, updates);
  }

  async function handleDeleteShelf(shelfId) {
    await deleteShelf(shelfId);
    if (activeSavedShelfId === shelfId) {
      selectStarter(STARTER_SHELVES[0]);
    }
    flash('Shelf deleted.');
  }

  async function handleAddItem(rawItem) {
    const nextItem = sanitizeItem(rawItem);
    if (!isSavedShelf) {
      const signedIn = await requireSignedInUser();
      if (!signedIn) return;
      const created = await createShelf(signedIn, {
        ...starterShelf,
        items: [nextItem, ...(starterShelf.items || [])]
      });
      navigateToShelf(created);
      flash(`Saved shelf & added "${nextItem.name}".`);
      return;
    }
    if (!canEdit) {
      flash('Clone this shared shelf to add or edit products.');
      return;
    }
    await updateShelf(activeShelf.id, {
      items: [nextItem, ...(activeShelf.items || [])]
    });
    flash(`Added "${nextItem.name}".`);
  }

  async function handleRemoveItem(itemId) {
    const nextItems = (activeShelf.items || []).filter((i) => i.id !== itemId);
    if (!isSavedShelf) {
      setStarterShelf((prev) => ({ ...prev, items: nextItems }));
      return;
    }
    if (!canEdit) return;
    await updateShelf(activeShelf.id, { items: nextItems });
  }

  async function handlePostComment({ text, itemId = '', vote = 'none', authorRole = 'user', persona = 'default' }) {
    const signedIn = await requireSignedInUser();
    if (!signedIn) return;
    if (isSavedShelf && authorRole === 'sidekick' && activeShelf.ownerId !== signedIn.uid) {
      flash('Only the shelf owner can post SideKick verdicts to this thread.');
      return;
    }
    let targetShelfId = activeShelf.id;
    if (!isSavedShelf) {
      const created = await createShelf(signedIn, { ...starterShelf, isShared: true });
      navigateToShelf(created);
      targetShelfId = created.id;
    }
    await postShelfComment(signedIn, {
      shelfId: targetShelfId,
      text,
      itemId,
      vote,
      authorRole,
      persona
    });
  }

  async function handleDeleteComment(commentId) {
    if (!isSavedShelf || !activeShelf?.id) return;
    await deleteShelfComment(activeShelf.id, commentId);
  }

  function applySideKickActions(actions = []) {
    if (!Array.isArray(actions) || !actions.length) return;
    let nextItems = [...(activeShelf.items || [])];
    let changed = false;

    for (const action of actions) {
      if (action?.type === 'reorder' && Array.isArray(action.ids) && action.ids.length) {
        const byId = new Map(nextItems.map((i) => [i.id, i]));
        const ordered = action.ids.map((id) => byId.get(id)).filter(Boolean);
        const seen = new Set(action.ids);
        nextItems = [...ordered, ...nextItems.filter((i) => !seen.has(i.id))];
        changed = true;
      }
      if (action?.type === 'set_tags' && Array.isArray(action.updates)) {
        const updates = new Map(action.updates.map((u) => [u.id, u]));
        nextItems = nextItems.map((item) => {
          const u = updates.get(item.id);
          if (!u) return item;
          const tags = u.mode === 'replace' ? u.tags : [...new Set([...(item.tags || []), ...(u.tags || [])])];
          return { ...item, tags: tags.slice(0, 8), note: u.note || item.note || '' };
        });
        changed = true;
      }
    }

    if (changed && canEdit) {
      handleUpdateActiveShelf({ items: nextItems });
    }
  }

  async function handleSendChat(content, overridePersonaId = null) {
    const personaId = overridePersonaId || activePersonaId;
    if (overridePersonaId) setActivePersonaId(overridePersonaId);

    setChatError('');
    const nextHistory = [...chatMessages, { role: 'user', content }];
    setChatMessages(nextHistory);
    setChatSending(true);

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          history: nextHistory.map(({ role, content: text }) => ({ role, content: text })),
          items: activeShelf.items || [],
          persona: personaId,
          shelfContext: {
            title: activeShelf.title,
            budget: activeShelf.budget,
            currency: activeShelf.currency,
            comments: comments.slice(-6)
          }
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);

      const totalTokens = Number(data.usage?.totalTokens) || 0;
      setTokenTotals((prev) => ({
        dialogue: prev.dialogue + totalTokens,
        lifetime: prev.lifetime + totalTokens
      }));

      setChatMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: data.message || 'No response returned.',
          persona: data.persona || personaId,
          actions: data.actions || [],
          meta: { local: Boolean(data.local), totalTokens }
        }
      ]);

      applySideKickActions(data.actions || []);
      return data;
    } catch (err) {
      setChatError(err.message);
      return null;
    } finally {
      setChatSending(false);
    }
  }

  async function handleAskPersonaInThread(personaId) {
    const personaMeta = personas.find((p) => p.id === personaId);
    const prompt = `Give a concise 3-sentence verdict on "${activeShelf.title}" for our shared shelf discussion. Highlight the top pick and any watch-outs.`;
    const data = await handleSendChat(prompt, personaId);
    if (data?.message) {
      await handlePostComment({
        text: data.message,
        authorRole: 'sidekick',
        persona: personaId
      });
      flash(`${personaMeta?.name || 'SideKick'} chimed in on the shelf!`);
    } else {
      setActiveTab('chat');
    }
  }

  function handleOpenChatWithPrompt(prompt, personaId = 'default') {
    setActiveTab('chat');
    handleSendChat(prompt, personaId);
  }

  function handleToggleCheckout(itemId) {
    setSelectedCheckoutIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  }

  function handleSelectAllCheckout() {
    const allIds = (activeShelf.items || []).map((i) => i.id);
    setSelectedCheckoutIds((prev) => (prev.size === allIds.length ? new Set() : new Set(allIds)));
  }

  async function handleSaveBatch(batchInput) {
    const signedIn = await requireSignedInUser();
    if (!signedIn) return;
    let targetShelfId = activeShelf.id;
    let targetShelfTitle = activeShelf.title;
    if (!isSavedShelf) {
      const created = await createShelf(signedIn, { ...starterShelf });
      setActiveSavedShelfId(created.id);
      setRouteShelfId(created.id);
      window.history.replaceState({}, '', `/shelf/${created.id}`);
      targetShelfId = created.id;
      targetShelfTitle = created.title;
    }
    await saveCheckoutBatch(signedIn, {
      ...batchInput,
      shelfId: targetShelfId,
      shelfTitle: targetShelfTitle
    });
    flash('Checkout plan saved to your tracker.');
  }

  async function handleUpdateBatch(batchId, updates) {
    await updateCheckoutBatch(batchId, updates);
  }

  async function handleDeleteBatch(batchId) {
    await deleteCheckoutBatch(batchId);
    flash('Checkout plan removed.');
  }

  return (
    <div className="app-shell">
      <header className="site-header">
        <div className="header-inner">
          <div className="brand-wrap" onClick={() => setActiveTab('shelf')} role="button" tabIndex={0}>
            <div className="brand-mark">SB</div>
            <div>
              <div className="brand-name">SideBuySide</div>
              <div className="brand-sub">Shop the Whole Market, Not Just One Store</div>
            </div>
          </div>

          <nav className="main-nav" aria-label="Primary navigation">
            <button
              type="button"
              className={`nav-btn ${activeTab === 'shelf' ? 'active' : ''}`}
              onClick={() => setActiveTab('shelf')}
            >
              <Layers size={15} /> SideShelf
              <span className="nav-count">{(activeShelf.items || []).length}</span>
            </button>
            <button
              type="button"
              className={`nav-btn ${activeTab === 'chat' ? 'active' : ''}`}
              onClick={() => setActiveTab('chat')}
            >
              <Sparkles size={15} /> SideKick Personas
            </button>
            <button
              type="button"
              className={`nav-btn ${activeTab === 'checkout' ? 'active' : ''}`}
              onClick={() => setActiveTab('checkout')}
            >
              <ShoppingBag size={15} /> Checkout Hub
            </button>
            <button
              type="button"
              className={`nav-btn ${activeTab === 'shelves' ? 'active' : ''}`}
              onClick={() => setActiveTab('shelves')}
            >
              <Users size={15} /> Shared Shelves
            </button>
          </nav>

          <div className="auth-wrap">
            {authReady && (
              user ? (
                <div className="user-pill">
                  {user.photoURL ? (
                    <img src={user.photoURL} alt="" className="avatar" referrerPolicy="no-referrer" />
                  ) : (
                    <div className="avatar fallback">{(user.displayName || 'U')[0]}</div>
                  )}
                  <span className="user-name">{user.displayName || user.email}</span>
                  <button type="button" className="btn btn-soft small-btn" onClick={() => signOutUser()} title="Sign out">
                    <LogOut size={13} />
                  </button>
                </div>
              ) : (
                <button type="button" className="btn btn-primary" onClick={() => requireSignedInUser()}>
                  <LogIn size={14} /> Sign in with Google
                </button>
              )
            )}
          </div>
        </div>
      </header>

      {showOpenInBrowser && !user && (
        <div className="browser-banner">
          <span>Viewing inside an embedded preview? Open in a full browser tab to sign in with Google seamlessly.</span>
          <a href={getStandaloneUrl()} target="_blank" rel="noopener noreferrer" className="btn btn-primary small-btn">
            <ExternalLink size={13} /> Open in Browser to Sign In
          </a>
        </div>
      )}

      {authNotice && (
        <div className="top-banner error">
          <span>{authNotice}</span>
          {showOpenInBrowser && (
            <a href={getStandaloneUrl()} target="_blank" rel="noopener noreferrer" className="banner-link">
              Open in Browser to Sign In
            </a>
          )}
        </div>
      )}

      {toast && <div className="toast-pill">{toast}</div>}

      <main className="main-container">
        {activeTab === 'shelf' && (
          <ShelfView
            shelf={activeShelf}
            isSavedShelf={isSavedShelf}
            canEdit={canEdit}
            user={user}
            comments={comments}
            personas={personas}
            onSaveStarter={handleSaveStarter}
            onUpdateShelf={handleUpdateActiveShelf}
            onAddItem={handleAddItem}
            onRemoveItem={handleRemoveItem}
            onOpenChatWithPrompt={handleOpenChatWithPrompt}
            onToggleCheckout={handleToggleCheckout}
            onPostComment={handlePostComment}
            onDeleteComment={handleDeleteComment}
            onAskPersonaInThread={handleAskPersonaInThread}
            selectedCheckoutIds={selectedCheckoutIds}
          />
        )}

        {activeTab === 'chat' && (
          <ChatView
            shelf={activeShelf}
            personas={personas}
            activePersonaId={activePersonaId}
            onSelectPersona={setActivePersonaId}
            messages={chatMessages}
            sending={chatSending}
            error={chatError}
            tokenTotals={tokenTotals}
            aiStatus={aiStatus}
            onSendMessage={(text) => handleSendChat(text)}
            onClearChat={() => {
              setChatMessages([]);
              setTokenTotals((prev) => ({ ...prev, dialogue: 0 }));
            }}
            onShareToThread={(text, persona) => handlePostComment({ text, authorRole: 'sidekick', persona })}
            isSavedShelf={isSavedShelf}
            canEdit={canEdit}
          />
        )}

        {activeTab === 'checkout' && (
          <CheckoutHub
            shelf={activeShelf}
            selectedCheckoutIds={selectedCheckoutIds}
            onToggleCheckout={handleToggleCheckout}
            onSelectAllCheckout={handleSelectAllCheckout}
            batches={batches}
            user={user}
            onSaveBatch={handleSaveBatch}
            onUpdateBatch={handleUpdateBatch}
            onDeleteBatch={handleDeleteBatch}
          />
        )}

        {activeTab === 'shelves' && (
          <SharedExplorer
            user={user}
            myShelves={myShelves}
            sharedShelves={sharedShelves}
            activeShelfId={activeShelf?.id}
            onSelectShelf={navigateToShelf}
            onSelectStarter={selectStarter}
            onCreateShelf={handleCreateShelf}
            onCloneShelf={handleCloneShelf}
            onDeleteShelf={handleDeleteShelf}
          />
        )}
      </main>
    </div>
  );
}

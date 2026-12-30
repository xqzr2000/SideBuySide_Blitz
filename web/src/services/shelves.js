import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  updateDoc,
  where
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase.js';

const VALID_CATEGORIES = new Set(['dorm', 'tech', 'fashion', 'home', 'gifts', 'fitness', 'general']);
const VALID_PERSONAS = new Set(['default', 'expert', 'bestie', 'mom', 'financial_advisor']);
const VALID_VOTES = new Set(['none', 'up', 'down', 'pick']);
const VALID_BATCH_STATUSES = new Set(['draft', 'in_progress', 'completed']);

function randomShareCode() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 8; i += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

function sanitizeHttpUrl(raw, maxLen = 600) {
  const value = String(raw || '').trim().slice(0, maxLen);
  if (!value) return '';
  if (!/^https?:\/\//i.test(value)) return '';
  return value.replace(/^https?:\/\//i, (scheme) => scheme.toLowerCase());
}

export function sanitizeItem(raw) {
  const priceNum = raw.price === '' || raw.price === null || raw.price === undefined
    ? null
    : Number(raw.price);
  const ratingNum = raw.rating === '' || raw.rating === null || raw.rating === undefined
    ? null
    : Number(raw.rating);
  const ratingCountNum = raw.ratingCount === '' || raw.ratingCount === null || raw.ratingCount === undefined
    ? null
    : Number(raw.ratingCount);
  const qty = Math.max(1, Math.min(99, Math.floor(Number(raw.quantity) || 1)));
  const status = ['saved', 'in_cart', 'ordered'].includes(raw.checkoutStatus) ? raw.checkoutStatus : 'saved';

  return {
    id: String(raw.id || '').trim().slice(0, 80) || crypto.randomUUID(),
    name: String(raw.name || '').trim().slice(0, 220) || 'Unnamed item',
    price: Number.isFinite(priceNum) ? Math.min(10000000, Math.max(0, Math.round(priceNum * 100) / 100)) : null,
    currency: String(raw.currency || 'USD').trim().toUpperCase().slice(0, 8) || 'USD',
    url: sanitizeHttpUrl(raw.url, 600),
    image: sanitizeHttpUrl(raw.image, 600),
    brand: String(raw.brand || '').trim().slice(0, 80),
    site: String(raw.site || '').trim().slice(0, 120),
    availability: String(raw.availability || '').trim().slice(0, 80),
    rating: Number.isFinite(ratingNum) ? Math.min(5, Math.max(0, ratingNum)) : null,
    ratingCount: Number.isFinite(ratingCountNum) ? Math.min(100000000, Math.max(0, Math.floor(ratingCountNum))) : null,
    tags: Array.isArray(raw.tags)
      ? [...new Set(raw.tags.map((t) => String(t).trim().slice(0, 32)).filter(Boolean))].slice(0, 8)
      : [],
    note: String(raw.note || '').trim().slice(0, 240),
    quantity: qty,
    checkoutStatus: status,
    addedAt: String(raw.addedAt || new Date().toISOString()).slice(0, 40)
  };
}

export function subscribeUserShelves(uid, onData, onError) {
  const q = query(collection(db, 'shelves'), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      const docs = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
      onData(docs);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'shelves');
      } catch (wrapped) {
        onError?.(wrapped);
      }
    }
  );
}

export function subscribeSharedShelves(onData, onError) {
  const q = query(collection(db, 'shelves'), where('isShared', '==', true));
  return onSnapshot(
    q,
    (snap) => {
      const docs = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
        .slice(0, 24);
      onData(docs);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'shelves');
      } catch (wrapped) {
        onError?.(wrapped);
      }
    }
  );
}

export function subscribeShelfById(shelfId, onData, onError) {
  const ref = doc(db, 'shelves', shelfId);
  return onSnapshot(
    ref,
    (snap) => {
      onData(snap.exists() ? { id: snap.id, ...snap.data() } : null);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.GET, `shelves/${shelfId}`);
      } catch (wrapped) {
        onError?.(wrapped);
      }
    }
  );
}

export async function fetchShelfById(shelfId) {
  const path = `shelves/${shelfId}`;
  try {
    const snap = await getDoc(doc(db, 'shelves', shelfId));
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function createShelf(user, input) {
  const now = new Date().toISOString();
  const category = VALID_CATEGORIES.has(input.category) ? input.category : 'general';
  const budgetVal = input.budget === '' || input.budget === null || input.budget === undefined
    ? null
    : Number(input.budget);

  const payload = {
    ownerId: user.uid,
    ownerName: String(user.displayName || user.email?.split('@')[0] || 'Shopper').slice(0, 80),
    title: String(input.title || 'My SideShelf').trim().slice(0, 100),
    description: String(input.description || '').trim().slice(0, 400),
    category,
    budget: Number.isFinite(budgetVal) && budgetVal >= 0 ? Math.round(budgetVal * 100) / 100 : null,
    currency: String(input.currency || 'USD').trim().toUpperCase().slice(0, 8),
    isShared: Boolean(input.isShared),
    shareCode: randomShareCode(),
    items: Array.isArray(input.items) ? input.items.slice(0, 8).map(sanitizeItem) : [],
    createdAt: now,
    updatedAt: now
  };

  try {
    const ref = await addDoc(collection(db, 'shelves'), payload);
    return { id: ref.id, ...payload };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'shelves');
  }
}

export async function updateShelf(shelfId, updates) {
  const path = `shelves/${shelfId}`;
  const clean = { updatedAt: new Date().toISOString() };
  if (updates.title !== undefined) clean.title = String(updates.title).trim().slice(0, 100) || 'My SideShelf';
  if (updates.description !== undefined) clean.description = String(updates.description).trim().slice(0, 400);
  if (updates.category !== undefined) clean.category = VALID_CATEGORIES.has(updates.category) ? updates.category : 'general';
  if (updates.budget !== undefined) {
    const b = updates.budget === '' || updates.budget === null ? null : Number(updates.budget);
    clean.budget = Number.isFinite(b) && b >= 0 ? Math.round(b * 100) / 100 : null;
  }
  if (updates.currency !== undefined) clean.currency = String(updates.currency || 'USD').trim().toUpperCase().slice(0, 8);
  if (updates.isShared !== undefined) clean.isShared = Boolean(updates.isShared);
  if (Array.isArray(updates.items)) clean.items = updates.items.slice(0, 8).map(sanitizeItem);

  try {
    await updateDoc(doc(db, 'shelves', shelfId), clean);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteShelf(shelfId) {
  const path = `shelves/${shelfId}`;
  try {
    await deleteDoc(doc(db, 'shelves', shelfId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export function subscribeShelfComments(shelfId, onData, onError) {
  const path = `shelves/${shelfId}/comments`;
  const q = query(collection(db, 'shelves', shelfId, 'comments'));
  return onSnapshot(
    q,
    (snap) => {
      const docs = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
      onData(docs);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped);
      }
    }
  );
}

export async function postShelfComment(user, { shelfId, text, itemId = '', vote = 'none', authorRole = 'user', persona = 'default' }) {
  const cleanText = String(text || '').trim().slice(0, 1500);
  if (!cleanText) return null;
  const cleanShelfId = String(shelfId).slice(0, 128);
  const path = `shelves/${cleanShelfId}/comments`;
  const isSidekick = authorRole === 'sidekick';

  const payload = {
    shelfId: cleanShelfId,
    authorId: user.uid,
    authorName: isSidekick
      ? `SideKick · ${String(user.displayName || 'Shared').slice(0, 40)}`
      : String(user.displayName || user.email?.split('@')[0] || 'Friend').slice(0, 80),
    authorRole: isSidekick ? 'sidekick' : 'user',
    persona: isSidekick && VALID_PERSONAS.has(persona) ? persona : 'default',
    itemId: String(itemId || '').slice(0, 80),
    vote: VALID_VOTES.has(vote) ? vote : 'none',
    text: cleanText,
    createdAt: new Date().toISOString()
  };

  try {
    const ref = await addDoc(collection(db, 'shelves', cleanShelfId, 'comments'), payload);
    return { id: ref.id, ...payload };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function deleteShelfComment(shelfId, commentId) {
  const path = `shelves/${shelfId}/comments/${commentId}`;
  try {
    await deleteDoc(doc(db, 'shelves', shelfId, 'comments', commentId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export function subscribeUserCheckoutBatches(uid, onData, onError) {
  const q = query(collection(db, 'checkoutBatches'), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      const docs = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
      onData(docs);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'checkoutBatches');
      } catch (wrapped) {
        onError?.(wrapped);
      }
    }
  );
}

function sanitizeRetailers(retailers, fallbackCurrency = 'USD') {
  return (retailers || []).slice(0, 8).map((r) => ({
    site: String(r.site || 'Retailer').trim().slice(0, 120) || 'Retailer',
    itemCount: Math.max(0, Math.min(2000, Math.floor(Number(r.itemCount) || 0))),
    subtotal: Number.isFinite(Number(r.subtotal)) ? Math.min(10000000, Math.max(0, Math.round(Number(r.subtotal) * 100) / 100)) : 0,
    currency: String(r.currency || fallbackCurrency).trim().toUpperCase().slice(0, 8) || 'USD',
    status: ['pending', 'launched', 'ordered'].includes(r.status) ? r.status : 'pending',
    itemNames: Array.isArray(r.itemNames)
      ? r.itemNames.slice(0, 8).map((name) => String(name || '').trim().slice(0, 140))
      : (r.items || []).slice(0, 8).map((item) => String(item.name || '').trim().slice(0, 140))
  }));
}

export async function saveCheckoutBatch(user, { shelfId, shelfTitle, retailers, totalEstimate, currency = 'USD', status = 'in_progress' }) {
  const now = new Date().toISOString();
  const cleanCurrency = String(currency || 'USD').slice(0, 8);
  const payload = {
    ownerId: user.uid,
    shelfId: String(shelfId || '').slice(0, 128),
    shelfTitle: String(shelfTitle || 'SideShelf Checkout').slice(0, 100),
    retailers: sanitizeRetailers(retailers, cleanCurrency),
    totalEstimate: Number.isFinite(Number(totalEstimate)) ? Math.round(Number(totalEstimate) * 100) / 100 : 0,
    currency: cleanCurrency,
    status: VALID_BATCH_STATUSES.has(status) ? status : 'in_progress',
    createdAt: now,
    updatedAt: now
  };

  try {
    const ref = await addDoc(collection(db, 'checkoutBatches'), payload);
    return { id: ref.id, ...payload };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'checkoutBatches');
  }
}

export async function updateCheckoutBatch(batchId, { retailers, status, currency = 'USD' }) {
  const path = `checkoutBatches/${batchId}`;
  const clean = { updatedAt: new Date().toISOString() };
  if (Array.isArray(retailers)) clean.retailers = sanitizeRetailers(retailers, currency);
  if (status && VALID_BATCH_STATUSES.has(status)) clean.status = status;

  try {
    await updateDoc(doc(db, 'checkoutBatches', batchId), clean);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteCheckoutBatch(batchId) {
  const path = `checkoutBatches/${batchId}`;
  try {
    await deleteDoc(doc(db, 'checkoutBatches', batchId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export function isOwner(shelf) {
  return Boolean(auth.currentUser && shelf && shelf.ownerId === auth.currentUser.uid);
}

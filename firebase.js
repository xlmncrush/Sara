// =========================================================================
// FIREBASE CONNECTION SETTINGS
// =========================================================================
export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCxuCKEsitqT3szZAqEt7nQKSkXcgOsexQ",
  authDomain: "sara-fe361.firebaseapp.com",
  projectId: "sara-fe361",
  storageBucket: "sara-fe361.firebasestorage.app",
  messagingSenderId: "546935690414",
  appId: "1:546935690414:web:4bd049e14776153869c93f"
};
// =========================================================================

const LOCAL_KNOWLEDGE_KEY = 'sara_local_knowledge_cache_v1';
const LOCAL_USER_MEM_KEY = 'sara_local_user_mem_v1';
const STOP_WORDS = new Set([
  'the','a','an','is','are','was','were','what','who','where','when','why','how',
  'tell','me','about','do','you','know','in','on','of','for','to','and','or','can',
  'কী','কি','কে','কোথায়','কখন','কেন','কিভাবে','বলো','সম্পর্কে','জানো'
]);

let db = null;
let auth = null;
let currentUser = null;
let firestoreWritable = true;

function loadLocalKnowledge() {
  try { return JSON.parse(localStorage.getItem(LOCAL_KNOWLEDGE_KEY) || '[]'); } catch { return []; }
}
function saveLocalKnowledge(list) {
  try { localStorage.setItem(LOCAL_KNOWLEDGE_KEY, JSON.stringify(list)); } catch {}
}
function loadLocalUserMem() {
  try { return JSON.parse(localStorage.getItem(LOCAL_USER_MEM_KEY) || '{"name":"","likes":[],"goals":[]}'); } catch { return { name: '', likes: [], goals: [] }; }
}
function saveLocalUserMem(mem) {
  try { localStorage.setItem(LOCAL_USER_MEM_KEY, JSON.stringify(mem)); } catch {}
}

export function initFirebase(overrideConfigText, onAuthChange, onError) {
  try {
    if (!window.firebase) throw new Error('Firebase SDK failed to load.');
    const cfg = overrideConfigText?.trim() ? JSON.parse(overrideConfigText) : FIREBASE_CONFIG;
    if (!window.firebase.apps.length) {
      window.firebase.initializeApp(cfg);
    }
    auth = window.firebase.auth();
    db = window.firebase.firestore();
    auth.onAuthStateChanged((user) => {
      currentUser = user || null;
      firestoreWritable = true;
      onAuthChange?.(currentUser);
    });
    return true;
  } catch (err) {
    onError?.(`Firebase Error: ${err.message}`);
    return false;
  }
}

export async function signInWithGoogle() {
  if (!auth) throw new Error('Firebase is not initialized.');
  const provider = new window.firebase.auth.GoogleAuthProvider();
  try {
    const res = await auth.signInWithPopup(provider);
    currentUser = res.user;
    firestoreWritable = true;
    return currentUser;
  } catch (err) {
    // Mobile Safari popup-blocked fallback
    if (err?.code === 'auth/popup-blocked' || err?.code === 'auth/operation-not-supported-in-this-environment') {
      await auth.signInWithRedirect(provider);
      return null;
    }
    throw err;
  }
}

export async function signOutFirebase() {
  if (auth) await auth.signOut();
  currentUser = null;
}

export function isDbReady() {
  return Boolean(db);
}

function userDocId() {
  return currentUser ? currentUser.uid : 'default_user';
}

export async function fetchAllKnowledge() {
  if (!db) return loadLocalKnowledge();
  try {
    const snap = await db.collection('knowledge').get();
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    list.sort((a, b) => new Date(b.date_learned || 0) - new Date(a.date_learned || 0));
    firestoreWritable = true;
    saveLocalKnowledge(list);
    return list;
  } catch (err) {
    if (String(err.code || err.message).includes('permission')) {
      firestoreWritable = false;
      return loadLocalKnowledge();
    }
    throw err;
  }
}

export async function saveOrMergeKnowledge(learned, sourceUrls) {
  const local = loadLocalKnowledge();
  const norm = (learned.topic || '').trim().toLowerCase();
  const nowIso = new Date().toISOString();

  // Always update local cache first
  const localIdx = local.findIndex((k) => (k.topic || '').trim().toLowerCase() === norm);
  if (localIdx >= 0) {
    const ex = local[localIdx];
    local[localIdx] = {
      ...ex,
      topic: learned.topic || ex.topic,
      tags: Array.from(new Set([...(ex.tags || []), ...(learned.tags || [])])),
      summary: learned.summary || ex.summary,
      key_facts: Array.from(new Set([...(ex.key_facts || []), ...(learned.key_facts || [])])).slice(0, 12),
      source_urls: Array.from(new Set([...(sourceUrls || []), ...(ex.source_urls || [])])).slice(0, 5),
      date_learned: nowIso,
      times_used: (ex.times_used || 1) + 1,
    };
  } else {
    local.unshift({
      id: `local_${Date.now()}`,
      topic: learned.topic,
      tags: learned.tags || [],
      summary: learned.summary || '',
      key_facts: learned.key_facts || [],
      source_urls: (sourceUrls || []).slice(0, 5),
      date_learned: nowIso,
      times_used: 1,
    });
  }
  saveLocalKnowledge(local);

  if (!db || !firestoreWritable) return { synced: false };

  try {
    const all = await fetchAllKnowledge();
    const existing = all.find((k) => (k.topic || '').trim().toLowerCase() === norm);
    if (existing && !String(existing.id).startsWith('local_')) {
      await db.collection('knowledge').doc(existing.id).update({
        topic: learned.topic || existing.topic,
        tags: Array.from(new Set([...(existing.tags || []), ...(learned.tags || [])])),
        summary: learned.summary || existing.summary,
        key_facts: Array.from(new Set([...(existing.key_facts || []), ...(learned.key_facts || [])])).slice(0, 12),
        source_urls: Array.from(new Set([...(sourceUrls || []), ...(existing.source_urls || [])])).slice(0, 5),
        date_learned: nowIso,
        times_used: (existing.times_used || 1) + 1,
      });
    } else {
      await db.collection('knowledge').add({
        topic: learned.topic,
        tags: learned.tags || [],
        summary: learned.summary || '',
        key_facts: learned.key_facts || [],
        source_urls: (sourceUrls || []).slice(0, 5),
        date_learned: nowIso,
        times_used: 1,
      });
    }
    return { synced: true };
  } catch (err) {
    if (String(err.code || err.message).includes('permission')) {
      firestoreWritable = false;
      return { synced: false, permissionDenied: true };
    }
    throw err;
  }
}

export async function incrementKnowledgeUsage(id, currentCount = 1) {
  const local = loadLocalKnowledge();
  const idx = local.findIndex((k) => k.id === id);
  if (idx >= 0) {
    local[idx].times_used = currentCount + 1;
    saveLocalKnowledge(local);
  }
  if (!db || !firestoreWritable || String(id).startsWith('local_')) return;
  try {
    await db.collection('knowledge').doc(id).update({ times_used: currentCount + 1 });
  } catch {}
}

export async function deleteKnowledgeDoc(id) {
  const local = loadLocalKnowledge().filter((k) => k.id !== id);
  saveLocalKnowledge(local);
  if (!db || String(id).startsWith('local_')) return;
  await db.collection('knowledge').doc(id).delete();
}

export async function fetchUserMemory() {
  if (!db || !firestoreWritable) return loadLocalUserMem();
  try {
    const doc = await db.collection('user_memory').doc(userDocId()).get();
    const mem = doc.exists ? doc.data() : { name: '', likes: [], goals: [] };
    saveLocalUserMem(mem);
    return mem;
  } catch {
    return loadLocalUserMem();
  }
}

export async function mergeUserMemory(currentMem, newFacts) {
  if (!newFacts) return currentMem;
  const next = {
    name: newFacts.name || currentMem.name || '',
    likes: Array.from(new Set([...(currentMem.likes || []), ...(newFacts.likes || [])].filter(Boolean))),
    goals: Array.from(new Set([...(currentMem.goals || []), ...(newFacts.goals || [])].filter(Boolean))),
    updated_at: new Date().toISOString(),
  };
  saveLocalUserMem(next);
  if (!db || !firestoreWritable) return next;
  try {
    await db.collection('user_memory').doc(userDocId()).set(next, { merge: true });
  } catch {}
  return next;
}

export function findBestKnowledgeMatch(question, list) {
  const tokens = (question || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
  if (!tokens.length || !list.length) return null;

  let best = null;
  let bestScore = 0;
  for (const item of list) {
    const topic = (item.topic || '').toLowerCase();
    const tags = (item.tags || []).join(' ').toLowerCase();
    const facts = (item.key_facts || []).join(' ').toLowerCase();
    let score = 0;
    let hits = 0;
    for (const t of tokens) {
      if (topic.includes(t)) { score += 4; hits++; }
      else if (tags.includes(t)) { score += 3; hits++; }
      else if (facts.includes(t)) { score += 1; hits++; }
    }
    if (score >= 4 && hits / tokens.length >= 0.45 && score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  if (!best) return null;
  const ageDays = best.date_learned ? (Date.now() - new Date(best.date_learned).getTime()) / 86400000 : 999;
  return { match: best, isStale: ageDays > 30 };
}

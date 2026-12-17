/* Cloud persistence (Supabase) with a seamless localStorage fallback.
   Reads are synchronous from an in-memory cache so rendering stays instant;
   mutations update the cache optimistically and sync to the database in the background. */

import * as local from "./engagement.js";

let client = null;
let visitorId = "";
let changeHandler = null;
let channel = null;

const cache = {
  likes: null,        // { [articleId]: count }
  liked: null,        // Set<articleId>
  comments: null,     // { [articleId]: Comment[] }
  commentLikes: null  // Set<commentId>
};

function visitor() {
  if (visitorId) return visitorId;
  try {
    let id = localStorage.getItem("quasonym_visitor_id");
    if (!id) {
      id = (window.crypto && crypto.randomUUID)
        ? crypto.randomUUID()
        : `v_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      localStorage.setItem("quasonym_visitor_id", id);
    }
    visitorId = id;
  } catch (_) {
    visitorId = `v_${Date.now()}`;
  }
  return visitorId;
}

export function isCloudEnabled() {
  return !!client;
}

export function initCloud(url, key) {
  if (!url || !key || !window.supabase || typeof window.supabase.createClient !== "function") {
    client = null;
    return false;
  }
  try {
    client = window.supabase.createClient(url, key);
    visitor();
    return true;
  } catch (_) {
    client = null;
    return false;
  }
}

export function onCloudChange(handler) {
  changeHandler = handler;
}

function notify() {
  if (typeof changeHandler === "function") changeHandler();
}

function emptyLikes() { return {}; }
function emptyLiked() { return new Set(); }
function emptyComments() { return {}; }

function ensureCache() {
  if (!cache.likes) cache.likes = emptyLikes();
  if (!cache.liked) cache.liked = emptyLiked();
  if (!cache.comments) cache.comments = emptyComments();
  if (!cache.commentLikes) cache.commentLikes = emptyLiked();
}

/* Pull the shared state once at boot, then subscribe to live changes. */
export async function hydrateCloud() {
  if (!client) return false;
  try {
    const [likes, comments] = await Promise.all([
      client.from("article_likes").select("article_id, visitor_id"),
      client.from("article_comments").select("id, article_id, parent_id, display_name, body, likes, created_at").order("created_at", { ascending: false })
    ]);
    if (likes.error) throw likes.error;
    if (comments.error) throw comments.error;

    ensureCache();
    cache.likes = emptyLikes();
    cache.liked = emptyLiked();
    for (const row of likes.data || []) {
      cache.likes[row.article_id] = (cache.likes[row.article_id] || 0) + 1;
      if (row.visitor_id === visitor()) cache.liked.add(row.article_id);
    }
    cache.comments = emptyComments();
    for (const row of comments.data || []) {
      const item = {
        id: row.id,
        parentId: row.parent_id,
        name: row.display_name,
        text: row.body,
        ts: Date.parse(row.created_at) || Date.now(),
        likes: row.likes || 0,
        mine: false
      };
      (cache.comments[row.article_id] ||= []).push(item);
    }
    subscribe();
    return true;
  } catch (_) {
    return false;
  }
}

function subscribe() {
  if (!client || channel) return;
  channel = client
    .channel("quasonym-public")
    .on("postgres_changes", { event: "*", schema: "public", table: "article_comments" }, () => {
      hydrateCloud().then(() => notify());
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "article_likes" }, () => {
      hydrateCloud().then(() => notify());
    })
    .subscribe();
}

/* ---------- Likes ---------- */
export function getLikeState(id) {
  if (!client) return local.getLikeState(id);
  ensureCache();
  if (!(id in cache.likes)) cache.likes[id] = 0;
  return { count: cache.likes[id], liked: cache.liked.has(id) };
}

export async function toggleLike(id) {
  if (!client) return local.toggleLike(id);
  ensureCache();
  const liked = cache.liked.has(id);
  cache.likes[id] = Math.max(0, (cache.likes[id] || 0) + (liked ? -1 : 1));
  if (liked) cache.liked.delete(id); else cache.liked.add(id);
  const result = { count: cache.likes[id], liked: !liked };
  try {
    if (liked) {
      await client.from("article_likes").delete().match({ article_id: id, visitor_id: visitor() });
    } else {
      await client.from("article_likes").insert({ article_id: id, visitor_id: visitor() });
    }
  } catch (_) { /* keep the optimistic value */ }
  return result;
}

/* ---------- Comments ---------- */
export function getComments(articleId) {
  if (!client) return local.getComments(articleId);
  ensureCache();
  return Array.isArray(cache.comments[articleId]) ? cache.comments[articleId] : [];
}

export function getCommentCount(articleId) {
  return getComments(articleId).length;
}

export async function addComment(articleId, { name, text, parentId = null }) {
  if (!client) return local.addComment(articleId, { name, text, parentId });

  const verdict = local.moderate(text);
  if (!verdict.ok) return verdict;

  const row = {
    article_id: articleId,
    parent_id: parentId,
    display_name: String(name || "").trim().slice(0, 40) || "Reader",
    body: String(text).trim().slice(0, 1200)
  };
  try {
    const { data, error } = await client.from("article_comments").insert(row).select().single();
    if (error) throw error;
    ensureCache();
    const item = {
      id: data.id,
      parentId: data.parent_id,
      name: data.display_name,
      text: data.body,
      ts: Date.parse(data.created_at) || Date.now(),
      likes: data.likes || 0,
      mine: true
    };
    (cache.comments[articleId] ||= []).unshift(item);
    return { ok: true, comment: item };
  } catch (_) {
    // Offline or misconfigured database: keep the reader's comment in the local queue.
    return local.addComment(articleId, { name, text, parentId });
  }
}

export function isCommentLiked(commentId) {
  if (!client) return local.isCommentLiked(commentId);
  ensureCache();
  return cache.commentLikes.has(commentId);
}

export async function toggleCommentLike(articleId, commentId) {
  if (!client) return local.toggleCommentLike(articleId, commentId);
  ensureCache();
  const list = cache.comments[articleId] || [];
  const comment = list.find(c => c.id === commentId);
  if (!comment) return 0;
  const liked = cache.commentLikes.has(commentId);
  comment.likes = Math.max(0, (comment.likes || 0) + (liked ? -1 : 1));
  if (liked) cache.commentLikes.delete(commentId); else cache.commentLikes.add(commentId);
  try {
    await client.from("article_comments").update({ likes: comment.likes }).eq("id", commentId);
  } catch (_) {}
  return comment.likes;
}

export async function deleteComment(articleId, commentId) {
  if (!client) return local.deleteComment(articleId, commentId);
  ensureCache();
  const list = cache.comments[articleId] || [];
  cache.comments[articleId] = list.filter(c => c.id !== commentId && c.parentId !== commentId);
  try {
    await client.from("article_comments").delete().eq("id", commentId);
  } catch (_) {}
  return cache.comments[articleId].length;
}

export function engagementScore(articleId) {
  return getLikeState(articleId).count * 2 + getCommentCount(articleId) * 3;
}

/* ---------- Reader accounts (Supabase Auth) ---------- */
export async function getSession() {
  if (!client) return null;
  try {
    const { data } = await client.auth.getSession();
    return data.session || null;
  } catch (_) {
    return null;
  }
}

export function onAuthChange(callback) {
  if (!client) return () => {};
  const { data } = client.auth.onAuthStateChange((_event, session) => callback(session));
  return () => data.subscription.unsubscribe();
}

export async function signInWithEmail(email) {
  if (!client) return { error: "Cloud auth is not configured" };
  try {
    const redirectTo = `${window.location.origin}${window.location.pathname}`;
    const { error } = await client.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: redirectTo }
    });
    return { error: error ? error.message : null };
  } catch (err) {
    return { error: String(err && err.message ? err.message : err) };
  }
}

export async function signOutUser() {
  if (!client) return;
  try { await client.auth.signOut(); } catch (_) {}
}

export function getReaderName() { return local.getReaderName(); }
export function setReaderName(name) { local.setReaderName(name); }
export function timeAgo(ts) { return local.timeAgo(ts); }
export function moderate(text) { return local.moderate(text); }
export function logRead(articleId) { return local.logRead(articleId); }
export function getReadStats() { return local.getReadStats(); }

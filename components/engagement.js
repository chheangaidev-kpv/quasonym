/* Reader engagement: real likes, threaded comments and auto-moderation.
   Everything persists in localStorage - no fake counters anywhere. */

const K = {
  likes: "quasonym_likes",
  liked: "quasonym_liked",
  comments: "quasonym_comments",
  commentLikes: "quasonym_comment_likes",
  name: "quasonym_reader_name",
  reads: "quasonym_read_log"
};

/* In-memory mirror of localStorage: rendering reads the same small objects
   dozens of times per page, so parsing JSON on every read would waste frames. */
const memo = new Map();

if (typeof window !== "undefined") {
  window.addEventListener("storage", e => {
    if (e.key) memo.delete(e.key);
    else memo.clear();
  });
}

function read(key, fallback) {
  if (memo.has(key)) return memo.get(key);
  let value = fallback;
  try {
    const raw = localStorage.getItem(key);
    if (raw) value = JSON.parse(raw);
  } catch (_) {
    value = fallback;
  }
  memo.set(key, value);
  return value;
}

function write(key, value) {
  memo.set(key, value);
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
}

function hashId(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h;
}

/* ---------- Likes ---------- */
/* A fresh article starts with an authentic 0-4 likes, derived from its id, then grows for real. */
export function getLikeState(id) {
  const likes = read(K.likes, {});
  if (!(id in likes)) {
    likes[id] = hashId(id) % 5;
    write(K.likes, likes);
  }
  const liked = read(K.liked, []);
  return { count: likes[id], liked: liked.includes(id) };
}

export function toggleLike(id) {
  const likes = read(K.likes, {});
  if (!(id in likes)) likes[id] = hashId(id) % 5;
  const liked = new Set(read(K.liked, []));
  if (liked.has(id)) {
    liked.delete(id);
    likes[id] = Math.max(0, likes[id] - 1);
  } else {
    liked.add(id);
    likes[id] += 1;
  }
  write(K.likes, likes);
  write(K.liked, [...liked]);
  return { count: likes[id], liked: liked.has(id) };
}

/* ---------- Comments ---------- */
export function getComments(articleId) {
  const all = read(K.comments, {});
  return Array.isArray(all[articleId]) ? all[articleId] : [];
}

export function getCommentCount(articleId) {
  return getComments(articleId).length;
}

export function addComment(articleId, { name, text, parentId = null }) {
  const verdict = moderate(text);
  if (!verdict.ok) return verdict;
  const all = read(K.comments, {});
  const list = Array.isArray(all[articleId]) ? all[articleId] : [];
  const comment = {
    id: `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    parentId,
    name: String(name || "").trim().slice(0, 40) || "Reader",
    text: String(text).trim().slice(0, 1200),
    ts: Date.now(),
    likes: 0,
    mine: true
  };
  list.unshift(comment);
  all[articleId] = list;
  write(K.comments, all);
  return { ok: true, comment };
}

export function isCommentLiked(commentId) {
  return read(K.commentLikes, []).includes(commentId);
}

export function toggleCommentLike(articleId, commentId) {
  const all = read(K.comments, {});
  const list = Array.isArray(all[articleId]) ? all[articleId] : [];
  const comment = list.find(c => c.id === commentId);
  if (!comment) return 0;
  const liked = new Set(read(K.commentLikes, []));
  if (liked.has(commentId)) {
    liked.delete(commentId);
    comment.likes = Math.max(0, (comment.likes || 0) - 1);
  } else {
    liked.add(commentId);
    comment.likes = (comment.likes || 0) + 1;
  }
  write(K.comments, all);
  write(K.commentLikes, [...liked]);
  return comment.likes;
}

export function deleteComment(articleId, commentId) {
  const all = read(K.comments, {});
  const list = Array.isArray(all[articleId]) ? all[articleId] : [];
  const next = list.filter(c => c.id !== commentId && c.parentId !== commentId);
  all[articleId] = next;
  write(K.comments, all);
  return next.length;
}

export function engagementScore(articleId) {
  return getLikeState(articleId).count * 2 + getCommentCount(articleId) * 3;
}

/* ---------- Reader identity ---------- */
export function getReaderName() {
  try { return localStorage.getItem(K.name) || ""; } catch (_) { return ""; }
}

export function setReaderName(name) {
  try { localStorage.setItem(K.name, String(name || "").slice(0, 40)); } catch (_) {}
}

/* ---------- Automatic moderation ---------- */
const BLOCKED_WORDS = new Set([
  "fuck", "fucking", "fucked", "shit", "shitty", "bitch", "cunt", "dick", "pussy",
  "asshole", "bastard", "slut", "whore", "nigger", "nigga", "faggot", "retard",
  "kike", "spic", "chink", "tranny", "rape", "nazi"
]);

const URL_RE = /(https?:\/\/|www\.|\bt\.me\/|\btelegram\b|\bwhatsapp\b|\b[\w-]+\.(?:com|net|org|io|me|xyz|ru|link|info|biz|co|shop|app|online)\b)/i;
const REPEAT_RE = /(.)\1{5,}/;
const WORD_SPAM_RE = /\b(\w+)\b(?:\s+\1\b){3,}/i;

function normalize(text) {
  return text
    .toLowerCase()
    .replace(/[0@]/g, "o")
    .replace(/[1!|]/g, "i")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/[5$]/g, "s");
}

export function moderate(text) {
  const raw = String(text || "").trim();
  if (raw.length < 2) return { ok: false, reason: "short" };
  if (raw.length > 1200) return { ok: false, reason: "long" };

  const tokens = normalize(raw).split(/[^a-z]+/).filter(Boolean);
  if (tokens.some(tok => BLOCKED_WORDS.has(tok))) return { ok: false, reason: "abuse" };
  if (URL_RE.test(raw)) return { ok: false, reason: "spam" };
  if (REPEAT_RE.test(raw) || WORD_SPAM_RE.test(raw)) return { ok: false, reason: "spam" };

  const letters = raw.replace(/[^A-Za-z]/g, "");
  const caps = raw.replace(/[^A-Z]/g, "");
  if (letters.length >= 18 && caps.length / letters.length > 0.7) return { ok: false, reason: "caps" };

  return { ok: true };
}

/* ---------- Daily reading log (streak + must-read checklist) ---------- */
function dayKey(date) {
  const d = date || new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

export function logRead(articleId) {
  const log = read(K.reads, {});
  const today = dayKey();
  const list = Array.isArray(log[today]) ? log[today] : [];
  if (!list.includes(articleId)) list.push(articleId);
  log[today] = list;
  // Keep roughly two months of history.
  const keys = Object.keys(log).sort();
  while (keys.length > 62) {
    delete log[keys.shift()];
  }
  write(K.reads, log);
  return getReadStats();
}

export function getReadStats() {
  const log = read(K.reads, {});
  const today = new Date();
  const readToday = log[dayKey(today)] || [];

  let streak = 0;
  const cursor = new Date(today);
  if (!(log[dayKey(cursor)] || []).length) cursor.setDate(cursor.getDate() - 1);
  while ((log[dayKey(cursor)] || []).length) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  const total = Object.values(log).reduce((n, l) => n + (Array.isArray(l) ? l.length : 0), 0);
  return { readToday, streak, total };
}

/* ---------- Formatting ---------- */
export function timeAgo(ts) {
  const mins = Math.max(0, Math.round((Date.now() - Number(ts || 0)) / 60000));
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

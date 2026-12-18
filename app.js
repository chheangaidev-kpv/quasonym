/* QUASONYM community layer: auth, reactions, comments, notifications, safe rendering.
   Works with Supabase when config.js is filled in, otherwise the site falls back
   to the static article library. */
(function () {
  "use strict";

  var QSN = window.QSN || { configured: false };
  var client = QSN.client;
  var state = { user: null, articleKey: null, comments: [], unread: 0, lastCommentAt: 0 };

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  function el(tag, attrs) {
    var node = document.createElement(tag);
    var children = Array.prototype.slice.call(arguments, 2);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value === null || value === undefined) return;
        if (key === "class") node.className = value;
        else if (key === "text") node.textContent = value;
        else if (key.indexOf("on") === 0 && typeof value === "function") node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value);
      });
    }
    children.forEach(function (child) {
      if (child === null || child === undefined) return;
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    });
    return node;
  }

  /* ---------- Strict HTML sanitising for article bodies ---------- */
  var ALLOWED = ["P", "H2", "H3", "BLOCKQUOTE", "UL", "OL", "LI", "STRONG", "EM", "B", "I", "A", "FIGURE", "FIGCAPTION", "IMG", "BR", "DIV", "SPAN", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD"];

  function sanitizeHTML(html) {
    var doc = new DOMParser().parseFromString(String(html || ""), "text/html");
    Array.prototype.slice.call(doc.body.querySelectorAll("*")).forEach(function (node) {
      if (ALLOWED.indexOf(node.tagName) === -1) {
        node.replaceWith.apply(node, Array.from(node.childNodes));
        return;
      }
      Array.prototype.slice.call(node.attributes).forEach(function (attr) {
        var name = attr.name.toLowerCase();
        var value = String(attr.value || "").trim().toLowerCase();
        if (name.indexOf("on") === 0) node.removeAttribute(attr.name);
        else if ((name === "href" || name === "src") && value.indexOf("javascript:") === 0) node.removeAttribute(attr.name);
        else if (name === "src" && value.indexOf("data:") === 0 && node.tagName !== "IMG") node.removeAttribute(attr.name);
        else if (name === "style") node.removeAttribute(attr.name);
      });
      if (node.tagName === "A") {
        node.setAttribute("rel", "noopener noreferrer nofollow");
        node.setAttribute("target", "_blank");
      }
      if (node.tagName === "IMG") node.setAttribute("loading", "lazy");
    });
    return doc.body.innerHTML;
  }

  /* ---------- Auth modal ---------- */
  var authModal = null;

  function buildAuthModal() {
    if (authModal) return authModal;
    var msg = el("p", { id: "auth-msg", class: "auth-msg", role: "status" });
    var email = el("input", { id: "auth-email", type: "email", required: "required", placeholder: "you@example.com", autocomplete: "email", class: "auth-input" });
    var password = el("input", { id: "auth-password", type: "password", minlength: "8", placeholder: "Password (8+ characters)", autocomplete: "current-password", class: "auth-input" });
    var submit = el("button", { type: "submit", id: "auth-submit", class: "auth-primary" }, "Sign in");
    var form = el("form", { id: "auth-form", class: "auth-form" }, email, password, submit);
    var magic = el("button", { type: "button", id: "magic-link", class: "auth-link" }, "Email me a magic link instead");
    var title = el("h2", { id: "auth-title", class: "auth-title" }, "Sign in to QUASONYM");
    var close = el("button", { type: "button", class: "auth-close", "aria-label": "Close", onclick: closeAuth }, "×");
    var card = el("div", { class: "auth-card", role: "dialog", "aria-modal": "true", "aria-labelledby": "auth-title" }, close, title, form, magic, msg);
    authModal = el("div", { id: "auth-modal", class: "auth-backdrop", hidden: "hidden", onclick: function (e) { if (e.target === authModal) closeAuth(); } }, card);
    document.body.appendChild(authModal);

    var mode = "signin";
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      if (!QSN.configured) { msg.textContent = "Accounts are not connected yet. Add your Supabase keys to config.js."; return; }
      submit.disabled = true;
      msg.textContent = "Working…";
      var creds = { email: email.value.trim(), password: password.value };
      var result = mode === "signup"
        ? await client.auth.signUp(creds)
        : await client.auth.signInWithPassword(creds);
      submit.disabled = false;
      if (result.error) { msg.textContent = result.error.message; return; }
      if (mode === "signup" && !result.data.session) { msg.textContent = "Check your inbox to confirm your email, then sign in."; return; }
      closeAuth();
    });
    magic.addEventListener("click", async function () {
      if (!QSN.configured) { msg.textContent = "Accounts are not connected yet. Add your Supabase keys to config.js."; return; }
      var address = email.value.trim();
      if (!address) { msg.textContent = "Enter your email first."; email.focus(); return; }
      var result = await client.auth.signInWithOtp({ email: address, options: { emailRedirectTo: location.origin + location.pathname } });
      msg.textContent = result.error ? result.error.message : "Magic link sent - check your inbox.";
    });
    // Toggle sign in / create account
    var toggle = el("button", { type: "button", class: "auth-link" }, "New here? Create an account");
    form.appendChild(toggle);
    toggle.addEventListener("click", function () {
      mode = mode === "signin" ? "signup" : "signin";
      title.textContent = mode === "signin" ? "Sign in to QUASONYM" : "Create your QUASONYM account";
      submit.textContent = mode === "signin" ? "Sign in" : "Create account";
      toggle.textContent = mode === "signin" ? "New here? Create an account" : "Already have an account? Sign in";
      password.setAttribute("autocomplete", mode === "signin" ? "current-password" : "new-password");
    });
    return authModal;
  }

  function openAuth() {
    buildAuthModal().hidden = false;
    var first = $("#auth-email");
    if (first) setTimeout(function () { first.focus(); }, 0);
  }

  function closeAuth() {
    if (authModal) authModal.hidden = true;
  }

  /* ---------- Header auth area ---------- */
  function renderAuthArea() {
    var host = $("#auth-area");
    if (!host) return;
    host.textContent = "";
    if (state.user) {
      var avatar = el("button", { class: "avatar-btn", "aria-label": "Account menu", onclick: function () {
        if (QSN.isAdmin(state.user)) location.href = "./editor.html";
        else if (confirm("Sign out of QUASONYM?")) client.auth.signOut();
      } }, QSN.initials(state.user));
      host.appendChild(avatar);
      if (QSN.isAdmin(state.user)) {
        var studio = $("#studio-link");
        if (studio) studio.hidden = false;
      }
    } else {
      host.appendChild(el("button", { class: "nav-auth-btn", onclick: openAuth }, "Log In"));
      host.appendChild(el("button", { class: "nav-auth-btn nav-auth-primary", onclick: openAuth }, "Sign Up Free"));
    }
  }

  /* ---------- Notifications ---------- */
  function renderBell() {
    var badge = $("#notif-count");
    if (!badge) return;
    badge.textContent = state.unread > 99 ? "99+" : String(state.unread);
    badge.hidden = state.unread === 0;
  }

  async function loadNotifications() {
    var list = $("#notif-list");
    if (!list) return;
    list.textContent = "";
    if (!QSN.configured || !state.user) {
      list.appendChild(el("p", { class: "notif-empty" }, "Sign in to receive alerts about new stories and replies."));
      return;
    }
    var result = await client.from("notifications").select("*").order("created_at", { ascending: false }).limit(20);
    var rows = (result.data || []);
    state.unread = rows.filter(function (n) { return !n.read; }).length;
    renderBell();
    if (!rows.length) { list.appendChild(el("p", { class: "notif-empty" }, "No notifications yet.")); return; }
    rows.forEach(function (n) {
      var item = el("div", { class: "notif-item" + (n.read ? "" : " is-unread") },
        el("strong", { text: n.title }),
        el("p", { text: n.body }),
        n.url ? el("a", { href: n.url }, "Open") : null
      );
      list.appendChild(item);
    });
  }

  async function markAllRead() {
    if (!QSN.configured || !state.user) return;
    await client.from("notifications").update({ read: true }).or("user_id.is.null,user_id.eq." + state.user.id);
    state.unread = 0;
    renderBell();
    loadNotifications();
  }

  /* ---------- Reactions ---------- */
  async function loadReactions(articleId) {
    var btn = $("#love-btn");
    var countEl = $("#love-count");
    if (!btn || !countEl) return;
    if (!QSN.configured) { countEl.textContent = "0"; return; }
    var rows = await client.from("reactions").select("user_id").eq("article_id", articleId);
    var data = rows.data || [];
    countEl.textContent = String(data.length);
    var mine = state.user && data.some(function (r) { return r.user_id === state.user.id; });
    btn.classList.toggle("is-loved", Boolean(mine));
    btn.setAttribute("aria-pressed", String(Boolean(mine)));
  }

  async function toggleLove() {
    var btn = $("#love-btn");
    var countEl = $("#love-count");
    if (!btn || !countEl) return;
    if (!state.user) { openAuth(); return; }
    var liked = btn.classList.contains("is-loved");
    // Optimistic UI
    btn.classList.toggle("is-loved", !liked);
    btn.setAttribute("aria-pressed", String(!liked));
    countEl.textContent = String(Math.max(0, Number(countEl.textContent || 0) + (liked ? -1 : 1)));
    var query = liked
      ? client.from("reactions").delete().match({ article_id: state.articleKey, user_id: state.user.id })
      : client.from("reactions").insert({ article_id: state.articleKey, user_id: state.user.id });
    var result = await query;
    if (result.error) { loadReactions(state.articleKey); }
  }

  /* ---------- Comments ---------- */
  function renderComments() {
    var list = $("#comments-list");
    if (!list) return;
    list.textContent = "";
    if (!state.comments.length) {
      list.appendChild(el("p", { class: "notif-empty" }, "No comments yet. Start the discussion."));
      return;
    }
    state.comments.forEach(function (c) {
      var author = (c.profiles && c.profiles.display_name) || "Reader";
      var item = el("div", { class: "comment" },
        el("div", { class: "comment-head" },
          el("span", { class: "comment-avatar" }, author.slice(0, 1).toUpperCase()),
          el("strong", { class: "comment-name", text: author }),
          el("time", { class: "comment-time", text: new Date(c.created_at).toLocaleDateString() })
        ),
        el("p", { class: "comment-body", text: c.body })
      );
      if (state.user && c.user_id === state.user.id) {
        item.appendChild(el("button", { class: "comment-delete", onclick: function () { deleteComment(c.id); } }, "Delete"));
      }
      list.appendChild(item);
    });
  }

  async function loadComments(articleId) {
    if (!QSN.configured) { renderComments(); return; }
    var result = await client.from("comments")
      .select("id, body, created_at, user_id, profiles(display_name)")
      .eq("article_id", articleId)
      .order("created_at", { ascending: false });
    state.comments = result.data || [];
    renderComments();
  }

  async function postComment(body) {
    var text = String(body || "").trim();
    var msg = $("#comment-msg");
    if (text.length < 2 || text.length > 1000) { if (msg) msg.textContent = "Comments must be 2-1000 characters."; return; }
    if (!state.user) { openAuth(); return; }
    var now = Date.now();
    if (now - state.lastCommentAt < 10000) {
      if (msg) msg.textContent = "Please wait a few seconds before commenting again.";
      return;
    }
    state.lastCommentAt = now;
    if (msg) msg.textContent = "Posting…";
    var result = await client.from("comments").insert({ article_id: state.articleKey, user_id: state.user.id, body: text });
    if (result.error) { if (msg) msg.textContent = result.error.message; return; }
    if (msg) msg.textContent = "";
    $("#comment-input").value = "";
    loadComments(state.articleKey);
  }

  async function deleteComment(id) {
    await client.from("comments").delete().eq("id", id);
    loadComments(state.articleKey);
  }

  /* ---------- Article loading (Supabase or fallback) ---------- */
  async function loadArticle() {
    var root = $("#article-root");
    if (!root) return;
    var slug = new URLSearchParams(location.search).get("slug");
    var article = null;
    if (QSN.configured && slug) {
      var result = await client.from("articles").select("*").eq("slug", slug).eq("published", true).maybeSingle();
      if (result.data) {
        article = {
          id: result.data.id, slug: result.data.slug, title: result.data.title, summary: result.data.summary,
          category: result.data.category, author: result.data.author, image: result.data.cover_url,
          date: result.data.created_at, readTime: Math.max(1, Math.round(result.data.content.split(/\\s+/).length / 200)),
          content: result.data.content
        };
      }
    }
    if (!article) {
      var mod = await import("./fallback-articles.js");
      article = mod.FALLBACK_ARTICLES.find(function (a) { return a.slug === slug || a.id === slug; }) || mod.FALLBACK_ARTICLES[0];
    }
    state.articleKey = article.id;

    document.title = article.title + " - QUASONYM (QSN)";
    var set = function (sel, value) { var n = $(sel); if (n) n.setAttribute("content", value); };
    set('meta[name="description"]', article.summary);
    set('meta[property="og:title"]', article.title);
    set('meta[property="og:description"]', article.summary);

    $("#art-kicker").textContent = article.category;
    $("#art-title").textContent = article.title;
    $("#art-summary").textContent = article.summary;
    $("#art-author").textContent = article.author;
    $("#art-date").textContent = new Date(article.date).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
    $("#art-read").textContent = article.readTime + " min read";
    var img = $("#art-image");
    if (img && article.image) { img.src = article.image; img.alt = article.title; }
    $("#art-body").innerHTML = sanitizeHTML(
      Array.isArray(article.content)
        ? article.content.map(function (b) {
            if (typeof b !== "string") {
              if (b && b.type === "quote") return "<blockquote>" + b.text + "</blockquote>";
              if (b && b.type === "takeaways") return "<ul>" + b.items.map(function (i) { return "<li>" + i + "</li>"; }).join("") + "</ul>";
              return "";
            }
            return b.indexOf("## ") === 0 ? "<h2>" + b.slice(3) + "</h2>" : "<p>" + b + "</p>";
          }).join("")
        : String(article.content || "")
    );

    loadReactions(article.id);
    loadComments(article.id);
  }

  /* ---------- Post / article list on the home page ---------- */
  async function loadHome() {
    var grid = $("#latest-grid");
    if (!grid) return;
    if (!QSN.configured) {
      var mod = await import("./fallback-articles.js");
      renderHome(mod.FALLBACK_ARTICLES);
      return;
    }
    var result = await client.from("articles").select("id, slug, title, summary, category, author, cover_url, created_at").eq("published", true).order("created_at", { ascending: false }).limit(24);
    if (!result.data || !result.data.length) {
      var fallback = await import("./fallback-articles.js");
      renderHome(fallback.FALLBACK_ARTICLES);
      return;
    }
    renderHome(result.data.map(function (a) { return { id: a.id, slug: a.slug, title: a.title, summary: a.summary, category: a.category, author: a.author, image: a.cover_url, date: a.created_at, readTime: 4 }; }));
  }

  function renderHome(articles) {
    var grid = $("#latest-grid");
    var hero = $("#hero-article");
    if (!grid) return;
    grid.textContent = "";
    articles.slice(0, 12).forEach(function (a) {
      var card = el("article", { class: "feature-card" },
        el("a", { href: "./article.html?slug=" + encodeURIComponent(a.slug) },
          a.image ? el("div", { class: "thumb" }, el("img", { src: a.image, alt: a.title, loading: "lazy" })) : null),
        el("span", { class: "kicker", text: a.category }),
        el("h3", {}, el("a", { href: "./article.html?slug=" + encodeURIComponent(a.slug), text: a.title })),
        el("p", { text: (a.summary || "").slice(0, 100) })
      );
      grid.appendChild(card);
    });
    if (hero && articles[0]) {
      var lead = articles[0];
      hero.textContent = "";
      hero.appendChild(el("div", {},
        lead.image ? el("a", { href: "./article.html?slug=" + encodeURIComponent(lead.slug) }, el("div", { class: "thumb" }, el("img", { src: lead.image, alt: lead.title }))) : null,
        el("span", { class: "kicker", text: lead.category }),
        el("h1", {}, el("a", { href: "./article.html?slug=" + encodeURIComponent(lead.slug), text: lead.title })),
        el("p", { class: "summary", text: lead.summary }),
        el("div", { class: "meta" }, el("span", { text: lead.author || "QUASONYM Desk" }), el("span", { class: "dot", text: "·" }), el("span", { text: (lead.readTime || 4) + " min read" }))
      ));
    }
  }

  /* ---------- Boot ---------- */
  async function boot() {
    if (QSN.configured) {
      var session = await client.auth.getSession();
      state.user = session.data.session ? session.data.session.user : null;
      client.auth.onAuthStateChange(function (_event, next) {
        state.user = next ? next.user : null;
        renderAuthArea();
        loadNotifications();
        if (state.articleKey) loadReactions(state.articleKey);
        renderComments();
      });
    }
    renderAuthArea();
    renderBell();

    var bell = $("#notif-btn");
    if (bell) bell.addEventListener("click", function () {
      var panel = $("#notif-panel");
      if (!panel) return;
      var open = !panel.hidden;
      panel.hidden = open;
      bell.setAttribute("aria-expanded", String(!open));
      if (!open) loadNotifications();
    });
    var mark = $("#mark-read");
    if (mark) mark.addEventListener("click", markAllRead);
    var love = $("#love-btn");
    if (love) love.addEventListener("click", toggleLove);
    var copy = $("#copy-link");
    if (copy) copy.addEventListener("click", async function () {
      try { await navigator.clipboard.writeText(location.href); copy.textContent = "Link copied"; }
      catch (_) { copy.textContent = "Copy failed"; }
      setTimeout(function () { copy.textContent = "Copy link"; }, 1600);
    });
    var form = $("#comment-form");
    if (form) form.addEventListener("submit", function (e) { e.preventDefault(); postComment($("#comment-input").value); });
    var signOut = $("#sign-out");
    if (signOut) signOut.addEventListener("click", function () { if (client) client.auth.signOut(); });

    if ($("#article-root")) await loadArticle();
    if ($("#latest-grid") && !document.body.dataset.staticFeed) await loadHome();
  }

  document.addEventListener("DOMContentLoaded", boot);
  // Expose a tiny API for the editor page.
  window.QSNUI = { openAuth: openAuth, closeAuth: closeAuth, sanitizeHTML: sanitizeHTML, state: state };
})();

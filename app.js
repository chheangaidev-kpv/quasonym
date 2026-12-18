import { LANGS, NAV_KEYS, I18N } from "./data/i18n.js";
import { ARTICLES as SEED_ARTICLES } from "./data/articles.js";
import { ASSETS, getOHLCV } from "./data/markets.js";
import { mountCandlestickTerminal, destroyAllCharts } from "./components/chart.js";
import {
  getLikeState, toggleLike, getComments, getCommentCount, addComment,
  toggleCommentLike, deleteComment, isCommentLiked, engagementScore,
  getReaderName, setReaderName, timeAgo, initCloud, isCloudEnabled,
  hydrateCloud, onCloudChange, logRead, getReadStats,
  getSession, onAuthChange, signInWithEmail, signOutUser
} from "./components/cloud.js";

/* ---------- Cloud database configuration ----------
   Paste your Supabase project URL and public anon key here to enable shared,
   multi-device likes and comments. Leave both empty to run on localStorage.
   Schema + setup steps live in SETUP_REAL_DB.md. */
const SUPABASE_URL = "";
const SUPABASE_ANON_KEY = "";

const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);

let curLang = "en";
let bookmarks = new Set();
let homeChartController = null;
let articleChartController = null;
let marketsChartController = null;
let tickerTimer = null;

/* Content engine state: data/articles.json is the source of truth. */
let ARTICLES = [...SEED_ARTICLES];
let articleSource = SEED_ARTICLES;

const ARTICLES_CACHE_KEY = "quasonym_articles_cache";
const USER_ARTICLES_KEY = "quasonym_user_articles";

try {
  const savedLang = localStorage.getItem("qs-lang");
  if (savedLang && I18N[savedLang]) curLang = savedLang;
  const savedBm = JSON.parse(localStorage.getItem("qs-bookmarks") || "[]");
  bookmarks = new Set(savedBm);
} catch (_) {}

const t = k => I18N[curLang][k] ?? I18N.en[k];
const catLabel = key => {
  const idx = NAV_KEYS.indexOf(key);
  return idx >= 0 ? t("nav")[idx] : key;
};
const artTitle = a => (a.title && (a.title[curLang] || a.title.en)) || a.id;
const artDeck = a => (a.deck && (a.deck[curLang] || a.deck.en)) || "";
const artTakeaways = a => Array.isArray(a.takeaways)
  ? a.takeaways
  : ((a.takeaways && (a.takeaways[curLang] || a.takeaways.en)) || []);
const artPullQuote = a => typeof a.pullQuote === "string"
  ? a.pullQuote
  : ((a.pullQuote && (a.pullQuote[curLang] || a.pullQuote.en)) || "");
const artBody = a => Array.isArray(a.body) ? a.body : ((a.body && (a.body[curLang] || a.body.en)) || []);
const artCats = a => Array.isArray(a.cats) ? a.cats : [a.primaryCat].filter(Boolean);

/* ---------- Per-view document metadata (tabs, shares, search snippets) ---------- */
const DEFAULT_META = {
  title: "QUASONYM (QSN) — AI, Markets & Financial Explainers",
  description: "QUASONYM (QSN) publishes independent explainers on AI, markets, business and personal finance: clear analysis, interactive market charts and five-language coverage."
};

function setMeta(name, content, attr = "name") {
  let el = document.head.querySelector(`meta[${attr}="${name}"]`);
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attr, name);
    document.head.appendChild(el);
  }
  el.setAttribute("content", content);
}

function updateDocumentMeta(article) {
  const title = article ? `${artTitle(article)} · QUASONYM (QSN)` : DEFAULT_META.title;
  const desc = article
    ? (artDeck(article) || DEFAULT_META.description).slice(0, 200)
    : DEFAULT_META.description;

  document.title = title;
  setMeta("description", desc);
  setMeta("og:title", title, "property");
  setMeta("og:description", desc, "property");
  setMeta("og:type", article ? "article" : "website", "property");
  setMeta("twitter:title", title);
  setMeta("twitter:description", desc);
  setMeta("twitter:card", "summary_large_image");
  if (article && article.image) setMeta("og:image", article.image, "property");

  const previous = document.getElementById("article-ld");
  if (previous) previous.remove();
  if (!article) return;

  const ld = document.createElement("script");
  ld.type = "application/ld+json";
  ld.id = "article-ld";
  ld.textContent = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "Article",
    headline: artTitle(article),
    description: desc,
    image: article.image,
    datePublished: article.publishedAt,
    inLanguage: curLang,
    author: { "@type": "Organization", name: article.author || "Quasonym Research Desk" },
    publisher: { "@type": "Organization", name: "Quasonym Insights" }
  });
  document.head.appendChild(ld);
}

/* ---------- External JSON content engine (sort + auto placement) ---------- */
function sortArticles(list) {
  return [...list].sort((a, b) => {
    const tb = Date.parse(b.publishedAt || 0) || 0;
    const ta = Date.parse(a.publishedAt || 0) || 0;
    return tb - ta;
  });
}

/* Newest story becomes the hero, the next six fill the 2x3 grid, the rest feed sections. */
function assignPlacements(list) {
  return list.map((a, i) => ({
    ...a,
    placement: i === 0 ? "lead" : i <= 6 ? "grid" : "section"
  }));
}

function readUserArticles() {
  try {
    const arr = JSON.parse(localStorage.getItem(USER_ARTICLES_KEY) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch (_) {
    return [];
  }
}

function applyArticleData(base) {
  ARTICLES = assignPlacements(sortArticles([...base, ...readUserArticles()]));
}

function loadCachedArticles() {
  try {
    const raw = localStorage.getItem(ARTICLES_CACHE_KEY);
    if (!raw) return null;
    const arr = JSON.parse(raw);
    return Array.isArray(arr) && arr.length ? arr : null;
  } catch (_) {
    return null;
  }
}

async function fetchArticlesJson() {
  const res = await fetch("data/articles.json", { cache: "no-cache" });
  if (!res.ok) throw new Error(`articles.json ${res.status}`);
  const arr = await res.json();
  if (!Array.isArray(arr)) throw new Error("articles.json must be an array");
  return arr;
}

function initArticles() {
  const cached = loadCachedArticles();
  if (cached) articleSource = cached;
  applyArticleData(articleSource);
  const before = ARTICLES.map(a => a.id).join("|");
  fetchArticlesJson()
    .then(arr => {
      articleSource = arr;
      try { localStorage.setItem(ARTICLES_CACHE_KEY, JSON.stringify(arr)); } catch (_) {}
      applyArticleData(arr);
      if (ARTICLES.map(a => a.id).join("|") !== before) renderRoute();
    })
    .catch(() => { /* keep seed or cached copy */ });
}

let articleFontSize = 17;
let replyingTo = null;
let currentArticleId = null;
let pendingCommentTarget = null;
let sessionTimer = 0;
let authUser = null;

/* ---------- Bespoke Architectural QSN Badge + Two-Tone QUASONYM Wordmark ---------- */
function renderLogoSVG(inverted = false, uid = "qsn", withSub = true) {
  const gradId = `qsnGrad_${uid}`;
  const quasoColor = inverted ? "#FFFFFF" : "#0F172A";
  const nymColor = inverted ? "#93C5FD" : "#1D4ED8";
  const svg = `
    <svg viewBox="0 0 208 36" class="block h-9 w-auto max-w-full shrink-0" role="img" aria-label="QSN · QUASONYM Insights">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#1E3A8A"/>
          <stop offset="1" stop-color="#1D4ED8"/>
        </linearGradient>
      </defs>
      <!-- Precision chamfered badge (angled top-right corner) -->
      <path d="M0 0 H61 L72 11 V36 H0 Z" fill="url(#${gradId})"/>
      <path d="M0.5 35.5 V0.5 H60.8 L71.5 11.2 V35.5 Z" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="1"/>
      <!-- Custom geometric Q with tail flowing into an emerald upward market arrow -->
      <circle cx="17.4" cy="17.6" r="5.9" fill="none" stroke="#FFFFFF" stroke-width="3.2"/>
      <path d="M21.6 21.8 L24.4 24.6" fill="none" stroke="#FFFFFF" stroke-width="3.2" stroke-linecap="butt"/>
      <path d="M24.4 24.6 L30.8 18.2" fill="none" stroke="#10B981" stroke-width="2.5" stroke-linecap="butt"/>
      <path d="M30.8 18.2 H26.7 M30.8 18.2 V22.3" fill="none" stroke="#10B981" stroke-width="2.5" stroke-linecap="butt"/>
      <!-- Tight-tracked broadcast letters -->
      <text x="31.6" y="24.6" font-family="'Plus Jakarta Sans', Inter, Arial, sans-serif" font-weight="900" font-size="18.8" letter-spacing="-0.75" fill="#FFFFFF">SN</text>
      <!-- 10px gap, then two-tone editorial wordmark -->
      <text x="82" y="25.2" font-family="'Plus Jakarta Sans', Inter, Arial, sans-serif" font-weight="800" font-size="21.2" letter-spacing="-0.72"><tspan fill="${quasoColor}">QUASO</tspan><tspan fill="${nymColor}">NYM</tspan></text>
    </svg>
  `;
  if (!withSub) return svg;
  return `
    <span class="brand-lockup${inverted ? " is-inverted" : ""}">
      ${svg}
      <span class="brand-sub" aria-hidden="true">INSIGHTS</span>
    </span>
  `;
}

function renderCompactLogoSVG(inverted = false) {
  const quaso = inverted ? "#FFFFFF" : "#0F172A";
  const nym = inverted ? "#93C5FD" : "#1D4ED8";
  return `
    <svg viewBox="0 0 156 30" class="block h-[30px] w-auto max-w-full shrink-0" role="img" aria-label="QSN · QUASONYM">
      <defs>
        <linearGradient id="qsnGradCompact" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#1E3A8A"/>
          <stop offset="1" stop-color="#1D4ED8"/>
        </linearGradient>
      </defs>
      <path d="M0 0 H49 L58 9 V30 H0 Z" fill="url(#qsnGradCompact)"/>
      <circle cx="12.6" cy="14.6" r="4.5" fill="none" stroke="#FFFFFF" stroke-width="2.5"/>
      <path d="M15.8 17.8 L18 20" fill="none" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="butt"/>
      <path d="M18 20 L23.4 14.6" fill="none" stroke="#10B981" stroke-width="2" stroke-linecap="butt"/>
      <path d="M23.4 14.6 H20 M23.4 14.6 V18" fill="none" stroke="#10B981" stroke-width="2" stroke-linecap="butt"/>
      <text x="24" y="20.1" font-family="'Plus Jakarta Sans', Inter, Arial, sans-serif" font-weight="900" font-size="14.6" letter-spacing="-0.58" fill="#FFFFFF">SN</text>
      <text x="68" y="20.6" font-family="'Plus Jakarta Sans', Inter, Arial, sans-serif" font-weight="800" font-size="14.6" letter-spacing="-0.438"><tspan fill="${quaso}">QUASO</tspan><tspan fill="${nym}">NYM</tspan></text>
    </svg>
  `;
}

function articleBadgeMeta(article) {
  const id = article.id;
  const cat = article.primaryCat;
  if (id.includes("explain") || id.includes("how-") || id.startsWith("what-") || id.includes("-basics") || id.includes("vs-") || id.includes("lessons") || id.includes("fact-check")) {
    return { key: "badgeExplainer", cls: "tag-badge--explainer" };
  }
  if (cat === "markets" || cat === "finance") {
    return { key: "badgeMarketBrief", cls: "tag-badge--market" };
  }
  if (cat === "ai") {
    return { key: "badgeTechAnalysis", cls: "tag-badge--tech" };
  }
  return { key: "badgeDeepDive", cls: "" };
}

function badgeHTML(article, interactive = true) {
  const meta = articleBadgeMeta(article);
  const label = escapeHtml(t(meta.key));
  const cat = article.primaryCat || "ai";
  if (!interactive) return `<span class="tag-badge ${meta.cls}">${label}</span>`;
  return `
    <button type="button" data-cat-link="${cat}" class="tag-badge tag-badge--link ${meta.cls}" title="${escapeHtml(catLabel(cat))}" aria-label="${escapeHtml(`${label} · ${catLabel(cat)}`)}">
      ${label}
    </button>
  `;
}

/* Real likes and comment counters (localStorage-backed) */
function likeButtonHTML(id, extra = "") {
  const { count, liked } = getLikeState(id);
  return `
    <button type="button" data-like="${id}" class="like-btn ${liked ? "is-liked" : ""} ${extra}" aria-pressed="${liked}" aria-label="${escapeHtml(t("readerLikes"))}" title="${escapeHtml(t("readerLikes"))}">
      <i data-lucide="heart" class="w-3.5 h-3.5"></i>
      <span data-like-count="${id}">${count}</span>
    </button>
  `;
}

function commentLinkHTML(id) {
  return `
    <button type="button" data-comment-link="${id}" class="flex items-center gap-1 hover:text-[#1D4ED8]" aria-label="${escapeHtml(t("commentsTitle"))}">
      <i data-lucide="message-square" class="w-3.5 h-3.5"></i>
      <span data-comment-count="${id}">${getCommentCount(id)}</span>
    </button>
  `;
}

function trendingInsightsHTML(limit = 5, padded = true) {
  const top = [...ARTICLES]
    .sort((a, b) =>
      engagementScore(b.id) - engagementScore(a.id) ||
      (Date.parse(b.publishedAt || 0) || 0) - (Date.parse(a.publishedAt || 0) || 0))
    .slice(0, limit);
  return top.map((item, idx) => `
    <div class="flex items-start gap-3 ${padded ? "px-4 py-3" : "py-3"}">
      <span class="trend-num leading-none pt-1 w-5 shrink-0 ${idx === 0 ? "text-[#1D4ED8]" : "text-[#64748B]"}" aria-hidden="true">${String(idx + 1).padStart(2, "0")}</span>
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-1.5 mb-1">
          ${badgeHTML(item)}
          <span class="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">${catLabel(item.primaryCat)}</span>
        </div>
        <a href="#/article/${item.id}" class="serif font-bold text-[14.5px] leading-snug text-[#111827] hover:underline block">${artTitle(item)}</a>
        <div class="flex items-center gap-2.5 mt-1 text-[11px] text-[#64748B]">
          ${likeButtonHTML(item.id)}
          ${commentLinkHTML(item.id)}
        </div>
      </div>
    </div>
  `).join("");
}

function focusChartMount(mount) {
  if (!mount) return;
  mount.scrollIntoView({ behavior: "smooth", block: "center" });
  const card = mount.firstElementChild;
  if (!card) return;
  card.classList.remove("chart-focus-pulse");
  void card.offsetWidth;
  card.classList.add("chart-focus-pulse");
  setTimeout(() => card.classList.remove("chart-focus-pulse"), 950);
}

/* ---------- Toast ---------- */
let toastTimer;
function showToast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("on"), 2600);
}

/* ---------- Image Helper with Aspect-Ratio Lock & Fallback (CLS = 0) ---------- */
function imgHTML(src, alt) {
  return `
    <div class="thumb rounded-xs">
      <img src="${src}" alt="${escapeHtml(alt)}" width="1200" height="675" loading="lazy" decoding="async" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';">
      <div class="thumb-fallback" style="display:none;">
        <i data-lucide="image" class="w-6 h-6 opacity-60"></i>
        <span>Quasonym Insights</span>
      </div>
    </div>
  `;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* Rich article body blocks: plain paragraphs, "## headings", tables, lists and quotes. */
function renderBodyBlock(block) {
  if (typeof block === "string") {
    if (/^##\s+/.test(block)) return { heading: block.replace(/^##\s+/, "").trim() };
    return { html: `<p>${escapeHtml(block)}</p>` };
  }
  if (!block || typeof block !== "object") return { html: "" };
  if (block.type === "table") {
    const head = Array.isArray(block.head) ? block.head : [];
    const rows = Array.isArray(block.rows) ? block.rows : [];
    return { html: `
      <figure class="art-table">
        <div class="overflow-x-auto">
          <table>
            ${head.length ? `<thead><tr>${head.map(c => `<th scope="col">${escapeHtml(c)}</th>`).join("")}</tr></thead>` : ""}
            <tbody>${rows.map(r => `<tr>${r.map(c => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody>
          </table>
        </div>
        ${block.caption ? `<figcaption>${escapeHtml(block.caption)}</figcaption>` : ""}
      </figure>
    ` };
  }
  if (block.type === "list") {
    const tag = block.ordered ? "ol" : "ul";
    return { html: `<${tag} class="art-list">${(block.items || []).map(i => `<li>${escapeHtml(i)}</li>`).join("")}</${tag}>` };
  }
  if (block.type === "quote") {
    return { html: `<blockquote class="pull-quote">“${escapeHtml(block.text || "")}”</blockquote>` };
  }
  return { html: "" };
}

/* ---------- Adsterra-Ready Zero-CLS Slots ---------- */
function leaderboardAdHTML() {
  return `
    <div class="bg-[#F6F6F6] border-y border-[#E6E8EA] py-3 px-4 my-5 ad-wrapper-728" role="complementary" aria-label="Advertisement">
      <div class="mono text-[10px] tracking-widest text-[#545658] text-center h-4 leading-4">${t("ad")}</div>
      <div class="slot mx-auto w-full max-w-[728px] h-[90px] mt-1">
        <span>728 × 90</span>
      </div>
    </div>
  `;
}

function sidebarAdHTML() {
  return `
    <div class="bg-[#F6F6F6] border border-[#E6E8EA] p-2.5 ad-wrapper-300" role="complementary" aria-label="Advertisement">
      <div class="mono text-[10px] tracking-widest text-[#545658] text-center h-4 leading-4">${t("ad")}</div>
      <div class="slot w-full h-[250px] mt-1">
        <span>300 × 250</span>
      </div>
    </div>
  `;
}

/* Responsive in-article unit: reserves 250px so nothing shifts when it fills. */
function midArticleAdHTML() {
  return `
    <div class="mid-ad" role="complementary" aria-label="Advertisement">
      <div class="mid-ad-label">${t("ad")}</div>
      <div class="mid-ad-frame">
        <div class="mid-ad-slot">
          <span>728 × 90</span>
        </div>
      </div>
    </div>
  `;
}

function continueReadingHTML(items) {
  const list = (items || []).slice(0, 4);
  if (!list.length) return "";
  return `
    <section class="mt-9 border-t border-[#CBD5E1] pt-5" aria-label="Continue reading">
      <h2 class="serif text-[22px] font-bold text-[#0F172A] mb-3">Continue Reading</h2>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-x-8">
        ${list.map(r => `
          <a href="#/article/${r.id}" class="group block py-3 border-b border-[#CBD5E1] min-w-0">
            <div class="flex flex-wrap items-center gap-1.5 mb-1">
              ${badgeHTML(r, false)}
              <span class="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">${catLabel(r.primaryCat)}</span>
            </div>
            <div class="serif font-bold text-[16px] leading-snug text-[#0F172A] group-hover:underline">${artTitle(r)}</div>
          </a>
        `).join("")}
      </div>
    </section>
  `;
}

/* ---------- Router ---------- */
function parseRoute() {
  const hash = window.location.hash.replace(/^#/, "") || "/";
  const parts = hash.split("/").filter(Boolean);
  if (parts.length === 0) return { view: "home" };
  if (parts[0] === "article" && parts[1]) return { view: "article", id: decodeURIComponent(parts[1]) };
  if (parts[0] === "markets") return { view: "markets", asset: parts[1] ? decodeURIComponent(parts[1]) : "SPX" };
  if (parts[0] === "category" && parts[1]) return { view: "category", cat: decodeURIComponent(parts[1]) };
  if (parts[0] === "search") return { view: "search", query: decodeURIComponent(parts.slice(1).join("/") || "") };
  return { view: "home" };
}

function navigate(path) {
  const targetHash = `#${path.startsWith("/") ? path : "/" + path}`;
  if (window.location.hash === targetHash) {
    renderRoute();
  } else {
    window.location.hash = targetHash;
  }
}

/* ---------- Chrome (Header, Masthead, Ticker, Footer) ---------- */
function renderChrome(activeNavKey) {
  document.documentElement.lang = curLang;
  document.body.classList.toggle("km", curLang === "km");

  $("#langcur").textContent = curLang.toUpperCase();
  $$("[data-i]").forEach(el => {
    el.textContent = t(el.dataset.i);
  });

  $("#q").placeholder = curLang === "en" ? "Search insights, tickers & explainers..." : t("search");
  $("#q-mobile").placeholder = t("search");
  $("#logo").innerHTML = `
    <span class="brand-full">${renderLogoSVG(true, "hdr", true)}</span>
    <span class="brand-compact">${renderCompactLogoSVG(true)}</span>
  `;
  $("#flogo").innerHTML = renderLogoSVG(true, "ftr", true);
  const drawerLogo = $("#mobile-drawer-logo");
  if (drawerLogo) drawerLogo.innerHTML = renderLogoSVG(false, "drw", false);

  renderConsentCopy();

  $("#topnav").innerHTML = NAV_KEYS.map((k, i) => `
    <button type="button" data-nav="${k}" aria-current="${k === activeNavKey}">${t("nav")[i]}</button>
  `).join("");

  $("#mobile-nav-links").innerHTML = NAV_KEYS.map((k, i) => `
    <button type="button" data-nav="${k}" class="text-left px-3 py-2 rounded text-[13px] font-semibold ${k === activeNavKey ? "bg-[#1D4ED8] text-white" : "bg-[#F8FAFC] text-[#111827]"}">${t("nav")[i]}</button>
  `).join("");

  renderBriefStrip();
  renderQuoteRibbon();
  renderQuickLinks();

  // Footer policies point at real, crawlable pages (required by ad networks and readers).
  $("#flinks").innerHTML = t("ftr").map((label, idx) => `
    <a href="${FOOTER_PAGES[idx] || "#/"}" class="hover:text-white hover:underline text-left">${label}</a>
  `).join("");

  $("#langm").innerHTML = LANGS.map(([code, label]) => `
    <li role="option" aria-selected="${code === curLang}">
      <button type="button" data-lang="${code}" class="w-full text-left px-4 py-2 text-[13px] hover:bg-[#F6F6F6] flex items-center justify-between ${code === curLang ? "font-bold text-[#1D4ED8]" : ""}">
        <span>${label}</span>
        ${code === curLang ? `<i data-lucide="check" class="w-3.5 h-3.5"></i>` : ""}
      </button>
    </li>
  `).join("");
}

/* ---------- Editorial Consent Bar (first-visit overlay) ---------- */
const CONSENT_KEY = "quasonym_consent_accepted";

function renderConsentCopy() {
  const bar = $("#consent-bar");
  const box = $("#consent-text");
  if (bar) bar.setAttribute("aria-label", t("consentAria"));
  if (!box) return;
  const tokens = {
    brand: `<strong>${escapeHtml(t("consentBrand"))}</strong>`,
    terms: `<a href="#/legal/terms" data-legal="terms" class="consent-link">${escapeHtml(t("legalTerms"))}</a>`,
    privacy: `<a href="#/legal/privacy" data-legal="privacy" class="consent-link">${escapeHtml(t("legalPrivacy"))}</a>`,
    cookie: `<a href="#/legal/cookies" data-legal="cookies" class="consent-link">${escapeHtml(t("legalCookie"))}</a>`
  };
  const fill = key => escapeHtml(t(key)).replace(/\{(\w+)\}/g, (m, name) => tokens[name] ?? m);
  box.innerHTML = `<p>${fill("consentP1")}</p><p>${fill("consentP2")}</p>`;
}

function consentAccepted() {
  try {
    return localStorage.getItem(CONSENT_KEY) === "true";
  } catch (_) {
    return false;
  }
}

function showConsentBar() {
  const bar = $("#consent-bar");
  if (!bar) return;
  bar.classList.remove("is-hidden");
  bar.setAttribute("aria-hidden", "false");
}

function hideConsentBar(persist = true) {
  const bar = $("#consent-bar");
  if (!bar) return;
  bar.classList.add("is-hidden");
  bar.setAttribute("aria-hidden", "true");
  if (persist) {
    try { localStorage.setItem(CONSENT_KEY, "true"); } catch (_) {}
  }
}

function initConsent() {
  renderConsentCopy();
  if (consentAccepted()) {
    hideConsentBar(false);
  } else {
    // Let the initial hidden state paint first so the bar slides up smoothly
    setTimeout(showConsentBar, 60);
  }
}

/* ---------- Market quote ribbon (region tabs + green/red quote cards) ---------- */
let activeQuoteRegion = "us";

const QUOTE_REGIONS = [
  {
    id: "all", label: "+", items: [
      { label: "S&P 500", asset: "SPX" },
      { label: "NIKKEI 225", price: 39460.20, pct: 0.61, chart: "NDX" },
      { label: "GOLD", asset: "XAUUSD" },
      { label: "EUR/USD", asset: "EURUSD" },
      { label: "BITCOIN", asset: "BTCUSD" }
    ]
  },
  {
    id: "us", label: "US", items: [
      { label: "DJIA", price: 44120.35, pct: 0.42, chart: "SPX" },
      { label: "S&P 500", asset: "SPX" },
      { label: "NASDAQ", price: 19842.10, pct: 0.61, chart: "NDX" },
      { label: "NASDAQ 100", asset: "NDX" },
      { label: "RUSS 2K", price: 2312.77, pct: -0.35, chart: "SPX" }
    ]
  },
  {
    id: "asia", label: "ASIA", items: [
      { label: "NIKKEI 225", price: 39460.20, pct: 0.61, chart: "NDX" },
      { label: "HANG SENG", price: 20120.40, pct: -0.54, chart: "NDX" },
      { label: "SHANGHAI", price: 3342.10, pct: 0.18, chart: "SPX" },
      { label: "KOSPI", price: 2612.45, pct: -0.22, chart: "SPX" },
      { label: "ASX 200", price: 8120.30, pct: 0.34, chart: "SPX" }
    ]
  },
  {
    id: "eur", label: "EUR", items: [
      { label: "EUR/USD", asset: "EURUSD" },
      { label: "DAX", price: 18420.50, pct: 0.28, chart: "SPX" },
      { label: "FTSE 100", price: 8220.10, pct: -0.12, chart: "SPX" },
      { label: "CAC 40", price: 7540.80, pct: 0.19, chart: "SPX" },
      { label: "EUR/GBP", price: 0.8421, pct: -0.08, chart: "EURUSD", decimals: 4 }
    ]
  },
  {
    id: "gold", label: "GOLD", items: [
      { label: "GOLD", asset: "XAUUSD" },
      { label: "SILVER", price: 31.42, pct: 0.84, chart: "XAUUSD" },
      { label: "PLATINUM", price: 1024.60, pct: -0.31, chart: "XAUUSD" },
      { label: "GOLD/EUR", price: 2312.40, pct: 0.22, chart: "XAUUSD" },
      { label: "MINERS ETF", price: 38.12, pct: 1.12, chart: "XAUUSD" }
    ]
  },
  {
    id: "fx", label: "FX", items: [
      { label: "EUR/USD", asset: "EURUSD" },
      { label: "USD/JPY", price: 154.280, pct: 0.15, chart: "EURUSD", decimals: 3 },
      { label: "GBP/USD", price: 1.2684, pct: -0.09, chart: "EURUSD", decimals: 4 },
      { label: "USD/CHF", price: 0.8921, pct: 0.11, chart: "EURUSD", decimals: 4 },
      { label: "USD/CNY", price: 7.2418, pct: 0.04, chart: "EURUSD", decimals: 4 }
    ]
  },
  {
    id: "crypto", label: "CRYPTO", items: [
      { label: "BITCOIN", asset: "BTCUSD" },
      { label: "ETHEREUM", price: 3420.55, pct: 1.24, chart: "BTCUSD" },
      { label: "SOLANA", price: 188.42, pct: -0.86, chart: "BTCUSD" },
      { label: "XRP", price: 2.1400, pct: 0.52, chart: "BTCUSD", decimals: 4 },
      { label: "BNB", price: 684.20, pct: 0.31, chart: "BTCUSD" }
    ]
  },
  {
    id: "simulated", label: "SIMULATED", items: [
      { label: "SIM INDEX A", price: 1240.50, pct: 0.62, chart: "SPX" },
      { label: "SIM INDEX B", price: 892.10, pct: -0.41, chart: "NDX" },
      { label: "SIM COMMODITY", price: 74.28, pct: 0.18, chart: "XAUUSD" },
      { label: "SIM FX", price: 1.0921, pct: -0.05, chart: "EURUSD", decimals: 4 },
      { label: "SIM TOKEN", price: 12.40, pct: 2.10, chart: "BTCUSD" }
    ]
  }
];

function quoteCardHTML(item) {
  let price;
  let pct;
  let decimals = item.decimals ?? 2;
  let chart = item.chart;

  if (item.asset) {
    const asset = ASSETS.find(a => a.id === item.asset);
    const { summary, candles } = getOHLCV(item.asset, "1D");
    price = summary.last;
    pct = summary.changePct;
    if (!pct && candles.length > 1) {
      const prev = candles[candles.length - 2].close;
      pct = prev ? ((summary.last - prev) / prev) * 100 : 0;
    }
    decimals = asset ? asset.decimals : 2;
    chart = item.asset;
  } else {
    price = item.price;
    pct = item.pct;
  }

  const up = pct >= 0;
  const base = price / (1 + pct / 100);
  const change = Math.abs(price - base);
  const fmt = v => Number(v).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const sign = up ? "+" : "−";
  const tip = `${item.label} · ${t("sample")}`;

  return `
    <button type="button" data-ticker="${chart}" data-last="${price}" data-base="${base}" data-decimals="${decimals}"
      title="${escapeHtml(tip)}" aria-label="${escapeHtml(`${item.label} ${fmt(price)} ${sign}${Math.abs(pct).toFixed(2)}%`)}"
      class="quote-card ${up ? "is-up" : "is-down"}">
      <span class="quote-top">
        <b class="quote-symbol">${escapeHtml(item.label)}</b>
        <b class="quote-price">${fmt(price)}</b>
      </span>
      <span class="quote-mid">
        <span class="quote-arrow" aria-hidden="true">${up ? "▲" : "▼"}</span>
        <span class="quote-change">${sign}${fmt(change)}  ${sign}${Math.abs(pct).toFixed(2)}%</span>
      </span>
      <span class="quote-stamp">EDUCATIONAL FEED · DELAYED</span>
    </button>
  `;
}

function renderQuoteRibbon() {
  const tabsEl = $("#quote-tabs");
  const cardsEl = $("#tick");
  if (!tabsEl || !cardsEl) return;

  tabsEl.innerHTML = QUOTE_REGIONS.map(r => `
    <button type="button" data-quote-tab="${r.id}" class="quote-tab ${r.id === activeQuoteRegion ? "is-active" : ""}" aria-pressed="${r.id === activeQuoteRegion}">${r.label}</button>
  `).join("");

  const region = QUOTE_REGIONS.find(r => r.id === activeQuoteRegion) || QUOTE_REGIONS[0];
  cardsEl.innerHTML = region.items.map(quoteCardHTML).join("");

  const pulse = $("#market-pulse");
  if (pulse) {
    const story = ARTICLES.find(a => a.primaryCat === "markets") || ARTICLES[0];
    pulse.href = `#/article/${story.id}`;
    pulse.innerHTML = `<span class="pulse-label">MARKET PULSE</span><span class="pulse-title">${artTitle(story)}</span>`;
  }

  startTickerPulse();
}

/* ---------- Featured brief strip + quick links ---------- */
function renderBriefStrip() {
  const strip = $("#brief-strip");
  if (!strip) return;
  let dismissed = false;
  try { dismissed = sessionStorage.getItem("qs-brief-dismissed") === "1"; } catch (_) {}
  strip.classList.toggle("is-hidden", dismissed);
  const link = $("#brief-headline");
  const story = ARTICLES[0];
  if (link && story) {
    link.href = `#/article/${story.id}`;
    link.textContent = artTitle(story);
  }
}

const FOOTER_PAGES = [
  "about.html",
  "editorial-standards.html",
  "privacy.html",
  "terms.html",
  "cookies.html",
  "disclaimer.html",
  "contact.html"
];

const QUICK_LINKS = [
  { label: "Global markets", href: "#/category/markets" },
  { label: "AI model benchmarks", href: "#/category/ai" },
  { label: "Central bank rates", href: "#/search/central" },
  { label: "Gold & currency trends", href: "#/search/gold" },
  { label: "Tech earnings breakdown", href: "#/search/tech" }
];

function renderQuickLinks() {
  const box = $("#quick-links");
  if (!box) return;
  box.innerHTML = QUICK_LINKS.map(l => `
    <a href="${l.href}" class="quick-link">${escapeHtml(l.label)}</a>
  `).join("");
}

/* ---------- Debounced quote pulse (sample/educational data only) ---------- */
function startTickerPulse() {
  if (tickerTimer) clearInterval(tickerTimer);
  tickerTimer = setInterval(() => {
    if (document.hidden) return;
    $$("#tick [data-ticker]").forEach(btn => {
      const priceEl = btn.querySelector(".quote-price");
      if (!priceEl) return;
      const decimals = Number(btn.dataset.decimals || 2);
      const prev = Number(btn.dataset.last || 0);
      if (!Number.isFinite(prev) || prev <= 0) return;
      const drift = (Math.random() - 0.5) * 0.0007 * prev;
      const next = Math.max(prev * 0.9, prev + drift);
      btn.dataset.last = String(next);
      priceEl.textContent = next.toLocaleString("en-US", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
      });
      priceEl.classList.remove("flash-up", "flash-down");
      priceEl.classList.add(next >= prev ? "flash-up" : "flash-down");
      setTimeout(() => priceEl.classList.remove("flash-up", "flash-down"), 650);
    });
  }, 4200);
}

/* ---------- Card Components ---------- */
function compactRowHTML(article) {
  return `
    <a href="#/article/${article.id}" class="group flex items-start gap-3 py-3 border-b border-[#E6E8EA]">
      <div class="w-[74px] shrink-0">
        ${imgHTML(article.image, artTitle(article))}
      </div>
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-1.5 mb-1">
          ${badgeHTML(article, false)}
          <span class="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">${catLabel(article.primaryCat)}</span>
        </div>
        <h3 class="serif text-[15px] font-bold leading-snug text-[#141414] group-hover:underline">${artTitle(article)}</h3>
        <div class="mt-1 flex items-center gap-2.5 text-[11px] text-[#64748B]">
          ${likeButtonHTML(article.id)}
          ${commentLinkHTML(article.id)}
          <span class="ml-auto">${article.readMin || 1} ${t("mr")}</span>
        </div>
      </div>
    </a>
  `;
}

function storyCardHTML(article, compact = false) {
  const isSaved = bookmarks.has(article.id);
  return `
    <article class="article-card pb-4 mb-4 border-b border-[#E6E8EA] flex flex-col">
      <a href="#/article/${article.id}" class="block group">
        ${imgHTML(article.image, artTitle(article))}
      </a>
      <div class="mt-2.5 flex flex-wrap items-center gap-1.5">
        ${badgeHTML(article)}
        <span class="text-[11px] font-semibold text-[#475569]">${article.readMin || 1} ${t("mr")}</span>
      </div>
      <a href="#/article/${article.id}" class="block">
        <h3 class="serif hl ${compact ? "text-[17px]" : "text-[19px]"} leading-[1.22] font-bold mt-1.5 text-[#141414]">
          ${artTitle(article)}
        </h3>
      </a>
      <div class="mt-auto pt-2.5 flex items-center gap-2.5 text-[12px] text-[#545658]">
        <a href="#/category/${article.primaryCat}" class="font-semibold text-[#141414] hover:underline">${catLabel(article.primaryCat)}</a>
        <span class="flex items-center gap-2.5 ml-auto">
          ${likeButtonHTML(article.id)}
          ${commentLinkHTML(article.id)}
          <button type="button" data-bookmark="${article.id}" class="bookmark-btn p-1 rounded hover:bg-[#F6F6F6] ${isSaved ? "is-saved" : ""}" aria-label="${t("bookmark")}" aria-pressed="${isSaved}">
            <i data-lucide="bookmark" class="w-3.5 h-3.5 ${isSaved ? "fill-current" : ""}"></i>
          </button>
        </span>
      </div>
    </article>
  `;
}

/* ---------- VIEW 1: Home Insights ---------- */
function renderHomeView(root) {
  const lead = ARTICLES.find(a => a.placement === "lead") || ARTICLES[0];
  const secondary = ARTICLES.filter(a => a.placement === "grid").slice(0, 6);

  const sectionsConfig = [
    { key: "ai", titleIdx: 0, ad: false },
    { key: "markets", titleIdx: 1, ad: true },
    { key: "business", titleIdx: 2, ad: false },
    { key: "finance", titleIdx: 3, ad: false }
  ];

  const sectionsHTML = sectionsConfig.map((sec, secIdx) => {
    const items = ARTICLES.filter(a => a.placement === "section" && a.primaryCat === sec.key);
    const isFeature = secIdx === 0 && items.length > 1;
    return `
      <section class="pt-7 cat-section">
        <div class="border-t-2 border-[#141414] pt-2.5 flex items-baseline justify-between gap-4">
          <h2 class="serif text-[24px] font-bold text-[#141414]">${t("secs")[sec.titleIdx]}</h2>
          <a href="#/category/${sec.key}" class="text-[13px] font-semibold hover:underline shrink-0 flex items-center gap-1">
            ${t("all")} <i data-lucide="chevron-right" class="w-4 h-4"></i>
          </a>
        </div>
        ${isFeature ? `
          <div class="mt-4 grid grid-cols-1 gap-x-6 lg:grid-cols-12">
            <div class="lg:col-span-6">${storyCardHTML(items[0])}</div>
            <div class="border-t border-[#E6E8EA] lg:col-span-6 lg:border-l lg:border-t-0 lg:pl-6">
              ${items.slice(1).map(a => compactRowHTML(a)).join("")}
            </div>
          </div>
        ` : `
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-5 mt-4">
            ${items.map(a => storyCardHTML(a, true)).join("")}
            ${sec.ad ? `<div class="pb-4 mb-4">${sidebarAdHTML()}</div>` : ""}
          </div>
        `}
      </section>
    `;
  }).join("");

  root.innerHTML = `
    <!-- Front page: lead feature + latest column -->
    <section class="py-5" aria-label="Latest explainers">
      <div class="grid grid-cols-1 gap-x-10 gap-y-7 lg:grid-cols-12">
        <article class="lead-card lg:col-span-7">
          <a href="#/article/${lead.id}" class="block group">
            ${imgHTML(lead.image, artTitle(lead))}
          </a>
          <div class="mt-4 flex flex-wrap items-center gap-2">
            ${badgeHTML(lead)}
            ${lead.live ? `<span class="live"><i></i>${t("live")}</span>` : ""}
            <span class="text-[11.5px] font-medium uppercase tracking-wide text-[#64748B]">${escapeHtml(lead.published || "")}</span>
          </div>
          <a href="#/article/${lead.id}" class="block">
            <h1 class="serif hl text-[30px] leading-[1.06] font-bold mt-2 text-[#0F172A] sm:text-[40px] lg:text-[44px]">
              ${artTitle(lead)}
            </h1>
            <p class="article-dek mt-3">${artDeck(lead)}</p>
          </a>
          <div class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[#64748B]">
            <span class="font-semibold text-[#0F172A]">By ${escapeHtml(lead.author || "Quasonym Research Desk")}</span>
            <span aria-hidden="true">·</span>
            <span>${lead.readMin || 1} ${t("mr")}</span>
            <span class="flex items-center gap-2.5 ml-auto">
              ${likeButtonHTML(lead.id)}
              ${commentLinkHTML(lead.id)}
              <button type="button" data-bookmark="${lead.id}" class="bookmark-btn p-1 rounded hover:bg-[#F6F6F6] ${bookmarks.has(lead.id) ? "is-saved" : ""}" aria-label="${t("bookmark")}" aria-pressed="${bookmarks.has(lead.id)}">
                <i data-lucide="bookmark" class="w-3.5 h-3.5 ${bookmarks.has(lead.id) ? "fill-current" : ""}"></i>
              </button>
            </span>
          </div>
          <a href="#/article/${lead.id}" class="read-link mt-3">
            Read explainer <i data-lucide="arrow-right" class="w-3.5 h-3.5"></i>
          </a>
        </article>

        <div class="lg:col-span-5 lg:border-l lg:border-[#E6E8EA] lg:pl-8">
          <div class="flex items-baseline justify-between border-b-2 border-[#141414] pb-2">
            <h2 class="text-[12px] font-bold uppercase tracking-[0.14em] text-[#0F172A]">Latest explainers</h2>
            <span class="mono text-[10px] text-[#64748B]">${String(secondary.length).padStart(2, "0")}</span>
          </div>
          <ol class="divide-y divide-[#E6E8EA]">
            ${secondary.map((a, i) => `
              <li>
                <a href="#/article/${a.id}" class="group flex gap-3 py-3.5">
                  <span class="mono w-5 shrink-0 pt-1 text-[11px] text-[#94A3B8]">${String(i + 1).padStart(2, "0")}</span>
                  <span class="min-w-0">
                    <span class="serif block text-[16px] font-bold leading-snug text-[#141414] group-hover:underline">${artTitle(a)}</span>
                    <span class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#64748B]">
                      <span class="font-semibold uppercase tracking-wide text-[#1D4ED8]">${catLabel(a.primaryCat)}</span>
                      <span aria-hidden="true">·</span>
                      <span>${a.readMin || 1} ${t("mr")}</span>
                    </span>
                  </span>
                </a>
              </li>
            `).join("")}
          </ol>
        </div>
      </div>
    </section>

    ${leaderboardAdHTML()}

    <!-- Embedded Interactive Markets Candlestick Terminal + Trending Insights -->
    <section class="py-4 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start" aria-label="Interactive Markets Terminal">
      <div class="lg:col-span-8 min-w-0" id="home-chart-mount"></div>
      <div class="lg:col-span-4 border border-[#E6E8EA] rounded-lg bg-white overflow-hidden">
        <div class="px-4 py-3 border-b border-[#E6E8EA] bg-[#FAFAFA] flex items-center justify-between">
          <h2 class="font-bold text-[14px] text-[#141414] flex items-center gap-2">
            <i data-lucide="trending-up" class="w-4 h-4 text-[#1D4ED8]"></i>
            <span>${t("trendingInsights")}</span>
          </h2>
          <span class="mono text-[10px] text-[#545658] uppercase tracking-wider">01–05</span>
        </div>
        <div class="divide-y divide-[#E6E8EA]">
          ${trendingInsightsHTML(5, true)}
        </div>
      </div>
    </section>

    <div class="text-[12px] text-[#545658] py-3 border-b border-[#E6E8EA]">${t("disc")}</div>

    ${sectionsHTML}
  `;

  homeChartController = mountCandlestickTerminal($("#home-chart-mount"), {
    initialAsset: "SPX",
    initialTf: "1D",
    mode: "widget",
    t,
    onOpenFull: assetId => navigate(`/markets/${assetId}`)
  });
}

/* ---------- Table of Contents, Threaded Comments & Moderation UI ---------- */
function tableOfContentsHTML(article, headings = []) {
  const items = [
    { id: "brief", label: t("briefTitle") },
    ...(article.youtubeEmbedId ? [{ id: "video", label: t("videoExplainer") }] : []),
    { id: "story", label: t("explainer") },
    ...headings,
    { id: "comments", label: t("commentsTitle") }
  ];
  return `
    <nav class="toc-card border border-[#E6E8EA] rounded-lg p-4 bg-white" aria-label="${escapeHtml(t("toc"))}">
      <h3 class="serif text-[16px] font-bold pb-2 border-b border-[#E6E8EA] flex items-center gap-2">
        <i data-lucide="list" class="w-4 h-4 text-[#1D4ED8]"></i>${escapeHtml(t("toc"))}
      </h3>
      <ol class="mt-2.5 space-y-1.5">
        ${items.map((item, i) => `
          <li>
            <a href="#${item.id}" data-toc="${item.id}" class="toc-link flex gap-2 text-[12.5px] leading-snug text-[#334155] hover:text-[#1D4ED8]">
              <span class="mono text-[10px] text-[#94A3B8] pt-0.5">${String(i + 1).padStart(2, "0")}</span>
              <span>${escapeHtml(item.label)}</span>
            </a>
          </li>
        `).join("")}
      </ol>
    </nav>
  `;
}

function avatarHTML(name) {
  const clean = String(name || "Reader").trim() || "Reader";
  const initials = clean.split(/\s+/).map(part => part[0]).slice(0, 2).join("").toUpperCase();
  const palette = ["#1D4ED8", "#0F766E", "#B45309", "#7C3AED", "#BE123C", "#0369A1"];
  let hash = 0;
  for (const ch of clean) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return `<span class="comment-avatar" style="background:${palette[hash % palette.length]}" aria-hidden="true">${escapeHtml(initials)}</span>`;
}

function commentItemHTML(c, all, depth = 0) {
  const replies = all.filter(r => r.parentId === c.id);
  const liked = isCommentLiked(c.id);
  return `
    <li class="comment-item ${depth ? "comment-item--reply" : ""}" data-comment-box="${c.id}">
      <div class="comment-head">
        ${avatarHTML(c.name)}
        <div class="min-w-0">
          <div class="comment-name">
            ${escapeHtml(c.name)}
            ${c.mine ? `<span class="comment-you">You</span>` : ""}
          </div>
          <div class="comment-time">${timeAgo(c.ts)}</div>
        </div>
      </div>
      <p class="comment-text">${escapeHtml(c.text)}</p>
      <div class="comment-actions">
        <button type="button" data-comment-like="${c.id}" class="comment-action ${liked ? "is-liked" : ""}" aria-pressed="${liked}" aria-label="Like this comment">
          <i data-lucide="heart" class="w-3.5 h-3.5"></i><span>${c.likes || 0}</span>
        </button>
        <button type="button" data-reply="${c.id}" class="comment-action">
          <i data-lucide="reply" class="w-3.5 h-3.5"></i>${escapeHtml(t("reply"))}
        </button>
        ${c.mine ? `
          <button type="button" data-comment-delete="${c.id}" class="comment-action comment-action--danger">
            <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>${escapeHtml(t("deleteComment"))}
          </button>` : ""}
      </div>
      ${replyingTo === c.id ? replyFormHTML(c.id) : ""}
      ${replies.length ? `<ul class="comment-replies">${replies.map(r => commentItemHTML(r, all, depth + 1)).join("")}</ul>` : ""}
    </li>
  `;
}

function replyFormHTML(parentId) {
  return `
    <form data-reply-form="${parentId}" class="reply-form">
      <label class="sr-only" for="reply-${parentId}">Reply</label>
      <textarea id="reply-${parentId}" rows="2" required maxlength="1200" placeholder="${escapeHtml(t("addCommentPlaceholder"))}" class="comment-textarea comment-textarea--sm"></textarea>
      <div class="flex items-center justify-end gap-2 mt-1.5">
        <button type="button" data-reply-cancel class="comment-cancel">Cancel</button>
        <button type="submit" class="comment-submit comment-submit--sm">${escapeHtml(t("postComment"))}</button>
      </div>
    </form>
  `;
}

function commentsBlockHTML(articleId) {
  const all = getComments(articleId);
  if (!all.length) {
    return `
      <div class="comments-empty">
        <i data-lucide="message-circle" class="w-6 h-6 text-[#94A3B8] mx-auto"></i>
        <p class="comments-empty-title">No comments yet</p>
        <p class="comments-empty-copy">Be the first to add context, a correction or a question. Every comment is checked by the community filter.</p>
      </div>
    `;
  }
  return `<ul class="comments-thread">${all.filter(c => !c.parentId).map(c => commentItemHTML(c, all)).join("")}</ul>`;
}

function refreshComments(articleId) {
  const list = $("#comments-list");
  if (list) list.innerHTML = commentsBlockHTML(articleId);
  const count = getCommentCount(articleId);
  const countEl = $("#comments-count");
  if (countEl) countEl.textContent = count;
  $$(`[data-comment-count="${articleId}"]`).forEach(el => { el.textContent = count; });
  if (window.lucide) window.lucide.createIcons();
}

let noticeTimer = 0;
function hideCommentNotice() {
  const el = $("#comment-notice");
  if (!el) return;
  el.classList.add("hidden");
  el.classList.remove("flex");
  clearTimeout(noticeTimer);
}

function showCommentNotice(msg) {
  const el = $("#comment-notice");
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("hidden");
  el.classList.add("flex");
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    el.classList.add("hidden");
    el.classList.remove("flex");
  }, 6500);
}

function prefersReducedMotion() {
  return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

/* Smooth scroll with an instant fallback for reduced-motion or background tabs. */
function scrollToElement(el) {
  if (!el) return;
  el.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
  setTimeout(() => {
    const top = el.getBoundingClientRect().top;
    if (Math.abs(top) > 140) el.scrollIntoView({ behavior: "auto", block: "start" });
  }, 420);
}

function scrollToComments() {
  scrollToElement(document.getElementById("comments"));
}

/* ---------- VIEW 2: Full Article Reading View ---------- */
function renderArticleView(root, articleId) {
  const article = ARTICLES.find(a => a.id === articleId) || ARTICLES[0];
  const isSaved = bookmarks.has(article.id);
  currentArticleId = article.id;
  replyingTo = null;
  logRead(article.id);

  const related = ARTICLES.filter(
    a => a.id !== article.id && artCats(a).some(c => artCats(article).includes(c))
  ).slice(0, 4);

  const bodyArr = artBody(article);
  const takeawaysArr = artTakeaways(article);
  const pullQuoteStr = artPullQuote(article);
  const briefItems = takeawaysArr.slice(0, 3);
  const briefLeads = briefItems.length >= 3
    ? [t("briefWhy"), t("briefBig"), t("briefWatch")]
    : [t("briefWhy"), t("briefBig")];

  const headings = [];
  let headingSeq = 0;
  let paragraphSeq = 0;
  const bodyBlocks = bodyArr.map(para => {
    const rendered = renderBodyBlock(para);
    if (rendered.heading) {
      const hid = `sec-${++headingSeq}`;
      headings.push({ id: hid, label: rendered.heading });
      return `<h2 id="${hid}">${escapeHtml(rendered.heading)}</h2>`;
    }
    let html = rendered.html;
    if (/^<p>/.test(html)) {
      paragraphSeq += 1;
      if (paragraphSeq === 2 && pullQuoteStr) {
        html += `<blockquote class="pull-quote">“${escapeHtml(pullQuoteStr)}”</blockquote>`;
      }
      if (paragraphSeq === 5) {
        html += midArticleAdHTML();
      }
    }
    return html;
  }).join("");

  root.innerHTML = `
    <div class="py-5">
      <!-- Breadcrumb & actions -->
      <div class="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E6E8EA]">
        <nav class="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-[#64748B]" aria-label="Breadcrumb">
          <a href="#/" class="inline-flex items-center gap-1 font-semibold text-[#0F172A] hover:text-[#1D4ED8]">
            <i data-lucide="arrow-left" class="w-3.5 h-3.5"></i>${t("backHome")}
          </a>
          <span aria-hidden="true">/</span>
          <a href="#/category/${article.primaryCat}" class="hover:text-[#1D4ED8] hover:underline">${catLabel(article.primaryCat)}</a>
          <span aria-hidden="true">/</span>
          <span class="text-[#334155]">${t("explainer")}</span>
        </nav>

        <div class="flex flex-wrap items-center gap-2">
          <button type="button" id="share-native-btn" class="action-btn">
            <i data-lucide="share-2" class="w-3.5 h-3.5"></i><span>${t("share")}</span>
          </button>
          <button type="button" data-bookmark="${article.id}" class="action-btn ${isSaved ? "is-saved" : ""}" aria-pressed="${isSaved}">
            <i data-lucide="bookmark" class="w-3.5 h-3.5 ${isSaved ? "fill-current" : ""}"></i>
            <span>${isSaved ? t("bookmarked") : t("bookmark")}</span>
          </button>
          <div class="inline-flex items-center border border-[#E6E8EA] rounded h-8 px-1 bg-[#FAFAFA]" title="${t("textSize")}">
            <button type="button" id="font-dec" class="px-2 text-[12px] font-bold hover:text-[#1D4ED8]" aria-label="Decrease text size">A-</button>
            <span class="w-px h-3.5 bg-[#E6E8EA]"></span>
            <button type="button" id="font-inc" class="px-2 text-[12px] font-bold hover:text-[#1D4ED8]" aria-label="Increase text size">A+</button>
          </div>
        </div>
      </div>

      <!-- Headline block -->
      <header class="mt-5">
        <div class="flex flex-wrap items-center gap-2">
          ${badgeHTML(article)}
          ${article.live ? `<span class="live"><i></i>${t("live")}</span>` : ""}
        </div>
        <h1 class="serif text-[32px] sm:text-[38px] font-bold leading-[1.14] tracking-[-0.01em] text-[#0F172A] mt-2.5">
          ${artTitle(article)}
        </h1>
        <p class="article-dek mt-3">${artDeck(article)}</p>
        <div class="mt-4 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12.5px] text-[#64748B]">
          <span class="font-bold text-[#0F172A]">By ${escapeHtml(article.author || "Quasonym Research Desk")}</span>
          <span aria-hidden="true">·</span>
          <span>Independent Market &amp; Tech Explainers</span>
          <span aria-hidden="true">·</span>
          <span>${escapeHtml(article.published || "")}</span>
          <span aria-hidden="true">·</span>
          <span class="flex items-center gap-1"><i data-lucide="clock" class="w-3.5 h-3.5"></i>${article.readMin || 1} ${t("mr")}</span>
        </div>
      </header>

      <!-- Hero photograph -->
      <figure class="mt-5">
        ${imgHTML(article.image, artTitle(article))}
        <figcaption class="mt-2 text-[12px] text-[#64748B] border-l-2 border-[#CBD5E1] pl-2.5">
          ${escapeHtml(article.caption || artDeck(article))}
          <span class="text-[#94A3B8]">Photo: Unsplash</span>
        </figcaption>
      </figure>

      <!-- Two-column editorial body + rail -->
      <div class="article-shell mt-7">
        <div class="article-main">
          <div class="reading-col">
            <!-- Smart Brevity -->
            <section id="brief" class="brief-card scroll-anchor" aria-label="${escapeHtml(t("briefTitle"))}">
              <div class="flex items-center gap-2 mb-3">
                <span class="mono text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#1D4ED8] text-white tracking-wider">30S</span>
                <h2 class="brief-title font-extrabold text-[13px] sm:text-[14px] uppercase tracking-wider">${t("briefTitle")}</h2>
              </div>
              <div class="space-y-2.5 text-[15px] leading-relaxed text-[#1F2328]">
                ${briefItems.map((item, idx) => `
                  <p><strong class="brief-lead">${escapeHtml(briefLeads[idx] || briefLeads[briefLeads.length - 1])}</strong> ${escapeHtml(item)}</p>
                `).join("")}
              </div>
            </section>

            ${article.youtubeEmbedId ? `
              <section id="video" class="mt-6 scroll-anchor" aria-label="${escapeHtml(t("videoExplainer"))}">
                <div class="video-embed">
                  <iframe
                    src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(article.youtubeEmbedId)}"
                    title="${escapeHtml(artTitle(article))}"
                    loading="lazy"
                    allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                    referrerpolicy="strict-origin-when-cross-origin"
                    allowfullscreen></iframe>
                </div>
                <div class="mt-2 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#545658]">
                  <span class="flex items-center gap-1.5 font-semibold">
                    <i data-lucide="youtube" class="w-4 h-4 text-[#EF4444]"></i>
                    ${escapeHtml(t("videoExplainer"))} · YouTube
                  </span>
                  <a href="https://www.youtube.com/watch?v=${encodeURIComponent(article.youtubeEmbedId)}" target="_blank" rel="noopener noreferrer" class="text-[#1D4ED8] hover:underline font-semibold flex items-center gap-1">
                    ${escapeHtml(t("openOnYouTube"))}
                    <i data-lucide="arrow-up-right" class="w-3.5 h-3.5"></i>
                  </a>
                </div>
              </section>
            ` : ""}

            <!-- Article body (mid-article ad is inserted after the 5th paragraph) -->
            <div id="story" class="article-body mt-6 scroll-anchor">
              ${bodyBlocks}
              <div class="article-end" aria-hidden="true">■</div>
            </div>
          </div>

          ${continueReadingHTML(related)}

          <!-- Reader discussion -->
          <section id="comments" class="mt-9 pt-6 border-t border-[#CBD5E1] scroll-anchor" aria-label="${escapeHtml(t("commentsTitle"))}">
            <div class="comments-head">
              <h3 class="serif text-[21px] font-bold text-[#141414] flex items-center gap-2">
                <i data-lucide="message-square" class="w-5 h-5 text-[#1D4ED8]"></i>
                <span>${t("commentsTitle")} (<span id="comments-count">${getCommentCount(article.id)}</span>)</span>
              </h3>
              ${likeButtonHTML(article.id, "h-8 px-3 rounded-full border border-[#E6E8EA] text-[12px]")}
            </div>

            <form id="comment-form" class="comment-form">
              <div class="comment-form-row">
                <div class="flex-1 min-w-0">
                  <label class="sr-only" for="comment-name">${escapeHtml(t("namePlaceholder"))}</label>
                  <input id="comment-name" type="text" maxlength="40" value="${escapeHtml(getReaderName() || authDisplayName())}" placeholder="${escapeHtml(t("namePlaceholder"))}" class="comment-name-input">
                  <label class="sr-only" for="comment-input">${escapeHtml(t("addCommentPlaceholder"))}</label>
                  <textarea id="comment-input" rows="3" required maxlength="1200" placeholder="${escapeHtml(t("addCommentPlaceholder"))}" class="comment-textarea"></textarea>
                  <div class="comment-form-foot">
                    <span id="comment-counter" class="comment-counter mono">0 / 1200</span>
                    <button type="submit" id="comment-submit" class="comment-submit" disabled>${t("postComment")}</button>
                  </div>
                </div>
              </div>
              <div id="comment-notice" class="hidden items-start gap-2 text-[12.5px] text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-md px-3 py-2 mt-2.5" role="alert"></div>
            </form>

            <div id="comments-list" class="mt-5">
              ${commentsBlockHTML(article.id)}
            </div>
          </section>
        </div>

        <!-- Sticky right rail -->
        <aside class="article-rail" aria-label="Article sidebar">
          <div class="rail-sticky">
            <div class="rail-ad" role="complementary" aria-label="Advertisement">
              <div class="rail-ad-head">${t("ad")}</div>
              <div class="rail-ad-frame">
                <div class="slot w-full h-[250px]">
                  <span>300 × 250</span>
                </div>
              </div>
            </div>

            <div id="article-sidebar-chart"></div>

            ${tableOfContentsHTML(article, headings)}
          </div>
        </aside>
      </div>
    </div>
  `;

  $("#font-dec").addEventListener("click", () => {
    articleFontSize = Math.max(15, articleFontSize - 1);
    document.documentElement.style.setProperty("--article-size", `${articleFontSize}px`);
  });
  $("#font-inc").addEventListener("click", () => {
    articleFontSize = Math.min(21, articleFontSize + 1);
    document.documentElement.style.setProperty("--article-size", `${articleFontSize}px`);
  });
  const commentInput = $("#comment-input");
  const commentSubmit = $("#comment-submit");
  const commentCounter = $("#comment-counter");
  const updateCommentState = () => {
    const len = commentInput.value.length;
    if (commentCounter) commentCounter.textContent = `${len} / 1200`;
    if (commentSubmit) commentSubmit.disabled = commentInput.value.trim().length < 2;
  };
  commentInput.addEventListener("input", updateCommentState);
  commentInput.addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && commentSubmit && !commentSubmit.disabled) {
      e.preventDefault();
      $("#comment-form").requestSubmit();
    }
  });
  updateCommentState();

  $("#comment-form").addEventListener("submit", async e => {
    e.preventDefault();
    const nameEl = $("#comment-name");
    const input = $("#comment-input");
    const result = await addComment(article.id, { name: nameEl ? nameEl.value : "", text: input.value });
    if (!result.ok) {
      showCommentNotice(t("commentBlocked"));
      return;
    }
    if (nameEl) setReaderName(nameEl.value.trim());
    input.value = "";
    hideCommentNotice();
    updateCommentState();
    refreshComments(article.id);
    showToast(t("commentPosted"));
  });
  $("#share-native-btn").addEventListener("click", () => {
    const url = window.location.href;
    if (navigator.share) {
      navigator.share({ title: artTitle(article), url }).catch(() => {});
      return;
    }
    if (navigator.clipboard) {
      navigator.clipboard.writeText(url).then(() => showToast(t("copied"))).catch(() => showToast(t("copied")));
    } else {
      showToast(t("copied"));
    }
  });

  articleChartController = mountCandlestickTerminal($("#article-sidebar-chart"), {
    initialAsset: article.primaryCat === "markets" ? "XAUUSD" : "SPX",
    initialTf: "1D",
    mode: "compact",
    t,
    onOpenFull: assetId => navigate(`/markets/${assetId}`)
  });
}

/* ---------- VIEW 3: Dedicated Markets & Candlestick Terminal ---------- */
function renderMarketsView(root, initialAsset = "SPX") {
  const validAsset = ASSETS.some(a => a.id === initialAsset) ? initialAsset : "SPX";
  const marketStories = ARTICLES.filter(a => artCats(a).includes("markets") || artCats(a).includes("finance")).slice(0, 4);

  const watchlistRows = ASSETS.map(asset => {
    const { summary } = getOHLCV(asset.id, "1D");
    const isUp = summary.changePct >= 0;
    const fmt = v => Number(v).toLocaleString("en-US", {
      minimumFractionDigits: asset.decimals,
      maximumFractionDigits: asset.decimals
    });
    return `
      <tr class="border-b border-[#E6E8EA] hover:bg-[#F8FAFC] transition-colors">
        <td class="py-3 px-2.5 sm:px-4">
          <div class="font-bold text-[#141414]">${asset.name}</div>
          <div class="mono text-[11px] text-[#545658]">${asset.symbol} · ${asset.category}</div>
        </td>
        <td class="py-3 px-2.5 sm:px-4 mono font-bold text-[#141414]">${fmt(summary.last)}</td>
        <td class="py-3 px-2.5 sm:px-4">
          <span class="pill ${isUp ? "up" : "dn"}">${isUp ? "+" : ""}${summary.changePct.toFixed(2)}%</span>
        </td>
        <td class="py-3 px-2.5 sm:px-4 mono text-[#545658] hidden sm:table-cell">${fmt(summary.periodHigh)}</td>
        <td class="py-3 px-2.5 sm:px-4 mono text-[#545658] hidden sm:table-cell">${fmt(summary.periodLow)}</td>
        <td class="py-3 px-2.5 sm:px-4 text-right">
          <button type="button" data-select-asset="${asset.id}" class="px-2.5 sm:px-3 py-1 rounded border border-[#E6E8EA] hover:border-[#141414] bg-white text-[12px] font-semibold">
            ${t("openChart")}
          </button>
        </td>
      </tr>
    `;
  }).join("");

  root.innerHTML = `
    <div class="py-6 space-y-6">
      <div class="flex flex-wrap items-end justify-between gap-4 border-b-2 border-[#141414] pb-3">
        <div>
          <h1 class="serif text-[30px] sm:text-[36px] font-bold text-[#141414] leading-tight">${t("marketTitle")}</h1>
          <p class="text-[14px] text-[#545658] mt-1">${t("marketSubtitle")}</p>
        </div>
        <button type="button" id="markets-back" class="inline-flex items-center gap-1.5 text-[13px] font-semibold px-3 py-1.5 rounded border border-[#E6E8EA] hover:bg-[#F6F6F6]">
          <i data-lucide="arrow-left" class="w-4 h-4"></i> ${t("backHome")}
        </button>
      </div>

      <!-- Full Candlestick Terminal + Global Sessions Clock -->
      <div class="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div class="xl:col-span-8 min-w-0" id="full-market-chart"></div>
        <div class="xl:col-span-4 space-y-6">
          ${sessionsClockHTML()}
        </div>
      </div>

      <!-- Watchlist Table -->
      <section class="border border-[#E6E8EA] rounded-lg overflow-hidden bg-white">
        <div class="px-4 py-3 bg-[#FAFAFA] border-b border-[#E6E8EA] flex items-center justify-between">
          <h2 class="font-bold text-[15px] text-[#141414] flex items-center gap-2">
            <i data-lucide="trending-up" class="w-4 h-4 text-[#1D4ED8]"></i>
            ${t("watchlist")}
          </h2>
          <span class="mono text-[11px] text-[#545658]">${t("sample")}</span>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-left border-collapse text-[13px]">
            <thead>
              <tr class="border-b border-[#E6E8EA] text-[11px] uppercase tracking-wider text-[#545658] bg-[#F8FAFC]">
                <th class="py-2.5 px-4">${t("asset")}</th>
                <th class="py-2.5 px-4">${t("lastPrice")}</th>
                <th class="py-2.5 px-4">${t("change")}</th>
                <th class="py-2.5 px-4 hidden sm:table-cell">${t("high24")}</th>
                <th class="py-2.5 px-4 hidden sm:table-cell">${t("low24")}</th>
                <th class="py-2.5 px-4 text-right"></th>
              </tr>
            </thead>
            <tbody>${watchlistRows}</tbody>
          </table>
        </div>
      </section>

      ${leaderboardAdHTML()}

      <section>
        <h2 class="serif text-[24px] font-bold text-[#141414] mb-4 border-t-2 border-[#141414] pt-2.5">${t("secs")[1]}</h2>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          ${marketStories.map(a => storyCardHTML(a, true)).join("")}
        </div>
      </section>
    </div>
  `;

  $("#markets-back").addEventListener("click", () => navigate("/"));

  marketsChartController = mountCandlestickTerminal($("#full-market-chart"), {
    initialAsset: validAsset,
    initialTf: "1D",
    mode: "full",
    t
  });
  startSessionClock();

  root.querySelectorAll("[data-select-asset]").forEach(btn => {
    btn.addEventListener("click", () => {
      marketsChartController.setAsset(btn.dataset.selectAsset);
      focusChartMount($("#full-market-chart"));
    });
  });
}

/* ---------- Category hub modules (each desk gets its own experience) ---------- */
const MARKET_SESSIONS = [
  { city: "New York", zone: "America/New_York", open: 9.5, close: 16 },
  { city: "London", zone: "Europe/London", open: 8, close: 16.5 },
  { city: "Tokyo", zone: "Asia/Tokyo", open: 9, close: 15 },
  { city: "Phnom Penh · UTC+7", zone: "Asia/Phnom_Penh", open: 9, close: 17 }
];

const AI_MATRIX_ROWS = [
  ["General chat assistant", "Drafting, summarizing, everyday Q&A", "Long (100k+ tokens)", "Free tier may review chats", "Free / ~$20 mo"],
  ["Enterprise API model", "Products, agents, batch jobs", "Very long", "Zero-retention add-ons", "Usage-based"],
  ["Open-weights model", "Self-hosting and fine-tuning", "Medium–long", "You own the deployment", "GPU cost"],
  ["Coding assistant", "IDE completions, refactors", "Repo-aware", "Admin controls", "$10–40 / seat"],
  ["Writing editor", "Tone, structure, translation", "Medium", "Training opt-out", "Free / ~$15 mo"]
];

const HUB_KICKER = {
  ai: "AI & Technology Desk",
  markets: "Markets & Trading Desk",
  business: "Business Desk",
  finance: "Finance Desk",
  science: "Science Desk",
  trending: "Trending Desk"
};

const HUB_META = {
  ai: {
    dek: "Models, tooling and the engineering behind them - what actually works, what is hype, and how to check a claim before you buy it.",
    focus: ["Model selection", "Data privacy", "Practical workflows"]
  },
  markets: {
    dek: "Rates, currencies, commodities and crypto, explained with the chart open. Prices here are simulated for education, not live advice.",
    focus: ["Price action", "Macro drivers", "Risk"]
  },
  business: {
    dek: "How companies make money, grow and fail - business models, margins, distribution and the founders who test them.",
    focus: ["Unit economics", "Strategy", "Distribution"]
  },
  finance: {
    dek: "Personal and global finance without the jargon: interest rates, inflation, credit, saving and compounding.",
    focus: ["Borrowing", "Inflation", "Saving"]
  },
  science: {
    dek: "Research explained together with its limits - the methodology, the finding, and what it means (or does not mean) in practice.",
    focus: ["Methodology", "Evidence", "Impact"]
  },
  trending: {
    dek: "What readers are opening and discussing right now, ranked by real engagement in this edition.",
    focus: ["Most read", "Most discussed"]
  }
};

function hubStatsHTML(list) {
  const totalRead = list.reduce((n, a) => n + (a.readMin || 1), 0);
  const newest = list.reduce((max, a) => Math.max(max, Date.parse(a.publishedAt || 0) || 0), 0);
  const days = newest ? Math.max(0, Math.round((Date.now() - newest) / 86400000)) : null;
  const updated = days === null ? "" : days <= 0 ? "updated today" : `updated ${days}d ago`;
  return `${list.length} explainers · ${totalRead} min reading · ${updated}`;
}

/* One extra reference module per desk, so no two category pages feel the same. */
function deskExtraHTML(catKey) {
  const cards = {
    ai: {
      icon: "terminal",
      title: "Prompt patterns that hold up",
      intro: "Four structures that survive contact with real documents.",
      rows: [
        ["Role + task", "Explain this filing to a non-specialist", "State the audience and the output format"],
        ["Few-shot", "Match the tone of these three paragraphs", "Examples must be your own writing"],
        ["Constraints", "Summarize in 120 words, no jargon", "Ask for what to leave out"],
        ["Verification", "List each claim with its source page", "Never skip this on numbers"]
      ],
      head: ["Pattern", "Use it for", "Watch out"]
    },
    business: {
      icon: "bar-chart-3",
      title: "Metrics that decide the story",
      intro: "The five numbers behind almost every business explainer.",
      rows: [
        ["CAC", "Cost to win one customer", "Marketing + sales ÷ new customers"],
        ["LTV", "Margin per customer over time", "ARPU × gross margin ÷ churn"],
        ["Payback", "Months to recover CAC", "CAC ÷ monthly gross profit"],
        ["NDR", "Expansion from existing base", "Revenue this year ÷ last year"],
        ["Gross margin", "Room to fund growth", "(Revenue − COGS) ÷ revenue"]
      ],
      head: ["Metric", "What it tells you", "How it is built"]
    },
    finance: {
      icon: "wallet",
      title: "The vocabulary of borrowing",
      intro: "Four distinctions that change what a loan really costs.",
      rows: [
        ["APR vs APY", "APR ignores compounding; APY includes it", "Compare loans on APR, savings on APY"],
        ["Nominal vs real", "Real subtracts inflation", "A 5% raise in a 4% inflation year is ~1%"],
        ["Principal", "The amount still owed", "Payments split between interest and principal"],
        ["Amortization", "Early payments are mostly interest", "Extra principal early saves the most"]
      ],
      head: ["Term", "Meaning", "Why it matters"]
    },
    science: {
      icon: "flask-conical",
      title: "How to read a study in five questions",
      intro: "A checklist before you trust a headline.",
      items: [
        "Was it peer reviewed, or only a preprint?",
        "How large was the sample, and who was left out?",
        "Was there a control group or a comparison?",
        "How big is the effect, not just the p-value?",
        "Has anyone independently replicated it?"
      ]
    },
    trending: {
      icon: "flame",
      title: "Most engaged in this edition",
      intro: "Ranked by hearts and discussion, not by publication order.",
      items: [...ARTICLES]
        .sort((a, b) => engagementScore(b.id) - engagementScore(a.id))
        .slice(0, 5)
        .map(a => `${artTitle(a)} · ${getLikeState(a.id).count} ♥ · ${getCommentCount(a.id)} comments`)
    }
  };

  const card = cards[catKey];
  if (!card) return "";

  const table = card.rows ? `
    <div class="overflow-x-auto">
      <table class="desk-table">
        <thead><tr>${card.head.map(h => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>
        <tbody>
          ${card.rows.map(r => `<tr>${r.map((c, i) => `<td class="${i === 0 ? "font-semibold text-[#0F172A]" : ""}">${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}
        </tbody>
      </table>
    </div>` : `
    <ol class="desk-list">
      ${(card.items || []).map(item => `<li>${escapeHtml(item)}</li>`).join("")}
    </ol>`;

  return `
    <section class="desk-card mb-6" aria-label="${escapeHtml(card.title)}">
      <div class="desk-card-head">
        <h2 class="font-bold text-[15px] flex items-center gap-2">
          <i data-lucide="${card.icon}" class="w-4 h-4 text-[#1D4ED8]"></i>${escapeHtml(card.title)}
        </h2>
        <span class="text-[11px] text-[#64748B]">${escapeHtml(card.intro)}</span>
      </div>
      ${table}
    </section>
  `;
}

function zoneClock(zone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short"
  }).formatToParts(new Date());
  const get = k => (parts.find(p => p.type === k) || {}).value || "";
  const hh = Number(get("hour")) % 24;
  const mm = Number(get("minute"));
  return {
    hours: hh + mm / 60,
    label: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`,
    weekday: get("weekday")
  };
}

function updateSessions() {
  if (document.hidden) return;
  MARKET_SESSIONS.forEach((s, i) => {
    const cell = document.querySelector(`[data-session="${i}"]`);
    if (!cell) return;
    const { hours, label, weekday } = zoneClock(s.zone);
    const isWeekday = weekday !== "Sat" && weekday !== "Sun";
    const open = isWeekday && hours >= s.open && hours < s.close;
    const timeEl = cell.querySelector("[data-session-time]");
    const statusEl = cell.querySelector("[data-session-status]");
    const dotEl = cell.querySelector("[data-session-dot]");
    if (timeEl) timeEl.textContent = label;
    if (statusEl) {
      statusEl.textContent = open ? "Open" : "Closed";
      statusEl.className = open ? "session-status is-open" : "session-status";
    }
    if (dotEl) dotEl.className = open ? "session-dot is-open" : "session-dot";
  });
}

function startSessionClock() {
  clearInterval(sessionTimer);
  updateSessions();
  sessionTimer = setInterval(updateSessions, 1000);
}

function sessionsClockHTML() {
  return `
    <section class="border border-[#E6E8EA] rounded-lg bg-white overflow-hidden" aria-label="Global market sessions">
      <div class="px-4 py-2.5 border-b border-[#E6E8EA] bg-[#FAFAFA] flex items-center justify-between">
        <h2 class="font-bold text-[14px] flex items-center gap-2">
          <i data-lucide="clock" class="w-4 h-4 text-[#1D4ED8]"></i>Global Market Sessions
        </h2>
        <span class="mono text-[10px] text-[#545658] uppercase tracking-wider">local time</span>
      </div>
      <div class="grid grid-cols-2">
        ${MARKET_SESSIONS.map((s, i) => `
          <div class="p-3 border-b border-r border-[#E6E8EA] odd:border-r" data-session="${i}">
            <div class="flex items-center justify-between gap-2">
              <span class="text-[11px] font-bold uppercase tracking-wide text-[#475569] truncate">${s.city}</span>
              <span data-session-dot class="session-dot" aria-hidden="true"></span>
            </div>
            <div class="mono text-[16px] font-semibold text-[#0F172A] mt-1" data-session-time>--:--</div>
            <div data-session-status class="session-status">--</div>
          </div>
        `).join("")}
      </div>
    </section>
  `;
}

function marketMoversHTML() {
  return `
    <section class="border border-[#E6E8EA] rounded-lg overflow-hidden bg-white" aria-label="Market movers">
      <div class="px-4 py-2.5 border-b border-[#E6E8EA] bg-[#FAFAFA] flex items-center justify-between">
        <h2 class="font-bold text-[14px] flex items-center gap-2">
          <i data-lucide="activity" class="w-4 h-4 text-[#1D4ED8]"></i>Market Movers
        </h2>
        <span class="mono text-[10px] text-[#545658]">${t("sample")}</span>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-left text-[12.5px]">
          <thead>
            <tr class="text-[10px] uppercase tracking-wider text-[#64748B] border-b border-[#E6E8EA]">
              <th class="py-2 px-3">Asset</th>
              <th class="py-2 px-3 text-right">Last</th>
              <th class="py-2 px-3 text-right">Change</th>
            </tr>
          </thead>
          <tbody>
            ${ASSETS.map(asset => {
              const { summary } = getOHLCV(asset.id, "1D");
              const up = summary.changePct >= 0;
              const fmt = v => Number(v).toLocaleString("en-US", {
                minimumFractionDigits: asset.decimals, maximumFractionDigits: asset.decimals
              });
              return `
                <tr class="border-b border-[#F1F5F9] hover:bg-[#F8FAFC]">
                  <td class="py-2 px-3">
                    <a href="#/markets/${asset.id}" class="font-semibold hover:underline">${asset.name}</a>
                    <div class="mono text-[10px] text-[#64748B]">${asset.symbol}</div>
                  </td>
                  <td class="py-2 px-3 text-right mono font-semibold">${fmt(summary.last)}</td>
                  <td class="py-2 px-3 text-right"><span class="pill ${up ? "up" : "dn"}">${up ? "▲" : "▼"}${Math.abs(summary.changePct).toFixed(2)}%</span></td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function aiMatrixHTML() {
  return `
    <section class="mb-6 border border-[#E6E8EA] rounded-lg overflow-hidden bg-white" aria-label="AI model and tool capabilities matrix">
      <div class="px-4 py-3 border-b border-[#E6E8EA] bg-[#FAFAFA] flex flex-wrap items-center justify-between gap-2">
        <h2 class="font-bold text-[15px] flex items-center gap-2">
          <i data-lucide="grid-3x3" class="w-4 h-4 text-[#1D4ED8]"></i>AI Model &amp; Tool Capabilities Matrix
        </h2>
        <span class="text-[10.5px] text-[#64748B]">Illustrative - verify with each vendor</span>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-left text-[12.5px] min-w-[680px]">
          <thead>
            <tr class="text-[10px] uppercase tracking-wider text-[#64748B] bg-[#F8FAFC] border-b border-[#E6E8EA]">
              <th class="py-2.5 px-4">Tool type</th>
              <th class="py-2.5 px-4">Best for</th>
              <th class="py-2.5 px-4">Context</th>
              <th class="py-2.5 px-4">Privacy default</th>
              <th class="py-2.5 px-4">Price tier</th>
            </tr>
          </thead>
          <tbody>
            ${AI_MATRIX_ROWS.map(r => `
              <tr class="border-b border-[#F1F5F9] hover:bg-[#F8FAFC]">
                ${r.map((cell, i) => `<td class="py-2.5 px-4 ${i === 0 ? "font-semibold text-[#0F172A]" : "text-[#334155]"}">${escapeHtml(cell)}</td>`).join("")}
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      <p class="px-4 py-2.5 text-[11px] text-[#64748B] border-t border-[#E6E8EA]">Context windows, retention policies and prices change frequently - always check the current documentation before choosing a tool.</p>
    </section>
  `;
}

function borrowingCalculatorHTML() {
  return `
    <section class="border border-[#E6E8EA] rounded-lg p-4 bg-white" aria-label="Borrowing and yield calculator">
      <h2 class="font-bold text-[15px] flex items-center gap-2 pb-2 border-b border-[#E6E8EA]">
        <i data-lucide="calculator" class="w-4 h-4 text-[#1D4ED8]"></i>Borrowing &amp; Yield Calculator
      </h2>
      <div class="mt-3 grid grid-cols-2 gap-2.5 text-[12px]">
        <label class="block">
          <span class="font-semibold text-[#475569]">Loan amount</span>
          <input id="calc-amount" type="number" min="0" step="1000" value="250000" class="mt-1 w-full border border-[#E2E8F0] rounded px-2 h-8 outline-none focus:border-[#1D4ED8]">
        </label>
        <label class="block">
          <span class="font-semibold text-[#475569]">Annual rate %</span>
          <input id="calc-rate" type="number" min="0" step="0.1" value="6.5" class="mt-1 w-full border border-[#E2E8F0] rounded px-2 h-8 outline-none focus:border-[#1D4ED8]">
        </label>
        <label class="block">
          <span class="font-semibold text-[#475569]">Years</span>
          <input id="calc-years" type="number" min="1" max="50" value="30" class="mt-1 w-full border border-[#E2E8F0] rounded px-2 h-8 outline-none focus:border-[#1D4ED8]">
        </label>
        <label class="block">
          <span class="font-semibold text-[#475569]">Monthly saving</span>
          <input id="calc-save" type="number" min="0" step="50" value="250" class="mt-1 w-full border border-[#E2E8F0] rounded px-2 h-8 outline-none focus:border-[#1D4ED8]">
        </label>
      </div>
      <div id="calc-out" class="mt-3 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] p-3 text-[12.5px] space-y-1.5"></div>
      <p class="mt-2 text-[10.5px] text-[#64748B]">Educational estimate only. Excludes fees, insurance and taxes.</p>
    </section>
  `;
}

function updateCalculator() {
  if (!$("#calc-amount")) return;
  const amount = Math.max(0, Number($("#calc-amount").value) || 0);
  const rate = Math.max(0, Number($("#calc-rate").value) || 0);
  const years = Math.max(1, Math.min(50, Number($("#calc-years").value) || 1));
  const save = Math.max(0, Number($("#calc-save").value) || 0);
  const n = Math.round(years * 12);
  const r = rate / 100 / 12;
  const payment = r > 0 ? (amount * r) / (1 - Math.pow(1 + r, -n)) : amount / Math.max(1, n);
  const total = payment * n;
  const interest = Math.max(0, total - amount);
  const growth = r > 0 ? save * ((Math.pow(1 + r, n) - 1) / r) : save * n;
  const fmt = v => "$" + Math.round(v).toLocaleString("en-US");
  $("#calc-out").innerHTML = `
    <div class="flex justify-between gap-2"><span class="text-[#475569]">Monthly payment</span><strong class="mono">${fmt(payment)}</strong></div>
    <div class="flex justify-between gap-2"><span class="text-[#475569]">Total interest</span><strong class="mono text-[#B91C1C]">${fmt(interest)}</strong></div>
    <div class="flex justify-between gap-2"><span class="text-[#475569]">Savings after ${years} yrs</span><strong class="mono text-[#047857]">${fmt(growth)}</strong></div>
  `;
}

function bindCalculator() {
  if (!$("#calc-amount")) return;
  ["#calc-amount", "#calc-rate", "#calc-years", "#calc-save"].forEach(sel => {
    $(sel).addEventListener("input", updateCalculator);
  });
  updateCalculator();
}

function scienceResearchHTML(list) {
  const items = list.slice(0, 3);
  if (!items.length) return "";
  return `
    <section class="mb-6" aria-label="Research breakdowns">
      <div class="border-b-2 border-[#141414] pb-2 mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 class="serif text-[24px] font-bold">Research Briefs</h2>
        <span class="text-[11px] uppercase tracking-wider text-[#64748B]">Methodology · Key Finding · Practical Impact</span>
      </div>
      <div class="space-y-4">
        ${items.map(a => {
          const tk = artTakeaways(a);
          const r = a.research || {};
          const cells = [
            { label: "Methodology", text: r.methodology || tk[0] || artDeck(a), cls: "border-[#1D4ED8]" },
            { label: "Key Finding", text: r.finding || tk[1] || artDeck(a), cls: "border-[#10B981]" },
            { label: "Practical Impact", text: r.impact || tk[2] || artDeck(a), cls: "border-[#F59E0B]" }
          ];
          return `
            <article class="border border-[#E6E8EA] rounded-lg p-4 bg-white">
              <div class="flex flex-wrap items-center gap-2 mb-1">
                ${badgeHTML(a, false)}
                <span class="text-[10px] uppercase tracking-wide font-semibold text-[#64748B]">${a.readMin || 1} ${t("mr")}</span>
              </div>
              <a href="#/article/${a.id}" class="serif text-[18px] font-bold leading-snug hover:underline">${artTitle(a)}</a>
              <div class="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                ${cells.map(c => `
                  <div class="border-l-4 ${c.cls} bg-[#F8FAFC] rounded-r-md p-3">
                    <div class="text-[10px] font-bold uppercase tracking-wider text-[#475569] mb-1">${c.label}</div>
                    <p class="text-[12.5px] leading-relaxed text-[#334155]">${escapeHtml(c.text)}</p>
                  </div>
                `).join("")}
              </div>
            </article>
          `;
        }).join("")}
      </div>
    </section>
  `;
}

/* ---------- VIEW 4: Category Hub (bespoke per desk) ---------- */
function renderCategoryView(root, catKey) {
  const matching = ARTICLES.filter(a => artCats(a).includes(catKey) || a.primaryCat === catKey);
  const featured = matching[0];
  const rest = matching.slice(1);
  const isMarkets = catKey === "markets";
  const isAI = catKey === "ai";
  const isMoney = catKey === "finance" || catKey === "business";
  const isScience = catKey === "science";

  root.innerHTML = `
    <div class="py-6">
      <div class="flex flex-wrap items-center justify-between gap-3 border-b-2 border-[#141414] pb-3 mb-4">
        <div>
          <div class="text-[12px] font-bold uppercase tracking-wider text-[#1D4ED8]">${HUB_KICKER[catKey] || "Quasonym Research Desk"}</div>
          <h1 class="serif text-[32px] sm:text-[38px] font-bold text-[#141414]">${catLabel(catKey)}</h1>
        </div>
        <a href="#/" class="inline-flex items-center gap-1.5 text-[13px] font-semibold px-3 py-1.5 rounded border border-[#E6E8EA] hover:bg-[#F6F6F6]">
          <i data-lucide="arrow-left" class="w-4 h-4"></i> ${t("backHome")}
        </a>
      </div>

      <div class="hub-intro">
        <p class="hub-dek">${escapeHtml(HUB_META[catKey]?.dek || "")}</p>
        <div class="hub-meta-row">
          ${(HUB_META[catKey]?.focus || []).map(f => `<span class="hub-chip">${escapeHtml(f)}</span>`).join("")}
          <span class="hub-stats mono">${hubStatsHTML(matching)}</span>
        </div>
      </div>

      ${isMarkets ? `
        <div class="grid grid-cols-1 xl:grid-cols-12 gap-6 mb-6 items-start">
          <div class="xl:col-span-8 min-w-0" id="full-market-chart"></div>
          <div class="xl:col-span-4 space-y-6">
            ${sessionsClockHTML()}
            ${marketMoversHTML()}
          </div>
        </div>
      ` : ""}

      ${isAI ? aiMatrixHTML() : ""}
      ${isScience ? scienceResearchHTML(matching) : ""}

      ${!featured ? `<p class="text-[#545658] py-12 text-center">${t("categoryEmpty")}</p>` : `
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-6 mb-6">
          <div class="lg:col-span-8 min-w-0">
            <a href="#/article/${featured.id}" class="block lead-card">
              ${imgHTML(featured.image, artTitle(featured))}
            </a>
            <div class="mt-3 flex flex-wrap items-center gap-2">
              ${badgeHTML(featured)}
              <span class="text-[12px] font-semibold text-[#475569]">${featured.readMin || 1} ${t("mr")}</span>
            </div>
            <a href="#/article/${featured.id}" class="block">
              <h2 class="serif hl text-[28px] sm:text-[34px] font-bold leading-tight mt-2 text-[#141414]">${artTitle(featured)}</h2>
              <p class="mt-2 text-[15px] text-[#545658]">${artDeck(featured)}</p>
            </a>
            <a href="#/article/${featured.id}" class="read-link mt-2">
              Read explainer <i data-lucide="arrow-right" class="w-3.5 h-3.5"></i>
            </a>
            <div class="mt-2.5 flex flex-wrap items-center gap-3 text-[12px] text-[#545658]">
              <span>${escapeHtml(featured.author || "Quasonym Research Desk")} · ${featured.readMin || 1} ${t("mr")}</span>
              <span class="flex items-center gap-2.5 ml-auto">
                ${likeButtonHTML(featured.id)}
                ${commentLinkHTML(featured.id)}
              </span>
            </div>
          </div>
          <div class="lg:col-span-4 space-y-6">
            ${isMoney ? borrowingCalculatorHTML() : ""}
            ${sidebarAdHTML()}
          </div>
        </div>

        ${leaderboardAdHTML()}

        ${deskExtraHTML(catKey)}

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-5 mt-6">
          ${rest.map(a => storyCardHTML(a)).join("")}
        </div>
      `}
    </div>
  `;

  if (isMarkets) {
    marketsChartController = mountCandlestickTerminal($("#full-market-chart"), {
      initialAsset: "SPX",
      initialTf: "1D",
      mode: "full",
      t
    });
    startSessionClock();
  }
  if (isMoney) bindCalculator();
}

/* ---------- VIEW 5: Search Results ---------- */
function searchText(article) {
  return [
    artTitle(article),
    artDeck(article),
    ...artCats(article).map(catLabel),
    ...artTakeaways(article),
    ...artBody(article).filter(b => typeof b === "string")
  ].join(" ").toLowerCase();
}

function renderSearchView(root, query) {
  const q = query.trim().toLowerCase();
  const matches = q ? ARTICLES.filter(a => searchText(a).includes(q)) : ARTICLES;

  root.innerHTML = `
    <div class="py-6">
      <div class="flex flex-wrap items-center justify-between gap-3 border-b-2 border-[#141414] pb-3 mb-6">
        <h1 class="serif text-[26px] sm:text-[32px] font-bold text-[#141414]">
          ${t("searchResults")} “${escapeHtml(query)}” (${matches.length})
        </h1>
        <a href="#/" class="inline-flex items-center gap-1.5 text-[13px] font-semibold px-3 py-1.5 rounded border border-[#E6E8EA] hover:bg-[#F6F6F6]">
          <i data-lucide="arrow-left" class="w-4 h-4"></i> ${t("backHome")}
        </a>
      </div>

      ${matches.length === 0
        ? `<div class="py-12 text-center text-[#545658] bg-[#F6F6F6] rounded-lg border border-[#E6E8EA]">${t("noResults")}</div>`
        : `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-5">${matches.map(a => storyCardHTML(a)).join("")}</div>`
      }
    </div>
  `;
}

/* ---------- Main Render Orchestrator ---------- */
function renderRoute() {
  destroyAllCharts();
  clearInterval(sessionTimer);
  sessionTimer = 0;
  homeChartController = null;
  articleChartController = null;
  marketsChartController = null;
  const route = parseRoute();
  const activeNav =
    route.view === "markets" ? "markets" :
    route.view === "category" ? route.cat :
    route.view === "home" ? "home" : "";

  renderChrome(activeNav);

  const root = $("#app-view");
  if (route.view === "article") {
    renderArticleView(root, route.id);
  } else if (route.view === "markets") {
    renderMarketsView(root, route.asset);
  } else if (route.view === "category") {
    renderCategoryView(root, route.cat);
  } else if (route.view === "search") {
    renderSearchView(root, route.query);
  } else {
    renderHomeView(root);
  }

  if (route.view === "article") {
    updateDocumentMeta(ARTICLES.find(a => a.id === route.id) || ARTICLES[0]);
  } else {
    updateDocumentMeta(null);
  }

  if (window.lucide) {
    window.lucide.createIcons();
  }

  const prog = $("#read-progress");
  if (prog) {
    prog.style.width = "0%";
    prog.style.opacity = "0";
  }

  // Opening a story glides to the top; other route changes jump instantly.
  window.scrollTo({ top: 0, behavior: route.view === "article" && !prefersReducedMotion() ? "smooth" : "instant" });
  if (!scrollRaf) scrollRaf = requestAnimationFrame(updateScrollUI);

  if (pendingCommentTarget) {
    const target = pendingCommentTarget;
    pendingCommentTarget = null;
    if (route.view === "article" && route.id === target) {
      scrollToComments();
    }
  }
}

/* ---------- rAF-throttled scroll progress + sticky header state ---------- */
let scrollRaf = 0;
function updateScrollUI() {
  scrollRaf = 0;
  const y = window.scrollY || window.pageYOffset || 0;
  const header = $("#site-header");
  if (header) header.classList.toggle("scrolled", y > 8);
  const backToTop = $("#back-to-top");
  if (backToTop) backToTop.hidden = y < 600;
  const prog = $("#read-progress");
  if (!prog) return;
  const route = parseRoute();
  if (route.view !== "article") {
    prog.style.width = "0%";
    prog.style.opacity = "0";
    return;
  }
  prog.style.opacity = "1";
  const docH = document.documentElement.scrollHeight - window.innerHeight;
  const pct = docH > 0 ? Math.min(100, Math.max(0, (y / docH) * 100)) : 0;
  prog.style.width = `${pct.toFixed(1)}%`;
}

window.addEventListener("scroll", () => {
  if (!scrollRaf) scrollRaf = requestAnimationFrame(updateScrollUI);
}, { passive: true });

window.addEventListener("resize", () => {
  if (!scrollRaf) scrollRaf = requestAnimationFrame(updateScrollUI);
}, { passive: true });

/* ---------- Modal Helpers (focus moves in, is trapped, and returns) ---------- */
let lastFocusedElement = null;

function openModal(title, html) {
  lastFocusedElement = document.activeElement;
  $("#modal-title").textContent = title;
  $("#modal-body").innerHTML = html;
  $("#modal-root").hidden = false;
  if (window.lucide) window.lucide.createIcons({ root: $("#modal-root") });
  const closeBtn = $("#modal-close");
  if (closeBtn) setTimeout(() => closeBtn.focus({ preventScroll: true }), 0);
}

function closeModal() {
  const root = $("#modal-root");
  if (!root || root.hidden) return;
  const dialog = root.firstElementChild;
  if (dialog) dialog.style.maxWidth = "";
  root.hidden = true;
  if (lastFocusedElement && typeof lastFocusedElement.focus === "function") {
    lastFocusedElement.focus({ preventScroll: true });
  }
  lastFocusedElement = null;
}

const LEGAL_VIEWS = {
  terms: { title: "legalTerms", body: "legalTermsBody" },
  privacy: { title: "legalPrivacy", body: "legalPrivacyBody" },
  cookies: { title: "legalCookie", body: "legalCookieBody" }
};

function openLegalModal(type) {
  const view = LEGAL_VIEWS[type] || LEGAL_VIEWS.terms;
  const raw = t(view.body);
  const paras = Array.isArray(raw) ? raw : [raw];
  openModal(t(view.title), `
    <div class="space-y-3 leading-relaxed max-h-[62vh] overflow-y-auto pr-1 text-[#334155]">
      ${paras.map(p => `<p>${escapeHtml(p)}</p>`).join("")}
    </div>
    <p class="mt-4 pt-3 border-t border-[#E6E8EA] text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
      ${escapeHtml(t("legalUpdated"))}
    </p>
  `);
}

/* ---------- Creator Desk: client-side Quick Publish ---------- */
const CATEGORY_IMAGES = {
  ai: "https://images.unsplash.com/photo-1498050108023-c5249f4df085?auto=format&fit=crop&w=1000&q=80",
  markets: "https://images.unsplash.com/photo-1611974789855-9c2a0a7236a3?auto=format&fit=crop&w=1000&q=80",
  business: "https://images.unsplash.com/photo-1460925895917-afdab827c52f?auto=format&fit=crop&w=1000&q=80",
  finance: "https://images.unsplash.com/photo-1579621970563-ebec7560ff3e?auto=format&fit=crop&w=1000&q=80",
  science: "https://images.unsplash.com/photo-1532187863486-abf9dbad1b69?auto=format&fit=crop&w=1000&q=80",
  trending: "https://images.unsplash.com/photo-1504711434969-e33886168f5c?auto=format&fit=crop&w=1000&q=80"
};

const CREATOR_CATS = ["ai", "markets", "business", "finance", "science", "trending"];

function extractYouTubeId(input) {
  const s = String(input || "").trim();
  if (!s) return "";
  const m = s.match(/(?:youtu\.be\/|v=|\/embed\/|\/shorts\/|\/live\/)([A-Za-z0-9_-]{11})/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{11}$/.test(s) ? s : "";
}

function splitLines(value) {
  return String(value || "")
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean);
}

function buildDraftFromCreator() {
  const title = $("#c-title").value.trim();
  if (!title) return null;
  const cat = CREATOR_CATS.includes($("#c-cat").value) ? $("#c-cat").value : "ai";
  const deck = $("#c-deck").value.trim();
  const body = splitLines($("#c-body").value);
  const takeaways = splitLines($("#c-takeaways").value);
  const youtubeEmbedId = extractYouTubeId($("#c-yt").value);
  const words = body.join(" ").split(/\s+/).filter(Boolean).length;
  const draft = {
    id: `draft-${cat}-${Date.now().toString(36)}`,
    primaryCat: cat,
    cats: [cat],
    readMin: Math.max(1, Math.round(words / 200) || Math.min(8, 2 + takeaways.length)),
    comments: 0,
    author: "Quasonym Research Desk",
    published: "Just now",
    publishedAt: new Date().toISOString(),
    image: CATEGORY_IMAGES[cat],
    caption: deck,
    title: { en: title },
    deck: { en: deck },
    takeaways,
    pullQuote: "",
    body
  };
  if (youtubeEmbedId) draft.youtubeEmbedId = youtubeEmbedId;
  return draft;
}

function renderQuickPreview() {
  const target = $("#c-preview");
  if (!target) return;
  const title = $("#c-title").value.trim() || "Your headline appears here";
  const cat = $("#c-cat").value;
  const deck = $("#c-deck").value.trim() || "A short, clear summary of the story.";
  const firstTakeaway = splitLines($("#c-takeaways").value)[0] || "";
  const yt = extractYouTubeId($("#c-yt").value);
  const badge = articleBadgeMeta({ id: "preview", primaryCat: cat });
  target.innerHTML = `
    <div class="flex flex-wrap items-center gap-1.5 mb-1.5">
      <span class="tag-badge ${badge.cls}">${escapeHtml(t(badge.key))}</span>
      <span class="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">${escapeHtml(catLabel(cat))}</span>
    </div>
    <div class="serif text-[17px] font-bold leading-snug text-[#141414]">${escapeHtml(title)}</div>
    <p class="text-[12.5px] text-[#545658] mt-1">${escapeHtml(deck)}</p>
    ${firstTakeaway ? `<p class="text-[12px] text-[#1F2328] mt-1.5"><strong class="text-[#1D4ED8]">Why it matters:</strong> ${escapeHtml(firstTakeaway)}</p>` : ""}
    ${yt ? `<div class="video-embed mt-2"><iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(yt)}" title="Video preview" loading="lazy" allowfullscreen></iframe></div>` : ""}
  `;
}

function stripRuntimeFields(a) {
  const { placement, ...rest } = a;
  return rest;
}

function downloadArticlesJson(extraDraft) {
  const list = [
    ...(extraDraft ? [extraDraft] : []),
    ...readUserArticles(),
    ...articleSource
  ].map(stripRuntimeFields);
  const blob = new Blob([JSON.stringify(list, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "articles.json";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function openCreatorDesk() {
  openModal("Creator Desk · Quick Publish", `
    <form id="creator-form" class="space-y-3 text-[13px] max-h-[68vh] overflow-y-auto pr-1">
      <div>
        <label for="c-title" class="block font-bold text-[#0F172A] mb-1">Headline</label>
        <input id="c-title" type="text" required placeholder="e.g. Why the Fed's next move matters for mortgages" class="w-full border border-[#E2E8F0] rounded px-3 h-9 outline-none focus:border-[#1D4ED8]">
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label for="c-cat" class="block font-bold text-[#0F172A] mb-1">Category</label>
          <select id="c-cat" class="w-full border border-[#E2E8F0] rounded px-2 h-9 bg-white outline-none focus:border-[#1D4ED8]">
            ${CREATOR_CATS.map(c => `<option value="${c}">${escapeHtml(catLabel(c))}</option>`).join("")}
          </select>
        </div>
        <div>
          <label for="c-yt" class="block font-bold text-[#0F172A] mb-1">YouTube link (optional)</label>
          <input id="c-yt" type="url" placeholder="https://youtu.be/..." class="w-full border border-[#E2E8F0] rounded px-3 h-9 outline-none focus:border-[#1D4ED8]">
        </div>
      </div>
      <div>
        <label for="c-deck" class="block font-bold text-[#0F172A] mb-1">Summary</label>
        <textarea id="c-deck" rows="2" placeholder="One or two sentences that frame the story." class="w-full border border-[#E2E8F0] rounded px-3 py-2 outline-none focus:border-[#1D4ED8] resize-y"></textarea>
      </div>
      <div>
        <label for="c-takeaways" class="block font-bold text-[#0F172A] mb-1">Smart Brevity takeaways <span class="font-normal text-[#64748B]">(one per line)</span></label>
        <textarea id="c-takeaways" rows="3" placeholder="What changed&#10;Why it matters&#10;What to watch" class="w-full border border-[#E2E8F0] rounded px-3 py-2 outline-none focus:border-[#1D4ED8] resize-y"></textarea>
      </div>
      <div>
        <label for="c-body" class="block font-bold text-[#0F172A] mb-1">Article body <span class="font-normal text-[#64748B]">(one paragraph per line)</span></label>
        <textarea id="c-body" rows="5" placeholder="First paragraph...&#10;Second paragraph..." class="w-full border border-[#E2E8F0] rounded px-3 py-2 outline-none focus:border-[#1D4ED8] resize-y"></textarea>
      </div>
      <div class="border-t border-[#E6E8EA] pt-3">
        <div class="text-[11px] font-bold uppercase tracking-wider text-[#64748B] mb-2">Live preview</div>
        <div id="c-preview" class="border border-[#E6E8EA] rounded-md p-3 bg-[#F8FAFC]"></div>
      </div>
      <div class="flex flex-wrap justify-end gap-2 pt-1">
        <button type="button" id="c-save" class="px-3 h-9 rounded border border-[#0F172A] bg-white text-[#0F172A] font-bold hover:bg-[#F8FAFC]">Save to browser preview</button>
        <button type="button" id="c-download" class="px-3 h-9 rounded bg-[#0F172A] text-white font-bold hover:bg-[#1E293B]">Download updated articles.json</button>
      </div>
      <p class="text-[11px] text-[#64748B] leading-relaxed">Tip: press <kbd class="mono px-1 border border-[#CBD5E1] rounded">Ctrl</kbd> + <kbd class="mono px-1 border border-[#CBD5E1] rounded">Shift</kbd> + <kbd class="mono px-1 border border-[#CBD5E1] rounded">P</kbd> anywhere to reopen this desk. Downloaded files drop straight into <code class="mono">data/articles.json</code>.</p>
    </form>
  `);

  const dialog = $("#modal-root").firstElementChild;
  if (dialog) dialog.style.maxWidth = "620px";

  ["#c-title", "#c-cat", "#c-yt", "#c-deck", "#c-takeaways", "#c-body"].forEach(sel => {
    const el = $(sel);
    if (el) {
      el.addEventListener("input", renderQuickPreview);
      el.addEventListener("change", renderQuickPreview);
    }
  });
  renderQuickPreview();

  $("#c-save").addEventListener("click", () => {
    const draft = buildDraftFromCreator();
    if (!draft) {
      $("#c-title").focus();
      return;
    }
    const list = readUserArticles();
    list.unshift(draft);
    try { localStorage.setItem(USER_ARTICLES_KEY, JSON.stringify(list)); } catch (_) {}
    applyArticleData(articleSource);
    closeModal();
    renderRoute();
    showToast("Draft saved to this browser. Open Trending or its category to preview.");
  });

  $("#c-download").addEventListener("click", () => {
    downloadArticlesJson(buildDraftFromCreator());
    showToast("articles.json downloaded. Drop it into data/ and deploy.");
  });
}

/* ---------- Mobile Drawer (360px slide-in) ---------- */
function setMobileDrawer(open) {
  const drawer = $("#mobile-drawer");
  const backdrop = $("#mobile-drawer-backdrop");
  const menuBtn = $("#mobile-menu-btn");
  if (!drawer || !backdrop) return;
  drawer.classList.toggle("open", open);
  drawer.setAttribute("aria-hidden", String(!open));
  backdrop.classList.toggle("open", open);
  backdrop.setAttribute("aria-hidden", String(!open));
  if (menuBtn) {
    menuBtn.setAttribute("aria-expanded", String(open));
    menuBtn.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    menuBtn.classList.toggle("is-open", open);
  }
  document.body.classList.toggle("drawer-open", open);
  if (open) {
    const closeBtn = $("#mobile-drawer-close");
    if (closeBtn) requestAnimationFrame(() => closeBtn.focus());
  }
}

/* ---------- Saved Reading List drawer ---------- */
function updateReadingCount() {
  const countEl = $("#reading-count");
  if (!countEl) return;
  const n = bookmarks.size;
  countEl.textContent = n;
  countEl.classList.toggle("hidden", n === 0);
}

function readingListHTML() {
  const items = ARTICLES.filter(a => bookmarks.has(a.id));
  if (!items.length) {
    return `<p class="text-[13px] text-[#64748B] leading-relaxed">No saved insights yet. Tap the bookmark icon on any story to keep it here.</p>`;
  }
  return items.map(a => `
    <div class="border border-[#E6E8EA] rounded-md p-3 bg-white">
      <a href="#/article/${a.id}" class="block group">
        <div class="flex flex-wrap items-center gap-1.5 mb-1">
          ${badgeHTML(a, false)}
          <span class="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">${catLabel(a.primaryCat)}</span>
        </div>
        <div class="serif font-bold text-[14px] leading-snug text-[#0F172A] group-hover:underline">${artTitle(a)}</div>
      </a>
      <div class="mt-2 flex items-center justify-between text-[11px] text-[#64748B]">
        <span>${a.readMin || 1} ${t("mr")}</span>
        <button type="button" data-bookmark="${a.id}" class="font-semibold text-[#1D4ED8] hover:underline">Remove</button>
      </div>
    </div>
  `).join("");
}

function readingBriefingHTML() {
  const stats = getReadStats();
  const readToday = new Set(stats.readToday);
  const mustReads = [...ARTICLES]
    .sort((a, b) => (Date.parse(b.publishedAt || 0) || 0) - (Date.parse(a.publishedAt || 0) || 0))
    .slice(0, 3);
  return `
    <div class="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
      <div class="flex items-center justify-between gap-2">
        <span class="text-[11px] font-bold text-[#0F172A] uppercase tracking-wider flex items-center gap-1.5">
          <i data-lucide="flame" class="w-3.5 h-3.5 text-[#1D4ED8]"></i>${stats.streak}-day streak
        </span>
        <span class="mono text-[10px] text-[#64748B]">${stats.readToday.length} today</span>
      </div>
      <p class="text-[11.5px] text-[#475569] mt-1">You've read ${stats.readToday.length} explainer${stats.readToday.length === 1 ? "" : "s"} today.</p>
      <div class="mt-2 h-1.5 rounded-full bg-[#E2E8F0] overflow-hidden">
        <div class="h-full bg-[#1D4ED8] transition-all" style="width:${Math.min(100, (stats.readToday.length / 3) * 100)}%"></div>
      </div>
    </div>
    <div class="mt-3 mb-4">
      <h3 class="text-[10.5px] font-bold uppercase tracking-wider text-[#64748B] mb-1.5">Today's Top 3 Must-Reads</h3>
      <ol class="space-y-1.5">
        ${mustReads.map(a => {
          const done = readToday.has(a.id);
          return `
            <li>
              <a href="#/article/${a.id}" class="flex items-start gap-2 text-[12px] leading-snug ${done ? "text-[#64748B]" : "text-[#0F172A] font-semibold"} hover:text-[#1D4ED8]">
                <span class="mt-0.5 w-4 h-4 rounded border ${done ? "bg-[#10B981] border-[#10B981] text-white" : "border-[#CBD5E1]"} grid place-items-center text-[9px] shrink-0">${done ? "✓" : ""}</span>
                <span class="${done ? "line-through" : ""}">${artTitle(a)}</span>
              </a>
            </li>`;
        }).join("")}
      </ol>
    </div>
    <div class="border-t border-[#E2E8F0] pt-3 mb-1 text-[10.5px] font-bold uppercase tracking-wider text-[#64748B]">Saved Insights</div>
  `;
}

function renderReadingList() {
  updateReadingCount();
  const briefing = $("#reading-briefing");
  if (briefing) briefing.innerHTML = readingBriefingHTML();
  const box = $("#reading-items");
  if (box) box.innerHTML = readingListHTML();
}

function setReadingDrawer(open) {
  const drawer = $("#reading-drawer");
  const backdrop = $("#reading-backdrop");
  const btn = $("#reading-list-btn");
  if (!drawer || !backdrop) return;
  drawer.classList.toggle("open", open);
  drawer.setAttribute("aria-hidden", String(!open));
  backdrop.classList.toggle("open", open);
  backdrop.setAttribute("aria-hidden", String(!open));
  if (btn) btn.setAttribute("aria-expanded", String(open));
  if (open) {
    document.body.classList.add("drawer-open");
    renderReadingList();
    setTimeout(() => { const closeBtn = $("#reading-close"); if (closeBtn) closeBtn.focus({ preventScroll: true }); }, 0);
  } else if (!($("#mobile-drawer") && $("#mobile-drawer").classList.contains("open"))) {
    document.body.classList.remove("drawer-open");
  }
}

/* ---------- Reader accounts (only when Supabase is configured) ---------- */
function authDisplayName() {
  if (!authUser) return "";
  return authUser.user_metadata?.full_name || (authUser.email ? authUser.email.split("@")[0] : "");
}

function setAuthUser(user) {
  authUser = user;
  const label = $("#auth-label");
  if (label) label.textContent = user ? authDisplayName() : t("signin");
  const nameInput = $("#comment-name");
  if (user && nameInput && !nameInput.value) nameInput.value = authDisplayName();
}

async function initAuth() {
  if (!isCloudEnabled()) return;
  const btn = $("#auth-btn");
  if (btn) btn.classList.remove("hidden");
  setAuthUser((await getSession())?.user || null);
  onAuthChange(session => setAuthUser(session?.user || null));
}

function openAuthModal() {
  if (authUser) {
    openModal("Your account", `
      <p class="mb-4 text-[13px] text-[#334155]">Signed in as <strong>${escapeHtml(authUser.email || authDisplayName())}</strong></p>
      <button type="button" id="auth-signout" class="w-full bg-[#141414] hover:bg-black text-white font-bold h-10 rounded text-sm">Sign out</button>
    `);
    $("#auth-signout").addEventListener("click", async () => {
      await signOutUser();
      closeModal();
      setAuthUser(null);
      showToast("Signed out.");
    });
    return;
  }

  openModal(t("signin"), `
    <form id="auth-form" class="space-y-3">
      <p class="text-[13px] leading-relaxed text-[#334155]">Enter your email and we'll send a one-time sign-in link. No password needed.</p>
      <input id="auth-email" type="email" required placeholder="you@example.com" class="w-full border border-[#E6E8EA] rounded px-3 h-10 text-sm text-[#141414] outline-none focus:border-[#1D4ED8]">
      <button type="submit" class="w-full bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-bold h-10 rounded text-sm">${t("signin")}</button>
      <p id="auth-status" class="text-[12px] leading-relaxed text-[#64748B]" role="status"></p>
    </form>
  `);

  $("#auth-form").addEventListener("submit", async e => {
    e.preventDefault();
    const email = $("#auth-email").value.trim();
    const status = $("#auth-status");
    if (status) status.textContent = "Sending…";
    const { error } = await signInWithEmail(email);
    if (status) {
      status.textContent = error
        ? `Could not send the link: ${error}`
        : "Check your inbox - the sign-in link expires in a few minutes.";
    }
  });
}

$("#modal-close").addEventListener("click", closeModal);
$("#modal-root").addEventListener("click", e => {
  if (e.target === $("#modal-root")) closeModal();
});

/* ---------- Global Event Listeners ---------- */
document.addEventListener("click", async e => {
  const quoteTab = e.target.closest("[data-quote-tab]");
  if (quoteTab) {
    activeQuoteRegion = quoteTab.dataset.quoteTab;
    renderQuoteRibbon();
    return;
  }

  if (e.target.closest("[data-brief-dismiss]")) {
    const strip = $("#brief-strip");
    if (strip) strip.classList.add("is-hidden");
    try { sessionStorage.setItem("qs-brief-dismissed", "1"); } catch (_) {}
    return;
  }

  const liveTerminal = e.target.closest("[data-live-terminal]");
  if (liveTerminal) {
    const mount = $("#home-chart-mount") || $("#full-market-chart");
    if (mount) focusChartMount(mount);
    else navigate("/markets");
    return;
  }

  if (e.target.closest("#reading-list-btn")) {
    setReadingDrawer(!($("#reading-drawer") && $("#reading-drawer").classList.contains("open")));
    return;
  }
  if (e.target.closest("#reading-close") || e.target.closest("#reading-backdrop")) {
    setReadingDrawer(false);
    return;
  }
  if (e.target.closest("#reading-items a") || e.target.closest("#reading-briefing a")) {
    setReadingDrawer(false);
  }

  const navBtn = e.target.closest("[data-nav]");
  if (navBtn) {
    const key = navBtn.dataset.nav;
    setMobileDrawer(false);
    if (key === "home") navigate("/");
    else if (key === "markets") navigate("/markets");
    else navigate(`/category/${key}`);
    return;
  }

  const legalLink = e.target.closest("[data-legal]");
  if (legalLink) {
    e.preventDefault();
    openLegalModal(legalLink.dataset.legal);
    return;
  }

  const cookiePrefsBtn = e.target.closest("[data-cookie-prefs]");
  if (cookiePrefsBtn) {
    showConsentBar();
    const continueBtn = $("#consent-continue");
    if (continueBtn) requestAnimationFrame(() => continueBtn.focus({ preventScroll: true }));
    return;
  }

  const creatorBtn = e.target.closest("[data-creator]");
  if (creatorBtn) {
    openCreatorDesk();
    return;
  }

  const tickerBtn = e.target.closest("[data-ticker]");
  if (tickerBtn) {
    const assetId = tickerBtn.dataset.ticker;
    const homeMount = $("#home-chart-mount");
    const fullMount = $("#full-market-chart");
    if (homeMount && homeChartController) {
      homeChartController.setAsset(assetId);
      focusChartMount(homeMount);
    } else if (fullMount && marketsChartController) {
      marketsChartController.setAsset(assetId);
      focusChartMount(fullMount);
    } else {
      navigate(`/markets/${assetId}`);
    }
    return;
  }

  const langBtn = e.target.closest("[data-lang]");
  if (langBtn) {
    curLang = langBtn.dataset.lang;
    try { localStorage.setItem("qs-lang", curLang); } catch (_) {}
    $("#langm").hidden = true;
    $("#langb").setAttribute("aria-expanded", "false");
    renderRoute();
    return;
  }

  const catPill = e.target.closest("[data-cat-link]");
  if (catPill) {
    navigate(`/category/${catPill.dataset.catLink}`);
    return;
  }

  const tocLink = e.target.closest("[data-toc]");
  if (tocLink) {
    e.preventDefault();
    scrollToElement(document.getElementById(tocLink.dataset.toc));
    return;
  }

  const likeBtn = e.target.closest("[data-like]");
  if (likeBtn) {
    const id = likeBtn.dataset.like;
    const { count, liked } = await toggleLike(id);
    document.querySelectorAll(`[data-like-count="${id}"]`).forEach(el => { el.textContent = count; });
    document.querySelectorAll(`[data-like="${id}"]`).forEach(el => {
      el.classList.toggle("is-liked", liked);
      el.setAttribute("aria-pressed", String(liked));
    });
    return;
  }

  const commentLink = e.target.closest("[data-comment-link]");
  if (commentLink) {
    const id = commentLink.dataset.commentLink;
    const route = parseRoute();
    if (route.view === "article" && route.id === id) {
      scrollToComments();
    } else {
      pendingCommentTarget = id;
      navigate(`/article/${id}`);
    }
    return;
  }

  const replyBtn = e.target.closest("[data-reply]");
  if (replyBtn) {
    replyingTo = replyingTo === replyBtn.dataset.reply ? null : replyBtn.dataset.reply;
    refreshComments(currentArticleId);
    return;
  }

  const replyCancel = e.target.closest("[data-reply-cancel]");
  if (replyCancel) {
    replyingTo = null;
    refreshComments(currentArticleId);
    return;
  }

  const commentLike = e.target.closest("[data-comment-like]");
  if (commentLike) {
    await toggleCommentLike(currentArticleId, commentLike.dataset.commentLike);
    refreshComments(currentArticleId);
    return;
  }

  const commentDelete = e.target.closest("[data-comment-delete]");
  if (commentDelete) {
    await deleteComment(currentArticleId, commentDelete.dataset.commentDelete);
    refreshComments(currentArticleId);
    return;
  }

  const bmBtn = e.target.closest("[data-bookmark]");
  if (bmBtn) {
    const id = bmBtn.dataset.bookmark;
    const wasSaved = bookmarks.has(id);
    if (wasSaved) bookmarks.delete(id);
    else bookmarks.add(id);
    try { localStorage.setItem("qs-bookmarks", JSON.stringify([...bookmarks])); } catch (_) {}
    document.querySelectorAll(`[data-bookmark="${id}"]`).forEach(el => {
      el.classList.toggle("is-saved", !wasSaved);
      el.setAttribute("aria-pressed", String(!wasSaved));
      const icon = el.querySelector("svg");
      if (icon) icon.classList.toggle("fill-current", !wasSaved);
      const label = el.querySelector("span");
      if (label) label.textContent = wasSaved ? t("bookmark") : t("bookmarked");
    });
    showToast(wasSaved ? t("toastBookmarkRem") : t("toastBookmarkAdd"));
    renderReadingList();
    return;
  }

  const infoBtn = e.target.closest("[data-info]");
  if (infoBtn) {
    const idx = Number(infoBtn.dataset.info);
    if (idx === 2) { openLegalModal("privacy"); return; }
    if (idx === 3) { openLegalModal("terms"); return; }
    if (idx === 4) { openLegalModal("cookies"); return; }
    const bodyKey = ["aboutBody", "", "", "", "", "disclaimerBody", "contactBody"][idx];
    const paras = bodyKey ? t(bodyKey) : [t("disc")];
    openModal(t("ftr")[idx] || "Quasonym Insights", `
      <div class="space-y-3 leading-relaxed text-[#334155]">
        ${(Array.isArray(paras) ? paras : [paras]).map(p => `<p>${escapeHtml(p)}</p>`).join("")}
      </div>
      <p class="mt-4 pt-3 border-t border-[#E6E8EA] text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
        ${escapeHtml(t("legalUpdated"))}
      </p>
    `);
    return;
  }

  if (!e.target.closest("#langw")) {
    $("#langm").hidden = true;
    $("#langb").setAttribute("aria-expanded", "false");
  }
});

document.addEventListener("submit", async e => {
  const form = e.target.closest("[data-reply-form]");
  if (!form) return;
  e.preventDefault();
  const textarea = form.querySelector("textarea");
  const result = await addComment(currentArticleId, {
    name: getReaderName() || "Reader",
    text: textarea ? textarea.value : "",
    parentId: form.dataset.replyForm
  });
  if (!result.ok) {
    showCommentNotice(t("commentBlocked"));
    return;
  }
  replyingTo = null;
  hideCommentNotice();
  refreshComments(currentArticleId);
  showToast(t("commentPosted"));
});

$("#auth-btn").addEventListener("click", openAuthModal);

$("#back-to-top").addEventListener("click", () => {
  window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  const main = $("#app-view");
  if (main) main.focus({ preventScroll: true });
});

$("#langb").addEventListener("click", () => {
  const isHidden = $("#langm").hidden;
  $("#langm").hidden = !isHidden;
  $("#langb").setAttribute("aria-expanded", String(isHidden));
});

$("#mobile-menu-btn").addEventListener("click", () => {
  const drawer = $("#mobile-drawer");
  setMobileDrawer(!drawer.classList.contains("open"));
});

$("#mobile-drawer-close").addEventListener("click", () => {
  setMobileDrawer(false);
  $("#mobile-menu-btn").focus();
});

$("#mobile-drawer-backdrop").addEventListener("click", () => {
  setMobileDrawer(false);
});

window.matchMedia("(min-width: 1024px)").addEventListener("change", e => {
  if (e.matches) setMobileDrawer(false);
});

$("#search-form").addEventListener("submit", e => {
  e.preventDefault();
  const val = $("#q").value.trim();
  if (val) navigate(`/search/${encodeURIComponent(val)}`);
});

$("#mobile-search-form").addEventListener("submit", e => {
  e.preventDefault();
  const val = $("#q-mobile").value.trim();
  setMobileDrawer(false);
  if (val) navigate(`/search/${encodeURIComponent(val)}`);
});

$("#subbtn").addEventListener("click", () => {
  openModal(t("promoT"), `
    <p class="mb-4">${t("promoS")}</p>
    <form id="sub-modal-form" class="space-y-3">
      <input id="sub-email" type="email" required placeholder="you@example.com" class="w-full border border-[#E6E8EA] rounded px-3 h-10 text-sm text-[#141414] outline-none focus:border-[#1D4ED8]">
      <button type="submit" class="w-full bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-bold h-10 rounded text-sm">${t("sub")}</button>
    </form>
    <p class="mt-3 text-[11px] leading-relaxed text-[#64748B]">Your address is stored on this device only. Connect a newsletter provider to start sending emails.</p>
  `);
  $("#sub-modal-form").addEventListener("submit", ev => {
    ev.preventDefault();
    const email = $("#sub-email").value.trim();
    try { localStorage.setItem("quasonym_newsletter_email", email); } catch (_) {}
    closeModal();
    showToast("Thanks - your email is saved on this device.");
  });
});

$("#dismiss").addEventListener("click", () => {
  $("#promo").hidden = true;
  try { sessionStorage.setItem("qs-promo", "1"); } catch (_) {}
});
try {
  if (sessionStorage.getItem("qs-promo")) $("#promo").hidden = true;
} catch (_) {}

document.addEventListener("keydown", e => {
  if (e.key === "Tab") {
    const modalRoot = $("#modal-root");
    if (modalRoot && !modalRoot.hidden) {
      const focusables = [...modalRoot.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select, textarea, iframe, [tabindex]:not([tabindex="-1"])')]
        .filter(el => el.offsetParent !== null || el === document.activeElement);
      if (focusables.length) {
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }
  }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "k") {
    e.preventDefault();
    const input = $("#q");
    if (input && input.offsetParent !== null) {
      input.focus();
      input.select();
    } else {
      setMobileDrawer(true);
      // Wait for the drawer's slide-in transition before moving focus.
      setTimeout(() => { const mob = $("#q-mobile"); if (mob) mob.focus({ preventScroll: true }); }, 320);
    }
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "p") {
    e.preventDefault();
    openCreatorDesk();
    return;
  }
  if (e.key === "Escape") {
    setReadingDrawer(false);
    $("#langm").hidden = true;
    $("#langb").setAttribute("aria-expanded", "false");

    if ($("#mobile-drawer").classList.contains("open")) {
      setMobileDrawer(false);
      $("#mobile-menu-btn").focus();
    }
    closeModal();
  }
});

$("#consent-continue").addEventListener("click", () => hideConsentBar(true));

initCloud(SUPABASE_URL, SUPABASE_ANON_KEY);
onCloudChange(() => {
  if (currentArticleId) refreshComments(currentArticleId);
  $$("[data-comment-count]").forEach(el => { el.textContent = getCommentCount(el.dataset.commentCount); });
  $$("[data-like-count]").forEach(el => { el.textContent = getLikeState(el.dataset.likeCount).count; });
});

window.addEventListener("hashchange", renderRoute);
initArticles();
renderRoute();
initConsent();
updateReadingCount();
initAuth();
if (isCloudEnabled()) {
  hydrateCloud().then(ok => { if (ok) renderRoute(); });
}

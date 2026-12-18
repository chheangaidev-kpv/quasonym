/* Shared Supabase client + small helpers.
   Load order: config.js -> Supabase CDN -> supabase-client.js -> app.js */
(function () {
  var cfg = window.QUASONYM_CONFIG || {};
  var placeholder = !cfg.SUPABASE_URL || String(cfg.SUPABASE_URL).indexOf("PASTE_") === 0;
  var configured = !placeholder && Boolean(cfg.SUPABASE_ANON_KEY) && Boolean(window.supabase);

  window.QSN = {
    configured: configured,
    client: configured ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY) : null,
    adminEmail: String(cfg.ADMIN_EMAIL || "").toLowerCase(),
    bucket: cfg.STORAGE_BUCKET || "article-covers",
    isAdmin: function (user) {
      return Boolean(user && this.adminEmail && String(user.email || "").toLowerCase() === this.adminEmail);
    },
    initials: function (user) {
      if (!user) return "?";
      var name = (user.user_metadata && user.user_metadata.display_name) || user.email || "";
      return name.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map(function (p) { return p[0]; }).join("").toUpperCase() || "?";
    }
  };
})();

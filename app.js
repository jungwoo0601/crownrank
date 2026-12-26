/* ==========================================================================
   CROWNRANK — app.js
   Global weekly patron ranking race · 17-language i18n · RTL-aware
   Standalone Pickle Mini-App build (mock-api.js + seed-state.js, no backend).
   ========================================================================== */
(function () {
  'use strict';

  var I18N = window.APEX_I18N || { languages: [], packs: {}, fallback: 'en' };
  var LANGS = I18N.languages;
  var PACKS = I18N.packs;
  var FALLBACK = I18N.fallback || 'en';

  var TIERS = [5, 10, 25, 50, 100, 500, 1000, 5000];
  var MIN_AMOUNT = 5;
  var MAX_AMOUNT = 100000;
  var CHAT_POLL_MS = 5000;
  var OPEN_THRESHOLD_DEFAULT = 10;

  // ---- state ---------------------------------------------------------------
  var lang = 'ko';
  var langDef = LANGS[0] || { code: 'ko', rtl: false, short: 'KO' };
  var state = null;
  var clientId = '';
  var identity = { nickname: '', country: '', motto: '' };
  var tab = 'rankings';
  var seg = 'country';
  var room = 'global';
  var rooms = [];
  var pendingRoom = null;
  var goldenOn = false;
  var boostTarget = null;
  var adminPin = null;
  var adminStats = null;
  var trialUsed = false;
  var trialBusy = false;
  var fxTimer = null;
  var celebrateTimer = null;
  var feed = null;
  var feedFilter = 'all';
  var feedImage = null;
  var feedBusy = false;
  var chat = null;
  var chatTimer = null;
  var lastChatCount = -1;
  var clockOffset = 0;
  var countdownTimer = null;
  var countdownReloading = false;
  var boostAmount = 100;
  var selectedTier = 100;
  var previewSeq = 0;
  var previewTimer = null;
  var lastReceipt = null;
  var lastWaitlist = null;
  var hallOpen = {};
  var toastTimer = null;
  var openSheetId = null;
  var lastFocus = null;
  var displayNamesCache = {};
  var lastCopiedText = '';
  var chatSending = false;

  // ---- micro helpers -------------------------------------------------------
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad2(n) { n = Number(n) || 0; return (n < 10 ? '0' : '') + n; }
  function flagEmoji(code) {
    if (!/^[A-Za-z]{2}$/.test(code || '')) return '\uD83C\uDFF3\uFE0F';
    var pts = code.toUpperCase().split('').map(function (ch) { return 0x1F1E6 + (ch.charCodeAt(0) - 65); });
    try { return String.fromCodePoint.apply(String, pts); } catch (e) { return code; }
  }
  function storeGet(key) { try { return window.localStorage.getItem(key); } catch (e) { return null; } }
  function storeSet(key, val) { try { window.localStorage.setItem(key, val); } catch (e) { /* private mode */ } }

  // ---- i18n ----------------------------------------------------------------
  function resolveLang(raw) {
    if (!raw) return null;
    var tag = String(raw).trim().replace(/_/g, '-').toLowerCase();
    if (!tag) return null;
    var i;
    for (i = 0; i < LANGS.length; i++) if (LANGS[i].code.toLowerCase() === tag) return LANGS[i].code;
    if (tag.indexOf('zh') === 0) {
      if (/hant|tw|hk|mo/.test(tag)) return 'zh-TW';
      return 'zh-CN';
    }
    var base = tag.split('-')[0];
    for (i = 0; i < LANGS.length; i++) {
      if (LANGS[i].code.toLowerCase().split('-')[0] === base) return LANGS[i].code;
    }
    return null;
  }

  function detectLang() {
    var saved = resolveLang(storeGet('apex10_lang_v1'));
    if (saved) return saved;
    var list = [];
    try {
      if (navigator.languages && navigator.languages.length) {
        list = list.concat(Array.prototype.slice.call(navigator.languages));
      }
      if (navigator.language) list.push(navigator.language);
    } catch (e) { /* ignore */ }
    for (var i = 0; i < list.length; i++) {
      var hit = resolveLang(list[i]);
      if (hit) return hit;
    }
    return FALLBACK;
  }

  function t(key, vars) {
    var pack = PACKS[lang] || PACKS[FALLBACK] || {};
    var s = pack[key];
    if (s == null) s = (PACKS[FALLBACK] || {})[key];
    if (s == null) return key;
    if (vars) {
      s = s.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] != null ? String(vars[k]) : m; });
    }
    return s;
  }

  function langInfo(code) {
    for (var i = 0; i < LANGS.length; i++) if (LANGS[i].code === code) return LANGS[i];
    return LANGS[0] || { code: 'ko', rtl: false, short: 'KO' };
  }

  function fmtLocale() { return lang === 'ar' ? 'ar-u-nu-latn' : lang; }

  function formatMoney(n) {
    n = Number(n) || 0;
    if (lang === 'ar') {
      try { return '$' + new Intl.NumberFormat('ar-u-nu-latn').format(n); } catch (e) { /* fall through */ }
    }
    try {
      return new Intl.NumberFormat(fmtLocale(), {
        style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0
      }).format(n);
    } catch (e) {
      return '$' + n.toLocaleString('en-US');
    }
  }
  function formatNumber(n) {
    try { return new Intl.NumberFormat(fmtLocale()).format(Number(n) || 0); } catch (e) { return String(n); }
  }
  function formatTime(iso) {
    try {
      return new Intl.DateTimeFormat(fmtLocale(), { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
    } catch (e) { return ''; }
  }
  function displayNames() {
    if (!displayNamesCache[lang]) {
      try { displayNamesCache[lang] = new Intl.DisplayNames([lang], { type: 'region', fallback: 'code' }); }
      catch (e) {
        try { displayNamesCache[lang] = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'code' }); }
        catch (e2) { displayNamesCache[lang] = null; }
      }
    }
    return displayNamesCache[lang];
  }
  function countryName(code) {
    if (!code) return '';
    var dn = displayNames();
    if (dn) {
      try {
        var n = dn.of(code);
        if (n && n !== code && n !== 'Unknown Region') return n;
      } catch (e) { /* fall through */ }
    }
    if (state && state.country_names_en && state.country_names_en[code]) return state.country_names_en[code];
    return code;
  }

  function applyStaticI18n() {
    langDef = langInfo(lang);
    document.documentElement.lang = lang;
    document.documentElement.dir = langDef.rtl ? 'rtl' : 'ltr';
    document.title = 'CROWNRANK';
    $$('[data-i18n]').forEach(function (el) { el.textContent = t(el.getAttribute('data-i18n')); });
    $$('[data-i18n-ph]').forEach(function (el) { el.setAttribute('placeholder', t(el.getAttribute('data-i18n-ph'))); });
    $$('[data-i18n-aria]').forEach(function (el) { el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria'))); });
    var ls = $('#langShort');
    if (ls) ls.textContent = langDef.short;
    var lsub = $('#langSub');
    if (lsub) lsub.textContent = t('lang.subtitle', { count: formatNumber(LANGS.length) });
  }

  function setLanguage(code) {
    if (!PACKS[code]) code = FALLBACK;
    lang = code;
    storeSet('apex10_lang_v1', code);
    hideToast();
    applyStaticI18n();
    renderAll();
    renderLangList($('#langSearch') ? $('#langSearch').value : '');
  }

  // ---- api -----------------------------------------------------------------
  function api(path, opts) {
    var o = opts || {};
    o.headers = Object.assign({ 'Content-Type': 'application/json' }, o.headers || {});
    return fetch(path, o).then(function (res) {
      return res.json().catch(function () { return { ok: false, error: 'bad_response' }; }).then(function (data) {
        if (!res.ok || data.ok === false) {
          var err = new Error(data.message || ('HTTP ' + res.status));
          err.code = data.error || 'http_error';
          err.status = res.status;
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  }

  function refreshState() {
    return api('/api/state?client_id=' + encodeURIComponent(clientId)).then(function (data) {
      state = data;
      clockOffset = new Date(data.server_time).getTime() - Date.now();
      rooms = data.rooms || [];
      if (pendingRoom) {
        var exists = rooms.some(function (r) { return r.id === pendingRoom; });
        room = exists ? pendingRoom : 'global';
        pendingRoom = null;
      }
      var still = rooms.some(function (r) { return r.id === room; });
      if (!still) { room = 'global'; chat = null; }
      renderAll();
      return data;
    });
  }

  // ---- toast & error helpers ----------------------------------------------
  function showToast(msg) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('is-show'); }, 2600);
  }
  function hideToast() {
    var el = $('#toast');
    if (el) el.classList.remove('is-show');
  }
  function showError(sel, msg) { var el = $(sel); if (!el) return; el.textContent = msg; el.hidden = false; }
  function hideError(sel) { var el = $(sel); if (!el) return; el.hidden = true; el.textContent = ''; }

  // ---- render: header / editorial -----------------------------------------
  function renderHeader() {
    if (!state) return;
    $('#seasonLabel').textContent = t('header.season', { season: pad2(state.season), week: pad2(state.week) });
    $('#poolValue').textContent = formatMoney(state.total_pool);
  }

  function renderEditorial() {
    if (!state) return;
    $('#edPool').textContent = formatMoney(state.total_pool);
    $('#edCutoff').textContent = formatMoney(state.vip.cutoff);
    $('#edArchived').textContent = formatNumber((state.hall_of_fame || []).length);
    $('#edLangs').textContent = formatNumber(LANGS.length);
    $('#edSeason').textContent = t('header.season', { season: pad2(state.season), week: pad2(state.week) });
  }

  function countdownParts() {
    if (!state) return null;
    var reset = new Date(state.reset_at).getTime();
    var now = Date.now() + clockOffset;
    var remain = Math.max(0, Math.floor((reset - now) / 1000));
    var d = Math.floor(remain / 86400);
    var h = Math.floor((remain % 86400) / 3600);
    var m = Math.floor((remain % 3600) / 60);
    var s = remain % 60;
    return { remain: remain, days: pad2(d), clock: pad2(h) + ':' + pad2(m) + ':' + pad2(s) };
  }
  function tickCountdown() {
    if (!state) return;
    var p = countdownParts();
    if (!p) return;
    var el = $('#countdown');
    if (el) el.textContent = t('time.countdown', { days: p.days, clock: p.clock });
    var vs = $('#vsTimer');
    if (vs) vs.textContent = '⏳ ' + t('time.countdown', { days: p.days, clock: p.clock });
    if (p.remain === 0 && !countdownReloading) {
      countdownReloading = true;
      setTimeout(function () { countdownReloading = false; refreshState().catch(function () {}); }, 1500);
    }
  }

  // Language → home country used for the first-visit free $1 cheer trial.
  var LANG_COUNTRY = {
    ko: 'KR', en: 'US', ja: 'JP', 'zh-CN': 'CN', 'zh-TW': 'TW', es: 'ES', fr: 'FR', de: 'DE', it: 'IT',
    pt: 'PT', ru: 'RU', ar: 'AE', hi: 'IN', th: 'TH', vi: 'VN', tr: 'TR', id: 'ID'
  };

  // ---- cosmetic tier badges & weekly streak --------------------------------
  // Purely in-app game cosmetics (no ads, no promotion): Bronze $5+, Silver $25+,
  // Gold $100+, Crown $500+ of this week's total.
  var BADGE_KEYS = { bronze: 'badge.bronze', silver: 'badge.silver', gold: 'badge.gold', crown: 'badge.crown' };
  var BADGE_ICONS = { bronze: '\uD83E\uDD49', silver: '\uD83E\uDD48', gold: '\uD83E\uDD47', crown: '\uD83D\uDC51' };
  function badgeForAmount(total) {
    var n = Number(total) || 0;
    if (n >= 500) return 'crown';
    if (n >= 100) return 'gold';
    if (n >= 25) return 'silver';
    if (n >= 5) return 'bronze';
    return '';
  }
  function badgeChip(name) {
    if (!name || !BADGE_KEYS[name]) return '';
    return '<span class="tier-badge tb-' + name + '"><span class="tb-ico" aria-hidden="true">' + BADGE_ICONS[name] + '</span>' + esc(t(BADGE_KEYS[name])) + '</span>';
  }
  function streakText(v) {
    if (!v || !state) return '';
    var n = Number(v.streak_seasons) || 0;
    if (v.mode !== 'spectator') return n > 0 ? t('boost.streakNow', { n: n }) : t('boost.streakStart');
    if (n > 0 && Number(v.streak_last_season) === Number(state.season) - 1) return t('boost.streakContinue', { n: n + 1 });
    return t('boost.streakStart');
  }

  // ---- Weekly Champion Trophy · cosmetic crown badge for the week's #1 ------
  // Shows only the champion's display nickname, country flag, crown badge and score.
  function renderSpotlight() {
    var el = $('#spotlight');
    if (!el) return;
    var top = state && state.individuals && state.individuals.length ? state.individuals[0] : null;
    if (!top || top.rank !== 1) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    var isYou = !!top.is_you;
    el.className = 'spotlight' + (isYou ? ' is-you' : '');
    el.innerHTML = '<span class="sp-glow" aria-hidden="true"></span>'
      + '<div class="sp-top"><span class="sp-kicker caps">' + esc(t('spotlight.kicker')) + '</span>'
      + (isYou ? '<span class="sp-you">' + esc(t('spotlight.you')) + '</span>' : '')
      + '<span class="sp-amount num">' + esc(formatMoney(top.amount)) + '</span></div>'
      + '<div class="sp-main">'
      + '<span class="sp-crown" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M3 8.4l4.7 3.3L12 5l4.3 6.7L21 8.4l-1.7 9.4H4.7L3 8.4z"/></svg></span>'
      + '<span class="sp-name" dir="auto">' + esc(top.nickname) + '</span>'
      + '<span class="sp-flag" aria-hidden="true">' + flagEmoji(top.country) + '</span>'
      + '<span class="sp-country">' + esc(countryName(top.country)) + '</span>'
      + '</div>'
      + '<div class="sp-foot">'
      + '<span class="sp-perk">' + esc(t('spotlight.perk')) + '</span>'
      + '</div>';
  }

  // ---- Nation clash · #1 vs #2 live VS bar ---------------------------------
  function renderVsBar() {
    var el = $('#vsBar');
    if (!el) return;
    if (!state || seg !== 'country' || !state.countries || state.countries.length < 2) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    var a = state.countries[0];
    var b = state.countries[1];
    var sum = Math.max(1, Number(a.amount) + Number(b.amount));
    var pa = Math.round((a.amount / sum) * 1000) / 10;
    var pb = Math.round((1000 - pa * 10)) / 10;
    var gap = Math.max(0, Number(a.amount) - Number(b.amount));
    var close = gap <= Math.max(50, Number(a.amount) * 0.3);
    var cp = countdownParts();
    var timer = cp ? '⏳ ' + t('time.countdown', { days: cp.days, clock: cp.clock }) : '';
    el.hidden = false;
    el.className = 'vs' + (close ? ' is-close' : '');
    el.innerHTML = '<div class="vs-head"><span class="vs-title caps">' + esc(t('rank.vsTitle')) + '</span>'
      + '<span class="vs-gap num" id="vsGap">' + esc(t('rank.vsGap', { amount: formatMoney(gap) })) + '</span></div>'
      + '<div class="vs-meta">'
      + '<span class="vs-timer num" id="vsTimer">' + esc(timer) + '</span>'
      + (close ? '<span class="vs-race num" id="vsRace">' + esc(t('rank.raceClose', { amount: formatMoney(gap + 10) })) + '</span>' : '')
      + '<button class="vs-share" id="vsShare" type="button">' + esc(t('share.btn')) + '</button>'
      + '</div>'
      + '<div class="vs-row" dir="ltr">'
      + '<div class="vs-side vs-a"><span class="vs-pos">1</span><span class="vs-flag" aria-hidden="true">' + flagEmoji(a.code) + '</span>'
      + '<span class="vs-name">' + esc(countryName(a.code)) + '</span><span class="vs-amt num">' + esc(formatMoney(a.amount)) + '</span></div>'
      + '<span class="vs-tag">VS</span>'
      + '<div class="vs-side vs-b"><span class="vs-amt num">' + esc(formatMoney(b.amount)) + '</span>'
      + '<span class="vs-name">' + esc(countryName(b.code)) + '</span><span class="vs-flag" aria-hidden="true">' + flagEmoji(b.code) + '</span><span class="vs-pos">2</span></div>'
      + '</div>'
      + '<div class="vs-track" dir="ltr"><span class="vs-fill vs-fill-a" style="width:' + pa + '%">' + esc(formatPercent(a.amount / sum, 0)) + '</span>'
      + '<span class="vs-fill vs-fill-b" style="width:' + pb + '%">' + esc(formatPercent(b.amount / sum, 0)) + '</span></div>';
  }

  // Close-race chip for the individual ranking (#1 vs #2 players)
  function renderRaceLine() {
    var el = $('#raceLine');
    if (!el) return;
    if (!state || seg !== 'individual' || !state.individuals || state.individuals.length < 2) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    var p1 = state.individuals[0];
    var p2 = state.individuals[1];
    var gap = Math.max(0, Number(p1.amount) - Number(p2.amount));
    if (gap > Math.max(50, Number(p1.amount) * 0.3)) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false;
    el.className = 'race-line is-close';
    el.textContent = t('rank.raceClose', { amount: formatMoney(gap + 10) });
  }

  // ---- First-visit free $1 cheer trial -------------------------------------
  function trialUsedFlag() {
    if (trialUsed) return true;
    if (storeGet('apex10_trial_v1') === '1') { trialUsed = true; return true; }
    return false;
  }

  function renderTrialBar() {
    var el = $('#trialBar');
    if (!el) return;
    var v = state && state.viewer;
    var show = !!(state && v && v.mode === 'spectator' && !v.trial && !trialUsedFlag());
    el.hidden = !show;
  }

  function trialCountry() { return LANG_COUNTRY[lang] || 'US'; }
  function trialNickname() { return 'Guest' + String(clientId || '0000').slice(0, 5); }

  function runTrial() {
    if (!state || trialBusy) return;
    trialBusy = true;
    var btn = $('#trialBtn');
    if (btn) btn.disabled = true;
    api('/api/trial', { method: 'POST', body: JSON.stringify({ client_id: clientId, country: trialCountry(), nickname: trialNickname() }) })
      .then(function (res) {
        trialBusy = false;
        if (btn) btn.disabled = false;
        trialUsed = true;
        storeSet('apex10_trial_v1', '1');
        var rec = res.receipt || {};
        identity = { nickname: rec.nickname || trialNickname(), country: rec.country || trialCountry(), motto: '' };
        storeSet('apex10_identity_v1', JSON.stringify(identity));
        state = res.state;
        clockOffset = new Date(state.server_time).getTime() - Date.now();
        rooms = state.rooms || rooms;
        renderAll();
        if (rec.prev_country_rank != null && rec.country_rank < rec.prev_country_rank) {
          celebrate(t('rank.overtakeSuccessCountry', { from: rec.prev_country_rank, to: rec.country_rank }));
        } else {
          showToast(t('rank.trialDone', { country: countryName(rec.country) }));
        }
      })
      .catch(function (err) {
        trialBusy = false;
        if (btn) btn.disabled = false;
        if (err && err.code === 'trial_used') {
          trialUsed = true;
          storeSet('apex10_trial_v1', '1');
          renderAll();
          showToast(t('rank.trialUsed'));
        } else if (err && err.code === 'nickname_taken') {
          showToast(t('boost.errorNicknameTaken'));
        } else {
          showToast(t('common.error'));
        }
      });
  }

  // ---- Overtake celebration (pure CSS/DOM confetti + crown sparkle) --------
  function celebrate(text) {
    var layer = $('#fxLayer');
    var reduce = false;
    try { reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { reduce = false; }
    if (layer && !reduce) {
      layer.innerHTML = '';
      var glyphs = ['\u2726', '\u2727', '\u265B', '\u2605', '\u25C6'];
      var colors = ['#E2C992', '#C8A96B', '#F4F1EA', '#A8874C'];
      for (var i = 0; i < 26; i++) {
        var s = document.createElement('span');
        s.className = 'fx-piece';
        s.textContent = glyphs[i % glyphs.length];
        s.style.setProperty('--x', Math.round(4 + Math.random() * 92) + 'vw');
        s.style.setProperty('--dx', Math.round(-70 + Math.random() * 140) + 'px');
        s.style.setProperty('--rot', Math.round(-320 + Math.random() * 640) + 'deg');
        s.style.setProperty('--d', (1.25 + Math.random() * 0.8).toFixed(2) + 's');
        s.style.setProperty('--delay', (Math.random() * 0.25).toFixed(2) + 's');
        s.style.setProperty('--s', Math.round(14 + Math.random() * 12) + 'px');
        s.style.setProperty('--c', colors[i % colors.length]);
        layer.appendChild(s);
      }
      clearTimeout(fxTimer);
      fxTimer = setTimeout(function () { layer.innerHTML = ''; }, 2600);
    }
    var c = $('#celebrate');
    if (!c) return;
    c.textContent = text;
    c.hidden = false;
    c.classList.remove('is-show');
    void c.offsetWidth;
    c.classList.add('is-show');
    clearTimeout(celebrateTimer);
    celebrateTimer = setTimeout(function () { c.classList.remove('is-show'); c.hidden = true; }, 2900);
  }

  // ---- render: rankings ----------------------------------------------------
  function crownSvg(rank) {
    if (rank > 3) return '';
    return '<svg class="crown c' + rank + '" viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M3 8.4l4.7 3.3L12 5l4.3 6.7L21 8.4l-1.7 9.4H4.7L3 8.4z"/></svg>';
  }

  // One-tap overtake: opens the Boost sheet pre-filled with (target amount + $10, min $1)
  // and the target country.
  function overtakeBtn(cc, amount, name) {
    var need = Math.min(MAX_AMOUNT, Math.max(MIN_AMOUNT, Number(amount) + 10));
    return '<button class="overtake-btn" type="button" data-overtake="' + need + '" data-overtake-amount="' + Number(amount) + '" data-overtake-country="' + esc(cc) + '" data-overtake-name="' + esc(name) + '" aria-label="' + esc(t('rank.overtakeAria', { name: name, amount: formatMoney(need) })) + '">'
      + '<span class="ob-top">' + esc(t('rank.overtake')) + '</span>'
      + '<span class="ob-amt num">+' + esc(formatMoney(need)) + '</span>'
      + '</button>';
  }

  function isClosing(above, row) {
    if (!above || !row || row.rank <= 1 || row.rank > 3 || above.rank !== row.rank - 1) return false;
    var gap = Number(above.amount) - Number(row.amount);
    return gap > 0 && gap <= Number(above.amount) * 0.15;
  }

  function renderRankings() {
    if (!state) return;
    renderSpotlight();
    renderVsBar();
    renderRaceLine();
    renderTrialBar();
    $$('.seg-btn').forEach(function (b) {
      var on = b.getAttribute('data-seg') === seg;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    var body = $('#rankBody');
    var note = $('#rankNote');
    var html = '';

    if (seg === 'country') {
      $('#rankTitle').textContent = t('rank.countryTitle');
      $('#rankSub').textContent = t('rank.countrySub');
      var list = state.countries;
      var top = list.length ? list[0].amount : 1;
      list.forEach(function (c, i) {
        var above = i > 0 ? list[i - 1] : null;
        var gap;
        if (c.rank === 1) {
          gap = list[1] ? t('rank.leadGap', { amount: formatMoney(top - list[1].amount) }) : t('rank.leader');
        } else {
          gap = t('rank.behind', { amount: formatMoney(top - c.amount) });
        }
        var closing = isClosing(above, c);
        var width = Math.max(3, Math.round((c.amount / top) * 100));
        html += '<div class="row country-row' + (c.is_you ? ' is-you' : '') + (c.rank <= 3 ? ' is-top is-r' + c.rank : '') + '" data-country="' + esc(c.code) + '">'
          + '<span class="rank">' + crownSvg(c.rank) + '<span class="rank-num">' + pad2(c.rank) + '</span></span>'
          + '<span class="flag" aria-hidden="true">' + flagEmoji(c.code) + '</span>'
          + '<div class="row-main">'
          + '<div class="row-line"><span class="row-name" dir="auto">' + esc(countryName(c.code)) + '</span>'
          + (c.is_you ? '<span class="you-chip">' + esc(t('rank.you')) + '</span>' : '')
          + (c.streak ? '<span class="streak-chip">' + esc(t('rank.streak')) + '</span>' : '')
          + '</div>'
          + (closing ? '<div class="row-line"><span class="closing-chip">' + esc(t('rank.closing')) + '</span></div>' : '')
          + '<div class="share-track"><span class="share-fill" style="width:' + width + '%"></span></div>'
          + '</div>'
          + '<div class="row-side"><span class="row-amount">' + esc(formatMoney(c.amount)) + '</span>'
          + '<span class="row-gap">' + esc(gap) + '</span></div>'
          + (c.is_you ? '<span class="over-empty" aria-hidden="true"></span>' : overtakeBtn(c.code, c.amount, countryName(c.code)))
          + '</div>';
      });
      note.textContent = t('rank.countriesNote', { countries: formatNumber(state.countries.length), patrons: formatNumber(state.total_patrons) });
      note.className = 'board-note caps';
    } else {
      $('#rankTitle').textContent = t('rank.individualTitle');
      $('#rankSub').textContent = t('rank.individualSub');
      var entry = state.vip.entry_amount;
      var plist = state.individuals;
      plist.forEach(function (p, i) {
        var isTop = p.rank <= 10;
        var above = i > 0 && plist[i - 1].rank === p.rank - 1 ? plist[i - 1] : null;
        var closing = isClosing(above, p);
        var side2 = '';
        if (isTop) side2 += '<span class="vip-chip">' + esc(t('rank.vipBadge')) + '</span>';
        if (p.rank === 1 && plist[1] && plist[1].rank === 2) {
          side2 += '<span class="row-gap">' + esc(t('rank.leadGap', { amount: formatMoney(p.amount - plist[1].amount) })) + '</span>';
        } else if (p.is_you) {
          var ownGap = isTop ? t('rank.vipUnlocked') : t('rank.gapVip', { amount: formatMoney(Math.max(0, entry - p.amount)) });
          side2 += '<span class="row-gap">' + esc(ownGap) + '</span>';
        } else if (!isTop) {
          side2 += '<span class="row-gap">' + esc(t('rank.gapVip', { amount: formatMoney(Math.max(0, entry - p.amount)) })) + '</span>';
        }
        html += '<div class="row indiv-row' + (isTop ? ' is-top' : '') + (p.is_you ? ' is-you' : '') + (p.rank <= 3 ? ' is-r' + p.rank : '') + '" data-rank="' + esc(String(p.rank)) + '">'
          + '<span class="rank">' + crownSvg(p.rank) + '<span class="rank-num">' + pad2(p.rank) + '</span></span>'
          + '<div class="row-main">'
          + '<div class="row-line"><span class="row-name" dir="auto">' + esc(p.nickname) + '</span>'
          + '<span class="flag" aria-hidden="true">' + flagEmoji(p.country) + '</span>'
          + '<span class="row-country">' + esc(countryName(p.country)) + '</span>'
          + (p.is_you ? '<span class="you-chip">' + esc(t('rank.you')) + '</span>' : '')
          + (p.streak ? '<span class="streak-chip">' + esc(t('rank.streak')) + '</span>' : '')
          + '</div>'
          + (closing ? '<div class="row-line"><span class="closing-chip">' + esc(t('rank.closing')) + '</span></div>' : '')
          + (p.motto ? '<div class="row-motto" dir="auto">' + esc(p.motto) + '</div>' : '')
          + '</div>'
          + '<div class="row-side"><span class="row-amount">' + esc(formatMoney(p.amount)) + '</span>' + side2 + '</div>'
          + (p.is_you ? '<span class="over-empty" aria-hidden="true"></span>' : overtakeBtn(p.country, p.amount, p.nickname))
          + '</div>';
      });
      note.textContent = '';
      note.className = 'board-note caps';
    }
    body.innerHTML = html;
  }

  // ---- render: 2-tier lounge rooms (global TOP 10 + country rooms) --------
  function roomLabel(r) {
    return r.id === 'global' ? t('room.global') : countryName(r.code);
  }

  function renderRooms() {
    var bar = $('#roomBar');
    if (!bar) return;
    if (!rooms.length) { bar.innerHTML = ''; renderRoomStatus(); return; }
    var html = '';
    rooms.forEach(function (r) {
      var active = r.id === room;
      var flag = r.code ? flagEmoji(r.code) : '\uD83C\uDF0D';
      var lock = r.is_open ? '' : '<svg class="rc-lock" viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
      html += '<button class="room-chip' + (active ? ' is-active' : '') + (r.is_open ? '' : ' is-locked') + (r.is_you ? ' is-you' : '') + '" type="button" role="tab" aria-selected="' + (active ? 'true' : 'false') + '" data-room="' + esc(r.id) + '">'
        + '<span class="rc-flag" aria-hidden="true">' + flag + '</span>'
        + '<span class="rc-name" dir="auto">' + esc(roomLabel(r)) + '</span>'
        + (r.id === 'global' ? '' : '<span class="rc-count num">' + esc(formatNumber(r.participants) + '/' + formatNumber(r.threshold)) + lock + '</span>')
        + '</button>';
    });
    bar.innerHTML = html;
    renderRoomStatus();
  }

  function currentRoom() {
    for (var i = 0; i < rooms.length; i++) if (rooms[i].id === room) return rooms[i];
    return null;
  }

  function renderRoomStatus() {
    var el = $('#roomStatus');
    if (!el) return;
    var r = currentRoom();
    if (!r) { el.textContent = ''; return; }
    var bits = [];
    if (r.id === 'global') bits.push(t('room.statusGlobal', { n: formatNumber(r.participants) }));
    else bits.push(t(r.is_open ? 'room.statusOpen' : 'room.statusLocked', { n: formatNumber(r.participants), need: formatNumber(r.threshold) }));
    if (r.is_open) {
      bits.push(t('room.statusCutoff', { amount: formatMoney(r.cutoff) }));
      bits.push(r.viewer_rank ? t('room.statusMyRank', { rank: r.viewer_rank }) : t('room.statusNotIn'));
    }
    el.textContent = bits.join(' · ');
  }

  function selectRoom(id) {
    if (room === id) return;
    room = id;
    chat = null;
    goldenOn = false;
    renderRooms();
    renderLounge();
    loadChat();
    var view = $('#view');
    if (view) view.scrollTop = 0;
  }

  function setGolden(on) {
    goldenOn = !!on;
    var btn = $('#goldenToggle');
    if (btn) btn.setAttribute('aria-checked', goldenOn ? 'true' : 'false');
    var row = $('#goldenRow');
    if (row) row.classList.toggle('is-on', goldenOn);
    var form = $('#chatForm');
    if (form) form.classList.toggle('is-golden', goldenOn);
    var input = $('#chatInput');
    if (input) input.setAttribute('placeholder', goldenOn ? t('lounge.goldenPlaceholder') : t('lounge.placeholder'));
  }

  // ---- social feed ---------------------------------------------------------
  function feedRankBadge(p) {
    var flag = p.country ? '<span class="fc-rank-flag" aria-hidden="true">' + flagEmoji(p.country) + '</span> ' : '';
    if (!p.author_rank) return '<span class="fc-rank is-none">' + esc(t('feed.noRank')) + '</span>';
    if (p.author_rank === 1) {
      return '<span class="fc-rank is-r1">' + crownSvg(1) + ' #1 ' + flag + '</span>';
    }
    if (p.author_top10) {
      return '<span class="fc-rank is-top10">' + flag + 'TOP 10 \u00B7 #' + esc(String(p.author_rank)) + '</span>';
    }
    return '<span class="fc-rank">#' + esc(String(p.author_rank)) + ' ' + flag + '</span>';
  }

  function renderFeed() {
    var list = $('#feedList');
    if (!list) return;
    $$('#feedFilters .feed-chip').forEach(function (b) {
      var on = b.getAttribute('data-feed-filter') === feedFilter;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (!feed) {
      list.innerHTML = '<div class="chat-empty">' + esc(t('common.loading')) + '</div>';
      return;
    }
    var posts = (feed.posts || []).filter(function (p) { return feedFilter === 'all' || p.gender === feedFilter; });
    if (!posts.length) {
      list.innerHTML = '<div class="chat-empty">' + esc(t(feedFilter === 'all' ? 'feed.empty' : 'feed.emptyFilter')) + '</div>';
      return;
    }
    var html = '';
    posts.forEach(function (p) {
      var initial = (p.nickname || '?').trim().charAt(0).toUpperCase() || '?';
      html += '<article class="feed-card' + (p.demo ? ' is-demo' : '') + '" data-post="' + esc(p.id) + '">'
        + '<div class="fc-head">'
        + '<div class="fc-avatar" aria-hidden="true">' + esc(initial) + '</div>'
        + '<div class="fc-who">'
        + '<div class="fc-name-row"><span class="fc-name" dir="auto">' + esc(p.nickname) + '</span>'
        + (p.country ? '<span class="fc-country">' + esc(countryName(p.country)) + '</span>' : '')
        + '</div>'
        + '<div class="fc-badges">' + feedRankBadge(p)
        + (p.gender === 'f' ? '<span class="fc-gender">' + esc(t('feed.genderF')) + '</span>' : (p.gender === 'm' ? '<span class="fc-gender">' + esc(t('feed.genderM')) + '</span>' : ''))
        + (p.demo ? '<span class="fc-demo">' + esc(t('feed.demoBadge')) + '</span>' : '')
        + (p.is_you ? '<span class="you-chip">' + esc(t('rank.you')) + '</span>' : '')
        + '</div></div>'
        + '<span class="fc-time">' + esc(formatTime(p.ts)) + '</span>'
        + '</div>'
        + (p.text ? '<p class="fc-text" dir="auto">' + esc(p.text) + '</p>' : '')
        + (p.image ? '<img class="fc-img" src="' + esc(p.image) + '" alt="' + esc(t('feed.imageAlt')) + '" loading="lazy">' : '')
        + '<div class="fc-actions">'
        + '<button class="fc-act fc-like' + (p.liked_by_me ? ' is-on' : '') + '" type="button" data-feed-like="' + esc(p.id) + '" aria-pressed="' + (p.liked_by_me ? 'true' : 'false') + '" aria-label="' + esc(t('feed.likeAria')) + '"><span class="fc-heart" aria-hidden="true">' + (p.liked_by_me ? '\u2665' : '\u2661') + '</span><span class="num">' + esc(formatNumber(p.like_count)) + '</span></button>'
        + '<button class="fc-act" type="button" data-feed-greet="' + esc(p.id) + '">' + esc(t('feed.greet')) + '</button>'
        + (p.can_delete
          ? '<button class="fc-act fc-danger" type="button" data-feed-del="' + esc(p.id) + '">' + esc(t('feed.delete')) + '</button>'
          : '<button class="fc-act" type="button" data-feed-rep="' + esc(p.id) + '">' + esc(t('lounge.report')) + '</button>')
        + '</div>'
        + '</article>';
    });
    list.innerHTML = html;
  }

  function loadFeed() {
    if (!state) return Promise.resolve();
    return api('/api/feed?client_id=' + encodeURIComponent(clientId)).then(function (data) {
      feed = data;
      if (tab === 'feed') renderFeed();
    }).catch(function () {
      if (tab === 'feed') showToast(t('common.networkError'));
    });
  }

  function feedPostById(id) {
    var list = (feed && feed.posts) || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function clearFeedPhoto() {
    feedImage = null;
    var prev = $('#feedPreview');
    if (prev) prev.hidden = true;
    var img = $('#feedImg');
    if (img) img.removeAttribute('src');
    var inp = $('#feedPhoto');
    if (inp) inp.value = '';
  }

  function handleFeedPhoto(ev) {
    var file = ev.target.files && ev.target.files[0];
    if (!file) return;
    hideError('#feedError');
    if (!/^image\//.test(file.type || '') || file.size > 8 * 1024 * 1024) {
      clearFeedPhoto();
      showError('#feedError', t('feed.imageTooBig'));
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      var dataUrl = String(reader.result || '');
      var im = new Image();
      im.onload = function () {
        try {
          var MAXD = 720;
          var scale = Math.min(1, MAXD / Math.max(im.width || 1, im.height || 1));
          var w = Math.max(1, Math.round((im.width || 1) * scale));
          var h = Math.max(1, Math.round((im.height || 1) * scale));
          var c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          var ctx = c.getContext('2d');
          ctx.fillStyle = '#141416';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(im, 0, 0, w, h);
          var out = c.toDataURL('image/jpeg', 0.72);
          if (out.length > 760000) out = c.toDataURL('image/jpeg', 0.55);
          feedImage = out;
        } catch (e) {
          feedImage = dataUrl.length <= 760000 ? dataUrl : null;
        }
        if (!feedImage) { clearFeedPhoto(); showError('#feedError', t('feed.imageTooBig')); return; }
        var img = $('#feedImg');
        var prev = $('#feedPreview');
        if (img) { img.src = feedImage; img.alt = t('feed.imageAlt'); }
        if (prev) prev.hidden = false;
      };
      im.onerror = function () { clearFeedPhoto(); showError('#feedError', t('feed.imageTooBig')); };
      im.src = dataUrl;
    };
    reader.onerror = function () { clearFeedPhoto(); showError('#feedError', t('feed.imageTooBig')); };
    reader.readAsDataURL(file);
  }

  function submitFeed() {
    if (!state || feedBusy) return;
    var ta = $('#feedText');
    var text = (ta.value || '').trim();
    var gender = $('#feedGender') ? $('#feedGender').value : '';
    hideError('#feedError');
    if (!text && !feedImage) { showError('#feedError', t('feed.errorEmpty')); return; }
    if (text.length > 280) { showError('#feedError', t('lounge.errorLong')); return; }
    feedBusy = true;
    var btn = $('#feedPostBtn');
    if (btn) btn.disabled = true;
    api('/api/feed', { method: 'POST', body: JSON.stringify({ client_id: clientId, text: text, gender: gender, image: feedImage }) })
      .then(function (data) {
        feedBusy = false;
        if (btn) btn.disabled = false;
        feed = data;
        ta.value = '';
        if ($('#feedGender')) $('#feedGender').value = '';
        clearFeedPhoto();
        renderFeed();
        showToast(t('feed.posted'));
        var view = $('#view');
        if (view) view.scrollTop = 0;
      })
      .catch(function (err) {
        feedBusy = false;
        if (btn) btn.disabled = false;
        if (err && err.code === 'image_too_large') showError('#feedError', t('feed.imageTooBig'));
        else if (err && err.code === 'invalid_post') showError('#feedError', t('feed.errorEmpty'));
        else if (err && err.code === 'link_not_allowed') showError('#feedError', t('common.linkNotAllowed'));
        else if (err && err.code === 'banned') showToast(t('lounge.bannedError'));
        else showError('#feedError', t('common.error'));
      });
  }

  function feedAction(path, payload, toastKey, btn) {
    if (btn) btn.disabled = true;
    api(path, { method: 'POST', body: JSON.stringify(payload) })
      .then(function (data) {
        feed = data;
        renderFeed();
        if (toastKey) showToast(t(toastKey));
      })
      .catch(function (err) {
        if (btn) btn.disabled = false;
        if (err && err.code === 'already_reported') showToast(t('lounge.alreadyReported'));
        else if (err && err.code === 'banned') showToast(t('lounge.bannedError'));
        else showToast(t('common.error'));
      });
  }

  // ---- render: VIP lounge --------------------------------------------------
  function renderLounge() {
    if (!chat) {
      $('#roomLocked').hidden = true;
      $('#loungeBody').hidden = false;
      $('#chatList').innerHTML = '<div class="chat-empty">' + esc(t('common.loading')) + '</div>';
      return;
    }
    var rm = chat.room || {};
    var locked = !rm.is_open;
    $('#roomLocked').hidden = !locked;
    $('#loungeBody').hidden = locked;

    if (locked) {
      var n = Number(rm.participants) || 0;
      var need = Number(rm.threshold) || OPEN_THRESHOLD_DEFAULT;
      var remain = Math.max(0, need - n);
      $('#rlProgress').textContent = t('room.lockedProgress', { n: formatNumber(n), need: formatNumber(need), remain: formatNumber(remain) });
      var fill = $('#rlFill');
      if (fill) fill.style.width = Math.max(4, Math.min(100, Math.round((n / need) * 100))) + '%';
      $('#rlJoin').textContent = t('room.joinCta', { country: countryName(rm.code) });
      var rb = $('#rlBody');
      if (rb) rb.textContent = t('room.lockedBody', { need: formatNumber(need) });
      var lb = $('#blockedBar');
      lb.hidden = true;
      lb.innerHTML = '';
      $('#chatList').innerHTML = '';
      return;
    }

    var v = chat.viewer;
    var spectator = !v.can_post;
    $('#loungeSpectator').hidden = !spectator;
    $('#loungeLock').hidden = !spectator;
    $('#chatForm').hidden = spectator;
    $('#goldenRow').hidden = spectator;
    setGolden(spectator ? false : goldenOn);

    if (spectator) {
      $('#lockCutoff').textContent = formatMoney(v.cutoff);
      $('#lockNote').textContent = t('lounge.enterNote', { amount: formatMoney(v.entry_amount) });
      $('#lockBtn').textContent = t('lounge.enterCta', { amount: formatMoney(v.entry_amount) });
    }

    var bb = $('#blockedBar');
    if (chat.blocked && chat.blocked.length) {
      bb.hidden = false;
      bb.innerHTML = '<span>' + esc(t('lounge.blockedBar', { names: chat.blocked.join(', ') })) + '</span>'
        + chat.blocked.map(function (nm) {
          return '<button class="chip-unblock" type="button" data-unblock="' + esc(nm) + '">' + esc(t('lounge.unblock')) + ' · ' + esc(nm) + '</button>';
        }).join('')
        + (chat.hidden_count ? '<span>' + esc(t('lounge.hidden', { count: formatNumber(chat.hidden_count) })) + '</span>' : '');
    } else {
      bb.hidden = true;
      bb.innerHTML = '';
    }

    var list = $('#chatList');
    if (!chat.messages.length) {
      list.innerHTML = '<div class="chat-empty">' + esc(t('lounge.empty')) + '</div>';
      return;
    }
    var html = '';
    chat.messages.forEach(function (m) {
      var initial = (m.nickname || '?').trim().charAt(0).toUpperCase() || '?';
      html += '<div class="msg' + (m.is_you ? ' is-you' : '') + (m.golden ? ' is-golden' : '') + '" data-msg="' + esc(m.id) + '">'
        + '<div class="msg-avatar" aria-hidden="true">' + esc(initial) + '</div>'
        + '<div class="msg-body">'
        + '<div class="msg-head">'
        + '<span class="msg-name" dir="auto">' + esc(m.nickname) + '</span>'
        + (m.golden ? '<span class="msg-golden-badge" aria-hidden="true">' + esc(t('lounge.goldenBadge')) + '</span>' : '')
        + (m.rank ? '<span class="msg-rank">#' + esc(String(m.rank)) + '</span>' : '')
        + '<span class="msg-flag" aria-hidden="true">' + flagEmoji(m.country) + '</span>'
        + '<span class="msg-time">' + esc(formatTime(m.ts)) + '</span>'
        + (m.is_you
          ? '<span class="you-chip">' + esc(t('lounge.you')) + '</span>'
          : '<button class="msg-menu" type="button" aria-label="' + esc(t('lounge.menuAria')) + '" data-menu="' + esc(m.id) + '">\u22EF</button>')
        + '</div>'
        + '<div class="msg-text" dir="auto">' + esc(m.text) + '</div>'
        + (m.is_you ? '' : '<div class="msg-actions" data-actions="' + esc(m.id) + '" hidden>'
          + '<button class="msg-act" type="button" data-report="' + esc(m.id) + '">' + esc(t('lounge.report')) + '</button>'
          + '<button class="msg-act" type="button" data-block="' + esc(m.nickname) + '">' + esc(t('lounge.block')) + '</button>'
          + '</div>')
        + '</div></div>';
    });
    list.innerHTML = html;
  }

  function loadChat() {
    if (!state) return Promise.resolve();
    var reqRoom = room;
    return api('/api/chat?client_id=' + encodeURIComponent(clientId) + '&room=' + encodeURIComponent(reqRoom)).then(function (data) {
      if (reqRoom !== room) return; // room switched while this request was in flight
      var prev = chat && chat.messages ? chat.messages.length : -1;
      chat = data;
      if (tab === 'lounge') {
        renderLounge();
        if (data.messages.length !== prev) {
          var view = $('#view');
          view.scrollTop = view.scrollHeight;
        }
        lastChatCount = data.messages.length;
      }
    }).catch(function () {
      if (tab === 'lounge' && !chat) showToast(t('lounge.loadError'));
    });
  }

  function startChatPolling() {
    stopChatPolling();
    chatTimer = setInterval(function () {
      if (tab === 'lounge' && document.visibilityState !== 'hidden') loadChat();
    }, CHAT_POLL_MS);
  }
  function stopChatPolling() {
    if (chatTimer) { clearInterval(chatTimer); chatTimer = null; }
  }

  function sendChat(ev) {
    ev.preventDefault();
    if (chatSending) return;
    var input = $('#chatInput');
    var text = (input.value || '').trim();
    if (!text) { showToast(t('lounge.errorEmpty')); return; }
    if (text.length > 280) { showToast(t('lounge.errorLong')); return; }
    chatSending = true;
    var btn = $('#chatSend');
    btn.disabled = true;
    var wasGolden = goldenOn === true;
    api('/api/chat', { method: 'POST', body: JSON.stringify({ client_id: clientId, room: room, text: text, golden: wasGolden }) })
      .then(function (res) {
        chatSending = false;
        btn.disabled = false;
        input.value = '';
        setGolden(false);
        return loadChat().then(function () {
          if (res && res.golden) showToast(t('lounge.goldenSent'));
        });
      })
      .catch(function (err) {
        chatSending = false;
        btn.disabled = false;
        if (err.code === 'vip_required' || err.code === 'room_locked') {
          refreshState().then(function () { return loadChat(); });
        } else if (err.code === 'banned') {
          showToast(t('lounge.bannedError'));
        } else if (err.code === 'invalid_message') {
          showToast(t('lounge.errorEmpty'));
        } else if (err.code === 'message_too_long') {
          showToast(t('lounge.errorLong'));
        } else if (err.code === 'spam_detected') {
          showToast(t('lounge.errorSpam'));
        } else if (err.code === 'link_not_allowed') {
          showToast(t('common.linkNotAllowed'));
        } else {
          showToast(t('lounge.sendError'));
        }
      });
  }

  // ---- room invite (viral loop for locked rooms) ---------------------------
  function inviteLinkFor(code) {
    var base = '';
    try { base = window.location.origin + window.location.pathname; } catch (e) { base = ''; }
    if (!/^https?:/i.test(base)) base = String(window.location.href || '').split('?')[0].split('#')[0];
    return base + '?room=' + encodeURIComponent(code);
  }

  function copyInvite() {
    if (!chat || !chat.room || !chat.room.code) return;
    var rm = chat.room;
    var remain = Math.max(0, rm.threshold - rm.participants);
    var link = inviteLinkFor(rm.code);
    var text = t('room.inviteShare', { country: countryName(rm.code), remain: formatNumber(remain), link: link });
    lastCopiedText = text;
    window.__apexLastCopied = text;
    copyText(text).then(function () { showToast(t('room.inviteCopied')); })
      .catch(function () { showToast(t('receipt.copyFailed')); });
  }

  // ---- render: hall of fame ------------------------------------------------
  function renderHall() {
    if (!state) return;
    var list = state.hall_of_fame || [];
    $('#hallCount').textContent = t('hall.archivedCount', { count: formatNumber(list.length) });
    var html = '<div class="hall-current">'
      + '<span class="hall-label">' + esc(t('header.season', { season: pad2(state.season), week: pad2(state.week) })) + '</span>'
      + '<span class="live-chip caps">' + esc(t('hall.live')) + '</span>'
      + '</div>';
    list.forEach(function (h) {
      var key = h.season + '-' + h.week;
      var open = !!hallOpen[key];
      var champ = h.champion
        ? '<span class="flag" aria-hidden="true">' + flagEmoji(h.champion.code) + '</span><span class="hall-champ-name">' + esc(countryName(h.champion.code)) + '</span>'
        : '';
      html += '<div class="hall-item' + (open ? ' is-open' : '') + '" data-hall="' + esc(key) + '">'
        + '<button class="hall-head" type="button" data-hall-toggle="' + esc(key) + '" aria-expanded="' + (open ? 'true' : 'false') + '" aria-label="' + esc(t(open ? 'hall.collapse' : 'hall.expand')) + '">'
        + '<div class="hall-head-main">'
        + '<span class="hall-label">' + esc(t('header.season', { season: pad2(h.season), week: pad2(h.week) })) + '</span>'
        + '<span class="hall-champ"><span class="hall-champ-label caps">' + esc(t('hall.champion')) + '</span>' + champ + '</span>'
        + '</div>'
        + '<div class="hall-side">'
        + '<span class="hall-pool-wrap"><span class="hall-pool-label caps">' + esc(t('hall.pool')) + '</span><span class="hall-pool">' + esc(formatMoney(h.total_pool)) + '</span></span>'
        + '<svg class="hall-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>'
        + '</div></button>'
        + '<div class="hall-detail"' + (open ? '' : ' hidden') + '>'
        + '<div class="hall-detail-title caps">' + esc(t('hall.top10Title')) + '</div>'
        + '<div class="hall-cols caps"><span>' + esc(t('hall.rankCol')) + '</span><span>' + esc(t('hall.patronCol')) + '</span><span>' + esc(t('hall.countryCol')) + '</span><span>' + esc(t('hall.amountCol')) + '</span></div>';
      (h.top10 || []).forEach(function (p) {
        html += '<div class="hall-row' + (p.rank <= 3 ? ' is-top' : '') + '">'
          + '<span class="rank">' + pad2(p.rank) + '</span>'
          + '<span class="h-name" dir="auto">' + esc(p.nickname) + '</span>'
          + '<span class="h-country"><span class="flag" aria-hidden="true">' + flagEmoji(p.country) + '</span><span class="h-country-name">' + esc(countryName(p.country)) + '</span></span>'
          + '<span class="h-amount">' + esc(formatMoney(p.amount)) + '</span>'
          + '</div>';
      });
      html += '</div></div>';
    });
    $('#hallList').innerHTML = html;
  }

  // ---- render: pass --------------------------------------------------------
  function renderPass() {
    if (!state) return;
    var v = state.viewer;
    var status = $('#profileStatus');
    var detail = $('#profileDetail');
    status.classList.remove('is-vip');
    var streakN = Number(v.streak_seasons) || 0;
    var streakChip = '<span class="profile-streak">' + esc(streakN > 0 ? t('pass.profileStreak', { n: streakN }) : t('pass.profileStreakZero')) + '</span>';
    if (v.mode === 'spectator') {
      status.textContent = t('pass.profileSpectator');
      detail.innerHTML = streakChip;
    } else {
      if (v.mode === 'vip') {
        status.textContent = t('pass.profileVip', { rank: v.rank });
        status.classList.add('is-vip');
      } else {
        status.textContent = t('pass.profileParticipant', { rank: v.rank });
      }
      var badgeName = badgeForAmount(v.amount);
      detail.innerHTML = '<span>' + esc(t('pass.profileNick', { name: v.nickname })) + '</span>'
        + '<span>' + esc(t('pass.profileCountry', { country: countryName(v.country) })) + '</span>'
        + '<span>' + esc(t('pass.profileAmount', { amount: formatMoney(v.amount) })) + '</span>'
        + (badgeName ? '<span class="profile-badge">' + badgeChip(badgeName) + '</span>' : '')
        + streakChip;
    }
    renderSeasonCard();
    if (lastWaitlist) {
      var ws = $('#waitlistSuccess');
      ws.hidden = false;
      ws.textContent = t('pass.waitlistSuccess', { position: formatNumber(lastWaitlist.position) });
      $('#waitlistForm').hidden = true;
    }
  }

  // ---- render: all ---------------------------------------------------------
  function fillCountrySelect(sel, selected) {
    if (!sel || !state) return;
    if (selected === undefined || selected === null) selected = sel.value;
    var items = state.country_catalog.map(function (c) { return { code: c.code, name: countryName(c.code) }; });
    var collator = null;
    try { collator = new Intl.Collator(fmtLocale()); } catch (e) { collator = null; }
    items.sort(function (a, b) { return collator ? collator.compare(a.name, b.name) : (a.name < b.name ? -1 : 1); });
    var html = '<option value="">' + esc(t('boost.countryPh')) + '</option>';
    html += items.map(function (it) {
      return '<option value="' + esc(it.code) + '">' + esc(flagEmoji(it.code) + ' ' + it.name) + '</option>';
    }).join('');
    sel.innerHTML = html;
    var ok = selected && items.some(function (it) { return it.code === selected; });
    sel.value = ok ? selected : '';
  }

  function renderAll() {
    if (!state) return;
    rooms = state.rooms || rooms;
    renderHeader();
    renderEditorial();
    renderRooms();
    renderRankings();
    renderHall();
    renderPass();
    fillCountrySelect($('#bCountry'), $('#bCountry').value);
    fillCountrySelect($('#wCountry'), $('#wCountry').value);
    if (tab === 'lounge') renderLounge();
    if (tab === 'feed') renderFeed();
    if (lastReceipt) renderReceipt();
    tickCountdown();
  }

  // ---- tabs ----------------------------------------------------------------
  function setTab(name) {
    if (['rankings', 'feed', 'lounge', 'hall', 'pass'].indexOf(name) < 0) return;
    tab = name;
    hideToast();
    $$('.tab').forEach(function (b) {
      var on = b.getAttribute('data-tab') === name;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $$('.panel').forEach(function (p) { p.hidden = p.getAttribute('data-panel') !== name; });
    $('#dock').hidden = name !== 'rankings';
    $('#view').scrollTop = 0;
    stopChatPolling();
    if (name === 'lounge') {
      if (!chat) {
        $('#chatList').innerHTML = '<div class="chat-empty">' + esc(t('common.loading')) + '</div>';
      } else {
        renderLounge();
      }
      renderRooms();
      loadChat();
      startChatPolling();
    }
    if (name === 'feed') {
      if (!feed) $('#feedList').innerHTML = '<div class="chat-empty">' + esc(t('common.loading')) + '</div>';
      renderFeed();
      loadFeed();
    }
    if (name === 'hall') renderHall();
    if (name === 'pass') renderPass();
    if (name === 'rankings') renderRankings();
  }

  // ---- sheets --------------------------------------------------------------
  // Sheets can stack (e.g. the weekly-reset confirm opened on top of the operator console).
  var sheetStack = [];
  function openSheet(id, keepBelow) {
    var el = document.getElementById(id);
    if (!el) return;
    if (!keepBelow) {
      sheetStack.slice().forEach(function (sid) { if (sid !== id) closeSheet(sid); });
    }
    hideToast();
    if (!keepBelow || !sheetStack.length) lastFocus = document.activeElement;
    el.hidden = false;
    if (sheetStack.indexOf(id) < 0) sheetStack.push(id);
    el.style.zIndex = String(60 + (sheetStack.length - 1) * 4);
    openSheetId = id;
  }
  function closeSheet(id) {
    var el = document.getElementById(id);
    if (!el) return;
    el.hidden = true;
    el.style.zIndex = '';
    var idx = sheetStack.indexOf(id);
    if (idx >= 0) sheetStack.splice(idx, 1);
    if (openSheetId === id) openSheetId = sheetStack.length ? sheetStack[sheetStack.length - 1] : null;
    if (!sheetStack.length && lastFocus && lastFocus.focus) {
      try { lastFocus.focus(); } catch (e) { /* ignore */ }
    }
  }

  // ---- boost flow ----------------------------------------------------------
  function setTier(amt, runPreview) {
    boostAmount = amt;
    selectedTier = amt;
    $$('#tiers .tier').forEach(function (b) {
      b.classList.toggle('is-active', Number(b.getAttribute('data-amount')) === amt);
    });
    var custom = $('#bCustom');
    if (custom) custom.value = '';
    if (runPreview !== false) updatePreview();
  }

  function setCustom(val, runPreview) {
    selectedTier = null;
    $$('#tiers .tier').forEach(function (b) { b.classList.remove('is-active'); });
    var n = parseInt(val, 10);
    boostAmount = isNaN(n) ? 0 : n;
    if (runPreview !== false) updatePreview();
  }

  function resetPreviewPanel() {
    $('#pvInd').textContent = '—';
    $('#pvIndSub').textContent = '';
    $('#pvCountry').textContent = '—';
    $('#pvCountrySub').textContent = '';
    $('#pvVip').textContent = '';
    $('#pvOvertake').textContent = '';
    var pr = $('#pvRoom');
    if (pr) pr.textContent = '';
    var pj = $('#pvJump');
    if (pj) { pj.textContent = ''; pj.className = 'pv-jump num'; }
    var pb = $('#pvBadge');
    if (pb) { pb.hidden = true; pb.innerHTML = ''; }
    var ps = $('#pvStreak');
    if (ps) ps.textContent = streakText(state && state.viewer);
  }

  var tierEstSeq = 0;
  var tierEstTimer = null;
  function paintTierEstimates(list) {
    var map = {};
    (list || []).forEach(function (e) { map[Number(e.amount)] = e; });
    $$('#tiers .tier').forEach(function (b) {
      var amt = Number(b.getAttribute('data-amount'));
      var j = b.querySelector('.tier-jump');
      if (!j) return;
      var e = map[amt];
      if (!e) { j.textContent = ''; j.classList.remove('is-up'); return; }
      var delta = Number(e.delta) || 0;
      if (delta > 0) { j.textContent = '+' + delta; j.classList.add('is-up'); }
      else { j.textContent = '#' + e.rank; j.classList.remove('is-up'); }
    });
  }
  function loadTierEstimates() {
    clearTimeout(tierEstTimer);
    tierEstTimer = setTimeout(function () {
      if (!state) return;
      var nick = ($('#bNick').value || '').trim();
      var cc = $('#bCountry').value;
      if (!cc) { paintTierEstimates(null); return; }
      var seq = ++tierEstSeq;
      api('/api/boost/estimates', {
        method: 'POST',
        body: JSON.stringify({ client_id: clientId, nickname: nick, country: cc, amounts: TIERS })
      }).then(function (res) {
        if (seq !== tierEstSeq) return;
        paintTierEstimates(res.estimates || []);
      }).catch(function () {
        if (seq === tierEstSeq) paintTierEstimates(null);
      });
    }, 120);
  }

  function renderBoostTarget() {
    var el = $('#boostTarget');
    if (!el) return;
    if (!boostTarget) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    el.innerHTML = '<span class="bt-ico" aria-hidden="true">\u2197</span><span class="bt-text">' + esc(t('boost.overtakeTarget', { name: boostTarget.name, amount: formatMoney(boostTarget.amount) })) + '</span>';
  }

  function openBoost(prefillAmount, opts) {
    if (!state) return;
    var o = opts || {};
    var v = state.viewer;
    var nick = v.nickname || identity.nickname || '';
    var cc = o.country || v.country || identity.country || '';
    var motto = (v.mode !== 'spectator' ? (v.motto || '') : '') || identity.motto || '';
    fillCountrySelect($('#bCountry'), cc);
    $('#bCountry').value = cc || '';
    $('#bNick').value = nick;
    $('#bMotto').value = motto;
    hideError('#boostError');
    resetPreviewPanel();
    boostTarget = o.targetName ? { name: o.targetName, amount: o.targetAmount || 0 } : null;
    renderBoostTarget();

    var amt = prefillAmount ? Number(prefillAmount) : (boostAmount || 100);
    if (!amt || amt < MIN_AMOUNT) amt = MIN_AMOUNT;
    if (amt > MAX_AMOUNT) amt = MAX_AMOUNT;
    if (TIERS.indexOf(amt) >= 0) {
      setTier(amt, false);
    } else {
      $('#bCustom').value = amt;
      setCustom(amt, false);
    }
    updatePreview();
    loadTierEstimates();
    openSheet('sheetBoost');
    setTimeout(function () {
      try {
        var target = !$('#bNick').value ? $('#bNick') : (!$('#bCountry').value ? $('#bCountry') : $('#bCustom'));
        if (target && target.focus) target.focus();
      } catch (e) { /* ignore */ }
    }, 80);
  }

  function updatePreview() {
    if (!state) return;
    var nick = ($('#bNick').value || '').trim();
    var cc = $('#bCountry').value;
    var amt = boostAmount;
    hideError('#boostError');
    var lbl = $('#boostPayLabel');
    lbl.textContent = amt >= MIN_AMOUNT && amt <= MAX_AMOUNT
      ? t('boost.payButton', { amount: formatMoney(amt) })
      : t('boost.payButton', { amount: '—' });

    var seq = ++previewSeq;
    clearTimeout(previewTimer);
    loadTierEstimates();
    if (!nick || nick.length < 2 || !cc || !amt || amt < MIN_AMOUNT || amt > MAX_AMOUNT) {
      resetPreviewPanel();
      return;
    }
    previewTimer = setTimeout(function () {
      api('/api/boost/preview', {
        method: 'POST',
        body: JSON.stringify({ client_id: clientId, nickname: nick, country: cc, amount: amt })
      }).then(function (res) {
        if (seq !== previewSeq) return;
        renderPreview(res.projection);
      }).catch(function (err) {
        if (seq !== previewSeq) return;
        var map = {
          invalid_nickname: 'boost.errorNickname',
          nickname_taken: 'boost.errorNicknameTaken',
          nickname_blocked: 'boost.errorNicknameBlocked',
          invalid_country: 'boost.errorCountry',
          invalid_amount: 'boost.errorAmount',
          invalid_client_id: 'boost.errorClient',
          link_not_allowed: 'common.linkNotAllowed'
        };
        if (map[err.code]) showError('#boostError', t(map[err.code]));
      });
    }, 140);
  }

  function renderPreview(p) {
    $('#pvInd').textContent = '#' + p.rank;
    $('#pvIndSub').textContent = p.is_new
      ? t('boost.previewNew')
      : (p.prev_rank && p.prev_rank !== p.rank ? ('#' + p.prev_rank + ' → #' + p.rank) : '');
    $('#pvCountry').textContent = '#' + p.country_rank;
    $('#pvCountrySub').textContent = (p.prev_country_rank && p.prev_country_rank !== p.country_rank)
      ? ('#' + p.prev_country_rank + ' → #' + p.country_rank) : '';
    var pj = $('#pvJump');
    if (pj) {
      var delta = (p.prev_rank != null && p.prev_rank > p.rank) ? (p.prev_rank - p.rank) : 0;
      pj.textContent = delta > 0
        ? t('boost.jumpUp', { n: delta, rank: p.rank })
        : (p.is_new ? t('boost.jumpNew', { rank: p.rank }) : t('boost.jumpStay', { rank: p.rank }));
      pj.className = 'pv-jump num' + (delta > 0 ? ' is-up' : '');
    }
    var pb = $('#pvBadge');
    if (pb) {
      var bg = badgeForAmount(p.new_total_amount != null ? p.new_total_amount : p.amount);
      if (bg) {
        var pieces = t('boost.badgeLabel', { badge: '|B|' }).split('|B|');
        pb.innerHTML = '<span class="pv-badge-label">' + esc(pieces[0] || '') + badgeChip(bg) + esc(pieces[1] || '') + '</span>';
        pb.hidden = false;
      } else {
        pb.hidden = true;
        pb.innerHTML = '';
      }
    }
    var ps = $('#pvStreak');
    if (ps) ps.textContent = streakText(state && state.viewer);
    var vip = $('#pvVip');
    if (p.is_vip) {
      vip.textContent = p.vip_unlocked_now ? t('boost.previewVipUnlock') : t('boost.previewVipKeep');
      vip.classList.add('pv-note-gold');
    } else {
      var shortfall = Math.max(0, p.entry_amount - p.new_total_amount);
      vip.textContent = t('boost.previewVipShort', { amount: formatMoney(shortfall) });
    }
    var ot = $('#pvOvertake');
    if (p.overtaken && p.overtaken.length) {
      ot.textContent = t('boost.previewOvertake', { country: countryName(p.overtaken[0].code) });
    } else {
      ot.textContent = t('boost.previewNoOvertake');
    }
    var pr = $('#pvRoom');
    if (pr) {
      if (!p.room_country) {
        pr.textContent = '';
      } else {
        var need = (state && state.open_threshold) || OPEN_THRESHOLD_DEFAULT;
        var vars = { country: countryName(p.room_country), n: formatNumber(p.room_participants), need: formatNumber(need) };
        pr.textContent = p.room_opens_now ? t('boost.previewRoomOpen', vars) : t('boost.previewRoomProgress', vars);
      }
    }
  }

  function submitBoost(ev) {
    ev.preventDefault();
    var nick = ($('#bNick').value || '').trim();
    var cc = $('#bCountry').value;
    var motto = ($('#bMotto').value || '').trim();
    var amt = boostAmount;
    hideError('#boostError');
    if (!nick || nick.length < 2 || nick.length > 20) { showError('#boostError', t('boost.errorNickname')); return; }
    if (!cc) { showError('#boostError', t('boost.errorCountry')); return; }
    if (!amt || amt < MIN_AMOUNT || amt > MAX_AMOUNT) { showError('#boostError', t('boost.errorAmount')); return; }
    if (motto.length > 60) { showError('#boostError', t('boost.errorMotto')); return; }

    var btn = $('#boostPay');
    btn.disabled = true;
    api('/api/boost', {
      method: 'POST',
      body: JSON.stringify({ client_id: clientId, nickname: nick, country: cc, motto: motto, amount: amt, demo: true })
    }).then(function (res) {
      btn.disabled = false;
      identity = { nickname: nick, country: cc, motto: motto };
      storeSet('apex10_identity_v1', JSON.stringify(identity));
      state = res.state;
      clockOffset = new Date(state.server_time).getTime() - Date.now();
      rooms = state.rooms || rooms;
      boostTarget = null;
      renderBoostTarget();
      renderAll();
      closeSheet('sheetBoost');
      if (res.receipt) {
        var rec = res.receipt;
        if (rec.prev_rank != null && rec.rank < rec.prev_rank) {
          celebrate(t('rank.overtakeSuccess', { from: rec.prev_rank, to: rec.rank }));
        } else if (rec.prev_country_rank != null && rec.country_rank < rec.prev_country_rank) {
          celebrate(t('rank.overtakeSuccessCountry', { from: rec.prev_country_rank, to: rec.country_rank }));
        }
      }
      openReceipt(res.receipt);
      if (tab === 'lounge') loadChat();
    }).catch(function (err) {
      btn.disabled = false;
      var map = {
        invalid_nickname: 'boost.errorNickname',
        nickname_taken: 'boost.errorNicknameTaken',
        nickname_blocked: 'boost.errorNicknameBlocked',
        invalid_country: 'boost.errorCountry',
        invalid_motto: 'boost.errorMotto',
        invalid_amount: 'boost.errorAmount',
        invalid_client_id: 'boost.errorClient',
        link_not_allowed: 'common.linkNotAllowed'
      };
      showError('#boostError', t(map[err.code] || 'common.error'));
    });
  }

  // ---- receipt -------------------------------------------------------------
  function openReceipt(receipt) {
    lastReceipt = receipt;
    renderReceipt();
    openSheet('sheetReceipt');
  }

  function receiptVipLine(r) {
    if (r.is_vip) return t('receipt.vipSeat');
    return t('rank.gapVip', { amount: formatMoney(Math.max(0, r.entry_amount - r.total_amount)) });
  }

  function renderReceipt() {
    if (!lastReceipt) return;
    var r = lastReceipt;
    var cName = countryName(r.country);
    var html = ''
      + '<div class="bc-top"><span class="bc-brand" id="bcBrand">CROWNRANK</span><span class="bc-kicker caps">' + esc(t('receipt.kicker')) + '</span></div>'
      + '<div class="bc-season caps">' + esc(t('header.season', { season: pad2(r.season), week: pad2(r.week) })) + '</div>'
      + '<div class="bc-rank" dir="ltr"><span class="bc-hash">#</span><span class="bc-ranknum">' + esc(String(r.rank)) + '</span></div>'
      + '<div class="bc-rank-label caps">' + esc(t('receipt.rankLabel')) + '</div>'
      + '<div class="bc-divider"></div>'
      + '<div class="bc-grid">'
      + '<div class="bc-cell"><span class="bc-label caps">' + esc(t('receipt.member')) + '</span><span class="bc-val" dir="auto">' + esc(r.nickname) + '</span></div>'
      + '<div class="bc-cell"><span class="bc-label caps">' + esc(t('receipt.countryLabel')) + '</span><span class="bc-val">' + esc(flagEmoji(r.country) + ' ' + cName) + '</span><span class="bc-sub">' + esc(t('receipt.countryRank') + ' · #' + r.country_rank) + '</span></div>'
      + '<div class="bc-cell"><span class="bc-label caps">' + esc(t('receipt.amountLabel')) + '</span><span class="bc-val serif">' + esc(formatMoney(r.amount)) + '</span></div>'
      + '<div class="bc-cell"><span class="bc-label caps">' + esc(t('receipt.totalLabel')) + '</span><span class="bc-val serif">' + esc(formatMoney(r.total_amount)) + '</span></div>'
      + '</div>'
      + (r.motto ? '<p class="bc-motto" dir="auto">\u201C' + esc(r.motto) + '\u201D</p>' : '')
      + '<div class="bc-bottom">'
      + '<span class="bc-vip caps' + (r.is_vip ? '' : ' is-off') + '">' + esc(receiptVipLine(r)) + '</span>'
      + '<span class="bc-verified caps">' + esc(t('receipt.verified')) + '</span>'
      + '</div>'
      + '<div class="bc-cardid">' + esc(r.card_id) + '</div>';
    $('#bcInner').innerHTML = html;
    $('#rcCutoff').textContent = t('receipt.nextCutoff', { amount: formatMoney(r.vip_cutoff) });
  }

  function shareTextFor(r) {
    if (!r) return '';
    var key = r.is_vip ? 'receipt.shareTextVip' : 'receipt.shareText';
    var bg = badgeForAmount(r.total_amount != null ? r.total_amount : r.amount);
    return t(key, {
      rank: r.rank,
      country: countryName(r.country),
      countryRank: r.country_rank,
      amount: formatMoney(r.amount),
      badge: bg ? t(BADGE_KEYS[bg]) : '',
      url: siteUrl()
    });
  }

  function siteUrl() {
    try {
      var p = window.location.pathname || '/';
      if (/\/index\.html$/.test(p)) p = p.replace(/index\.html$/, '');
      else if (!/\/$/.test(p)) p = p.replace(/\/[^/]*$/, '/');
      if (!p) p = '/';
      return window.location.origin + p;
    } catch (e) { return ''; }
  }

  function challengeText() {
    var url = siteUrl();
    var cs = state && state.countries;
    if (cs && cs.length >= 2) {
      return t('share.challenge', {
        country: countryName(cs[0].code),
        country2: countryName(cs[1].code),
        gap: formatMoney(Math.max(0, Number(cs[0].amount) - Number(cs[1].amount))),
        url: url
      });
    }
    return t('share.fallback', { url: url });
  }

  // One-tap Share / Copy Challenge: navigator.share when available, clipboard fallback.
  function runShare(text, okKey) {
    lastCopiedText = text;
    window.__apexLastCopied = text;
    function copied() { showToast(t(okKey || 'share.copied')); }
    function failed() { showToast(t('share.failed')); }
    try {
      if (navigator.share && typeof navigator.share === 'function') {
        return Promise.resolve(navigator.share({ text: text })).then(function () { showToast(t('share.shared')); })
          .catch(function (err) {
            if (err && err.name === 'AbortError') return;
            return copyText(text).then(copied).catch(failed);
          });
      }
    } catch (e) { /* fall through to clipboard copy */ }
    return copyText(text).then(copied).catch(failed);
  }

  function renderSeasonCard() {
    var el = $('#seasonCardBody');
    if (!el || !state) return;
    var v = state.viewer;
    var joined = v.mode !== 'spectator';
    var total = joined ? Number(v.amount) || 0 : 0;
    var streakN = Number(v.streak_seasons) || 0;
    var rankTxt = joined ? '#' + v.rank : '\u2014';
    var html = '<div class="sc-grid">'
      + '<div class="sc-cell"><span class="sc-label caps">' + esc(t('pass.seasonRank')) + '</span><span class="sc-val num">' + esc(rankTxt) + '</span></div>'
      + '<div class="sc-cell"><span class="sc-label caps">' + esc(t('pass.seasonPoints')) + '</span><span class="sc-val num">' + esc(formatMoney(total)) + '</span></div>'
      + '<div class="sc-cell"><span class="sc-label caps">' + esc(t('pass.seasonStreak')) + '</span><span class="sc-val num">' + esc(formatNumber(streakN)) + '</span></div>'
      + '</div>';
    var earned = badgeForAmount(total);
    var order = ['bronze', 'silver', 'gold', 'crown'];
    var thresholds = { bronze: 5, silver: 25, gold: 100, crown: 500 };
    html += '<div class="sc-badges-title caps">' + esc(t('pass.seasonBadges')) + '</div><div class="sc-badges">';
    order.forEach(function (name) {
      var on = !!earned && order.indexOf(earned) >= order.indexOf(name);
      html += '<span class="sc-badge tb-' + name + (on ? ' is-earned' : ' is-locked') + '" title="' + esc(on ? t(BADGE_KEYS[name]) : t('pass.seasonLocked', { amount: formatMoney(thresholds[name]) })) + '">'
        + '<span class="tb-ico" aria-hidden="true">' + BADGE_ICONS[name] + '</span>'
        + '<span class="sc-badge-name">' + esc(t(BADGE_KEYS[name])) + '</span>'
        + '</span>';
    });
    html += '</div>';
    if (!joined) {
      html += '<button class="btn-gold btn-small sc-cta" id="seasonBoostBtn" type="button">' + esc(t('rank.boostCta')) + '</button>';
    }
    el.innerHTML = html;
  }

  function legacyCopy(text) {
    return new Promise(function (resolve, reject) {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-1000px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.style.left = '0';
        ta.style.fontSize = '16px';
        ta.focus();
        ta.select();
        try { ta.setSelectionRange(0, text.length); } catch (e2) { /* iOS needs an explicit range */ }
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (e3) { ok = false; }
        document.body.removeChild(ta);
        if (ok) resolve(); else reject(new Error('copy failed'));
      } catch (e) { reject(e); }
    });
  }

  // Clipboard API needs a secure context; iOS WKWebView can expose it and still
  // reject. Always fall back to the legacy execCommand copy, and never throw
  // synchronously.
  function copyText(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return Promise.resolve(navigator.clipboard.writeText(text)).then(function () { return true; }).catch(function () { return legacyCopy(text); });
      }
    } catch (e) { /* fall through to legacy copy */ }
    return legacyCopy(text);
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); return; }
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function fitText(ctx, text, maxWidth) {
    text = String(text == null ? '' : text);
    if (ctx.measureText(text).width <= maxWidth) return text;
    var out = text;
    while (out.length > 1 && ctx.measureText(out + '\u2026').width > maxWidth) out = out.slice(0, -1);
    return out + '\u2026';
  }

  function drawReceiptPng(r) {
    var W = 1080;
    var H = 1350;
    var c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    var ctx = c.getContext('2d');
    var sans = '-apple-system, "Liberation Sans", "FreeSans", "DejaVu Sans", sans-serif';
    var serif = 'Georgia, "Liberation Serif", "FreeSerif", serif';
    try { ctx.direction = 'ltr'; } catch (e) { /* ignore */ }

    // Background + champagne glow
    ctx.fillStyle = '#0B0B0C';
    ctx.fillRect(0, 0, W, H);
    var g = ctx.createRadialGradient(900, 110, 30, 900, 110, 800);
    g.addColorStop(0, 'rgba(200,169,107,0.24)');
    g.addColorStop(0.55, 'rgba(200,169,107,0.05)');
    g.addColorStop(1, 'rgba(200,169,107,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    var g2 = ctx.createRadialGradient(120, 1260, 20, 120, 1260, 560);
    g2.addColorStop(0, 'rgba(200,169,107,0.10)');
    g2.addColorStop(1, 'rgba(200,169,107,0)');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, W, H);

    // Double hairline border
    ctx.strokeStyle = 'rgba(226,201,146,0.8)';
    ctx.lineWidth = 3;
    roundRectPath(ctx, 44, 44, W - 88, H - 88, 38);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(200,169,107,0.28)';
    ctx.lineWidth = 1.5;
    roundRectPath(ctx, 62, 62, W - 124, H - 124, 28);
    ctx.stroke();

    var padX = 104;
    var innerW = W - padX * 2;
    ctx.textBaseline = 'alphabetic';
    try { ctx.letterSpacing = '8px'; } catch (e) { /* ignore */ }

    // Brand row
    ctx.textAlign = 'left';
    ctx.fillStyle = '#F4F1EA';
    ctx.font = '400 56px ' + serif;
    ctx.fillText('CROWNRANK', padX, 172);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#C8A96B';
    ctx.font = '600 21px ' + sans;
    try { ctx.letterSpacing = '5px'; } catch (e) { /* ignore */ }
    ctx.fillText(fitText(ctx, t('receipt.kicker').toUpperCase(), innerW * 0.5), W - padX, 168);

    // Season
    ctx.textAlign = 'left';
    ctx.fillStyle = '#66625A';
    ctx.font = '500 22px ' + sans;
    try { ctx.letterSpacing = '6px'; } catch (e) { /* ignore */ }
    ctx.fillText(t('header.season', { season: pad2(r.season), week: pad2(r.week) }), padX, 250);

    // Rank
    try { ctx.letterSpacing = '0px'; } catch (e) { /* ignore */ }
    ctx.fillStyle = '#C8A96B';
    ctx.font = '400 60px ' + serif;
    ctx.fillText('#', padX, 452);
    ctx.fillStyle = '#E2C992';
    ctx.font = '400 236px ' + serif;
    try { ctx.letterSpacing = '-4px'; } catch (e) { /* ignore */ }
    ctx.fillText(String(r.rank), padX + 58, 490);
    try { ctx.letterSpacing = '5px'; } catch (e) { /* ignore */ }
    ctx.fillStyle = '#9A958B';
    ctx.font = '500 22px ' + sans;
    ctx.fillText(fitText(ctx, t('receipt.rankLabel').toUpperCase(), innerW), padX, 566);

    // Divider
    ctx.fillStyle = 'rgba(200,169,107,0.3)';
    ctx.fillRect(padX, 614, innerW, 2);

    // 2 × 2 grid
    var gap = 44;
    var colW = (innerW - gap) / 2;
    var cells = [
      [t('receipt.member'), r.nickname, false],
      [t('receipt.countryRank'), flagEmoji(r.country) + ' ' + countryName(r.country) + ' · #' + r.country_rank, false],
      [t('receipt.amountLabel'), formatMoney(r.amount), true],
      [t('receipt.totalLabel'), formatMoney(r.total_amount), true]
    ];
    cells.forEach(function (cell, i) {
      var cx = padX + (i % 2) * (colW + gap);
      var cy = 696 + Math.floor(i / 2) * 150;
      try { ctx.letterSpacing = '4px'; } catch (e) { /* ignore */ }
      ctx.textAlign = 'left';
      ctx.fillStyle = '#66625A';
      ctx.font = '500 19px ' + sans;
      ctx.fillText(fitText(ctx, cell[0].toUpperCase(), colW), cx, cy);
      try { ctx.letterSpacing = '0px'; } catch (e) { /* ignore */ }
      if (cell[2]) {
        ctx.fillStyle = '#E2C992';
        ctx.font = '400 54px ' + serif;
      } else {
        ctx.fillStyle = '#F4F1EA';
        ctx.font = '500 34px ' + sans;
      }
      ctx.fillText(fitText(ctx, cell[1], colW), cx, cy + 64);
    });

    // Motto
    if (r.motto) {
      ctx.fillStyle = '#9A958B';
      ctx.font = 'italic 400 32px ' + serif;
      ctx.fillText(fitText(ctx, '\u201C' + r.motto + '\u201D', innerW), padX, 1026);
    }

    // Bottom
    ctx.fillStyle = 'rgba(244,241,234,0.08)';
    ctx.fillRect(padX, 1092, innerW, 2);
    try { ctx.letterSpacing = '4px'; } catch (e) { /* ignore */ }
    ctx.textAlign = 'left';
    ctx.fillStyle = r.is_vip ? '#C8A96B' : '#66625A';
    ctx.font = '600 22px ' + sans;
    ctx.fillText(fitText(ctx, (r.is_vip ? t('receipt.vipSeat') : receiptVipLine(r)).toUpperCase(), innerW * 0.62), padX, 1150);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#66625A';
    ctx.font = '500 19px ' + sans;
    ctx.fillText(t('receipt.verified'), W - padX, 1150);

    ctx.textAlign = 'left';
    try { ctx.letterSpacing = '3px'; } catch (e) { /* ignore */ }
    ctx.font = '400 18px ui-monospace, "Liberation Mono", "DejaVu Sans Mono", monospace';
    ctx.fillStyle = '#66625A';
    ctx.fillText(r.card_id + ' \u00B7 #CROWNRANK', padX, 1206);

    return new Promise(function (resolve) {
      try {
        c.toBlob(function (blob) {
          if (!blob) { resolve(false); return; }
          window.__apexLastPng = { width: W, height: H, bytes: blob.size, type: blob.type };
          try {
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = 'crownrank-' + r.card_id + '.png';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
          } catch (e) { /* blob link may be blocked in some webviews */ }
          resolve(true);
        }, 'image/png');
      } catch (e) { resolve(false); }
    });
  }

  // ---- language sheet ------------------------------------------------------
  function renderLangList(query) {
    var q = (query || '').trim().toLowerCase();
    var list = $('#langList');
    var items = LANGS.filter(function (l) {
      if (!q) return true;
      return (l.native + ' ' + l.english + ' ' + l.script + ' ' + l.code).toLowerCase().indexOf(q) >= 0;
    });
    if (!items.length) {
      list.innerHTML = '<li class="lang-empty">' + esc(t('lang.empty')) + '</li>';
      return;
    }
    list.innerHTML = items.map(function (l) {
      var active = l.code === lang;
      return '<li><button class="lang-item' + (active ? ' is-active' : '') + '" type="button" role="option" aria-selected="' + (active ? 'true' : 'false') + '" data-lang="' + esc(l.code) + '">'
        + '<span class="li-main"><span class="li-native" dir="auto">' + esc(l.native) + '</span>'
        + '<span class="li-en" dir="auto">' + esc(l.english + ' \u00B7 ' + l.script) + '</span></span>'
        + '<span class="li-side"><span class="li-code">' + esc(active ? t('lang.current') : l.short) + '</span>'
        + '<svg class="li-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>'
        + '</button></li>';
    }).join('');
  }

  function openLangSheet() {
    var s = $('#langSearch');
    s.value = '';
    renderLangList('');
    openSheet('sheetLang');
    setTimeout(function () {
      try { s.focus(); } catch (e) { /* ignore */ }
      var act = $('#langList .lang-item.is-active');
      if (act && act.scrollIntoView) { try { act.scrollIntoView({ block: 'center' }); } catch (e) { /* ignore */ } }
    }, 80);
  }

  // ---- waitlist ------------------------------------------------------------
  function submitWaitlist(ev) {
    ev.preventDefault();
    var contact = ($('#wContact').value || '').trim();
    var cc = $('#wCountry').value;
    var note = ($('#wNote').value || '').trim();
    hideError('#waitlistError');
    if (!contact) { showError('#waitlistError', t('pass.waitlistContactError')); return; }
    if (!cc) { showError('#waitlistError', t('pass.waitlistCountryError')); return; }
    if (note.length > 200) { showError('#waitlistError', t('pass.waitlistNoteError')); return; }
    var btn = $('#waitlistSubmit');
    btn.disabled = true;
    api('/api/waitlist', { method: 'POST', body: JSON.stringify({ contact: contact, country: cc, note: note }) })
      .then(function (res) {
        btn.disabled = false;
        lastWaitlist = res;
        renderPass();
        showToast(t('pass.waitlistSuccess', { position: formatNumber(res.position) }));
      })
      .catch(function (err) {
        btn.disabled = false;
        var map = {
          invalid_contact: 'pass.waitlistContactError',
          duplicate: 'pass.waitlistDuplicate',
          invalid_country: 'pass.waitlistCountryError',
          invalid_note: 'pass.waitlistNoteError'
        };
        showError('#waitlistError', t(map[err.code] || 'common.error'));
      });
  }

  // ---- season reset (operator console only) --------------------------------
  function doReset() {
    var btn = $('#resetConfirm');
    btn.disabled = true;
    api('/api/season/reset', { method: 'POST', body: JSON.stringify({ confirm: true, pin: adminPin }) })
      .then(function (res) {
        btn.disabled = false;
        state = res.state;
        clockOffset = new Date(state.server_time).getTime() - Date.now();
        hallOpen = {};
        if (res.archived) hallOpen[res.archived.season + '-' + res.archived.week] = true;
        chat = null;
        lastChatCount = -1;
        closeSheet('sheetReset');
        return refreshState().then(function () {
          if (tab === 'lounge') loadChat();
          showToast(t('hall.resetDone'));
          if (openSheetId === 'sheetAdmin') return refreshAdmin();
        });
      })
      .catch(function (err) {
        btn.disabled = false;
        if (err && err.code === 'admin_required') {
          adminPin = null;
          closeSheet('sheetAdmin');
          showToast(t('admin.pinError'));
        } else {
          showToast(t('common.error'));
        }
      });
  }

  // ---- operator console (DEMO PIN) -----------------------------------------
  function formatPercent(x, digits) {
    var d = digits == null ? 1 : digits;
    try {
      return new Intl.NumberFormat(fmtLocale(), { style: 'percent', minimumFractionDigits: d, maximumFractionDigits: d }).format(Number(x) || 0);
    } catch (e) {
      return (Math.round((Number(x) || 0) * 1000) / (10 * Math.pow(10, d - 1))).toFixed(d) + '%';
    }
  }

  function openAdminPin() {
    var inp = $('#adminPinInput');
    if (inp) inp.value = '';
    hideError('#adminPinError');
    openSheet('sheetAdminPin');
    setTimeout(function () {
      try { if (inp) inp.focus(); } catch (e) { /* ignore */ }
    }, 80);
  }

  function submitAdminPin(ev) {
    ev.preventDefault();
    var pin = ($('#adminPinInput').value || '').trim();
    hideError('#adminPinError');
    if (!/^\d{3,8}$/.test(pin)) { showError('#adminPinError', t('admin.pinError')); return; }
    var btn = $('#adminPinSubmit');
    btn.disabled = true;
    api('/api/admin/stats', { method: 'POST', body: JSON.stringify({ pin: pin, client_id: clientId }) })
      .then(function (data) {
        btn.disabled = false;
        adminPin = pin;
        adminStats = data;
        closeSheet('sheetAdminPin');
        renderAdmin();
        openSheet('sheetAdmin');
        setTimeout(function () {
          try { $('#sheetAdmin .x-btn').focus(); } catch (e) { /* ignore */ }
        }, 80);
      })
      .catch(function (err) {
        btn.disabled = false;
        showError('#adminPinError', t(err && err.code === 'admin_required' ? 'admin.pinError' : 'common.error'));
      });
  }

  function refreshAdmin() {
    if (!adminPin) return Promise.resolve();
    return api('/api/admin/stats', { method: 'POST', body: JSON.stringify({ pin: adminPin, client_id: clientId }) })
      .then(function (d) { adminStats = d; renderAdmin(); })
      .catch(function () { /* keep last view */ });
  }

  function renderAdmin() {
    var body = $('#adminBody');
    if (!body) return;
    var s = adminStats;
    if (!s) { body.innerHTML = '<div class="chat-empty">' + esc(t('common.loading')) + '</div>'; return; }
    var html = '';

    html += '<div class="adm-season"><span class="hall-label">' + esc(t('header.season', { season: pad2(s.season), week: pad2(s.week) })) + '</span>'
      + '<span class="live-chip caps">' + esc(t('hall.live')) + '</span></div>';

    html += '<div class="kpi-grid">'
      + '<div class="kpi kpi-gmv"><span class="kpi-label caps">' + esc(t('admin.kpiGmv')) + '</span>'
      + '<span class="kpi-val num" id="admGmv">' + esc(formatMoney(s.gmv)) + '</span>'
      + '<span class="kpi-sub">' + esc(t('admin.gmvNote', { boosts: formatMoney(s.boost_total), golden: formatMoney(s.golden_total) })) + '</span></div>'
      + '<div class="kpi"><span class="kpi-label caps">' + esc(t('admin.kpiFee')) + '</span><span class="kpi-val num">\u2212' + esc(formatMoney(s.fee)) + '</span></div>'
      + '<div class="kpi kpi-net"><span class="kpi-label caps">' + esc(t('admin.kpiNet')) + '</span><span class="kpi-val num" id="admNet">' + esc(formatMoney(s.net)) + '</span></div>'
      + '<div class="kpi"><span class="kpi-label caps">' + esc(t('admin.kpiPatrons')) + '</span><span class="kpi-val num" id="admPatrons">' + esc(formatNumber(s.patrons)) + '</span></div>'
      + '<div class="kpi"><span class="kpi-label caps">' + esc(t('admin.kpiConversion')) + '</span><span class="kpi-val num" id="admConv">' + esc(formatPercent(s.conversion, 1)) + '</span>'
      + '<span class="kpi-sub">' + esc(t('admin.conversionSub', { paid: formatNumber(s.patrons), visitors: formatNumber(s.visitors) })) + '</span></div>'
      + '<div class="kpi"><span class="kpi-label caps">' + esc(t('admin.kpiArppu')) + '</span><span class="kpi-val num" id="admArppu">' + esc(formatMoney(s.arppu)) + '</span></div>'
      + '</div>';
    if (s.trial_patrons) {
      html += '<p class="fine adm-trial">' + esc(t('admin.trialNote', { count: formatNumber(s.trial_patrons), amount: formatMoney(s.trial_total) })) + '</p>';
    }

    // Country revenue mix
    html += '<div class="adm-section"><h4 class="adm-h"><span>' + esc(t('admin.countryTitle')) + '</span></h4><div class="adm-bars">';
    var maxAmt = s.countries.length ? s.countries[0].amount : 1;
    s.countries.slice(0, 6).forEach(function (c) {
      html += '<div class="adm-bar-row">'
        + '<span class="adm-bar-name"><span class="flag" aria-hidden="true">' + flagEmoji(c.code) + '</span>' + esc(countryName(c.code)) + '</span>'
        + '<span class="adm-bar-track"><span class="adm-bar-fill" style="width:' + Math.max(4, Math.round((c.amount / maxAmt) * 100)) + '%"></span></span>'
        + '<span class="adm-bar-val num">' + esc(formatPercent(c.share, 1)) + '</span>'
        + '<span class="adm-bar-amt num">' + esc(formatMoney(c.amount)) + '</span>'
        + '</div>';
    });
    html += '</div></div>';

    // Moderation reports
    html += '<div class="adm-section"><h4 class="adm-h"><span>' + esc(t('admin.reportsTitle')) + '</span><span class="adm-badge num">' + esc(formatNumber(s.open_reports)) + '</span></h4>';
    if (!s.reports || !s.reports.length) {
      html += '<p class="fine">' + esc(t('admin.reportsEmpty')) + '</p>';
    } else {
      html += '<div class="adm-reports">';
      s.reports.slice(0, 8).forEach(function (r) {
        var open = r.status === 'open';
        var nickLower = String(r.message_nickname || '').toLowerCase();
        var banned = (s.banned || []).some(function (b) { return String(b).toLowerCase() === nickLower; });
        var reasonKey = r.reason === 'spam' ? 'admin.reasonSpam' : (r.reason === 'abuse' ? 'admin.reasonAbuse' : 'admin.reasonOther');
        var roomTag = r.room === 'global' ? t('room.global') : (r.room === 'feed' ? t('nav.feed') : countryName(r.room || ''));
        html += '<div class="adm-report' + (open ? ' is-open' : '') + '" data-report-row="' + esc(r.id) + '">'
          + '<div class="ar-top"><span class="ar-name" dir="auto">' + esc(r.message_nickname) + '</span>'
          + '<span class="ar-reason">' + esc(t(reasonKey)) + '</span>'
          + '<span class="ar-room">' + esc(roomTag) + '</span>'
          + '<span class="ar-status' + (open ? ' is-open' : '') + '">' + esc(t(open ? 'admin.statusOpen' : 'admin.statusResolved')) + '</span></div>'
          + '<p class="ar-text" dir="auto">' + esc(r.message_text) + '</p>'
          + (open ? '<div class="ar-actions">'
            + '<button class="adm-btn adm-btn-danger" type="button" data-adm-delete="' + esc(r.id) + '">' + esc(t('admin.deleteMsg')) + '</button>'
            + (banned
              ? '<button class="adm-btn" type="button" data-adm-unban="' + esc(r.message_nickname) + '">' + esc(t('admin.unbanUser')) + '</button>'
              : '<button class="adm-btn" type="button" data-adm-ban="' + esc(r.message_nickname) + '">' + esc(t('admin.banUser')) + '</button>')
            + '</div>' : '')
          + '</div>';
      });
      html += '</div>';
    }
    if (s.banned && s.banned.length) {
      html += '<div class="adm-banned"><span class="fine">' + esc(t('admin.bannedTitle')) + '</span>'
        + s.banned.map(function (b) {
          return '<button class="adm-chip" type="button" data-adm-unban="' + esc(b) + '">' + esc(b) + ' \u00B7 ' + esc(t('admin.unbanUser')) + '</button>';
        }).join('')
        + '</div><p class="fine">' + esc(t('admin.banNote')) + '</p>';
    }
    html += '</div>';

    // Weekly reset
    html += '<div class="adm-section adm-reset"><h4 class="adm-h"><span>' + esc(t('admin.resetTitle')) + '</span></h4>'
      + '<p class="fine">' + esc(t('admin.resetSub')) + '</p>'
      + '<button class="btn-ghost adm-reset-btn" id="adminResetBtn" type="button">' + esc(t('hall.resetBtn')) + '</button>'
      + '<p class="fine">' + esc(t('hall.resetNote')) + '</p></div>';

    // Waitlist
    html += '<div class="adm-section"><h4 class="adm-h"><span>' + esc(t('admin.waitlistTitle')) + '</span><span class="adm-badge num">' + esc(t('admin.waitlistCount', { count: formatNumber(s.waitlist_count) })) + '</span></h4>';
    if (!s.waitlist_count || !s.waitlist || !s.waitlist.length) {
      html += '<p class="fine">' + esc(t('admin.waitlistEmpty')) + '</p>';
    } else {
      html += '<div class="adm-wait">';
      s.waitlist.slice().reverse().slice(0, 6).forEach(function (w) {
        html += '<div class="adm-wait-row"><span class="aw-contact" dir="auto">' + esc(w.contact) + '</span>'
          + '<span class="aw-meta"><span class="flag" aria-hidden="true">' + flagEmoji(w.country) + '</span> ' + esc(countryName(w.country))
          + (w.note ? ' \u00B7 ' + esc(w.note) : '') + '</span></div>';
      });
      html += '</div>';
    }
    html += '</div>';

    html += '<p class="fine adm-foot">' + esc(t('pass.prodNote')) + '</p>';
    body.innerHTML = html;
  }

  function adminAction(path, payload, toastKey, btn, vars) {
    if (!adminPin) return;
    if (btn) btn.disabled = true;
    payload.pin = adminPin;
    payload.client_id = clientId;
    api(path, { method: 'POST', body: JSON.stringify(payload) })
      .then(function (data) {
        adminStats = data;
        renderAdmin();
        showToast(t(toastKey, vars || {}));
        if (tab === 'lounge') loadChat();
        if (tab === 'feed') loadFeed();
      })
      .catch(function (err) {
        if (btn) btn.disabled = false;
        if (err && err.code === 'admin_required') {
          adminPin = null;
          closeSheet('sheetAdmin');
          showToast(t('admin.pinError'));
        } else {
          showToast(t('common.error'));
        }
      });
  }

  // ---- spectator switch (test helper) -------------------------------------
  function newClientId() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID().replace(/-/g, '');
    var s = '';
    var chars = 'abcdef0123456789';
    for (var i = 0; i < 32; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }

  function switchSpectator() {
    clientId = newClientId();
    storeSet('apex10_client_id_v1', clientId);
    identity = { nickname: '', country: '', motto: '' };
    storeSet('apex10_identity_v1', '');
    chat = null;
    lastChatCount = -1;
    refreshState().then(function () {
      if (tab === 'lounge') loadChat();
      showToast(t('pass.profileResetDone'));
    }).catch(function () { showToast(t('common.networkError')); });
  }

  // ---- events --------------------------------------------------------------
  function bindEvents() {
    $('#langBtn').addEventListener('click', openLangSheet);
    $('#langSearch').addEventListener('input', function (e) { renderLangList(e.target.value); });
    $('#langList').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-lang]');
      if (!btn) return;
      setLanguage(btn.getAttribute('data-lang'));
      closeSheet('sheetLang');
    });

    $$('.tab').forEach(function (b) {
      b.addEventListener('click', function () { setTab(b.getAttribute('data-tab')); });
    });
    $$('.seg-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        var next = b.getAttribute('data-seg');
        if (next === seg) return;
        seg = next;
        renderRankings();
        $('#view').scrollTop = 0;
      });
    });

    $('#boostCta').addEventListener('click', function () { openBoost(); });
    $('#panel-rankings').addEventListener('click', function (e) {
      if (e.target.closest('#vsShare')) { e.preventDefault(); runShare(challengeText(), 'share.copied'); }
    });
    $('#seasonCard').addEventListener('click', function (e) {
      if (e.target.closest('#seasonBoostBtn')) openBoost();
    });
    $('#lockBtn').addEventListener('click', function () {
      if (!chat || !chat.room) return;
      var rm = chat.room;
      openBoost(rm.entry_amount, { country: rm.code || null });
    });
    $('#roomBar').addEventListener('click', function (e) {
      var chip = e.target.closest('[data-room]');
      if (!chip) return;
      selectRoom(chip.getAttribute('data-room'));
    });
    $('#goldenToggle').addEventListener('click', function () { setGolden(!goldenOn); });
    $('#trialBtn').addEventListener('click', runTrial);

    // Social feed
    $('#feedPostBtn').addEventListener('click', submitFeed);
    $('#feedPhoto').addEventListener('change', handleFeedPhoto);
    $('#feedPhotoRemove').addEventListener('click', clearFeedPhoto);
    $('#feedFilters').addEventListener('click', function (e) {
      var chip = e.target.closest('[data-feed-filter]');
      if (!chip) return;
      feedFilter = chip.getAttribute('data-feed-filter');
      renderFeed();
    });
    $('#feedList').addEventListener('click', function (e) {
      var like = e.target.closest('[data-feed-like]');
      if (like) {
        feedAction('/api/feed/like', { client_id: clientId, post_id: like.getAttribute('data-feed-like') }, null, like);
        return;
      }
      var greet = e.target.closest('[data-feed-greet]');
      if (greet) {
        var gp = feedPostById(greet.getAttribute('data-feed-greet'));
        if (gp) showToast(t('feed.greetSent', { name: gp.nickname }));
        return;
      }
      var del = e.target.closest('[data-feed-del]');
      if (del) {
        feedAction('/api/feed/delete', { client_id: clientId, post_id: del.getAttribute('data-feed-del') }, 'feed.deleted', del);
        return;
      }
      var rep = e.target.closest('[data-feed-rep]');
      if (rep) {
        api('/api/feed/report', { method: 'POST', body: JSON.stringify({ client_id: clientId, post_id: rep.getAttribute('data-feed-rep'), reason: 'other' }) })
          .then(function () { showToast(t('lounge.reported')); })
          .catch(function (err) { showToast(t(err && err.code === 'already_reported' ? 'lounge.alreadyReported' : 'common.error')); });
      }
    });
    $('#rlInvite').addEventListener('click', copyInvite);
    $('#rlJoin').addEventListener('click', function () {
      if (!chat || !chat.room || !chat.room.code) return;
      openBoost(10, { country: chat.room.code });
    });
    $('#rankBody').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-overtake]');
      if (!btn) return;
      openBoost(Number(btn.getAttribute('data-overtake')), {
        country: btn.getAttribute('data-overtake-country'),
        targetName: btn.getAttribute('data-overtake-name'),
        targetAmount: Number(btn.getAttribute('data-overtake-amount'))
      });
    });
    $('#boostForm').addEventListener('submit', submitBoost);
    $('#bNick').addEventListener('input', updatePreview);
    $('#bCountry').addEventListener('change', updatePreview);
    $('#bMotto').addEventListener('input', updatePreview);
    $('#tiers').addEventListener('click', function (e) {
      var btn = e.target.closest('.tier');
      if (!btn) return;
      setTier(Number(btn.getAttribute('data-amount')));
    });
    $('#bCustom').addEventListener('input', function (e) { setCustom(e.target.value); });

    $('#rcCopy').addEventListener('click', function () {
      if (!lastReceipt) return;
      runShare(shareTextFor(lastReceipt), 'receipt.copied');
    });
    $('#rcPng').addEventListener('click', function () {
      if (!lastReceipt) return;
      drawReceiptPng(lastReceipt).then(function (ok) {
        showToast(ok ? t('receipt.saved') : t('receipt.copyFailed'));
      });
    });
    $('#rcClose').addEventListener('click', function () { closeSheet('sheetReceipt'); });

    $('#resetConfirm').addEventListener('click', doReset);

    // Operator console (DEMO PIN) — reachable only from the restrained link in Pass.
    $('#adminLink').addEventListener('click', openAdminPin);
    $('#adminPinForm').addEventListener('submit', submitAdminPin);
    $('#adminBody').addEventListener('click', function (e) {
      var del = e.target.closest('[data-adm-delete]');
      if (del) {
        adminAction('/api/admin/report', { report_id: del.getAttribute('data-adm-delete'), action: 'delete' }, 'admin.deleted', del);
        return;
      }
      var ban = e.target.closest('[data-adm-ban]');
      if (ban) {
        var nb = ban.getAttribute('data-adm-ban');
        adminAction('/api/admin/user', { nickname: nb, action: 'ban' }, 'admin.banned', ban, { name: nb });
        return;
      }
      var unb = e.target.closest('[data-adm-unban]');
      if (unb) {
        var nu = unb.getAttribute('data-adm-unban');
        adminAction('/api/admin/user', { nickname: nu, action: 'unban' }, 'admin.unbanned', unb, { name: nu });
        return;
      }
      if (e.target.closest('#adminResetBtn')) {
        openSheet('sheetReset', true);
      }
    });

    $('#hallList').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-hall-toggle]');
      if (!btn) return;
      var key = btn.getAttribute('data-hall-toggle');
      hallOpen[key] = !hallOpen[key];
      renderHall();
    });

    $('#chatForm').addEventListener('submit', sendChat);
    $('#chatList').addEventListener('click', function (e) {
      var menu = e.target.closest('[data-menu]');
      if (menu) {
        var id = menu.getAttribute('data-menu');
        $$('.msg-actions').forEach(function (a) {
          a.hidden = a.getAttribute('data-actions') !== id ? true : !a.hidden ? true : false;
        });
        return;
      }
      var rep = e.target.closest('[data-report]');
      if (rep) {
        var mid = rep.getAttribute('data-report');
        api('/api/report', { method: 'POST', body: JSON.stringify({ client_id: clientId, message_id: mid, reason: 'other' }) })
          .then(function () { showToast(t('lounge.reported')); })
          .catch(function (err) {
            if (err.code === 'already_reported') showToast(t('lounge.alreadyReported'));
            else showToast(t('common.error'));
          });
        return;
      }
      var blk = e.target.closest('[data-block]');
      if (blk) {
        var nick = blk.getAttribute('data-block');
        api('/api/block', { method: 'POST', body: JSON.stringify({ client_id: clientId, nickname: nick }) })
          .then(function () {
            showToast(t('lounge.blockedToast', { name: nick }));
            return loadChat();
          })
          .catch(function () { showToast(t('common.error')); });
      }
    });
    $('#blockedBar').addEventListener('click', function (e) {
      var chip = e.target.closest('[data-unblock]');
      if (!chip) return;
      var nick = chip.getAttribute('data-unblock');
      api('/api/unblock', { method: 'POST', body: JSON.stringify({ client_id: clientId, nickname: nick }) })
        .then(function () {
          showToast(t('lounge.unblockedToast', { name: nick }));
          return loadChat();
        })
        .catch(function () { showToast(t('common.error')); });
    });

    $('#waitlistForm').addEventListener('submit', submitWaitlist);
    $('#spectatorBtn').addEventListener('click', switchSpectator);

    // Sheet close buttons & backdrops (delegated)
    document.addEventListener('click', function (e) {
      var closer = e.target.closest('[data-close]');
      if (closer) closeSheet(closer.getAttribute('data-close'));
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && openSheetId) closeSheet(openSheetId);
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && tab === 'lounge') loadChat();
    });
  }

  // ---- init ----------------------------------------------------------------
  function initClientId() {
    var saved = storeGet('apex10_client_id_v1');
    if (saved && /^[A-Za-z0-9_-]{8,64}$/.test(saved)) {
      clientId = saved;
    } else {
      clientId = newClientId();
      storeSet('apex10_client_id_v1', clientId);
    }
    try {
      var id = JSON.parse(storeGet('apex10_identity_v1') || 'null');
      if (id && typeof id === 'object') {
        identity = {
          nickname: String(id.nickname || ''),
          country: String(id.country || ''),
          motto: String(id.motto || '')
        };
      }
    } catch (e) { /* ignore */ }
  }

  function readDeepLinkRoom() {
    var raw = '';
    try {
      var qs = new URLSearchParams(window.location.search || '');
      raw = (qs.get('room') || '').trim();
    } catch (e) { raw = ''; }
    if (!raw) return null;
    if (raw.toLowerCase() === 'global') return 'global';
    if (/^[A-Za-z]{2}$/.test(raw)) return raw.toUpperCase();
    return null;
  }

  function init() {
    initClientId();
    lang = detectLang();
    langDef = langInfo(lang);
    pendingRoom = readDeepLinkRoom();
    applyStaticI18n();
    bindEvents();
    refreshState().catch(function () { showToast(t('common.networkError')); });
    countdownTimer = setInterval(tickCountdown, 500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // Small public surface for automated tests / debugging (read-only helpers).
  window.__apex10 = {
    get lang() { return lang; },
    get tab() { return tab; },
    get clientId() { return clientId; },
    get state() { return state; },
    get receipt() { return lastReceipt; },
    get copied() { return lastCopiedText; },
    get room() { return room; },
    get rooms() { return rooms; },
    get chat() { return chat; },
    get feed() { return feed; },
    get golden() { return goldenOn; },
    get admin() { return adminStats; },
    get adminUnlocked() { return !!adminPin; },
    resolveLang: resolveLang,
    setLanguage: setLanguage,
    t: t
  };
})();

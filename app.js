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

  var TIERS = [10, 50, 100, 500, 1000, 5000];
  var CHAT_POLL_MS = 5000;

  // ---- state ---------------------------------------------------------------
  var lang = 'ko';
  var langDef = LANGS[0] || { code: 'ko', rtl: false, short: 'KO' };
  var state = null;
  var clientId = '';
  var identity = { nickname: '', country: '', motto: '' };
  var tab = 'rankings';
  var seg = 'country';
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

  function tickCountdown() {
    if (!state) return;
    var reset = new Date(state.reset_at).getTime();
    var now = Date.now() + clockOffset;
    var remain = Math.max(0, Math.floor((reset - now) / 1000));
    var d = Math.floor(remain / 86400);
    var h = Math.floor((remain % 86400) / 3600);
    var m = Math.floor((remain % 3600) / 60);
    var s = remain % 60;
    var el = $('#countdown');
    if (el) el.textContent = t('time.countdown', { days: pad2(d), clock: pad2(h) + ':' + pad2(m) + ':' + pad2(s) });
    if (remain === 0 && !countdownReloading) {
      countdownReloading = true;
      setTimeout(function () { countdownReloading = false; refreshState().catch(function () {}); }, 1500);
    }
  }

  // ---- render: rankings ----------------------------------------------------
  function renderRankings() {
    if (!state) return;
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
      var top = state.countries.length ? state.countries[0].amount : 1;
      state.countries.forEach(function (c) {
        var gap = c.rank === 1 ? t('rank.leader') : t('rank.behind', { amount: formatMoney(top - c.amount) });
        var width = Math.max(3, Math.round((c.amount / top) * 100));
        html += '<div class="row country-row' + (c.is_you ? ' is-you' : '') + (c.rank <= 3 ? ' is-top' : '') + '">'
          + '<span class="rank">' + pad2(c.rank) + '</span>'
          + '<span class="flag" aria-hidden="true">' + flagEmoji(c.code) + '</span>'
          + '<div class="row-main">'
          + '<div class="row-line"><span class="row-name" dir="auto">' + esc(countryName(c.code)) + '</span>'
          + (c.is_you ? '<span class="you-chip">' + esc(t('rank.you')) + '</span>' : '') + '</div>'
          + '<div class="share-track"><span class="share-fill" style="width:' + width + '%"></span></div>'
          + '</div>'
          + '<div class="row-side"><span class="row-amount">' + esc(formatMoney(c.amount)) + '</span>'
          + '<span class="row-gap">' + esc(gap) + '</span></div>'
          + '</div>';
      });
      note.textContent = t('rank.countriesNote', { countries: formatNumber(state.countries.length), patrons: formatNumber(state.total_patrons) });
      note.className = 'board-note caps';
    } else {
      $('#rankTitle').textContent = t('rank.individualTitle');
      $('#rankSub').textContent = t('rank.individualSub');
      var entry = state.vip.entry_amount;
      state.individuals.forEach(function (p) {
        var isTop = p.rank <= 10;
        var side2 = '';
        if (isTop) side2 += '<span class="vip-chip">' + esc(t('rank.vipBadge')) + '</span>';
        if (p.is_you) {
          var ownGap = isTop ? t('rank.vipUnlocked') : t('rank.gapVip', { amount: formatMoney(Math.max(0, entry - p.amount)) });
          side2 += '<span class="row-gap">' + esc(ownGap) + '</span>';
        } else if (!isTop) {
          side2 += '<span class="row-gap">' + esc(t('rank.gapVip', { amount: formatMoney(Math.max(0, entry - p.amount)) })) + '</span>';
        }
        html += '<div class="row indiv-row' + (isTop ? ' is-top' : '') + (p.is_you ? ' is-you' : '') + '">'
          + '<span class="rank">' + pad2(p.rank) + '</span>'
          + '<div class="row-main">'
          + '<div class="row-line"><span class="row-name" dir="auto">' + esc(p.nickname) + '</span>'
          + '<span class="flag" aria-hidden="true">' + flagEmoji(p.country) + '</span>'
          + '<span class="row-country">' + esc(countryName(p.country)) + '</span>'
          + (p.is_you ? '<span class="you-chip">' + esc(t('rank.you')) + '</span>' : '')
          + '</div>'
          + (p.motto ? '<div class="row-motto" dir="auto">' + esc(p.motto) + '</div>' : '')
          + '</div>'
          + '<div class="row-side"><span class="row-amount">' + esc(formatMoney(p.amount)) + '</span>' + side2 + '</div>'
          + '</div>';
      });
      note.textContent = '';
      note.className = 'board-note caps';
    }
    body.innerHTML = html;
  }

  // ---- render: VIP lounge --------------------------------------------------
  function renderLounge() {
    if (!chat) {
      $('#chatList').innerHTML = '<div class="chat-empty">' + esc(t('common.loading')) + '</div>';
      return;
    }
    var v = chat.viewer;
    var spectator = !v.can_post;
    $('#loungeSpectator').hidden = !spectator;
    $('#loungeLock').hidden = !spectator;
    $('#chatForm').hidden = spectator;

    if (spectator) {
      $('#lockCutoff').textContent = formatMoney(v.cutoff);
      $('#lockNote').textContent = t('lounge.enterNote', { amount: formatMoney(v.entry_amount) });
      $('#lockBtn').textContent = t('lounge.enterCta', { amount: formatMoney(v.entry_amount) });
    }

    var bb = $('#blockedBar');
    if (chat.blocked && chat.blocked.length) {
      bb.hidden = false;
      bb.innerHTML = '<span>' + esc(t('lounge.blockedBar', { names: chat.blocked.join(', ') })) + '</span>'
        + chat.blocked.map(function (n) {
          return '<button class="chip-unblock" type="button" data-unblock="' + esc(n) + '">' + esc(t('lounge.unblock')) + ' · ' + esc(n) + '</button>';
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
      html += '<div class="msg' + (m.is_you ? ' is-you' : '') + '" data-msg="' + esc(m.id) + '">'
        + '<div class="msg-avatar" aria-hidden="true">' + esc(initial) + '</div>'
        + '<div class="msg-body">'
        + '<div class="msg-head">'
        + '<span class="msg-name" dir="auto">' + esc(m.nickname) + '</span>'
        + (m.rank ? '<span class="msg-rank">#' + esc(String(m.rank)) + '</span>' : '')
        + '<span class="msg-flag" aria-hidden="true">' + flagEmoji(m.country) + '</span>'
        + '<span class="msg-time">' + esc(formatTime(m.ts)) + '</span>'
        + (m.is_you
          ? '<span class="you-chip">' + esc(t('lounge.you')) + '</span>'
          : '<button class="msg-menu" type="button" aria-label="' + esc(t('lounge.menuAria')) + '" data-menu="' + esc(m.id) + '">\u22EF</button>')
        + '</div>'
        + '<div class="msg-text" dir="auto">' + esc(m.text) + '</div>'
        + '<div class="msg-actions" data-actions="' + esc(m.id) + '" hidden>'
        + '<button class="msg-act" type="button" data-report="' + esc(m.id) + '">' + esc(t('lounge.report')) + '</button>'
        + '<button class="msg-act" type="button" data-block="' + esc(m.nickname) + '">' + esc(t('lounge.block')) + '</button>'
        + '</div>'
        + '</div></div>';
    });
    list.innerHTML = html;
  }

  function loadChat() {
    if (!state) return Promise.resolve();
    return api('/api/chat?client_id=' + encodeURIComponent(clientId)).then(function (data) {
      var prev = chat ? chat.messages.length : -1;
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
    api('/api/chat', { method: 'POST', body: JSON.stringify({ client_id: clientId, text: text }) })
      .then(function () {
        chatSending = false;
        btn.disabled = false;
        input.value = '';
        return loadChat();
      })
      .catch(function (err) {
        chatSending = false;
        btn.disabled = false;
        if (err.code === 'vip_required') {
          refreshState().then(function () { return loadChat(); });
        } else if (err.code === 'invalid_message') {
          showToast(t('lounge.errorEmpty'));
        } else if (err.code === 'message_too_long') {
          showToast(t('lounge.errorLong'));
        } else if (err.code === 'spam_detected') {
          showToast(t('lounge.errorSpam'));
        } else {
          showToast(t('lounge.sendError'));
        }
      });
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
    if (v.mode === 'spectator') {
      status.textContent = t('pass.profileSpectator');
      detail.innerHTML = '';
    } else {
      if (v.mode === 'vip') {
        status.textContent = t('pass.profileVip', { rank: v.rank });
        status.classList.add('is-vip');
      } else {
        status.textContent = t('pass.profileParticipant', { rank: v.rank });
      }
      detail.innerHTML = '<span>' + esc(t('pass.profileNick', { name: v.nickname })) + '</span>'
        + '<span>' + esc(t('pass.profileCountry', { country: countryName(v.country) })) + '</span>'
        + '<span>' + esc(t('pass.profileAmount', { amount: formatMoney(v.amount) })) + '</span>';
    }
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
    renderHeader();
    renderEditorial();
    renderRankings();
    renderHall();
    renderPass();
    fillCountrySelect($('#bCountry'), $('#bCountry').value);
    fillCountrySelect($('#wCountry'), $('#wCountry').value);
    if (tab === 'lounge') renderLounge();
    if (lastReceipt) renderReceipt();
    tickCountdown();
  }

  // ---- tabs ----------------------------------------------------------------
  function setTab(name) {
    if (['rankings', 'lounge', 'hall', 'pass'].indexOf(name) < 0) return;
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
      loadChat();
      startChatPolling();
    }
    if (name === 'hall') renderHall();
    if (name === 'pass') renderPass();
    if (name === 'rankings') renderRankings();
  }

  // ---- sheets --------------------------------------------------------------
  function openSheet(id) {
    var el = document.getElementById(id);
    if (!el) return;
    if (openSheetId && openSheetId !== id) closeSheet(openSheetId);
    hideToast();
    lastFocus = document.activeElement;
    el.hidden = false;
    openSheetId = id;
  }
  function closeSheet(id) {
    var el = document.getElementById(id);
    if (!el) return;
    el.hidden = true;
    if (openSheetId === id) openSheetId = null;
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) { /* ignore */ } }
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
  }

  function openBoost(prefillAmount) {
    if (!state) return;
    var v = state.viewer;
    var nick = v.nickname || identity.nickname || '';
    var cc = v.country || identity.country || '';
    var motto = (v.mode !== 'spectator' ? (v.motto || '') : '') || identity.motto || '';
    fillCountrySelect($('#bCountry'), cc);
    $('#bCountry').value = cc || '';
    $('#bNick').value = nick;
    $('#bMotto').value = motto;
    hideError('#boostError');
    resetPreviewPanel();

    var amt = prefillAmount ? Number(prefillAmount) : (boostAmount || 100);
    if (TIERS.indexOf(amt) >= 0) {
      setTier(amt, false);
    } else {
      $('#bCustom').value = amt;
      setCustom(amt, false);
    }
    updatePreview();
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
    lbl.textContent = amt >= 10 && amt <= 100000
      ? t('boost.payButton', { amount: formatMoney(amt) })
      : t('boost.payButton', { amount: '—' });

    var seq = ++previewSeq;
    clearTimeout(previewTimer);
    if (!nick || nick.length < 2 || !cc || !amt || amt < 10 || amt > 100000) {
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
          invalid_client_id: 'boost.errorClient'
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
    if (!amt || amt < 10 || amt > 100000) { showError('#boostError', t('boost.errorAmount')); return; }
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
      renderAll();
      closeSheet('sheetBoost');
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
        invalid_client_id: 'boost.errorClient'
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
    return t(key, {
      rank: r.rank,
      country: countryName(r.country),
      countryRank: r.country_rank,
      amount: formatMoney(r.amount)
    });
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

  // ---- season reset (demo) -------------------------------------------------
  function doReset() {
    var btn = $('#resetConfirm');
    btn.disabled = true;
    api('/api/season/reset', { method: 'POST', body: JSON.stringify({ confirm: true }) })
      .then(function (res) {
        btn.disabled = false;
        state = res.state;
        clockOffset = new Date(state.server_time).getTime() - Date.now();
        hallOpen = {};
        if (res.archived) hallOpen[res.archived.season + '-' + res.archived.week] = true;
        chat = null;
        lastChatCount = -1;
        closeSheet('sheetReset');
        renderAll();
        if (tab === 'lounge') loadChat();
        showToast(t('hall.resetDone'));
      })
      .catch(function () {
        btn.disabled = false;
        showToast(t('common.error'));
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
    $('#lockBtn').addEventListener('click', function () {
      if (!state) return;
      openBoost(state.viewer.entry_amount);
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
      var text = shareTextFor(lastReceipt);
      lastCopiedText = text;
      window.__apexLastCopied = text;
      copyText(text).then(function () { showToast(t('receipt.copied')); })
        .catch(function () { showToast(t('receipt.copyFailed')); });
    });
    $('#rcPng').addEventListener('click', function () {
      if (!lastReceipt) return;
      drawReceiptPng(lastReceipt).then(function (ok) {
        showToast(ok ? t('receipt.saved') : t('receipt.copyFailed'));
      });
    });
    $('#rcClose').addEventListener('click', function () { closeSheet('sheetReceipt'); });

    $('#resetBtn').addEventListener('click', function () { openSheet('sheetReset'); });
    $('#resetConfirm').addEventListener('click', doReset);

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

  function init() {
    initClientId();
    lang = detectLang();
    langDef = langInfo(lang);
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
    resolveLang: resolveLang,
    setLanguage: setLanguage,
    t: t
  };
})();

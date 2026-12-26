/* ==========================================================================
   CROWNRANK — live-adapter.js
   DEMO ↔ LIVE 듀얼 모드 어댑터 (외부 라이브러리 0 · CDN 0)

   · config.js 의 mode 가 'live' 이고 supabaseUrl / supabaseAnonKey 가 채워졌을 때만 동작합니다.
     (기본 DEMO 모드에서는 이 파일이 즉시 return → 네트워크 요청 0건, 저장 0건, fetch 교체 0건)
   · LIVE 모드에서는 mock-api.js 가 설치한 window.fetch 를 대체해, app.js 가 쓰는 /api/* 요청을
     Supabase(REST · Auth · Storage) 와 Edge Functions(create-checkout · admin-actions) 로 연결합니다.
   · 유료 응원(boost)과 황금 메시지(golden)는 브라우저에서 DB에 직접 쓰지 않습니다.
       1) Edge Function create-checkout 이 로그인·닉네임·금액을 검증해 Paddle 결제 세션을 준비
       2) Paddle.js 오버레이 결제 완료 → Paddle 웹훅(service_role)이 DB에 확정 기록
       3) 어댑터가 내 기록(boosts / lounge_messages)이 나타날 때까지 짧게 기다린 뒤 화면을 갱신
   · 무료 $1 체험은 RPC(claim_trial_boost, 계정당 1회)로 기록합니다.
   · 운영자 콘솔은 PIN 대신 서버(admin-actions)가 profiles.role='admin' 을 검증합니다.
   ========================================================================== */
(function () {
  'use strict';

  var cfg = window.CROWNRANK_CONFIG;
  var LIVE = !!(cfg && cfg.mode === 'live' && cfg.supabaseUrl && cfg.supabaseAnonKey);
  if (!LIVE) return; // DEMO 모드: 아무 것도 하지 않는다 (외부 요청 0건)

  var BASE = String(cfg.supabaseUrl).replace(/\/+$/, '');
  var ANON = String(cfg.supabaseAnonKey);
  var SESSION_KEY = 'crownrank_live_session_v1';
  var BLOCK_KEY = 'crownrank_live_blocks_v1';
  var PADDLE_JS_URL = 'https://cdn.paddle.com/paddle/v2/paddle.js';

  var VIP_SIZE = 10;
  var OPEN_THRESHOLD = 10;
  var MIN_AMOUNT = 5;
  var MAX_AMOUNT = 100000;
  var ROOM_COUNTRIES = ['KR', 'JP', 'US', 'AE', 'CH', 'GB', 'FR', 'SG', 'DE', 'CA'];
  var COUNTRIES = window.APEX10_COUNTRIES || [];
  var COUNTRY_CODES = {};
  COUNTRIES.forEach(function (c) { COUNTRY_CODES[c.code] = true; });
  var COUNTRY_NAMES_EN = window.APEX10_COUNTRY_NAMES_EN || {};

  var NICKNAME_RE = /^[\p{L}\p{N}\p{M}_\-. ]+$/u;
  var LINK_RE = /(https?:\/\/|www\.|\b[a-z0-9][a-z0-9-]{0,62}\.(?:com|net|org|io|me|ly|link|shop|store|xyz|gg|app|co|kr|jp|cn|uk|de|fr|info|biz|tv|to|cc)\b|t\.me\/|bit\.ly\/|tinyurl\.com\/|linktr\.ee\/)/i;
  function containsLink(text) { return LINK_RE.test(String(text || '')); }
  var HANDLE_RE = /^@?[A-Za-z0-9_.]{2,30}$/;
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  var COUNTRY_RE = /^[A-Z]{2}$/;
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // ---------------------------------------------------------------------------
  // helpers
  // ---------------------------------------------------------------------------
  function ApiError(status, code, message, extra) {
    this.status = status;
    this.code = code;
    this.message = message || code;
    this.extra = extra || {};
    this.isApiError = true;
  }
  ApiError.prototype = Object.create(Error.prototype);
  ApiError.prototype.constructor = ApiError;

  function fail(status, code, message, extra) { throw new ApiError(status, code, message, extra); }

  function pad2(n) { n = Number(n) || 0; return (n < 10 ? '0' : '') + n; }
  function iso(d) { return new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z'); }
  function isoWeek(d) {
    var dt = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    var day = dt.getUTCDay() || 7;
    dt.setUTCDate(dt.getUTCDate() + 4 - day);
    var yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
    return Math.ceil((((dt - yearStart) / 86400000) + 1) / 7);
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function round4(x) { return Math.round((Number(x) || 0) * 10000) / 10000; }

  function cleanLine(value, maxLen) {
    return String(value == null ? '' : value)
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxLen);
  }
  function cleanBody(value, maxLen) {
    return String(value == null ? '' : value)
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .trim()
      .slice(0, maxLen);
  }

  function jsonResponse(status, payload) {
    var text = JSON.stringify(payload);
    if (typeof Response === 'function') {
      try {
        return new Response(text, { status: status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
      } catch (e) { /* fall through */ }
    }
    return {
      ok: status >= 200 && status < 300,
      status: status,
      json: function () { return Promise.resolve(JSON.parse(text)); },
      text: function () { return Promise.resolve(text); }
    };
  }

  function showLiveNotice(text) {
    try {
      var el = document.getElementById('toast');
      if (!el) return;
      el.textContent = text;
      el.classList.add('is-show');
      setTimeout(function () { el.classList.remove('is-show'); }, 6000);
    } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------------------
  // XHR (mock-api.js 가 window.fetch 를 덮어쓰므로 실제 네트워크는 XHR로 보낸다)
  // ---------------------------------------------------------------------------
  function http(method, url, headers, body) {
    return new Promise(function (resolve, reject) {
      var xhr;
      try {
        xhr = new XMLHttpRequest();
        xhr.open(method, url, true);
        xhr.timeout = 25000;
        Object.keys(headers || {}).forEach(function (k) {
          if (headers[k] != null) xhr.setRequestHeader(k, headers[k]);
        });
        xhr.onload = function () {
          var text = xhr.responseText || '';
          var data = null;
          try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
          resolve({ status: xhr.status, ok: xhr.status >= 200 && xhr.status < 300, data: data, text: text });
        };
        xhr.onerror = function () { reject(new ApiError(0, 'network_error', 'network request failed')); };
        xhr.ontimeout = function () { reject(new ApiError(0, 'network_timeout', 'network request timed out')); };
        xhr.onabort = function () { reject(new ApiError(0, 'network_aborted', 'network request aborted')); };
        xhr.send(body === undefined || body === null ? null : body);
      } catch (e) {
        reject(new ApiError(0, 'network_error', String((e && e.message) || e)));
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Auth (Supabase GoTrue REST) — 익명 로그인 + 토큰 갱신
  // ---------------------------------------------------------------------------
  var session = null;
  var sessionPromise = null;

  function loadSession() {
    try {
      var raw = window.localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var s = JSON.parse(raw);
      if (s && s.access_token && s.user_id) return s;
    } catch (e) { /* ignore */ }
    return null;
  }
  function saveSession(s) {
    try { window.localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch (e) { /* private mode */ }
  }
  function clearSession() {
    try { window.localStorage.removeItem(SESSION_KEY); } catch (e) { /* ignore */ }
  }
  function applyAuthPayload(p) {
    var prev = session || loadSession() || {};
    session = {
      access_token: String(p.access_token),
      refresh_token: String(p.refresh_token || prev.refresh_token || ''),
      expires_at: Date.now() + (Number(p.expires_in || 3600) - 60) * 1000,
      user_id: String((p.user && p.user.id) || p.user_id || prev.user_id || '')
    };
    saveSession(session);
    return session;
  }
  function authRequest(method, path, body) {
    return http(method, BASE + path, {
      'apikey': ANON,
      'Content-Type': 'application/json'
    }, body ? JSON.stringify(body) : null);
  }
  function anonymousSignIn() {
    return authRequest('POST', '/auth/v1/signup', { data: {}, gotrue_meta_security: {} }).then(function (res) {
      if (!res.ok || !res.data || !res.data.access_token || !res.data.user || !res.data.user.id) {
        var d = res.data || {};
        var why = String(d.error_description || d.msg || d.message || d.error_code || d.error || res.status);
        throw new ApiError(401, 'auth_required', 'anonymous sign-in failed: ' + why);
      }
      return applyAuthPayload(res.data);
    });
  }
  function ensureSession(force) {
    if (!force && session && session.access_token && session.user_id && session.expires_at > Date.now()) {
      return Promise.resolve(session);
    }
    if (!force && sessionPromise) return sessionPromise;
    var existing = session || loadSession();
    sessionPromise = (function () {
      if (existing && existing.refresh_token) {
        return authRequest('POST', '/auth/v1/token?grant_type=refresh_token', { refresh_token: existing.refresh_token })
          .then(function (res) {
            if (res.ok && res.data && res.data.access_token) return applyAuthPayload(res.data);
            clearSession(); session = null;
            return anonymousSignIn();
          })
          .catch(function () { clearSession(); session = null; return anonymousSignIn(); });
      }
      return anonymousSignIn();
    })().then(function (s) { sessionPromise = null; try { startRealtimeOnce(); } catch (e) { /* ignore */ } return s; }, function (e) { sessionPromise = null; throw e; });
    return sessionPromise;
  }

  // ---------------------------------------------------------------------------
  // (선택) Supabase Realtime 구독 — config.realtime === true 일 때만 동작
  //   · 실패해도 문제없음: 앱의 5초 폴링이 계속 원본 데이터를 가져온다.
  //   · 이벤트: window 'crownrank:realtime' CustomEvent { detail: { table } }
  // ---------------------------------------------------------------------------
  var realtimeStarted = false;
  function startRealtimeOnce() {
    if (realtimeStarted || cfg.realtime !== true) return;
    if (typeof WebSocket !== 'function') return;
    realtimeStarted = true;
    try {
      var host = BASE.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
      var ws = new WebSocket(host + '/realtime/v1/websocket?apikey=' + encodeURIComponent(ANON) + '&vsn=1.0.0');
      var ref = 0;
      var tables = ['lounge_messages', 'feed_posts', 'boosts'];
      var hb = null;
      ws.onopen = function () {
        tables.forEach(function (t) {
          ws.send(JSON.stringify({
            topic: 'realtime:public:' + t,
            event: 'phx_join',
            payload: {
              config: { postgres_changes: [{ event: '*', schema: 'public', table: t }] },
              access_token: session ? session.access_token : ''
            },
            ref: String(++ref)
          }));
        });
        hb = setInterval(function () {
          try { ws.send(JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(++ref) })); } catch (e) { /* ignore */ }
        }, 25000);
      };
      ws.onmessage = function (ev) {
        var msg;
        try { msg = JSON.parse(ev.data); } catch (e) { return; }
        if (msg && msg.event === 'postgres_changes') {
          var table = (msg.payload && msg.payload.data && msg.payload.data.table) || '';
          try {
            window.dispatchEvent(new CustomEvent('crownrank:realtime', { detail: { table: table, payload: msg.payload } }));
          } catch (e) { /* ignore */ }
        }
      };
      ws.onerror = function () { /* polling remains source of truth */ };
      ws.onclose = function () { if (hb) { clearInterval(hb); hb = null; } };
    } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------------------
  // Supabase REST / Edge Function / Storage
  // ---------------------------------------------------------------------------
  function authHeaders(extra) {
    var h = {
      'apikey': ANON,
      'Authorization': 'Bearer ' + session.access_token,
      'Content-Type': 'application/json'
    };
    if (extra) Object.keys(extra).forEach(function (k) { h[k] = extra[k]; });
    return h;
  }

  function rest(method, path, opts) {
    var o = opts || {};
    var headers = authHeaders(o.headers);
    if (o.prefer) headers['Prefer'] = o.prefer;
    var body = null;
    if (o.body !== undefined && o.body !== null) body = (typeof o.body === 'string') ? o.body : JSON.stringify(o.body);
    return http(method, BASE + '/rest/v1/' + path, headers, body);
  }

  function restErrorCode(res, fallback) {
    var d = res.data || {};
    var code = String(d.code || '');
    var msg = String(d.message || d.msg || d.error_description || d.error || '');
    if (res.status === 401) return 'auth_required';
    if (msg.indexOf('trial_used') >= 0) return 'trial_used';
    if (msg.indexOf('banned') >= 0) return 'banned';
    if (res.status === 403 || code === '42501') return fallback || 'forbidden';
    if (code === '23505') return 'duplicate';
    if (code === 'PGRST116' || res.status === 406) return 'not_found';
    return fallback || (code ? code.toLowerCase() : 'db_error');
  }
  function throwRest(res, fallback) {
    var d = res.data || {};
    var msg = String(d.message || d.details || d.hint || res.text || ('HTTP ' + res.status));
    fail(res.status || 500, restErrorCode(res, fallback), msg);
  }

  function edgeFn(name, body) {
    return ensureSession().then(function (s) {
      return http('POST', BASE + '/functions/v1/' + name, {
        'apikey': ANON,
        'Authorization': 'Bearer ' + s.access_token,
        'Content-Type': 'application/json'
      }, JSON.stringify(body || {}));
    }).then(function (res) {
      var d = res.data || {};
      if (!res.ok || d.ok === false) {
        var code = String(d.error || (res.status === 401 ? 'auth_required' : (res.status === 403 ? 'admin_required' : 'edge_error')));
        fail(res.status || 500, code, String(d.message || d.detail || d.error || ('HTTP ' + res.status)), d);
      }
      return d;
    });
  }

  function storageUpload(path, blob, contentType) {
    return http('PUT', BASE + '/storage/v1/object/' + path, {
      'apikey': ANON,
      'Authorization': 'Bearer ' + session.access_token,
      'Content-Type': contentType || 'application/octet-stream',
      'x-upsert': 'false',
      'cache-control': '3600'
    }, blob).then(function (res) {
      if (!res.ok) fail(res.status || 500, 'image_upload_failed', 'image upload failed');
      return BASE + '/storage/v1/object/public/' + path;
    });
  }

  function dataUrlToBlob(dataUrl) {
    var m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(String(dataUrl || ''));
    if (!m) return null;
    var mime = m[1] || 'image/jpeg';
    var raw = m[2] ? window.atob(m[3]) : decodeURIComponent(m[3]);
    var bytes = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i) & 0xff;
    return { blob: new Blob([bytes], { type: mime }), mime: mime };
  }

  // ---------------------------------------------------------------------------
  // 차단 목록 (기기 로컬 저장 · 서버 전송 없음)
  // ---------------------------------------------------------------------------
  function blockedList() {
    try {
      var raw = window.localStorage.getItem(BLOCK_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      if (Array.isArray(arr)) return arr.filter(function (x) { return typeof x === 'string' && x; }).slice(0, 200);
    } catch (e) { /* ignore */ }
    return [];
  }
  function saveBlocked(arr) {
    try { window.localStorage.setItem(BLOCK_KEY, JSON.stringify(arr)); } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------------------
  // Data loading + snapshot builder (app.js 가 기대하는 /api/state 모양)
  // ---------------------------------------------------------------------------
  function vipCutoffFromRanked(rows) {
    if (rows.length >= VIP_SIZE) return Number(rows[VIP_SIZE - 1].total_usd);
    if (rows.length) return Number(rows[rows.length - 1].total_usd);
    return 0;
  }
  function entryAmountFromCutoff(cutoff) { return Math.max(MIN_AMOUNT, Number(cutoff) + 10); }

  function sortRowsByTotal(rows) {
    return rows.slice().sort(function (a, b) {
      var d = Number(b.total_usd) - Number(a.total_usd);
      if (d !== 0) return d;
      var na = String(a.nickname || '').toLowerCase(), nb = String(b.nickname || '').toLowerCase();
      if (na < nb) return -1;
      if (na > nb) return 1;
      return String(a.user_id) < String(b.user_id) ? -1 : 1;
    });
  }

  function seasonLabelOf(s) {
    var wk = s.week_no || isoWeek(new Date());
    return 'SEASON ' + pad2(s.season_no) + ' · ' + (s.week_label || ('W' + pad2(wk)));
  }

  function buildCountries(rankings) {
    var acc = {}, order = [];
    rankings.forEach(function (r) {
      var cc = r.country_code || '';
      if (!cc) return;
      if (!acc[cc]) { acc[cc] = { code: cc, amount: 0, patrons: 0 }; order.push(acc[cc]); }
      acc[cc].amount += Number(r.total_usd) || 0;
      acc[cc].patrons += 1;
    });
    var total = 0;
    order.forEach(function (c) { total += c.amount; });
    order.sort(function (a, b) {
      if (b.amount !== a.amount) return b.amount - a.amount;
      return a.code < b.code ? -1 : (a.code > b.code ? 1 : 0);
    });
    order.forEach(function (c, i) { c.rank = i + 1; c.share = total ? round4(c.amount / total) : 0; });
    return order;
  }

  function hallOf(archived) {
    return (archived || []).map(function (s) {
      var snap = s.hall_snapshot || {};
      var top10 = Array.isArray(snap.top10) ? snap.top10 : [];
      var champion = snap.champion || (s.winner_country ? { code: s.winner_country, amount: 0 } : null);
      return {
        season: Number(s.season_no),
        week: Number(s.week_no) || 0,
        label: seasonLabelOf(s),
        total_pool: Number(s.total_pool) || 0,
        champion: champion,
        top10: top10,
        archived_at: s.ends_at
      };
    });
  }

  function loadLiveData() {
    return ensureSession().then(function (s) {
      var uid = s.user_id;
      return rest('GET', 'seasons?select=season_no,week_no,week_label,starts_at,ends_at,status,winner_country,winner_user_id,total_pool,hall_snapshot&status=eq.active&order=season_no.desc&limit=1')
        .then(function (res) {
          if (!res.ok) throwRest(res, 'season_load_failed');
          var season = (res.data && res.data[0]) || null;
          if (!season) fail(503, 'no_active_season', 'no active season (run schema.sql)');
          return rest('GET', 'v_user_rankings?select=season_no,user_id,nickname,country_code,total_usd,trial_usd,motto,sns_handle,last_at,rank,country_rank,is_vip&season_no=eq.' + encodeURIComponent(season.season_no) + '&order=rank.asc&limit=500')
            .then(function (rres) {
              if (!rres.ok) throwRest(rres, 'rankings_load_failed');
              return rest('GET', 'seasons?select=season_no,week_no,week_label,ends_at,total_pool,winner_country,winner_user_id,hall_snapshot&status=eq.archived&order=season_no.desc&limit=20')
                .then(function (ares) {
                  if (!ares.ok) throwRest(ares, 'hall_load_failed');
                  return rest('GET', 'profiles?select=user_id,nickname,gender,country_code,sns_handle,role,is_banned&user_id=eq.' + encodeURIComponent(uid) + '&limit=1')
                    .then(function (pres) {
                      if (!pres.ok) throwRest(pres, 'profile_load_failed');
                      return {
                        uid: uid,
                        season: season,
                        rankings: rres.data || [],
                        archived: ares.data || [],
                        profile: (pres.data && pres.data[0]) || null
                      };
                    });
                });
            });
        });
    });
  }

  function roomInfoFromData(rankings, id) {
    var sorted = sortRowsByTotal(rankings);
    if (id === 'global') {
      var gCut = vipCutoffFromRanked(sorted);
      return {
        id: 'global', code: null, participants: sorted.length, threshold: OPEN_THRESHOLD,
        is_open: true, cutoff: gCut, entry_amount: entryAmountFromCutoff(gCut)
      };
    }
    var rows = sorted.filter(function (r) { return r.country_code === id; });
    var cCut = vipCutoffFromRanked(rows);
    return {
      id: id, code: id, participants: rows.length, threshold: OPEN_THRESHOLD,
      is_open: rows.length >= OPEN_THRESHOLD, cutoff: cCut, entry_amount: entryAmountFromCutoff(cCut)
    };
  }

  function buildState(d) {
    var uid = d.uid;
    var season = d.season;
    var rankings = d.rankings || [];
    var sorted = sortRowsByTotal(rankings);
    var totalPool = 0;
    rankings.forEach(function (r) { totalPool += Number(r.total_usd) || 0; });
    var countries = buildCountries(rankings);
    var halls = hallOf(d.archived);
    var prevHall = halls[0] || null;
    var prevChampCode = prevHall && prevHall.champion ? prevHall.champion.code : null;
    var prevChampNick = prevHall && prevHall.top10 && prevHall.top10[0] ? prevHall.top10[0].nickname : null;
    var cutoff = vipCutoffFromRanked(sorted);

    var indivEntries = sorted.map(function (r, i) {
      var rank = Number(r.rank) || (i + 1);
      return {
        rank: rank,
        id: r.user_id,
        user_id: r.user_id,
        nickname: r.nickname || 'Patron',
        country: r.country_code,
        amount: Number(r.total_usd) || 0,
        motto: r.motto || '',
        handle: r.sns_handle || '',
        trial_amount: Number(r.trial_usd) || 0,
        vip: rank <= VIP_SIZE,
        is_you: r.user_id === uid,
        streak: !!(rank === 1 && prevChampNick && r.nickname === prevChampNick)
      };
    });
    var top = indivEntries.slice(0, 15);
    var ownEntry = null;
    for (var i = 0; i < indivEntries.length; i++) {
      if (indivEntries[i].is_you) { ownEntry = indivEntries[i]; break; }
    }
    if (ownEntry && ownEntry.rank > 15) top = top.concat([ownEntry]);

    var ownRanked = null;
    for (var k = 0; k < sorted.length; k++) {
      if (sorted[k].user_id === uid) { ownRanked = sorted[k]; break; }
    }
    var ownRank = ownEntry ? ownEntry.rank : null;
    var ownIsVip = !!(ownEntry && ownEntry.vip);

    var countriesOut = countries.map(function (c) {
      return {
        rank: c.rank,
        code: c.code,
        amount: c.amount,
        patrons: c.patrons,
        share: c.share,
        is_you: !!(ownEntry && ownEntry.country === c.code),
        streak: !!(c.rank === 1 && prevChampCode && c.code === prevChampCode)
      };
    });

    var viewer = {
      mode: ownEntry ? (ownIsVip ? 'vip' : 'participant') : 'spectator',
      rank: ownRank,
      country_rank: ownEntry ? Number(ownRanked.country_rank) : null,
      is_vip: ownIsVip,
      nickname: ownEntry ? ownEntry.nickname : null,
      country: ownEntry ? ownEntry.country : null,
      amount: ownEntry ? ownEntry.amount : 0,
      motto: ownEntry ? (ownEntry.motto || '') : '',
      handle: ownEntry ? (ownEntry.handle || '') : '',
      trial: !!(ownEntry && Number(ownEntry.trial_amount) > 0),
      streak_seasons: 0,
      streak_last_season: null,
      cutoff: cutoff,
      entry_amount: entryAmountFromCutoff(cutoff),
      blocked: blockedList()
    };

    var roomIds = ['global'].concat(ROOM_COUNTRIES.slice());
    if (ownEntry && ownEntry.country && roomIds.indexOf(ownEntry.country) < 0) roomIds.push(ownEntry.country);
    var rooms = roomIds.map(function (id) {
      var r = roomInfoFromData(rankings, id);
      var vr = null;
      if (id === 'global') vr = ownRank;
      else if (ownEntry && ownEntry.country === id) vr = Number(ownRanked.country_rank);
      r.is_you = !!(ownEntry && ownEntry.country && ownEntry.country === r.code);
      r.viewer_rank = vr || null;
      r.can_post = !!(r.is_open && vr && vr <= VIP_SIZE);
      return r;
    });

    var week = Number(season.week_no) || isoWeek(new Date());
    return {
      ok: true,
      demo_mode: false,
      server_time: iso(new Date()),
      season: Number(season.season_no),
      week: week,
      season_label: seasonLabelOf(season),
      reset_at: season.ends_at,
      total_pool: totalPool,
      total_patrons: sorted.length,
      vip: {
        size: VIP_SIZE,
        cutoff: cutoff,
        entry_amount: entryAmountFromCutoff(cutoff)
      },
      open_threshold: OPEN_THRESHOLD,
      rooms: rooms,
      countries: countriesOut,
      individuals: top,
      individual_total: sorted.length,
      viewer: viewer,
      hall_of_fame: halls,
      chat_meta: { count: 0, can_post: !!(ownEntry && ownIsVip) },
      waitlist_count: 0,
      country_catalog: COUNTRIES,
      country_names_en: COUNTRY_NAMES_EN
    };
  }

  function snapshotLive() {
    return loadLiveData().then(buildState);
  }

  // ---------------------------------------------------------------------------
  // 부스트 미리보기 (서버 데이터 기준으로 app.js preview와 같은 계산)
  // ---------------------------------------------------------------------------
  function projectBoost(d, state, nickname, cc, amount) {
    var uid = d.uid;
    var rankings = d.rankings || [];
    var own = null;
    rankings.forEach(function (r) { if (r.user_id === uid) own = r; });
    var prevRank = own ? Number(own.rank) : null;
    var before = own ? Number(own.total_usd) : 0;
    var newTotal = before + amount;

    var others = rankings.filter(function (r) { return r.user_id !== uid; });
    var sortedWithOwn = others.map(function (r) {
      return { total: Number(r.total_usd) || 0, nickname: String(r.nickname || '').toLowerCase(), id: r.user_id };
    });
    sortedWithOwn.push({ total: newTotal, nickname: String(nickname || '').toLowerCase(), id: uid });
    sortedWithOwn.sort(function (a, b) {
      if (b.total !== a.total) return b.total - a.total;
      if (a.nickname < b.nickname) return -1;
      if (a.nickname > b.nickname) return 1;
      return String(a.id) < String(b.id) ? -1 : 1;
    });
    var rank = 0;
    for (var i = 0; i < sortedWithOwn.length; i++) { if (sortedWithOwn[i].id === uid) { rank = i + 1; break; } }

    var totalsAfter = sortedWithOwn.map(function (x) { return x.total; });
    var cutoffAfter = totalsAfter.length >= VIP_SIZE ? totalsAfter[VIP_SIZE - 1] : (totalsAfter.length ? totalsAfter[totalsAfter.length - 1] : 0);
    var entryAfter = entryAmountFromCutoff(cutoffAfter);

    var beforeCountries = buildCountries(rankings);
    var prevCountryRank = null;
    var ownCountryBefore = 0;
    beforeCountries.forEach(function (c) {
      if (c.code === cc) { prevCountryRank = c.rank; ownCountryBefore = c.amount; }
    });
    var newCountryTotal = ownCountryBefore + amount;
    var otherCountries = beforeCountries.filter(function (c) { return c.code !== cc; });
    var countryRank = 1;
    otherCountries.forEach(function (c) { if (c.amount > newCountryTotal || (c.amount === newCountryTotal && c.code < cc)) countryRank += 1; });

    var isVip = rank <= VIP_SIZE;
    var prevIsVip = !!(prevRank != null && prevRank <= VIP_SIZE);
    var overtaken = [];
    if (prevCountryRank != null && countryRank < prevCountryRank) {
      beforeCountries.forEach(function (c) {
        if (c.rank >= countryRank && c.rank < prevCountryRank && c.code !== cc) overtaken.push({ code: c.code, amount: c.amount });
      });
      overtaken.sort(function (a, b) { return b.amount - a.amount; });
    }

    var othersInRoom = 0;
    rankings.forEach(function (r) { if (r.country_code === cc && r.user_id !== uid) othersInRoom += 1; });
    var roomBefore = othersInRoom + (own && own.country_code === cc ? 1 : 0);
    var roomAfter = othersInRoom + 1;

    return {
      rank: rank,
      prev_rank: prevRank,
      is_new: !own,
      country_rank: countryRank,
      prev_country_rank: prevCountryRank,
      is_vip: isVip,
      vip_unlocked_now: !!(isVip && !prevIsVip),
      vip_cutoff: cutoffAfter,
      entry_amount: entryAfter,
      new_total_amount: newTotal,
      total_pool: state.total_pool + amount,
      overtaken: overtaken,
      room_country: cc,
      room_participants: roomAfter,
      room_opens_now: !!(roomBefore < OPEN_THRESHOLD && roomAfter >= OPEN_THRESHOLD),
      amount: amount,
      nickname: nickname,
      country: cc
    };
  }

  // ---------------------------------------------------------------------------
  // Paddle.js (LIVE 결제에서만 동적으로 로드 · DEMO에서는 절대 로드하지 않음)
  // ---------------------------------------------------------------------------
  var paddleReady = null;
  var activeCheckout = null;

  function onPaddleEvent(ev) {
    if (!activeCheckout) return;
    var name = ev && ev.name;
    var data = (ev && ev.data) || {};
    if (name === 'checkout.completed') {
      var c = activeCheckout;
      activeCheckout = null;
      clearTimeout(c.timer);
      c.resolve({ transactionId: data.transaction_id || data.id || '', eventData: data });
    } else if (name === 'checkout.closed' || name === 'checkout.error') {
      var cc = activeCheckout;
      activeCheckout = null;
      clearTimeout(cc.timer);
      cc.reject(new ApiError(499, 'checkout_cancelled', 'checkout was closed before completion'));
    }
  }

  function loadPaddle() {
    if (window.Paddle) { initPaddleOnce(); return Promise.resolve(window.Paddle); }
    if (paddleReady) return paddleReady;
    paddleReady = new Promise(function (resolve, reject) {
      if (!cfg.paddleClientToken) {
        paddleReady = null;
        reject(new ApiError(400, 'paddle_not_configured', 'paddleClientToken is missing in config.js'));
        return;
      }
      var s = document.createElement('script');
      s.src = PADDLE_JS_URL;
      s.async = true;
      s.onload = function () {
        try {
          if (!window.Paddle) throw new Error('Paddle.js did not initialise');
          initPaddleOnce();
          resolve(window.Paddle);
        } catch (e) {
          paddleReady = null;
          reject(new ApiError(500, 'paddle_init_failed', String((e && e.message) || e)));
        }
      };
      s.onerror = function () {
        paddleReady = null;
        reject(new ApiError(0, 'paddle_load_failed', 'failed to load Paddle.js'));
      };
      document.head.appendChild(s);
    });
    return paddleReady;
  }
  var paddleInited = false;
  function initPaddleOnce() {
    if (paddleInited || !window.Paddle) return;
    paddleInited = true;
    try {
      var P = window.Paddle;
      if (P.Environment && typeof P.Environment.set === 'function') {
        P.Environment.set(cfg.paddleEnv === 'production' ? 'production' : 'sandbox');
      }
      if (typeof P.Initialize === 'function') {
        P.Initialize({ token: cfg.paddleClientToken, eventCallback: onPaddleEvent });
      }
    } catch (e) { /* surfaced on first Checkout.open */ }
  }

  function paddleOpen(opts) {
    return loadPaddle().then(function (P) {
      return new Promise(function (resolve, reject) {
        if (activeCheckout) {
          reject(new ApiError(409, 'checkout_busy', 'another checkout is already open'));
          return;
        }
        var req = { settings: { displayMode: 'overlay', theme: 'dark' } };
        if (opts.transactionId) {
          // 비카탈로그 금액: 서버가 만든 트랜잭션에 custom_data가 이미 붙어 있다.
          req.transactionId = opts.transactionId;
        } else {
          req.items = [{ priceId: opts.priceId, quantity: 1 }];
          if (opts.customData) req.customData = opts.customData;
        }
        var timer = setTimeout(function () {
          if (activeCheckout) {
            activeCheckout = null;
            reject(new ApiError(504, 'checkout_timeout', 'checkout timed out'));
          }
        }, 15 * 60 * 1000);
        activeCheckout = { resolve: resolve, reject: reject, timer: timer };
        try {
          var maybe = P.Checkout.open(req);
          if (maybe && typeof maybe.catch === 'function') {
            maybe.catch(function (e) {
              if (activeCheckout) {
                activeCheckout = null;
                clearTimeout(timer);
                reject(new ApiError(500, 'checkout_open_failed', String((e && e.message) || e)));
              }
            });
          }
        } catch (e) {
          activeCheckout = null;
          clearTimeout(timer);
          reject(new ApiError(500, 'checkout_open_failed', String((e && e.message) || e)));
        }
      });
    });
  }

  function waitForRow(path, maxTries, intervalMs) {
    var tries = 0;
    return new Promise(function (resolve, reject) {
      function poll() {
        tries += 1;
        rest('GET', path).then(function (res) {
          if (res.ok && Array.isArray(res.data) && res.data.length) { resolve(res.data[0]); return; }
          if (tries >= maxTries) { reject(new ApiError(504, 'payment_pending', 'payment is still being confirmed')); return; }
          setTimeout(poll, intervalMs);
        }).catch(function () {
          if (tries >= maxTries) { reject(new ApiError(504, 'payment_pending', 'payment is still being confirmed')); return; }
          setTimeout(poll, intervalMs);
        });
      }
      poll();
    });
  }

  function receiptFromStates(before, after, opts) {
    var cc = opts.country;
    var ownBefore = null, ownAfter = null;
    (before.individuals || []).forEach(function (r) { if (r.is_you) ownBefore = r; });
    (after.individuals || []).forEach(function (r) { if (r.is_you) ownAfter = r; });
    var prevCountryRank = null, newCountryRank = null, roomBefore = 0, roomAfter = 0;
    (before.countries || []).forEach(function (c) { if (c.code === cc) prevCountryRank = c.rank; });
    (after.countries || []).forEach(function (c) { if (c.code === cc) newCountryRank = c.rank; });
    (before.rooms || []).forEach(function (r) { if (r.code === cc) roomBefore = r.participants; });
    (after.rooms || []).forEach(function (r) { if (r.code === cc) roomAfter = r.participants; });

    var overtaken = [];
    if (prevCountryRank != null && newCountryRank != null && newCountryRank < prevCountryRank) {
      (before.countries || []).forEach(function (c) {
        if (c.rank >= newCountryRank && c.rank < prevCountryRank && c.code !== cc) overtaken.push({ code: c.code, amount: c.amount });
      });
      overtaken.sort(function (a, b) { return b.amount - a.amount; });
    }
    var prevRank = ownBefore ? ownBefore.rank : null;
    var rank = ownAfter ? ownAfter.rank : null;
    var isVip = !!(ownAfter && ownAfter.vip);
    var prevIsVip = !!(ownBefore && ownBefore.vip);

    return {
      card_id: 'CRNK-S' + pad2(after.season) + 'W' + pad2(after.week) + '-' + String(opts.recordId || '').slice(0, 8),
      season: after.season,
      week: after.week,
      season_label: after.season_label,
      nickname: ownAfter ? ownAfter.nickname : (opts.nickname || ''),
      country: cc,
      country_en: COUNTRY_NAMES_EN[cc] || cc,
      amount: opts.amount,
      total_amount: ownAfter ? ownAfter.amount : opts.amount,
      motto: ownAfter ? (ownAfter.motto || '') : '',
      handle: ownAfter ? (ownAfter.handle || '') : '',
      rank: rank,
      prev_rank: prevRank,
      is_new: !ownBefore,
      country_rank: newCountryRank,
      prev_country_rank: prevCountryRank,
      is_vip: isVip,
      prev_is_vip: prevIsVip,
      vip_unlocked_now: !!(isVip && !prevIsVip),
      vip_cutoff: after.vip.cutoff,
      entry_amount: after.vip.entry_amount,
      overtaken: overtaken,
      total_pool: after.total_pool,
      room_country: cc,
      room_participants: roomAfter,
      room_open_after: roomAfter >= OPEN_THRESHOLD,
      room_opens_now: !!(roomBefore < OPEN_THRESHOLD && roomAfter >= OPEN_THRESHOLD),
      ts: iso(new Date()),
      demo: false,
      trial: !!opts.trial
    };
  }

  // ---------------------------------------------------------------------------
  // << handlers >> — 각 /api/* 라우트를 Supabase / Edge Function 으로 변환
  // ---------------------------------------------------------------------------
  var ROOM_ERR = 'room_not_found';

  function normalizeRoom(raw) {
    if (raw == null || raw === '') return 'global';
    var s = String(raw).trim();
    if (s.toLowerCase() === 'global') return 'global';
    s = s.toUpperCase();
    if (ROOM_COUNTRIES.indexOf(s) >= 0 || COUNTRY_CODES[s]) return s;
    fail(404, ROOM_ERR, 'unknown lounge room');
    return 'global';
  }

  function validateBoostInput(body) {
    var nick = cleanLine(body.nickname, 20);
    if (containsLink(nick)) fail(400, 'link_not_allowed', 'external links are not allowed');
    if (!nick || nick.length < 2 || !NICKNAME_RE.test(nick)) fail(400, 'invalid_nickname', 'invalid nickname');
    var cc = String(body.country || '').trim().toUpperCase();
    if (!cc || !COUNTRY_RE.test(cc) || (COUNTRIES.length && !COUNTRY_CODES[cc])) fail(400, 'invalid_country', 'invalid country');
    var amt = Number(body.amount);
    if (!isFinite(amt) || Math.floor(amt) !== amt || amt < MIN_AMOUNT || amt > MAX_AMOUNT) fail(400, 'invalid_amount', 'amount must be 5 - 100000');
    var motto = body.motto == null ? '' : cleanLine(body.motto, 61);
    if (motto.length > 60) fail(400, 'invalid_motto', 'message too long');
    if (containsLink(motto)) fail(400, 'link_not_allowed', 'external links are not allowed');
    var handle = body.handle == null ? '' : cleanLine(body.handle, 31);
    if (handle) {
      if (!HANDLE_RE.test(handle)) fail(400, 'invalid_handle', 'invalid handle');
      if (handle.charAt(0) !== '@') handle = '@' + handle;
    }
    return { nickname: nick, country: cc, amount: amt, motto: motto, handle: handle };
  }

  function checkNicknameAvailable(nickname, uid) {
    return rest('GET', 'profiles?select=user_id,nickname&nickname=ilike.' + encodeURIComponent(nickname) + '&user_id=neq.' + encodeURIComponent(uid) + '&limit=3')
      .then(function (res) {
        if (res.ok && Array.isArray(res.data)) {
          for (var i = 0; i < res.data.length; i++) {
            if (String(res.data[i].nickname || '').toLowerCase() === nickname.toLowerCase() && res.data[i].user_id !== uid) {
              fail(409, 'nickname_taken', 'nickname is already taken by another patron');
            }
          }
        }
        return true;
      });
  }

  function handleHealth() {
    return ensureSession().then(function () {
      return snapshotLive().then(function (st) {
        return { ok: true, status: 'healthy', service: 'crownrank', demo_mode: false, mode: 'live', time: iso(new Date()), season: st.season, week: st.week };
      });
    });
  }

  function handlePreview(body) {
    return ensureSession().then(function (s) {
      var uid = s.user_id;
      var input = validateBoostInput(body);
      return checkNicknameAvailable(input.nickname, uid).then(function () {
        return loadLiveData().then(function (d) {
          var state = buildState(d);
          return { ok: true, projection: projectBoost(d, state, input.nickname, input.country, input.amount) };
        });
      });
    });
  }

  function handleEstimates(body) {
    return ensureSession().then(function (s) {
      var cc = String(body.country || '').trim().toUpperCase();
      if (!cc || !COUNTRY_RE.test(cc)) fail(400, 'invalid_country', 'invalid country');
      var nickRaw = cleanLine(body.nickname, 20);
      var amounts = Array.isArray(body.amounts) ? body.amounts : [];
      return loadLiveData().then(function (d) {
        var state = buildState(d);
        var nick = (nickRaw && nickRaw.length >= 2 && NICKNAME_RE.test(nickRaw) && !containsLink(nickRaw))
          ? nickRaw : ((state.viewer && state.viewer.nickname) || 'Patron');
        var out = [];
        amounts.forEach(function (a) {
          var amt = Number(a);
          if (!isFinite(amt) || Math.floor(amt) !== amt || amt < MIN_AMOUNT || amt > MAX_AMOUNT) return;
          var p = projectBoost(d, state, nick, cc, amt);
          var delta = (p.prev_rank != null && p.prev_rank > p.rank) ? (p.prev_rank - p.rank) : 0;
          out.push({ amount: amt, rank: p.rank, prev_rank: p.prev_rank, is_new: p.is_new, delta: delta, is_vip: p.is_vip, country_rank: p.country_rank });
        });
        return { ok: true, estimates: out };
      });
    });
  }

  function handleTrial(body) {
    return ensureSession().then(function (s) {
      var uid = s.user_id;
      var cc = String(body.country || '').trim().toUpperCase();
      if (!COUNTRY_RE.test(cc)) fail(400, 'invalid_country', 'invalid country');
      var nickRaw = cleanLine(body.nickname, 20);
      return snapshotLive().then(function (before) {
        if (before.viewer.trial) fail(409, 'trial_used', 'trial already used');
        var patch = { country_code: cc };
        var step = Promise.resolve();
        if (nickRaw && nickRaw.length >= 2 && NICKNAME_RE.test(nickRaw)) {
          step = checkNicknameAvailable(nickRaw, uid).then(function () { patch.nickname = nickRaw; });
        }
        return step.then(function () {
          return rest('PATCH', 'profiles?user_id=eq.' + encodeURIComponent(uid), { body: patch, prefer: 'return=minimal' });
        }).then(function (up) {
          if (!up.ok) {
            if (up.data && up.data.code === '23505') fail(409, 'nickname_taken', 'nickname is already taken');
            throwRest(up, 'profile_update_failed');
          }
          return rest('POST', 'rpc/claim_trial_boost', { body: { p_country: cc } });
        }).then(function (rpc) {
          if (!rpc.ok) {
            var msg = String((rpc.data && (rpc.data.message || rpc.data.error || rpc.data.msg)) || rpc.text || '');
            if (msg.indexOf('trial_used') >= 0 || rpc.status === 409) fail(409, 'trial_used', 'trial already used');
            if (msg.indexOf('banned') >= 0) fail(403, 'banned', 'banned');
            if (msg.indexOf('auth_required') >= 0) fail(401, 'auth_required', 'auth required');
            fail(rpc.status || 500, 'trial_failed', msg || 'trial failed');
          }
          return snapshotLive().then(function (after) {
            var receipt = receiptFromStates(before, after, { country: cc, amount: 1, recordId: (rpc.data && rpc.data.boost_id) || '', nickname: patch.nickname || nickRaw, trial: true });
            return { ok: true, demo: false, trial: true, receipt: receipt, state: after };
          });
        });
      });
    });
  }

  function handleBoost(body) {
    return ensureSession().then(function (s) {
      var uid = s.user_id;
      var input = validateBoostInput(body);
      return checkNicknameAvailable(input.nickname, uid).then(function () {
        return loadLiveData().then(function (d) {
          var before = buildState(d);
          return edgeFn('create-checkout', {
            purpose: 'boost',
            amount_usd: input.amount,
            country_code: input.country,
            message: input.motto,
            sns_handle: input.handle,
            nickname: input.nickname
          }).then(function (co) {
            var openOpts = co.transaction_id
              ? { transactionId: co.transaction_id }
              : { priceId: co.price_id, customData: co.custom_data };
            if (!openOpts.transactionId && !openOpts.priceId) fail(500, 'checkout_error', 'checkout has no price or transaction');
            return paddleOpen(openOpts);
          }).then(function (result) {
            if (!result.transactionId) fail(502, 'checkout_error', 'missing transaction id from Paddle');
            return waitForRow(
              'boosts?select=id,amount_usd,country_code,created_at&paddle_txn_id=eq.' + encodeURIComponent(result.transactionId) + '&limit=1',
              40, 1500
            ).catch(function (e) {
              if (e && e.code === 'payment_pending') {
                showLiveNotice('결제는 완료되었어요. 반영 확인 중입니다 — 잠시 후 화면을 다시 열면 보입니다.');
              }
              throw e;
            }).then(function (row) {
              return loadLiveData().then(function (d2) {
                var after = buildState(d2);
                var receipt = receiptFromStates(before, after, {
                  country: input.country, amount: input.amount, recordId: row.id, nickname: input.nickname
                });
                return { ok: true, demo: false, receipt: receipt, state: after };
              });
            });
          });
        });
      });
    });
  }

  function handleChatGet(searchParams) {
    return ensureSession().then(function (s) {
      var uid = s.user_id;
      var roomId = normalizeRoom(searchParams.get('room'));
      return loadLiveData().then(function (d) {
        var state = buildState(d);
        var rankings = d.rankings || [];
        var info = roomInfoFromData(rankings, roomId);
        var viewer = state.viewer;
        var viewerRank = null;
        if (roomId === 'global') viewerRank = viewer.rank;
        else if (viewer.country === roomId) viewerRank = viewer.country_rank;
        var viewerBanned = !!(d.profile && d.profile.is_banned);
        var canPost = !!(info.is_open && viewerRank && viewerRank <= VIP_SIZE && !viewerBanned);
        var roomCode = roomId === 'global' ? 'GLOBAL' : roomId;
        var blocked = {};
        blockedList().forEach(function (b) { blocked[String(b).toLowerCase()] = true; });
        var messages = [];
        var hidden = 0;

        var step = info.is_open
          ? rest('GET', 'lounge_messages?select=id,user_id,body,is_golden,created_at&season_no=eq.' + encodeURIComponent(d.season.season_no) + '&room_code=eq.' + encodeURIComponent(roomCode) + '&is_deleted=eq.false&order=created_at.asc&limit=200')
            .then(function (mres) {
              if (!mres.ok) throwRest(mres, 'chat_load_failed');
              var rows = mres.data || [];
              var ids = [];
              rows.forEach(function (r) { if (ids.indexOf(r.user_id) < 0) ids.push(r.user_id); });
              if (!ids.length) return [];
              return rest('GET', 'profiles?select=user_id,nickname,country_code,is_banned&user_id=in.(' + ids.join(',') + ')&limit=500').then(function (pres) {
                var profs = {};
                (pres.data || []).forEach(function (p) { profs[p.user_id] = p; });
                var rankMap = {};
                rankings.forEach(function (r) { rankMap[r.user_id] = { rank: Number(r.rank), country: r.country_code }; });
                rows.forEach(function (m) {
                  var p = profs[m.user_id] || {};
                  var nickname = p.nickname || 'Patron';
                  if (p.is_banned) { hidden += 1; return; }
                  if (blocked[String(nickname).toLowerCase()]) { hidden += 1; return; }
                  var rk = rankMap[m.user_id] ? rankMap[m.user_id].rank : null;
                  messages.push({
                    id: m.id,
                    nickname: nickname,
                    country: p.country_code || (rankMap[m.user_id] ? rankMap[m.user_id].country : '') || '',
                    rank: rk,
                    text: m.body,
                    ts: m.created_at,
                    golden: !!m.is_golden,
                    is_you: m.user_id === uid,
                    is_seed: false,
                    vip: (rk || 99) <= VIP_SIZE
                  });
                });
                return messages;
              });
            })
          : Promise.resolve([]);

        return step.then(function () {
          return {
            ok: true,
            room: {
              id: info.id,
              code: info.code,
              participants: info.participants,
              threshold: info.threshold,
              is_open: info.is_open,
              cutoff: info.cutoff,
              entry_amount: info.entry_amount,
              viewer_rank: viewerRank || null,
              can_post: canPost
            },
            locked: !info.is_open,
            messages: messages,
            hidden_count: hidden,
            blocked: blockedList(),
            viewer: {
              mode: viewer.mode,
              rank: viewerRank || null,
              is_vip: canPost,
              cutoff: info.cutoff,
              entry_amount: info.entry_amount,
              can_post: canPost,
              banned: viewerBanned
            }
          };
        });
      });
    });
  }

  function handleChatPost(body) {
    return ensureSession().then(function (s) {
      var uid = s.user_id;
      var roomId = normalizeRoom(body.room);
      var text = cleanBody(body.text, 281);
      if (!text || text.length < 1) fail(400, 'invalid_message', 'message is empty');
      if (text.length > 280) fail(400, 'message_too_long', 'message is too long');
      if (containsLink(text)) fail(400, 'link_not_allowed', 'external links are not allowed');
      var golden = body.golden === true;

      return loadLiveData().then(function (d) {
        var seasonNo = d.season.season_no;
        var viewerBanned = !!(d.profile && d.profile.is_banned);
        if (viewerBanned) fail(403, 'banned', 'you are banned');

        if (!golden) {
          var roomCode = roomId === 'global' ? 'GLOBAL' : roomId;
          return rest('POST', 'lounge_messages', {
            body: { season_no: seasonNo, room_code: roomCode, user_id: uid, body: text },
            prefer: 'return=representation'
          }).then(function (res) {
            if (!res.ok) throwRest(res, 'vip_required');
            var row = (res.data && res.data[0]) || {};
            return { ok: true, golden: false, message_id: row.id || null, room: roomId };
          });
        }

        // 황금 메시지: 서버에서 VIP/방 상태 확인 → Paddle 결제 → 웹훅 기록 대기
        var before = buildState(d);
        return edgeFn('create-checkout', { purpose: 'golden_message', room_code: roomId, message: text }).then(function (co) {
          var openOpts = co.transaction_id
            ? { transactionId: co.transaction_id }
            : { priceId: co.price_id, customData: co.custom_data };
          if (!openOpts.transactionId && !openOpts.priceId) fail(500, 'checkout_error', 'checkout has no price or transaction');
          return paddleOpen(openOpts);
        }).then(function (result) {
          if (!result.transactionId) fail(502, 'checkout_error', 'missing transaction id from Paddle');
          return waitForRow(
            'lounge_messages?select=id,is_golden,created_at&paddle_txn_id=eq.' + encodeURIComponent(result.transactionId) + '&limit=1',
            40, 1500
          ).catch(function (e) {
            if (e && e.code === 'payment_pending') {
              showLiveNotice('결제는 완료되었어요. 황금 메시지 반영 중입니다 — 잠시 후 라운지에 보입니다.');
            }
            throw e;
          }).then(function (row) {
            return { ok: true, golden: true, message_id: row.id, room: roomId, state: before };
          });
        });
      });
    });
  }

  function feedPayloadFor(uid) {
    return loadLiveData().then(function (d) {
      var rankings = d.rankings || [];
      var rankMap = {};
      rankings.forEach(function (r) { rankMap[r.user_id] = r; });
      return rest('GET', 'feed_posts?select=id,user_id,body,image_url,created_at&season_no=eq.' + encodeURIComponent(d.season.season_no) + '&is_deleted=eq.false&order=created_at.desc&limit=100')
        .then(function (pres) {
          if (!pres.ok) throwRest(pres, 'feed_load_failed');
          var rows = pres.data || [];
          var ids = [];
          rows.forEach(function (p) { if (ids.indexOf(p.user_id) < 0) ids.push(p.user_id); });
          var pStep = ids.length
            ? rest('GET', 'profiles?select=user_id,nickname,country_code,gender,is_banned&user_id=in.(' + ids.join(',') + ')&limit=500')
            : Promise.resolve({ ok: true, data: [] });
          return pStep.then(function (profRes) {
            if (!profRes.ok) throwRest(profRes, 'profile_load_failed');
            var profs = {};
            (profRes.data || []).forEach(function (p) { profs[p.user_id] = p; });
            return rest('GET', 'feed_likes?select=post_id,user_id&limit=2000').then(function (lres) {
              var likesByPost = {};
              (lres.ok && lres.data ? lres.data : []).forEach(function (l) {
                if (!likesByPost[l.post_id]) likesByPost[l.post_id] = [];
                likesByPost[l.post_id].push(l.user_id);
              });
              var posts = [];
              rows.forEach(function (p) {
                var prof = profs[p.user_id] || {};
                if (prof.is_banned) return;
                var ranked = rankMap[p.user_id] || null;
                var rk = ranked ? Number(ranked.rank) : null;
                var likes = likesByPost[p.id] || [];
                posts.push({
                  id: p.id,
                  nickname: prof.nickname || 'Patron',
                  country: (ranked && ranked.country_code) || prof.country_code || '',
                  gender: prof.gender || '',
                  text: p.body || '',
                  image: p.image_url || null,
                  ts: p.created_at,
                  demo: false,
                  author_rank: rk,
                  author_top10: !!(rk && rk <= VIP_SIZE),
                  author_is_you: p.user_id === uid,
                  like_count: likes.length,
                  liked_by_me: likes.indexOf(uid) >= 0,
                  is_you: p.user_id === uid,
                  can_delete: p.user_id === uid
                });
              });
              posts.sort(function (x, y) { return String(y.ts).localeCompare(String(x.ts)); });
              return { ok: true, posts: posts, count: posts.length };
            });
          });
        });
    });
  }

  function handleFeedGet() {
    return ensureSession().then(function (s) { return feedPayloadFor(s.user_id); });
  }

  function handleFeedPost(body) {
    return ensureSession().then(function (s) {
      var uid = s.user_id;
      var text = cleanBody(body.text, 281);
      if (text.length > 280) fail(400, 'invalid_message', 'post is too long');
      if (containsLink(text)) fail(400, 'link_not_allowed', 'external links are not allowed');
      var image = typeof body.image === 'string' && body.image ? body.image : null;
      if (!text && !image) fail(400, 'invalid_message', 'write something or add a photo');
      var gender = body.gender === 'f' || body.gender === 'm' ? body.gender : '';

      return loadLiveData().then(function (d) {
        if (d.profile && d.profile.is_banned) fail(403, 'banned', 'you are banned');
        var seasonNo = d.season.season_no;
        var patch = {};
        if (gender && (!d.profile || d.profile.gender !== gender)) patch.gender = gender;
        var pre = Object.keys(patch).length
          ? rest('PATCH', 'profiles?user_id=eq.' + encodeURIComponent(uid), { body: patch, prefer: 'return=minimal' })
          : Promise.resolve({ ok: true });
        return pre.then(function () {
          if (!image) return null;
          var parsed = dataUrlToBlob(image);
          if (!parsed) fail(400, 'invalid_image', 'image data is invalid');
          var mime = parsed.mime.toLowerCase();
          if (['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'].indexOf(mime) < 0) fail(400, 'invalid_image', 'unsupported image type');
          if (parsed.blob.size > 3145728) fail(400, 'image_too_big', 'image is larger than 3MB');
          var ext = mime === 'image/png' ? 'png' : (mime === 'image/webp' ? 'webp' : (mime === 'image/gif' ? 'gif' : 'jpg'));
          var fname = uid + '/' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10) + '.' + ext;
          return storageUpload('feed-images/' + fname, parsed.blob, parsed.mime);
        }).then(function (imageUrl) {
          return rest('POST', 'feed_posts', {
            body: { season_no: seasonNo, user_id: uid, body: text, image_url: imageUrl || null },
            prefer: 'return=minimal'
          });
        }).then(function (ins) {
          if (!ins.ok) throwRest(ins, 'banned');
          return feedPayloadFor(uid);
        });
      });
    });
  }

  function handleFeedLike(body) {
    return ensureSession().then(function (s) {
      var uid = s.user_id;
      var postId = String(body.post_id || '');
      if (!UUID_RE.test(postId)) fail(400, 'invalid_post_id', 'post_id is required');
      return rest('GET', 'feed_likes?select=post_id&post_id=eq.' + encodeURIComponent(postId) + '&user_id=eq.' + encodeURIComponent(uid) + '&limit=1')
        .then(function (res) {
          var exists = !!(res.ok && res.data && res.data.length);
          var step = exists
            ? rest('DELETE', 'feed_likes?post_id=eq.' + encodeURIComponent(postId) + '&user_id=eq.' + encodeURIComponent(uid), { prefer: 'return=minimal' })
            : rest('POST', 'feed_likes', { body: { post_id: postId, user_id: uid }, prefer: 'return=minimal' });
          return step.then(function (w) {
            if (!w.ok) throwRest(w, 'like_failed');
            return feedPayloadFor(uid).then(function (payload) {
              payload.liked = !exists;
              payload.post_id = postId;
              return payload;
            });
          });
        });
    });
  }

  function handleFeedDelete(body) {
    return ensureSession().then(function (s) {
      var uid = s.user_id;
      var postId = String(body.post_id || '');
      if (!UUID_RE.test(postId)) fail(400, 'invalid_post_id', 'post_id is required');
      return rest('GET', 'feed_posts?select=id,user_id&id=eq.' + encodeURIComponent(postId) + '&limit=1').then(function (res) {
        var row = res.ok && res.data && res.data[0];
        if (!row) fail(404, 'post_not_found', 'post does not exist');
        if (row.user_id !== uid) fail(403, 'not_owner', 'only the author can delete this post');
        return rest('PATCH', 'feed_posts?id=eq.' + encodeURIComponent(postId) + '&user_id=eq.' + encodeURIComponent(uid), { body: { is_deleted: true }, prefer: 'return=minimal' })
          .then(function (w) {
            if (!w.ok) throwRest(w, 'delete_failed');
            return feedPayloadFor(uid);
          });
      });
    });
  }

  function handleFeedReport(body) {
    return ensureSession().then(function (s) {
      var uid = s.user_id;
      var postId = String(body.post_id || '');
      if (!UUID_RE.test(postId)) fail(400, 'invalid_post_id', 'post_id is required');
      var reason = String(body.reason || 'other').toLowerCase();
      if (['spam', 'abuse', 'other'].indexOf(reason) < 0) fail(400, 'invalid_reason', 'invalid reason');
      return rest('POST', 'reports', {
        body: { target_type: 'post', target_id: postId, reporter_id: uid, reason: reason },
        prefer: 'return=representation'
      }).then(function (res) {
        if (!res.ok) {
          if (res.data && res.data.code === '23505') fail(409, 'already_reported', 'already reported');
          throwRest(res, 'report_failed');
        }
        var row = (res.data && res.data[0]) || {};
        return { ok: true, report_id: row.id || null, open_reports: 0 };
      });
    });
  }

  function handleReportMessage(body) {
    return ensureSession().then(function (s) {
      var uid = s.user_id;
      var msgId = String(body.message_id || '');
      if (!UUID_RE.test(msgId)) fail(404, 'message_not_found', 'message does not exist');
      var reason = String(body.reason || 'other').toLowerCase();
      if (['spam', 'abuse', 'other'].indexOf(reason) < 0) fail(400, 'invalid_reason', 'invalid reason');
      return rest('POST', 'reports', {
        body: { target_type: 'message', target_id: msgId, reporter_id: uid, reason: reason },
        prefer: 'return=representation'
      }).then(function (res) {
        if (!res.ok) {
          if (res.data && res.data.code === '23505') fail(409, 'already_reported', 'already reported');
          throwRest(res, 'report_failed');
        }
        var row = (res.data && res.data[0]) || {};
        return { ok: true, report_id: row.id || null, open_reports: 0 };
      });
    });
  }

  function handleBlock(body, add) {
    return ensureSession().then(function (s) {
      var uid = s.user_id;
      var nick = cleanLine(body.nickname, 20);
      if (!nick) fail(400, 'invalid_nickname', 'invalid nickname');
      var list = blockedList();
      if (add) {
        return rest('GET', 'profiles?select=user_id,nickname&user_id=eq.' + encodeURIComponent(uid) + '&limit=1').then(function (res) {
          var me = res.ok && res.data && res.data[0];
          if (me && String(me.nickname || '').toLowerCase() === nick.toLowerCase()) fail(400, 'cannot_block_self', 'you cannot block yourself');
          var exists = list.some(function (b) { return String(b).toLowerCase() === nick.toLowerCase(); });
          if (!exists) { list.push(nick); saveBlocked(list); }
          return { ok: true, blocked: list.slice() };
        });
      }
      list = list.filter(function (b) { return String(b).toLowerCase() !== nick.toLowerCase(); });
      saveBlocked(list);
      return { ok: true, blocked: list.slice() };
    });
  }

  function handleWaitlist(body) {
    return ensureSession().then(function () {
      var contact = String(body.contact || '').trim();
      if (!contact || contact.length > 120 || !EMAIL_RE.test(contact)) {
        fail(400, 'invalid_contact', 'enter a valid email address');
      }
      var cc = String(body.country || '').trim().toUpperCase();
      if (!cc || !COUNTRY_RE.test(cc)) fail(400, 'invalid_country', 'invalid country');
      var note = cleanLine(body.note, 201);
      if (note.length > 200) fail(400, 'invalid_note', 'note is too long');
      return rest('POST', 'rpc/join_waitlist', { body: { p_contact: contact, p_country: cc, p_note: note } }).then(function (res) {
        if (!res.ok) {
          var msg = String((res.data && (res.data.message || res.data.error || res.data.msg)) || res.text || '');
          if (msg.indexOf('duplicate') >= 0 || res.status === 409 || (res.data && res.data.code === '23505')) fail(409, 'duplicate', 'already registered');
          if (msg.indexOf('invalid_contact') >= 0) fail(400, 'invalid_contact', 'invalid contact');
          if (msg.indexOf('invalid_country') >= 0) fail(400, 'invalid_country', 'invalid country');
          if (msg.indexOf('invalid_note') >= 0) fail(400, 'invalid_note', 'invalid note');
          fail(res.status || 500, 'waitlist_failed', msg || 'waitlist failed');
        }
        var data = res.data || {};
        return { ok: true, position: Number(data.position) || 1, id: data.id || null };
      });
    });
  }

  // ---- 운영자(admin-actions Edge Function: 서버가 profiles.role='admin' 검증) ----
  function handleAdminStats() {
    return edgeFn('admin-actions', { action: 'stats' });
  }
  function handleAdminReport(body) {
    return edgeFn('admin-actions', { action: 'report', report_id: String(body.report_id || ''), op: String(body.action || '') });
  }
  function handleAdminUser(body) {
    return edgeFn('admin-actions', { action: 'user', nickname: String(body.nickname || ''), op: String(body.action || '') });
  }
  function handleSeasonReset(body) {
    if (body.confirm !== true) fail(400, 'confirmation_required', 'confirm must be true');
    return edgeFn('admin-actions', { action: 'reset', confirm: true }).then(function (data) {
      return snapshotLive().then(function (state) {
        return { ok: true, archived: data.archived || null, new_season: data.new_season || null, state: state };
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Router
  // ---------------------------------------------------------------------------
  function route(method, pathname, sp, body) {
    if (method === 'GET' && pathname === '/api/health') return handleHealth();
    if (method === 'GET' && pathname === '/api/state') return snapshotLive();
    if (method === 'GET' && pathname === '/api/chat') return handleChatGet(sp);
    if (method === 'GET' && pathname === '/api/feed') return handleFeedGet();
    if (method === 'POST' && pathname === '/api/boost/preview') return handlePreview(body);
    if (method === 'POST' && pathname === '/api/boost/estimates') return handleEstimates(body);
    if (method === 'POST' && pathname === '/api/boost') return handleBoost(body);
    if (method === 'POST' && pathname === '/api/trial') return handleTrial(body);
    if (method === 'POST' && pathname === '/api/chat') return handleChatPost(body);
    if (method === 'POST' && pathname === '/api/report') return handleReportMessage(body);
    if (method === 'POST' && pathname === '/api/block') return handleBlock(body, true);
    if (method === 'POST' && pathname === '/api/unblock') return handleBlock(body, false);
    if (method === 'POST' && pathname === '/api/feed') return handleFeedPost(body);
    if (method === 'POST' && pathname === '/api/feed/like') return handleFeedLike(body);
    if (method === 'POST' && pathname === '/api/feed/delete') return handleFeedDelete(body);
    if (method === 'POST' && pathname === '/api/feed/report') return handleFeedReport(body);
    if (method === 'POST' && pathname === '/api/waitlist') return handleWaitlist(body);
    if (method === 'POST' && pathname === '/api/admin/stats') return handleAdminStats(body);
    if (method === 'POST' && pathname === '/api/admin/report') return handleAdminReport(body);
    if (method === 'POST' && pathname === '/api/admin/user') return handleAdminUser(body);
    if (method === 'POST' && pathname === '/api/season/reset') return handleSeasonReset(body);
    return Promise.reject(new ApiError(404, 'not_found', 'Unknown API route'));
  }

  function liveFetch(input, init) {
    var rawUrl = typeof input === 'string' ? input : (input && input.url ? input.url : String(input));
    var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    var parsed;
    try {
      parsed = new URL(rawUrl, window.location.href);
    } catch (e) {
      return Promise.reject(new TypeError('CROWNRANK live adapter: invalid URL ' + rawUrl));
    }
    var isLocal = (parsed.origin === window.location.origin) || parsed.origin === 'null' || parsed.protocol === 'file:';
    if (!isLocal || parsed.pathname.indexOf('/api/') !== 0) {
      // 사이트가 직접 외부 호스트로 요청을 보내지 않도록 차단 (어댑터 내부 통신은 XHR 사용)
      return Promise.reject(new TypeError('CROWNRANK live adapter: blocked network request to ' + rawUrl));
    }
    var body = {};
    if (method === 'POST' && init && init.body != null && init.body !== '') {
      try { body = (typeof init.body === 'string') ? JSON.parse(init.body) : init.body; } catch (e) { body = {}; }
      if (!body || typeof body !== 'object') body = {};
    }
    return new Promise(function (resolve) {
      setTimeout(resolve, 0);
    }).then(function () {
      return route(method, parsed.pathname, parsed.searchParams, body);
    }).then(function (payload) {
      return jsonResponse(200, payload);
    }).catch(function (e) {
      if (e && e.isApiError) {
        var out = { ok: false, error: e.code, message: e.message };
        Object.keys(e.extra || {}).forEach(function (k) { out[k] = e.extra[k]; });
        return jsonResponse(e.status || 500, out);
      }
      return jsonResponse(500, { ok: false, error: 'internal_error', message: String((e && e.message) || e) });
    });
  }

  // mock-api.js 가 설치한 fetch 를 LIVE 어댑터로 교체
  window.fetch = liveFetch;

  // 헤더의 DEMO 칩을 LIVE 로 표시 (DEMO 모드에서는 호출되지 않음)
  function markLiveChip() {
    try {
      var chip = document.querySelector('.season-top .demo-chip');
      if (chip) {
        // app.js 의 applyStaticI18n() 이 다시 DEMO 로 덮어쓰지 않도록 data-i18n 을 떼어 낸다.
        chip.removeAttribute('data-i18n');
        chip.textContent = 'LIVE';
        chip.setAttribute('data-live', '1');
      }
    } catch (e) { /* ignore */ }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', markLiveChip);
  else markLiveChip();
  // app.js 초기화(applyStaticI18n) 이후에 한 번 더 보정
  window.addEventListener('load', markLiveChip);

  // 디버그/검증용 공개 표면
  window.__crownrankLive = {
    isLive: true,
    baseUrl: BASE,
    session: function () { return clone(session || loadSession() || null); },
    ensureSession: function () { return ensureSession().then(function (s) { return { user_id: s.user_id, expires_at: s.expires_at }; }); },
    signOut: function () { clearSession(); session = null; return true; },
    snapshot: snapshotLive,
    refreshToken: function () { return ensureSession(true); }
  };
})();

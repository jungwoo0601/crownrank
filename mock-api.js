/* ==========================================================================
   CROWNRANK — mock-api.js
   Standalone, backend-free Pickle Mini-App API layer.

   Faithfully replicates the HTTP API of apex10-global/server.py in the browser
   and intercepts window.fetch for same-origin /api/* calls, so app.js runs
   unchanged against:

     GET  /api/state?client_id=       POST /api/boost
     GET  /api/chat?client_id=        POST /api/boost/preview
     GET  /api/health                 POST /api/chat
                                      POST /api/report
                                      POST /api/block
                                      POST /api/unblock
                                      POST /api/season/reset
                                      POST /api/waitlist

   Persistence (localStorage, ONE key per domain):
     apex10_state_v1      season snapshot + mutations (boost / chat / reset)
     apex10_waitlist_v1   early-access waitlist entries
     apex10_reports_v1    moderation reports
     apex10_blocked_v1    blocked nicknames per client id
     apex10_lang_v1       chosen language            (written by app.js on tap)
     apex10_client_id_v1  anonymous device client id (written once by app.js)

   Everything is written ONLY when the user performs an action — never on page
   load or on a timer. An automatic weekly rotation (after Monday 00:00 UTC)
   stays in memory until the next user action persists it.

   No alert() / confirm() / prompt(). fetch() never reaches any host.
   ========================================================================== */
(function () {
  'use strict';

  var SEED = window.APEX10_SEED_STATE;
  var COUNTRIES = window.APEX10_COUNTRIES || [];
  var COUNTRY_NAMES_EN = window.APEX10_COUNTRY_NAMES_EN || {};
  if (!SEED) return;

  // ---- constants (mirrors server.py) --------------------------------------
  var MIN_AMOUNT = 10; // mirrors apex10-global/server.py (minimum boost $10)
  var MAX_AMOUNT = 100000;
  var VIP_SIZE = 10;
  var NICKNAME_MIN = 2, NICKNAME_MAX = 20;
  var MOTTO_MAX = 60;
  var CHAT_MAX = 280;
  var NOTE_MAX = 200;

  var KEYS = {
    state: 'apex10_state_v1',
    waitlist: 'apex10_waitlist_v1',
    reports: 'apex10_reports_v1',
    blocked: 'apex10_blocked_v1',
    lang: 'apex10_lang_v1',
    clientId: 'apex10_client_id_v1'
  };

  var COUNTRY_CODES = {};
  COUNTRIES.forEach(function (c) { COUNTRY_CODES[c.code] = true; });

  // Fictional patron roster rotation (mirrors server.py ALT_NICKNAMES).
  var ALT_NICKNAMES = [
    'SeoulMeridian', 'ShibuyaPeak', 'FifthAveOne', 'OasisVault', 'LouvreBaron',
    'MatterhornVC', 'Gwanghwamun', 'KensingtonOne', 'MarinaReserve', 'BavariaGold',
    'OttawaCrown', 'BroadwayDuke', 'YeouidoPrime', 'GionSilk', 'EmiratesFirst',
    'MayfairClub', 'SentosaVault', 'BaselPrivate', 'TribecaBaron', 'MunichMark',
    'CalgaryCrown', 'SaintHonore', 'HaeundaeTide', 'UmedaZenith', 'SavileRowKo',
    'MarinaBayOr', 'WhistlerPine', 'StuttgartHaus', 'LuganoLock', 'CannesSol',
    'RiyadhPearl'
  ];

  var SEED_CHAT_LINES = [
    ['K_Vanguard', 'Seoul holding the crown again this week. Good to see the table full.'],
    ['TokyoApex', 'December flows were wild. Next week is mine.'],
    ['SohoCap', 'Quietly watching from Manhattan. Nice moves, everyone.'],
    ['DuneCrown', 'The lounge gets better every season. Welcome to the new faces.'],
    ['NoirParis', 'Elegance is keeping your nerve when the countdown hits D-01.'],
    ['AlpineVC', 'Anyone else tracking the Monday 00:00 UTC reset like a market open?'],
    ['SejongClub', 'Patience and position. That is the whole game.'],
    ['AtlasLion', 'London is awake. Let\'s keep it civilised in here.'],
    ['MerlionPrime', 'Singapore checking in. The cutoff is moving fast this week.'],
    ['RheinGold', 'Holding the #10 seat by discipline alone. Come and take it.']
  ];

  // ---- moderation lists (mirrors server.py) -------------------------------
  var PROFANITY_ASCII = [
    'fuck', 'fucking', 'shit', 'bitch', 'asshole', 'bastard', 'cunt', 'dick',
    'pussy', 'whore', 'slut', 'nigger', 'faggot', 'retard', 'motherfucker'
  ];
  var PROFANITY_SUBSTR = [
    '시발', '씨발', '시바', '병신', '개새끼', '좆', '썅', '닥쳐', '존나', '미친놈',
    'ㅅㅂ', 'ㅂㅅ', '꺼져', '지랄'
  ];

  function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  var PROFANITY_ASCII_RE = new RegExp(
    '(^|[^A-Za-z])(' + PROFANITY_ASCII.map(escapeRe).join('|') + ')(s|es|ed|er|ers|ing|y|ty)?(?![A-Za-z])', 'gi'
  );
  var PROFANITY_SUBSTR_RE = new RegExp(PROFANITY_SUBSTR.map(escapeRe).join('|'), 'g');
  var URL_RE = /(https?:\/\/|www\.)/gi;
  var REPEAT_RE = /(.)\1{14,}/;
  var CONTROL_RE = /[\x00-\x1f\x7f]/g;
  var NICKNAME_RE = /^[\p{L}\p{N}\p{M}_\-. ]+$/u;
  var CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  var HANDLE_RE = /^@[A-Za-z0-9_.]{2,30}$/;

  // ---- errors --------------------------------------------------------------
  function ApiError(status, code, message, extra) {
    this.status = status;
    this.code = code;
    this.message = message;
    this.extra = extra || {};
    this.isApiError = true;
  }
  function fail(status, code, message, extra) {
    throw new ApiError(status, code, message, extra);
  }

  // ---- small helpers -------------------------------------------------------
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function pad2(n) { n = Number(n) || 0; return (n < 10 ? '0' : '') + n; }
  function pad3(n) { n = Number(n) || 0; return (n < 10 ? '00' : n < 100 ? '0' : '') + n; }
  function pad5(n) {
    n = Number(n) || 0;
    var s = String(n);
    while (s.length < 5) s = '0' + s;
    return s;
  }
  function repeatChar(ch, n) { var s = ''; while (s.length < n) s += ch; return s; }
  function iso(d) { return new Date(d).toISOString().replace('.000Z', 'Z'); }
  function pyRound(x) {
    var f = Math.floor(x);
    var d = x - f;
    if (d > 0.5) return f + 1;
    if (d < 0.5) return f;
    return (f % 2 === 0) ? f : f + 1; // banker's rounding, like Python round()
  }

  function toDate(v) {
    if (v instanceof Date) return v;
    return new Date(String(v).replace('Z', '+00:00'));
  }
  function nextMondayUtc(now) {
    var d = toDate(now);
    var wd = (d.getUTCDay() + 6) % 7; // Monday = 0
    var daysAhead = (7 - wd) % 7;
    if (daysAhead === 0) daysAhead = 7;
    var t = new Date(d.getTime() + daysAhead * 86400000);
    return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), 0, 0, 0, 0));
  }
  function isoWeek(now) {
    var d = toDate(now);
    var t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    var dayNum = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - dayNum);
    var yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
    return Math.ceil((((t.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  }
  function seasonLabel(season, week) {
    return 'SEASON ' + pad2(season) + ' · W' + pad2(week);
  }

  // ---- localStorage (write only on user action) ---------------------------
  function readJSON(key) {
    try {
      var raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function writeJSON(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* private mode / quota */ }
  }

  var store = (function () {
    var savedState = readJSON(KEYS.state);
    var st = (savedState && typeof savedState === 'object' && Array.isArray(savedState.individuals) &&
      Array.isArray(savedState.hall_of_fame) && Array.isArray(savedState.chat)) ? savedState : clone(SEED);
    var savedReports = readJSON(KEYS.reports);
    var savedBlocks = readJSON(KEYS.blocked);
    var savedWaitlist = readJSON(KEYS.waitlist);
    if (!Array.isArray(savedReports)) savedReports = Array.isArray(st.reports) ? st.reports : [];
    if (!savedBlocks || typeof savedBlocks !== 'object' || Array.isArray(savedBlocks)) {
      savedBlocks = (st.blocks && typeof st.blocks === 'object') ? st.blocks : {};
    }
    if (!Array.isArray(savedWaitlist)) savedWaitlist = [];
    st.reports = savedReports;
    st.blocks = savedBlocks;
    if (!st.seq || typeof st.seq !== 'object') st.seq = { individual: 9000, message: 9000, report: 1 };
    if (st.seq.individual == null) st.seq.individual = 9000;
    if (st.seq.message == null) st.seq.message = 9000;
    if (st.seq.report == null) st.seq.report = 1;
    return { state: st, reports: savedReports, blocks: savedBlocks, waitlist: savedWaitlist };
  })();

  function saveState() {
    var st = store.state;
    var core = {};
    Object.keys(st).forEach(function (k) {
      if (k !== 'reports' && k !== 'blocks') core[k] = st[k];
    });
    writeJSON(KEYS.state, core);
  }
  function saveReports() { writeJSON(KEYS.reports, store.reports); }
  function saveBlocks() { writeJSON(KEYS.blocked, store.blocks); }
  function saveWaitlist() { writeJSON(KEYS.waitlist, store.waitlist); }

  // ---- text cleaning / validation (mirrors server.py) ---------------------
  function filterProfanity(text) {
    var hits = 0;
    var out = String(text).replace(PROFANITY_ASCII_RE, function (m, pre, w, suffix) {
      hits += 1;
      return pre + repeatChar('*', w.length + (suffix ? suffix.length : 0));
    });
    out = out.replace(PROFANITY_SUBSTR_RE, function (m) {
      hits += 1;
      return repeatChar('*', m.length);
    });
    return { text: out, hits: hits };
  }

  function cleanSingleLine(value, maxLen, field, minLen) {
    if (value == null) value = '';
    if (typeof value !== 'string') fail(400, 'invalid_' + field, field + ' must be a string');
    var text = value.replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim();
    if (text.length < (minLen || 0)) fail(400, 'invalid_' + field, field + ' is too short');
    if (text.length > maxLen) fail(400, 'invalid_' + field, field + ' is too long');
    return text;
  }

  function validateClientId(value) {
    if (value == null) return '';
    if (typeof value !== 'string' || !CLIENT_ID_RE.test(value)) {
      fail(400, 'invalid_client_id', 'client_id format is invalid');
    }
    return value;
  }

  function validateNickname(value) {
    var text = cleanSingleLine(value, NICKNAME_MAX, 'nickname', NICKNAME_MIN);
    if (!NICKNAME_RE.test(text)) {
      fail(400, 'invalid_nickname', 'nickname may contain letters, numbers, spaces, ".", "_" and "-" only');
    }
    if (filterProfanity(text).hits) fail(400, 'nickname_blocked', 'nickname contains blocked words');
    return text;
  }

  function validateMotto(value) {
    return filterProfanity(cleanSingleLine(value, MOTTO_MAX, 'motto', 0)).text;
  }

  function validateCountry(value) {
    if (typeof value !== 'string' || !COUNTRY_CODES[value.toUpperCase()]) {
      fail(400, 'invalid_country', 'country code is not supported');
    }
    return value.toUpperCase();
  }

  function parseAmount(value) {
    if (typeof value === 'boolean' || value == null) fail(400, 'invalid_amount', 'amount must be a number');
    if (typeof value === 'string') {
      var s = value.trim().replace(/,/g, '').replace(/\$/g, '');
      if (s === '' || isNaN(Number(s))) fail(400, 'invalid_amount', 'amount must be a number');
      value = Number(s);
    }
    if (typeof value !== 'number' || !isFinite(value)) fail(400, 'invalid_amount', 'amount must be a number');
    if (!Number.isInteger(value)) fail(400, 'invalid_amount', 'amount must be a whole number');
    if (value < MIN_AMOUNT || value > MAX_AMOUNT) {
      fail(400, 'invalid_amount', 'amount must be between $' + MIN_AMOUNT + ' and $' + MAX_AMOUNT);
    }
    return value;
  }

  function validateChatText(value) {
    if (typeof value !== 'string') fail(400, 'invalid_message', 'message must be a string');
    var text = value.replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim();
    if (!text) fail(400, 'invalid_message', 'message is empty');
    if (text.length > CHAT_MAX) fail(400, 'message_too_long', 'message exceeds ' + CHAT_MAX + ' characters');
    var urls = text.match(URL_RE) || [];
    if (urls.length > 2 || REPEAT_RE.test(text)) fail(400, 'spam_detected', 'message looks like spam');
    return filterProfanity(text).text;
  }

  function validateContact(value) {
    if (typeof value !== 'string') fail(400, 'invalid_contact', 'contact is required');
    var contact = value.trim();
    if (contact.length > 120) fail(400, 'invalid_contact', 'contact is too long');
    if (EMAIL_RE.test(contact) || HANDLE_RE.test(contact)) return contact;
    fail(400, 'invalid_contact', 'enter a valid email or @handle');
  }

  // ---- ranking helpers (pure) ---------------------------------------------
  function sortIndividuals(individuals) {
    return individuals.slice().sort(function (a, b) {
      var d = Number(b.amount) - Number(a.amount);
      if (d !== 0) return d;
      var na = String(a.nickname).toLowerCase();
      var nb = String(b.nickname).toLowerCase();
      if (na < nb) return -1;
      if (na > nb) return 1;
      var ia = String(a.id), ib = String(b.id);
      return ia < ib ? -1 : ia > ib ? 1 : 0;
    });
  }

  function countryBoard(individuals) {
    var acc = {};
    var order = [];
    individuals.forEach(function (r) {
      var c = acc[r.country];
      if (!c) {
        c = acc[r.country] = { code: r.country, amount: 0, patrons: 0 };
        order.push(c);
      }
      c.amount += Number(r.amount);
      c.patrons += 1;
    });
    var board = order.slice().sort(function (a, b) {
      if (b.amount !== a.amount) return b.amount - a.amount;
      return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
    });
    board.forEach(function (c, i) { c.rank = i + 1; });
    return board;
  }

  function vipCutoffFromRanked(ranked) {
    if (ranked.length >= VIP_SIZE) return Number(ranked[VIP_SIZE - 1].amount);
    if (ranked.length) return Number(ranked[ranked.length - 1].amount);
    return 0;
  }
  function entryAmountFromCutoff(cutoff) {
    return Math.max(MIN_AMOUNT, Number(cutoff) + 10);
  }

  // ---- seeding & rotation --------------------------------------------------
  // SEED.individuals is the canonical SEED_ROSTER (season 12, factor 1.0) in order.
  var BASE_ROSTER = SEED.individuals;

  function buildRoster(season, now) {
    var k = Math.max(0, Number(season) - 12);
    var names = BASE_ROSTER.map(function (r) { return r.nickname; });
    var factor = 1.0;
    if (k > 0) {
      var shift = k % ALT_NICKNAMES.length;
      names = ALT_NICKNAMES.slice(shift).concat(ALT_NICKNAMES.slice(0, shift));
      factor = 1.0 + ((((k * 7) % 11) - 5) / 100.0);
    }
    var ts = iso(now);
    return BASE_ROSTER.map(function (r, i) {
      var amount = Math.max(10, pyRound((Number(r.amount) * factor) / 10.0) * 10);
      return {
        id: 'p' + pad2(season) + pad2(i + 1),
        nickname: names[i],
        country: r.country,
        amount: amount,
        motto: r.motto,
        owner_client_id: null,
        created_at: ts,
        seed: true
      };
    });
  }

  function buildSeedChat(st, now) {
    var ranked = sortIndividuals(st.individuals);
    var n = Math.min(SEED_CHAT_LINES.length, ranked.length);
    var out = [];
    var base = toDate(now).getTime();
    for (var j = 0; j < n; j++) {
      var rec = ranked[j];
      var agoMinutes = (n - j) * 165 + (j % 3) * 7;
      out.push({
        id: 'm' + pad2(st.season) + pad3(j + 1),
        nickname: rec.nickname,
        country: rec.country,
        rank: j + 1,
        text: SEED_CHAT_LINES[j][1],
        ts: iso(new Date(base - agoMinutes * 60000)),
        seed: true
      });
    }
    return out;
  }

  // ---- weekly lifecycle ----------------------------------------------------
  function archiveRecord(now) {
    var st = store.state;
    var ranked = sortIndividuals(st.individuals);
    var total = 0;
    ranked.forEach(function (r) { total += Number(r.amount); });
    var board = countryBoard(st.individuals);
    var top10 = ranked.slice(0, VIP_SIZE).map(function (r, i) {
      return { rank: i + 1, nickname: r.nickname, country: r.country, amount: Number(r.amount), motto: r.motto || '' };
    });
    var champion = board.length ? { code: board[0].code, amount: Number(board[0].amount) } : null;
    return {
      season: Number(st.season),
      week: Number(st.week),
      label: seasonLabel(st.season, st.week),
      total_pool: total,
      champion: champion,
      top10: top10,
      archived_at: iso(now),
      seed: false
    };
  }

  function archiveAndRotate(now) {
    var st = store.state;
    var record = archiveRecord(now);
    st.hall_of_fame.unshift(record);
    st.season = Number(st.season) + 1;
    st.week = isoWeek(now);
    st.reset_at = iso(nextMondayUtc(now));
    st.individuals = buildRoster(st.season, now);
    st.chat = buildSeedChat(st, now);
    return record;
  }

  // Auto-rotate in memory when Monday 00:00 UTC has passed. Deliberately NOT
  // persisted here: persistence happens only when the user acts (boost/chat/
  // report/block/reset/waitlist). The rotation is deterministic, so a reload
  // before any action reproduces the same season.
  function ensureCurrent(now) {
    var guard = 0;
    while (guard < 16) {
      guard += 1;
      var resetAt = new Date(String(store.state.reset_at || ''));
      if (isNaN(resetAt.getTime())) resetAt = new Date(now.getTime() - 1000);
      if (now.getTime() < resetAt.getTime()) break;
      archiveAndRotate(now);
    }
  }

  // ---- views ---------------------------------------------------------------
  function viewerOf(st, cid) {
    var ranked = sortIndividuals(st.individuals);
    var cutoff = vipCutoffFromRanked(ranked);
    var own = null;
    var ownRank = null;
    if (cid) {
      for (var i = 0; i < ranked.length; i++) {
        if (ranked[i].owner_client_id === cid) { own = ranked[i]; ownRank = i + 1; break; }
      }
    }
    var mode = 'spectator';
    var isVip = false;
    if (own) {
      isVip = ownRank <= VIP_SIZE;
      mode = isVip ? 'vip' : 'participant';
    }
    return {
      mode: mode,
      rank: ownRank,
      is_vip: isVip,
      nickname: own ? own.nickname : null,
      country: own ? own.country : null,
      amount: own ? Number(own.amount) : 0,
      motto: own ? (own.motto || '') : '',
      cutoff: cutoff,
      entry_amount: entryAmountFromCutoff(cutoff),
      blocked: cid ? (st.blocks[cid] || []).slice() : []
    };
  }

  function snapshot(rawCid) {
    var cid = rawCid ? validateClientId(rawCid) : '';
    var now = new Date();
    ensureCurrent(now);
    var st = store.state;
    var ranked = sortIndividuals(st.individuals);
    var totalPool = 0;
    ranked.forEach(function (r) { totalPool += Number(r.amount); });
    var board = countryBoard(st.individuals);
    var v = viewerOf(st, cid);
    var ownCountry = v.country;

    var indivEntries = ranked.map(function (r, i) {
      return {
        rank: i + 1,
        id: r.id,
        nickname: r.nickname,
        country: r.country,
        amount: Number(r.amount),
        motto: r.motto || '',
        vip: i < VIP_SIZE,
        is_you: !!(cid && r.owner_client_id === cid)
      };
    });
    var top = indivEntries.slice(0, 15);
    var ownEntry = null;
    for (var i = 0; i < indivEntries.length; i++) {
      if (indivEntries[i].is_you) { ownEntry = indivEntries[i]; break; }
    }
    if (ownEntry && ownEntry.rank > 15) top = top.concat([ownEntry]);

    var countries = board.map(function (c) {
      return {
        rank: c.rank,
        code: c.code,
        amount: Number(c.amount),
        patrons: Number(c.patrons),
        share: totalPool ? Math.round((c.amount / totalPool) * 10000) / 10000 : 0,
        is_you: !!(ownCountry && c.code === ownCountry)
      };
    });

    var cutoff = vipCutoffFromRanked(ranked);
    return {
      ok: true,
      demo_mode: true,
      server_time: iso(now),
      season: Number(st.season),
      week: Number(st.week),
      season_label: seasonLabel(st.season, st.week),
      reset_at: st.reset_at,
      total_pool: totalPool,
      total_patrons: ranked.length,
      vip: {
        size: VIP_SIZE,
        cutoff: cutoff,
        entry_amount: entryAmountFromCutoff(cutoff)
      },
      countries: countries,
      individuals: top,
      individual_total: ranked.length,
      viewer: v,
      hall_of_fame: st.hall_of_fame,
      chat_meta: {
        count: (st.chat || []).length,
        can_post: v.is_vip
      },
      waitlist_count: store.waitlist.length,
      country_catalog: COUNTRIES,
      country_names_en: COUNTRY_NAMES_EN
    };
  }

  function health() {
    var now = new Date();
    return {
      ok: true,
      status: 'healthy',
      service: 'crowrank',
      demo_mode: true,
      time: iso(now),
      season: Number(store.state.season),
      week: Number(store.state.week),
      reset_at: store.state.reset_at
    };
  }

  // ---- boost ---------------------------------------------------------------
  function project(st, cid, nickname, country, amount) {
    var roster = st.individuals.map(function (r) { return Object.assign({}, r); });
    var rankedBefore = sortIndividuals(roster);
    var boardBefore = countryBoard(roster);

    var own = null;
    for (var i = 0; i < roster.length; i++) {
      if (roster[i].owner_client_id === cid) { own = roster[i]; break; }
    }
    var prevRank = null;
    var prevCountryRank = null;
    for (var c1 = 0; c1 < boardBefore.length; c1++) {
      if (boardBefore[c1].code === country) { prevCountryRank = boardBefore[c1].rank; break; }
    }
    var prevAmount = 0;
    if (own) {
      for (var i1 = 0; i1 < rankedBefore.length; i1++) {
        if (rankedBefore[i1].id === own.id) { prevRank = i1 + 1; break; }
      }
      prevAmount = Number(own.amount);
      own.amount = prevAmount + amount;
      own.nickname = nickname;
      own.country = country;
    } else {
      own = {
        id: '__you__',
        nickname: nickname,
        country: country,
        amount: amount,
        motto: '',
        owner_client_id: cid,
        seed: false
      };
      roster.push(own);
    }

    var rankedAfter = sortIndividuals(roster);
    var ownRank = 0;
    for (var i2 = 0; i2 < rankedAfter.length; i2++) {
      if (rankedAfter[i2].id === own.id) { ownRank = i2 + 1; break; }
    }
    var boardAfter = countryBoard(roster);
    var ownCountryAfter = null;
    for (var c2 = 0; c2 < boardAfter.length; c2++) {
      if (boardAfter[c2].code === country) { ownCountryAfter = boardAfter[c2]; break; }
    }
    var newCountryRank = ownCountryAfter.rank;
    var cutoffAfter = vipCutoffFromRanked(rankedAfter);

    var overtaken = [];
    if (prevCountryRank != null && newCountryRank < prevCountryRank) {
      var order = {};
      boardBefore.forEach(function (c) { order[c.rank] = c; });
      for (var rnk = prevCountryRank - 1; rnk >= newCountryRank; rnk--) {
        if (order[rnk]) overtaken.push({ code: order[rnk].code, amount: Number(order[rnk].amount) });
      }
    }

    var prevIsVip = prevRank != null && prevRank <= VIP_SIZE;
    var isVip = ownRank <= VIP_SIZE;
    var totalAfter = 0;
    rankedAfter.forEach(function (r) { totalAfter += Number(r.amount); });
    return {
      prev_rank: prevRank,
      prev_country_rank: prevCountryRank,
      prev_amount: prevAmount,
      new_total_amount: prevAmount + amount,
      rank: ownRank,
      country_rank: newCountryRank,
      country_amount: Number(ownCountryAfter.amount),
      is_new: prevRank == null,
      is_vip: isVip,
      prev_is_vip: prevIsVip,
      vip_unlocked_now: !!(isVip && !prevIsVip),
      cutoff: cutoffAfter,
      entry_amount: entryAmountFromCutoff(cutoffAfter),
      overtaken: overtaken,
      total_pool_after: totalAfter
    };
  }

  function previewBoost(cidRaw, nickname, country, amount) {
    var cid = validateClientId(cidRaw);
    if (!cid) fail(400, 'invalid_client_id', 'client_id is required');
    var nick = nickname != null ? validateNickname(nickname) : null;
    var cc = validateCountry(country);
    var amt = parseAmount(amount);
    var now = new Date();
    ensureCurrent(now);
    var st = store.state;
    if (nick == null) {
      var own = null;
      for (var i = 0; i < st.individuals.length; i++) {
        if (st.individuals[i].owner_client_id === cid) { own = st.individuals[i]; break; }
      }
      nick = own ? own.nickname : 'Patron';
    }
    for (var j = 0; j < st.individuals.length; j++) {
      var r = st.individuals[j];
      if (String(r.nickname).toLowerCase() === nick.toLowerCase() && r.owner_client_id !== cid) {
        fail(409, 'nickname_taken', 'nickname is already taken by another patron');
      }
    }
    var proj = project(st, cid, nick, cc, amt);
    proj.amount = amt;
    proj.nickname = nick;
    proj.country = cc;
    return { ok: true, projection: proj };
  }

  function boost(cidRaw, nickname, country, amount, motto) {
    var cid = validateClientId(cidRaw);
    if (!cid) fail(400, 'invalid_client_id', 'client_id is required');
    var nick = validateNickname(nickname);
    var cc = validateCountry(country);
    var amt = parseAmount(amount);
    var mottoVal = motto != null ? validateMotto(motto) : null;

    var now = new Date();
    ensureCurrent(now);
    var st = store.state;
    for (var i = 0; i < st.individuals.length; i++) {
      var r = st.individuals[i];
      if (String(r.nickname).toLowerCase() === nick.toLowerCase() && r.owner_client_id !== cid) {
        fail(409, 'nickname_taken', 'nickname is already taken by another patron');
      }
    }

    // Before-state values for the receipt.
    var rankedBefore = sortIndividuals(st.individuals);
    var boardBefore = countryBoard(st.individuals);
    var own = null;
    for (var k = 0; k < st.individuals.length; k++) {
      if (st.individuals[k].owner_client_id === cid) { own = st.individuals[k]; break; }
    }
    var prevRank = null;
    var prevCountryRank = null;
    for (var c0 = 0; c0 < boardBefore.length; c0++) {
      if (boardBefore[c0].code === cc) { prevCountryRank = boardBefore[c0].rank; break; }
    }
    if (own) {
      for (var i1 = 0; i1 < rankedBefore.length; i1++) {
        if (rankedBefore[i1].id === own.id) { prevRank = i1 + 1; break; }
      }
    }

    var recordId;
    if (own) {
      own.amount = Number(own.amount) + amt;
      own.nickname = nick;
      own.country = cc;
      if (mottoVal != null) own.motto = mottoVal;
      own.updated_at = iso(now);
      recordId = own.id;
    } else {
      var seq = Number(st.seq.individual) + 1;
      st.seq.individual = seq;
      recordId = 'p' + pad5(seq);
      own = {
        id: recordId,
        nickname: nick,
        country: cc,
        amount: amt,
        motto: mottoVal || '',
        owner_client_id: cid,
        created_at: iso(now),
        updated_at: iso(now),
        seed: false
      };
      st.individuals.push(own);
    }

    var ranked = sortIndividuals(st.individuals);
    var board = countryBoard(st.individuals);
    var ownRank = 0;
    for (var i2 = 0; i2 < ranked.length; i2++) {
      if (ranked[i2].id === recordId) { ownRank = i2 + 1; break; }
    }
    var newCountryRank = 0;
    for (var c1 = 0; c1 < board.length; c1++) {
      if (board[c1].code === cc) { newCountryRank = board[c1].rank; break; }
    }
    var cutoff = vipCutoffFromRanked(ranked);
    var isVip = ownRank <= VIP_SIZE;
    var prevIsVip = prevRank != null && prevRank <= VIP_SIZE;

    var overtaken = [];
    if (prevCountryRank != null && newCountryRank < prevCountryRank) {
      var order = {};
      boardBefore.forEach(function (c) { order[c.rank] = c; });
      for (var rnk = prevCountryRank - 1; rnk >= newCountryRank; rnk--) {
        if (order[rnk]) overtaken.push({ code: order[rnk].code, amount: Number(order[rnk].amount) });
      }
    }

    var totalPool = 0;
    ranked.forEach(function (x) { totalPool += Number(x.amount); });

    // USER ACTION → persist the mutated season state.
    saveState();

    var cardId = 'CRNK-S' + pad2(st.season) + 'W' + pad2(st.week) + '-' + recordId;
    var receipt = {
      card_id: cardId,
      season: Number(st.season),
      week: Number(st.week),
      season_label: seasonLabel(st.season, st.week),
      nickname: nick,
      country: cc,
      country_en: COUNTRY_NAMES_EN[cc] || cc,
      amount: amt,
      total_amount: Number(own.amount),
      motto: own.motto || '',
      rank: ownRank,
      prev_rank: prevRank,
      is_new: prevRank == null,
      country_rank: newCountryRank,
      prev_country_rank: prevCountryRank,
      is_vip: isVip,
      prev_is_vip: prevIsVip,
      vip_unlocked_now: !!(isVip && !prevIsVip),
      vip_cutoff: cutoff,
      entry_amount: entryAmountFromCutoff(cutoff),
      overtaken: overtaken,
      total_pool: totalPool,
      ts: iso(now),
      demo: true
    };
    return { ok: true, demo: true, receipt: receipt, state: snapshot(cid) };
  }

  // ---- VIP lounge chat -----------------------------------------------------
  function chatMessages(rawCid) {
    var cid = rawCid ? validateClientId(rawCid) : '';
    var now = new Date();
    ensureCurrent(now);
    var st = store.state;
    var v = viewerOf(st, cid);
    var blocked = {};
    v.blocked.forEach(function (b) { blocked[String(b).toLowerCase()] = true; });
    var messages = [];
    var hidden = 0;
    (st.chat || []).forEach(function (m) {
      if (blocked[String(m.nickname).toLowerCase()]) { hidden += 1; return; }
      messages.push({
        id: m.id,
        nickname: m.nickname,
        country: m.country,
        rank: m.rank != null ? m.rank : null,
        text: m.text,
        ts: m.ts,
        is_you: !!(cid && m.client_id === cid),
        is_seed: !!m.seed,
        vip: (m.rank || 99) <= VIP_SIZE
      });
    });
    return {
      ok: true,
      messages: messages,
      hidden_count: hidden,
      blocked: v.blocked,
      viewer: {
        mode: v.mode,
        rank: v.rank,
        is_vip: v.is_vip,
        cutoff: v.cutoff,
        entry_amount: v.entry_amount,
        can_post: v.is_vip
      }
    };
  }

  function postChat(cidRaw, text) {
    var cid = validateClientId(cidRaw);
    if (!cid) fail(400, 'invalid_client_id', 'client_id is required');
    var now = new Date();
    ensureCurrent(now);
    var st = store.state;
    var v = viewerOf(st, cid);
    if (!v.is_vip) {
      fail(403, 'vip_required', 'Only this week\'s TOP 10 patrons can post in the VIP Lounge', {
        cutoff: v.cutoff,
        entry_amount: v.entry_amount,
        rank: v.rank
      });
    }
    var clean = validateChatText(text);
    var seq = Number(st.seq.message) + 1;
    st.seq.message = seq;
    var msg = {
      id: 'm' + pad5(seq),
      nickname: v.nickname,
      country: v.country,
      rank: v.rank,
      text: clean,
      ts: iso(now),
      seed: false,
      client_id: cid
    };
    if (!Array.isArray(st.chat)) st.chat = [];
    st.chat.push(msg);
    saveState(); // USER ACTION
    var out = {
      id: msg.id,
      nickname: msg.nickname,
      country: msg.country,
      rank: msg.rank,
      text: msg.text,
      ts: msg.ts,
      is_you: true,
      vip: true
    };
    return { ok: true, message: out, viewer: viewerOf(st, cid) };
  }

  function report(cidRaw, messageId, reason) {
    var cid = validateClientId(cidRaw);
    if (!cid) fail(400, 'invalid_client_id', 'client_id is required');
    if (typeof messageId !== 'string' || !messageId) fail(400, 'invalid_message_id', 'message_id is required');
    reason = String(reason || 'other').trim().toLowerCase();
    if (reason !== 'spam' && reason !== 'abuse' && reason !== 'other') {
      fail(400, 'invalid_reason', 'reason must be spam, abuse or other');
    }
    var now = new Date();
    ensureCurrent(now);
    var st = store.state;
    var target = null;
    (st.chat || []).forEach(function (m) { if (m.id === messageId) target = m; });
    if (!target) fail(404, 'message_not_found', 'message does not exist');
    for (var i = 0; i < store.reports.length; i++) {
      var r = store.reports[i];
      if (r.message_id === messageId && r.reporter_client_id === cid) {
        fail(409, 'already_reported', 'you have already reported this message');
      }
    }
    var seq = Number(st.seq.report);
    st.seq.report = seq + 1;
    var rec = {
      id: 'r' + pad5(seq),
      message_id: messageId,
      message_nickname: target.nickname,
      message_text: target.text,
      reporter_client_id: cid,
      reason: reason,
      status: 'open',
      ts: iso(now)
    };
    store.reports.push(rec);
    saveReports(); // USER ACTION
    saveState();   // persists seq.report
    var openCount = 0;
    store.reports.forEach(function (x) { if (x.status === 'open') openCount += 1; });
    return { ok: true, report_id: rec.id, open_reports: openCount };
  }

  function block(cidRaw, nickname) {
    var cid = validateClientId(cidRaw);
    if (!cid) fail(400, 'invalid_client_id', 'client_id is required');
    var nick = cleanSingleLine(nickname, NICKNAME_MAX, 'nickname', 1);
    ensureCurrent(new Date());
    var st = store.state;
    var own = null;
    for (var i = 0; i < st.individuals.length; i++) {
      if (st.individuals[i].owner_client_id === cid) { own = st.individuals[i]; break; }
    }
    if (own && String(own.nickname).toLowerCase() === nick.toLowerCase()) {
      fail(400, 'cannot_block_self', 'you cannot block yourself');
    }
    var blocks = store.blocks[cid];
    if (!Array.isArray(blocks)) { blocks = store.blocks[cid] = []; }
    var exists = false;
    for (var j = 0; j < blocks.length; j++) {
      if (String(blocks[j]).toLowerCase() === nick.toLowerCase()) { exists = true; break; }
    }
    if (!exists) {
      blocks.push(nick);
      saveBlocks(); // USER ACTION
    }
    return { ok: true, blocked: blocks.slice() };
  }

  function unblock(cidRaw, nickname) {
    var cid = validateClientId(cidRaw);
    if (!cid) fail(400, 'invalid_client_id', 'client_id is required');
    var nick = cleanSingleLine(nickname, NICKNAME_MAX, 'nickname', 1);
    ensureCurrent(new Date());
    var blocks = store.blocks[cid];
    var remaining = [];
    if (Array.isArray(blocks)) {
      var changed = false;
      blocks.forEach(function (b) {
        if (String(b).toLowerCase() === nick.toLowerCase()) changed = true;
        else remaining.push(b);
      });
      if (changed) {
        store.blocks[cid] = remaining;
        saveBlocks(); // USER ACTION
      }
    }
    return { ok: true, blocked: remaining };
  }

  // ---- season reset (demo) -------------------------------------------------
  function resetSeason(confirm) {
    if (confirm !== true) fail(400, 'confirmation_required', 'confirm must be true');
    var now = new Date();
    ensureCurrent(now);
    var archived = archiveAndRotate(now);
    saveState(); // USER ACTION
    return { ok: true, archived: archived, state: snapshot('') };
  }

  // ---- waitlist ------------------------------------------------------------
  function joinWaitlist(contact, country, note) {
    var contactClean = validateContact(contact);
    var cc = validateCountry(country);
    var noteClean = '';
    if (note != null) {
      noteClean = cleanSingleLine(note, NOTE_MAX, 'note', 0);
      noteClean = filterProfanity(noteClean).text;
    }
    var key = contactClean.toLowerCase();
    for (var i = 0; i < store.waitlist.length; i++) {
      if (String(store.waitlist[i].contact || '').toLowerCase() === key) {
        fail(409, 'duplicate', 'this contact is already on the waitlist');
      }
    }
    var position = store.waitlist.length + 1;
    var rec = {
      ts: iso(new Date()),
      contact: contactClean,
      country: cc,
      note: noteClean,
      surface: 'apex10-web'
    };
    store.waitlist.push(rec);
    saveWaitlist(); // USER ACTION
    return { ok: true, position: position };
  }

  // ---- router --------------------------------------------------------------
  var ROUTES = {
    'GET /api/health': function () { return [200, health()]; },
    'GET /api/state': function (q) { return [200, snapshot(q.get('client_id') || null)]; },
    'GET /api/chat': function (q) { return [200, chatMessages(q.get('client_id') || null)]; },
    'POST /api/boost': function (q, b) {
      return [200, boost(b.client_id || '', b.nickname, b.country, b.amount, b.motto == null ? null : b.motto)];
    },
    'POST /api/boost/preview': function (q, b) {
      return [200, previewBoost(b.client_id == null ? '' : b.client_id, b.nickname == null ? null : b.nickname, b.country, b.amount)];
    },
    'POST /api/chat': function (q, b) { return [200, postChat(b.client_id || '', b.text == null ? '' : b.text)]; },
    'POST /api/report': function (q, b) { return [200, report(b.client_id || '', b.message_id, b.reason)]; },
    'POST /api/block': function (q, b) { return [200, block(b.client_id || '', b.nickname)]; },
    'POST /api/unblock': function (q, b) { return [200, unblock(b.client_id || '', b.nickname)]; },
    'POST /api/season/reset': function (q, b) { return [200, resetSeason(b.confirm)]; },
    'POST /api/waitlist': function (q, b) { return [201, joinWaitlist(b.contact, b.country, b.note == null ? null : b.note)]; }
  };

  function jsonResponse(status, payload) {
    var text = JSON.stringify(payload);
    if (typeof Response === 'function') {
      try {
        return new Response(text, { status: status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
      } catch (e) { /* fall through to plain object */ }
    }
    return {
      ok: status >= 200 && status < 300,
      status: status,
      json: function () { return Promise.resolve(JSON.parse(text)); },
      text: function () { return Promise.resolve(text); }
    };
  }

  function handleApi(method, pathname, searchParams, rawBody) {
    try {
      var body = {};
      if (method === 'POST') {
        if (rawBody != null && rawBody !== '') {
          if (typeof rawBody === 'string') {
            try { body = JSON.parse(rawBody); } catch (e) { fail(400, 'invalid_json', 'request body must be valid JSON'); }
          } else if (typeof rawBody === 'object') {
            body = rawBody;
          }
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          fail(400, 'invalid_json', 'request body must be a JSON object');
        }
      }
      var fn = ROUTES[method + ' ' + pathname];
      if (!fn) fail(404, 'not_found', 'Unknown API route');
      var res = fn(searchParams, body);
      return jsonResponse(res[0], res[1]);
    } catch (e) {
      if (e && e.isApiError) {
        var payload = { ok: false, error: e.code, message: e.message };
        Object.keys(e.extra || {}).forEach(function (k) { payload[k] = e.extra[k]; });
        return jsonResponse(e.status, payload);
      }
      return jsonResponse(500, { ok: false, error: 'internal_error', message: 'Internal server error' });
    }
  }

  // ---- fetch interception --------------------------------------------------
  // Same-origin /api/* → in-browser mock. Anything else is refused outright:
  // the mini-app is offline and must never dial a dead endpoint or external host.
  window.fetch = function (input, init) {
    var rawUrl = typeof input === 'string' ? input : (input && input.url ? input.url : String(input));
    var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    var parsed;
    try {
      parsed = new URL(rawUrl, window.location.href);
    } catch (e) {
      return Promise.reject(new TypeError('CROWNRANK offline mini-app: invalid URL ' + rawUrl));
    }
    var isLocal = (parsed.origin === window.location.origin) || parsed.origin === 'null' || parsed.protocol === 'file:';
    if (isLocal && parsed.pathname.indexOf('/api/') === 0) {
      return new Promise(function (resolve) {
        setTimeout(function () {
          resolve(handleApi(method, parsed.pathname, parsed.searchParams, init && init.body));
        }, 0);
      });
    }
    return Promise.reject(new TypeError('CROWNRANK offline mini-app: blocked network request to ' + rawUrl));
  };

  // Small read-only surface for debugging / verification tests.
  window.__apex10Mock = {
    keys: KEYS,
    storageKeys: function () {
      var out = [];
      try {
        for (var i = 0; i < window.localStorage.length; i++) out.push(window.localStorage.key(i));
      } catch (e) { /* ignore */ }
      return out.sort();
    },
    snapshot: function (cid) { return snapshot(cid || null); }
  };
})();

/* ==========================================================================
   CROWNRANK — mock-api.js
   Standalone, backend-free Pickle Mini-App API layer.

   Faithfully replicates the HTTP API of apex10-global/server.py in the browser
   and intercepts window.fetch for same-origin /api/* calls, plus the v2
   CROWNRANK extensions (2-tier lounge rooms, $1/$5 micro tiers, golden
   messages and the demo operator console):

     GET  /api/state?client_id=       POST /api/boost
     GET  /api/chat?client_id=&room=  POST /api/boost/preview
     GET  /api/health                 POST /api/chat          (room, golden)
     GET  /api/feed?client_id=        POST /api/trial         (free $1 cheer, once)
                                      POST /api/report
                                      POST /api/block
                                      POST /api/unblock
                                      POST /api/season/reset  (admin PIN)
                                      POST /api/waitlist
                                      POST /api/feed          (create post)
                                      POST /api/feed/like     (toggle heart)
                                      POST /api/feed/delete   (own post)
                                      POST /api/feed/report
                                      POST /api/admin/stats   (admin PIN)
                                      POST /api/admin/report  (admin PIN)
                                      POST /api/admin/user    (admin PIN)

   Rooms: `global` (global TOP 10) and one room per featured country
   (ROOM_COUNTRIES). A country room opens once OPEN_THRESHOLD (10) patrons
   from that country are in this week's roster.

   Persistence (localStorage, ONE key per domain):
     apex10_state_v2      season snapshot + mutations (boost / chat / reset)
     apex10_waitlist_v1   early-access waitlist entries
     apex10_reports_v2    moderation reports
     apex10_feed_v2       social feed posts (text + local photos as data URLs)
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

  // ---- constants (mirrors server.py + v2 additions) -----------------------
  var MIN_AMOUNT = 5; // paid boosts start at $5 (Paddle fee 5% + $0.50/txn makes $1 bleed 55%)
  var MAX_AMOUNT = 100000;
  var VIP_SIZE = 10;
  var OPEN_THRESHOLD = 10; // a country room opens at 10 participants
  var TRIAL_AMOUNT = 1;    // free $1 cheer trial (once per new visitor, excluded from GMV)
  var GOLDEN_PRICE = 5;    // golden message highlight add-on (demo $5)
  var FEE_RATE = 0.05;     // Paddle variable fee 5%
  var FEE_FIXED = 0.5;     // Paddle fixed fee $0.50 per transaction
  var ADMIN_PIN = '1234';  // DEMO operator PIN — production uses server-side auth (RLS)
  var NICKNAME_MIN = 2, NICKNAME_MAX = 20;
  var MOTTO_MAX = 60;
  var CHAT_MAX = 280;
  var NOTE_MAX = 200;

  // Featured country rooms, in the order shown in the lounge room bar.
  var ROOM_COUNTRIES = ['KR', 'JP', 'US', 'AE', 'CH', 'GB', 'FR', 'SG', 'DE', 'CA'];

  var FEED_TEXT_MAX = 280;
  var FEED_IMAGE_MAX = 800000; // data-URL characters (client resizes to ≤ 720px JPEG)

  var KEYS = {
    state: 'apex10_state_v2',
    waitlist: 'apex10_waitlist_v1',
    reports: 'apex10_reports_v2',
    feed: 'apex10_feed_v2',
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
    'RiyadhPearl',
    // v2 — room participants (indices 31..83), rotated with the same shift
    'HanRiverGold', 'TokyoStandard', 'ManhattanOne', 'EmiratesPearl', 'AlpsVault',
    'ThamesCrown', 'SeineNoir', 'RheinMark', 'StraitsGold', 'MapleCrown',
    'GangnamHeir', 'ShinjukuGold', 'VegasCrown', 'DubaiDuke', 'LucerneLock',
    'SohoHeir', 'LyonOr', 'MunichVault', 'OrchardCrown', 'OttawaGold',
    'HongdaeIcon', 'GinzaNoble', 'MalibuGold', 'AbuVault', 'ZurichNoble',
    'ChelseaHeir', 'NiceOr', 'HamburgGold', 'SentosaHeir', 'QuebecOr',
    'SeoulMerit', 'SakuraHeir', 'AustinGold', 'SharjahHeir', 'GenevaNoble',
    'OxfordCrown', 'CannesMuse', 'CologneGold', 'RafflesHeir', 'BanffOr',
    'MyeongdongGold', 'HokkaidoGold', 'ChicagoHeir', 'FalconHeir', 'BernCrown',
    'EdinburghOr', 'BordeauxOr', 'DresdenGold', 'MarinaHeir', 'MontrealGold',
    'JejuHeir', 'NagoyaGold', 'SeattleHeir', 'DesertHeir', 'LucerneOr',
    'BondCrown', 'MarseilleOr', 'MunichHeir', 'ChangiHeir', 'HalifaxGold'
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

  // Country-room chats. Seeded with the base roster; after a weekly rotation
  // the lines are reassigned to that country's ranked patrons.
  var COUNTRY_CHAT_LINES = {
    KR: [
      '이번 주 서울 진짜 치열하네요. 좋은 구도입니다.',
      '10위 컷이 무섭게 올라오고 있어요. 다들 체력 괜찮으신가요?',
      '오늘 밤이면 판이 뒤집힙니다. 다들 자리 지키세요 👑',
      '조용히 관전하다가 하나 질렀습니다. 순위가 바뀌네요.',
      '부산에서 응원 중입니다. 이번 주도 1위 유지 가자!',
      '이 분위기 오랜만이에요. 다음 주도 이대로 갑시다.'
    ],
    US: [
      'New York checking in — the US room is finally open.',
      'Ten of us in here now. Let\'s keep the crown within reach.',
      'Quietly adding to my position. Watch the cutoff move.',
      'West Coast here. The week is long, plenty of time.',
      'Who is holding the #10 seat tonight? Come defend it.'
    ],
    JP: [
      '東京から参加しています。今週も接戦ですね。',
      'やっと10人そろいました。ここからが本番です。',
      '静かに順位を上げています。夜が勝負です。',
      '10位ライン、まだまだ動きそうです。',
      '来週もこの部屋で会いましょう。'
    ]
  };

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
  // Any external link pattern is rejected in user inputs (nickname, motto, chat, feed).
  var LINK_RE = /(https?:\/\/|www\.|\b[a-z0-9][a-z0-9-]{0,62}\.(?:com|net|org|io|me|ly|link|shop|store|xyz|gg|app|co|kr|jp|cn|uk|de|fr|info|biz|tv|to|cc)\b|t\.me\/|bit\.ly\/|tinyurl\.com\/|linktr\.ee\/)/i;
  function containsLink(text) { return LINK_RE.test(String(text || '')); }
  var REPEAT_RE = /(.)\1{14,}/;
  var CONTROL_RE = /[\x00-\x1f\x7f]/g;
  var NICKNAME_RE = /^[\p{L}\p{N}\p{M}_\-. ]+$/u;
  var CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  var HANDLE_RE = /^@[A-Za-z0-9_.]{2,30}$/;
  var HANDLE_INPUT_RE = /^@?[A-Za-z0-9_.]{2,30}$/;
  var HANDLE_MAX = 31;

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
      Array.isArray(savedState.hall_of_fame) && Array.isArray(savedState.chat) &&
      savedState.room_chat && typeof savedState.room_chat === 'object') ? savedState : clone(SEED);
    var savedReports = readJSON(KEYS.reports);
    var savedBlocks = readJSON(KEYS.blocked);
    var savedWaitlist = readJSON(KEYS.waitlist);
    if (!Array.isArray(savedReports)) savedReports = Array.isArray(st.reports) ? st.reports : [];
    if (!savedBlocks || typeof savedBlocks !== 'object' || Array.isArray(savedBlocks)) {
      savedBlocks = (st.blocks && typeof st.blocks === 'object') ? st.blocks : {};
    }
    if (!Array.isArray(savedWaitlist)) savedWaitlist = Array.isArray(st.waitlist) ? st.waitlist.slice() : [];
    var savedFeed = readJSON(KEYS.feed);
    if (!Array.isArray(savedFeed)) savedFeed = Array.isArray(st.feed) ? st.feed.slice() : [];
    if (!Array.isArray(st.banned)) st.banned = [];
    if (!st.player_streaks || typeof st.player_streaks !== 'object' || Array.isArray(st.player_streaks)) st.player_streaks = {};
    if (!st.room_chat || typeof st.room_chat !== 'object') st.room_chat = {};
    if (!Number(st.visitors)) st.visitors = 1284;
    st.reports = savedReports;
    st.blocks = savedBlocks;
    if (!st.seq || typeof st.seq !== 'object') st.seq = { individual: 9000, message: 9000, report: 1, feed: 9000 };
    if (st.seq.individual == null) st.seq.individual = 9000;
    if (st.seq.message == null) st.seq.message = 9000;
    if (st.seq.report == null) st.seq.report = 1;
    if (st.seq.feed == null) st.seq.feed = 9000;
    return { state: st, reports: savedReports, blocks: savedBlocks, waitlist: savedWaitlist, feed: savedFeed };
  })();

  function saveState() {
    var st = store.state;
    var core = {};
    Object.keys(st).forEach(function (k) {
      if (k !== 'reports' && k !== 'blocks' && k !== 'waitlist' && k !== 'feed') core[k] = st[k];
    });
    writeJSON(KEYS.state, core);
  }
  function saveReports() { writeJSON(KEYS.reports, store.reports); }
  function saveBlocks() { writeJSON(KEYS.blocked, store.blocks); }
  function saveWaitlist() { writeJSON(KEYS.waitlist, store.waitlist); }
  function saveFeed() { writeJSON(KEYS.feed, store.feed); }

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
    if (containsLink(text)) fail(400, 'link_not_allowed', 'external links are not allowed');
    if (!NICKNAME_RE.test(text)) {
      fail(400, 'invalid_nickname', 'nickname may contain letters, numbers, spaces, ".", "_" and "-" only');
    }
    if (filterProfanity(text).hits) fail(400, 'nickname_blocked', 'nickname contains blocked words');
    return text;
  }

  function validateMotto(value) {
    var text = cleanSingleLine(value, MOTTO_MAX, 'motto', 0);
    if (containsLink(text)) fail(400, 'link_not_allowed', 'external links are not allowed');
    return filterProfanity(text).text;
  }

  // Legacy optional @handle field (kept only for API compatibility; never displayed on the site).
  function validateHandle(value) {
    if (value == null) return null;
    if (typeof value !== 'string') fail(400, 'invalid_handle', 'handle must be a string');
    var text = value.replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    if (text.length > HANDLE_MAX || !HANDLE_INPUT_RE.test(text)) {
      fail(400, 'invalid_handle', 'handle must be an @handle of up to 30 letters, numbers, _ or .');
    }
    if (text.charAt(0) !== '@') text = '@' + text;
    if (filterProfanity(text).hits) fail(400, 'invalid_handle', 'handle contains blocked words');
    return text;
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
    if (containsLink(text)) fail(400, 'link_not_allowed', 'external links are not allowed');
    var urls = text.match(URL_RE) || [];
    if (urls.length > 2 || REPEAT_RE.test(text)) fail(400, 'spam_detected', 'message looks like spam');
    return filterProfanity(text).text;
  }

  function validateContact(value) {
    if (typeof value !== 'string') fail(400, 'invalid_contact', 'contact is required');
    var contact = value.trim();
    if (contact.length > 120) fail(400, 'invalid_contact', 'contact is too long');
    if (EMAIL_RE.test(contact)) return contact;
    fail(400, 'invalid_contact', 'enter a valid email address');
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

  // ---- rooms (global TOP 10 + country rooms) -------------------------------
  function roomCountryRanked(st, code) {
    return sortIndividuals(st.individuals.filter(function (r) { return r.country === code; }));
  }

  function normalizeRoom(roomRaw) {
    if (roomRaw == null || roomRaw === '') return 'global';
    var s = String(roomRaw).trim();
    if (s.toLowerCase() === 'global') return 'global';
    s = s.toUpperCase();
    if (ROOM_COUNTRIES.indexOf(s) >= 0 || COUNTRY_CODES[s]) return s;
    fail(404, 'room_not_found', 'unknown lounge room');
    return 'global';
  }

  function roomInfo(st, roomId) {
    if (roomId === 'global') {
      var ranked = sortIndividuals(st.individuals);
      var gCut = vipCutoffFromRanked(ranked);
      return {
        id: 'global', code: null, participants: ranked.length, threshold: OPEN_THRESHOLD,
        is_open: true, cutoff: gCut, entry_amount: entryAmountFromCutoff(gCut)
      };
    }
    var rows = roomCountryRanked(st, roomId);
    var cCut = vipCutoffFromRanked(rows);
    var open = rows.length >= OPEN_THRESHOLD;
    return {
      id: roomId, code: roomId, participants: rows.length, threshold: OPEN_THRESHOLD,
      is_open: open, cutoff: cCut, entry_amount: entryAmountFromCutoff(cCut)
    };
  }

  function roomSummaries(st, v) {
    var ids = ['global'].concat(ROOM_COUNTRIES.slice());
    if (v && v.country && ids.indexOf(v.country) < 0) ids.push(v.country);
    return ids.map(function (id) {
      var r = roomInfo(st, id);
      var vr = null;
      if (id === 'global') vr = v ? v.rank : null;
      else if (v && v.country === id) vr = v.country_rank;
      r.is_you = !!(v && v.country && v.country === r.code);
      r.viewer_rank = vr || null;
      r.can_post = !!(r.is_open && vr && vr <= VIP_SIZE);
      return r;
    });
  }

  function bannedSet(st) {
    var out = {};
    (st.banned || []).forEach(function (n) { out[String(n).toLowerCase()] = true; });
    return out;
  }
  function isBanned(st, nickname) {
    var n = String(nickname || '').toLowerCase();
    if (!n) return false;
    var arr = st.banned || [];
    for (var i = 0; i < arr.length; i++) if (String(arr[i]).toLowerCase() === n) return true;
    return false;
  }

  function findMessage(st, messageId) {
    var i;
    var chat = st.chat || [];
    for (i = 0; i < chat.length; i++) if (chat[i].id === messageId) return { room: 'global', msg: chat[i] };
    var keys = Object.keys(st.room_chat || {});
    for (var k = 0; k < keys.length; k++) {
      var arr = st.room_chat[keys[k]] || [];
      for (i = 0; i < arr.length; i++) if (arr[i].id === messageId) return { room: keys[k], msg: arr[i] };
    }
    return null;
  }

  function deleteMessage(st, messageId) {
    var hit = findMessage(st, messageId);
    if (hit) {
      if (hit.room === 'global') {
        st.chat = (st.chat || []).filter(function (m) { return m.id !== messageId; });
      } else {
        st.room_chat[hit.room] = (st.room_chat[hit.room] || []).filter(function (m) { return m.id !== messageId; });
      }
      return true;
    }
    // Feed post reported from the social feed → admin delete removes the post.
    var before = store.feed.length;
    store.feed = store.feed.filter(function (p) { return p.id !== messageId; });
    if (store.feed.length !== before) { saveFeed(); return true; }
    return false;
  }

  function goldenCount(st) {
    var n = 0;
    (st.chat || []).forEach(function (m) { if (m.golden) n += 1; });
    Object.keys(st.room_chat || {}).forEach(function (k) {
      (st.room_chat[k] || []).forEach(function (m) { if (m.golden) n += 1; });
    });
    return n;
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

  // Country-room chats for the newly opened season: only open rooms carry chat.
  function buildRoomChat(st, now) {
    var out = {};
    var base = toDate(now).getTime();
    ROOM_COUNTRIES.forEach(function (cc) {
      var lines = COUNTRY_CHAT_LINES[cc];
      if (!lines) { out[cc] = []; return; }
      var ranked = roomCountryRanked(st, cc);
      if (ranked.length < OPEN_THRESHOLD) { out[cc] = []; return; }
      var n = Math.min(lines.length, ranked.length);
      var arr = [];
      for (var j = 0; j < n; j++) {
        var rec = ranked[j];
        arr.push({
          id: 'm' + pad2(st.season) + cc + pad3(j + 1),
          nickname: rec.nickname,
          country: cc,
          rank: j + 1,
          text: lines[j],
          ts: iso(new Date(base - (n - j) * 47 * 60000)),
          seed: true
        });
      }
      out[cc] = arr;
    });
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

  function buildSeedFeed(st, now) {
    // Demo feed samples carry `demo: true` and are refreshed with the season roster
    // (nicknames rotate, so the live rank badges stay meaningful).
    var ranked = sortIndividuals(st.individuals);
    var lines = SEED_FEED_LINES;
    var base = toDate(now).getTime();
    var out = [];
    for (var j = 0; j < lines.length; j++) {
      var rec = ranked[j % ranked.length];
      out.push({
        id: 'f' + pad2(st.season) + pad3(j + 1), nickname: rec.nickname, country: rec.country,
        gender: lines[j][1], text: lines[j][2], image: null,
        ts: iso(new Date(base - (lines.length - j) * 53 * 60000)),
        seed: true, demo: true, likes: [], likes_base: lines[j][3]
      });
    }
    return out;
  }

  var SEED_FEED_LINES = [
    ['m', '이번 주도 서울이 1위입니다. 전 세계 TOP 10 라운지에서 뵙시다 👑', 24],
    ['m', '今週の順位、みんなは何位を狙ってる？ 東京はまだ伸びます。', 18],
    ['f', 'New York checking in from the feed. Ten of us are in the lounge — come say hi.', 31],
    ['f', '부산 바다 보면서 순위 새로고침 중 🌊 오늘 밤에 뒤집습니다.', 9],
    ['f', "Paris is ready for the weekend. Who's overtaking me tonight?", 12],
    ['m', 'London calling — a little friendly rivalry never hurt anyone.', 7]
  ];

  function archiveAndRotate(now) {
    var st = store.state;
    var record = archiveRecord(now);
    st.hall_of_fame.unshift(record);
    st.season = Number(st.season) + 1;
    st.week = isoWeek(now);
    st.reset_at = iso(nextMondayUtc(now));
    st.individuals = buildRoster(st.season, now);
    st.chat = buildSeedChat(st, now);
    st.room_chat = buildRoomChat(st, now);
    // Refresh the demo feed samples in memory; persisted on the next user action.
    if (Array.isArray(store.feed)) {
      store.feed = store.feed.filter(function (p) { return !p.demo; }).concat(buildSeedFeed(st, now));
    }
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
  // Consecutive seasons a player has joined (for the weekly streak / retention badge).
  function bumpStreak(st, cid, season) {
    if (!cid) return 0;
    if (!st.player_streaks || typeof st.player_streaks !== 'object') st.player_streaks = {};
    var rec = st.player_streaks[cid];
    if (!rec) rec = { last_season: null, seasons: 0 };
    if (Number(rec.last_season) === Number(season)) {
      // another boost in the same week keeps the streak
    } else if (Number(rec.last_season) === Number(season) - 1) {
      rec.seasons = Number(rec.seasons || 0) + 1;
      rec.last_season = Number(season);
    } else {
      rec.seasons = 1;
      rec.last_season = Number(season);
    }
    st.player_streaks[cid] = rec;
    return rec.seasons;
  }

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
    var countryRank = null;
    if (own) {
      isVip = ownRank <= VIP_SIZE;
      mode = isVip ? 'vip' : 'participant';
      var cRows = roomCountryRanked(st, own.country);
      for (var k = 0; k < cRows.length; k++) {
        if (cRows[k].owner_client_id === cid) { countryRank = k + 1; break; }
      }
    }
    var streak = cid && st.player_streaks ? st.player_streaks[cid] : null;
    return {
      mode: mode,
      rank: ownRank,
      country_rank: countryRank,
      is_vip: isVip,
      nickname: own ? own.nickname : null,
      country: own ? own.country : null,
      amount: own ? Number(own.amount) : 0,
      motto: own ? (own.motto || '') : '',
      handle: own ? (own.handle || '') : '',
      trial: !!(own && Number(own.trial_amount) > 0),
      streak_seasons: streak ? Number(streak.seasons) || 0 : 0,
      streak_last_season: streak ? (streak.last_season == null ? null : Number(streak.last_season)) : null,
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
    var prevHall = (st.hall_of_fame || [])[0] || null;
    var prevChampCode = prevHall && prevHall.champion ? prevHall.champion.code : null;
    var prevChampNick = prevHall && prevHall.top10 && prevHall.top10[0] ? prevHall.top10[0].nickname : null;

    var indivEntries = ranked.map(function (r, i) {
      return {
        rank: i + 1,
        id: r.id,
        nickname: r.nickname,
        country: r.country,
        amount: Number(r.amount),
        motto: r.motto || '',
        handle: r.handle || '',
        trial_amount: Number(r.trial_amount) || 0,
        vip: i < VIP_SIZE,
        is_you: !!(cid && r.owner_client_id === cid),
        streak: !!(i === 0 && prevChampNick && r.nickname === prevChampNick)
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
        is_you: !!(ownCountry && c.code === ownCountry),
        streak: !!(c.rank === 1 && prevChampCode && c.code === prevChampCode)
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
      open_threshold: OPEN_THRESHOLD,
      rooms: roomSummaries(st, v),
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
    // Country-room participant projection (for the "room opens now" preview).
    var othersInRoom = 0;
    for (var oi = 0; oi < st.individuals.length; oi++) {
      if (st.individuals[oi].country === country && st.individuals[oi].owner_client_id !== cid) othersInRoom += 1;
    }
    var roomBefore = othersInRoom + (own && own.country === country ? 1 : 0);
    var roomAfter = othersInRoom + 1;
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
      total_pool_after: totalAfter,
      room_country: country,
      room_before: roomBefore,
      room_participants: roomAfter,
      room_open_after: roomAfter >= OPEN_THRESHOLD,
      room_opens_now: !!(roomBefore < OPEN_THRESHOLD && roomAfter >= OPEN_THRESHOLD)
    };
  }

  // ---- free $1 cheer trial (once per new visitor; not counted in GMV) -----
  function trialBoost(cidRaw, nickname, country) {
    var cid = validateClientId(cidRaw);
    if (!cid) fail(400, 'invalid_client_id', 'client_id is required');
    var cc = validateCountry(country);
    var nick = nickname != null ? validateNickname(nickname) : null;
    if (nick == null) fail(400, 'invalid_nickname', 'nickname is required');
    var now = new Date();
    ensureCurrent(now);
    var st = store.state;
    for (var i = 0; i < st.individuals.length; i++) {
      if (st.individuals[i].owner_client_id === cid) fail(409, 'trial_used', 'the free trial was already used');
    }
    for (var j = 0; j < st.individuals.length; j++) {
      if (String(st.individuals[j].nickname).toLowerCase() === nick.toLowerCase()) {
        fail(409, 'nickname_taken', 'nickname is already taken by another patron');
      }
    }
    var boardBefore = countryBoard(st.individuals);
    var prevCountryRank = null;
    for (var c0 = 0; c0 < boardBefore.length; c0++) {
      if (boardBefore[c0].code === cc) { prevCountryRank = boardBefore[c0].rank; break; }
    }
    var othersInRoom = 0;
    for (var oi = 0; oi < st.individuals.length; oi++) if (st.individuals[oi].country === cc) othersInRoom += 1;
    var roomBefore = othersInRoom;
    var roomAfter = othersInRoom + 1;

    var seq = Number(st.seq.individual) + 1;
    st.seq.individual = seq;
    var recordId = 'p' + pad5(seq);
    var own = {
      id: recordId, nickname: nick, country: cc, amount: TRIAL_AMOUNT, trial_amount: TRIAL_AMOUNT,
      motto: '', handle: '', owner_client_id: cid, created_at: iso(now), updated_at: iso(now), seed: false
    };
    st.individuals.push(own);
    bumpStreak(st, cid, Number(st.season));
    saveState(); // USER ACTION (free trial)

    var ranked = sortIndividuals(st.individuals);
    var board = countryBoard(st.individuals);
    var ownRank = 0;
    for (var i2 = 0; i2 < ranked.length; i2++) if (ranked[i2].id === recordId) { ownRank = i2 + 1; break; }
    var newCountryRank = 0;
    for (var c1 = 0; c1 < board.length; c1++) if (board[c1].code === cc) { newCountryRank = board[c1].rank; break; }
    var cutoff = vipCutoffFromRanked(ranked);
    var totalPool = 0;
    ranked.forEach(function (x) { totalPool += Number(x.amount); });
    var receipt = {
      card_id: 'CRNK-S' + pad2(st.season) + 'W' + pad2(st.week) + '-' + recordId,
      season: Number(st.season), week: Number(st.week),
      season_label: seasonLabel(st.season, st.week),
      nickname: nick, country: cc, country_en: COUNTRY_NAMES_EN[cc] || cc,
      amount: TRIAL_AMOUNT, total_amount: TRIAL_AMOUNT, motto: '', handle: '',
      rank: ownRank, prev_rank: null, is_new: true,
      country_rank: newCountryRank, prev_country_rank: prevCountryRank,
      is_vip: ownRank <= VIP_SIZE, prev_is_vip: false, vip_unlocked_now: false,
      vip_cutoff: cutoff, entry_amount: entryAmountFromCutoff(cutoff),
      overtaken: [], total_pool: totalPool,
      room_country: cc, room_participants: roomAfter, room_open_after: roomAfter >= OPEN_THRESHOLD,
      room_opens_now: !!(roomBefore < OPEN_THRESHOLD && roomAfter >= OPEN_THRESHOLD),
      trial: true, ts: iso(now), demo: true
    };
    return { ok: true, trial: true, amount: TRIAL_AMOUNT, receipt: receipt, state: snapshot(cid) };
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

  // Rank-jump estimates for every preset tier in one call (Boost sheet chips).
  function boostEstimates(cidRaw, nickname, country, amounts) {
    var cid = validateClientId(cidRaw);
    if (!cid) fail(400, 'invalid_client_id', 'client_id is required');
    var cc = validateCountry(country);
    var now = new Date();
    ensureCurrent(now);
    var st = store.state;
    var nick = (typeof nickname === 'string' ? nickname : '').trim();
    if (!nick || nick.length < 2 || !NICKNAME_RE.test(nick) || containsLink(nick)) {
      var own0 = null;
      for (var i0 = 0; i0 < st.individuals.length; i0++) {
        if (st.individuals[i0].owner_client_id === cid) { own0 = st.individuals[i0]; break; }
      }
      nick = own0 ? own0.nickname : 'Patron';
    }
    var list = Array.isArray(amounts) ? amounts : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var amt = Number(list[i]);
      if (!isFinite(amt) || Math.floor(amt) !== amt || amt < MIN_AMOUNT || amt > MAX_AMOUNT) continue;
      var p = project(st, cid, nick, cc, amt);
      var delta = (p.prev_rank != null && p.prev_rank > p.rank) ? (p.prev_rank - p.rank) : 0;
      out.push({ amount: amt, rank: p.rank, prev_rank: p.prev_rank, is_new: p.is_new, delta: delta, is_vip: p.is_vip, country_rank: p.country_rank });
    }
    return { ok: true, estimates: out };
  }

  function boost(cidRaw, nickname, country, amount, motto, handle) {
    var cid = validateClientId(cidRaw);
    if (!cid) fail(400, 'invalid_client_id', 'client_id is required');
    var nick = validateNickname(nickname);
    var cc = validateCountry(country);
    var amt = parseAmount(amount);
    var mottoVal = motto != null ? validateMotto(motto) : null;
    var handleVal = validateHandle(handle);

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
    var othersInRoom = 0;
    for (var oi = 0; oi < st.individuals.length; oi++) {
      if (st.individuals[oi].country === cc && st.individuals[oi].owner_client_id !== cid) othersInRoom += 1;
    }
    var roomBefore = othersInRoom + (own && own.country === cc ? 1 : 0);
    var roomAfter = othersInRoom + 1;

    var recordId;
    if (own) {
      own.amount = Number(own.amount) + amt;
      own.nickname = nick;
      own.country = cc;
      if (mottoVal != null) own.motto = mottoVal;
      if (handleVal != null) own.handle = handleVal;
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
        trial_amount: 0,
        motto: mottoVal || '',
        handle: handleVal || '',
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
    bumpStreak(st, cid, Number(st.season));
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
      handle: own.handle || '',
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
      room_country: cc,
      room_participants: roomAfter,
      room_open_after: roomAfter >= OPEN_THRESHOLD,
      room_opens_now: !!(roomBefore < OPEN_THRESHOLD && roomAfter >= OPEN_THRESHOLD),
      ts: iso(now),
      demo: true
    };
    return { ok: true, demo: true, receipt: receipt, state: snapshot(cid) };
  }

  // ---- VIP lounge chat (global room + country rooms) -----------------------
  function roomChatStore(st, roomId) {
    if (roomId === 'global') { if (!Array.isArray(st.chat)) st.chat = []; return st.chat; }
    if (!st.room_chat || typeof st.room_chat !== 'object') st.room_chat = {};
    if (!Array.isArray(st.room_chat[roomId])) st.room_chat[roomId] = [];
    return st.room_chat[roomId];
  }

  function chatMessages(rawCid, roomRaw) {
    var cid = rawCid ? validateClientId(rawCid) : '';
    var roomId = normalizeRoom(roomRaw);
    var now = new Date();
    ensureCurrent(now);
    var st = store.state;
    var v = viewerOf(st, cid);
    var info = roomInfo(st, roomId);
    var banned = bannedSet(st);
    var blocked = {};
    v.blocked.forEach(function (b) { blocked[String(b).toLowerCase()] = true; });
    var viewerRank = null;
    if (roomId === 'global') viewerRank = v.rank;
    else if (v.country === roomId) viewerRank = v.country_rank;
    var viewerBanned = !!(v.nickname && isBanned(st, v.nickname));
    var canPost = !!(info.is_open && viewerRank && viewerRank <= VIP_SIZE && !viewerBanned);
    var messages = [];
    var hidden = 0;
    if (info.is_open) {
      var src = roomId === 'global' ? (st.chat || []) : ((st.room_chat && st.room_chat[roomId]) || []);
      src.forEach(function (m) {
        if (banned[String(m.nickname).toLowerCase()]) { hidden += 1; return; }
        if (blocked[String(m.nickname).toLowerCase()]) { hidden += 1; return; }
        messages.push({
          id: m.id,
          nickname: m.nickname,
          country: m.country,
          rank: m.rank != null ? m.rank : null,
          text: m.text,
          ts: m.ts,
          golden: !!m.golden,
          is_you: !!(cid && m.client_id === cid),
          is_seed: !!m.seed,
          vip: (m.rank || 99) <= VIP_SIZE
        });
      });
    }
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
      blocked: v.blocked,
      viewer: {
        mode: v.mode,
        rank: viewerRank || null,
        is_vip: canPost,
        cutoff: info.cutoff,
        entry_amount: info.entry_amount,
        can_post: canPost,
        banned: viewerBanned
      }
    };
  }

  function postChat(cidRaw, roomRaw, text, golden) {
    var cid = validateClientId(cidRaw);
    if (!cid) fail(400, 'invalid_client_id', 'client_id is required');
    var roomId = normalizeRoom(roomRaw);
    var now = new Date();
    ensureCurrent(now);
    var st = store.state;
    var v = viewerOf(st, cid);
    if (v.nickname && isBanned(st, v.nickname)) {
      fail(403, 'banned', 'This account is blocked by a moderator');
    }
    var info = roomInfo(st, roomId);
    if (!info.is_open) {
      fail(403, 'room_locked', 'This room opens once ' + OPEN_THRESHOLD + ' patrons from the country join', {
        room: roomId,
        participants: info.participants,
        threshold: info.threshold
      });
    }
    var rank = roomId === 'global' ? v.rank : (v.country === roomId ? v.country_rank : null);
    if (!rank || rank > VIP_SIZE) {
      fail(403, 'vip_required', 'Only this room\'s TOP 10 patrons can post', {
        room: roomId,
        cutoff: info.cutoff,
        entry_amount: info.entry_amount,
        rank: rank
      });
    }
    var clean = validateChatText(text);
    var seq = Number(st.seq.message) + 1;
    st.seq.message = seq;
    var msg = {
      id: (roomId === 'global' ? 'm' : 'c') + pad5(seq),
      nickname: v.nickname,
      country: v.country,
      rank: rank,
      text: clean,
      ts: iso(now),
      seed: false,
      client_id: cid
    };
    if (golden === true) msg.golden = true;
    roomChatStore(st, roomId).push(msg);
    saveState(); // USER ACTION
    var out = {
      id: msg.id,
      nickname: msg.nickname,
      country: msg.country,
      rank: msg.rank,
      text: msg.text,
      ts: msg.ts,
      golden: !!msg.golden,
      is_you: true,
      vip: true
    };
    return {
      ok: true,
      room: roomId,
      message: out,
      golden: !!msg.golden,
      golden_price: msg.golden ? GOLDEN_PRICE : 0,
      viewer: viewerOf(st, cid)
    };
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
    var hit = findMessage(st, messageId);
    if (!hit) fail(404, 'message_not_found', 'message does not exist');
    var target = hit.msg;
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
      room: hit.room,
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

  // ---- social feed ---------------------------------------------------------
  function feedAuthor(st, post, ranked) {
    var i;
    if (post.client_id) {
      for (i = 0; i < ranked.length; i++) {
        if (ranked[i].owner_client_id === post.client_id) return { rec: ranked[i], rank: i + 1 };
      }
    }
    if (post.nickname) {
      for (i = 0; i < ranked.length; i++) {
        if (String(ranked[i].nickname).toLowerCase() === String(post.nickname).toLowerCase()) {
          return { rec: ranked[i], rank: i + 1 };
        }
      }
    }
    return { rec: null, rank: null };
  }

  function feedPayload(cidRaw) {
    var cid = cidRaw ? validateClientId(cidRaw) : '';
    var now = new Date();
    ensureCurrent(now);
    var st = store.state;
    var ranked = sortIndividuals(st.individuals);
    var banned = bannedSet(st);
    var posts = [];
    (store.feed || []).forEach(function (p) {
      if (banned[String(p.nickname).toLowerCase()]) return;
      var a = feedAuthor(st, p, ranked);
      var likes = Array.isArray(p.likes) ? p.likes : [];
      var rk = a.rank;
      var cc = a.rec ? a.rec.country : (p.country || '');
      posts.push({
        id: p.id,
        nickname: p.nickname,
        country: cc || p.country || '',
        gender: p.gender || '',
        text: p.text || '',
        image: p.image || null,
        ts: p.ts,
        demo: !!p.demo,
        author_rank: rk,
        author_top10: !!(rk && rk <= VIP_SIZE),
        author_is_you: !!(a.rec && cid && a.rec.owner_client_id === cid),
        like_count: (Number(p.likes_base) || 0) + likes.length,
        liked_by_me: !!(cid && likes.indexOf(cid) >= 0),
        is_you: !!(cid && p.client_id && p.client_id === cid),
        can_delete: !!(cid && p.client_id && p.client_id === cid)
      });
    });
    posts.sort(function (x, y) { return String(y.ts).localeCompare(String(x.ts)); });
    return { ok: true, posts: posts, count: posts.length };
  }

  function createFeedPost(cidRaw, textRaw, genderRaw, imageRaw) {
    var cid = validateClientId(cidRaw);
    if (!cid) fail(400, 'invalid_client_id', 'client_id is required');
    var text = '';
    if (textRaw != null) {
      if (typeof textRaw !== 'string') fail(400, 'invalid_post', 'text must be a string');
      text = textRaw.replace(CONTROL_RE, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
      if (text.length > FEED_TEXT_MAX) fail(400, 'invalid_post', 'text exceeds ' + FEED_TEXT_MAX + ' characters');
      if (containsLink(text)) fail(400, 'link_not_allowed', 'external links are not allowed');
      text = filterProfanity(text).text;
    }
    var gender = genderRaw == null ? '' : String(genderRaw).toLowerCase();
    if (gender !== '' && gender !== 'f' && gender !== 'm') fail(400, 'invalid_gender', 'gender must be f, m or empty');
    var image = null;
    if (imageRaw != null && imageRaw !== '') {
      if (typeof imageRaw !== 'string' || imageRaw.indexOf('data:image/') !== 0) {
        fail(400, 'invalid_image', 'image must be a data:image URL');
      }
      if (imageRaw.length > FEED_IMAGE_MAX) fail(400, 'image_too_large', 'image is too large');
      image = imageRaw;
    }
    if (!text && !image) fail(400, 'invalid_post', 'text or image is required');
    var now = new Date();
    ensureCurrent(now);
    var st = store.state;
    var v = viewerOf(st, cid);
    if (v.nickname && isBanned(st, v.nickname)) fail(403, 'banned', 'This account is blocked by a moderator');
    var nick = v.nickname || ('Guest' + cid.slice(0, 5));
    var cc = v.country || '';
    var seq = Number(st.seq.feed) + 1;
    st.seq.feed = seq;
    var post = {
      id: 'f' + pad5(seq), nickname: nick, country: cc, gender: gender, text: text, image: image,
      ts: iso(now), seed: false, demo: false, client_id: cid, likes: [], likes_base: 0
    };
    store.feed.push(post);
    saveFeed(); // USER ACTION
    saveState(); // persists seq.feed
    return feedPayload(cid);
  }

  function toggleFeedLike(cidRaw, postId) {
    var cid = validateClientId(cidRaw);
    if (!cid) fail(400, 'invalid_client_id', 'client_id is required');
    var now = new Date();
    ensureCurrent(now);
    var post = null;
    store.feed.forEach(function (p) { if (p.id === postId) post = p; });
    if (!post) fail(404, 'post_not_found', 'post does not exist');
    if (!Array.isArray(post.likes)) post.likes = [];
    var idx = post.likes.indexOf(cid);
    var liked;
    if (idx >= 0) { post.likes.splice(idx, 1); liked = false; } else { post.likes.push(cid); liked = true; }
    saveFeed(); // USER ACTION
    var payload = feedPayload(cid);
    payload.liked = liked;
    payload.post_id = postId;
    return payload;
  }

  function deleteFeedPost(cidRaw, postId) {
    var cid = validateClientId(cidRaw);
    if (!cid) fail(400, 'invalid_client_id', 'client_id is required');
    var now = new Date();
    ensureCurrent(now);
    var post = null;
    store.feed.forEach(function (p) { if (p.id === postId) post = p; });
    if (!post) fail(404, 'post_not_found', 'post does not exist');
    if (post.client_id !== cid) fail(403, 'not_owner', 'only the author can delete this post');
    store.feed = store.feed.filter(function (p) { return p.id !== postId; });
    saveFeed(); // USER ACTION
    return feedPayload(cid);
  }

  function reportFeedPost(cidRaw, postId, reason) {
    var cid = validateClientId(cidRaw);
    if (!cid) fail(400, 'invalid_client_id', 'client_id is required');
    reason = String(reason || 'other').trim().toLowerCase();
    if (reason !== 'spam' && reason !== 'abuse' && reason !== 'other') {
      fail(400, 'invalid_reason', 'reason must be spam, abuse or other');
    }
    var now = new Date();
    ensureCurrent(now);
    var st = store.state;
    var post = null;
    store.feed.forEach(function (p) { if (p.id === postId) post = p; });
    if (!post) fail(404, 'post_not_found', 'post does not exist');
    for (var i = 0; i < store.reports.length; i++) {
      var r = store.reports[i];
      if (r.message_id === postId && r.reporter_client_id === cid) {
        fail(409, 'already_reported', 'you have already reported this post');
      }
    }
    var seq = Number(st.seq.report);
    st.seq.report = seq + 1;
    var rid = 'r' + pad5(seq);
    var snippet = (post.text || '').slice(0, 120) || '[photo]';
    store.reports.push({
      id: rid, room: 'feed', kind: 'feed', message_id: postId, message_nickname: post.nickname,
      message_text: snippet, reporter_client_id: cid, reason: reason, status: 'open', ts: iso(now)
    });
    saveReports(); // USER ACTION
    saveState();   // persists seq.report
    var openCount = 0;
    store.reports.forEach(function (x) { if (x.status === 'open') openCount += 1; });
    return { ok: true, report_id: rid, open_reports: openCount };
  }

  // ---- admin console (DEMO PIN) -------------------------------------------
  function requireAdmin(pin) {
    if (pin == null || String(pin) !== ADMIN_PIN) {
      fail(403, 'admin_required', 'operator PIN is required');
    }
  }

  function adminStats() {
    var now = new Date();
    ensureCurrent(now);
    var st = store.state;
    var ranked = sortIndividuals(st.individuals);
    var boostTotal = 0;
    var trialTotal = 0;
    var patrons = 0;
    var trialPatrons = 0;
    ranked.forEach(function (r) {
      var ta = Number(r.trial_amount) || 0;
      var paid = Number(r.amount) - ta;
      boostTotal += paid;
      trialTotal += ta;
      if (paid > 0) patrons += 1;
      if (ta > 0) trialPatrons += 1;
    });
    var gc = goldenCount(st);
    var addon = gc * GOLDEN_PRICE;
    var gmv = boostTotal + addon;
    // Paddle charges 5% + $0.50 per transaction (each paid boost + each golden message).
    var txns = patrons + gc;
    var fee = pyRound(gmv * FEE_RATE + txns * FEE_FIXED);
    var net = gmv - fee;
    var visitors = Math.max(patrons + trialPatrons, Number(st.visitors) || 0);
    var board = countryBoard(st.individuals);
    var countries = board.map(function (c) {
      return {
        code: c.code,
        amount: Number(c.amount),
        patrons: Number(c.patrons),
        share: boostTotal ? Math.round((c.amount / boostTotal) * 10000) / 10000 : 0
      };
    });
    var reports = store.reports.slice().sort(function (a, b) {
      if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
      return String(b.ts).localeCompare(String(a.ts));
    });
    var openCount = 0;
    reports.forEach(function (r) { if (r.status === 'open') openCount += 1; });
    return {
      ok: true,
      season: Number(st.season),
      week: Number(st.week),
      reset_at: st.reset_at,
      gmv: gmv,
      boost_total: boostTotal,
      golden_count: gc,
      golden_total: addon,
      golden_price: GOLDEN_PRICE,
      trial_patrons: trialPatrons,
      trial_total: trialTotal,
      fee_rate: FEE_RATE,
      fee_fixed: FEE_FIXED,
      fee_txns: txns,
      fee: fee,
      net: net,
      patrons: patrons,
      visitors: visitors,
      conversion: visitors ? patrons / visitors : 0,
      arppu: patrons ? gmv / patrons : 0,
      countries: countries,
      reports: reports,
      open_reports: openCount,
      banned: (st.banned || []).slice(),
      waitlist_count: store.waitlist.length,
      waitlist: store.waitlist.slice()
    };
  }

  function adminReportAction(pin, reportId, action) {
    requireAdmin(pin);
    var now = new Date();
    ensureCurrent(now);
    var st = store.state;
    var rec = null;
    store.reports.forEach(function (r) { if (r.id === reportId) rec = r; });
    if (!rec) fail(404, 'report_not_found', 'report does not exist');
    if (action === 'delete') {
      deleteMessage(st, rec.message_id);
      store.reports.forEach(function (r) {
        if (r.message_id === rec.message_id && r.status === 'open') {
          r.status = 'resolved';
          r.action = 'deleted';
          r.resolved_at = iso(now);
        }
      });
      saveReports();
      saveState();
    } else if (action === 'dismiss') {
      rec.status = 'dismissed';
      rec.action = 'dismissed';
      rec.resolved_at = iso(now);
      saveReports();
    } else {
      fail(400, 'invalid_action', 'action must be delete or dismiss');
    }
    return adminStats();
  }

  function adminUserAction(pin, nickname, action) {
    requireAdmin(pin);
    var nick = cleanSingleLine(nickname, NICKNAME_MAX, 'nickname', 1);
    var now = new Date();
    ensureCurrent(now);
    var st = store.state;
    if (!Array.isArray(st.banned)) st.banned = [];
    if (action === 'ban') {
      if (!isBanned(st, nick)) st.banned.push(nick);
    } else if (action === 'unban') {
      st.banned = st.banned.filter(function (n) { return String(n).toLowerCase() !== nick.toLowerCase(); });
    } else {
      fail(400, 'invalid_action', 'action must be ban or unban');
    }
    saveState(); // USER ACTION (operator)
    return adminStats();
  }

  // ---- season reset (operator only) ----------------------------------------
  function resetSeason(confirm, pin) {
    requireAdmin(pin);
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
    'GET /api/chat': function (q) { return [200, chatMessages(q.get('client_id') || null, q.get('room') || null)]; },
    'POST /api/boost': function (q, b) {
      return [200, boost(b.client_id || '', b.nickname, b.country, b.amount, b.motto == null ? null : b.motto, b.handle == null ? null : b.handle)];
    },
    'POST /api/trial': function (q, b) {
      return [200, trialBoost(b.client_id || '', b.nickname == null ? null : b.nickname, b.country)];
    },
    'POST /api/boost/preview': function (q, b) {
      return [200, previewBoost(b.client_id == null ? '' : b.client_id, b.nickname == null ? null : b.nickname, b.country, b.amount)];
    },
    'POST /api/boost/estimates': function (q, b) {
      return [200, boostEstimates(b.client_id == null ? '' : b.client_id, b.nickname == null ? null : b.nickname, b.country, b.amounts)];
    },
    'POST /api/chat': function (q, b) {
      return [200, postChat(b.client_id || '', b.room == null ? null : b.room, b.text == null ? '' : b.text, b.golden === true)];
    },
    'POST /api/report': function (q, b) { return [200, report(b.client_id || '', b.message_id, b.reason)]; },
    'POST /api/block': function (q, b) { return [200, block(b.client_id || '', b.nickname)]; },
    'POST /api/unblock': function (q, b) { return [200, unblock(b.client_id || '', b.nickname)]; },
    'POST /api/season/reset': function (q, b) { return [200, resetSeason(b.confirm, b.pin)]; },
    'GET /api/feed': function (q) { return [200, feedPayload(q.get('client_id') || null)]; },
    'POST /api/feed': function (q, b) {
      return [200, createFeedPost(b.client_id || '', b.text == null ? null : b.text, b.gender == null ? '' : b.gender, b.image == null ? null : b.image)];
    },
    'POST /api/feed/like': function (q, b) { return [200, toggleFeedLike(b.client_id || '', b.post_id)]; },
    'POST /api/feed/delete': function (q, b) { return [200, deleteFeedPost(b.client_id || '', b.post_id)]; },
    'POST /api/feed/report': function (q, b) { return [200, reportFeedPost(b.client_id || '', b.post_id, b.reason)]; },
    'POST /api/waitlist': function (q, b) { return [201, joinWaitlist(b.contact, b.country, b.note == null ? null : b.note)]; },
    'POST /api/admin/stats': function (q, b) { requireAdmin(b.pin); return [200, adminStats()]; },
    'POST /api/admin/report': function (q, b) { return [200, adminReportAction(b.pin, b.report_id, b.action)]; },
    'POST /api/admin/user': function (q, b) { return [200, adminUserAction(b.pin, b.nickname, b.action)]; }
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
    openThreshold: OPEN_THRESHOLD,
    roomCountries: ROOM_COUNTRIES.slice(),
    storageKeys: function () {
      var out = [];
      try {
        for (var i = 0; i < window.localStorage.length; i++) out.push(window.localStorage.key(i));
      } catch (e) { /* ignore */ }
      return out.sort();
    },
    snapshot: function (cid) { return snapshot(cid || null); },
    roomInfo: function (roomId) { return roomInfo(store.state, roomId === 'global' ? 'global' : normalizeRoom(roomId)); },
    adminStats: function (pin) { requireAdmin(pin); return adminStats(); }
  };
})();

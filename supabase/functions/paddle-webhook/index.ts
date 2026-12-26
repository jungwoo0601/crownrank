// ============================================================================
// CROWNRANK — Supabase Edge Function: paddle-webhook
// Paddle Billing 웹훅 수신 → 서명 검증 → transaction.completed 멱등 처리
//
// 배포 (JWT 검증 없이 공개 엔드포인트로):
//   supabase functions deploy paddle-webhook --no-verify-jwt
//
// 필요한 시크릿 (supabase secrets set ...):
//   PADDLE_WEBHOOK_SECRET   Paddle > Events & alerts > Notifications > 해당 destination 의 secret key
//   PADDLE_PRICE_MAP        카탈로그 가격 ID JSON (예시는 .env.example 참고)
//   PADDLE_BOOST_PRODUCT_ID (선택) 비표준 금액(비카탈로그 가격) 부스트용 product id
//   GOLDEN_MESSAGE_USD      (선택) 황금 메시지 가격, 기본 5
//   (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 는 Edge Function에 자동 주입)
//
// 처리 규칙
//   * 서명(Paddle-Signature: ts=...;h1=...)을 HMAC-SHA256( ts + ":" + rawBody )로 검증.
//     리플레이 방지: 현재 시각과 ts 차이가 5분을 넘으면 거부.
//   * transaction.completed 만 처리. 그 외 이벤트는 200 {ignored} 로 응답(재전송 폭주 방지).
//   * purpose = "boost"          → boosts 테이블에 확정 기록 (paddle_txn_id UNIQUE 멱등)
//   * purpose = "golden_message" → lounge_messages 에 황금 메시지 확정 기록
//   * 결제 금액/가격 ID 가 custom_data.amount_usd 및 PADDLE_PRICE_MAP 과 다르면 기록하지 않고 400.
//   * 이미 처리된 거래(paddle_txn_id 중복)는 200 {duplicate:true}.
// ============================================================================

import { createClient } from 'npm:@supabase/supabase-js@2';

type Json = Record<string, unknown>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COUNTRY_RE = /^[A-Z]{2}$/;
const HANDLE_RE = /^@[A-Za-z0-9_.]{2,30}$/;
const ROOM_RE = /^(GLOBAL|[A-Z]{2})$/;

function json(payload: Json, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Paddle-Signature 헤더를 검증한다 (수동 구현: ts + ":" + rawBody 를 HMAC-SHA256). */
async function verifyPaddleSignature(rawBody: string, header: string | null, secret: string): Promise<boolean> {
  if (!header) return false;
  let ts = '';
  let h1 = '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === 'ts') ts = v;
    else if (k === 'h1') h1 = v;
  }
  if (!ts || !h1) return false;
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum)) return false;
  // 리플레이 방지: Edge Function 콜드스타트를 감안해 5분 허용 (Paddle SDK 기본 5초보다 완화)
  if (Math.abs(Date.now() / 1000 - tsNum) > 300) return false;

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${ts}:${rawBody}`));
  const computed = hex(sig);
  if (computed.length !== h1.length) return false;
  let diff = 0;
  for (let i = 0; i < computed.length; i++) diff |= computed.charCodeAt(i) ^ h1.charCodeAt(i);
  return diff === 0;
}

type PriceMap = {
  boost: Record<string, string>;
  goldenPriceId: string;
  goldenUsd: number;
};

function parsePriceMap(raw: string, defaultGoldenUsd: number): PriceMap {
  const out: PriceMap = { boost: {}, goldenPriceId: '', goldenUsd: defaultGoldenUsd };
  let obj: any = {};
  try {
    obj = JSON.parse(raw || '{}');
  } catch {
    return out;
  }
  if (obj && typeof obj === 'object') {
    const boost = obj.boost && typeof obj.boost === 'object' ? obj.boost : obj;
    for (const [k, v] of Object.entries(boost)) {
      if (k === 'golden_message') continue;
      if (/^\d+$/.test(k) && typeof v === 'string' && v.startsWith('pri_')) out.boost[k] = v;
    }
    const g = obj.golden_message;
    if (typeof g === 'string' && g.startsWith('pri_')) {
      out.goldenPriceId = g;
    } else if (g && typeof g === 'object') {
      const gg = g as any;
      if (typeof gg.price_id === 'string' && gg.price_id.startsWith('pri_')) out.goldenPriceId = gg.price_id;
      if (Number.isFinite(Number(gg.amount_usd)) && Number(gg.amount_usd) > 0) out.goldenUsd = Number(gg.amount_usd);
    }
  }
  return out;
}

function cleanLine(value: unknown, maxLen: number): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function cleanBody(value: unknown, maxLen: number): string {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, maxLen);
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);

  const secret = Deno.env.get('PADDLE_WEBHOOK_SECRET') ?? '';
  if (!secret) return json({ ok: false, error: 'webhook_secret_missing' }, 500);

  const rawBody = await req.text();
  const valid = await verifyPaddleSignature(rawBody, req.headers.get('Paddle-Signature'), secret);
  if (!valid) return json({ ok: false, error: 'invalid_signature' }, 401);

  let event: any;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return json({ ok: false, error: 'invalid_json' }, 400);
  }

  const eventType = String(event?.event_type ?? '');
  // 지원 이벤트: transaction.completed 만. 나머지는 200으로 무시.
  if (eventType !== 'transaction.completed') {
    return json({ ok: true, ignored: 'unsupported_event', event_type: eventType });
  }

  const data = event?.data ?? {};
  const txnId = String(data?.id ?? '');
  if (!txnId.startsWith('txn_')) return json({ ok: false, error: 'invalid_transaction' }, 400);

  const txnStatus = String(data?.status ?? '');
  if (!['completed', 'billed', 'paid'].includes(txnStatus)) {
    return json({ ok: true, ignored: 'transaction_not_completed', status: txnStatus });
  }

  const custom: any = data?.custom_data && typeof data.custom_data === 'object' ? data.custom_data : {};
  const purpose = String(custom.purpose ?? '');
  if (purpose !== 'boost' && purpose !== 'golden_message') {
    return json({ ok: true, ignored: 'unsupported_purpose', purpose });
  }

  const userId = String(custom.user_id ?? '');
  if (!UUID_RE.test(userId)) return json({ ok: false, error: 'missing_user' }, 400);

  // ---- 금액 검증: 세전 상품 금액(단가 x 수량, 없으면 subtotal)이 선언 금액과 정확히 같아야 한다.
  //      (Paddle은 세금을 total에 더하므로 total이 아니라 상품 금액으로 검증한다.)
  const currency = String(data?.currency_code ?? data?.details?.totals?.currency_code ?? 'USD').toUpperCase();
  if (currency !== 'USD') return json({ ok: false, error: 'unsupported_currency', currency }, 400);

  const items: any[] = Array.isArray(data?.items) ? data.items : [];
  if (items.length !== 1) return json({ ok: false, error: 'unexpected_items' }, 400);
  const item = items[0];
  const qty = Number(item?.quantity ?? 1);
  if (qty !== 1) return json({ ok: false, error: 'unexpected_quantity', quantity: qty }, 400);

  const unitCents = Number(item?.price?.unit_price?.amount ?? item?.unit_price?.amount ?? NaN);
  const subtotalCents = Number(data?.details?.totals?.subtotal ?? NaN);
  const totalCents = Number(data?.details?.totals?.total ?? NaN);
  const goodsCents = Number.isFinite(unitCents)
    ? unitCents * qty
    : (Number.isFinite(subtotalCents) ? subtotalCents : NaN);
  if (!Number.isFinite(goodsCents) || goodsCents <= 0) return json({ ok: false, error: 'amount_missing' }, 400);
  if (Number.isFinite(totalCents) && totalCents + 0.5 < goodsCents) {
    return json({ ok: false, error: 'amount_mismatch' }, 400);
  }

  const priceId = String(item?.price?.id ?? item?.price_id ?? '');
  const priceType = String(item?.price?.type ?? '');

  const defaultGoldenUsd = Number(Deno.env.get('GOLDEN_MESSAGE_USD') ?? 5) || 5;
  const priceMap = parsePriceMap(Deno.env.get('PADDLE_PRICE_MAP') ?? '', defaultGoldenUsd);

  const declaredUsd = Number(custom.amount_usd);
  if (!Number.isInteger(declaredUsd) || declaredUsd < 1 || declaredUsd > 100000) {
    return json({ ok: false, error: 'invalid_amount' }, 400);
  }
  if (Math.round(declaredUsd * 100) !== Math.round(goodsCents)) {
    return json({ ok: false, error: 'amount_mismatch', declared_usd: declaredUsd, paid_cents: goodsCents }, 400);
  }

  let expectedAmountUsd = declaredUsd;
  if (purpose === 'boost') {
    const mapped = priceMap.boost[String(declaredUsd)] ?? '';
    if (mapped) {
      if (priceId !== mapped) return json({ ok: false, error: 'price_mismatch', price_id: priceId }, 400);
    } else {
      // 카탈로그에 없는 금액은 "비카탈로그(custom) 가격" 트랜잭션만 허용
      if (priceType !== 'custom') return json({ ok: false, error: 'unexpected_price', price_id: priceId }, 400);
      if (!Deno.env.get('PADDLE_BOOST_PRODUCT_ID')) {
        return json({ ok: false, error: 'custom_price_disabled' }, 400);
      }
    }
  } else {
    // golden_message: 금액은 서버 설정값과 정확히 같아야 한다.
    expectedAmountUsd = priceMap.goldenUsd;
    if (declaredUsd !== expectedAmountUsd) {
      return json({ ok: false, error: 'golden_amount_mismatch' }, 400);
    }
    if (priceMap.goldenPriceId) {
      if (priceId !== priceMap.goldenPriceId) return json({ ok: false, error: 'golden_price_mismatch' }, 400);
    } else if (priceType !== 'custom' || !Deno.env.get('PADDLE_GOLDEN_PRODUCT_ID')) {
      return json({ ok: false, error: 'golden_price_not_configured' }, 400);
    }
  }

  // ---- Supabase (service_role: RLS 우회)
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false } },
  );

  // 차단된 계정의 결제는 기록하지 않는다 (결제는 됐다면 운영자가 환불 처리).
  const { data: profile } = await supabase
    .from('profiles')
    .select('user_id, is_banned')
    .eq('user_id', userId)
    .maybeSingle();
  if (profile?.is_banned) return json({ ok: false, error: 'user_banned' }, 400);

  // 활성 시즌 확보 (없으면 하나 연다)
  let { data: season } = await supabase
    .from('seasons')
    .select('season_no')
    .eq('status', 'active')
    .order('season_no', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!season) {
    await supabase.rpc('open_initial_season');
    const again = await supabase
      .from('seasons')
      .select('season_no')
      .eq('status', 'active')
      .order('season_no', { ascending: false })
      .limit(1)
      .maybeSingle();
    season = again.data;
  }
  if (!season) return json({ ok: false, error: 'no_active_season' }, 500); // Paddle가 재시도

  if (purpose === 'boost') {
    const country = String(custom.country_code ?? '').toUpperCase();
    if (!COUNTRY_RE.test(country)) return json({ ok: false, error: 'invalid_country' }, 400);

    const nickname = cleanLine(custom.nickname, 20);
    if (nickname && nickname.length < 2) return json({ ok: false, error: 'invalid_nickname' }, 400);
    const message = cleanLine(custom.message, 60);
    const rawHandle = cleanLine(custom.sns_handle, 31);
    const handle = rawHandle && HANDLE_RE.test(rawHandle) ? rawHandle : null;

    // 멱등: 이미 기록된 거래면 중복 기록 없이 성공 응답
    const { data: existing } = await supabase
      .from('boosts')
      .select('id')
      .eq('paddle_txn_id', txnId)
      .maybeSingle();
    if (existing) return json({ ok: true, duplicate: true, boost_id: existing.id, purpose: 'boost' });

    // 프로필의 공개 정보 최신화 (닉네임은 create-checkout에서 미리 선점)
    if (nickname || country || handle) {
      const patch: Json = { country_code: country };
      if (nickname) patch.nickname = nickname;
      if (handle) patch.sns_handle = handle;
      const { error: upErr } = await supabase.from('profiles').update(patch).eq('user_id', userId);
      if (upErr && upErr.code === '23505') return json({ ok: false, error: 'nickname_taken' }, 409);
    }

    const { data: inserted, error } = await supabase
      .from('boosts')
      .insert({
        season_no: season.season_no,
        user_id: userId,
        country_code: country,
        amount_usd: declaredUsd,
        is_trial: false,
        message: message || null,
        sns_handle: handle,
        paddle_txn_id: txnId,
        status: 'confirmed',
      })
      .select('id')
      .maybeSingle();

    if (error) {
      if (error.code === '23505') return json({ ok: true, duplicate: true, purpose: 'boost' });
      console.error('boost insert failed', error);
      return json({ ok: false, error: 'db_error' }, 500); // Paddle가 재시도
    }
    return json({ ok: true, purpose: 'boost', boost_id: inserted?.id, season_no: season.season_no, amount_usd: declaredUsd });
  }

  // ---- purpose === 'golden_message'
  const roomCode = String(custom.room_code ?? '').toUpperCase();
  if (!ROOM_RE.test(roomCode)) return json({ ok: false, error: 'invalid_room' }, 400);
  const body = cleanBody(custom.message, 281);
  if (body.length < 1 || body.length > 280) return json({ ok: false, error: 'invalid_message' }, 400);

  const { data: existingMsg } = await supabase
    .from('lounge_messages')
    .select('id')
    .eq('paddle_txn_id', txnId)
    .maybeSingle();
  if (existingMsg) return json({ ok: true, duplicate: true, message_id: existingMsg.id, purpose: 'golden_message' });

  const { data: insertedMsg, error: msgErr } = await supabase
    .from('lounge_messages')
    .insert({
      season_no: season.season_no,
      room_code: roomCode,
      user_id: userId,
      body,
      is_golden: true,
      paddle_txn_id: txnId,
      amount_usd: expectedAmountUsd,
      is_deleted: false,
    })
    .select('id')
    .maybeSingle();

  if (msgErr) {
    if (msgErr.code === '23505') return json({ ok: true, duplicate: true, purpose: 'golden_message' });
    console.error('golden insert failed', msgErr);
    return json({ ok: false, error: 'db_error' }, 500);
  }
  return json({ ok: true, purpose: 'golden_message', message_id: insertedMsg?.id, room_code: roomCode, amount_usd: expectedAmountUsd });
});

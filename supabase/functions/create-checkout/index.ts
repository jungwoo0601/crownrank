// ============================================================================
// CROWNRANK — Supabase Edge Function: create-checkout
// 로그인한 유저의 Paddle 결제 세션을 "서버에서 검증해" 준비한다.
//
//   POST /functions/v1/create-checkout
//   Authorization: Bearer <Supabase user access token>
//   body: { purpose: 'boost', amount_usd, country_code, message?, sns_handle?, nickname }
//      또는 { purpose: 'golden_message', room_code, message }
//
// 응답(둘 중 하나):
//   { ok:true, purpose, amount_usd, price_id, custom_data }
//       → 클라이언트가 Paddle.Checkout.open({ items:[{priceId, quantity:1}], customData })
//   { ok:true, purpose, amount_usd, transaction_id, custom_data }
//       → 카탈로그에 없는 금액: Paddle API로 비카탈로그 가격 트랜잭션 생성
//         → 클라이언트가 Paddle.Checkout.open({ transactionId })
//
// 배포 (기본 JWT 검증 유지):
//   supabase functions deploy create-checkout
//
// 필요한 시크릿:
//   PADDLE_PRICE_MAP            카탈로그 가격 ID JSON (.env.example 참고)
//   PADDLE_API_KEY              (선택) 비카탈로그 금액용 Paddle API key
//   PADDLE_BOOST_PRODUCT_ID     (선택) 부스트 상품 id (pro_...)
//   PADDLE_GOLDEN_PRODUCT_ID    (선택) 황금 메시지 상품 id (pro_...)
//   PADDLE_ENV                  'sandbox'(기본) | 'production'
//   GOLDEN_MESSAGE_USD          (선택) 기본 5
//   APP_ORIGINS                 (선택) 허용할 웹 출처, 쉼표 구분. 비우면 '*'
// ============================================================================

import { createClient } from 'npm:@supabase/supabase-js@2';

type Json = Record<string, unknown>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COUNTRY_RE = /^[A-Z]{2}$/;
const HANDLE_RE = /^@[A-Za-z0-9_.]{2,30}$/;
const NICKNAME_RE = /^[\p{L}\p{N}\p{M}_\-. ]{2,20}$/u;
const ROOM_RE = /^(GLOBAL|[A-Z]{2})$/;

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') ?? '';
  const allowedRaw = (Deno.env.get('APP_ORIGINS') ?? '').trim();
  let allow = '*';
  if (allowedRaw && allowedRaw !== '*') {
    const allowed = allowedRaw.split(',').map((s) => s.trim()).filter(Boolean);
    allow = allowed.includes(origin) ? origin : (allowed[0] ?? '*');
  }
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

function json(payload: Json, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' },
  });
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

function paddleApiBase(): string {
  return Deno.env.get('PADDLE_ENV') === 'production' ? 'https://api.paddle.com' : 'https://sandbox-api.paddle.com';
}

/** 카탈로그에 없는 금액: Paddle API로 비카탈로그(non-catalog) 가격 트랜잭션 생성 */
async function createCustomTransaction(
  productId: string,
  amountUsd: number,
  title: string,
  description: string,
  customData: Json,
): Promise<{ ok: true; transactionId: string } | { ok: false; status: number; error: string; detail?: string }> {
  const apiKey = Deno.env.get('PADDLE_API_KEY') ?? '';
  if (!apiKey) return { ok: false, status: 400, error: 'paddle_api_key_missing' };
  const resp = await fetch(`${paddleApiBase()}/transactions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      items: [
        {
          quantity: 1,
          price: {
            product_id: productId,
            name: title,
            description,
            unit_price: { amount: String(Math.round(amountUsd * 100)), currency_code: 'USD' },
          },
        },
      ],
      custom_data: customData,
    }),
  });
  const body: any = await resp.json().catch(() => ({}));
  if (!resp.ok || !body?.data?.id) {
    return {
      ok: false,
      status: 502,
      error: 'paddle_transaction_failed',
      detail: String(body?.error?.detail ?? body?.error?.code ?? resp.status),
    };
  }
  return { ok: true, transactionId: String(body.data.id) };
}

Deno.serve(async (req: Request) => {
  const cors = corsHeaders(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405, cors);

  const authHeader = req.headers.get('Authorization') ?? '';
  const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!jwt) return json({ ok: false, error: 'auth_required' }, 401, cors);

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

  const anon = createClient(supabaseUrl, anonKey, { auth: { persistSession: false } });
  const { data: userData, error: authErr } = await anon.auth.getUser(jwt);
  const user = userData?.user;
  if (authErr || !user) return json({ ok: false, error: 'auth_required' }, 401, cors);

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  let input: any;
  try {
    input = await req.json();
  } catch {
    return json({ ok: false, error: 'invalid_json' }, 400, cors);
  }
  if (!input || typeof input !== 'object') return json({ ok: false, error: 'invalid_json' }, 400, cors);

  const purpose = String(input.purpose ?? '');
  if (purpose !== 'boost' && purpose !== 'golden_message') {
    return json({ ok: false, error: 'unsupported_purpose' }, 400, cors);
  }

  // 프로필 확보 + 차단 확인
  await admin.from('profiles').upsert({ user_id: user.id }, { onConflict: 'user_id', ignoreDuplicates: true });
  const { data: profile } = await admin
    .from('profiles')
    .select('user_id, role, is_banned, nickname')
    .eq('user_id', user.id)
    .maybeSingle();
  if (profile?.is_banned) return json({ ok: false, error: 'banned' }, 403, cors);

  // 활성 시즌
  const { data: season } = await admin
    .from('seasons')
    .select('season_no')
    .eq('status', 'active')
    .order('season_no', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!season) return json({ ok: false, error: 'no_active_season' }, 503, cors);

  const defaultGoldenUsd = Number(Deno.env.get('GOLDEN_MESSAGE_USD') ?? 5) || 5;
  const priceMap = parsePriceMap(Deno.env.get('PADDLE_PRICE_MAP') ?? '', defaultGoldenUsd);

  if (purpose === 'boost') {
    const amountUsd = Number(input.amount_usd);
    if (!Number.isInteger(amountUsd) || amountUsd < 1 || amountUsd > 100000) {
      return json({ ok: false, error: 'invalid_amount' }, 400, cors);
    }
    const country = String(input.country_code ?? '').trim().toUpperCase();
    if (!COUNTRY_RE.test(country)) return json({ ok: false, error: 'invalid_country' }, 400, cors);

    const nickname = cleanLine(input.nickname, 20);
    if (!NICKNAME_RE.test(nickname)) return json({ ok: false, error: 'invalid_nickname' }, 400, cors);

    const message = cleanLine(input.message, 61);
    if (message.length > 60) return json({ ok: false, error: 'invalid_motto' }, 400, cors);

    const rawHandle = cleanLine(input.sns_handle, 31);
    let handle: string | null = null;
    if (rawHandle) {
      const h = rawHandle.startsWith('@') ? rawHandle : `@${rawHandle}`;
      if (!HANDLE_RE.test(h)) return json({ ok: false, error: 'invalid_handle' }, 400, cors);
      handle = h;
    }

    // 닉네임은 대소문자 무시 유일 (다른 계정이 이미 쓰면 409)
    const { data: clash } = await admin
      .from('profiles')
      .select('user_id')
      .ilike('nickname', nickname)
      .neq('user_id', user.id)
      .limit(1);
    if (clash && clash.length) return json({ ok: false, error: 'nickname_taken' }, 409, cors);

    const patch: Json = { nickname, country_code: country };
    if (handle) patch.sns_handle = handle;
    const { error: upErr } = await admin.from('profiles').update(patch).eq('user_id', user.id);
    if (upErr) {
      if (upErr.code === '23505') return json({ ok: false, error: 'nickname_taken' }, 409, cors);
      console.error('profile update failed', upErr);
      return json({ ok: false, error: 'profile_update_failed' }, 500, cors);
    }

    const customData: Json = {
      purpose: 'boost',
      user_id: user.id,
      season_no: season.season_no,
      country_code: country,
      amount_usd: amountUsd,
      message,
      sns_handle: handle ?? '',
      nickname,
    };

    const priceId = priceMap.boost[String(amountUsd)] ?? '';
    if (priceId) {
      return json({ ok: true, purpose: 'boost', amount_usd: amountUsd, price_id: priceId, custom_data: customData }, 200, cors);
    }

    // 카탈로그에 없는 금액 → 비카탈로그 가격 트랜잭션
    const productId = Deno.env.get('PADDLE_BOOST_PRODUCT_ID') ?? '';
    if (!productId) return json({ ok: false, error: 'price_unavailable' }, 400, cors);
    const tx = await createCustomTransaction(
      productId,
      amountUsd,
      'Weekly Digital Ranking Boost',
      `CROWNRANK weekly digital ranking boost — USD ${amountUsd}`,
      customData,
    );
    if (!tx.ok) return json({ ok: false, error: tx.error, detail: tx.detail }, tx.status, cors);
    return json(
      { ok: true, purpose: 'boost', amount_usd: amountUsd, transaction_id: tx.transactionId, custom_data: customData },
      200,
      cors,
    );
  }

  // ---- purpose === 'golden_message'
  const goldenUsd = priceMap.goldenUsd;
  const rawRoom = String(input.room_code ?? '').trim();
  const roomCode = rawRoom.toLowerCase() === 'global' ? 'GLOBAL' : rawRoom.toUpperCase();
  if (!ROOM_RE.test(roomCode)) return json({ ok: false, error: 'invalid_room' }, 400, cors);

  const message = cleanBody(input.message, 281);
  if (message.length < 1 || message.length > 280) return json({ ok: false, error: 'invalid_message' }, 400, cors);

  // 이 방에서 발언 가능한 VIP인지 서버에서 확인
  const { data: ranking } = await admin
    .from('v_user_rankings')
    .select('rank, country_rank, country_code')
    .eq('user_id', user.id)
    .maybeSingle();
  let eligible = false;
  if (ranking) {
    if (roomCode === 'GLOBAL') {
      eligible = Number(ranking.rank) <= 10;
    } else if (String(ranking.country_code) === roomCode && Number(ranking.country_rank) <= 10) {
      const { data: room } = await admin
        .from('v_room_counts')
        .select('participants')
        .eq('room_code', roomCode)
        .maybeSingle();
      eligible = Number(room?.participants ?? 0) >= 10;
    }
  }
  if (!eligible) return json({ ok: false, error: 'vip_required' }, 403, cors);

  const customData: Json = {
    purpose: 'golden_message',
    user_id: user.id,
    season_no: season.season_no,
    room_code: roomCode,
    message,
    amount_usd: goldenUsd,
  };

  if (priceMap.goldenPriceId) {
    return json(
      { ok: true, purpose: 'golden_message', amount_usd: goldenUsd, price_id: priceMap.goldenPriceId, custom_data: customData },
      200,
      cors,
    );
  }
  const goldenProduct = Deno.env.get('PADDLE_GOLDEN_PRODUCT_ID') ?? '';
  if (!goldenProduct) return json({ ok: false, error: 'price_unavailable' }, 400, cors);
  const tx = await createCustomTransaction(
    goldenProduct,
    goldenUsd,
    'Golden Lounge Highlight Pass',
    'Highlights one CROWNRANK weekly lounge message with a golden frame and badge.',
    customData,
  );
  if (!tx.ok) return json({ ok: false, error: tx.error, detail: tx.detail }, tx.status, cors);
  return json(
    { ok: true, purpose: 'golden_message', amount_usd: goldenUsd, transaction_id: tx.transactionId, custom_data: customData },
    200,
    cors,
  );
});

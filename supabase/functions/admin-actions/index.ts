// ============================================================================
// CROWNRANK — Supabase Edge Function: admin-actions
// 서버에서 "로그인한 계정의 profiles.role = 'admin'"을 확인한 뒤에만 운영 작업을 실행한다.
//
//   POST /functions/v1/admin-actions
//   Authorization: Bearer <Supabase user access token>
//   body: { action: 'stats' }
//         { action: 'report', report_id, action: 'delete' | 'dismiss' }
//         { action: 'user', nickname, action: 'ban' | 'unban' }
//         { action: 'reset', confirm: true }
//
// 배포 (기본 JWT 검증 유지):
//   supabase functions deploy admin-actions
//
// 반환 형식은 프런트(app.js)가 쓰는 adminStats JSON 과 동일하다.
// (PIN은 LIVE 모드에서 쓰지 않는다. 계정 권한으로만 인증한다.)
// ============================================================================

import { createClient } from 'npm:@supabase/supabase-js@2';

type Json = Record<string, unknown>;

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

function round2(x: number): number {
  return Math.round((Number(x) || 0) * 100) / 100;
}

function round4(x: number): number {
  return Math.round((Number(x) || 0) * 10000) / 10000;
}

type AdminClient = ReturnType<typeof createClient>;

async function buildAdminStats(admin: AdminClient): Promise<Json> {
  const goldenPrice = Number(Deno.env.get('GOLDEN_MESSAGE_USD') ?? 5) || 5;
  const feeRate = Number(Deno.env.get('FEE_RATE') ?? 0.05);

  const { data: season } = await admin
    .from('seasons')
    .select('season_no, week_no, week_label, ends_at')
    .eq('status', 'active')
    .order('season_no', { ascending: false })
    .limit(1)
    .maybeSingle();
  const seasonNo = Number(season?.season_no ?? 0);

  const { data: metrics } = await admin
    .from('v_admin_metrics')
    .select('*')
    .eq('season_no', seasonNo)
    .maybeSingle();

  const gmv = round2(Number(metrics?.gmv ?? 0));
  const boostTotal = round2(Number(metrics?.boost_total ?? 0));
  const goldenTotal = round2(Number(metrics?.golden_total ?? 0));
  const goldenCount = Number(metrics?.golden_count ?? 0);
  const trialTotal = round2(Number(metrics?.trial_total ?? 0));
  const trialPatrons = Number(metrics?.trial_patrons ?? 0);
  const patrons = Number(metrics?.patrons ?? 0);
  const fee = round2(gmv * feeRate);
  const net = round2(gmv - fee);
  const visitors = patrons + trialPatrons;
  const conversion = visitors > 0 ? round4(patrons / visitors) : 0;
  const arppu = patrons > 0 ? round2(gmv / patrons) : 0;

  const { data: countryRows } = await admin
    .from('v_country_rankings')
    .select('country_code, total_usd, patrons, share, rank')
    .eq('season_no', seasonNo)
    .order('rank', { ascending: true });
  const countries = (countryRows ?? []).map((c: any) => ({
    code: String(c.country_code),
    amount: round2(Number(c.total_usd)),
    patrons: Number(c.patrons),
    share: Number(c.share),
  }));

  // ---- 신고 목록 + 대상/작성자 정보 결합
  const { data: reportRows } = await admin
    .from('reports')
    .select('id, target_type, target_id, reporter_id, reason, status, created_at')
    .order('created_at', { ascending: false })
    .limit(60);
  const reportsRaw = reportRows ?? [];
  const msgIds = reportsRaw.filter((r: any) => r.target_type === 'message').map((r: any) => r.target_id);
  const postIds = reportsRaw.filter((r: any) => r.target_type === 'post').map((r: any) => r.target_id);

  const msgMap: Record<string, any> = {};
  const postMap: Record<string, any> = {};
  if (msgIds.length) {
    const { data: msgs } = await admin
      .from('lounge_messages')
      .select('id, body, room_code, user_id')
      .in('id', msgIds);
    for (const m of msgs ?? []) msgMap[(m as any).id] = m;
  }
  if (postIds.length) {
    const { data: posts } = await admin
      .from('feed_posts')
      .select('id, body, user_id')
      .in('id', postIds);
    for (const p of posts ?? []) postMap[(p as any).id] = p;
  }

  const authorIds = new Set<string>();
  Object.values(msgMap).forEach((m: any) => authorIds.add(m.user_id));
  Object.values(postMap).forEach((p: any) => authorIds.add(p.user_id));
  const nickMap: Record<string, string> = {};
  if (authorIds.size) {
    const { data: profs } = await admin
      .from('profiles')
      .select('user_id, nickname')
      .in('user_id', [...authorIds]);
    for (const p of profs ?? []) nickMap[(p as any).user_id] = (p as any).nickname ?? 'Member';
  }

  const reports = reportsRaw.map((r: any) => {
    let room = 'global';
    let text = '';
    let nickname = 'Member';
    if (r.target_type === 'message') {
      const m = msgMap[r.target_id];
      if (m) {
        room = m.room_code === 'GLOBAL' ? 'global' : String(m.room_code).toLowerCase();
        text = m.body ?? '';
        nickname = nickMap[m.user_id] ?? 'Member';
      }
    } else {
      const p = postMap[r.target_id];
      room = 'feed';
      if (p) {
        text = p.body ? String(p.body).slice(0, 120) : '[photo]';
        nickname = nickMap[p.user_id] ?? 'Member';
      }
    }
    return {
      id: r.id,
      room,
      message_id: r.target_id,
      message_nickname: nickname,
      message_text: text,
      reason: r.reason,
      status: r.status === 'resolved' ? 'resolved' : 'open',
      ts: r.created_at,
    };
  });
  reports.sort((a: any, b: any) => {
    if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
    return String(b.ts).localeCompare(String(a.ts));
  });
  const openReports = reports.filter((r: any) => r.status === 'open').length;

  // ---- 차단된 닉네임 목록
  const { data: bannedRows } = await admin
    .from('profiles')
    .select('nickname')
    .eq('is_banned', true)
    .not('nickname', 'is', null);
  const banned = (bannedRows ?? []).map((b: any) => String(b.nickname));

  // ---- 대기자 명단
  const { data: waitRows, count: waitCount } = await admin
    .from('waitlist')
    .select('contact, country_code, note, created_at', { count: 'exact' })
    .order('created_at', { ascending: false })
    .limit(60);
  const waitlist = (waitRows ?? []).map((w: any) => ({
    ts: w.created_at,
    contact: w.contact,
    country: w.country_code ?? '',
    note: w.note ?? '',
    surface: 'crownrank-live',
  }));

  return {
    ok: true,
    season: seasonNo,
    week: Number(season?.week_no ?? 0),
    reset_at: season?.ends_at ?? null,
    gmv,
    boost_total: boostTotal,
    golden_count: goldenCount,
    golden_total: goldenTotal,
    golden_price: goldenPrice,
    trial_patrons: trialPatrons,
    trial_total: trialTotal,
    fee_rate: feeRate,
    fee,
    net,
    patrons,
    visitors,
    conversion,
    arppu,
    countries,
    reports,
    open_reports: openReports,
    banned,
    waitlist_count: Number(waitCount ?? waitlist.length),
    waitlist,
  };
}

Deno.serve(async (req: Request) => {
  const cors = corsHeaders(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405, cors);

  const authHeader = req.headers.get('Authorization') ?? '';
  const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!jwt) return json({ ok: false, error: 'admin_required' }, 403, cors);

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

  const anon = createClient(supabaseUrl, anonKey, { auth: { persistSession: false } });
  const { data: userData, error: authErr } = await anon.auth.getUser(jwt);
  const user = userData?.user;
  if (authErr || !user) return json({ ok: false, error: 'admin_required' }, 403, cors);

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  // 서버측 관리자 권한 검증
  const { data: profile } = await admin
    .from('profiles')
    .select('role, is_banned')
    .eq('user_id', user.id)
    .maybeSingle();
  if (!profile || profile.role !== 'admin' || profile.is_banned) {
    return json({ ok: false, error: 'admin_required' }, 403, cors);
  }

  let input: any;
  try {
    input = await req.json();
  } catch {
    return json({ ok: false, error: 'invalid_json' }, 400, cors);
  }
  const action = String(input?.action ?? 'stats');

  try {
    if (action === 'stats') {
      return json(await buildAdminStats(admin), 200, cors);
    }

    if (action === 'report') {
      // 프런트는 { report_id, op: 'delete' | 'dismiss' } 로 호출한다.
      const reportId = String(input.report_id ?? '');
      const op = String(input.op ?? '');
      return json(await handleReport(admin, reportId, op), 200, cors);
    }

    if (action === 'user') {
      // 프런트는 { nickname, op: 'ban' | 'unban' } 로 호출한다.
      return json(await handleUser(admin, String(input.nickname ?? ''), String(input.op ?? '')), 200, cors);
    }

    if (action === 'reset') {
      if (input.confirm !== true) return json({ ok: false, error: 'confirmation_required' }, 400, cors);
      const { data, error } = await admin.rpc('close_current_season');
      if (error) {
        console.error('close_current_season failed', error);
        return json({ ok: false, error: 'reset_failed' }, 500, cors);
      }
      const res: any = data ?? {};
      if (!res.ok) return json({ ok: false, error: res.error ?? 'reset_failed' }, 500, cors);
      const arch = res.archived ?? {};
      return json(
        {
          ok: true,
          archived: {
            season: arch.season,
            week: arch.week,
            week_label: arch.week_label,
            total_pool: arch.total_pool,
            winner_country: arch.winner_country,
            top10: arch.top10 ?? [],
          },
          new_season: res.new_season ?? null,
        },
        200,
        cors,
      );
    }

    return json({ ok: false, error: 'invalid_action' }, 400, cors);
  } catch (e) {
    console.error('admin-actions error', e);
    return json({ ok: false, error: 'internal_error' }, 500, cors);
  }
});

// ---------------------------------------------------------------------------
// 신고 처리 / 유저 차단·해제
// ---------------------------------------------------------------------------
async function handleReport(admin: AdminClient, reportId: string, op: string): Promise<Json> {
  if (!reportId) return { ok: false, error: 'report_id_required' };
  const { data: rep } = await admin
    .from('reports')
    .select('id, target_type, target_id, status')
    .eq('id', reportId)
    .maybeSingle();
  if (!rep) return { ok: false, error: 'report_not_found' };

  const nowIso = new Date().toISOString();
  if (op === 'delete') {
    if (rep.target_type === 'message') {
      await admin.from('lounge_messages').update({ is_deleted: true }).eq('id', rep.target_id);
    } else {
      await admin.from('feed_posts').update({ is_deleted: true }).eq('id', rep.target_id);
    }
    await admin
      .from('reports')
      .update({ status: 'resolved', resolved_at: nowIso })
      .eq('target_type', rep.target_type)
      .eq('target_id', rep.target_id)
      .eq('status', 'open');
  } else if (op === 'dismiss') {
    await admin.from('reports').update({ status: 'resolved', resolved_at: nowIso }).eq('id', reportId);
  } else {
    return { ok: false, error: 'invalid_op' };
  }
  return buildAdminStats(admin);
}

async function handleUser(admin: AdminClient, nickname: string, op: string): Promise<Json> {
  const nick = String(nickname ?? '').trim();
  if (!nick) return { ok: false, error: 'nickname_required' };
  if (op !== 'ban' && op !== 'unban') return { ok: false, error: 'invalid_op' };

  const { data: rows } = await admin.from('profiles').select('user_id').ilike('nickname', nick).limit(1);
  const target = rows && rows.length ? (rows[0] as any).user_id : null;
  if (!target) return { ok: false, error: 'user_not_found' };

  const { error } = await admin.from('profiles').update({ is_banned: op === 'ban' }).eq('user_id', target);
  if (error) return { ok: false, error: 'update_failed' };
  return buildAdminStats(admin);
}

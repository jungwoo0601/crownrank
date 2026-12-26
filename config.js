/* ==========================================================================
   CROWNRANK — 실서비스 설정 (config.js)

   · 기본값은 DEMO 모드입니다. 이 파일만 수정하면 실서비스(LIVE)로 전환됩니다.
   · 여기에는 "브라우저에 공개되어도 되는 값"만 넣습니다.
       - supabaseAnonKey  : Supabase anon / public key (공개용)
       - paddleClientToken: Paddle client-side token (공개용)
     절대 넣지 말 것: Supabase service_role key, Paddle API key, 웹훅 secret
   · mode가 'demo'이거나 supabaseUrl/supabaseAnonKey가 비어 있으면
     live-adapter.js는 아무 네트워크 요청도 하지 않고 기존 mock-api.js(DEMO)만 동작합니다.

   LIVE 전환 순서(자세한 내용: crownrank-backend/supabase/SETUP_CHECKLIST.md)
     1) supabaseUrl / supabaseAnonKey / paddleClientToken 입력
     2) paddlePriceMap 에 Paddle 카탈로그 price id(pri_...) 입력
     3) mode: 'live' 로 변경 → 배포
     4) 되돌리기: mode: 'demo' 로 변경 → 배포 (1분 내 DEMO 복귀)
   ========================================================================== */
window.CROWNRANK_CONFIG = {
  mode: 'demo',                // 'demo' (기본 · 외부 요청 0건) | 'live' (Supabase + Paddle 실서비스)
  supabaseUrl: '',             // 예: YOUR-PROJECT-REF.supabase.co (Project URL 전체)
  supabaseAnonKey: '',         // Supabase anon / public key (service_role 키 금지)
  paddleClientToken: '',       // Paddle client-side token (test_... 또는 live_...)
  paddleEnv: 'sandbox',        // 'sandbox' | 'production'
  realtime: false,             // (선택) true 면 Supabase Realtime 구독 시도 — 실패해도 5초 폴링이 계속 동작
  paddlePriceMap: {            // Paddle 카탈로그 price id (pri_...) · $1 가격은 미사용(무료 체험만 $1)
    '5': '',
    '10': '',
    '25': 'pri_01mar863nqy2wed5sm7gg5vcdj', // Paddle Live $25 one-time price (created 2026-12-26)
    '50': '',
    '100': '',
    '500': '',
    '1000': '',
    '5000': '',
    golden_message: { price_id: '', amount_usd: 5 }
  },
  contactEmail: 'tagigita12@gmail.com',
  legalLinks: {
    terms: './legal.html#terms',
    privacy: './legal.html#privacy',
    refund: './legal.html#refund'
  }
};

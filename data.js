/* =========================================================
   data.js — 게임에 쓰이는 "숫자와 문구"만 모아 둔 파일
   ---------------------------------------------------------
   - 계산하는 코드(app.js)와 숫자(data.js)를 나눠 두면,
     나중에 실제 상권 자료로 바꿀 때 이 파일만 고치면 돼요.
   - 불러오는 순서: data/stats-data.js → data.js → app.js (index.html 맨 아래 참고)
     상권 3곳은 stats-data.js의 실제 대전 데이터로 계산하기 때문에 순서가 중요해요.
   ========================================================= */

/* ---------- 1. 게임 기본 상수 ---------- */
const GAME = {
  WEEKS: 12,                // 버텨야 하는 기간(주)
  START_CASH: 3000000,      // 시작 운영 자금 300만 원

  ETC_FIXED: 200000,        // 기타 고정비(공과금 등), 매주
  WAGE: 450000,             // 아르바이트생 1명 주급
  MAX_STAFF: 3,             // 알바는 0~3명

  OWNER_CAPACITY: 350,      // 사장 혼자 일주일에 만들 수 있는 잔 수
  STAFF_CAPACITY: 250,      // 알바 1명이 늘려 주는 잔 수

  BASE_VAR_COST: 1500,      // 기본 원두일 때 한 잔 재료비(변동비)
  PREMIUM_EXTRA_COST: 500,  // 고급 원두를 쓰면 한 잔에 500원 더
  PREMIUM_DEMAND: 1.15,     // 고급 원두를 쓰면 손님 15% 증가

  PRICE_MIN: 3000,          // 가격 슬라이더 최소
  PRICE_MAX: 6500,          // 가격 슬라이더 최대
  PRICE_STEP: 500,          // 500원 단위
  PRICE_START: 4500,        // 처음 가격

  REF_PRICE: 4500,          // 수요 계산의 기준 가격 (이 가격일 때 기본 수요 그대로)
  ELASTICITY: 1.6,          // 가격탄력성 흉내 값 (app.js의 수요 계산 주석 참고)
  NOISE_MIN: 0.92,          // 매주 손님 수 랜덤 흔들림 최소
  NOISE_MAX: 1.08           // 매주 손님 수 랜덤 흔들림 최대
};

/* ---------- 2. 상권 3곳 (실제 대전 중구 데이터 기반) ----------
   어떤 동을 쓸지는 analysis/analyze.py 가 통계분석 결과로 골라서
   data/stats-data.js 의 gamePicks 에 적어 둬요. 이 파일은 그 동들의 실제 값으로 상권을 만들어요.
     crowded     : 유동인구 최상위인데 잔차가 + (유동인구에 비해 가게가 많은 "과밀" 동)
     opportunity : 유동인구는 중간인데 잔차가 − (가게가 적은 "기회의" 동)
     quiet       : 유동인구 하위권 동

   [기본 수요 공식]
     기본 수요 = 520 × (그 동의 업소 1곳당 유동인구 ÷ 세 동의 업소 1곳당 유동인구 평균), 반올림
     - 업소 1곳당 유동인구 = 2024년 일평균 유동인구 ÷ 휴게음식점 수
       → "가게 하나가 나눠 가질 수 있는 사람 수". 사람이 많아도 가게가 더 많으면 작아져요.
     - 세 동의 평균과 같은 동은 기본 수요 520잔이 되고, 평균의 2배인 동은 1,040잔이 돼요.

   [임대료] 실제 임대료 자료가 없어서 학습용 예시값을 써요.
     유동인구가 많은 동일수록 비싸게: 1위 900,000원 / 2위 600,000원 / 3위 450,000원

   season : 특정 주에만 수요를 곱하는 계절 보정 (지금은 없음)
            { from: 시작 주, to: 끝 주, mult: 곱할 값, label: 이름 } */
const DEMAND_BASE = 520;
const RENT_BY_FOOT_RANK = [900000, 600000, 450000];
const ROLE_INFO = {
  crowded:     { desc: "중구에서 손꼽히게 붐비지만, 그만큼 가게도 많아요", art: "market" },
  opportunity: { desc: "유동인구는 중간이지만 경쟁 가게가 적어요", art: "corner" },
  quiet:       { desc: "지나가는 사람은 적지만 임대료가 싸요", art: "houses" }
};

const LOCATIONS = (function () {
  const S = window.STATS_DATA;
  const rows = S.districts.jung.rows;
  const picks = S.gamePicks.map(function (p) {
    const row = rows.find(function (r) { return r.name === p.name; });
    return { pick: p, row: row, perStore: row.fp2024 / row.stores };
  });
  const avgPerStore = picks.reduce(function (s, p) { return s + p.perStore; }, 0) / picks.length;
  const byFoot = picks.slice().sort(function (a, b) { return b.row.fp2024 - a.row.fp2024; });

  return picks.map(function (p) {
    const info = ROLE_INFO[p.pick.role];
    return {
      id: "jung-" + p.row.name,
      name: "중구 " + p.row.name,
      dong: p.row.name,                     // 통계분석 결과(잔차)를 찾을 때 쓰는 이름
      role: p.pick.role,
      desc: info.desc,
      art: info.art,
      rent: RENT_BY_FOOT_RANK[byFoot.indexOf(p)],
      baseDemand: Math.round(DEMAND_BASE * (p.perStore / avgPerStore)),
      season: [],
      footTraffic: p.row.fp2024,            // 하루 평균 유동인구(2024)
      cafeCount: p.row.stores,              // 주변 휴게음식점 수
      perStore: Math.round(p.perStore),     // 업소 1곳당 유동인구
      source: "공공데이터포털 대전 중구 유동인구(2024)·휴게음식점 현황"
    };
  });
})();

/* ---------- 3. 랜덤 이벤트 ----------
   weight : 뽑힐 가능성(가중치). 숫자가 클수록 자주 나와요.
            전체 합 = 5 + 1.4 + 1 + 0.8 + 0.8 = 9  → "평범한 주"는 5/9 ≈ 56%
   type   : "once"   → 이번 주만 수요에 demand를 곱함
            "demand" → 다음 주부터 계속 수요에 demand를 곱함 (여러 번 나오면 누적)
            "cost"   → 다음 주부터 계속 잔당 변동비에 cost를 더함 (누적) */
const EVENTS = [
  { id: "normal",    weight: 5,   type: "once",   demand: 1,    text: "평범한 한 주였어요." },
  { id: "rain",      weight: 1.4, type: "once",   demand: 0.8,  text: "일주일 내내 비가 와서 손님이 줄었어요." },
  { id: "sns",       weight: 1,   type: "once",   demand: 1.25, text: "가게 사진이 SNS에 퍼져서 손님이 늘었어요!" },
  { id: "franchise", weight: 0.8, type: "demand", demand: 0.85, text: "근처에 대형 프랜차이즈 카페가 생겼어요. 이후 손님이 계속 줄어요." },
  { id: "bean",      weight: 0.8, type: "cost",   cost: 200,    text: "원두 도매가가 올랐어요. 잔당 변동비가 200원 늘어요." }
];

/* ---------- 4. 화면 문구 ---------- */
// 운영 회의의 지표 (?) 버튼을 눌렀을 때 펼쳐지는 설명
const METRIC_HELP = {
  fixed:  "팔든 안 팔든 매주 나가는 돈이에요. 임대료 + 공과금 + 알바 인건비.",
  vc:     "한 잔 팔 때마다 드는 재료비예요.",
  cm:     "한 잔 팔면 고정비를 갚는 데 쓸 수 있는 돈이에요.",
  cap:    "지금 인원으로 일주일에 만들 수 있는 최대 잔 수예요."
};

const TEXT = {
  coreMessage: "좋은 입지는 사람이 많이 지나가는 곳이 아니라, 고정비를 감당할 만큼 내 손님이 오는 곳이에요.",
  tip: "팁: 오른쪽 커피잔의 초록 점선이 본전이에요. 커피가 점선 위로 차올라야 이익이에요.",
  tipMobile: "팁: 커피잔의 초록 점선이 본전이에요. 커피가 점선 위로 차올라야 이익이에요.",
  warnCapacity: "지금 인원으로는 다 팔아도 본전을 넘을 수 없어요.",
  warnImpossible: "한 잔 팔 때마다 남는 돈이 0원 이하예요. 아무리 팔아도 본전을 넘을 수 없어요.",
  // 영수증 원인 진단 ({}는 app.js가 숫자로 바꿔 넣어요)
  diagFixed: "매출의 {ratio}%가 고정비로 나갔어요. 임대료나 인건비가 매출에 비해 너무 컸어요.",
  diagLost: "손님은 있었는데 일손이 부족해 {lost}잔을 못 팔았어요.",
  diagBelow: "{weeks}주 중 {below}주가 본전 아래였어요. 가격이나 원두를 바꿔 잔당 공헌이익을 늘려 보세요.",
  diagGood: "고정비와 판매량의 균형을 잘 맞췄어요. 본전선을 꾸준히 넘긴 게 생존 비결이에요."
};

// 원인 진단 기준값
const DIAG_RULES = {
  FIXED_RATIO: 45,   // 매출 대비 고정비가 45% 넘으면
  LOST: 300,         // 놓친 손님이 300명 넘으면
  BELOW_WEEKS: 6     // 본전 아래인 주가 6주 이상이면
};

/* ---------- 5. 통계 용어 도움말 ----------
   "직접 해 보는 통계분석" 카드의 (?) 버튼을 누르면 펼쳐지는 설명 */
const STATS_TERMS = {
  r: "피어슨 상관계수 r: 두 값이 함께 커지는(+) 또는 반대로 움직이는(−) 정도예요. −1~1 사이이고, 0에 가까우면 관계가 거의 없어요.",
  rho: "스피어만 ρ: 실제 숫자 대신 순위로 계산한 상관계수예요. 아주 큰 값 한두 개에 덜 흔들려요.",
  p: "p값: 실제로는 아무 관계가 없는데 우연히 이런 결과가 나올 확률이에요. 0.05보다 작으면 우연으로 보기 어렵다고 판단해요.",
  r2: "R²(결정계수): 업소 수가 동마다 다른 이유 중 몇 %를 유동인구로 설명할 수 있는지예요. 0.5면 절반을 설명해요.",
  t: "t값: 두 집단의 평균 차이가 값이 흩어진 정도에 비해 얼마나 큰지예요. 0에서 멀수록 차이가 뚜렷해요.",
  df: "자유도: 표본 크기로 정해지는 값으로 p값을 계산할 때 써요. Welch 방식은 두 집단의 흩어짐이 달라도 되게 소수 자유도를 써요.",
  d: "Cohen's d: 두 평균의 차이를 표준편차 단위로 나타낸 효과 크기예요. 0.2 작음, 0.5 중간, 0.8 이상 큼.",
  U: "맨-휘트니 U: 두 집단 값을 한 줄로 세워 순위로 비교하는 검정이에요. 표본이 작거나 값이 치우쳐도 쓸 수 있어요.",
  resid: "잔차: 실제 업소 수 − 유동인구로 예상한 업소 수예요. +면 예상보다 가게가 많은(과밀) 동, −면 적은(기회의) 동이에요.",
  z: "z점수: (그 동의 유동인구 − 구 평균) ÷ 구 표준편차예요. 0이면 구 평균, +1이면 평균보다 표준편차 1개만큼 더 붐벼요."
};

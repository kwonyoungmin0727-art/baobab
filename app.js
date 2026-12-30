/* =========================================================
   app.js — 게임 계산, 화면 그리기, 페이지 전환
   ---------------------------------------------------------
   읽는 순서 추천
   1) 작은 도구들 (금액 표시, 저장, 시드 난수)
   2) 핵심 계산: calc() → 손익분기점,  simulateWeek() → 수요·이익
   3) 커피잔 그림: cupSVG()
   4) 화면 그리기: 상권 선택 → 운영 화면 → 영수증
   5) 홈 미리보기, 탐구 페이지(통계 결과·계산기)
   6) 페이지 전환(해시 라우팅)과 시작
   ========================================================= */
"use strict";

/* =========================================================
   1. 작은 도구들
   ========================================================= */

// 숫자에 쉼표 찍기: 1234567 → "1,234,567"  (음수는 "−" 기호)
function num(n) {
  const r = Math.round(n);
  return (r < 0 ? "−" : "") + Math.abs(r).toLocaleString("ko-KR");
}
// 금액 표시: 1234567 → "1,234,567원",  -5000 → "−5,000원"
function won(n) {
  return num(n) + "원";
}

// 상권 id로 상권 객체 찾기
function findLoc(id) {
  return LOCATIONS.find(function (l) { return l.id === id; }) || null;
}

// 움직임 줄이기 설정을 켠 사용자인지
function reducedMotion() {
  return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/* ---------- 저장소 (localStorage) ----------
   시크릿 모드나 일부 환경에서는 localStorage를 쓰면 에러가 나요.
   그래서 모든 읽기·쓰기를 try/catch로 감싸서, 저장이 안 돼도 게임은 계속 돌아가게 했어요. */
const SAVE_KEY = "bonjeon.game.v1";   // 진행 중인 게임
const BEST_KEY = "bonjeon.best.v1";   // 상권별 최고 기록

const store = {
  get: function (key) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  },
  set: function (key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
      /* 저장할 수 없는 환경이면 조용히 넘어가요 */
    }
  }
};

/* ---------- 시드 난수 ----------
   주소 뒤에 ?seed=123 을 붙이면 매번 같은 "랜덤" 결과가 나와요. (발표 시연 연습용)
   - mulberry32: 숫자 하나(시드)를 넣으면 정해진 순서로 0~1 사이 수를 만들어 주는 간단한 함수
   - hashStr: "123|dunsan|3" 같은 글자를 숫자 시드로 바꿔 주는 함수
   주마다 "시드|상권|주차"로 새 난수를 만들기 때문에, 새로고침해도 같은 주는 같은 결과가 나와요. */
const SEED = (function () {
  try {
    return new URLSearchParams(window.location.search).get("seed");
  } catch (e) {
    return null;
  }
})();

function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// 이번 주에 쓸 난수 함수 (시드가 없으면 보통의 Math.random)
function weekRng(locId, week) {
  if (SEED === null) return Math.random;
  return mulberry32(hashStr(SEED + "|" + locId + "|" + week));
}

/* =========================================================
   2. 게임 상태
   ========================================================= */
function newGame(locId) {
  return {
    loc: locId,              // 선택한 상권 id (null이면 상권 선택 화면)
    pending: null,           // 카드를 눌렀지만 아직 [시작하기] 전인 상권
    week: 1,                 // 이번에 문을 열 주차
    cash: GAME.START_CASH,   // 통장 잔고
    price: GAME.PRICE_START,
    premium: false,          // 고급 원두 사용 여부
    staff: 1,                // 알바 수
    beanUp: 0,               // 원두값 인상 누적분 (잔당 +원)
    permDemand: 1,           // 프랜차이즈 등 계속 남는 수요 효과 (곱해서 누적)
    history: [],             // 주별 결과 기록
    ended: false,            // 게임이 끝났는지
    bankrupt: false,         // 폐업했는지
    recorded: false          // 최고 기록을 이미 저장했는지
  };
}

// 저장된 게임 불러오기 (모양이 이상하면 새로 시작)
function loadGame() {
  const s = store.get(SAVE_KEY);
  if (!s || typeof s !== "object" || !Array.isArray(s.history)) return newGame(null);
  const base = newGame(null);
  const g = Object.assign(base, s);
  if (g.loc !== null && !findLoc(g.loc)) return newGame(null);
  if (g.pending !== null && !findLoc(g.pending)) g.pending = null;
  return g;
}

let state = loadGame();
function save() { store.set(SAVE_KEY, state); }

/* =========================================================
   3. 핵심 계산
   ========================================================= */

/* calc(): 이번 주 설정(가격·원두·알바)으로 비용 구조와 손익분기점을 계산
   ------------------------------------------------------------
   잔당 변동비  = 1,500 + (고급 원두면 500) + 원두값 인상 누적분
   주간 고정비  = 임대료 + 기타 고정비 200,000 + 알바 수 × 450,000
   잔당 공헌이익 = 가격 − 잔당 변동비
                 → 한 잔 팔 때 "고정비를 갚는 데" 쓸 수 있는 돈
   손익분기 판매량(본전) = 올림( 주간 고정비 ÷ 잔당 공헌이익 )
                 → 고정비를 전부 갚으려면 최소 몇 잔을 팔아야 하는지
                 예) 1,550,000 ÷ 3,000 = 516.7 → 517잔 (516잔이면 조금 모자라서 올림)
                 공헌이익이 0 이하면 아무리 팔아도 못 갚으니 "불가"(null)
   최대 판매량  = 350 + 알바 수 × 250 */
function calc(o) {
  const loc = findLoc(o.loc);
  const vc = GAME.BASE_VAR_COST + (o.premium ? GAME.PREMIUM_EXTRA_COST : 0) + (o.beanUp || 0);
  const fixed = loc.rent + GAME.ETC_FIXED + o.staff * GAME.WAGE;
  const cm = o.price - vc;
  const be = cm > 0 ? Math.ceil(fixed / cm) : null;
  const cap = GAME.OWNER_CAPACITY + o.staff * GAME.STAFF_CAPACITY;
  return { vc: vc, fixed: fixed, cm: cm, be: be, cap: cap };
}

// 계절 보정: 해당 주에 맞는 보정값이 있으면 그 값, 없으면 1
function seasonMult(loc, week) {
  for (let i = 0; i < loc.season.length; i++) {
    const s = loc.season[i];
    if (week >= s.from && week <= s.to) return s.mult;
  }
  return 1;
}

// 가중치에 따라 이벤트 하나 뽑기
// (예: 가중치 합이 9이면 0~9 사이 수를 뽑고, 그 수가 어느 구간에 떨어지는지 확인)
function pickEvent(rng) {
  const total = EVENTS.reduce(function (sum, e) { return sum + e.weight; }, 0);
  let r = rng() * total;
  for (let i = 0; i < EVENTS.length; i++) {
    r -= EVENTS[i].weight;
    if (r < 0) return EVENTS[i];
  }
  return EVENTS[0];
}

/* simulateWeek(): [문 열기]를 누르면 한 주를 진행
   ------------------------------------------------------------
   수요(찾아온 손님 수) =
       기본 수요
     × (4500 ÷ 가격)^1.6     ← 가격이 오르면 손님이 줄어드는 정도, 즉 가격탄력성을 흉내 낸 것
                               (가격 4,500원이면 1, 5,500원이면 약 0.73, 3,500원이면 약 1.49)
     × (고급 원두면 1.15)
     × 누적 영구효과          ← 프랜차이즈가 생길 때마다 ×0.85
     × 이번 주 이벤트          ← 비 ×0.8, SNS ×1.25 등 이번 주만
     × 계절 보정              ← 대학가 시험 기간 ×1.2, 방학 ×0.65
     × 랜덤(0.92~1.08)        ← 매주 조금씩 다른 손님 수

   판매량   = min(반올림(수요), 최대 판매량)   ← 만들 수 있는 양보다 더 팔 수는 없음
   놓친 손님 = 반올림(수요) − 판매량          ← 일손 부족으로 돌려보낸 손님
   매출     = 판매량 × 가격
   이익     = 매출 − 판매량 × 잔당 변동비 − 주간 고정비
            = 판매량 × 잔당 공헌이익 − 주간 고정비
              → 그래서 판매량이 본전(고정비 ÷ 공헌이익)보다 많아야 이익이 + 가 돼요.
   현금    += 이익.  현금이 0보다 작아지면 즉시 폐업. */
function simulateWeek() {
  const loc = findLoc(state.loc);
  const week = state.week;
  const rng = weekRng(state.loc, week);
  const ev = pickEvent(rng);
  const noise = GAME.NOISE_MIN + rng() * (GAME.NOISE_MAX - GAME.NOISE_MIN);
  const c = calc(state);

  const priceEffect = Math.pow(GAME.REF_PRICE / state.price, GAME.ELASTICITY);
  const beanEffect = state.premium ? GAME.PREMIUM_DEMAND : 1;
  const eventEffect = ev.type === "once" ? ev.demand : 1;

  const demand = loc.baseDemand * priceEffect * beanEffect * state.permDemand
    * eventEffect * seasonMult(loc, week) * noise;

  const want = Math.round(demand);
  const sold = Math.min(want, c.cap);
  const lost = Math.max(0, want - sold);
  const revenue = sold * state.price;
  const varCost = sold * c.vc;
  const profit = revenue - varCost - c.fixed;

  state.cash += profit;
  state.history.push({
    week: week, sold: sold, lost: lost, revenue: revenue, fixed: c.fixed,
    profit: profit, be: c.be, price: state.price, eventId: ev.id
  });

  // 계속 남는 효과는 "다음 주부터" 반영해요.
  // (이번 주 운영 회의에서 본 숫자와 실제 결과가 어긋나지 않게 하려고)
  if (ev.type === "demand") state.permDemand *= ev.demand;
  if (ev.type === "cost") state.beanUp += ev.cost;

  if (state.cash < 0) {
    state.ended = true;
    state.bankrupt = true;
  } else if (week >= GAME.WEEKS) {
    state.ended = true;
  } else {
    state.week = week + 1;
  }
  save();
}

/* STATS-BEGIN ===============================================
   3-1. 통계 함수 (외부 라이브러리 없이 직접 구현)
   ---------------------------------------------------------
   이 표시(STATS-BEGIN ~ STATS-END) 사이의 코드는 analysis/verify.mjs 가 잘라 내서
   Python(scipy) 결과와 소수 셋째 자리까지 같은지 확인해요.
   그래서 여기서는 화면(document)을 건드리면 안 돼요.
   ========================================================= */
const Stats = {
  sum: function (a) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i];
    return s;
  },
  mean: function (a) { return Stats.sum(a) / a.length; },

  // 표본표준편차: 편차(값 − 평균)를 제곱해 더한 뒤 (n − 1)로 나누고 제곱근.
  // n이 아니라 n − 1로 나누는 이유: 표본은 모집단보다 덜 흩어져 보이는 경향을 보정하려고
  sd: function (a) {
    const m = Stats.mean(a);
    let s = 0;
    for (let i = 0; i < a.length; i++) s += (a[i] - m) * (a[i] - m);
    return Math.sqrt(s / (a.length - 1));
  },
  median: function (a) {
    const s = a.slice().sort(function (x, y) { return x - y; });
    const h = Math.floor(s.length / 2);
    return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
  },
  // z점수 = (값 − 평균) ÷ 표준편차  → 평균에서 표준편차 몇 개만큼 떨어져 있는지
  zscore: function (a) {
    const m = Stats.mean(a), s = Stats.sd(a);
    return a.map(function (v) { return (v - m) / s; });
  },
  // 순위: 작은 값이 1위. 동점이면 평균순위 (예: 2·3위가 같으면 둘 다 2.5위)
  rank: function (a) {
    const idx = a.map(function (v, i) { return i; }).sort(function (i, j) { return a[i] - a[j]; });
    const r = new Array(a.length);
    let i = 0;
    while (i < idx.length) {
      let j = i;
      while (j + 1 < idx.length && a[idx[j + 1]] === a[idx[i]]) j++;
      const avg = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) r[idx[k]] = avg;
      i = j + 1;
    }
    return r;
  },
  // n개 중 k개를 고르는 조합의 수 nCk
  comb: function (n, k) {
    let c = 1;
    for (let i = 1; i <= k; i++) c = (c * (n - k + i)) / i;
    return Math.round(c);
  },

  /* ---- 확률분포 계산 ----
     t분포의 꼬리 확률(p값)은 "정규화된 불완전 베타함수" I_x(a, b)로 바꿔 계산할 수 있어요.
       양측 p값 = I_x(df/2, 1/2),  x = df ÷ (df + t²)
     I_x(a, b)는 0~x 구간에서 베타분포 곡선 아래 넓이(0~1)예요.
     직접 적분하기 어려워서 "연분수"(분수 안에 분수가 계속 들어가는 식)를
     충분히 정확해질 때까지 계산하는 방법을 써요. (Numerical Recipes의 betacf 방식) */

  // 감마함수의 로그 ln Γ(z): 계승(n!)을 실수로 넓힌 함수. Lanczos 근사식으로 계산
  lnGamma: function (z) {
    const g = 7;
    const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
      -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
    if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - Stats.lnGamma(1 - z);
    z -= 1;
    let x = c[0];
    for (let i = 1; i < g + 2; i++) x += c[i] / (z + i);
    const t = z + g + 0.5;
    return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
  },
  // 연분수 계산 부분
  betacf: function (a, b, x) {
    const MAXIT = 300, EPS = 3e-16, FPMIN = 1e-300;
    const qab = a + b, qap = a + 1, qam = a - 1;
    let c = 1, d = 1 - (qab * x) / qap;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= MAXIT; m++) {
      const m2 = 2 * m;
      let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
      d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
      c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d; h *= d * c;
      aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
      d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
      c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < EPS) break;
    }
    return h;
  },
  // 정규화된 불완전 베타함수 I_x(a, b)
  betaInc: function (x, a, b) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const bt = Math.exp(Stats.lnGamma(a + b) - Stats.lnGamma(a) - Stats.lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
    // 연분수는 x가 작을 때 빨리 정확해져서, x가 크면 I_x(a,b) = 1 − I_(1−x)(b,a) 로 뒤집어 계산
    if (x < (a + 1) / (a + b + 2)) return (bt * Stats.betacf(a, b, x)) / a;
    return 1 - (bt * Stats.betacf(b, a, 1 - x)) / b;
  },
  // t분포 양측 p값: |t|보다 더 극단적인 값이 나올 확률
  tTwoSidedP: function (t, df) {
    return Stats.betaInc(df / (df + t * t), df / 2, 0.5);
  },
  // 표준정규분포 오른쪽 꼬리 확률 P(Z > z) (맨-휘트니 정규근사용, 오차 1.2×10⁻⁷ 이하)
  normSf: function (z) {
    const x = z / Math.SQRT2, a = Math.abs(x), t = 1 / (1 + 0.5 * a);
    const r = t * Math.exp(-a * a - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 +
      t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
    return 0.5 * (x >= 0 ? r : 2 - r);
  },

  /* ---- 상관 ----
     피어슨 r = Σ(x−x̄)(y−ȳ) ÷ √( Σ(x−x̄)² × Σ(y−ȳ)² )
     검정: "실제로는 r = 0"이라고 가정하면 t = r√(n−2) ÷ √(1−r²) 가 자유도 n−2인 t분포를 따라요. */
  pearson: function (x, y) {
    const n = x.length, mx = Stats.mean(x), my = Stats.mean(y);
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < n; i++) {
      sxy += (x[i] - mx) * (y[i] - my);
      sxx += (x[i] - mx) * (x[i] - mx);
      syy += (y[i] - my) * (y[i] - my);
    }
    const r = sxy / Math.sqrt(sxx * syy);
    const df = n - 2;
    const t = (r * Math.sqrt(df)) / Math.sqrt(1 - r * r);
    const p = Math.abs(r) >= 1 ? 0 : Stats.tTwoSidedP(t, df);
    return { r: r, t: t, p: p, n: n };
  },
  // 스피어만 ρ: 값을 순위로 바꾼 뒤 피어슨 r을 계산 (p값도 같은 t 근사, scipy와 같은 방식)
  spearman: function (x, y) {
    const res = Stats.pearson(Stats.rank(x), Stats.rank(y));
    return { rho: res.r, p: res.p, n: res.n };
  },

  /* ---- 단순 선형회귀 y = a + b·x (최소제곱법) ----
     기울기 b = Σ(x−x̄)(y−ȳ) ÷ Σ(x−x̄)²,  절편 a = ȳ − b·x̄
     예상값 ŷ = a + b·x,  잔차 = y − ŷ (실제 − 예상)
     R² = 1 − Σ잔차² ÷ Σ(y−ȳ)²  → y가 다른 이유 중 x로 설명되는 비율 */
  linreg: function (x, y) {
    const n = x.length, mx = Stats.mean(x), my = Stats.mean(y);
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < n; i++) {
      sxy += (x[i] - mx) * (y[i] - my);
      sxx += (x[i] - mx) * (x[i] - mx);
      syy += (y[i] - my) * (y[i] - my);
    }
    const slope = sxy / sxx, intercept = my - slope * mx;
    const pred = x.map(function (v) { return intercept + slope * v; });
    const resid = y.map(function (v, i) { return v - pred[i]; });
    const ssr = Stats.sum(resid.map(function (e) { return e * e; }));
    return { slope: slope, intercept: intercept, r2: 1 - ssr / syy, pred: pred, resid: resid };
  },

  /* ---- Welch t검정 (두 집단의 분산이 달라도 되는 독립표본 t검정) ----
     t = (평균a − 평균b) ÷ √(sa²/na + sb²/nb)
     자유도(Welch–Satterthwaite) = (sa²/na + sb²/nb)² ÷ [ (sa²/na)²/(na−1) + (sb²/nb)²/(nb−1) ]
     Cohen's d = (평균a − 평균b) ÷ 합동표준편차 (효과 크기) */
  welchT: function (a, b) {
    const na = a.length, nb = b.length;
    const ma = Stats.mean(a), mb = Stats.mean(b);
    const va = Math.pow(Stats.sd(a), 2), vb = Math.pow(Stats.sd(b), 2);
    const qa = va / na, qb = vb / nb;
    const t = (ma - mb) / Math.sqrt(qa + qb);
    const df = Math.pow(qa + qb, 2) / (qa * qa / (na - 1) + qb * qb / (nb - 1));
    const pooled = Math.sqrt(((na - 1) * va + (nb - 1) * vb) / (na + nb - 2));
    return { t: t, df: df, p: Stats.tTwoSidedP(t, df), d: (ma - mb) / pooled };
  },

  /* ---- 맨-휘트니 U검정 ----
     두 집단을 합쳐 순위를 매기고, U = (a 집단 순위 합) − na(na+1)/2.
     정확 순열검정: "a 집단이 될 수 있는 모든 조합"(nCna 가지)의 U를 전부 계산해서
     실제 U 이하인 경우와 이상인 경우 중 적은 쪽 비율 × 2 = 양측 p값.
     조합이 10만 개를 넘으면 너무 오래 걸려서 정규근사(동점·연속성 보정)로 바꿔요. */
  mannWhitney: function (a, b) {
    const n1 = a.length, n2 = b.length, n = n1 + n2;
    const r = Stats.rank(a.concat(b));
    let r1 = 0;
    for (let i = 0; i < n1; i++) r1 += r[i];
    const base = (n1 * (n1 + 1)) / 2;
    const U = r1 - base;
    const total = Stats.comb(n, n1);
    if (total <= 100000) {
      let le = 0, ge = 0;
      const eps = 1e-9;
      (function pick(start, left, s) {
        if (left === 0) {
          const u = s - base;
          if (u <= U + eps) le++;
          if (u >= U - eps) ge++;
          return;
        }
        for (let i = start; i <= n - left; i++) pick(i + 1, left - 1, s + r[i]);
      })(0, n1, 0);
      return { U: U, p: Math.min(1, (2 * Math.min(le, ge)) / total), exact: true };
    }
    // 정규근사: 동점이 있으면 분산을 조금 줄이고, 연속성 보정 0.5를 빼요
    const counts = {};
    r.forEach(function (v) { counts[v] = (counts[v] || 0) + 1; });
    let tie = 0;
    Object.keys(counts).forEach(function (k) { const c = counts[k]; tie += c * c * c - c; });
    const s = Math.sqrt(((n1 * n2) / 12) * (n + 1 - tie / (n * (n - 1))));
    const z = (Math.max(U, n1 * n2 - U) - (n1 * n2) / 2 - 0.5) / s;
    return { U: U, p: Math.min(1, 2 * Stats.normSf(z)), exact: false };
  }
};

/* 분석 1~3을 한 번에 계산 (analysis/analyze.py 의 analyze_district 와 같은 규칙)
   opts.year    : 2024 또는 2023
   opts.log     : true면 유동인구·업소 수를 log10으로 바꿔 상관·회귀 계산
   opts.exclude : 빼고 계산할 동 이름 목록
   opts.split   : "median"(위 절반 vs 아래 절반) 또는 "tertile"(위 3분의 1 vs 아래 3분의 1) */
function analyzeDistrict(rows, opts) {
  const key = "fp" + opts.year;
  const ex = opts.exclude || [];
  const d = rows.filter(function (r) { return ex.indexOf(r.name) === -1 && typeof r[key] === "number"; });
  const n = d.length;
  if (n < 5) return { n: n, tooFew: true };

  const names = d.map(function (r) { return r.name; });
  const fp = d.map(function (r) { return r[key]; });
  const st = d.map(function (r) { return r.stores; });
  const x = opts.log ? fp.map(Math.log10) : fp;
  const y = opts.log ? st.map(Math.log10) : st;

  // 분석 1: 상관·회귀
  const pr = Stats.pearson(x, y), sr = Stats.spearman(x, y), lr = Stats.linreg(x, y);
  // 분석 2: 잔차 순위 (1 = 가장 과밀) vs 유동인구 순위 (1 = 가장 붐빔)
  const fpRank = Stats.rank(fp.map(function (v) { return -v; }));
  const resRank = Stats.rank(lr.resid.map(function (v) { return -v; }));
  // 분석 3: 업소 1곳당 유동인구 = 유동인구 ÷ 업소 수 (로그 변환과 상관없이 원래 값)
  const perStore = fp.map(function (v, i) { return v / st[i]; });
  const order = names.map(function (nm, i) { return i; }).sort(function (i, j) {
    return fp[j] - fp[i] || (names[i] < names[j] ? -1 : names[i] > names[j] ? 1 : 0);
  });
  const k = opts.split === "tertile" ? Math.floor(n / 3) : Math.floor(n / 2);
  const hiIdx = order.slice(0, k), loIdx = order.slice(n - k);
  let ttest = null;
  if (k >= 2) {
    const hi = hiIdx.map(function (i) { return perStore[i]; });
    const lo = loIdx.map(function (i) { return perStore[i]; });
    const w = Stats.welchT(hi, lo), mw = Stats.mannWhitney(hi, lo);
    ttest = {
      high: hiIdx.map(function (i) { return names[i]; }), low: loIdx.map(function (i) { return names[i]; }),
      meanHigh: Stats.mean(hi), sdHigh: Stats.sd(hi), meanLow: Stats.mean(lo), sdLow: Stats.sd(lo),
      t: w.t, df: w.df, p: w.p, d: w.d, U: mw.U, pU: mw.p, exact: mw.exact
    };
  }

  return {
    n: n,
    pearson: { r: pr.r, p: pr.p },
    spearman: { rho: sr.rho, p: sr.p },
    linreg: { slope: lr.slope, intercept: lr.intercept, r2: lr.r2 },
    rows: d.map(function (r, i) {
      return {
        name: names[i], fp: fp[i], stores: st[i], perStore: perStore[i], x: x[i], y: y[i],
        pred: lr.pred[i], resid: lr.resid[i], fpRank: fpRank[i], residRank: resRank[i]
      };
    }),
    ttest: ttest
  };
}
/* STATS-END */

/* =========================================================
   4. 커피잔 게이지 (SVG)
   ---------------------------------------------------------
   o.sold  : 지난주 판매량 (첫 주 전이면 null → 빈 컵)
   o.be    : 본전 잔 수 (null이면 "불가")
   o.cap   : 최대 판매량
   o.profit: 지난주 이익 (색 결정)
   o.id    : 화면에 컵이 여러 개일 때 겹치지 않게 붙이는 이름
   ========================================================= */
function cupSVG(o) {
  const id = o.id || "cup";
  const TOP = 92, BOT = 238;   // 컵 안쪽 맨 위·맨 아래 높이
  const sold = o.sold === null || o.sold === undefined ? 0 : o.sold;

  // 눈금 최대값 = max(최대 판매량, 본전, 판매량) × 1.3  → 컵이 항상 꽉 차지는 않게
  const max = Math.max(o.cap, o.be || 0, sold) * 1.3;
  // 잔 수 → 컵 안의 높이(y). 0잔이면 바닥, max잔이면 맨 위
  const yOf = function (v) { return BOT - (Math.min(v, max) / max) * (BOT - TOP); };

  const inner = "M62 92 L78 228 Q80 240 92 240 L168 240 Q180 240 182 228 L198 92 Z";
  let liquid = "";
  if (o.sold !== null && o.sold !== undefined && sold > 0) {
    const ly = yOf(sold);
    const cls = o.profit >= 0 ? "liq-pos" : "liq-neg";
    liquid =
      '<g clip-path="url(#' + id + '-clip)">' +
      '<rect class="liq ' + cls + '" x="40" y="' + ly + '" width="200" height="' + (250 - ly) + '"/>' +
      '<rect class="crema" x="40" y="' + ly + '" width="200" height="5"/>' +
      "</g>";
  }

  let beMark = "";
  if (o.be !== null && o.be !== undefined) {
    const by = yOf(o.be);
    const label = "본전 " + num(o.be) + "잔";
    beMark =
      '<line class="be-line" x1="44" y1="' + by + '" x2="216" y2="' + by + '"/>' +
      '<rect class="be-tag" x="72" y="' + (by - 15) + '" width="116" height="30" rx="7"/>' +
      '<text class="be-text" x="130" y="' + (by + 6) + '" text-anchor="middle">' + label + "</text>";
  } else {
    beMark =
      '<rect class="be-tag be-tag-bad" x="72" y="150" width="116" height="30" rx="7"/>' +
      '<text class="be-text be-text-bad" x="130" y="171" text-anchor="middle">본전 불가</text>';
  }

  const aria = (o.sold === null || o.sold === undefined ? "아직 판매 전" : "지난주 판매 " + num(sold) + "잔") +
    ", " + (o.be === null ? "본전 불가" : "본전 " + num(o.be) + "잔");

  return (
    '<svg class="cup" viewBox="0 0 260 280" role="img" aria-label="커피잔 게이지: ' + aria + '">' +
    '<defs><clipPath id="' + id + '-clip"><path d="' + inner + '"/></clipPath></defs>' +
    // 김 3줄
    '<g class="steam">' +
    '<path class="s1" d="M104 78 q-8 -10 0 -20 q8 -10 0 -20"/>' +
    '<path class="s2" d="M130 74 q-8 -10 0 -20 q8 -10 0 -20 q-8 -10 0 -18"/>' +
    '<path class="s3" d="M156 78 q-8 -10 0 -20 q8 -10 0 -20"/>' +
    "</g>" +
    liquid +
    // 컵 몸통, 손잡이, 받침
    '<path class="cup-line" d="M56 92 H204 M62 92 L78 228 Q80 240 92 240 L168 240 Q180 240 182 228 L198 92"/>' +
    '<path class="cup-line" d="M195 116 C238 114 238 184 184 190"/>' +
    '<path class="cup-line" d="M28 252 Q130 268 232 252 M70 266 H190"/>' +
    beMark +
    "</svg>"
  );
}

/* =========================================================
   5. 상권 그림 (선 위주의 단순한 SVG)
   ========================================================= */
const ART = {
  // 과밀 동: 가게가 다닥다닥 붙은 상가와 시장 간판
  market:
    '<path d="M14 110 H186"/>' +
    '<path d="M24 110 V62 H86 V110 M96 110 V56 H176 V110"/>' +
    '<path d="M24 62 L32 70 L40 62 L48 70 L56 62 L64 70 L72 62 L80 70 L86 64 M96 56 L104 64 L112 56 L120 64 L128 56 L136 64 L144 56 L152 64 L160 56 L168 64 L176 56"/>' +
    '<rect x="64" y="20" width="72" height="22" rx="3"/><path d="M80 42 V56 M120 42 V56 M78 31 H122"/>' +
    '<path d="M40 110 V84 H60 V110 M116 110 V82 H156 V96 H116"/>',
  // 기회의 동: 주택 옆 모퉁이에 경쟁 없이 서 있는 카페 하나
  corner:
    '<path d="M14 110 H186"/>' +
    '<path d="M26 110 V70 L52 50 L78 70 V110 M42 110 V90 H58 V110"/>' +
    '<path d="M98 110 V56 H170 V110 M94 56 H174 L168 70 H100 Z"/>' +
    '<path d="M108 110 V84 H128 V110 M140 82 H162 V98 H140 Z"/>' +
    '<path d="M124 22 H144 V32 A10 10 0 0 1 124 32 Z M144 25 H148 A4 4 0 0 1 148 33 H144"/>',
  // 한산한 동: 낮은 주택가
  houses:
    '<path d="M14 110 H186"/>' +
    '<path d="M24 110 V74 L48 56 L72 74 V110 M84 110 V66 L112 46 L140 66 V110 M150 110 V80 L166 68 L182 80 V110"/>' +
    '<path d="M38 84 H56 V96 H38 Z M104 110 V90 H120 V110 M92 74 H100 M124 74 H132 M160 88 H172"/>'
};
function artSVG(kind) {
  return '<svg class="art" viewBox="0 0 200 120" aria-hidden="true">' + ART[kind] + "</svg>";
}

// 상권 카드에 실제 데이터 줄 + 분석 2(잔차) 결과 한 줄
function locDataLine(loc) {
  const parts = [];
  if (typeof loc.footTraffic === "number") parts.push("하루 평균 유동인구 " + num(loc.footTraffic) + "명");
  if (typeof loc.cafeCount === "number") parts.push("주변 휴게음식점 " + num(loc.cafeCount) + "곳");
  if (typeof loc.perStore === "number") parts.push("업소 1곳당 " + num(loc.perStore) + "명");
  if (!parts.length) return "";
  // 기본 옵션(2024년, 원래 값)의 회귀 잔차로 과밀/기회 판단
  let verdict = "";
  const base = analyzeDistrict(window.STATS_DATA.districts.jung.rows, LAB_DEFAULT);
  const row = base.rows && base.rows.find(function (r) { return r.name === loc.dong; });
  if (row) {
    verdict = '<span class="loc-verdict ' + (row.resid > 0 ? "neg" : "pos") + '">통계분석 결과: ' +
      (row.resid > 0 ? "유동인구에 비해 경쟁이 과밀한 동이에요" : "유동인구에 비해 가게가 적은 기회의 동이에요") + "</span>";
  }
  return '<p class="loc-data">' + parts.join(" · ") +
    '<span class="loc-src">임대료는 학습용 예시값 · 출처: ' + loc.source + "</span></p>" + verdict;
}

/* =========================================================
   6. #play 화면 그리기
   ========================================================= */
const playRoot = document.getElementById("play-root");
let resetArmed = false;   // [동네부터 다시 고르기] 두 번 눌러 확인

function renderPlay() {
  resetArmed = false;
  if (!state.loc) renderSelect();
  else if (state.ended) renderReceipt();
  else renderGame();
}

/* ---------- (1) 상권 선택 ---------- */
function renderSelect() {
  const narrow = window.matchMedia && window.matchMedia("(max-width: 899px)").matches;
  let cards = "";
  LOCATIONS.forEach(function (loc) {
    const on = state.pending === loc.id;
    cards +=
      '<button type="button" class="card loc-card' + (on ? " is-on" : "") + '" data-act="pick" data-id="' + loc.id + '" aria-pressed="' + on + '">' +
      artSVG(loc.art) +
      '<span class="loc-name">' + loc.name + "</span>" +
      '<span class="loc-desc">' + loc.desc + "</span>" +
      locDataLine(loc) +
      '<span class="badge">주 임대료 ' + won(loc.rent) + "</span>" +
      "</button>";
  });

  let tip = "";
  if (state.pending) {
    tip =
      '<div class="tip-box" id="tip-box">' +
      '<p><strong>' + findLoc(state.pending).name + "</strong>에서 시작해요.<br>" + (narrow ? TEXT.tipMobile : TEXT.tip) + "</p>" +
      '<button type="button" class="btn btn-primary" data-act="start">시작하기</button>' +
      "</div>";
  }

  playRoot.innerHTML =
    '<div class="play-head">' +
    '<h1 class="section-title">어디에 카페를 열까요?</h1>' +
    '<p class="lead">운영 자금 300만 원으로 시작해 12주를 버티면 성공이에요. 동네마다 임대료와 손님 수가 달라요.</p>' +
    "</div>" +
    '<div class="loc-grid">' + cards + "</div>" + tip;
}

/* ---------- (2) 운영 화면 ---------- */
function renderGame() {
  const loc = findLoc(state.loc);
  const w = state.week;

  let beanBtns = "";
  [[false, "기본 원두", "잔당 " + won(GAME.BASE_VAR_COST)], [true, "고급 원두", "잔당 +500원 · 손님 +15%"]].forEach(function (b) {
    beanBtns += '<button type="button" class="seg-btn" data-act="bean" data-v="' + (b[0] ? 1 : 0) + '" aria-pressed="false">' +
      b[1] + '<span class="seg-sub">' + b[2] + "</span></button>";
  });
  let staffBtns = "";
  for (let i = 0; i <= GAME.MAX_STAFF; i++) {
    staffBtns += '<button type="button" class="seg-btn" data-act="staff" data-v="' + i + '" aria-pressed="false">' + i + "명</button>";
  }

  function metric(key, name) {
    return '<div class="metric">' +
      '<div class="metric-top"><span class="label">' + name + "</span>" +
      '<button type="button" class="help-btn" data-act="help" data-k="' + key + '" aria-expanded="false" aria-controls="help-' + key + '" aria-label="' + name + ' 설명 보기"><span aria-hidden="true">?</span></button></div>' +
      '<strong class="metric-val num" id="m-' + key + '"></strong>' +
      '<p class="help-text" id="help-' + key + '" hidden>' + METRIC_HELP[key] + "</p>" +
      "</div>";
  }

  const meeting =
    '<section class="panel meeting" aria-labelledby="meet-title">' +
    '<div class="panel-head"><h2 class="panel-title" id="meet-title">' + w + "주 차 운영 회의</h2>" +
    '<span class="badge">' + loc.name + "</span></div>" +

    '<div class="field">' +
    '<div class="field-top"><label class="label" for="price">판매 가격</label>' +
    '<output class="price-out num" id="price-out" for="price"></output></div>' +
    '<input type="range" id="price" min="' + GAME.PRICE_MIN + '" max="' + GAME.PRICE_MAX + '" step="' + GAME.PRICE_STEP + '" value="' + state.price + '">' +
    '<div class="range-ends"><span>' + won(GAME.PRICE_MIN) + "</span><span>" + won(GAME.PRICE_MAX) + "</span></div>" +
    "</div>" +

    '<div class="field"><span class="label" id="bean-label">원두</span>' +
    '<div class="seg seg-2" role="group" aria-labelledby="bean-label">' + beanBtns + "</div></div>" +

    '<div class="field"><div class="field-top"><span class="label" id="staff-label">아르바이트생</span>' +
    '<span class="label">1명당 주 450,000원 · 판매 가능 +250잔</span></div>' +
    '<div class="seg seg-4" role="group" aria-labelledby="staff-label">' + staffBtns + "</div></div>" +

    '<div class="metrics">' +
    metric("fixed", "주간 고정비") + metric("vc", "잔당 변동비") +
    metric("cm", "잔당 공헌이익") + metric("cap", "최대 판매 가능") +
    "</div>" +

    '<div class="be-box"><span class="label">이번 주 본전</span>' +
    '<strong class="be-num num" id="be-num" aria-live="polite"></strong>' +
    '<p class="warn-text" id="be-warn" hidden></p></div>' +

    '<button type="button" class="btn btn-primary btn-block" data-act="open">' + w + "주 차 문 열기</button>" +
    "</section>";

  // 지난주 결과
  const last = state.history[state.history.length - 1];
  let lastHTML = '<p class="result-line muted">첫 주 문을 열면 결과가 여기에 나와요.</p>';
  if (last) {
    const ev = EVENTS.find(function (e) { return e.id === last.eventId; }) || EVENTS[0];
    lastHTML =
      '<p class="result-line ' + (last.profit >= 0 ? "pos" : "neg") + '">' +
      num(last.sold) + "잔 판매 · " + (last.profit >= 0 ? "이익 " + won(last.profit) : "손실 " + won(-last.profit)) + "</p>" +
      '<p class="bubble">' + ev.text + "</p>" +
      (last.lost > 0 ? '<p class="lost">일손이 부족해 손님 ' + num(last.lost) + "명을 놓쳤어요.</p>" : "");
  }

  const dash =
    '<section class="panel dash" aria-labelledby="dash-title">' +
    '<h2 class="sr-only" id="dash-title">대시보드</h2>' +
    '<div class="dash-top"><div><span class="label">통장 잔고</span>' +
    '<strong class="cash num ' + (state.cash < GAME.START_CASH ? "neg" : "pos") + '">' + won(state.cash) + "</strong></div>" +
    '<span class="week-chip num">' + state.history.length + "/" + GAME.WEEKS + "주</span></div>" +
    '<div class="cup-wrap" id="cup-wrap"></div>' +
    lastHTML +
    barsHTML() +
    '<button type="button" class="btn btn-ghost btn-block" data-act="reset">동네부터 다시 고르기</button>' +
    "</section>";

  playRoot.innerHTML = '<div class="game">' + dash + meeting + "</div>";
  updateLive();
}

// 주별 영업이익 막대 (가운데 0선 기준: 이익은 오른쪽, 손실은 왼쪽)
function barsHTML() {
  if (!state.history.length) return "";
  const maxAbs = Math.max.apply(null, state.history.map(function (h) { return Math.abs(h.profit); })) || 1;
  let rows = "";
  state.history.forEach(function (h) {
    const pct = (Math.abs(h.profit) / maxAbs) * 50;   // 한쪽 최대 50%
    const pos = h.profit >= 0;
    rows += "<li>" +
      '<span class="bar-week">' + h.week + "주</span>" +
      '<span class="bar-track"><span class="bar ' + (pos ? "bar-pos" : "bar-neg") + '" style="' +
      (pos ? "left:50%;" : "right:50%;") + "width:" + pct.toFixed(1) + '%"></span></span>' +
      '<span class="bar-val num ' + (pos ? "pos" : "neg") + '">' + won(h.profit) + "</span></li>";
  });
  return '<div class="bars-box"><span class="label">주별 영업이익</span><ol class="bars">' + rows + "</ol></div>";
}

// 슬라이더·토글을 바꿀 때마다 숫자와 커피잔 본전선을 즉시 다시 계산
function updateLive() {
  const c = calc(state);
  const $ = function (id) { return document.getElementById(id); };
  if (!$("be-num")) return;

  $("price-out").textContent = won(state.price);
  $("price").setAttribute("aria-valuetext", won(state.price));
  playRoot.querySelectorAll('[data-act="bean"]').forEach(function (b) {
    b.setAttribute("aria-pressed", String((b.dataset.v === "1") === state.premium));
  });
  playRoot.querySelectorAll('[data-act="staff"]').forEach(function (b) {
    b.setAttribute("aria-pressed", String(Number(b.dataset.v) === state.staff));
  });

  $("m-fixed").textContent = won(c.fixed);
  $("m-vc").textContent = won(c.vc);
  $("m-cm").textContent = won(c.cm);
  $("m-cm").classList.toggle("neg", c.cm <= 0);
  $("m-cap").textContent = num(c.cap) + "잔";

  $("be-num").textContent = c.be === null ? "불가" : num(c.be) + "잔";
  const warn = $("be-warn");
  if (c.be === null) { warn.textContent = TEXT.warnImpossible; warn.hidden = false; }
  else if (c.be > c.cap) { warn.textContent = TEXT.warnCapacity; warn.hidden = false; }
  else { warn.hidden = true; }

  const last = state.history[state.history.length - 1];
  $("cup-wrap").innerHTML = cupSVG({
    id: "game", sold: last ? last.sold : null, profit: last ? last.profit : 0, be: c.be, cap: c.cap
  });
}

/* ---------- (3) 종료 화면: 영수증 ---------- */
function renderReceipt() {
  const loc = findLoc(state.loc);
  const H = state.history;
  const sum = function (k) { return H.reduce(function (s, h) { return s + h[k]; }, 0); };

  const sold = sum("sold"), revenue = sum("revenue"), fixed = sum("fixed"), lost = sum("lost");
  const totalProfit = state.cash - GAME.START_CASH;   // 누적 영업이익 = 주별 이익의 합
  // 매출 대비 고정비(%) = 고정비 합계 ÷ 총 매출 × 100
  const ratio = revenue > 0 ? Math.round((fixed / revenue) * 100) : null;
  const below = H.filter(function (h) { return h.be === null || h.sold < h.be; }).length;

  // 원인 진단: 조건에 맞는 문장을 모두 모으고, 하나도 없으면 칭찬 문장
  const diag = [];
  if (ratio !== null && ratio > DIAG_RULES.FIXED_RATIO) {
    diag.push(TEXT.diagFixed.replace("{ratio}", ratio));
  }
  if (lost > DIAG_RULES.LOST) diag.push(TEXT.diagLost.replace("{lost}", num(lost)));
  if (below >= DIAG_RULES.BELOW_WEEKS) {
    diag.push(TEXT.diagBelow.replace("{weeks}", H.length).replace("{below}", below));
  }
  if (!diag.length) diag.push(TEXT.diagGood);

  // 상권별 최고 기록 저장 (게임 하나당 한 번만)
  const best = store.get(BEST_KEY) || {};
  let isNew = false;
  if (!state.recorded) {
    if (typeof best[state.loc] !== "number" || totalProfit > best[state.loc]) {
      best[state.loc] = totalProfit;
      isNew = true;
      store.set(BEST_KEY, best);
    }
    state.recorded = true;
    save();
  }

  const row = function (k, v) { return "<div><dt>" + k + '</dt><dd class="num">' + v + "</dd></div>"; };
  const title = state.bankrupt ? H.length + "주 차에 폐업했어요" : "12주 생존 성공!";

  playRoot.innerHTML =
    '<div class="receipt-wrap">' +
    '<article class="receipt" aria-labelledby="rc-title">' +
    '<p class="rc-brand">본전 연구소 카페 · 12주 영업 영수증</p>' +
    '<h1 class="rc-title ' + (state.bankrupt ? "rc-bad" : "") + '" id="rc-title">' + title + "</h1>" +
    '<dl class="rc-list">' +
    row("상권", loc.name) +
    row("판매한 커피", num(sold) + "잔") +
    row("총 매출", won(revenue)) +
    row("고정비 합계", won(fixed)) +
    row("매출 대비 고정비", ratio === null ? "계산 불가" : ratio + "%") +
    row("놓친 손님", num(lost) + "명") +
    "</dl>" +
    '<div class="rc-total"><span>누적 영업이익</span><strong class="num">' + won(totalProfit) + "</strong></div>" +
    '<dl class="rc-list">' +
    (state.cash >= 0 ? row("남은 현금", won(state.cash)) : row("부족한 현금", won(-state.cash))) +
    "</dl>" +
    '<hr class="rc-cut">' +
    '<h2 class="rc-sub">원인 진단</h2>' +
    '<ul class="rc-diag">' + diag.map(function (d) { return "<li>" + d + "</li>"; }).join("") + "</ul>" +
    '<p class="rc-core">' + TEXT.coreMessage + "</p>" +
    "</article>" +
    '<p class="best">이 동네 최고 기록 <strong class="num">' + won(best[state.loc]) + "</strong>" +
    (isNew ? ' <span class="badge">새 기록</span>' : "") + "</p>" +
    '<div class="btn-row">' +
    '<button type="button" class="btn btn-primary" data-act="retry">같은 동네에서 다시 도전</button>' +
    '<button type="button" class="btn btn-ghost" data-act="other">다른 동네 골라 보기</button>' +
    "</div></div>";
}

/* ---------- #play 안의 클릭·입력 처리 (이벤트 위임) ---------- */
playRoot.addEventListener("click", function (e) {
  const t = e.target.closest("[data-act]");
  if (!t) return;
  const act = t.dataset.act;

  if (act === "pick") {
    state.pending = t.dataset.id;
    save();
    renderSelect();
    const box = document.getElementById("tip-box");
    if (box) {
      box.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
      box.querySelector("button").focus({ preventScroll: true });
    }
  } else if (act === "start") {
    state = newGame(state.pending);
    save();
    renderPlay();
    window.scrollTo(0, 0);
  } else if (act === "bean") {
    state.premium = t.dataset.v === "1";
    save();
    updateLive();
  } else if (act === "staff") {
    state.staff = Number(t.dataset.v);
    save();
    updateLive();
  } else if (act === "help") {
    // (?) 버튼: 팝업 없이 바로 아래에 설명을 펼치고 접기
    const p = document.getElementById("help-" + t.dataset.k);
    const open = p.hidden;
    p.hidden = !open;
    t.setAttribute("aria-expanded", String(open));
  } else if (act === "open") {
    simulateWeek();
    renderPlay();
    if (state.ended) window.scrollTo(0, 0);
  } else if (act === "reset") {
    if (!resetArmed) {
      resetArmed = true;
      t.textContent = "한 번 더 누르면 처음부터 다시 시작해요";
      return;
    }
    state = newGame(null);
    save();
    renderPlay();
    window.scrollTo(0, 0);
  } else if (act === "retry") {
    state = newGame(state.loc);
    save();
    renderPlay();
    window.scrollTo(0, 0);
  } else if (act === "other") {
    state = newGame(null);
    save();
    renderPlay();
    window.scrollTo(0, 0);
  }
});

playRoot.addEventListener("input", function (e) {
  if (e.target.id === "price") {
    state.price = Number(e.target.value);
    save();
    updateLive();
  }
});

/* =========================================================
   7. 홈 화면 미리보기
   실제 게임과 같은 calc()와 cupSVG()를 그대로 써서
   첫 번째 상권 · 4,500원 · 기본 원두 · 알바 1명 기준 첫 주 화면을 보여줘요.
   ========================================================= */
function renderPreview() {
  const el = document.getElementById("preview-body");
  if (!el) return;
  const sample = { loc: LOCATIONS[0].id, price: 4500, premium: false, staff: 1, beanUp: 0 };
  const c = calc(sample);
  el.innerHTML =
    '<div class="dash-top"><div><span class="label">통장 잔고</span>' +
    '<strong class="cash num pos">' + won(GAME.START_CASH) + "</strong></div>" +
    '<span class="week-chip num">0/' + GAME.WEEKS + "주</span></div>" +
    '<div class="cup-wrap cup-sm">' + cupSVG({ id: "pv", sold: null, be: c.be, cap: c.cap, profit: 0 }) + "</div>" +
    '<div class="pv-row"><div><span class="label">이번 주 본전</span>' +
    '<strong class="be-num be-sm num">' + num(c.be) + "잔</strong></div>" +
    '<div class="pv-meta"><span class="label">' + LOCATIONS[0].name + "</span>" +
    '<span class="label">' + won(sample.price) + " · 기본 원두 · 알바 1명</span></div></div>";
}

/* =========================================================
   8. 탐구 이야기: 직접 해 보는 통계분석
   ---------------------------------------------------------
   옵션(연도·로그 변환·동 제외·집단 기준)을 바꿀 때마다 analyzeDistrict()로
   분석 1~3을 다시 계산하고, 카드 전체를 새로 그려요.
   ========================================================= */
const SD = window.STATS_DATA;
const LAB_DEFAULT = { district: "jung", year: 2024, log: false, exclude: [], split: "median" };
let lab = copyLab(LAB_DEFAULT);
let labRes = null;          // 마지막 계산 결과 (그래프 다시 그리기, 점 정보 표시용)
let labPick = null;         // 그래프에서 고른 동
let labTableOpen = false;   // [분석에 쓴 데이터 보기] 펼침 여부
const labHelp = {};         // 펼쳐 둔 (?) 도움말 — 다시 그려도 유지
const labRoot = document.getElementById("stats-root");

function copyLab(o) {
  return { district: o.district, year: o.year, log: o.log, exclude: o.exclude.slice(), split: o.split };
}
// 분석 1~3을 할 수 있는 구 = 유동인구 숫자가 있는 구.
// data/대전_서구_유동인구.csv 를 넣고 analyze.py 를 다시 실행하면 서구가 자동으로 추가돼요.
function labDistricts() {
  return Object.keys(SD.districts).filter(function (k) {
    return SD.districts[k].rows.some(function (r) { return typeof r.fp2024 === "number" || typeof r.fp2023 === "number"; });
  });
}
function labHasYear(dk, y) {
  return SD.districts[dk].rows.some(function (r) { return typeof r["fp" + y] === "number"; });
}

/* ---------- 숫자 표시 ---------- */
function fx(v, d) { return (v < 0 ? "−" : "") + Math.abs(v).toFixed(d); }          // 소수 d자리, 음수는 −
function sgn(v, d) { return (v > 0 ? "+" : "") + fx(v, d); }                        // + 부호 붙이기
function pFmt(p) { return p < 0.001 ? "<0.001" : p.toFixed(3); }
function pEq(p) { return p < 0.001 ? "p<0.001" : "p=" + p.toFixed(3); }   // 문장 속 표기
function compact(v) { return Math.abs(v) >= 10000 ? Math.round(v / 1000) / 10 + "만" : num(v); }

/* ---------- (?) 용어 도움말 ---------- */
function helpBtn(id, label) {
  return '<button type="button" class="help-btn" data-term="' + id + '" aria-expanded="' + !!labHelp[id] +
    '" aria-controls="' + id + '" aria-label="' + label + ' 설명 보기"><span aria-hidden="true">?</span></button>';
}
function helpText(id, term) {
  return '<p class="help-text" id="' + id + '"' + (labHelp[id] ? "" : " hidden") + ">" + STATS_TERMS[term] + "</p>";
}
// 지표 칸 하나: 이름 (?)  / 큰 숫자 / 펼치는 설명
function cell(id, label, value, term, wide) {
  return '<div class="metric' + (wide ? " metric-wide" : "") + '"><div class="metric-top"><span class="label">' + label + "</span>" +
    (term ? helpBtn(id, label) : "") + '</div><strong class="metric-val num">' + value + "</strong>" +
    (term ? helpText(id, term) : "") + "</div>";
}

/* ---------- 해석 문장 자동 생성 ----------
   |r| < 0.3 약함, 0.3~0.5 중간, 0.5 이상 강함 / p < 0.05면 유의 */
function interpCorr(res) {
  const r = res.pearson.r, p = res.pearson.p, a = Math.abs(r);
  const adv = a < 0.3 ? "약하게" : a < 0.5 ? "중간 정도로" : "강하게";
  return "유동인구가 많은 동일수록 휴게음식점도 " + (r >= 0 ? "많은" : "적은") + " 경향이 " + adv +
    " 나타났어요(r=" + fx(r, 2) + ", " + pEq(p) + "). " +
    (p < 0.05 ? "통계적으로 유의해요. 사람이 많은 곳에는 경쟁 가게도 몰려 있어요."
              : "하지만 통계적으로 유의하지 않아서 우연일 가능성을 배제할 수 없어요.");
}
function interpT(t) {
  let s = "붐비는 동의 가게 1곳은 하루 평균 " + num(t.meanHigh) + "명, 한산한 동의 가게 1곳은 " + num(t.meanLow) + "명을 나눠 가져요. ";
  if (t.p >= 0.05) s += "이 차이는 통계적으로 유의하지 않아요(" + pEq(t.p) + "). 붐빈다고 가게 1곳이 받는 손님이 더 많다고 말할 수 없어요.";
  else if (t.meanHigh > t.meanLow) s += "붐비는 동의 가게가 손님을 유의하게 더 많이 나눠 받아요(" + pEq(t.p) + "). 우리 가설과 반대 결과예요.";
  else s += "오히려 붐비는 동의 가게가 손님을 유의하게 더 적게 나눠 받아요(" + pEq(t.p) + ").";
  return s;
}

/* ---------- 그래프 눈금: 보기 좋은 간격(1, 2, 2.5, 5 × 10ⁿ) ---------- */
function niceTicks(min, max, count) {
  const raw = (max - min || 1) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map(function (m) { return m * mag; }).find(function (s) { return s >= raw; });
  const out = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

/* ---------- 분석 1 산점도 (SVG, 실제 화면 폭 w에 맞춰 그려서 글씨가 작아지지 않게) ---------- */
function scatterSVG(res, w) {
  const h = Math.round(Math.min(420, Math.max(280, w * 0.62)));
  const P = { l: 48, r: 14, t: 30, b: 44 };
  const xs = res.rows.map(function (r) { return r.x; }), ys = res.rows.map(function (r) { return r.y; });
  let x0, x1, y0, y1;
  if (lab.log) {   // 로그 값은 0에서 시작하지 않고 데이터 범위에 맞춰요
    const px = (Math.max.apply(null, xs) - Math.min.apply(null, xs)) * 0.08, py = (Math.max.apply(null, ys) - Math.min.apply(null, ys)) * 0.08;
    x0 = Math.min.apply(null, xs) - px; x1 = Math.max.apply(null, xs) + px;
    y0 = Math.min.apply(null, ys) - py; y1 = Math.max.apply(null, ys) + py;
  } else {
    x0 = 0; x1 = Math.max.apply(null, xs) * 1.08; y0 = 0; y1 = Math.max.apply(null, ys) * 1.1;
  }
  const sx = function (v) { return P.l + ((v - x0) / (x1 - x0)) * (w - P.l - P.r); };
  const sy = function (v) { return h - P.b - ((v - y0) / (y1 - y0)) * (h - P.t - P.b); };
  const xl = function (v) { return lab.log ? compact(Math.pow(10, v)) : compact(v); };
  const yl = function (v) { return lab.log ? num(Math.pow(10, v)) : num(v); };

  let g = "";
  niceTicks(y0, y1, 4).forEach(function (v) {
    g += '<line class="grid" x1="' + P.l + '" x2="' + (w - P.r) + '" y1="' + sy(v) + '" y2="' + sy(v) + '"/>' +
      '<text class="tick" x="' + (P.l - 8) + '" y="' + (sy(v) + 4) + '" text-anchor="end">' + yl(v) + "</text>";
  });
  niceTicks(x0, x1, Math.max(3, Math.floor((w - 80) / 80))).forEach(function (v) {
    g += '<text class="tick" x="' + sx(v) + '" y="' + (h - P.b + 18) + '" text-anchor="middle">' + xl(v) + "</text>";
  });
  g += '<line class="axis" x1="' + P.l + '" x2="' + (w - P.r) + '" y1="' + (h - P.b) + '" y2="' + (h - P.b) + '"/>';
  g += '<text class="axis-title" x="' + P.l + '" y="16">휴게음식점 수(곳)' + (lab.log ? " · 로그 눈금" : "") + "</text>";
  g += '<text class="axis-title" x="' + (w - P.r) + '" y="' + (h - 6) + '" text-anchor="end">일평균 유동인구(' + lab.year + "년, 명)</text>";

  // 회귀선: 그래프 범위 안에서만 보이게 잘라 그리기
  const lr = res.linreg;
  g += '<clipPath id="sc-clip"><rect x="' + P.l + '" y="' + P.t + '" width="' + (w - P.l - P.r) + '" height="' + (h - P.t - P.b) + '"/></clipPath>' +
    '<line class="reg-line" clip-path="url(#sc-clip)" x1="' + sx(x0) + '" y1="' + sy(lr.intercept + lr.slope * x0) +
    '" x2="' + sx(x1) + '" y2="' + sy(lr.intercept + lr.slope * x1) + '"/>';

  // 점 + 겹치지 않는 라벨만 (잔차가 큰 동부터 자리를 잡아요)
  const placed = [];
  const pts = res.rows.map(function (r) { return { r: r, cx: sx(r.x), cy: sy(r.y) }; });
  pts.forEach(function (p) { placed.push({ x: p.cx - 7, y: p.cy - 7, w: 14, h: 14 }); });
  let labels = "";
  pts.slice().sort(function (a, b) { return Math.abs(b.r.resid) - Math.abs(a.r.resid); }).forEach(function (p) {
    const tw = p.r.name.length * 13 + 2;
    const tries = [
      { x: p.cx + 9, y: p.cy - 8, a: "start" }, { x: p.cx - 9 - tw, y: p.cy - 8, a: "end" },
      { x: p.cx - tw / 2, y: p.cy - 26, a: "middle" }, { x: p.cx - tw / 2, y: p.cy + 10, a: "middle" }
    ];
    for (let i = 0; i < tries.length; i++) {
      const b = { x: tries[i].x, y: tries[i].y, w: tw, h: 16 };
      const inside = b.x >= P.l && b.x + b.w <= w - P.r && b.y >= P.t - 6 && b.y + b.h <= h - P.b;
      const hit = placed.some(function (o) { return b.x < o.x + o.w && b.x + b.w > o.x && b.y < o.y + o.h && b.y + b.h > o.y; });
      if (inside && !hit) {
        placed.push(b);
        const tx = tries[i].a === "start" ? b.x : tries[i].a === "end" ? b.x + b.w : b.x + b.w / 2;
        labels += '<text class="pt-label" x="' + tx + '" y="' + (b.y + 12) + '" text-anchor="' + tries[i].a + '">' + p.r.name + "</text>";
        break;
      }
    }
  });
  let dots = "";
  pts.forEach(function (p) {
    dots += '<g class="pt' + (labPick === p.r.name ? " is-sel" : "") + '" data-pt="' + p.r.name + '" tabindex="0" role="button" aria-label="' + p.r.name + ' 정보 보기">' +
      '<circle class="pt-hit" cx="' + p.cx + '" cy="' + p.cy + '" r="18"/>' +
      '<circle class="pt-dot ' + (p.r.resid > 0 ? "pt-neg" : "pt-pos") + '" cx="' + p.cx + '" cy="' + p.cy + '" r="6"/></g>';
  });
  return '<svg class="chart-svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + " " + h +
    '" role="img" aria-label="유동인구와 휴게음식점 수 산점도와 회귀선">' + g + labels + dots + "</svg>";
}

/* ---------- 분석 3 점그래프 (dot plot) ---------- */
function dotSVG(res, w) {
  const t = res.ttest, h = 316;
  const P = { l: 56, r: 14, t: 30, b: 56 };
  const per = {};
  res.rows.forEach(function (r) { per[r.name] = r.perStore; });
  const all = t.high.concat(t.low).map(function (nm) { return per[nm]; });
  const y1 = Math.max.apply(null, all) * 1.12;
  const sy = function (v) { return h - P.b - (v / y1) * (h - P.t - P.b); };
  const colW = (w - P.l - P.r) / 2;
  let g = "";
  niceTicks(0, y1, 4).forEach(function (v) {
    g += '<line class="grid" x1="' + P.l + '" x2="' + (w - P.r) + '" y1="' + sy(v) + '" y2="' + sy(v) + '"/>' +
      '<text class="tick" x="' + (P.l - 8) + '" y="' + (sy(v) + 4) + '" text-anchor="end">' + num(v) + "</text>";
  });
  g += '<text class="axis-title" x="' + P.l + '" y="16">업소 1곳당 일평균 유동인구(명)</text>';
  [[t.high, "붐비는 동 " + t.high.length + "곳", t.meanHigh], [t.low, "한산한 동 " + t.low.length + "곳", t.meanLow]].forEach(function (grp, gi) {
    const cx = P.l + colW * gi + colW / 2;
    // 집단 이름과 평균은 그래프 아래에 (점과 겹치지 않게)
    g += '<text class="tick" x="' + cx + '" y="' + (h - P.b + 22) + '" text-anchor="middle">' + grp[1] + "</text>" +
      '<text class="mean-text" x="' + cx + '" y="' + (h - P.b + 42) + '" text-anchor="middle">평균 ' + num(grp[2]) + "명</text>";
    grp[0].forEach(function (nm, i) {
      const off = (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 9;   // 겹치지 않게 좌우로 살짝 벌리기
      const x = cx + off, y = sy(per[nm]);
      g += '<g class="pt' + (labPick === nm ? " is-sel" : "") + '" data-pt="' + nm + '" tabindex="0" role="button" aria-label="' + nm + ' 정보 보기">' +
        '<circle class="pt-hit" cx="' + x + '" cy="' + y + '" r="14"/><circle class="pt-dot pt-plain" cx="' + x + '" cy="' + y + '" r="5"/></g>';
    });
    const my = sy(grp[2]);
    g += '<line class="mean-line" x1="' + (cx - 46) + '" x2="' + (cx + 46) + '" y1="' + my + '" y2="' + my + '"/>';
  });
  return '<svg class="chart-svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + " " + h +
    '" role="img" aria-label="두 집단의 업소 1곳당 유동인구 점그래프">' + g + "</svg>";
}

// 범례: [색 클래스, 글자] 목록 → 색 점과 글자가 줄바꿈 때 떨어지지 않게 한 덩어리로
function legend(items) {
  return '<p class="legend">' + items.map(function (it) {
    return '<span class="legend-item"><span class="key ' + it[0] + '"></span>' + it[1] + "</span>";
  }).join("") + "</p>";
}

/* ---------- 가로 막대 한 줄 (0을 가운데 둔 양방향 막대) ---------- */
function divBar(name, value, maxAbs, cls, valueText, extra) {
  const pct = (Math.abs(value) / maxAbs) * 50;
  return '<li class="' + (extra || "") + '"><span class="hb-name">' + name + '</span><span class="bar-track"><span class="bar ' + cls +
    '" style="' + (value >= 0 ? "left:50%;" : "right:50%;") + "width:" + pct.toFixed(1) + '%"></span></span>' +
    '<span class="hb-val num">' + valueText + "</span></li>";
}

/* ---------- 카드들 ---------- */
function labControls(dist) {
  const ds = labDistricts();
  const seg = function (key, opts) {
    return '<div class="seg seg-2" role="group">' + opts.map(function (o) {
      return '<button type="button" class="seg-btn" data-lab="' + key + '" data-v="' + o[0] + '" aria-pressed="' + (String(lab[key]) === String(o[0])) + '"' +
        (o[2] ? " disabled" : "") + ">" + o[1] + "</button>";
    }).join("") + "</div>";
  };
  const chips = dist.rows.map(function (r) {
    const on = lab.exclude.indexOf(r.name) !== -1;
    return '<label class="chip' + (on ? " is-on" : "") + '"><input type="checkbox" data-ex="' + r.name + '"' + (on ? " checked" : "") + "> " + r.name + "</label>";
  }).join("");
  return '<div class="panel lab-controls">' +
    (ds.length > 1 ? '<div class="ctrl"><span class="label">분석할 구</span>' +
      '<div class="seg seg-2" role="group">' + ds.map(function (k) {
        return '<button type="button" class="seg-btn" data-lab="district" data-v="' + k + '" aria-pressed="' + (lab.district === k) + '">' + SD.districts[k].label + "</button>";
      }).join("") + "</div></div>" : "") +
    '<div class="ctrl"><span class="label">기준 연도 (분석 1~3)</span>' +
    seg("year", [[2024, "2024년", !labHasYear(lab.district, 2024)], [2023, "2023년", !labHasYear(lab.district, 2023)]]) + "</div>" +
    '<div class="ctrl"><span class="label">값 변환 (산점도·상관분석)</span>' +
    seg("log", [[false, "원래 값"], [true, "로그 변환"]]) + "</div>" +
    '<div class="ctrl ctrl-wide"><span class="label">동 빼고 다시 계산하기 (이상치 실험): 체크한 동은 분석 1~3에서 빠져요</span>' +
    '<div class="chips">' + chips + "</div></div>" +
    '<div class="ctrl-foot"><button type="button" class="btn btn-ghost" data-lab="reset">처음 상태로</button>' +
    '<span class="label">지금 설정: ' + dist.label + " · " + lab.year + "년 · " + (lab.log ? "로그 변환" : "원래 값") +
    " · " + (lab.exclude.length ? lab.exclude.join(", ") + " 제외" : "제외 없음") + "</span></div>" +
    "</div>";
}

function labCard1(res) {
  const sig = res.pearson.p < 0.05, lr = res.linreg;
  const eq = lab.log
    ? "log(업소) = " + fx(lr.intercept, 2) + " " + (lr.slope < 0 ? "−" : "+") + " " + Math.abs(lr.slope).toFixed(3) + " × log(유동인구)"
    : "업소 = " + fx(lr.intercept, 2) + " " + (lr.slope < 0 ? "−" : "+") + " " + Math.abs(lr.slope * 10000).toFixed(2) + " × (유동인구 ÷ 1만)";
  return '<article class="panel lab-card">' +
    '<div class="lab-card-head"><div><p class="label">분석 1 · 상관·회귀분석</p><h3>유동인구가 많은 동일수록 휴게음식점도 많을까?</h3></div>' +
    '<span class="badge' + (sig ? "" : " badge-off") + '">' + (sig ? "통계적으로 유의" : "유의하지 않음") + "</span></div>" +
    '<div class="lab-split"><div>' +
    '<div class="chart" id="chart-scatter"></div>' +
    legend([["key-neg", "예상보다 가게가 많은 동(과밀)"], ["key-pos", "예상보다 적은 동(기회)"], ["key-line", "회귀선"]]) +
    '<p class="chart-info" id="info-scatter" aria-live="polite">점에 마우스를 올리거나 눌러 보세요.</p></div>' +
    '<div><div class="metrics lab-metrics">' +
    cell("h1-n", "n (동 수)", String(res.n)) +
    cell("h1-r", "피어슨 r", fx(res.pearson.r, 3), "r") +
    cell("h1-p", "p (피어슨)", pFmt(res.pearson.p), "p") +
    cell("h1-rho", "스피어만 ρ", fx(res.spearman.rho, 3), "rho") +
    cell("h1-p2", "p (스피어만)", pFmt(res.spearman.p), "p") +
    cell("h1-r2", "R²", res.linreg.r2.toFixed(3), "r2") +
    cell("h1-eq", "회귀식", '<span class="eq">' + eq + "</span>", null, true) +
    "</div>" +
    '<p class="interp">' + interpCorr(res) + "</p></div></div></article>";
}

function labCard2(res) {
  const unit = lab.log ? "" : "곳";
  const d = lab.log ? 2 : 1;
  const rows = res.rows.slice().sort(function (a, b) { return b.resid - a.resid; });
  const maxAbs = Math.max.apply(null, rows.map(function (r) { return Math.abs(r.resid); })) || 1;
  const bars = rows.map(function (r) {
    return divBar(r.name, r.resid, maxAbs, r.resid > 0 ? "bar-neg" : "bar-pos", sgn(r.resid, d) + unit);
  }).join("");
  // 유동인구 순위와 잔차 순위가 크게 다른 동 강조 (차이가 전체의 3분의 1 이상)
  const thr = Math.max(3, Math.round(res.n / 3));
  const table = res.rows.slice().sort(function (a, b) { return a.fpRank - b.fpRank; }).map(function (r) {
    const diff = Math.abs(r.fpRank - r.residRank);
    return '<tr class="' + (diff >= thr ? "hl" : "") + '"><th scope="row">' + r.name + "</th><td>" + r.fpRank + "위</td><td>" + r.residRank + "위</td><td>" +
      (diff >= thr ? '<span class="tag">' + diff + "</span>" : diff) + "</td></tr>";
  }).join("");
  const top = res.rows.slice().sort(function (a, b) { return a.fpRank - b.fpRank; })[0];
  return '<article class="panel lab-card">' +
    '<div class="lab-card-head"><div><p class="label">분석 2 · 회귀 잔차 분석</p><h3>유동인구에 비해 가게가 너무 많은 동, 너무 적은 동은?</h3></div>' +
    '<span class="badge">분석 1과 연결</span></div>' +
    '<p class="lab-note">' + '<span class="inline-term">잔차' + helpBtn("h2-resid", "잔차") + "</span> = 실제 업소 수 − 분석 1 회귀식으로 예상한 업소 수" +
    (lab.log ? " (로그 변환 중이라 로그 단위)" : "") + "</p>" + helpText("h2-resid", "resid") +
    '<div class="lab-split"><div>' +
    legend([["key-pos", "왼쪽: 가게가 적은 기회의 동"], ["key-neg", "오른쪽: 경쟁이 과밀한 동"]]) +
    '<ol class="hbars">' + bars + "</ol></div>" +
    '<div><div class="table-scroll"><table class="data-table"><caption class="label">유동인구 순위 vs 과밀 순위 (1위 = 가장 붐빔 / 가장 과밀)</caption>' +
    "<thead><tr><th scope=\"col\">동</th><th scope=\"col\">유동인구 순위</th><th scope=\"col\">과밀 순위</th><th scope=\"col\">순위 차이</th></tr></thead><tbody>" + table + "</tbody></table></div>" +
    '<p class="interp">유동인구 1위 ' + top.name + "은(는) 과밀 순위 " + top.residRank + "위예요. 순위 차이가 큰 동일수록 '사람 수'와 '내 몫의 손님'이 다르게 움직여요.</p>" +
    "</div></div>" +
    '<p class="core-box">유동인구 순위가 높다고 좋은 자리가 아니에요. 같은 유동인구라도 경쟁 가게가 적은 곳이 손님을 나눠 갖기 유리해요.</p>' +
    "</article>";
}

function labCard3(res) {
  const t = res.ttest;
  const head = '<div class="lab-card-head"><div><p class="label">분석 3 · 독립표본 t검정 (Welch) + 맨-휘트니 U검정</p>' +
    "<h3>붐비는 동이 업소 1곳당 손님도 더 많을까?</h3></div>";
  const splitSeg = '<div class="ctrl"><span class="label">집단 나누는 기준</span><div class="seg seg-2" role="group">' +
    [["median", "중앙값 (위 절반 vs 아래 절반)"], ["tertile", "위 3분의 1 vs 아래 3분의 1"]].map(function (o) {
      return '<button type="button" class="seg-btn" data-lab="split" data-v="' + o[0] + '" aria-pressed="' + (lab.split === o[0]) + '">' + o[1] + "</button>";
    }).join("") + "</div></div>";
  if (!t) {
    return '<article class="panel lab-card">' + head + "</div>" + splitSeg +
      '<p class="warn-text">집단마다 동이 2곳 이상 있어야 검정할 수 있어요. 제외한 동을 줄여 보세요.</p></article>';
  }
  const sig = t.p < 0.05;
  return '<article class="panel lab-card">' + head +
    '<span class="badge' + (sig ? "" : " badge-off") + '">' + (sig ? "차이 유의" : "차이 유의하지 않음") + "</span></div>" +
    splitSeg +
    '<p class="lab-note">가설: 두 집단의 업소 1곳당 유동인구에는 유의한 차이가 없다. 즉 붐비는 동이라고 가게 1곳이 받는 손님이 더 많지 않다.</p>' +
    '<div class="lab-split"><div><div class="chart" id="chart-dots"></div>' +
    legend([["key-dot", "동 하나"], ["key-line key-accent", "집단 평균"]]) +
    '<p class="chart-info" id="info-dots" aria-live="polite">점에 마우스를 올리거나 눌러 보세요.</p></div>' +
    '<div><div class="metrics lab-metrics">' +
    cell("h3-hn", "붐비는 동 n·평균", t.high.length + "곳 · " + num(t.meanHigh) + "명") +
    cell("h3-hs", "붐비는 동 표준편차", num(t.sdHigh) + "명") +
    cell("h3-ln", "한산한 동 n·평균", t.low.length + "곳 · " + num(t.meanLow) + "명") +
    cell("h3-ls", "한산한 동 표준편차", num(t.sdLow) + "명") +
    cell("h3-t", "t", fx(t.t, 3), "t") +
    cell("h3-df", "자유도", t.df.toFixed(2), "df") +
    cell("h3-p", "p (Welch)", pFmt(t.p), "p") +
    cell("h3-d", "Cohen's d", fx(t.d, 3), "d") +
    cell("h3-u", "맨-휘트니 U", fx(t.U, 0), "U") +
    cell("h3-pu", "p (" + (t.exact ? "정확검정" : "정규근사") + ")", pFmt(t.pU), "p") +
    "</div>" +
    '<p class="interp">' + interpT(t) + "</p>" +
    '<p class="warn-text">작은 표본 주의: 집단마다 ' + t.high.length + "곳뿐이라 동 하나만 바뀌어도 결과가 달라질 수 있어요. " +
    "'유의하지 않음'은 '차이가 없다는 증거'가 아니라 '차이를 확인하지 못했다'는 뜻이에요.</p>" +
    "</div></div></article>";
}

function labCard4() {
  const groups = [["jung", "중구", "2024년", "z-jung"], ["yuseong", "유성구", "2023년", "z-yu"]].map(function (g) {
    const items = SD.zscore[g[0]];
    const z = Stats.zscore(items.map(function (i) { return i.fp; }));
    const rk = Stats.rank(items.map(function (i) { return -i.fp; }));
    return { label: g[1], year: g[2], cls: g[3], rows: items.map(function (it, i) { return { name: it.name, z: z[i], rank: rk[i] }; }) };
  });
  const maxAbs = Math.max.apply(null, groups.map(function (g) { return Math.max.apply(null, g.rows.map(function (r) { return Math.abs(r.z); })); }));
  const blocks = groups.map(function (g) {
    const bars = g.rows.slice().sort(function (a, b) { return b.z - a.z; }).map(function (r) {
      return divBar(r.name, r.z, maxAbs, g.cls, "z " + sgn(r.z, 2) + " · " + r.rank + "위");
    }).join("");
    return '<div class="z-block"><p class="z-title"><span class="key ' + (g.cls === "z-jung" ? "key-pos" : "key-blue") + '"></span>' +
      g.label + " (" + g.year + ", " + g.rows.length + "개 행정동)</p><ol class=\"hbars hbars-wide\">" + bars + "</ol></div>";
  }).join("");
  return '<article class="panel lab-card">' +
    '<div class="lab-card-head"><div><p class="label">분석 4 · 구 안 표준점수 비교</p><h3>우리 동네는 구 안에서 얼마나 붐비는 편일까?</h3></div>' +
    '<span class="badge badge-off">기술통계 · 검정 아님</span></div>' +
    '<p class="lab-note">중구와 유성구는 유동인구를 집계한 기관과 방식이 달라서 원래 숫자는 비교하지 않아요. ' +
    '각 구 안에서의 <span class="inline-term">z점수' + helpBtn("h4-z", "z점수") + "</span>와 순위만 비교해요.</p>" + helpText("h4-z", "z") +
    '<div class="z-grid">' + blocks + "</div></article>";
}

function labCard5() {
  const rows = SD.districts.seo.rows.slice().sort(function (a, b) { return b.stores - a.stores; });
  const total = Stats.sum(rows.map(function (r) { return r.stores; }));
  const dunsan = Stats.sum(rows.filter(function (r) { return r.name.indexOf("둔산") === 0; }).map(function (r) { return r.stores; }));
  const max = rows[0].stores;
  const bars = rows.map(function (r) {
    const isD = r.name.indexOf("둔산") === 0;
    return '<li class="' + (isD ? "is-hl" : "") + '"><span class="hb-name">' + r.name + '</span><span class="bar-track bar-track-left"><span class="bar ' +
      (isD ? "bar-pos" : "bar-muted") + '" style="left:0;width:' + ((r.stores / max) * 100).toFixed(1) + '%"></span></span>' +
      '<span class="hb-val num">' + r.stores + "곳</span></li>";
  }).join("");
  return '<article class="panel lab-card">' +
    '<div class="lab-card-head"><div><p class="label">분석 5 · 서구 기술통계</p><h3>서구 카페 등 휴게음식점은 어디에 몰려 있을까?</h3></div>' +
    '<span class="badge badge-off">기술통계</span></div>' +
    '<div class="lab-split lab-split-r"><div><ol class="hbars hbars-wide">' + bars + "</ol></div>" +
    '<div><div class="hero-stat"><span class="label">둔산 상권 집중도 (둔산1·2·3동)</span><strong class="num">' + (dunsan / total * 100).toFixed(1) + "%</strong>" +
    '<span class="muted">서구 ' + rows.length + "개 행정동 휴게음식점 " + num(total) + "곳 중 " + num(dunsan) + "곳</span></div>" +
    '<p class="lab-note">서구는 행정동별 유동인구 인원수 자료가 없어서 검정은 하지 않았어요. ' +
    "서구 유동인구 인원수 데이터(오픈 API)를 받으면 분석 1~3을 서구에도 적용할 예정이에요.</p></div></div></article>";
}

function labNotes(res) {
  const dist = SD.districts[lab.district];
  const est = SD.mapping.filter(function (m) { return m.certainty === "추정"; }).map(function (m) { return m.legal + "→" + m.group; });
  let table = "";
  if (labTableOpen) {
    const resMap = {};
    (res.rows || []).forEach(function (r) { resMap[r.name] = r; });
    const key = "fp" + lab.year;
    table = '<div class="table-scroll"><table class="data-table data-table-full"><thead><tr>' +
      "<th scope=\"col\">" + dist.unit + "</th><th scope=\"col\">유동인구(" + lab.year + ")</th><th scope=\"col\">업소 수</th>" +
      "<th scope=\"col\">1만 명당 업소</th><th scope=\"col\">업소당 유동인구</th><th scope=\"col\">잔차</th></tr></thead><tbody>" +
      dist.rows.map(function (r) {
        const fp = r[key], rr = resMap[r.name];
        return "<tr" + (rr ? "" : ' class="dim"') + '><th scope="row">' + r.name + (r.certainty === "추정" ? ' <span class="tag">추정 매칭</span>' : "") + "</th>" +
          "<td>" + (typeof fp === "number" ? num(fp) : "—") + "</td><td>" + r.stores + "</td>" +
          "<td>" + (typeof fp === "number" ? (r.stores / (fp / 10000)).toFixed(2) : "—") + "</td>" +
          "<td>" + (typeof fp === "number" ? num(fp / r.stores) : "—") + "</td>" +
          "<td>" + (rr ? sgn(rr.resid, lab.log ? 3 : 1) : "제외") + "</td></tr>";
      }).join("") + "</tbody></table></div>";
  }
  return '<div class="panel lab-notes">' +
    "<h3>데이터 출처와 한계</h3>" +
    '<div class="notes-grid"><div><p class="label">출처 (공공데이터포털)</p><ul class="dot-list">' +
    "<li>대전광역시 중구_행정동별 월별 일평균 유동인구 정보 (2023·2024년)</li>" +
    "<li>대전광역시 유성구_행정동별 일평균 유동인구 데이터 (2023년)</li>" +
    "<li>대전광역시 중구_휴게음식점 / 대전광역시 서구_휴게음식점 현황 (현재 영업 중 업소)</li></ul>" +
    '<p class="label">게임과 연결</p><p class="lab-note">게임 속 기본 수요 = 520 × (그 동의 업소 1곳당 유동인구 ÷ 게임 속 세 동의 평균). 사람 수가 아니라 가게 1곳이 나눠 갖는 사람 수로 손님을 정했어요.</p></div>' +
    '<div><p class="label">한계</p><ul class="dot-list">' +
    "<li>상관은 인과가 아니에요. 사람이 많아서 가게가 생긴 건지, 가게가 사람을 모은 건지는 알 수 없어요.</li>" +
    "<li>중구와 유성구는 유동인구 집계 기관·방식이 달라 숫자를 직접 비교할 수 없어요.</li>" +
    "<li>휴게음식점에는 카페 말고도 패스트푸드, 아이스크림 가게 등이 포함돼요.</li>" +
    "<li>업소 수는 현재 영업 기준, 유동인구는 2023~2024년 평균이라 시점이 완전히 같지 않아요.</li>" +
    "<li>중구 표본이 " + dist.rows.length + "개 동으로 작아 결과가 쉽게 흔들려요.</li>" +
    "<li>법정동→행정동 매칭 중 " + est.join(", ") + "은(는) 추정이에요.</li></ul></div></div>" +
    '<button type="button" class="btn btn-ghost" data-lab="table" aria-expanded="' + labTableOpen + '">' +
    (labTableOpen ? "데이터 표 접기" : "분석에 쓴 데이터 보기") + "</button>" + table + "</div>";
}

// 전체 다시 그리기
function renderLab() {
  if (!labRoot) return;
  const dist = SD.districts[lab.district];
  labRes = analyzeDistrict(dist.rows, lab);
  if (labPick && !(labRes.rows || []).some(function (r) { return r.name === labPick; })) labPick = null;
  const main = labRes.tooFew
    ? '<p class="panel warn-text">남은 동이 ' + labRes.n + "곳뿐이라 계산할 수 없어요. 최소 5곳이 필요해요. 제외한 동을 줄여 보세요.</p>"
    : labCard1(labRes) + labCard2(labRes) + labCard3(labRes);
  labRoot.innerHTML = labControls(dist) + main + labCard4() + labCard5() + labNotes(labRes);
  drawLabCharts();
}

// 그래프는 실제 폭을 재서 그려요 (페이지가 숨겨져 있으면 폭이 0이라 나중에 그림)
function drawLabCharts() {
  if (!labRes || labRes.tooFew) return;
  const sc = document.getElementById("chart-scatter");
  if (sc && sc.clientWidth) sc.innerHTML = scatterSVG(labRes, sc.clientWidth);
  const dt = document.getElementById("chart-dots");
  if (dt && dt.clientWidth && labRes.ttest) dt.innerHTML = dotSVG(labRes, dt.clientWidth);
  showPick();
}

// 그래프에서 고른 동의 정보를 그래프 아래 한 줄에 표시 (팝업 대신)
function showPick() {
  if (!labRes || !labRes.rows) return;
  labRoot.querySelectorAll(".pt").forEach(function (g) { g.classList.toggle("is-sel", g.dataset.pt === labPick); });
  const r = labRes.rows.find(function (x) { return x.name === labPick; });
  const si = document.getElementById("info-scatter"), di = document.getElementById("info-dots");
  if (!r) return;
  const predRaw = lab.log ? Math.pow(10, r.pred) : r.pred;
  if (si) {
    si.innerHTML = "<strong>" + r.name + "</strong> · 유동인구 " + num(r.fp) + "명 · 업소 " + r.stores + "곳 · 예상 " + predRaw.toFixed(1) + "곳 · 잔차 " +
      sgn(r.resid, lab.log ? 3 : 1) + (lab.log ? "" : "곳") + ' <span class="' + (r.resid > 0 ? "neg" : "pos") + '">(' + (r.resid > 0 ? "과밀" : "기회") + ")</span>";
  }
  if (di && labRes.ttest) {
    const grp = labRes.ttest.high.indexOf(r.name) !== -1 ? "붐비는 동" : labRes.ttest.low.indexOf(r.name) !== -1 ? "한산한 동" : "가운데 그룹(비교에서 빠짐)";
    di.innerHTML = "<strong>" + r.name + "</strong> · " + grp + " · 업소 1곳당 유동인구 " + num(r.perStore) + "명";
  }
}

if (labRoot) {
  labRoot.addEventListener("click", function (e) {
    const term = e.target.closest("[data-term]");
    if (term) {   // (?) 도움말 펼치기·접기
      const id = term.dataset.term;
      labHelp[id] = !labHelp[id];
      document.getElementById(id).hidden = !labHelp[id];
      term.setAttribute("aria-expanded", String(labHelp[id]));
      return;
    }
    const pt = e.target.closest("[data-pt]");
    if (pt) { labPick = pt.dataset.pt; showPick(); return; }
    const b = e.target.closest("[data-lab]");
    if (!b || b.disabled) return;
    const k = b.dataset.lab;
    if (k === "reset") lab = copyLab(LAB_DEFAULT);
    else if (k === "table") labTableOpen = !labTableOpen;
    else if (k === "year") lab.year = Number(b.dataset.v);
    else if (k === "log") lab.log = b.dataset.v === "true";
    else if (k === "split") lab.split = b.dataset.v;
    else if (k === "district") {
      lab = copyLab(LAB_DEFAULT);
      lab.district = b.dataset.v;
      if (!labHasYear(lab.district, lab.year)) lab.year = 2023;
    }
    renderLab();
  });
  labRoot.addEventListener("change", function (e) {
    const name = e.target.dataset && e.target.dataset.ex;
    if (!name) return;
    if (e.target.checked) lab.exclude.push(name);
    else lab.exclude = lab.exclude.filter(function (n) { return n !== name; });
    renderLab();
  });
  // 마우스를 올리거나 키보드로 점에 가면 정보 표시
  ["mouseover", "focusin"].forEach(function (type) {
    labRoot.addEventListener(type, function (e) {
      const pt = e.target.closest && e.target.closest("[data-pt]");
      if (pt && pt.dataset.pt !== labPick) { labPick = pt.dataset.pt; showPick(); }
    });
  });
  labRoot.addEventListener("keydown", function (e) {
    const pt = e.target.closest && e.target.closest("[data-pt]");
    if (pt && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); labPick = pt.dataset.pt; showPick(); }
  });
  // 화면 폭이 바뀌면 그래프만 다시 그리기
  let resizeTimer = null;
  window.addEventListener("resize", function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(drawLabCharts, 150);
  });
}

// 손익분기점 계산기: 본전 = 올림(고정비 ÷ (가격 − 변동비))
function setupCalculator() {
  const ids = ["cx-fixed", "cx-price", "cx-vc"];
  const inputs = ids.map(function (id) { return document.getElementById(id); });
  const out = document.getElementById("cx-out");
  const how = document.getElementById("cx-how");
  if (!out) return;
  function run() {
    const fixed = Number(inputs[0].value), price = Number(inputs[1].value), vc = Number(inputs[2].value);
    if (!isFinite(fixed) || !isFinite(price) || !isFinite(vc) || inputs.some(function (i) { return i.value === ""; })) {
      out.textContent = "—";
      how.textContent = "세 칸에 숫자를 모두 넣어 주세요.";
      return;
    }
    const cm = price - vc;
    if (cm <= 0) {
      out.textContent = "불가";
      how.textContent = "가격이 변동비보다 커야 본전을 계산할 수 있어요. 지금은 한 잔 팔 때마다 " + won(-cm) + "씩 손해예요.";
      return;
    }
    const raw = fixed / cm;
    out.textContent = num(Math.ceil(raw)) + "잔";
    how.textContent = num(fixed) + " ÷ " + num(cm) + " = " +
      raw.toLocaleString("ko-KR", { maximumFractionDigits: 1 }) + " → 올림해서 " + num(Math.ceil(raw)) + "잔";
  }
  inputs.forEach(function (i) { i.addEventListener("input", run); });
  run();
}

/* =========================================================
   9. 페이지 전환 (해시 라우팅)
   주소 끝의 #home / #play / #research 를 보고 해당 페이지만 보여줘요.
   ========================================================= */
const PAGES = ["home", "play", "research"];

function route() {
  let page = window.location.hash.replace("#", "");
  if (PAGES.indexOf(page) === -1) page = "home";   // 해시가 없거나 모르는 값이면 홈

  PAGES.forEach(function (p) {
    document.getElementById(p).hidden = p !== page;
  });
  document.querySelectorAll("[data-nav]").forEach(function (a) {
    if (a.dataset.nav === page) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  if (page === "play") renderPlay();
  if (page === "research") drawLabCharts();   // 숨겨져 있던 동안 못 그린 그래프 그리기
  window.scrollTo(0, 0);
}

/* ---------- 시작 ---------- */
window.addEventListener("hashchange", route);
renderPreview();
renderLab();
setupCalculator();
document.getElementById("year").textContent = String(new Date().getFullYear());
route();

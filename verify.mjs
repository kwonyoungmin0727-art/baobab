/*
  verify.mjs — 사이트(app.js)의 JavaScript 통계 계산이 Python(scipy) 결과와 같은지 확인

  실행: (본전연구소 폴더에서)  node analysis/verify.mjs
  먼저 py analysis/analyze.py 로 analysis/results.json 을 만들어 두어야 해요.

  방법: app.js 에서 STATS-BEGIN ~ STATS-END 사이 코드만 잘라 내 실행하고,
       analyze.py 의 VARIANTS(연도·로그·동 제외·집단 기준 조합)마다 값을 비교해요.
       소수 셋째 자리까지 같아야 통과(차이 < 0.0005).
*/
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const m = app.match(/\/\* STATS-BEGIN[\s\S]*?\/\* STATS-END \*\//);
if (!m) throw new Error("app.js에서 STATS-BEGIN/STATS-END 표시를 찾지 못했어요.");

const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root, "data", "stats-data.js"), "utf8"), ctx);
vm.runInContext(m[0] + "\n;globalThis.Stats = Stats; globalThis.analyzeDistrict = analyzeDistrict;", ctx);

const results = JSON.parse(fs.readFileSync(path.join(root, "analysis", "results.json"), "utf8"));
const rows = ctx.window.STATS_DATA.districts.jung.rows;
const TOL = 0.0005;
let fail = 0, checked = 0;

function cmp(label, js, py) {
  checked++;
  const ok = Math.abs(js - py) < TOL;
  if (!ok) fail++;
  return `${ok ? "OK  " : "FAIL"} ${label.padEnd(10)} JS ${js.toFixed(4).padStart(12)}  PY ${py.toFixed(4).padStart(12)}`;
}

for (const [key, py] of Object.entries(results.variants)) {
  const [year, tr, split, ex] = key.split("|");
  const js = ctx.analyzeDistrict(rows, { year: Number(year), log: tr === "log", split, exclude: ex ? ex.split(",") : [] });
  console.log(`\n[${key}]  n=${js.n}`);
  const lines = [
    cmp("r", js.pearson.r, py.pearson.r), cmp("p(r)", js.pearson.p, py.pearson.p),
    cmp("rho", js.spearman.rho, py.spearman.rho), cmp("p(rho)", js.spearman.p, py.spearman.p),
    cmp("slope", js.linreg.slope, py.linreg.slope), cmp("intercept", js.linreg.intercept, py.linreg.intercept),
    cmp("R2", js.linreg.r2, py.linreg.r2),
    cmp("t", js.ttest.t, py.ttest.t), cmp("df", js.ttest.df, py.ttest.df), cmp("p(t)", js.ttest.p, py.ttest.p),
    cmp("d", js.ttest.d, py.ttest.d), cmp("U", js.ttest.U, py.ttest.U), cmp("p(U)", js.ttest.pU, py.ttest.pU),
  ];
  py.rows.forEach((pr) => {
    const jr = js.rows.find((r) => r.name === pr.name);
    lines.push(cmp("resid " + pr.name, jr.resid, pr.resid));
  });
  lines.filter((l) => l.startsWith("FAIL") || !l.startsWith("OK   resid")).forEach((l) => console.log("  " + l));
}

// 분석 4: z점수
for (const g of ["jung", "yuseong"]) {
  const items = ctx.window.STATS_DATA.zscore[g];
  const z = ctx.Stats.zscore(items.map((i) => i.fp));
  results.zscore[g].forEach((p, i) => cmp("z", z[i], p.z));
}

console.log(`\n비교 ${checked}개 중 실패 ${fail}개 → ${fail === 0 ? "모두 일치 (소수 셋째 자리)" : "불일치 있음"}`);
process.exit(fail ? 1 : 0);

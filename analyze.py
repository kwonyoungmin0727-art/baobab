"""
analyze.py — 대전 상권 데이터 통계분석 (pandas + scipy)

실행: (본전연구소 폴더에서)  py analysis/analyze.py
만드는 것:
  data/jung_merged.csv        정리된 중구 행정동그룹 표
  analysis/results.json       모든 통계 결과 (사이트 JavaScript 결과와 비교하는 기준값)
  analysis/report.md          보고서에 옮겨 쓸 문장과 표
  analysis/charts/*.png       보고서·포스터용 그래프 (300dpi)
  data/stats-data.js          사이트가 읽는 데이터 (build_data.export_js)

분석 목록
  1. 상관·회귀: 유동인구가 많은 동일수록 휴게음식점도 많을까?
  2. 회귀 잔차: 유동인구에 비해 가게가 너무 많은(과밀) 동 / 적은(기회) 동은?
  3. Welch t검정 + 맨-휘트니 U: 붐비는 동이 업소 1곳당 유동인구도 더 많을까?
  4. 구 안 표준점수: 중구·유성구 동네가 각자 구 안에서 얼마나 붐비는 편일까? (기술통계)
  5. 서구 기술통계: 휴게음식점 분포와 둔산 집중도
"""
import itertools
import json
import math
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import stats

import build_data

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "analysis"
CHARTS = OUT / "charts"


# ---------------------------------------------------------------
# 공통 통계 도우미
# ---------------------------------------------------------------
def cohen_d(a, b):
    """Cohen's d = (평균a − 평균b) ÷ 합동표준편차
    합동표준편차 = √( ((na−1)·sa² + (nb−1)·sb²) ÷ (na+nb−2) )"""
    na, nb = len(a), len(b)
    sa, sb = np.std(a, ddof=1), np.std(b, ddof=1)
    sp = math.sqrt(((na - 1) * sa**2 + (nb - 1) * sb**2) / (na + nb - 2))
    return (np.mean(a) - np.mean(b)) / sp


def mann_whitney_exact(a, b):
    """맨-휘트니 U 정확 순열검정
    두 집단을 합쳐 순위를 매긴 뒤, "a 집단이 될 수 있는 모든 조합"의 U를 전부 계산해서
    실제 U보다 극단적인 경우가 몇 %인지 세요. (사이트 JavaScript와 같은 방법)"""
    pooled = np.concatenate([a, b])
    ranks = stats.rankdata(pooled)               # 동점은 평균순위
    n1, n = len(a), len(pooled)
    u_obs = ranks[:n1].sum() - n1 * (n1 + 1) / 2
    total = math.comb(n, n1)
    if total > 100000:                            # 조합이 너무 많으면 정규근사 (scipy와 같은 방식)
        r = stats.mannwhitneyu(a, b, alternative="two-sided", method="asymptotic")
        return float(u_obs), float(r.pvalue), False
    le = ge = 0
    eps = 1e-9
    for combo in itertools.combinations(range(n), n1):
        u = ranks[list(combo)].sum() - n1 * (n1 + 1) / 2
        if u <= u_obs + eps:
            le += 1
        if u >= u_obs - eps:
            ge += 1
    p = min(1.0, 2 * min(le, ge) / total)
    return float(u_obs), p, True


def strength(r):
    a = abs(r)
    return "약한" if a < 0.3 else ("중간 정도의" if a < 0.5 else "강한")


# ---------------------------------------------------------------
# 분석 1~3 (사이트의 Stats.analyze 와 같은 규칙)
# ---------------------------------------------------------------
def analyze_district(rows, year=2024, log=False, exclude=(), split="median"):
    d = [r for r in rows if r["name"] not in exclude and r.get(f"fp{year}") is not None]
    names = [r["name"] for r in d]
    fp = np.array([r[f"fp{year}"] for r in d], dtype=float)
    st = np.array([r["stores"] for r in d], dtype=float)
    x, y = (np.log10(fp), np.log10(st)) if log else (fp, st)
    n = len(d)

    # 분석 1: 상관·회귀
    pr = stats.pearsonr(x, y)
    sr = stats.spearmanr(x, y)
    lr = stats.linregress(x, y)
    pred = lr.intercept + lr.slope * x

    # 분석 2: 잔차 = 실제 − 예상.  + 면 과밀, − 면 기회
    resid = y - pred
    fp_rank = stats.rankdata(-fp)        # 1 = 유동인구 가장 많음
    res_rank = stats.rankdata(-resid)    # 1 = 가장 과밀

    # 분석 3: 유동인구 순으로 정렬한 뒤 위·아래 집단 나누기
    per_store = fp / st
    order = sorted(range(n), key=lambda i: (-fp[i], names[i]))
    k = n // 2 if split == "median" else n // 3
    hi_idx, lo_idx = order[:k], order[n - k:]
    hi, lo = per_store[hi_idx], per_store[lo_idx]
    tt = stats.ttest_ind(hi, lo, equal_var=False)
    u, up, exact = mann_whitney_exact(hi, lo)

    return {
        "n": n,
        "pearson": {"r": float(pr.statistic), "p": float(pr.pvalue)},
        "spearman": {"rho": float(sr.statistic), "p": float(sr.pvalue)},
        "linreg": {"slope": float(lr.slope), "intercept": float(lr.intercept), "r2": float(lr.rvalue**2)},
        "rows": [{
            "name": names[i], "fp": float(fp[i]), "stores": float(st[i]), "perStore": float(per_store[i]),
            "resid": float(resid[i]), "fpRank": float(fp_rank[i]), "residRank": float(res_rank[i]),
        } for i in range(n)],
        "ttest": {
            "high": [names[i] for i in hi_idx], "low": [names[i] for i in lo_idx],
            "meanHigh": float(np.mean(hi)), "sdHigh": float(np.std(hi, ddof=1)),
            "meanLow": float(np.mean(lo)), "sdLow": float(np.std(lo, ddof=1)),
            "t": float(tt.statistic), "df": float(tt.df), "p": float(tt.pvalue), "d": float(cohen_d(hi, lo)),
            "U": u, "pU": up, "exact": exact,
            "scipyExactP": float(stats.mannwhitneyu(hi, lo, alternative="two-sided", method="exact").pvalue),
        },
    }


def variant_key(year, log, exclude, split):
    """사이트와 결과를 맞춰 볼 때 쓰는 이름 (예: 2024|raw|median|)"""
    return f"{year}|{'log' if log else 'raw'}|{split}|{','.join(sorted(exclude))}"


# 검증용 옵션 조합 (verify.mjs 가 같은 조합을 JavaScript로 계산해서 비교)
VARIANTS = [
    dict(year=2024, log=False, exclude=[], split="median"),
    dict(year=2023, log=False, exclude=[], split="median"),
    dict(year=2024, log=True, exclude=[], split="tertile"),
    dict(year=2024, log=False, exclude=["문화동"], split="median"),
    dict(year=2023, log=True, exclude=["문화동", "은행선화동"], split="tertile"),
]


# ---------------------------------------------------------------
# 분석 4, 5
# ---------------------------------------------------------------
def zscores(items):
    """z점수 = (값 − 구 평균) ÷ 구 표본표준편차.  0이면 구 평균, +1이면 평균보다 표준편차 1개만큼 많음"""
    v = np.array([i["fp"] for i in items], dtype=float)
    z = (v - v.mean()) / v.std(ddof=1)
    rank = stats.rankdata(-v)
    return [{"name": i["name"], "fp": i["fp"], "z": float(zz), "rank": float(rk)} for i, zz, rk in zip(items, z, rank)]


def seo_summary(seo_rows):
    total = sum(r["stores"] for r in seo_rows)
    dunsan = sum(r["stores"] for r in seo_rows if r["name"].startswith("둔산"))
    return {"total": total, "dunsan": dunsan, "share": dunsan / total,
            "mean": float(np.mean([r["stores"] for r in seo_rows])), "n": len(seo_rows)}


# ---------------------------------------------------------------
# 게임 상권 3곳 고르기 (기본 옵션: 2024, 원래 값)
# ---------------------------------------------------------------
def pick_game(res):
    rows = res["rows"]
    n = len(rows)
    by_fp = sorted(rows, key=lambda r: r["fpRank"])
    # (a) 유동인구 상위 3위 안에서 잔차가 + 인 동 중 가장 붐비는 곳
    a = next(r for r in by_fp if r["resid"] > 0 and r["fpRank"] <= 3)
    # (b) 유동인구 중간(전체를 셋으로 나눈 가운데) 중 잔차가 가장 − 인 곳
    lo_r, hi_r = n / 3, 2 * n / 3
    mids = [r for r in rows if lo_r < r["fpRank"] <= hi_r and r["resid"] < 0]
    b = min(mids, key=lambda r: r["resid"])
    # (c) 유동인구 하위 3분의 1 중 가장 적은 곳
    c = by_fp[-1]
    return [
        {"name": a["name"], "role": "crowded", "reason": f"유동인구 {int(a['fpRank'])}위인데 잔차가 +{a['resid']:.1f}곳 (과밀)"},
        {"name": b["name"], "role": "opportunity", "reason": f"유동인구 {int(b['fpRank'])}위(중간)이고 잔차가 {b['resid']:.1f}곳 (기회)"},
        {"name": c["name"], "role": "quiet", "reason": f"유동인구 {int(c['fpRank'])}위(최하위)"},
    ]


# ---------------------------------------------------------------
# 그래프 (300dpi, 한글 폰트)
# ---------------------------------------------------------------
def place_labels(fig, ax, xs, ys, names, order, fontsize=9):
    """점 이름 라벨이 서로·점과 겹치지 않는 자리를 찾아 붙이기
    가까운 자리(오른쪽 위, 왼쪽 위 …)부터 차례로 시도하고, 멀리 둘 때는 점과 선으로 이어요."""
    fig.canvas.draw()
    rend = fig.canvas.get_renderer()
    pts = ax.transData.transform(np.column_stack([xs, ys]))
    rad = 6 * fig.dpi / 72
    taken = []
    near = [(6, 3, "left", "bottom"), (-6, 3, "right", "bottom"), (6, -3, "left", "top"), (-6, -3, "right", "top"),
            (0, 8, "center", "bottom"), (0, -8, "center", "top")]
    far = [(dx, dy, ha, va) for dist in (18, 30, 42, 56, 72) for dx, dy, ha, va in
           [(dist, dist * 0.6, "left", "bottom"), (-dist, dist * 0.6, "right", "bottom"),
            (dist, -dist * 0.6, "left", "top"), (-dist, -dist * 0.6, "right", "top"),
            (0, dist, "center", "bottom"), (0, -dist, "center", "top"),
            (dist * 1.4, 0, "left", "center"), (-dist * 1.4, 0, "right", "center")]]
    axbox = ax.get_window_extent(rend)
    cands = near + far
    for i in order:
        for k, (dx, dy, ha, va) in enumerate(cands):
            t = ax.annotate(names[i], (xs[i], ys[i]), xytext=(dx, dy), textcoords="offset points",
                            ha=ha, va=va, fontsize=fontsize)
            bb = t.get_window_extent(rend).expanded(1.04, 1.1)
            hit_label = any(bb.overlaps(o) for o in taken)
            hit_point = any(bb.x0 - rad < px < bb.x1 + rad and bb.y0 - rad < py < bb.y1 + rad for px, py in pts)
            inside = axbox.x0 <= bb.x0 and bb.x1 <= axbox.x1 and axbox.y0 <= bb.y0 and bb.y1 <= axbox.y1
            if not hit_label and not hit_point and inside:
                taken.append(bb)
                if k >= len(near):   # 멀리 놓은 라벨은 점과 가는 선으로 이어 주기
                    cx, cy = (bb.x0 + bb.x1) / 2, (bb.y0 + bb.y1) / 2
                    px, py = pts[i]
                    # 선이 글자 상자 가장자리에서 멈추도록 상자 쪽 끝을 살짝 당겨요
                    fx = cx + (px - cx) * min(1, (bb.width / 2) / max(abs(px - cx), 1e-9)) if abs(px - cx) > bb.width / 2 else px
                    fy = cy + (py - cy) * min(1, (bb.height / 2) / max(abs(py - cy), 1e-9)) if abs(py - cy) > bb.height / 2 else cy
                    inv = ax.transData.inverted()
                    (lx0, ly0), (lx1, ly1) = inv.transform([(px, py), (fx, fy)])
                    ax.plot([lx0, lx1], [ly0, ly1], color="#8b919c", linewidth=0.6, zorder=2)
                break
            if k == len(cands) - 1:   # 빈자리가 전혀 없으면 그래도 이름은 남겨요
                print(f"  (라벨 자리 부족: {names[i]})")
                taken.append(bb)
                break
            t.remove()
def make_charts(res, z_j, z_y, rows_all):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    plt.rcParams["font.family"] = "Malgun Gothic"     # 윈도우 기본 한글 폰트
    plt.rcParams["axes.unicode_minus"] = False        # − 기호 깨짐 방지
    CHARTS.mkdir(exist_ok=True)
    GREEN, RED, GRAY, BLUE, INK = "#1f9d55", "#d64545", "#8b919c", "#3b6fd8", "#1b1c1f"

    def style(ax):
        for s in ("top", "right"):
            ax.spines[s].set_visible(False)
        ax.grid(axis="y", color="#e6e6e6", linewidth=0.8)
        ax.set_axisbelow(True)

    rows = res["rows"]
    # 1) 산점도 + 회귀선
    fig, ax = plt.subplots(figsize=(7, 5))
    style(ax)
    x = np.array([r["fp"] for r in rows]); y = np.array([r["stores"] for r in rows])
    ax.scatter(x / 10000, y, s=46, color=INK, zorder=3)
    xs = np.linspace(x.min(), x.max(), 50)
    lr = res["linreg"]
    ax.plot(xs / 10000, lr["intercept"] + lr["slope"] * xs, color=GREEN, linewidth=2)
    ax.set_xlabel("일평균 유동인구 (만 명, 2024)")
    ax.set_ylabel("휴게음식점 수 (곳)")
    ax.set_title(f"중구 {res['n']}개 행정동그룹: 유동인구와 휴게음식점 수\n"
                 f"r = {res['pearson']['r']:.3f}, p = {res['pearson']['p']:.3f}, R² = {lr['r2']:.3f}", fontsize=12)
    ax.set_xlim(0, x.max() / 10000 * 1.12)
    ax.set_ylim(0, y.max() * 1.12)
    order = sorted(range(len(rows)), key=lambda i: -abs(rows[i]["resid"]))
    place_labels(fig, ax, x / 10000, y, [r["name"] for r in rows], order)
    fig.tight_layout(); fig.savefig(CHARTS / "1_scatter_regression.png", dpi=300); plt.close(fig)

    # 2) 잔차 막대
    srt = sorted(rows, key=lambda r: r["resid"])
    fig, ax = plt.subplots(figsize=(7, 5.5))
    ax.barh([r["name"] for r in srt], [r["resid"] for r in srt],
            color=[RED if r["resid"] > 0 else GREEN for r in srt], height=0.6)
    ax.axvline(0, color=INK, linewidth=1)
    for s in ("top", "right"):
        ax.spines[s].set_visible(False)
    ax.set_xlabel("잔차 = 실제 업소 수 - 유동인구로 예상한 업소 수 (곳)")
    ax.set_title("유동인구에 비해 과밀한 동(빨강) vs 기회의 동(초록)", fontsize=12)
    fig.tight_layout(); fig.savefig(CHARTS / "2_residuals.png", dpi=300); plt.close(fig)

    # 3) t검정 dot plot
    t = res["ttest"]
    per = {r["name"]: r["perStore"] for r in rows}
    fig, ax = plt.subplots(figsize=(6, 5))
    style(ax)
    dx_all, dy_all, nm_all = [], [], []
    # 두 집단은 "붐빔/한산"일 뿐 과밀·기회가 아니라서 같은 중립색 점 + 초록 평균선
    for i, grp in enumerate([t["high"], t["low"]]):
        vals = [per[nm] for nm in grp]
        jitter = np.linspace(-0.12, 0.12, len(vals))
        ax.scatter(i + jitter, vals, s=50, color=INK, zorder=3)
        ax.hlines(np.mean(vals), i - 0.25, i + 0.25, color=GREEN, linewidth=2)
        ax.annotate(f"평균 {np.mean(vals):,.0f}명", (i + 0.27, np.mean(vals)), va="center", fontsize=8, color=GREEN)
        dx_all += list(i + jitter); dy_all += vals; nm_all += list(grp)
    ax.set_xticks([0, 1], [f"유동인구 상위 절반 (n={len(t['high'])})", f"유동인구 하위 절반 (n={len(t['low'])})"])
    ax.set_xlim(-0.7, 1.8)
    ax.set_ylim(0, max(dy_all) * 1.15)
    place_labels(fig, ax, np.array(dx_all), np.array(dy_all), nm_all, range(len(nm_all)), fontsize=8)
    ax.set_ylabel("업소 1곳당 일평균 유동인구 (명)")
    ax.set_title(f"Welch t = {t['t']:.3f}, df = {t['df']:.2f}, p = {t['p']:.3f}  |  U = {t['U']:.0f}, p = {t['pU']:.3f}", fontsize=11)
    fig.tight_layout(); fig.savefig(CHARTS / "3_ttest_dotplot.png", dpi=300); plt.close(fig)

    # 4) 구별 z점수
    allz = [(f"{r['name']}", r["z"], BLUE if g == "유성구" else GREEN) for g, zs in (("중구", z_j), ("유성구", z_y))
            for r in sorted(zs, key=lambda r: -r["z"])]
    fig, ax = plt.subplots(figsize=(7, 8))
    names = [a[0] for a in allz][::-1]
    ax.barh(names, [a[1] for a in allz][::-1], color=[a[2] for a in allz][::-1], height=0.65)
    ax.axvline(0, color=INK, linewidth=1)
    for s in ("top", "right"):
        ax.spines[s].set_visible(False)
    from matplotlib.patches import Patch
    ax.legend(handles=[Patch(color=GREEN, label="중구 (2024)"), Patch(color=BLUE, label="유성구 (2023)")], loc="lower right", frameon=False)
    ax.set_xlabel("구 안 표준점수 z (0 = 그 구의 평균)")
    ax.set_title("구 안에서 얼마나 붐비는 편일까? (원래 숫자는 비교하지 않음)", fontsize=12)
    fig.tight_layout(); fig.savefig(CHARTS / "4_district_zscores.png", dpi=300); plt.close(fig)


# ---------------------------------------------------------------
# 보고서
# ---------------------------------------------------------------
def p_text(p):
    return "p<0.001" if p < 0.001 else f"p={p:.3f}"


def write_report(d, res, z_j, z_y, seo, picks, verdict):
    rows = res["rows"]
    pr, sr, lr, t = res["pearson"], res["spearman"], res["linreg"], res["ttest"]
    sig = pr["p"] < 0.05
    est = [m for m in d["mapping"].to_dict("records") if m["확실도"] == "추정"]
    crowded = sorted([r for r in rows if r["resid"] > 0], key=lambda r: -r["resid"])
    chance = sorted([r for r in rows if r["resid"] < 0], key=lambda r: r["resid"])
    gap = sorted(rows, key=lambda r: -abs(r["fpRank"] - r["residRank"]))[:4]

    L = []
    L.append("# 대전 상권 데이터 통계분석 보고서\n")
    L.append("## 1. 데이터와 방법\n")
    L.append("| 항목 | 내용 |\n|---|---|")
    L.append("| 유동인구 | 대전광역시 중구_행정동별 월별 일평균 유동인구 정보(공공데이터포털): 2023·2024년 / 대전광역시 유성구_행정동별 일평균 유동인구 데이터(공공데이터포털): 2023년 |")
    L.append("| 휴게음식점 | 대전광역시 중구_휴게음식점(공공데이터포털), 대전광역시 서구_휴게음식점 현황(공공데이터포털): 현재 영업 중 업소 |")
    L.append(f"| 분석 단위 | 중구 행정동그룹 {res['n']}개 (행정동 17개를 1동·2동 합쳐 14개 그룹으로) |")
    L.append("| 매칭 방법 | 법정동(주소) 업소 수를 `data/jung_dong_mapping.csv` 매칭표로 행정동그룹에 합산. 문화·태평·유천은 1동+2동 유동인구 합계, 은행선화동은 법정동 은행동+선화동 |")
    L.append(f"| 매칭 안 된 법정동 | {'없음' if d['unmatched'].empty else d['unmatched'].to_dict('records')} |")
    L.append(f"| 추정 매칭 | {', '.join(m['법정동'] + '→' + m['행정동그룹'] for m in est)} |")
    L.append("| 도구 | Python pandas, scipy (유의수준 0.05, 양측검정). 사이트에서는 같은 계산을 JavaScript로 다시 실행 |\n")

    L.append("### 정리된 데이터 (2024년 기준)\n")
    L.append("| 행정동그룹 | 유동인구 2023 | 유동인구 2024 | 휴게음식점 | 1만 명당 업소 | 업소당 유동인구 | 잔차 |\n|---|---:|---:|---:|---:|---:|---:|")
    for r in sorted(rows, key=lambda r: r["fpRank"]):
        mm =d["jung"][d["jung"]["행정동그룹"] == r["name"]].iloc[0]
        L.append(f"| {r['name']}{' (추정)' if mm['확실도'] == '추정' else ''} | {int(mm['일평균유동인구_2023']):,} | {int(r['fp']):,} | {int(r['stores'])} | "
                 f"{mm['유동인구1만명당_업소수']:.2f} | {r['perStore']:,.0f} | {r['resid']:+.1f} |")

    L.append("\n## 2. 분석 1: 상관·회귀분석\n")
    L.append("| n | 피어슨 r | p | 스피어만 ρ | p | 회귀식 | R² |\n|---:|---:|---:|---:|---:|---|---:|")
    L.append(f"| {res['n']} | {pr['r']:.3f} | {pr['p']:.3f} | {sr['rho']:.3f} | {sr['p']:.3f} | 업소 수 = {lr['intercept']:.2f} + {lr['slope']*10000:.3f} × (유동인구 ÷ 1만) | {lr['r2']:.3f} |\n")
    L.append(f"**보고서용 문장**: 중구 {res['n']}개 행정동그룹의 2024년 일평균 유동인구와 휴게음식점 수의 피어슨 상관계수는 "
             f"r={pr['r']:.3f}({p_text(pr['p'])})로 {strength(pr['r'])} {'양의' if pr['r'] > 0 else '음의'} 상관이 나타났으며, "
             f"{'통계적으로 유의했다' if sig else '통계적으로 유의하지 않았다'}. 순위 기반 스피어만 상관계수는 ρ={sr['rho']:.3f}({p_text(sr['p'])})였고, "
             f"회귀모형은 업소 수 변동의 {lr['r2']*100:.1f}%를 설명했다(R²={lr['r2']:.3f}).\n")
    L.append(f"**쉬운 해석**: 유동인구가 1만 명 많은 동은 휴게음식점이 평균 {lr['slope']*10000:.1f}곳 더 많았어요. "
             f"{'사람이 많은 곳에 가게도 몰려 있다는 뜻이에요.' if sig and pr['r'] > 0 else '하지만 이 관계는 우연일 가능성을 배제할 만큼 뚜렷하지 않아요.'}\n")

    L.append("## 3. 분석 2: 회귀 잔차 (과밀 동 vs 기회의 동)\n")
    L.append("| 행정동그룹 | 유동인구 순위 | 실제 업소 | 예상 업소 | 잔차 | 잔차 순위(1=가장 과밀) |\n|---|---:|---:|---:|---:|---:|")
    for r in sorted(rows, key=lambda r: -r["resid"]):
        L.append(f"| {r['name']} | {r['fpRank']:.0f} | {r['stores']:.0f} | {r['stores'] - r['resid']:.1f} | {r['resid']:+.1f} | {r['residRank']:.0f} |")
    L.append(f"\n**보고서용 문장**: 회귀식으로 예상한 업소 수보다 실제 업소가 가장 많은 과밀 동은 "
             f"{', '.join(f'{r['name']}(+{r['resid']:.1f})' for r in crowded[:3])}였고, 예상보다 업소가 적은 기회의 동은 "
             f"{', '.join(f'{r['name']}({r['resid']:.1f})' for r in chance[:3])}였다. "
             f"유동인구 순위와 잔차 순위의 차이가 큰 동은 {', '.join(f'{r['name']}(유동인구 {r['fpRank']:.0f}위·과밀 {r['residRank']:.0f}위)' for r in gap)}였다.\n")
    L.append("**쉬운 해석**: 유동인구가 많다고 가게 수가 '적당한' 것은 아니에요. 같은 유동인구라도 경쟁 가게가 예상보다 많은 동이 있고, 적은 동이 있어요.\n")

    L.append("## 4. 분석 3: 붐비는 동 vs 한산한 동 (업소 1곳당 유동인구)\n")
    L.append("| 집단 | n | 평균 | 표준편차 | 포함 동 |\n|---|---:|---:|---:|---|")
    L.append(f"| 유동인구 상위 절반 | {len(t['high'])} | {t['meanHigh']:,.0f} | {t['sdHigh']:,.0f} | {', '.join(t['high'])} |")
    L.append(f"| 유동인구 하위 절반 | {len(t['low'])} | {t['meanLow']:,.0f} | {t['sdLow']:,.0f} | {', '.join(t['low'])} |\n")
    L.append("| Welch t | 자유도 | p | Cohen's d | 맨-휘트니 U | p (정확검정) |\n|---:|---:|---:|---:|---:|---:|")
    L.append(f"| {t['t']:.3f} | {t['df']:.2f} | {t['p']:.3f} | {t['d']:.3f} | {t['U']:.0f} | {t['pU']:.3f} |\n")
    L.append(f"**보고서용 문장**: 유동인구 중앙값을 기준으로 나눈 상위 집단(n={len(t['high'])})과 하위 집단(n={len(t['low'])})의 업소 1곳당 일평균 유동인구는 "
             f"각각 {t['meanHigh']:,.0f}명(SD={t['sdHigh']:,.0f}), {t['meanLow']:,.0f}명(SD={t['sdLow']:,.0f})이었다. "
             f"Welch t검정 결과 t({t['df']:.2f})={t['t']:.3f}, {p_text(t['p'])}, Cohen's d={t['d']:.3f}로 "
             f"{'유의한 차이가 있었다' if t['p'] < 0.05 else '유의한 차이가 없었다'}. 표본이 작아 함께 실시한 맨-휘트니 U검정(정확검정)에서도 "
             f"U={t['U']:.0f}, {p_text(t['pU'])}로 {'같은 결론' if (t['p'] < 0.05) == (t['pU'] < 0.05) else '다른 결론'}이었다.\n")
    L.append(f"**쉬운 해석**: 붐비는 동의 가게 1곳은 평균 {t['meanHigh']:,.0f}명, 한산한 동의 가게 1곳은 {t['meanLow']:,.0f}명을 나눠 가져요. "
             f"{'이 차이는 우연으로 보기 어려워요.' if t['p'] < 0.05 else '차이는 있지만 우연으로 생길 수 있는 수준이라, 붐비는 동이라고 가게 1곳이 받는 손님이 확실히 더 많다고 말할 수 없어요.'} "
             f"단, 집단마다 {len(t['high'])}곳뿐이라 결론이 쉽게 흔들릴 수 있어요.\n")

    L.append("## 5. 분석 4: 구 안 표준점수 (기술통계)\n")
    L.append("중구(2024)와 유성구(2023)는 집계 기관과 방식이 달라 원래 숫자를 비교하지 않고, 각 구 안에서의 z점수와 순위만 비교했다.\n")
    L.append("| 구 | 가장 붐비는 동 (z) | 가장 한산한 동 (z) |\n|---|---|---|")
    for g, zs in (("중구", z_j), ("유성구", z_y)):
        s = sorted(zs, key=lambda r: -r["z"])
        L.append(f"| {g} | {s[0]['name']} ({s[0]['z']:+.2f}) | {s[-1]['name']} ({s[-1]['z']:+.2f}) |")
    L.append("\n**쉬운 해석**: z점수가 +2면 그 구에서 '아주 붐비는 편', 0이면 '보통'이에요. 유성구 온천2동처럼 한 동네만 유난히 붐비는 구도 있어요.\n")

    L.append("## 6. 분석 5: 서구 휴게음식점 분포 (기술통계)\n")
    L.append(f"서구 {seo['n']}개 행정동의 휴게음식점은 총 {seo['total']}곳이며, 둔산1·2·3동에 {seo['dunsan']}곳({seo['share']*100:.1f}%)이 모여 있다"
             f"(동별 평균 {seo['mean']:.1f}곳). 서구는 유동인구 인원수 자료가 없어 검정은 하지 않았다.\n")

    L.append("## 7. 가설 판정\n")
    L.append(f"**판정: {verdict['label']}**\n")
    for line in verdict["reasons"]:
        L.append(f"- {line}")
    L.append("")

    L.append("## 8. 게임 상권으로 고른 동\n")
    for p in picks:
        L.append(f"- **{p['name']}** ({ {'crowded': '과밀', 'opportunity': '기회', 'quiet': '한산'}[p['role']] }): {p['reason']}")
    L.append("")

    L.append("## 9. 한계와 후속 연구\n")
    L.append("- 상관은 인과가 아니다. 유동인구가 가게를 늘린 것인지, 가게가 사람을 모은 것인지는 이 자료로 알 수 없다.")
    L.append("- 중구와 유성구 유동인구는 제공 기관·집계 방식이 달라 크기를 직접 비교할 수 없다(분석 4는 z점수로만 비교).")
    L.append("- 휴게음식점에는 카페 외에 패스트푸드, 아이스크림, 제과점 등이 포함된다.")
    L.append("- 휴게음식점 수는 현재 영업 기준, 유동인구는 2023~2024년 평균으로 시점이 완전히 같지 않다.")
    L.append(f"- 중구 표본이 {res['n']}개로 작아, 한두 동을 빼면 결과가 크게 달라질 수 있다(사이트의 '동 제외' 실험 참고).")
    L.append(f"- 산성동·석교동 그룹의 법정동 매칭({', '.join(m['법정동'] for m in est)})은 추정이다.")
    L.append("- 후속 연구: 서구 행정동별 유동인구 오픈 API 자료로 분석 1~3을 서구에 확장하고, 인허가 개업·폐업 자료로 카페 생존 분석(폐업률 비교)을 한다.")
    (OUT / "report.md").write_text("\n".join(L) + "\n", encoding="utf-8")


def judge(res):
    """가설 판정
    가설 ① 유동인구가 많은 동에는 휴게음식점도 많이 몰린다 → 분석 1에서 유의한 양의 상관이면 지지
    가설 ② 붐비는 동이라고 업소 1곳당 유동인구가 더 많지 않다 → 분석 3에서 유의한 차이가 없으면 지지"""
    pr, t = res["pearson"], res["ttest"]
    h1 = pr["p"] < 0.05 and pr["r"] > 0
    h2 = not (t["p"] < 0.05 and t["meanHigh"] > t["meanLow"])
    reasons = [
        f"가설 ① '사람 많은 동에 가게도 몰린다': {'지지' if h1 else '지지되지 않음'} (r={pr['r']:.3f}, {p_text(pr['p'])})",
        f"가설 ② '붐빈다고 가게 1곳당 손님이 더 많지 않다': {'지지' if h2 else '기각'} (Welch {p_text(t['p'])}, 맨-휘트니 {p_text(t['pU'])})",
    ]
    if h2 and t["p"] >= 0.05:
        reasons.append("단, '차이가 없다'는 결론은 표본이 작아 차이를 찾아낼 힘(검정력)이 약했을 가능성도 함께 고려해야 한다.")
    label = "지지" if h1 and h2 else ("부분 지지" if h1 or h2 else "기각")
    return {"label": label, "h1": h1, "h2": h2, "reasons": reasons}


def main():
    d = build_data.build_all()
    build_data.save_merged(d)
    jung_rows = [{"name": r["행정동그룹"], "fp2023": float(r["일평균유동인구_2023"]), "fp2024": float(r["일평균유동인구_2024"]),
                  "stores": float(r["휴게음식점수"])} for _, r in d["jung"].iterrows()]

    res = analyze_district(jung_rows)
    variants = {variant_key(**v): analyze_district(jung_rows, **v) for v in VARIANTS}
    z_j = zscores([{"name": r["행정동"], "fp": float(r["일평균유동인구_2024"])} for _, r in d["jung_admin"].iterrows()])
    z_y = zscores([{"name": r["행정동"], "fp": float(r["일평균유동인구_2023"])} for _, r in d["yuseong"].iterrows()])
    seo = seo_summary([{"name": r["행정동"], "stores": int(r["휴게음식점수"])} for _, r in d["seo"].iterrows()])
    picks = pick_game(res)
    verdict = judge(res)

    results = {"default": res, "variants": variants, "zscore": {"jung": z_j, "yuseong": z_y},
               "seo": seo, "gamePicks": picks, "verdict": verdict}
    (OUT / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    build_data.export_js(d, results)
    write_report(d, res, z_j, z_y, seo, picks, verdict)
    make_charts(res, z_j, z_y, jung_rows)

    pr, t = res["pearson"], res["ttest"]
    print(f"n={res['n']}  r={pr['r']:.3f} p={pr['p']:.4f}  rho={res['spearman']['rho']:.3f} p={res['spearman']['p']:.4f}  R2={res['linreg']['r2']:.3f}")
    print(f"t={t['t']:.3f} df={t['df']:.3f} p={t['p']:.4f} d={t['d']:.3f} U={t['U']} pU={t['pU']:.4f} (scipy exact {t['scipyExactP']:.4f})")
    for r in sorted(res["rows"], key=lambda r: r["fpRank"]):
        print(f"  {r['name']:6s} fp#{r['fpRank']:4.1f} resid={r['resid']:+7.2f} resid#{r['residRank']:4.1f} perStore={r['perStore']:8.1f}")
    print("seo:", seo)
    print("picks:", picks)
    print("verdict:", verdict)


if __name__ == "__main__":
    main()

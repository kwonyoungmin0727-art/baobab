"""
build_data.py — 원본 CSV를 분석하기 좋은 모양으로 정리하고, 사이트용 data/stats-data.js 로 내보내요.

실행: (본전연구소 폴더에서)  py analysis/build_data.py
     보통은 analyze.py 를 실행하면 이 파일의 함수도 함께 실행돼요.

[왜 정리가 필요할까?]
- 유동인구 자료는 "행정동"(주민센터 단위), 휴게음식점 자료는 "법정동"(주소 단위)으로 되어 있어요.
  단위가 다르면 그대로 합칠 수 없어서, data/jung_dong_mapping.csv 매칭표로
  법정동 → "행정동그룹" 으로 바꾼 뒤 합쳐요.
- 문화1동·문화2동처럼 행정동이 나뉜 곳은 유동인구를 더해서 하나의 그룹(문화동)으로 만들어요.

[주의]
- 중구와 유성구 유동인구는 제공 기관과 집계 방식이 달라요. 숫자 크기를 직접 비교하지 말고
  구 안에서의 z점수나 순위로만 비교해야 해요. (분석 4)
- 휴게음식점 = 카페뿐 아니라 패스트푸드, 아이스크림, 제과점 등도 포함된 업종이에요.
- 휴게음식점 수는 현재 영업 중인 업소 기준, 유동인구는 2023~2024년 평균이라 시점이 완전히 같지 않아요.
"""
import json
from datetime import date
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
FP_CSV = DATA / "대전_행정동별_유동인구_요약.csv"
STORE_CSV = DATA / "대전_휴게음식점_업소수.csv"
MAP_CSV = DATA / "jung_dong_mapping.csv"
MERGED_CSV = DATA / "jung_merged.csv"
JS_OUT = DATA / "stats-data.js"
RESULTS_JSON = ROOT / "analysis" / "results.json"

# (나중에 추가할 파일) 서구 행정동별 유동인구. 열: 구, 행정동, 일평균유동인구_2023, 일평균유동인구_2024
# 이 파일을 data 폴더에 넣고 analyze.py 를 다시 실행하면 사이트에서 서구도 분석 1~3을 할 수 있어요.
SEO_FP_CSV = DATA / "대전_서구_유동인구.csv"

# 중구 행정동 → 행정동그룹 (1동·2동으로 나뉜 곳을 하나로 합치기)
ADMIN_TO_GROUP = {
    "문화1동": "문화동", "문화2동": "문화동",
    "태평1동": "태평동", "태평2동": "태평동",
    "유천1동": "유천동", "유천2동": "유천동",
}


def load_raw():
    """원본 CSV 두 개 읽기 (UTF-8 BOM 이라 encoding='utf-8-sig')"""
    fp = pd.read_csv(FP_CSV, encoding="utf-8-sig")
    st = pd.read_csv(STORE_CSV, encoding="utf-8-sig")
    return fp, st


def add_ratios(df):
    """2024년 기준 비율 두 가지 추가
    - 유동인구1만명당_업소수 = 휴게음식점수 ÷ (일평균유동인구_2024 ÷ 10000)  → 클수록 경쟁이 빽빽
    - 업소1곳당_유동인구   = 일평균유동인구_2024 ÷ 휴게음식점수           → 클수록 가게 1곳이 나눠 갖는 사람이 많음
    """
    df["유동인구1만명당_업소수"] = df["휴게음식점수"] / (df["일평균유동인구_2024"] / 10000)
    df["업소1곳당_유동인구"] = df["일평균유동인구_2024"] / df["휴게음식점수"]
    return df


def build_jung(fp, st):
    """중구: 법정동 업소 수를 행정동그룹으로 모으고 유동인구와 합치기"""
    jfp = fp[fp["구"] == "중구"].copy()
    jfp["행정동그룹"] = jfp["행정동"].map(lambda d: ADMIN_TO_GROUP.get(d, d))
    fp_g = jfp.groupby("행정동그룹")[["일평균유동인구_2023", "일평균유동인구_2024"]].sum()
    admin_list = jfp.groupby("행정동그룹")["행정동"].apply(lambda s: "+".join(s))

    mapping = pd.read_csv(MAP_CSV, encoding="utf-8-sig")
    jst = st[st["구"] == "중구"].merge(mapping, left_on="동", right_on="법정동", how="left")

    # 매칭이 안 된 법정동은 버리지 않고 따로 모아 둬요
    bad = jst["행정동그룹"].isna() | ~jst["행정동그룹"].isin(fp_g.index)
    unmatched = jst[bad][["동", "휴게음식점수"]].rename(columns={"동": "법정동"})
    ok = jst[~bad]

    st_g = ok.groupby("행정동그룹").agg(
        휴게음식점수=("휴게음식점수", "sum"),
        법정동=("동", lambda s: "+".join(s)),
        확실도=("확실도", lambda s: "추정" if (s == "추정").any() else "확실"),
    )
    merged = fp_g.join(st_g, how="inner")
    merged["행정동"] = admin_list
    no_store_groups = sorted(set(fp_g.index) - set(st_g.index))
    merged = add_ratios(merged.reset_index())
    merged = merged.sort_values("일평균유동인구_2024", ascending=False).reset_index(drop=True)
    return merged, mapping, unmatched, no_store_groups


def build_seo(fp, st):
    """서구: 업소 수만 있음. 서구 유동인구 파일이 있으면 행정동 이름으로 합쳐요(이미 같은 행정동 단위)."""
    seo = st[st["구"] == "서구"][["동", "휴게음식점수"]].rename(columns={"동": "행정동"}).copy()
    if SEO_FP_CSV.exists():
        sfp = pd.read_csv(SEO_FP_CSV, encoding="utf-8-sig")
        seo = seo.merge(sfp[["행정동", "일평균유동인구_2023", "일평균유동인구_2024"]], on="행정동", how="left")
    return seo.reset_index(drop=True)


def build_all():
    fp, st = load_raw()
    jung, mapping, unmatched, no_store = build_jung(fp, st)
    seo = build_seo(fp, st)
    yuseong = fp[fp["구"] == "유성구"][["행정동", "일평균유동인구_2023"]].reset_index(drop=True)
    jung_admin = fp[fp["구"] == "중구"][["행정동", "일평균유동인구_2023", "일평균유동인구_2024"]].reset_index(drop=True)
    return {
        "jung": jung, "mapping": mapping, "unmatched": unmatched, "no_store": no_store,
        "seo": seo, "yuseong": yuseong, "jung_admin": jung_admin,
    }


def save_merged(d):
    cols = ["행정동그룹", "일평균유동인구_2023", "일평균유동인구_2024", "휴게음식점수",
            "유동인구1만명당_업소수", "업소1곳당_유동인구", "행정동", "법정동", "확실도"]
    d["jung"][cols].round(3).to_csv(MERGED_CSV, index=False, encoding="utf-8-sig")


def _num(v):
    """pandas 숫자를 JSON용 숫자로 (빈칸은 None)"""
    if pd.isna(v):
        return None
    f = float(v)
    return int(f) if f.is_integer() else f


def export_js(d, results=None):
    """사이트가 fetch 없이 읽을 수 있도록 window.STATS_DATA = {...} 형태의 JS 파일로 저장"""
    if results is None and RESULTS_JSON.exists():
        results = json.loads(RESULTS_JSON.read_text(encoding="utf-8"))

    def rows_jung():
        return [{
            "name": r["행정동그룹"], "fp2023": _num(r["일평균유동인구_2023"]), "fp2024": _num(r["일평균유동인구_2024"]),
            "stores": _num(r["휴게음식점수"]), "admin": r["행정동"], "legal": r["법정동"], "certainty": r["확실도"],
        } for _, r in d["jung"].iterrows()]

    seo_rows = []
    for _, r in d["seo"].iterrows():
        row = {"name": r["행정동"], "stores": _num(r["휴게음식점수"])}
        if "일평균유동인구_2024" in d["seo"].columns:
            row["fp2023"] = _num(r["일평균유동인구_2023"])
            row["fp2024"] = _num(r["일평균유동인구_2024"])
        seo_rows.append(row)

    out = {
        "generated": date.today().isoformat(),
        "sources": {
            "footTraffic": ["대전광역시 중구_행정동별 월별 일평균 유동인구 정보(공공데이터포털)",
                            "대전광역시 유성구_행정동별 일평균 유동인구 데이터(공공데이터포털)"],
            "stores": ["대전광역시 서구_휴게음식점 현황(공공데이터포털)",
                       "대전광역시 중구_휴게음식점(공공데이터포털)"],
        },
        # 분석 1~3에 쓰는 구 목록. 서구에 유동인구가 생기면 seo 에도 fp2023/fp2024 가 들어가 자동으로 분석 대상이 돼요.
        "districts": {
            "jung": {"label": "중구", "unit": "행정동그룹", "rows": rows_jung()},
            "seo": {"label": "서구", "unit": "행정동", "rows": seo_rows},
        },
        # 분석 4: 구 안 표준점수 (원래 행정동 단위)
        "zscore": {
            "jung": [{"name": r["행정동"], "fp": _num(r["일평균유동인구_2024"])} for _, r in d["jung_admin"].iterrows()],
            "yuseong": [{"name": r["행정동"], "fp": _num(r["일평균유동인구_2023"])} for _, r in d["yuseong"].iterrows()],
        },
        "mapping": [{"legal": r["법정동"], "group": r["행정동그룹"], "certainty": r["확실도"], "memo": r["메모"]}
                    for _, r in d["mapping"].iterrows()],
        "unmatched": [{"legal": r["법정동"], "stores": _num(r["휴게음식점수"])} for _, r in d["unmatched"].iterrows()],
        # 게임 상권으로 뽑힌 동 (analyze.py 가 정함)
        "gamePicks": (results or {}).get("gamePicks", []),
    }
    js = ("/* 자동 생성 파일 — 직접 고치지 말고 analysis/analyze.py 를 다시 실행하세요. */\n"
          "window.STATS_DATA = " + json.dumps(out, ensure_ascii=False, indent=2) + ";\n")
    JS_OUT.write_text(js, encoding="utf-8")


if __name__ == "__main__":
    d = build_all()
    save_merged(d)
    export_js(d)
    print(d["jung"][["행정동그룹", "일평균유동인구_2024", "휴게음식점수", "업소1곳당_유동인구", "확실도"]].to_string())
    print("매칭 안 된 법정동:", d["unmatched"].to_dict("records") or "없음")
    print("업소가 없는 행정동그룹:", d["no_store"] or "없음")

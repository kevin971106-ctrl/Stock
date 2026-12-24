"""
台股盤中輕量級買賣點即時監控腳本（模式 B）
- 排程：週一至週五 台灣時間 09:00～13:30 每 30 分鐘執行一次（見 .github/workflows/intraday-alert.yml）
- 特色：不呼叫 Gemini AI、不消耗 FinMind 額度；讀取 report.json 既有歷史 K 線，
  搭配 Yahoo Finance 即時盤中高低收價計算即時 KD(9,3,3) 與目標買賣價。
- 有新觸發訊號才發送 1 則 LINE 個人專屬推播（僅發給 LINE_USER_ID 本人，同日去重不洗版）。
"""

import os
import json
import time
import random
from datetime import datetime, timedelta, timezone
import requests

import daily_report as dr
import line_notifier as ln

TW_TZ = timezone(timedelta(hours=8))


def fetch_intraday_bar(symbol):
    """抓取 Yahoo Finance 最新一筆盤中 OHLC（含今日高／低／現價）。"""
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
    resp = dr._session.get(url, params={"interval": "1d", "range": "5d"}, timeout=15)
    resp.raise_for_status()
    data = resp.json()
    time.sleep(random.uniform(0.4, 0.9))
    result = data["chart"]["result"][0]
    meta = result.get("meta", {})
    price = meta.get("regularMarketPrice")
    day_high = meta.get("regularMarketDayHigh") or price
    day_low = meta.get("regularMarketDayLow") or price
    day_open = meta.get("regularMarketOpen") or price
    if price is None:
        return None
    today = datetime.now(TW_TZ).strftime("%Y-%m-%d")
    return {
        "date": today,
        "open": round(float(day_open), 4),
        "high": round(float(max(day_high, price)), 4),
        "low": round(float(min(day_low, price)), 4),
        "close": round(float(price), 4),
    }


def merge_today_bar(history, bar):
    """將盤中最新 K 棒合併至歷史日線尾端（若同日期已存在則覆蓋）。"""
    rows = [dict(r) for r in (history or []) if r.get("close") is not None]
    if bar:
        if rows and rows[-1].get("date") == bar["date"]:
            rows[-1] = bar
        else:
            rows.append(bar)
    return rows


def main():
    dry_run = os.environ.get("DRY_RUN", "").lower() in ("1", "true", "yes")
    holdings_tw, holdings_us, _ = dr.load_holdings()
    _, targets_map = ln.load_alert_config()

    # 讀取既有 report.json 的歷史 K 線作為計算基底
    report_md = {}
    if os.path.exists("report.json"):
        try:
            with open("report.json", "r", encoding="utf-8") as f:
                report_md = json.load(f).get("market_data") or {}
        except Exception as e:
            print(f"⚠️ 讀取 report.json 失敗（{e}），將改試 Yahoo 歷史日線")

    items = []
    # 台股盤中監控（主要）+ 美股目標價／KD 檢查（使用最新報價）
    all_targets = [(h, "TWD", f"{h['id']}.TW") for h in holdings_tw] + [(h, "USD", h["id"]) for h in holdings_us]

    for h, cur, yahoo_sym in all_targets:
        tid = h["id"]
        hist = (report_md.get(tid) or {}).get("history") or []
        try:
            bar = fetch_intraday_bar(yahoo_sym)
            if not bar:
                continue
            merged = merge_today_bar(hist, bar)
            kd = dr.calc_kd_detail(merged, n=9) if len(merged) >= 9 else None
            tinfo = targets_map.get(tid.upper()) or {}
            items.append({
                "id": tid,
                "name": h["name"],
                "currency": cur,
                "close": bar["close"],
                "k_value": kd["k"] if kd else None,
                "d_value": kd["d"] if kd else None,
                "kd_signal": kd["signal"] if kd else None,
                "target_buy": tinfo.get("target_buy"),
                "target_sell": tinfo.get("target_sell"),
            })
            print(
                f"  {tid} ({cur}): 現價={bar['close']} "
                f"K={kd['k'] if kd else '--'} D={kd['d'] if kd else '--'} "
                f"訊號={kd['signal'] if kd else '--'}"
            )
        except Exception as e:
            print(f"  ⚠️ 盤中抓取 {tid} ({yahoo_sym}) 失敗：{e}")

    ln.notify_if_triggered(
        items,
        source="intraday",
        capitol_matches=None,
        dry_run=dry_run,
    )


if __name__ == "__main__":
    main()

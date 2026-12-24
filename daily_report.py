"""
每日投資晨報產生器（升級版）
資料來源：FinMind（台股）+ Yahoo Finance（美股/大盤指數/匯率）+ Google News RSS（免費即時新聞）
分析引擎：量化技術指標引擎 + Gemini API（含多模型備援與自動降級報告）
輸出：report.json、asset_history.json（給網站前端讀取顯示）

使用方式：
1. pip install requests
2. 設定環境變數：FINMIND_TOKEN、GEMINI_API_KEY
3. python daily_report.py
（建議透過 GitHub Actions 排程每天自動執行，見 daily-report.yml）
"""

import os
import json
import time
import random
import urllib.parse
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
import requests
from datetime import datetime, timedelta, timezone

FINMIND_TOKEN = os.environ.get("FINMIND_TOKEN", "")
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "")
DISCLOSED_CAPITOL_API_KEY = os.environ.get("DISCLOSED_CAPITOL_API_KEY", "")

YAHOO_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json",
}
_session = requests.Session()
_session.headers.update(YAHOO_HEADERS)

# ---- 持股設定（保底預設值）----
_DEFAULT_HOLDINGS_TW = [
    {"id": "0050",  "name": "元大台灣50",     "shares": 5990,  "buy_price": 102.54},
    {"id": "00646", "name": "元大S&P500",     "shares": 4000,  "buy_price": 60.28},
    {"id": "00662", "name": "富邦NASDAQ",     "shares": 4000,  "buy_price": 101.26},
    {"id": "00713", "name": "元大台灣高息低波", "shares": 8000,  "buy_price": 52.71},
    {"id": "00919", "name": "群益台灣精選高息", "shares": 18000, "buy_price": 23.67},
]
_DEFAULT_HOLDINGS_US = [
    {"id": "KLAC", "name": "KLA Corporation", "shares": 40, "buy_price": 181.33},
    {"id": "SPCX", "name": "SpaceX",          "shares": 1,  "buy_price": 138.94},
]
_DEFAULT_CASH_TWD = 85116

HOLDINGS_FILE = "holdings.json"
HOLDINGS_JSON_ENV = "HOLDINGS_JSON"
ASSET_HISTORY_FILE = "asset_history.json"


def _normalize_holdings(raw, cash, source_label):
    def norm(h):
        return {
            "id": h["id"],
            "name": h.get("name", h["id"]),
            "shares": h["shares"],
            "buy_price": h.get("buyPrice", h.get("buy_price")),
        }
    tw = [norm(h) for h in raw if h.get("currency") == "TWD"]
    us = [norm(h) for h in raw if h.get("currency") == "USD"]
    if tw or us:
        print(f"✅ 從{source_label}讀到 {len(tw)} 檔台股 + {len(us)} 檔美股，現金 NT${cash:,}")
        return tw, us, cash
    return None


def load_holdings():
    """持股來源優先順序：HOLDINGS_JSON 環境變數 > holdings.json > 內建保底值。"""
    env_json = os.environ.get(HOLDINGS_JSON_ENV, "").strip()
    if env_json:
        try:
            data = json.loads(env_json)
            result = _normalize_holdings(
                data.get("holdings", []), data.get("cash", _DEFAULT_CASH_TWD), "HOLDINGS_JSON變數"
            )
            if result:
                return result
            print("⚠️ HOLDINGS_JSON 變數存在但內容是空的，改試其他來源")
        except Exception as e:
            print(f"⚠️ 解析 HOLDINGS_JSON 變數失敗（{e}），改試其他來源")

    if os.path.exists(HOLDINGS_FILE):
        try:
            with open(HOLDINGS_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            result = _normalize_holdings(
                data.get("holdings", []), data.get("cash", _DEFAULT_CASH_TWD), "holdings.json"
            )
            if result:
                return result
            print("⚠️ holdings.json 存在但內容是空的，改用內建保底持股")
        except Exception as e:
            print(f"⚠️ 讀取 holdings.json 失敗（{e}），改用內建保底持股")
    else:
        print("ℹ️ 尚未設定 HOLDINGS_JSON 變數、也沒有 holdings.json，使用內建保底持股")
    return _DEFAULT_HOLDINGS_TW, _DEFAULT_HOLDINGS_US, _DEFAULT_CASH_TWD


HOLDINGS_TW, HOLDINGS_US, CASH_TWD = load_holdings()


# ==================== 市場資料抓取 ====================

def fetch_finmind_price(stock_id, days=120):
    """抓取台股日線資料（含計算 MA60 / KD / RSI 所需的高低收）"""
    url = "https://api.finmindtrade.com/api/v4/data"
    start_date = (datetime.now() - timedelta(days=days)).strftime("%Y-%m-%d")
    params = {
        "dataset": "TaiwanStockPrice",
        "data_id": stock_id,
        "start_date": start_date,
        "token": FINMIND_TOKEN,
    }
    resp = requests.get(url, params=params, timeout=15)
    resp.raise_for_status()
    return resp.json().get("data", [])


def fetch_yahoo_quote_detail(symbol, max_retries=3):
    """抓取即時報價與前日收盤（計算單日漲跌與漲跌幅），失敗時自動重試。"""
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
    last_error = None
    for attempt in range(max_retries):
        resp = None
        try:
            resp = _session.get(url, params={"interval": "1d", "range": "5d"}, timeout=15)
            resp.raise_for_status()
            data = resp.json()
            time.sleep(random.uniform(0.8, 1.6))
            result = data["chart"]["result"][0]
            meta = result.get("meta", {})
            close = meta.get("regularMarketPrice")
            closes = [c for c in (result.get("indicators", {}).get("quote", [{}])[0].get("close") or []) if c is not None]
            prev_close = meta.get("chartPreviousClose")
            if len(closes) >= 2:
                prev_close = closes[-2]
            change = round(close - prev_close, 4) if (close is not None and prev_close) else None
            change_pct = round((change / prev_close) * 100, 2) if (change is not None and prev_close) else None
            return {
                "close": round(close, 4) if isinstance(close, (int, float)) else close,
                "prev_close": round(prev_close, 4) if isinstance(prev_close, (int, float)) else prev_close,
                "change": round(change, 4) if change is not None else None,
                "change_pct": change_pct,
            }
        except requests.exceptions.HTTPError as e:
            last_error = e
            if resp is not None and resp.status_code == 429:
                wait = (attempt + 1) * 5 + random.uniform(0, 2)
                print(f"  429 rate limited on {symbol}，等待 {wait:.1f} 秒後重試...")
                time.sleep(wait)
                continue
            raise
        except Exception as e:
            last_error = e
            time.sleep(2)
    raise last_error


def fetch_yahoo_history(symbol, max_retries=3):
    """抓取美股近4個月完整OHLC歷史資料，供技術指標計算與網頁K線圖使用。"""
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
    last_error = None
    for attempt in range(max_retries):
        resp = None
        try:
            resp = _session.get(url, params={"interval": "1d", "range": "4mo"}, timeout=15)
            resp.raise_for_status()
            data = resp.json()
            time.sleep(random.uniform(0.8, 1.6))
            result = data["chart"]["result"][0]
            ts = result.get("timestamp", [])
            q = result["indicators"]["quote"][0]
            rows = []
            for i in range(len(ts)):
                if q["close"][i] is None:
                    continue
                rows.append({
                    "date": datetime.fromtimestamp(ts[i], tz=timezone.utc).strftime("%Y-%m-%d"),
                    "open": round(q["open"][i], 4) if q["open"][i] is not None else q["close"][i],
                    "high": round(q["high"][i], 4) if q["high"][i] is not None else q["close"][i],
                    "low": round(q["low"][i], 4) if q["low"][i] is not None else q["close"][i],
                    "close": round(q["close"][i], 4),
                })
            return rows[-90:]
        except requests.exceptions.HTTPError as e:
            last_error = e
            if resp is not None and resp.status_code == 429:
                wait = (attempt + 1) * 5 + random.uniform(0, 2)
                time.sleep(wait)
                continue
            raise
        except Exception as e:
            last_error = e
            time.sleep(2)
    raise last_error


def fetch_congress_trades(ticker, limit=5):
    """查詢美股國會議員/行政部門公開申報交易（Disclosed Capitol API）。"""
    if not DISCLOSED_CAPITOL_API_KEY:
        return []
    try:
        resp = requests.get(
            f"https://api.disclosedcapitol.com/tickers/{ticker}/trades",
            headers={"DC-API-Key": DISCLOSED_CAPITOL_API_KEY},
            params={"limit": limit},
            timeout=15,
        )
        resp.raise_for_status()
        data = resp.json()
        return [
            {
                "politician": t.get("politician_name"),
                "party": t.get("party"),
                "chamber": t.get("chamber"),
                "type": t.get("trade_type"),
                "amount_range": t.get("amount_range"),
                "transaction_date": t.get("transaction_date"),
                "disclosure_date": t.get("disclosure_date"),
            }
            for t in data.get("trades", [])
        ]
    except Exception as e:
        print(f"  查詢 {ticker} 的國會交易資料失敗（{e}），略過這部分")
        return []


def _format_usd_compact(val):
    if not isinstance(val, (int, float)) or val <= 0:
        return "未揭露"
    if val >= 1_000_000:
        return f"${val / 1_000_000:.2f}M"
    if val >= 1_000:
        return f"${val / 1_000:.0f}K"
    return f"${val:,.0f}"


def fetch_capitol_trades(us_tickers=None, page_size=45):
    """抓取 Capitol Trades（https://www.capitoltrades.com/）最新美國國會與政商巨頭 STOCK Act 揭露交易。
    這是各政商巨頭的重點資訊，特別優先標記與目前美股持股相符的交易，以及大額（≥$50K）與科技巨頭標的交易。"""
    holding_set = {t.upper() for t in (us_tickers or [])}
    giant_tickers = {
        "NVDA", "MSFT", "AAPL", "GOOGL", "GOOG", "AMZN", "META", "TSLA",
        "AVGO", "TSM", "AMD", "PLTR", "KLAC", "SPCX", "ASML", "ORCL", "NFLX", "JPM", "BRK.B",
    }
    url = "https://bff.capitoltrades.com/trades"
    try:
        resp = _session.get(url, params={"page": 1, "pageSize": page_size}, timeout=15)
        resp.raise_for_status()
        raw_list = resp.json().get("data") or []
    except Exception as e:
        print(f"  ⚠️ 抓取 Capitol Trades 失敗（{e}），略過這部分")
        return {
            "source_url": "https://www.capitoltrades.com/",
            "fetched_at": datetime.now().isoformat(),
            "error": str(e),
            "holding_matches": [],
            "trades": [],
            "summary": {"total": 0, "holding_matches": 0, "buys": 0, "sells": 0, "top_tickers": []},
        }

    parsed = []
    for item in raw_list:
        pol = item.get("politician") or {}
        iss = item.get("issuer") or {}
        raw_ticker = (iss.get("issuerTicker") or (item.get("asset") or {}).get("assetTicker") or "").strip()
        ticker = raw_ticker.split(":")[0].upper() if raw_ticker else ""
        if not ticker:
            continue

        pol_name = f"{pol.get('firstName', '')} {pol.get('lastName', '')}".strip() or "未知"
        party_raw = (pol.get("party") or "").lower()
        party_zh = "共和黨" if party_raw == "republican" else "民主黨" if party_raw == "democrat" else (pol.get("party") or "其他")
        chamber_raw = (item.get("chamber") or pol.get("chamber") or "").lower()
        chamber_zh = "參議院" if chamber_raw == "senate" else "眾議院" if chamber_raw == "house" else chamber_raw
        tx_type = (item.get("txType") or "").lower()
        tx_zh = "買進" if tx_type == "buy" else "賣出" if tx_type == "sell" else "交換" if tx_type == "exchange" else tx_type
        value = item.get("value") or 0
        tx_id = item.get("_txId")

        is_holding = ticker in holding_set
        is_major = is_holding or (isinstance(value, (int, float)) and value >= 50000) or (ticker in giant_tickers)

        parsed.append({
            "tx_id": tx_id,
            "politician": pol_name,
            "party": party_raw,
            "party_zh": party_zh,
            "chamber": chamber_raw,
            "chamber_zh": chamber_zh,
            "ticker": ticker,
            "issuer_name": (iss.get("issuerName") or ticker).strip(),
            "sector": iss.get("sector") or "",
            "tx_type": tx_type,
            "tx_zh": tx_zh,
            "value": value,
            "value_label": _format_usd_compact(value),
            "price": item.get("price"),
            "tx_date": item.get("txDate") or "",
            "pub_date": (item.get("pubDate") or "")[:10],
            "filing_url": item.get("filingURL") or "",
            "trade_url": f"https://www.capitoltrades.com/trades/{tx_id}" if tx_id else "https://www.capitoltrades.com/trades",
            "is_holding": is_holding,
            "is_major": is_major,
        })

    holding_matches = [t for t in parsed if t["is_holding"]]
    buys = sum(1 for t in parsed if t["tx_type"] == "buy")
    sells = sum(1 for t in parsed if t["tx_type"] == "sell")

    ticker_counts = {}
    for t in parsed:
        ticker_counts[t["ticker"]] = ticker_counts.get(t["ticker"], 0) + 1
    top_tickers = [k for k, _ in sorted(ticker_counts.items(), key=lambda kv: (-kv[1], kv[0]))[:6]]

    # 排序：持股相符最優先，其次依揭露日與金額排序，取前 25 筆供報告與前端顯示
    sorted_trades = sorted(
        parsed,
        key=lambda t: (not t["is_holding"], not t["is_major"], -(t["value"] or 0)),
    )[:25]

    print(f"🏛️ Capitol Trades 抓取成功：共 {len(parsed)} 筆（持股相符 {len(holding_matches)} 筆，買進 {buys} / 賣出 {sells}）")
    return {
        "source_url": "https://www.capitoltrades.com/",
        "fetched_at": datetime.now().isoformat(),
        "holding_matches": holding_matches,
        "trades": sorted_trades,
        "summary": {
            "total": len(parsed),
            "holding_matches": len(holding_matches),
            "buys": buys,
            "sells": sells,
            "top_tickers": top_tickers,
        },
    }


# ==================== 免費即時新聞抓取（Google News RSS） ====================

def fetch_google_news_rss(query, lang="zh-TW", limit=4):
    """透過 Google News RSS 免費抓取最新新聞（不需 API Key，穩定支援 GitHub Actions）。"""
    try:
        if lang == "zh-TW":
            hl, gl, ceid = "zh-TW", "TW", "TW:zh-Hant"
        else:
            hl, gl, ceid = "en-US", "US", "US:en"
        q = urllib.parse.quote(query)
        url = f"https://news.google.com/rss/search?q={q}&hl={hl}&gl={gl}&ceid={ceid}"
        resp = requests.get(
            url,
            headers={"User-Agent": YAHOO_HEADERS["User-Agent"]},
            timeout=10,
        )
        resp.raise_for_status()
        root = ET.fromstring(resp.content)
        items = []
        for item in root.findall("./channel/item")[:limit]:
            title = (item.findtext("title") or "").strip()
            link = (item.findtext("link") or "").strip()
            pub_raw = (item.findtext("pubDate") or "").strip()
            source_el = item.find("source")
            source = source_el.text.strip() if (source_el is not None and source_el.text) else ""
            # 去掉結尾重複的 " - 來源名稱"
            if source and title.endswith(f" - {source}"):
                title = title[: -(len(source) + 3)].strip()
            pub_date = ""
            if pub_raw:
                try:
                    dt = parsedate_to_datetime(pub_raw)
                    pub_date = dt.strftime("%Y-%m-%d %H:%M")
                except Exception:
                    pub_date = pub_raw[:16]
            if title:
                items.append({
                    "title": title,
                    "source": source,
                    "published": pub_date,
                    "link": link,
                })
        return items
    except Exception as e:
        print(f"  RSS 新聞抓取略過（{query}）：{e}")
        return []


def collect_all_news(holdings_tw, holdings_us):
    """整理持股相關新聞、本週焦點總經新聞、川普政策動向，供 AI 深度分析與前端新聞卡片使用。"""
    news = {
        "holdings": {},
        "macro": [],
        "policy": [],
    }
    for h in holdings_tw:
        q = f"{h['id']} {h['name']} when:7d"
        items = fetch_google_news_rss(q, lang="zh-TW", limit=3)
        if items:
            news["holdings"][h["id"]] = items
        time.sleep(1.2)

    for h in holdings_us:
        q = f"{h['id']} {h['name']} stock when:7d"
        items = fetch_google_news_rss(q, lang="en-US", limit=3)
        if items:
            news["holdings"][h["id"]] = items
        time.sleep(1.2)

    news["macro"] = fetch_google_news_rss("台股 美股 半導體 AI 聯準會 when:7d", lang="zh-TW", limit=6)
    time.sleep(1.2)
    news["policy"] = fetch_google_news_rss("川普 關稅 股市 經濟政策 when:7d", lang="zh-TW", limit=4)
    return news


# ==================== 技術指標引擎 ====================

def calc_kd_detail(history, n=9):
    """計算標準 KD(9,3,3)，回傳最新 K/D 與前一日 K/D 及交叉訊號。"""
    if not history or len(history) < n:
        return None
    k = d = 50.0
    prev_k = prev_d = None
    for i in range(n - 1, len(history)):
        window = history[i - n + 1 : i + 1]
        h9 = max(r["high"] for r in window if r.get("high") is not None)
        l9 = min(r["low"] for r in window if r.get("low") is not None)
        close = history[i]["close"]
        rsv = 50.0 if h9 == l9 else (close - l9) / (h9 - l9) * 100.0
        prev_k, prev_d = k, d
        k = (2.0 / 3.0) * k + (1.0 / 3.0) * rsv
        d = (2.0 / 3.0) * d + (1.0 / 3.0) * k

    signal = "K = D"
    if prev_k is not None and prev_d is not None:
        if prev_k <= prev_d and k > d:
            signal = "黃金交叉"
        elif prev_k >= prev_d and k < d:
            signal = "死亡交叉"
        elif k > d:
            signal = "K > D 偏多"
        elif k < d:
            signal = "K < D 偏空"
    return {
        "k": round(k, 1),
        "d": round(d, 1),
        "prev_k": round(prev_k, 1) if prev_k is not None else None,
        "prev_d": round(prev_d, 1) if prev_d is not None else None,
        "signal": signal,
    }


def calc_rsi(closes, period=14):
    """計算標準 Wilder RSI(14)。"""
    if len(closes) < period + 1:
        return None
    gains, losses = [], []
    for i in range(1, len(closes)):
        diff = closes[i] - closes[i - 1]
        gains.append(max(diff, 0.0))
        losses.append(max(-diff, 0.0))
    avg_gain = sum(gains[:period]) / period
    avg_loss = sum(losses[:period]) / period
    for i in range(period, len(gains)):
        avg_gain = (avg_gain * (period - 1) + gains[i]) / period
        avg_loss = (avg_loss * (period - 1) + losses[i]) / period
    if avg_loss == 0:
        return 100.0
    rs = avg_gain / avg_loss
    return round(100.0 - (100.0 / (1.0 + rs)), 1)


def compute_technicals(history):
    """由日線 OHLC 計算完整技術指標（均線、動能、RSI、KD、區間高低點）。"""
    if not history:
        return {}
    closes = [r["close"] for r in history if r.get("close") is not None]
    highs = [r["high"] for r in history if r.get("high") is not None]
    lows = [r["low"] for r in history if r.get("low") is not None]
    if not closes:
        return {}

    latest = closes[-1]
    prev = closes[-2] if len(closes) >= 2 else None
    change = round(latest - prev, 4) if prev else None
    change_pct = round((change / prev) * 100, 2) if (change is not None and prev) else None
    ret_5d = round(((latest - closes[-6]) / closes[-6]) * 100, 2) if len(closes) >= 6 and closes[-6] else None
    ret_20d = round(((latest - closes[-21]) / closes[-21]) * 100, 2) if len(closes) >= 21 and closes[-21] else None

    ma5 = round(sum(closes[-5:]) / 5, 2) if len(closes) >= 5 else None
    ma20 = round(sum(closes[-20:]) / 20, 2) if len(closes) >= 20 else None
    ma60 = round(sum(closes[-60:]) / 60, 2) if len(closes) >= 60 else None

    ma_trend = "資料不足"
    if ma5 and ma20 and ma60:
        if latest > ma5 > ma20 > ma60:
            ma_trend = "多頭排列"
        elif latest < ma5 < ma20 < ma60:
            ma_trend = "空頭排列"
        elif latest >= ma20:
            ma_trend = "站上月線偏多"
        else:
            ma_trend = "月線下整理"
    elif ma5 and ma20:
        ma_trend = "站上月線偏多" if latest >= ma20 else "月線下整理"

    kd = calc_kd_detail(history, n=9)
    rsi14 = calc_rsi(closes, 14)
    high_3m = round(max(highs), 2) if highs else None
    low_3m = round(min(lows), 2) if lows else None
    drawdown = round(((latest - high_3m) / high_3m) * 100, 2) if high_3m else None

    return {
        "prev_close": round(prev, 4) if prev else None,
        "change": change,
        "change_pct": change_pct,
        "ret_5d": ret_5d,
        "ret_20d": ret_20d,
        "ma5": ma5,
        "ma20": ma20,
        "ma60": ma60,
        "ma_trend": ma_trend,
        "rsi14": rsi14,
        "kd": kd,
        "high_3m": high_3m,
        "low_3m": low_3m,
        "drawdown_from_3m_high": drawdown,
    }


def kd_zone_label(k_val):
    if k_val is None:
        return "資料不足"
    if k_val < 20:
        return "低檔超賣 (<20)"
    if k_val < 50:
        return "偏弱整理 (20-50)"
    if k_val <= 80:
        return "偏強區間 (50-80)"
    return "高檔超買 (>80)"


def build_kd_overview(holdings_analysis):
    """統整全持股 KD(9,3,3) 黃金交叉、死亡交叉、K/D 差值與超買超賣位階分析。"""
    golden_cross = []
    death_cross = []
    oversold = []
    overbought = []
    bullish_count = 0
    bearish_count = 0

    for h in holdings_analysis:
        k = h.get("k_value")
        d = h.get("d_value")
        sig = h.get("kd_signal")
        if k is None or d is None:
            continue
        item = {"id": h["id"], "name": h["name"], "k": k, "d": d, "spread": h.get("kd_spread"), "signal": sig}
        if sig == "黃金交叉":
            golden_cross.append(item)
        elif sig == "死亡交叉":
            death_cross.append(item)
        if k > d:
            bullish_count += 1
        elif k < d:
            bearish_count += 1
        if k < 20:
            oversold.append(item)
        elif k > 80:
            overbought.append(item)

    parts = []
    if golden_cross:
        parts.append("黃金交叉：" + "、".join(f"{x['id']}({x['k']}/{x['d']})" for x in golden_cross))
    else:
        parts.append("黃金交叉：無")
    if death_cross:
        parts.append("死亡交叉：" + "、".join(f"{x['id']}({x['k']}/{x['d']})" for x in death_cross))
    else:
        parts.append("死亡交叉：無")
    parts.append(f"K>D 偏多 {bullish_count} 檔 / K<D 偏空 {bearish_count} 檔")
    if oversold:
        parts.append("低檔超賣(K<20)：" + "、".join(x["id"] for x in oversold))
    if overbought:
        parts.append("高檔超買(K>80)：" + "、".join(x["id"] for x in overbought))

    return {
        "golden_cross": golden_cross,
        "death_cross": death_cross,
        "oversold": oversold,
        "overbought": overbought,
        "bullish_count": bullish_count,
        "bearish_count": bearish_count,
        "summary_text": " ｜ ".join(parts),
    }


def compute_holding_grade(profit_pct, ret_5d):
    r_score = max(0.0, min(100.0, (profit_pct + 20.0) / 60.0 * 100.0))
    m_score = max(0.0, min(100.0, ((ret_5d or 0.0) + 10.0) / 20.0 * 100.0))
    score = round(r_score * 0.6 + m_score * 0.4)
    if score >= 80:
        grade = "S"
    elif score >= 65:
        grade = "A"
    elif score >= 45:
        grade = "B"
    else:
        grade = "C"
    return grade, score


def build_structured_report(market_data, news, fx_rate, cash_twd, capitol_trades=None):
    """產出完整的結構化量化分析與判斷，確保前端隨時都能呈現深度詳細資訊。"""
    holdings_analysis = []
    total_cost_twd = 0.0
    total_mv_twd = 0.0

    all_holdings = [(h, "TWD") for h in HOLDINGS_TW] + [(h, "USD") for h in HOLDINGS_US]
    for h, cur in all_holdings:
        entry = market_data.get(h["id"], {})
        close = entry.get("close")
        buy_price = h["buy_price"]
        shares = h["shares"]
        tech = entry.get("technicals") or {}
        if isinstance(close, (int, float)):
            mult = fx_rate if cur == "USD" else 1.0
            cost_twd = buy_price * shares * mult
            mv_twd = close * shares * mult
            pnl_twd = mv_twd - cost_twd
            profit_pct = ((close - buy_price) / buy_price * 100.0) if buy_price else 0.0
            total_cost_twd += cost_twd
            total_mv_twd += mv_twd
            grade, score = compute_holding_grade(profit_pct, tech.get("ret_5d"))

            kd = tech.get("kd") or {}
            k_val = kd.get("k")
            d_val = kd.get("d")
            kd_spread = round(k_val - d_val, 1) if (k_val is not None and d_val is not None) else None
            kd_zone = kd_zone_label(k_val)

            notes = []
            if kd.get("signal") == "黃金交叉":
                notes.append(f"KD 黃金交叉（K={k_val} 上穿 D={d_val}），短線動能轉強")
            elif kd.get("signal") == "死亡交叉":
                notes.append(f"KD 死亡交叉（K={k_val} 下穿 D={d_val}），留意短線回檔風險")
            elif k_val is not None and k_val < 20:
                notes.append(f"K={k_val} 進入低檔超賣區，留意低檔鈍化或黃金交叉止跌訊號")
            elif k_val is not None and k_val > 80:
                notes.append(f"K={k_val} 進入高檔超買區，提防高檔背離與短線震盪")
            elif k_val is not None and d_val is not None:
                notes.append(f"K({k_val}){'>' if k_val >= d_val else '<'}D({d_val})，{kd_zone}")

            if tech.get("ma_trend") == "多頭排列":
                notes.append("均線多頭排列，結構偏強")
            elif tech.get("ma_trend") == "空頭排列":
                notes.append("均線空頭排列，靜待築底")
            elif tech.get("rsi14") is not None and tech["rsi14"] < 30:
                notes.append(f"RSI(14)={tech['rsi14']} 超賣")
            elif tech.get("rsi14") is not None and tech["rsi14"] > 70:
                notes.append(f"RSI(14)={tech['rsi14']} 偏熱")

            holdings_analysis.append({
                "id": h["id"],
                "name": h["name"],
                "currency": cur,
                "shares": shares,
                "buy_price": buy_price,
                "close": close,
                "market_value_twd": round(mv_twd),
                "pnl_twd": round(pnl_twd),
                "profit_pct": round(profit_pct, 2),
                "grade": grade,
                "score": score,
                "change_pct": tech.get("change_pct"),
                "ret_5d": tech.get("ret_5d"),
                "ret_20d": tech.get("ret_20d"),
                "ma5": tech.get("ma5"),
                "ma20": tech.get("ma20"),
                "ma60": tech.get("ma60"),
                "ma_trend": tech.get("ma_trend"),
                "rsi14": tech.get("rsi14"),
                "k_value": k_val,
                "d_value": d_val,
                "prev_k": kd.get("prev_k"),
                "prev_d": kd.get("prev_d"),
                "kd_spread": kd_spread,
                "kd_zone": kd_zone,
                "kd_signal": kd.get("signal"),
                "drawdown_from_3m_high": tech.get("drawdown_from_3m_high"),
                "congress_trades": entry.get("congress_trades", []),
                "discipline_note": "；".join(notes),
            })
        else:
            holdings_analysis.append({
                "id": h["id"],
                "name": h["name"],
                "currency": cur,
                "shares": shares,
                "buy_price": buy_price,
                "error": entry.get("error", "資料抓取失敗"),
                "discipline_note": "今日資料抓取失敗，暫無法進行技術面診斷。",
            })

    total_assets = total_mv_twd + cash_twd
    for item in holdings_analysis:
        if "market_value_twd" in item and total_assets > 0:
            item["weight_pct"] = round(item["market_value_twd"] / total_assets * 100, 1)

    kd_overview = build_kd_overview(holdings_analysis)

    # 計算整體市場燈號（VIX + 全組合 KD 強弱）
    vix = (market_data.get("^VIX") or {}).get("close")
    if (vix is not None and vix >= 28) or len(kd_overview["oversold"]) >= 3:
        sentiment = {"level": "caution_high", "emoji": "🔴", "label": "高度警戒 / 多檔低檔超賣", "tone": "loss"}
    elif (vix is not None and vix >= 20) or kd_overview["bearish_count"] > kd_overview["bullish_count"]:
        sentiment = {"level": "caution", "emoji": "🟠", "label": "謹慎防禦", "tone": "warn"}
    elif vix is not None and vix < 15 and kd_overview["bullish_count"] >= kd_overview["bearish_count"]:
        sentiment = {"level": "bullish", "emoji": "🟢", "label": "偏多穩定（切勿追高）", "tone": "gain"}
    else:
        sentiment = {"level": "neutral", "emoji": "🟡", "label": "中性震盪", "tone": "accent"}

    return {
        "sentiment": sentiment,
        "kd_overview": kd_overview,
        "portfolio_summary": {
            "total_cost_twd": round(total_cost_twd),
            "market_value_twd": round(total_mv_twd),
            "cash_twd": round(cash_twd),
            "total_assets_twd": round(total_assets),
            "total_pnl_twd": round(total_mv_twd - total_cost_twd),
            "total_return_pct": round(((total_mv_twd - total_cost_twd) / total_cost_twd * 100), 2) if total_cost_twd else 0.0,
            "fx_rate": round(fx_rate, 3),
        },
        "holdings_analysis": holdings_analysis,
        "news": news,
        "capitol_trades": capitol_trades or {
            "source_url": "https://www.capitoltrades.com/",
            "holding_matches": [],
            "trades": [],
            "summary": {"total": 0, "holding_matches": 0, "buys": 0, "sells": 0, "top_tickers": []},
        },
    }


def build_fallback_markdown(market_data, structured):
    """當 Gemini API 因 429/503/逾時暫時不可用時，自動產出結構完整、數據詳盡的防禦型晨報。"""
    ps = structured["portfolio_summary"]
    sent = structured["sentiment"]
    kd_ov = structured.get("kd_overview") or {}

    idx_map = [
        ("^TWII", "台股加權指數"),
        ("^GSPC", "標普 500"),
        ("^IXIC", "那斯達克"),
        ("^SOX", "費城半導體"),
        ("^VIX", "VIX 恐慌指數"),
        ("TWD=X", "美元／台幣匯率"),
    ]
    idx_lines = []
    for sym, label in idx_map:
        d = market_data.get(sym) or {}
        if isinstance(d.get("close"), (int, float)):
            chg = d.get("change_pct")
            chg_str = f"（{'+' if chg >= 0 else ''}{chg:.2f}%）" if isinstance(chg, (int, float)) else ""
            idx_lines.append(f"- **{label} ({sym})**：{d['close']:,.2f} {chg_str}")
        else:
            idx_lines.append(f"- **{label} ({sym})**：暫無資料")

    kd_lines = [f"- **全組合 KD 總覽**：{kd_ov.get('summary_text', '資料不足')}"]
    for h in structured["holdings_analysis"]:
        if "error" in h or h.get("k_value") is None:
            continue
        sp = h.get("kd_spread")
        sp_str = f"K−D = {'+' if sp >= 0 else ''}{sp}" if sp is not None else ""
        kd_lines.append(
            f"- **{h['id']} {h['name']}**：K = **{h['k_value']}** / D = **{h['d_value']}**（{sp_str}）"
            f"｜**{h.get('kd_signal', '')}**｜{h.get('kd_zone', '')}"
        )

    holding_lines = []
    for h in structured["holdings_analysis"]:
        if "error" in h:
            holding_lines.append(f"- **{h['id']} {h['name']}**：今日資料抓取失敗，暫無法分析。")
            continue
        cur_p = f"${h['close']}" if h["currency"] == "USD" else f"NT${h['close']}"
        buy_p = f"${h['buy_price']}" if h["currency"] == "USD" else f"NT${h['buy_price']}"
        kd_txt = f"KD({h['k_value']}/{h['d_value']}，{h['kd_signal']})" if h.get("k_value") is not None else "KD資料不足"
        rsi_txt = f"RSI {h['rsi14']}" if h.get("rsi14") is not None else ""
        ret5 = f"5日 {'+' if h['ret_5d'] >= 0 else ''}{h['ret_5d']}%" if h.get("ret_5d") is not None else ""
        holding_lines.append(
            f"- **{h['id']} {h['name']}（評等 {h['grade']}）**：現價 {cur_p}（成本 {buy_p}，報酬 {'+' if h['profit_pct'] >= 0 else ''}{h['profit_pct']}%）"
            f"｜{h.get('ma_trend', '')}｜{kd_txt} {rsi_txt} {ret5} → {h['discipline_note']}"
        )

    ct = structured.get("capitol_trades") or {}
    ct_trades = ct.get("trades") or []
    ct_matches = ct.get("holding_matches") or []
    ct_lines = []
    if ct_matches:
        for t in ct_matches[:5]:
            price_s = f" @ ${t['price']}" if t.get("price") else ""
            ct_lines.append(
                f"- **【⚠️ 與持股直接相關】{t['ticker']}（{t['issuer_name']}）**：{t['politician']}（{t['party_zh']}・{t['chamber_zh']}）"
                f"於 {t['tx_date']} **{t['tx_zh']} {t['value_label']}**{price_s}（揭露日 {t['pub_date']}） {t['trade_url']}"
            )
    for t in ct_trades:
        if t.get("is_holding"):
            continue
        if len(ct_lines) >= 8:
            break
        price_s = f" @ ${t['price']}" if t.get("price") else ""
        ct_lines.append(
            f"- **{t['ticker']}（{t['issuer_name']}）**：{t['politician']}（{t['party_zh']}・{t['chamber_zh']}）"
            f"**{t['tx_zh']} {t['value_label']}**{price_s}（交易日 {t['tx_date']}，揭露日 {t['pub_date']}） {t['trade_url']}"
        )
    if not ct_lines:
        ct_lines.append("- 本次尚未抓取到 Capitol Trades 最新揭露紀錄，請點此直接查看官網： https://www.capitoltrades.com/")

    news_lines = []
    for item in (structured.get("news", {}).get("macro") or [])[:4]:
        src = f"（{item['source']}）" if item.get("source") else ""
        news_lines.append(f"- {item['title']}{src} {item.get('link', '')}")
    if not news_lines:
        news_lines.append("- 本次尚未抓取到外部新聞摘要，請參考上方即時市場數據與技術指標。")

    return f"""### 【今日判斷】
{sent['emoji']} **{sent['label']}**
目前總資產約 **NT${ps['total_assets_twd']:,}**（持股市值 NT${ps['market_value_twd']:,} ＋ 備用現金 NT${ps['cash_twd']:,}，總報酬率 {'+' if ps['total_return_pct'] >= 0 else ''}{ps['total_return_pct']:.2f}%）。請客觀追蹤各標的 KD 交叉轉折與均線結構，避免情緒化追高殺低。

### 【★ 政商巨頭交易動向（Capitol Trades · 特別重點情報）】
> **特別註明**：本區資料即時追蹤自 **Capitol Trades**（ https://www.capitoltrades.com/ ），涵蓋美國國會議員與政商巨頭依 STOCK Act 揭露之最新買賣動向，對產業政策與大型科技巨頭資金風向具高度參考價值。
{chr(10).join(ct_lines)}

### 【KD 黃金交叉／死亡交叉與技術關係分析】
{chr(10).join(kd_lines)}

### 【市場摘要】
{chr(10).join(idx_lines)}

### 【持股技術診斷與建議】
{chr(10).join(holding_lines)}

### 【本週焦點新聞】
{chr(10).join(news_lines)}
"""


# ==================== Gemini AI 晨報產生 ====================

def _compact_market_summary(market_data, structured):
    """整理精簡且高資訊密度的市場與技術指標摘要給 Gemini（去掉 90 天原始 K 棒陣列以節省 token）。"""
    indices = {}
    for sym in ["^TWII", "^GSPC", "^IXIC", "^SOX", "^VIX", "TWD=X"]:
        indices[sym] = market_data.get(sym, {})
    ct = structured.get("capitol_trades") or {}
    return {
        "portfolio_summary": structured["portfolio_summary"],
        "kd_overview": structured["kd_overview"],
        "indices": indices,
        "holdings": structured["holdings_analysis"],
        "capitol_trades": {
            "source_url": ct.get("source_url", "https://www.capitoltrades.com/"),
            "summary": ct.get("summary", {}),
            "holding_matches": ct.get("holding_matches", [])[:8],
            "top_major_trades": (ct.get("trades") or [])[:15],
        },
        "news": structured["news"],
    }


def build_prompt(market_data, structured):
    """建構深度詳細、數據與新聞並重的投資晨報 Prompt。
    所有即時新聞、Capitol Trades 政商巨頭交易與 KD 技術指標皆已在 Python 端抓好並附上。"""
    ticker_list = " / ".join([h["id"] for h in HOLDINGS_TW] + [h["id"] for h in HOLDINGS_US])
    payload = _compact_market_summary(market_data, structured)

    return f"""你是一位資深、保守防禦型的私人財富投資分析師，服務對象是林義凱。
下方已經為你整理好今日最新抓取的「全球市場指數、各檔持股完整技術指標（均線 MA5/20/60、KD(9,3,3) 與黃金/死亡交叉、K−D 差值、RSI14、1日/5日/20日漲跌、3個月回撤）、**Capitol Trades 美國政商巨頭最新揭露交易（特別重要！）**，以及今天最新抓取的真實新聞標題」。
請根據這些真實數據與新聞，撰寫一份**深入、具體、有數據支撐、條理清晰**的每日投資晨報。絕對不要憑空編造未提供的數據或新聞；個股持股建議僅針對下方「目前持股清單」，但在【★ 政商巨頭交易動向（Capitol Trades · 特別重點情報）】區塊中，請完整解讀 `capitol_trades` 內的大額與重點巨頭交易。

他的投資原則：
- 重視下檔風險，不追高，不因短期情緒交易
- ETF為核心，長期投資，台美跨市場分散
- 重視 KD(9,3,3) 黃金交叉、死亡交叉、K/D 差值與高低檔位階（超賣 <20 / 超買 >80）的客觀技術判讀

【目前持股清單】
{ticker_list}

【今日完整數據、Capitol Trades 巨頭交易與即時新聞】
{json.dumps(payload, ensure_ascii=False, indent=2)}

請以 Markdown 格式輸出（保留以下小節標題），控制字數在 1500～2000 字，兼顧深度與可讀性：

### 【今日判斷】
以 🟢偏多 / 🟡中性 / 🟠謹慎 / 🔴偏空 標示今日市場燈號，並給出 2-3 句高度精煉的核心總結與紀律提醒。

### 【★ 政商巨頭交易動向（Capitol Trades · 特別重點情報）】
（這是使用者特別要求重點追蹤的情報來源：https://www.capitoltrades.com/ ，請務必詳細且醒目整理！）
1. 若 `capitol_trades.holding_matches` 有任何與目前持股直接相關的交易（例如 SPCX、KLAC 等），請以 **【⚠️ 與持股直接相關】** 置頂強調，列出政商人物姓名、政黨／院別、買進或賣出、金額、交易日與揭露日。
2. 精選 `capitol_trades.top_major_trades` 中金額最大（如 ≥ $50K、數十萬美元）或涉及大型科技／AI／半導體巨頭（如 MSFT、NVDA、AAPL 等）的關鍵交易，條列說明買賣方向與背後可能的政策／產業風向解讀（純屬公開申報情報追蹤，非跟單建議）。

### 【KD 黃金交叉／死亡交叉與技術關係分析】
根據 `kd_overview` 與各檔 `k_value`、`d_value`、`prev_k`、`prev_d`、`kd_spread`、`kd_signal`、`kd_zone` 進行純技術分析：
1. 點出目前發生 **黃金交叉** 或 **死亡交叉** 的標的（若無也明確說明）。
2. 分析各持股 K 值與 D 值的強弱關係（K > D 或 K < D、開口擴大或收斂）及所在位階（低檔超賣 <20 是否留意鈍化或止跌反彈、高檔超買 >80 是否提防背離）。

### 【市場摘要】
整理美股三大指數、費半、台股、VIX 恐慌指數與美元/台幣匯率的收盤與漲跌表現，點出當前市場風險情緒（如 VIX 高低、半導體強弱、匯率對美股部位的影響）。

### 【持股技術診斷與建議】
逐檔分析清單中每一檔持股（每檔 2-3 句，包含現價 vs 成本報酬率、均線排列與 KD/RSI 技術位置、近 5/20 日動能，以及保守防禦紀律建議）。若某檔有錯誤或缺漏，請誠實註明。

### 【焦點新聞與政策動向】
根據上方 `news`（包含 `holdings`、`macro`、`policy`）整理 3-6 則與持股、半導體/AI 供應鏈、聯準會或川普關稅政策最相關的重點新聞，說明可能對目前投資組合造成的潛在影響方向（只做情境分析與風險提醒，不鼓勵頻繁進出）。若 `news` 為空則簡要說明今日暫無外部新聞摘要。

請使用繁體中文，語氣沉穩專業、客觀數據導向。
"""


def _call_gemini_once(model, version, prompt, failure_log):
    url = f"https://generativelanguage.googleapis.com/{version}/models/{model}:generateContent"
    headers = {"Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY}
    body = {
        "contents": [{"parts": [{"text": prompt}]}],
        "toolConfig": {"functionCallingConfig": {"mode": "NONE"}},
        "generationConfig": {
            "temperature": 0.4,
            "maxOutputTokens": 4096,
        },
    }
    tag = f"{model}({version})"

    for attempt in range(2):
        try:
            resp = requests.post(url, headers=headers, json=body, timeout=90)
            if resp.status_code == 404:
                failure_log.append(f"{tag}=404")
                print(f"  {tag} 回傳 404，改試下一個組合...")
                return None
            if resp.status_code in (503, 429):
                wait = (attempt + 1) * 6 + random.uniform(0, 2)
                print(f"  {tag} 回傳 {resp.status_code}，等待 {wait:.1f} 秒後重試 (第{attempt+1}次)...")
                if attempt == 1:
                    failure_log.append(f"{tag}={resp.status_code}")
                time.sleep(wait)
                continue
            resp.raise_for_status()
            data = resp.json()
            candidate = data["candidates"][0]
            parts = candidate.get("content", {}).get("parts", [])
            text = "".join(p.get("text", "") for p in parts if "text" in p and not p.get("thought"))
            if not text.strip():
                finish_reason = candidate.get("finishReason", "unknown")
                failure_log.append(f"{tag}=empty({finish_reason})")
                return None
            return text.strip()
        except requests.exceptions.HTTPError as e:
            status = getattr(e.response, "status_code", "unknown")
            failure_log.append(f"{tag}={status}")
            print(f"  {tag} 呼叫失敗（HTTP {status}）")
            return None
        except Exception as e:
            failure_log.append(f"{tag}={type(e).__name__}")
            print(f"  {tag} 例外（{type(e).__name__}）")
            return None
    return None


def call_gemini(market_data, structured):
    """依序嘗試免費層友善的多個 Gemini 模型，回傳 (text, model_used, failure_log)。"""
    candidate_models = [
        "gemini-2.5-flash",
        "gemini-2.5-flash-lite",
        "gemini-flash-latest",
        "gemini-3.5-flash",
    ]
    api_versions = ["v1beta", "v1"]
    failure_log = []
    prompt = build_prompt(market_data, structured)

    for model in candidate_models:
        for version in api_versions:
            text = _call_gemini_once(model, version, prompt, failure_log)
            if text:
                return text, f"{model} ({version})", failure_log
    return None, None, failure_log


# ==================== 資產歷史紀錄 ====================

def update_asset_history(total_assets, market_value, cash):
    history = []
    if os.path.exists(ASSET_HISTORY_FILE):
        try:
            with open(ASSET_HISTORY_FILE, "r", encoding="utf-8") as f:
                history = json.load(f)
        except Exception as e:
            print(f"  讀取舊的 asset_history.json 失敗，重新開始: {e}")
            history = []

    today = datetime.now().strftime("%Y-%m-%d")
    history = [h for h in history if h.get("date") != today]
    history.append({
        "date": today,
        "total_assets": round(total_assets),
        "market_value": round(market_value),
        "cash": cash,
    })
    history.sort(key=lambda h: h["date"])
    history = history[-365:]

    with open(ASSET_HISTORY_FILE, "w", encoding="utf-8") as f:
        json.dump(history, f, ensure_ascii=False, indent=2)
    return history


def main():
    market_data = {}

    # 1. 台股：抓價格 + 歷史 K 棒 + 完整技術指標
    for h in HOLDINGS_TW:
        try:
            rows = fetch_finmind_price(h["id"])
            if rows:
                history = [
                    {"date": r["date"], "open": r["open"], "high": r["max"], "low": r["min"], "close": r["close"]}
                    for r in rows[-90:]
                ]
                tech = compute_technicals(history)
                latest = history[-1]
                entry = {
                    "name": h["name"],
                    "close": latest["close"],
                    "buy_price": h["buy_price"],
                    "shares": h["shares"],
                    "history": history,
                    "technicals": tech,
                }
                if tech.get("kd"):
                    entry["k_value"] = tech["kd"]["k"]
                    entry["d_value"] = tech["kd"]["d"]
                market_data[h["id"]] = entry
        except Exception as e:
            market_data[h["id"]] = {"error": str(e)}

    # 2. 美股：抓即時價 + 歷史 K 棒 + 完整技術指標 + 國會交易
    for h in HOLDINGS_US:
        try:
            quote = fetch_yahoo_quote_detail(h["id"])
            history = []
            try:
                history = fetch_yahoo_history(h["id"])
            except Exception as hist_err:
                print(f"  {h['id']} 歷史K棒抓取失敗（不影響現價）: {hist_err}")
            tech = compute_technicals(history)
            if quote.get("change_pct") is not None:
                tech["change"] = quote.get("change")
                tech["change_pct"] = quote.get("change_pct")
                tech["prev_close"] = quote.get("prev_close")
            entry = {
                "name": h["name"],
                "close": quote["close"],
                "buy_price": h["buy_price"],
                "shares": h["shares"],
                "history": history,
                "technicals": tech,
            }
            if tech.get("kd"):
                entry["k_value"] = tech["kd"]["k"]
                entry["d_value"] = tech["kd"]["d"]
            congress_trades = fetch_congress_trades(h["id"])
            if congress_trades:
                entry["congress_trades"] = congress_trades
            market_data[h["id"]] = entry
        except Exception as e:
            market_data[h["id"]] = {"error": str(e)}

    # 3. 全球大盤與匯率（含單日漲跌幅）
    for sym in ["^TWII", "^GSPC", "^IXIC", "^SOX", "^VIX", "TWD=X"]:
        try:
            market_data[sym] = fetch_yahoo_quote_detail(sym)
        except Exception as e:
            market_data[sym] = {"error": str(e)}

    # 4. 免費即時新聞抓取（Google News RSS）+ Capitol Trades 政商巨頭交易情報
    print("📰 正在抓取即時新聞（Google News RSS）...")
    news = collect_all_news(HOLDINGS_TW, HOLDINGS_US)

    print("🏛️ 正在抓取 Capitol Trades 政商巨頭最新揭露交易...")
    us_ticker_ids = [h["id"] for h in HOLDINGS_US]
    capitol_trades = fetch_capitol_trades(us_tickers=us_ticker_ids, page_size=45)

    # 5. 結構化量化分析與總資產更新
    fx_rate = (market_data.get("TWD=X") or {}).get("close") or 32.5
    structured = build_structured_report(market_data, news, fx_rate, CASH_TWD, capitol_trades=capitol_trades)
    ps = structured["portfolio_summary"]
    try:
        update_asset_history(ps["total_assets_twd"], ps["market_value_twd"], CASH_TWD)
        print(f"✅ asset_history.json 已更新（今日總資產約 NT${ps['total_assets_twd']:,}）")
    except Exception as e:
        print(f"⚠️ 寫入 asset_history.json 失敗: {e}")

    # 6. 呼叫 Gemini 產生深度晨報；若全數失敗則自動使用高品質量化備援報告，不開天窗
    ai_status = "ok"
    ai_model = None
    ai_error = None
    if GEMINI_API_KEY:
        ai_text, ai_model, failure_log = call_gemini(market_data, structured)
        if ai_text:
            ai_report = ai_text
        else:
            ai_status = "fallback"
            ai_error = ", ".join(failure_log)
            ai_report = build_fallback_markdown(market_data, structured)
            print(f"⚠️ Gemini 全數備援失敗（{ai_error}），已自動切換為量化深度備援晨報")
    else:
        ai_status = "fallback"
        ai_error = "未設定 GEMINI_API_KEY"
        ai_report = build_fallback_markdown(market_data, structured)

    if any("congress_trades" in v for v in market_data.values() if isinstance(v, dict)):
        ai_report += "\n\n（國會議員交易資料由 Disclosed Capitol 提供：disclosedcapitol.com）"

    output = {
        "generated_at": datetime.now().isoformat(),
        "kd_summary": structured["kd_overview"]["summary_text"],
        "ai_status": ai_status,
        "ai_model": ai_model,
        "ai_error": ai_error,
        "market_data": market_data,
        "structured_report": structured,
        "ai_report": ai_report,
    }

    with open("report.json", "w", encoding="utf-8") as f:
        json.dump(output, f, ensure_ascii=False, indent=2)

    print(f"✅ report.json 已產生（ai_status={ai_status}, model={ai_model}）")

    # 7. 依使用者勾選條件發送 LINE 個人專屬推播（僅發給 LINE_USER_ID 本人，無訊號不發送）
    try:
        import line_notifier as ln
        sent_summary = (
            f"{structured['sentiment']['emoji']} {structured['sentiment']['label']}\n"
            f"總資產 NT${ps['total_assets_twd']:,}（報酬 {'+' if ps['total_return_pct'] >= 0 else ''}{ps['total_return_pct']:.2f}%）\n"
            f"{structured['kd_overview']['summary_text']}"
        )
        ln.notify_if_triggered(
            structured["holdings_analysis"],
            source="daily",
            capitol_matches=(structured.get("capitol_trades") or {}).get("holding_matches"),
            summary_text=sent_summary,
        )
    except Exception as e:
        print(f"⚠️ LINE 通知步驟發生例外（不影響晨報產生）：{e}")


if __name__ == "__main__":
    main()

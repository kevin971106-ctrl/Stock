"""
LINE Messaging API 個人專屬買賣點推播模組
安全設計：
1. 僅使用 LINE Push API（POST /v2/bot/message/push）點對點發送給 LINE_USER_ID 本人，
   絕不使用 broadcast 群發，與家人共用的名片官方帳號完全隔離。
2. 內建同日去重（同一檔同一訊號當天只發 1 次）與 Capitol Trades tx_id 去重，不洗版。
3. 內建每月推播上限保護（預設 170 則／月，低於 LINE 免費層 200 則上限），保留緩衝額度。
4. 支援由網頁「晨報與通知設定」勾選條件並透過 HOLDINGS_JSON 同步。
"""

import os
import json
import requests
from datetime import datetime, timedelta, timezone

TW_TZ = timezone(timedelta(hours=8))
ALERT_STATE_FILE = "alert_state.json"
SITE_URL = "https://kevin971106-ctrl.github.io/Stock/"

DEFAULT_ALERT_CONFIG = {
    "enabled": True,
    "kd_golden_cross": True,
    "kd_golden_max_k": 30,        # None 代表不限位階；30 代表僅低檔 K<30 黃金交叉才通知
    "kd_death_cross": True,
    "kd_death_min_k": 70,         # None 代表不限位階；70 代表僅高檔 K>70 死亡交叉才通知
    "kd_oversold": True,
    "kd_oversold_threshold": 20,  # K < 20 低檔超賣
    "kd_overbought": True,
    "kd_overbought_threshold": 80,# K > 80 高檔超買
    "target_price": True,         # 個股目標買價 / 目標賣價
    "capitol_trades": True,       # Capitol Trades 持股巨頭異動
    "daily_summary": False,       # 07:30 晨報無買賣訊號時是否仍發送每日摘要（預設關閉更省額度）
    "monthly_limit": 170,         # 每月安全推播上限（LINE 免費額度 200 則）
}


def now_tw():
    return datetime.now(TW_TZ)


def load_alert_config(holdings_json_env=None):
    """從 HOLDINGS_JSON 讀取使用者在網頁勾選的通知規則與每檔目標價。"""
    cfg = dict(DEFAULT_ALERT_CONFIG)
    raw = (holdings_json_env if holdings_json_env is not None else os.environ.get("HOLDINGS_JSON", "")).strip()
    targets = {}
    if raw:
        try:
            data = json.loads(raw)
            user_alerts = data.get("alerts")
            if isinstance(user_alerts, dict):
                for k in DEFAULT_ALERT_CONFIG:
                    if k in user_alerts:
                        cfg[k] = user_alerts[k]
            for h in data.get("holdings") or []:
                tid = str(h.get("id", "")).upper()
                if not tid:
                    continue
                tb = h.get("targetBuy")
                ts = h.get("targetSell")
                if tb is not None or ts is not None:
                    targets[tid] = {
                        "target_buy": float(tb) if tb not in (None, "") else None,
                        "target_sell": float(ts) if ts not in (None, "") else None,
                    }
        except Exception as e:
            print(f"⚠️ 解析 HOLDINGS_JSON 通知設定失敗（{e}），使用預設通知規則")
    return cfg, targets


def load_alert_state(path=ALERT_STATE_FILE):
    today = now_tw().strftime("%Y-%m-%d")
    month = today[:7]
    default_state = {
        "month": month,
        "monthly_sent": 0,
        "daily_sent": {},
        "capitol_sent_ids": [],
    }
    if not os.path.exists(path):
        return default_state
    try:
        with open(path, "r", encoding="utf-8") as f:
            st = json.load(f)
        if st.get("month") != month:
            st["month"] = month
            st["monthly_sent"] = 0
        # 僅保留最近 14 天的去重紀錄，避免檔案膨脹
        daily = st.get("daily_sent") or {}
        cutoff = (now_tw() - timedelta(days=14)).strftime("%Y-%m-%d")
        st["daily_sent"] = {d: keys for d, keys in daily.items() if d >= cutoff}
        st["capitol_sent_ids"] = (st.get("capitol_sent_ids") or [])[-200:]
        return st
    except Exception as e:
        print(f"⚠️ 讀取 {path} 失敗（{e}），重新初始化通知狀態")
        return default_state


def save_alert_state(state, path=ALERT_STATE_FILE):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=2)


def _format_price(price, currency):
    if price is None:
        return "--"
    return f"${price:,.2f}" if currency == "USD" else f"NT${price:,.2f}"


def evaluate_signals(holdings_items, capitol_matches=None, config=None, targets_map=None, state=None):
    """根據使用者挑選的條件比對所有標的，回傳「尚未通知過」的買點／賣點／巨頭異動訊號清單。"""
    cfg = config or dict(DEFAULT_ALERT_CONFIG)
    targets = targets_map or {}
    st = state or load_alert_state()
    today = now_tw().strftime("%Y-%m-%d")
    sent_today = set((st.get("daily_sent") or {}).get(today, []))
    sent_capitol = set(st.get("capitol_sent_ids") or [])

    buy_signals = []
    sell_signals = []
    capitol_signals = []
    new_daily_keys = []
    new_capitol_ids = []

    if not cfg.get("enabled", True):
        return buy_signals, sell_signals, capitol_signals, new_daily_keys, new_capitol_ids

    for h in holdings_items:
        if h.get("error"):
            continue
        tid = str(h.get("id", "")).upper()
        name = h.get("name", tid)
        cur = h.get("currency", "TWD")
        price = h.get("close")
        k = h.get("k_value")
        d = h.get("d_value")
        sig = h.get("kd_signal")
        p_str = _format_price(price, cur)

        # 1. 自訂目標買價 / 目標賣價
        if cfg.get("target_price", True):
            tinfo = targets.get(tid) or {}
            tb = h.get("target_buy") if h.get("target_buy") is not None else tinfo.get("target_buy")
            ts = h.get("target_sell") if h.get("target_sell") is not None else tinfo.get("target_sell")
            if isinstance(price, (int, float)) and isinstance(tb, (int, float)) and tb > 0 and price <= tb:
                key = f"{tid}:target_buy"
                if key not in sent_today:
                    buy_signals.append(f"• {tid} {name}｜現價 {p_str} ≤ 目標買價 {_format_price(tb, cur)}")
                    new_daily_keys.append(key)
            if isinstance(price, (int, float)) and isinstance(ts, (int, float)) and ts > 0 and price >= ts:
                key = f"{tid}:target_sell"
                if key not in sent_today:
                    sell_signals.append(f"• {tid} {name}｜現價 {p_str} ≥ 目標賣價 {_format_price(ts, cur)}")
                    new_daily_keys.append(key)

        # 2. KD 黃金交叉（買點訊號）
        if cfg.get("kd_golden_cross", True) and sig == "黃金交叉" and k is not None and d is not None:
            max_k = cfg.get("kd_golden_max_k")
            if max_k is None or k <= float(max_k):
                key = f"{tid}:kd_golden"
                if key not in sent_today:
                    zone = "低檔" if k < 30 else ""
                    buy_signals.append(f"• {tid} {name}｜{zone}KD 黃金交叉（K={k} / D={d}，現價 {p_str}）")
                    new_daily_keys.append(key)

        # 3. KD 死亡交叉（賣點警戒）
        if cfg.get("kd_death_cross", True) and sig == "死亡交叉" and k is not None and d is not None:
            min_k = cfg.get("kd_death_min_k")
            if min_k is None or k >= float(min_k):
                key = f"{tid}:kd_death"
                if key not in sent_today:
                    zone = "高檔" if k > 70 else ""
                    sell_signals.append(f"• {tid} {name}｜{zone}KD 死亡交叉（K={k} / D={d}，現價 {p_str}）")
                    new_daily_keys.append(key)

        # 4. KD 低檔超賣（買點留意）
        oversold_th = cfg.get("kd_oversold_threshold", 20)
        if cfg.get("kd_oversold", True) and k is not None and k < float(oversold_th):
            key = f"{tid}:kd_oversold"
            if key not in sent_today:
                buy_signals.append(f"• {tid} {name}｜KD 低檔超賣（K={k} < {oversold_th}，D={d}，現價 {p_str}）")
                new_daily_keys.append(key)

        # 5. KD 高檔超買（賣點警戒）
        overbought_th = cfg.get("kd_overbought_threshold", 80)
        if cfg.get("kd_overbought", True) and k is not None and k > float(overbought_th):
            key = f"{tid}:kd_overbought"
            if key not in sent_today:
                sell_signals.append(f"• {tid} {name}｜KD 高檔超買（K={k} > {overbought_th}，D={d}，現價 {p_str}）")
                new_daily_keys.append(key)

    # 6. Capitol Trades 持股巨頭異動（跨日依 tx_id 去重）
    if cfg.get("capitol_trades", True) and capitol_matches:
        for t in capitol_matches:
            tx_id = str(t.get("tx_id") or f"{t.get('ticker')}:{t.get('politician')}:{t.get('tx_date')}")
            if tx_id in sent_capitol:
                continue
            capitol_signals.append(
                f"• {t.get('ticker')}｜{t.get('politician')}（{t.get('party_zh', '')}・{t.get('chamber_zh', '')}）"
                f"{t.get('tx_zh', '')} {t.get('value_label', '')}（揭露 {t.get('pub_date', '')}）"
            )
            new_capitol_ids.append(tx_id)

    return buy_signals, sell_signals, capitol_signals, new_daily_keys, new_capitol_ids


def compose_line_message(source_label, buy_signals, sell_signals, capitol_signals, summary_text=None):
    """組裝精簡、易讀的單則 LINE 通知訊息（多檔訊號合併為 1 則，節省免費額度）。"""
    ts = now_tw().strftime("%m/%d %H:%M")
    lines = [f"📊 投資戰情室｜{source_label}（{ts}）"]

    if buy_signals:
        lines.append("\n🟢 【建議買點／低檔訊號】")
        lines.extend(buy_signals)

    if sell_signals:
        lines.append("\n🔴 【賣點警戒／高檔訊號】")
        lines.extend(sell_signals)

    if capitol_signals:
        lines.append("\n★ 【Capitol Trades 持股巨頭異動】")
        lines.extend(capitol_signals)

    if summary_text and not (buy_signals or sell_signals or capitol_signals):
        lines.append(f"\n📌 今日摘要\n{summary_text}")

    lines.append(f"\n🔗 開啟戰情室：{SITE_URL}")
    return "\n".join(lines)[:4800]


def send_line_push(text, dry_run=False):
    """僅使用 Push API 點對點發送給 LINE_USER_ID 本人，絕不群發給其他好友。"""
    token = os.environ.get("LINE_CHANNEL_ACCESS_TOKEN", "").strip()
    user_id = os.environ.get("LINE_USER_ID", "").strip()

    if dry_run:
        print("🧪 [DRY RUN] 模擬發送 LINE 私人推播：")
        print(text)
        return True

    if not token or not user_id:
        print("ℹ️ 未設定 LINE_CHANNEL_ACCESS_TOKEN 或 LINE_USER_ID，略過 LINE 推播")
        return False

    if not user_id.startswith("U"):
        print("⚠️ LINE_USER_ID 必須是「U」開頭的個人 User ID，為避免誤發至群組已中止推播")
        return False

    resp = requests.post(
        "https://api.line.me/v2/bot/message/push",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
        json={
            "to": user_id,
            "messages": [{"type": "text", "text": text}],
        },
        timeout=15,
    )
    if resp.status_code == 200:
        print("✅ LINE 私人推播發送成功（僅限本人接收）")
        return True
    print(f"⚠️ LINE 推播失敗（HTTP {resp.status_code}）：{resp.text[:300]}")
    return False


def notify_if_triggered(
    holdings_items,
    source="intraday",
    capitol_matches=None,
    summary_text=None,
    state_path=ALERT_STATE_FILE,
    dry_run=False,
):
    """完整執行：讀取設定 → 比對訊號 → 檢查月上限 → 發送單則私人推播 → 更新去重狀態。"""
    cfg, targets = load_alert_config()
    if not cfg.get("enabled", True):
        print("ℹ️ LINE 推播已於設定中停用")
        return False

    state = load_alert_state(state_path)
    monthly_limit = int(cfg.get("monthly_limit", 170) or 170)
    if state.get("monthly_sent", 0) >= monthly_limit:
        print(f"⚠️ 本月已發送 {state['monthly_sent']} 則 LINE 推播，達到安全上限 {monthly_limit} 則，暫停發送以保留免費額度")
        return False

    buy_sig, sell_sig, cap_sig, new_daily_keys, new_cap_ids = evaluate_signals(
        holdings_items,
        capitol_matches=capitol_matches,
        config=cfg,
        targets_map=targets,
        state=state,
    )

    should_send_summary = (source == "daily" and cfg.get("daily_summary", False) and bool(summary_text))
    if not (buy_sig or sell_sig or cap_sig or should_send_summary):
        print("ℹ️ 本次檢查無新觸發的買賣點或巨頭異動訊號，不發送 LINE 通知（省額度）")
        return False

    source_label = "每日晨報訊號" if source == "daily" else "盤中即時訊號"
    msg = compose_line_message(source_label, buy_sig, sell_sig, cap_sig, summary_text=summary_text if should_send_summary else None)

    sent = send_line_push(msg, dry_run=dry_run)
    if sent and not dry_run:
        today = now_tw().strftime("%Y-%m-%d")
        daily_list = state.setdefault("daily_sent", {}).setdefault(today, [])
        for k in new_daily_keys:
            if k not in daily_list:
                daily_list.append(k)
        for cid in new_cap_ids:
            if cid not in state["capitol_sent_ids"]:
                state["capitol_sent_ids"].append(cid)
        state["monthly_sent"] = int(state.get("monthly_sent", 0)) + 1
        save_alert_state(state, state_path)
        print(f"📌 已記錄去重狀態（本月累計推播 {state['monthly_sent']}/{monthly_limit} 則）")
    return sent

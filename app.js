/* ==========================================================================
   投資戰情室 LIVE · Frontend Application Logic
   ========================================================================== */

const STOCK_DB = [
  { id: '0050', name: '元大台灣50', category: '台股大盤', currency: 'TWD' },
  { id: '0056', name: '元大高股息', category: '台灣科技', currency: 'TWD' },
  { id: '00646', name: '元大S&P500', category: '美股成長', currency: 'TWD' },
  { id: '00662', name: '富邦NASDAQ', category: '美股成長', currency: 'TWD' },
  { id: '00713', name: '元大台灣高息低波', category: '防禦型', currency: 'TWD' },
  { id: '00878', name: '國泰永續高股息', category: '台灣科技', currency: 'TWD' },
  { id: '00919', name: '群益台灣精選高息', category: '台灣科技', currency: 'TWD' },
  { id: '00929', name: '復華台灣科技優息', category: '台灣科技', currency: 'TWD' },
  { id: '00679B', name: '元大美債20年', category: '債券避險', currency: 'TWD' },
  { id: 'KLAC', name: 'KLA Corporation', category: '美股個股', currency: 'USD' },
  { id: 'SPCX', name: 'SpaceX', category: '美股個股', currency: 'USD' },
  { id: 'VOO', name: 'Vanguard S&P500', category: '美股成長', currency: 'USD' },
  { id: 'QQQ', name: 'Invesco QQQ', category: '美股成長', currency: 'USD' },
  { id: 'AAPL', name: 'Apple', category: '美股個股', currency: 'USD' },
  { id: 'NVDA', name: 'NVIDIA', category: '美股個股', currency: 'USD' },
  { id: 'TSM', name: '台積電ADR', category: '美股個股', currency: 'USD' },
];

const DEFAULT_HOLDINGS = [
  { id: '0050', name: '元大台灣50', shares: 5990, buyPrice: 102.54, currentPrice: 102.54, category: '台股大盤', currency: 'TWD' },
  { id: '00646', name: '元大S&P500', shares: 4000, buyPrice: 60.28, currentPrice: 60.28, category: '美股成長', currency: 'TWD' },
  { id: '00662', name: '富邦NASDAQ', shares: 4000, buyPrice: 101.26, currentPrice: 101.26, category: '美股成長', currency: 'TWD' },
  { id: '00713', name: '元大台灣高息低波', shares: 8000, buyPrice: 52.71, currentPrice: 52.71, category: '防禦型', currency: 'TWD' },
  { id: '00919', name: '群益台灣精選高息', shares: 18000, buyPrice: 23.67, currentPrice: 23.67, category: '台灣科技', currency: 'TWD' },
  { id: 'KLAC', name: 'KLA Corporation', shares: 40, buyPrice: 181.33, currentPrice: 181.33, category: '美股個股', currency: 'USD' },
  { id: 'SPCX', name: 'SpaceX', shares: 1, buyPrice: 138.94, currentPrice: 138.94, category: '美股個股', currency: 'USD' },
];

const CATEGORY_COLORS = {
  '台股大盤': '#1A4D3E',
  '美股成長': '#2F6F5E',
  '防禦型': '#5E8C6A',
  '台灣科技': '#C06B47',
  '美股個股': '#C48B3B',
  '債券避險': '#7A8396',
  '現金': '#A8A295',
};

const DEFAULT_ALERT_CONFIG = {
  enabled: true,
  kd_golden_cross: true,
  kd_golden_max_k: 30,
  kd_death_cross: true,
  kd_death_min_k: 70,
  kd_oversold: true,
  kd_oversold_threshold: 20,
  kd_overbought: true,
  kd_overbought_threshold: 80,
  target_price: true,
  capitol_trades: true,
  daily_summary: false,
  monthly_limit: 170,
};

// Application State
let holdings = JSON.parse(JSON.stringify(DEFAULT_HOLDINGS));
let alertConfig = { ...DEFAULT_ALERT_CONFIG };
let capital = 85116;
let fxRate = 32.5;
let autoRefresh = false;
let autoRefreshTimer = null;
let kValue0050 = null;
let klineDataCache = {};
let grades = {};
let reportData = null;
let reportMarketData = null;
let priceSource = {};
let assetHistory = [];
let trendRange = 'all';
let holdingsSort = 'value';
let editingIndex = null;
let activeKlineId = '0050';
let activeNewsFilter = 'all';
let activeCapitolFilter = 'all';
let klineHoverIdx = -1;
let trendHoverIdx = -1;

// ==================== Helpers ====================

const $ = (id) => document.getElementById(id);

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatCurrency(num, cur = 'TWD') {
  const n = Number(num) || 0;
  return new Intl.NumberFormat('zh-TW', {
    style: 'currency',
    currency: cur,
    minimumFractionDigits: cur === 'USD' ? 2 : 0,
    maximumFractionDigits: cur === 'USD' ? 2 : 0,
  }).format(n);
}

function formatShortTWD(n) {
  const abs = Math.abs(n);
  if (abs >= 100000000) return `${(n / 100000000).toFixed(2)}億`;
  if (abs >= 10000) return `${(n / 10000).toFixed(1)}萬`;
  return Math.round(n).toLocaleString();
}

function formatPct(v, digits = 2) {
  if (v == null || Number.isNaN(v)) return '--';
  return `${v >= 0 ? '+' : ''}${Number(v).toFixed(digits)}%`;
}

function toTWD(h) {
  return h.currency === 'USD' ? h.currentPrice * fxRate : h.currentPrice;
}

function toTWDBuy(h) {
  return h.currency === 'USD' ? h.buyPrice * fxRate : h.buyPrice;
}

function getSymbol(h) {
  return h.currency === 'TWD' ? `${h.id}.TW` : h.id;
}

function getExternalLink(h) {
  return h.currency === 'TWD'
    ? `https://tw.stock.yahoo.com/quote/${h.id}.TW`
    : `https://finance.yahoo.com/quote/${h.id}`;
}

function cssVar(name, fallback = '') {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

// ==================== Theme ====================

function initTheme() {
  const saved = localStorage.getItem('sw_theme');
  if (saved === 'dark') {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
  syncThemeIcons();
}

function syncThemeIcons() {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  $('themeIconSun').classList.toggle('hidden', !isDark);
  $('themeIconMoon').classList.toggle('hidden', isDark);
}

function toggleTheme() {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  if (isDark) {
    document.documentElement.removeAttribute('data-theme');
    localStorage.setItem('sw_theme', 'light');
  } else {
    document.documentElement.setAttribute('data-theme', 'dark');
    localStorage.setItem('sw_theme', 'dark');
  }
  syncThemeIcons();
  drawAssetTrend();
  drawDistributionPie();
  if (activeKlineId) drawKlineFor(activeKlineId);
}

// ==================== Local Storage ====================

function loadLocalState() {
  try {
    const sh = localStorage.getItem('sw_holdings');
    if (sh) {
      const parsed = JSON.parse(sh);
      if (Array.isArray(parsed) && parsed.length) holdings = parsed;
    }
  } catch (e) { console.error(e); }

  try {
    const sc = localStorage.getItem('sw_cash');
    if (sc !== null && !Number.isNaN(Number(sc))) capital = Number(sc);
  } catch (e) { console.error(e); }

  try {
    const sa = localStorage.getItem('sw_alerts');
    if (sa) {
      const parsed = JSON.parse(sa);
      if (parsed && typeof parsed === 'object') alertConfig = { ...DEFAULT_ALERT_CONFIG, ...parsed };
    }
  } catch (e) { console.error(e); }
}

function saveHoldings() {
  try { localStorage.setItem('sw_holdings', JSON.stringify(holdings)); } catch (e) { console.error(e); }
}

function saveCash() {
  try { localStorage.setItem('sw_cash', String(capital)); } catch (e) { console.error(e); }
}

function saveAlertConfig() {
  try { localStorage.setItem('sw_alerts', JSON.stringify(alertConfig)); } catch (e) { console.error(e); }
}

// ==================== Technical Calculations ====================

function reportHistoryToKd(history) {
  const opens = [], highs = [], lows = [], closes = [], dates = [];
  history.forEach((r) => {
    if (r.close == null) return;
    opens.push(r.open);
    highs.push(r.high);
    lows.push(r.low);
    closes.push(r.close);
    dates.push(new Date(`${r.date}T00:00:00`));
  });
  return { opens, highs, lows, closes, dates };
}

function calculateKDSeries(highs, lows, closes, n = 9) {
  let k = 50, d = 50;
  const kSeries = [], dSeries = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < n - 1) {
      kSeries.push(null);
      dSeries.push(null);
      continue;
    }
    const h9 = Math.max(...highs.slice(i - n + 1, i + 1));
    const l9 = Math.min(...lows.slice(i - n + 1, i + 1));
    const rsv = h9 === l9 ? 50 : ((closes[i] - l9) / (h9 - l9)) * 100;
    k = (2 / 3) * k + (1 / 3) * rsv;
    d = (2 / 3) * d + (1 / 3) * k;
    kSeries.push(k);
    dSeries.push(d);
  }
  return { kSeries, dSeries };
}

function latestKD(highs, lows, closes) {
  if (!closes || closes.length < 9) return null;
  const { kSeries, dSeries } = calculateKDSeries(highs, lows, closes);
  const idx = kSeries.length - 1;
  return {
    k: kSeries[idx],
    d: dSeries[idx],
    prevK: idx > 0 ? kSeries[idx - 1] : null,
    prevD: idx > 0 ? dSeries[idx - 1] : null,
  };
}

function calcMA(closes, period) {
  return closes.map((_, i) => {
    if (i < period - 1) return null;
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += closes[j];
    return sum / period;
  });
}

function crossSignalText(kd) {
  if (!kd) return '';
  if (kd.prevK != null && kd.prevD != null) {
    if (kd.prevK <= kd.prevD && kd.k > kd.d) return '黃金交叉（短線偏多）';
    if (kd.prevK >= kd.prevD && kd.k < kd.d) return '死亡交叉（短線偏空）';
  }
  if (kd.k > kd.d) return 'K > D（相對偏多）';
  if (kd.k < kd.d) return 'K < D（相對偏空）';
  return 'K = D';
}

function computeGrade(h) {
  const symbol = getSymbol(h);
  const kd = klineDataCache[symbol];
  const profitPct = h.buyPrice ? ((h.currentPrice - h.buyPrice) / h.buyPrice) * 100 : 0;
  let momentumPct = 0;
  if (kd && kd.closes.length >= 6) {
    const c0 = kd.closes[kd.closes.length - 1];
    const c5 = kd.closes[kd.closes.length - 6];
    momentumPct = c5 ? ((c0 - c5) / c5) * 100 : 0;
  }
  const rScore = clamp(((profitPct + 20) / 60) * 100, 0, 100);
  const mScore = clamp(((momentumPct + 10) / 20) * 100, 0, 100);
  const score = Math.round(rScore * 0.6 + mScore * 0.4);
  let grade = 'C';
  if (score >= 80) grade = 'S';
  else if (score >= 65) grade = 'A';
  else if (score >= 45) grade = 'B';
  return { grade, score };
}

// ==================== Portfolio Calculations & Rendering ====================

function calculate() {
  let totalCost = 0;
  let totalMarket = 0;
  holdings.forEach((h) => {
    totalCost += h.shares * toTWDBuy(h);
    totalMarket += h.shares * toTWD(h);
  });
  const totalProfit = totalMarket - totalCost;
  const totalReturn = totalCost ? (totalProfit / totalCost) * 100 : 0;
  const totalAssets = totalMarket + capital;

  $('totalCost').textContent = formatCurrency(totalCost);
  $('totalMarket').textContent = formatCurrency(totalMarket);
  $('marketValue').textContent = formatCurrency(totalMarket);
  $('capitalValue').textContent = formatCurrency(capital);
  $('totalAssets').textContent = formatCurrency(totalAssets);
  $('donutCenterVal').textContent = formatShortTWD(totalAssets);
  $('fxBadge').textContent = `USD/TWD ${fxRate.toFixed(2)}`;

  const profitEl = $('totalProfit');
  const returnEl = $('totalReturn');
  const returnBadge = $('returnBadge');
  profitEl.textContent = `${totalProfit >= 0 ? '+' : ''}${formatCurrency(totalProfit)}`;
  returnEl.textContent = formatPct(totalReturn);
  returnBadge.textContent = formatPct(totalReturn);

  const toneClass = totalProfit >= 0 ? 'c-gain' : 'c-loss';
  profitEl.className = `kpi-value ${toneClass}`;
  returnEl.className = `kpi-value ${toneClass}`;
  returnBadge.className = `pill mono ${totalProfit >= 0 ? 'pill-gain' : 'pill-loss'}`;

  // Risk Concentration Alert
  const techVal = holdings
    .filter((h) => h.category === '台灣科技')
    .reduce((sum, h) => sum + h.shares * toTWD(h), 0);
  const techRatio = totalAssets ? (techVal / totalAssets) * 100 : 0;
  if (techRatio > 50) {
    $('riskAlert').classList.remove('hidden');
    $('techRatio').textContent = `${techRatio.toFixed(1)}%`;
  } else {
    $('riskAlert').classList.add('hidden');
  }

  grades = {};
  holdings.forEach((h) => { grades[h.id] = computeGrade(h); });

  renderHoldings(totalAssets);
  renderKdRadar();
  drawDistributionPie();
}

function sourcePillHtml(id) {
  const s = priceSource[id];
  if (s === 'live') return '<span class="pill pill-gain" style="font-size:0.62rem;padding:0.06rem 0.36rem;">即時</span>';
  if (s === 'report') return '<span class="pill pill-neutral" style="font-size:0.62rem;padding:0.06rem 0.36rem;">晨報</span>';
  return '<span class="pill pill-warn" style="font-size:0.62rem;padding:0.06rem 0.36rem;">成本</span>';
}

function renderHoldings(totalAssets = 1) {
  const tbody = $('holdingsTableBody');
  const indexed = holdings.map((h, idx) => ({
    h,
    idx,
    mvTwd: h.shares * toTWD(h),
    retPct: h.buyPrice ? ((h.currentPrice - h.buyPrice) / h.buyPrice) * 100 : 0,
    score: (grades[h.id] || { score: 0 }).score,
  }));

  if (holdingsSort === 'value') indexed.sort((a, b) => b.mvTwd - a.mvTwd);
  else if (holdingsSort === 'return') indexed.sort((a, b) => b.retPct - a.retPct);
  else if (holdingsSort === 'grade') indexed.sort((a, b) => b.score - a.score);

  tbody.innerHTML = indexed.map(({ h, idx, mvTwd, retPct }) => {
    if (editingIndex === idx) {
      return `
        <tr>
          <td colspan="8" style="background:var(--bg-subtle);">
            <div style="display:flex;align-items:flex-end;gap:0.75rem;flex-wrap:wrap;padding:0.4rem 0.25rem;">
              <div style="min-width:130px;font-weight:600;">${escapeHtml(h.id)} ${escapeHtml(h.name)}</div>
              <div style="width:105px;"><label class="form-label">持股數</label><input type="number" id="editShares_${idx}" value="${h.shares}" step="any"></div>
              <div style="width:115px;"><label class="form-label">成本均價</label><input type="number" id="editBuyPrice_${idx}" value="${h.buyPrice}" step="0.01"></div>
              <div style="width:115px;"><label class="form-label">目標買價</label><input type="number" id="editTargetBuy_${idx}" value="${h.targetBuy ?? ''}" placeholder="選填" step="0.01"></div>
              <div style="width:115px;"><label class="form-label">目標賣價</label><input type="number" id="editTargetSell_${idx}" value="${h.targetSell ?? ''}" placeholder="選填" step="0.01"></div>
              <div style="display:flex;gap:0.4rem;">
                <button class="btn btn-gain btn-sm" type="button" onclick="saveHoldingEdit(${idx})">儲存</button>
                <button class="btn btn-secondary btn-sm" type="button" onclick="cancelHoldingEdit()">取消</button>
              </div>
            </div>
          </td>
        </tr>`;
    }

    const profitOrig = (h.currentPrice - h.buyPrice) * h.shares;
    const weightPct = totalAssets > 0 ? (mvTwd / totalAssets) * 100 : 0;
    const g = grades[h.id] || { grade: 'B', score: 50 };
    const tone = profitOrig >= 0 ? 'c-gain' : 'c-loss';
    const curPrefix = h.currency === 'USD' ? '$' : 'NT$';
    const targetTags = [];
    if (h.targetBuy) targetTags.push(`<span class="pill pill-gain mono" style="font-size:0.6rem;padding:0.04rem 0.34rem;">買≤${h.targetBuy}</span>`);
    if (h.targetSell) targetTags.push(`<span class="pill pill-loss mono" style="font-size:0.6rem;padding:0.04rem 0.34rem;">賣≥${h.targetSell}</span>`);

    return `
      <tr>
        <td>
          <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
            <a class="holding-link mono" href="${getExternalLink(h)}" target="_blank" rel="noopener">${escapeHtml(h.id)}</a>
            <span style="font-weight:500;">${escapeHtml(h.name)}</span>
            <span class="pill ${h.currency === 'USD' ? 'pill-warn' : 'pill-accent'}" style="font-size:0.62rem;padding:0.06rem 0.36rem;">${h.currency}</span>
          </div>
          <div class="c-muted" style="font-size:0.72rem;margin-top:0.15rem;display:flex;gap:0.35rem;align-items:center;flex-wrap:wrap;">
            <span>${escapeHtml(h.category)}</span>
            ${targetTags.join('')}
          </div>
        </td>
        <td>
          <span class="grade-chip grade-${g.grade}" title="綜合評分 ${g.score} 分">${g.grade}</span>
        </td>
        <td class="text-right mono">${h.shares.toLocaleString()}</td>
        <td class="text-right mono">${curPrefix}${h.buyPrice}</td>
        <td class="text-right">
          <div class="mono" style="font-weight:600;">${curPrefix}${h.currentPrice}</div>
          <div style="margin-top:0.15rem;">${sourcePillHtml(h.id)}</div>
        </td>
        <td class="text-right">
          <div class="mono" style="font-weight:600;">${formatCurrency(mvTwd)}</div>
          <div class="c-muted mono" style="font-size:0.72rem;">${weightPct.toFixed(1)}%</div>
        </td>
        <td class="text-right">
          <div class="mono ${tone}" style="font-weight:600;">${h.currency === 'USD' ? `${profitOrig >= 0 ? '+' : '-'}$${Math.abs(profitOrig).toLocaleString('en-US', { maximumFractionDigits: 0 })}` : `${profitOrig >= 0 ? '+' : ''}${formatCurrency(profitOrig)}`}</div>
          <div class="mono ${tone}" style="font-size:0.74rem;">${formatPct(retPct)}</div>
        </td>
        <td class="text-right">
          <div style="display:inline-flex;gap:0.3rem;">
            <button class="btn btn-secondary btn-sm" type="button" onclick="focusKline('${escapeHtml(h.id)}')" title="檢視 K 線">K線</button>
            <button class="btn btn-secondary btn-sm" type="button" onclick="editHolding(${idx})">編輯</button>
            <button class="btn btn-danger-ghost" type="button" onclick="deleteHolding(${idx})">刪除</button>
          </div>
        </td>
      </tr>`;
  }).join('');
}

window.editHolding = function (idx) {
  editingIndex = idx;
  calculate();
};

window.cancelHoldingEdit = function () {
  editingIndex = null;
  calculate();
};

window.saveHoldingEdit = function (idx) {
  const shares = parseFloat($(`editShares_${idx}`).value);
  const buyPrice = parseFloat($(`editBuyPrice_${idx}`).value);
  const tbRaw = $(`editTargetBuy_${idx}`).value.trim();
  const tsRaw = $(`editTargetSell_${idx}`).value.trim();
  if (!shares || shares <= 0 || !buyPrice || buyPrice <= 0) {
    alert('請輸入有效的持股數與成本均價');
    return;
  }
  holdings[idx].shares = shares;
  holdings[idx].buyPrice = buyPrice;
  holdings[idx].targetBuy = tbRaw ? parseFloat(tbRaw) : null;
  holdings[idx].targetSell = tsRaw ? parseFloat(tsRaw) : null;
  editingIndex = null;
  saveHoldings();
  calculate();
};

window.deleteHolding = function (idx) {
  const h = holdings[idx];
  if (!confirm(`確定要移除 ${h.id} ${h.name} 嗎？`)) return;
  holdings.splice(idx, 1);
  saveHoldings();
  populateSelectors();
  calculate();
};

window.focusKline = function (id) {
  activeKlineId = id;
  renderKlinePills();
  drawKlineFor(id);
  const sec = $('technical');
  if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

// ==================== KD(9,3,3) Cross & Relationship Radar ====================

function kdZoneMeta(k) {
  if (k == null) return { label: '資料不足', cls: 'pill-neutral' };
  if (k < 20) return { label: '低檔超賣 (<20)', cls: 'pill-gain' };
  if (k < 50) return { label: '偏弱整理 (20–50)', cls: 'pill-warn' };
  if (k <= 80) return { label: '偏強區間 (50–80)', cls: 'pill-accent' };
  return { label: '高檔超買 (>80)', cls: 'pill-loss' };
}

function kdCrossMeta(res) {
  if (!res) return { short: '--', detail: '尚無足夠日線資料（需至少 9 個交易日）', cls: 'pill-neutral', type: 'none' };
  const spread = res.k - res.d;
  const spreadStr = `${spread >= 0 ? '+' : ''}${spread.toFixed(1)}`;
  if (res.prevK != null && res.prevD != null) {
    if (res.prevK <= res.prevD && res.k > res.d) {
      return {
        short: '黃金交叉',
        detail: `K(${res.k.toFixed(1)}) 由下往上穿越 D(${res.d.toFixed(1)})，差值 ${spreadStr}，短線動能轉強`,
        cls: 'pill-gain',
        type: 'golden',
      };
    }
    if (res.prevK >= res.prevD && res.k < res.d) {
      return {
        short: '死亡交叉',
        detail: `K(${res.k.toFixed(1)}) 由上往下跌破 D(${res.d.toFixed(1)})，差值 ${spreadStr}，留意短線轉弱`,
        cls: 'pill-loss',
        type: 'death',
      };
    }
  }
  if (res.k > res.d) {
    return {
      short: 'K > D 偏多',
      detail: `K 線位於 D 線上方（K−D = ${spreadStr}），短線維持偏多結構`,
      cls: 'pill-gain',
      type: 'bull',
    };
  }
  if (res.k < res.d) {
    return {
      short: 'K < D 偏空',
      detail: `K 線位於 D 線下方（K−D = ${spreadStr}），短線動能偏弱整理`,
      cls: 'pill-loss',
      type: 'bear',
    };
  }
  return { short: 'K = D 糾結', detail: 'K 與 D 數值重疊，留意近期方向表態', cls: 'pill-neutral', type: 'flat' };
}

function renderKdRadar() {
  let golden = 0, death = 0, bull = 0, bear = 0, oversold = 0, overbought = 0;
  const rows = holdings.map((h) => {
    const kd = klineDataCache[getSymbol(h)];
    const res = kd ? latestKD(kd.highs, kd.lows, kd.closes) : null;
    const cross = kdCrossMeta(res);
    const zone = kdZoneMeta(res ? res.k : null);
    if (res) {
      if (cross.type === 'golden') golden++;
      if (cross.type === 'death') death++;
      if (res.k > res.d) bull++;
      else if (res.k < res.d) bear++;
      if (res.k < 20) oversold++;
      if (res.k > 80) overbought++;
    }
    return { h, res, cross, zone };
  });

  // Update Hero 4th KPI Card
  const heroVal = $('heroKdValue');
  const heroMeta = $('heroKdMeta');
  if (bull + bear === 0) {
    heroVal.textContent = '--';
    heroVal.className = 'kpi-value';
    heroMeta.textContent = '載入全持股 KD(9,3,3) 資料中...';
  } else {
    heroVal.textContent = `偏多 ${bull} / 偏空 ${bear}`;
    heroVal.className = `kpi-value ${bull >= bear ? 'c-gain' : 'c-loss'}`;
    const tags = [];
    if (golden) tags.push(`<span class="pill pill-gain">黃金交叉 ${golden}</span>`);
    if (death) tags.push(`<span class="pill pill-loss">死亡交叉 ${death}</span>`);
    if (oversold) tags.push(`<span class="pill pill-accent">超賣 ${oversold}</span>`);
    if (overbought) tags.push(`<span class="pill pill-warn">超買 ${overbought}</span>`);
    if (!tags.length) tags.push(`<span class="pill pill-neutral">無即時交叉</span>`);
    heroMeta.innerHTML = tags.join(' ');
  }

  // Update Selected Stock KD Detail + Gauge
  renderKValueSelector();

  // Render All-Holdings KD Cross Radar List
  const listEl = $('kdRadarList');
  const selectedId = $('kValueSelect') ? $('kValueSelect').value : activeKlineId;
  listEl.innerHTML = rows.map(({ h, res, cross }) => {
    const kdText = res ? `K ${res.k.toFixed(1)} / D ${res.d.toFixed(1)}` : '--';
    const spread = res ? res.k - res.d : null;
    const spreadTxt = spread != null ? `${spread >= 0 ? '+' : ''}${spread.toFixed(1)}` : '';
    const extraTag = res && res.k < 20
      ? '<span class="pill pill-accent" style="font-size:0.62rem;padding:0.05rem 0.34rem;">超賣</span>'
      : res && res.k > 80
        ? '<span class="pill pill-warn" style="font-size:0.62rem;padding:0.05rem 0.34rem;">超買</span>'
        : '';
    return `
      <div class="kd-radar-row ${h.id === selectedId ? 'active' : ''}" onclick="selectKdStock('${escapeHtml(h.id)}')">
        <div style="display:flex;align-items:center;gap:0.45rem;min-width:0;">
          <strong class="mono">${escapeHtml(h.id)}</strong>
          <span class="c-muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:95px;">${escapeHtml(h.name)}</span>
        </div>
        <div style="display:flex;align-items:center;gap:0.4rem;flex-shrink:0;">
          <span class="mono" style="font-size:0.73rem;">${kdText}</span>
          ${spreadTxt ? `<span class="mono c-muted" style="font-size:0.68rem;">(${spreadTxt})</span>` : ''}
          ${extraTag}
          <span class="pill ${cross.cls}" style="font-size:0.64rem;padding:0.06rem 0.42rem;">${cross.short}</span>
        </div>
      </div>`;
  }).join('');
}

window.selectKdStock = function (id) {
  const sel = $('kValueSelect');
  if (sel) sel.value = id;
  activeKlineId = id;
  renderKlinePills();
  renderKdRadar();
  drawKlineFor(id);
};

function populateSelectors() {
  const kSel = $('kValueSelect');
  const prevK = kSel.value;
  kSel.innerHTML = holdings.map((h) => `<option value="${escapeHtml(h.id)}">${escapeHtml(h.id)} ${escapeHtml(h.name)}</option>`).join('');
  if (prevK && holdings.some((h) => h.id === prevK)) kSel.value = prevK;
  else if (holdings.some((h) => h.id === '0050')) kSel.value = '0050';
  else if (holdings.length) kSel.value = holdings[0].id;

  if (!holdings.some((h) => h.id === activeKlineId) && holdings.length) {
    activeKlineId = holdings[0].id;
  }
  renderKlinePills();
  renderKValueSelector();
}

function renderKlinePills() {
  const wrap = $('klineTickerPills');
  wrap.innerHTML = holdings.map((h) => `
    <button type="button" class="chip-filter ${h.id === activeKlineId ? 'active' : ''}" data-kline-id="${escapeHtml(h.id)}">
      ${escapeHtml(h.id)}
    </button>
  `).join('');
  wrap.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectKdStock(btn.dataset.klineId);
    });
  });
}

function renderKValueSelector() {
  const sel = $('kValueSelect');
  if (!sel || !sel.value) return;
  const id = sel.value;
  const h = holdings.find((x) => x.id === id);
  $('kValueLabel').textContent = `${id} 日 K / D`;
  const badge = $('kdSignalBadge');
  if (!h) {
    $('kValue').textContent = '--';
    $('kValueNote').textContent = '';
    if (badge) { badge.className = 'pill pill-neutral'; badge.textContent = '--'; }
    return;
  }
  const kd = klineDataCache[getSymbol(h)];
  const res = kd ? latestKD(kd.highs, kd.lows, kd.closes) : null;
  const cross = kdCrossMeta(res);
  const zone = kdZoneMeta(res ? res.k : null);

  if (badge) {
    badge.className = `pill ${cross.cls}`;
    badge.textContent = cross.short;
  }

  if (res) {
    $('kValue').innerHTML = `<span style="color:#D97706;">${res.k.toFixed(1)}</span> <span class="c-muted" style="font-size:1rem;">/</span> <span style="color:#2563EB;">${res.d.toFixed(1)}</span>`;
    $('kdMarkerK').style.left = `${clamp(res.k, 0, 100)}%`;
    $('kdMarkerD').style.left = `${clamp(res.d, 0, 100)}%`;
    $('kValueNote').innerHTML = `<strong>${cross.short}</strong> · ${cross.detail}。目前位階：<strong>${zone.label}</strong>。`;
  } else {
    $('kValue').textContent = '--';
    $('kdMarkerK').style.left = '50%';
    $('kdMarkerD').style.left = '50%';
    $('kValueNote').textContent = '尚無足夠日線資料（需至少 9 個交易日）。';
  }
}

// ==================== Markdown Renderer & AI Morning Briefing ====================

function renderMarkdown(md) {
  if (!md) return '<p class="c-muted">尚無晨報文字內容。</p>';
  const lines = String(md).replace(/\r\n/g, '\n').split('\n');
  let html = '';
  let inList = false;

  const formatInline = (txt) => {
    let s = escapeHtml(txt);
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(https?:\/\/[^\s<)]+)/g, (url) =>
      `<a href="${url}" target="_blank" rel="noopener" style="margin-left:0.25rem;font-size:0.8rem;white-space:nowrap;">閱讀原文 ↗</a>`
    );
    return s;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (inList) { html += '</ul>'; inList = false; }
      continue;
    }
    if (line.startsWith('### ') || line.startsWith('## ')) {
      if (inList) { html += '</ul>'; inList = false; }
      const title = line.replace(/^#{2,3}\s+/, '').replace(/^【|】$/g, '');
      html += `<h3>${formatInline(title)}</h3>`;
    } else if (/^【[^】]+】/.test(line) && line.length < 36) {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<h3>${formatInline(line.replace(/^【|】$/g, ''))}</h3>`;
    } else if (/^>\s+/.test(line)) {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<blockquote>${formatInline(line.replace(/^>\s+/, ''))}</blockquote>`;
    } else if (/^[-*•]\s+/.test(line)) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${formatInline(line.replace(/^[-*•]\s+/, ''))}</li>`;
    } else {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<p>${formatInline(line)}</p>`;
    }
  }
  if (inList) html += '</ul>';
  return html;
}

function renderMarketTickerStrip(marketData) {
  const specs = [
    { sym: '^TWII', label: '台股加權', dec: 2 },
    { sym: '^GSPC', label: 'S&P 500', dec: 2 },
    { sym: '^IXIC', label: 'NASDAQ', dec: 2 },
    { sym: '^SOX', label: '費城半導體', dec: 2 },
    { sym: '^VIX', label: 'VIX 恐慌', dec: 2, isVix: true },
    { sym: 'TWD=X', label: '美元／台幣', dec: 3 },
  ];

  $('marketTickerStrip').innerHTML = specs.map((sp) => {
    const d = marketData && marketData[sp.sym];
    const close = d && typeof d.close === 'number' ? d.close : null;
    const chgPct = d && typeof d.change_pct === 'number' ? d.change_pct : null;
    let chgHtml = '';
    if (chgPct !== null) {
      const cls = sp.isVix ? (chgPct > 0 ? 'c-loss' : 'c-gain') : (chgPct >= 0 ? 'c-gain' : 'c-loss');
      chgHtml = `<span class="ticker-chg ${cls}">${formatPct(chgPct)}</span>`;
    } else if (sp.isVix && close !== null) {
      const vixTag = close >= 25 ? '<span class="ticker-chg c-loss">偏高警戒</span>' : close >= 18 ? '<span class="ticker-chg c-warn">波動升溫</span>' : '<span class="ticker-chg c-gain">平穩</span>';
      chgHtml = vixTag;
    }
    return `
      <div class="ticker-cell">
        <div class="ticker-name"><span>${sp.label}</span><span class="mono">${sp.sym}</span></div>
        <div class="ticker-val-row">
          <span class="ticker-val">${close !== null ? close.toLocaleString('en-US', { minimumFractionDigits: sp.dec, maximumFractionDigits: sp.dec }) : '--'}</span>
          ${chgHtml}
        </div>
      </div>`;
  }).join('');
}

function renderDiagnosticsTable(list) {
  const tbody = $('diagnosticsTableBody');
  $('diagCountBadge').textContent = list.length;
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="c-muted">尚無個股技術診斷資料。</td></tr>';
    return;
  }

  tbody.innerHTML = list.map((item) => {
    if (item.error) {
      return `<tr><td><strong class="mono">${escapeHtml(item.id)}</strong> ${escapeHtml(item.name)}</td><td colspan="6" class="c-loss">${escapeHtml(item.discipline_note || item.error)}</td></tr>`;
    }
    const cur = item.currency === 'USD' ? '$' : 'NT$';
    const retTone = (item.profit_pct || 0) >= 0 ? 'c-gain' : 'c-loss';
    const d1 = item.change_pct != null ? `<span class="${item.change_pct >= 0 ? 'c-gain' : 'c-loss'}">${formatPct(item.change_pct, 1)}</span>` : '--';
    const d5 = item.ret_5d != null ? `<span class="${item.ret_5d >= 0 ? 'c-gain' : 'c-loss'}">${formatPct(item.ret_5d, 1)}</span>` : '--';
    const d20 = item.ret_20d != null ? `<span class="${item.ret_20d >= 0 ? 'c-gain' : 'c-loss'}">${formatPct(item.ret_20d, 1)}</span>` : '--';
    const trendPillCls = item.ma_trend === '多頭排列' || item.ma_trend === '站上月線偏多' ? 'pill-gain' : item.ma_trend === '空頭排列' ? 'pill-loss' : 'pill-warn';
    const kdTxt = item.k_value != null ? `K ${item.k_value} / D ${item.d_value}` : '--';
    const rsiTxt = item.rsi14 != null ? `RSI ${item.rsi14}` : '';

    return `
      <tr style="cursor:pointer;" onclick="focusKline('${escapeHtml(item.id)}')">
        <td>
          <div class="mono" style="font-weight:700;">${escapeHtml(item.id)}</div>
          <div class="c-muted" style="font-size:0.74rem;">${escapeHtml(item.name)}</div>
        </td>
        <td><span class="grade-chip grade-${item.grade || 'B'}">${item.grade || '--'}</span></td>
        <td class="text-right mono">
          <div style="font-weight:600;">${cur}${item.close}</div>
          <div class="${retTone}" style="font-size:0.74rem;">${formatPct(item.profit_pct)}</div>
        </td>
        <td class="text-right mono" style="font-size:0.75rem;line-height:1.55;">
          <div>1日 ${d1}</div>
          <div>5日 ${d5} · 20日 ${d20}</div>
        </td>
        <td>
          <span class="pill ${trendPillCls}" style="font-size:0.68rem;">${escapeHtml(item.ma_trend || '整理')}</span>
          <div class="c-muted mono" style="font-size:0.7rem;margin-top:0.25rem;">
            ${item.ma5 ?? '--'} / ${item.ma20 ?? '--'} / ${item.ma60 ?? '--'}
          </div>
        </td>
        <td>
          <div class="mono" style="font-size:0.76rem;font-weight:600;">${kdTxt}</div>
          <div class="c-muted" style="font-size:0.72rem;">${escapeHtml(item.kd_signal || '')}${rsiTxt ? ' · ' + rsiTxt : ''}</div>
        </td>
        <td style="max-width:280px;font-size:0.78rem;line-height:1.5;color:var(--ink-secondary);">
          ${escapeHtml(item.discipline_note || '')}
        </td>
      </tr>`;
  }).join('');
}

function renderNewsFeed(newsObj, holdingsAnalysis) {
  const items = [];
  if (newsObj) {
    (newsObj.macro || []).forEach((n) => items.push({ ...n, tag: '總經與半導體', key: 'macro' }));
    (newsObj.policy || []).forEach((n) => items.push({ ...n, tag: '政策與川普', key: 'policy' }));
    if (newsObj.holdings) {
      Object.entries(newsObj.holdings).forEach(([ticker, list]) => {
        (list || []).forEach((n) => items.push({ ...n, tag: ticker, key: ticker }));
      });
    }
  }

  $('newsCountBadge').textContent = items.length;

  const filterKeys = [{ key: 'all', label: `全部 (${items.length})` }];
  const macroCnt = items.filter((i) => i.key === 'macro').length;
  const policyCnt = items.filter((i) => i.key === 'policy').length;
  if (macroCnt) filterKeys.push({ key: 'macro', label: `總經與半導體 (${macroCnt})` });
  if (policyCnt) filterKeys.push({ key: 'policy', label: `政策動向 (${policyCnt})` });
  const tickerKeys = [...new Set(items.filter((i) => i.key !== 'macro' && i.key !== 'policy').map((i) => i.key))];
  tickerKeys.forEach((tk) => filterKeys.push({ key: tk, label: tk }));

  if (!filterKeys.some((f) => f.key === activeNewsFilter)) activeNewsFilter = 'all';

  $('newsFilters').innerHTML = filterKeys.map((f) => `
    <button type="button" class="chip-filter ${f.key === activeNewsFilter ? 'active' : ''}" data-news-filter="${escapeHtml(f.key)}">
      ${escapeHtml(f.label)}
    </button>
  `).join('');

  $('newsFilters').querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeNewsFilter = btn.dataset.newsFilter;
      renderNewsFeed(newsObj, holdingsAnalysis);
    });
  });

  const filtered = activeNewsFilter === 'all' ? items : items.filter((i) => i.key === activeNewsFilter);
  if (!filtered.length) {
    $('newsFeedGrid').innerHTML = '<p class="c-muted" style="font-size:0.84rem;">目前尚無即時新聞資料，下次排程執行後將自動透過 Google News RSS 填入。</p>';
  } else {
    $('newsFeedGrid').innerHTML = filtered.map((n) => `
      <a class="news-item" href="${escapeHtml(n.link || '#')}" target="_blank" rel="noopener">
        <div>
          <div class="news-item-top" style="margin-bottom:0.45rem;">
            <span class="pill ${n.key === 'macro' ? 'pill-accent' : n.key === 'policy' ? 'pill-warn' : 'pill-neutral'}">${escapeHtml(n.tag)}</span>
            <span class="c-muted mono" style="font-size:0.68rem;">${escapeHtml(n.published || '')}</span>
          </div>
          <div class="news-item-title">${escapeHtml(n.title)}</div>
        </div>
        <div class="news-item-meta">
          <span>${escapeHtml(n.source || '財經快訊')}</span>
          <span class="c-accent">閱讀原文 ↗</span>
        </div>
      </a>
    `).join('');
  }

  // Congress Trades
  const trades = [];
  (holdingsAnalysis || []).forEach((h) => {
    (h.congress_trades || []).forEach((t) => trades.push({ ticker: h.id, ...t }));
  });
  if (trades.length) {
    $('congressTradesBox').classList.remove('hidden');
    $('congressTradesContent').innerHTML = trades.map((t) =>
      `<div style="margin-bottom:0.35rem;"><strong class="mono">${escapeHtml(t.ticker)}</strong> · ${escapeHtml(t.politician)} (${escapeHtml(t.party || '')}) ${escapeHtml(t.type || '')} ${escapeHtml(t.amount_range || '')} · ${escapeHtml(t.transaction_date || '')}</div>`
    ).join('');
  } else {
    $('congressTradesBox').classList.add('hidden');
  }
}

function switchBriefingTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
}

function renderCapitolTrades(ct) {
  const trades = (ct && Array.isArray(ct.trades)) ? ct.trades : [];
  const matches = (ct && Array.isArray(ct.holding_matches)) ? ct.holding_matches : [];
  const summary = (ct && ct.summary) || {};

  $('capitolCountBadge').textContent = trades.length;

  // Holding match callout strip right below the verdict banner
  const alertBar = $('capitolHoldingAlertBar');
  if (matches.length) {
    const first = matches[0];
    const extra = matches.length > 1 ? ` 等共 ${matches.length} 筆` : '';
    $('capitolHoldingAlertText').innerHTML = `
      <strong class="c-warn">★ 政商巨頭異動警示（Capitol Trades）：</strong>
      偵測到與您持股相關的 <strong class="mono">${escapeHtml(first.ticker)}</strong> 近期揭露交易 —
      ${escapeHtml(first.politician)}（${escapeHtml(first.party_zh)}・${escapeHtml(first.chamber_zh)}）
      <strong class="${first.tx_type === 'buy' ? 'c-gain' : 'c-loss'}">${escapeHtml(first.tx_zh)} ${escapeHtml(first.value_label)}</strong>${extra}
    `;
    alertBar.classList.remove('hidden');
  } else {
    alertBar.classList.add('hidden');
  }

  // Stats pills in hero
  const stats = [];
  if (summary.total) stats.push(`<span class="pill pill-neutral mono">近期追蹤 ${summary.total} 筆</span>`);
  if (summary.holding_matches) stats.push(`<span class="pill pill-warn mono">★ 持股相符 ${summary.holding_matches} 筆</span>`);
  if (summary.buys != null) stats.push(`<span class="pill pill-gain mono">買進 ${summary.buys}</span>`);
  if (summary.sells != null) stats.push(`<span class="pill pill-loss mono">賣出 ${summary.sells}</span>`);
  if (summary.top_tickers && summary.top_tickers.length) {
    stats.push(`<span class="pill pill-accent mono">熱門標的：${summary.top_tickers.slice(0, 5).map(escapeHtml).join(' · ')}</span>`);
  }
  $('capitolStatsRow').innerHTML = stats.join('');

  // Filter buttons
  const holdingCnt = trades.filter((t) => t.is_holding).length;
  const buyCnt = trades.filter((t) => t.tx_type === 'buy').length;
  const sellCnt = trades.filter((t) => t.tx_type === 'sell').length;
  const bigCnt = trades.filter((t) => (t.value || 0) >= 50000).length;
  const filters = [
    { key: 'all', label: `全部重點 (${trades.length})` },
    ...(holdingCnt ? [{ key: 'holding', label: `★ 與我持股相關 (${holdingCnt})` }] : []),
    { key: 'big', label: `大額 ≥ $50K (${bigCnt})` },
    { key: 'buy', label: `僅看買進 (${buyCnt})` },
    { key: 'sell', label: `僅看賣出 (${sellCnt})` },
  ];
  if (!filters.some((f) => f.key === activeCapitolFilter)) activeCapitolFilter = 'all';

  $('capitolFilters').innerHTML = filters.map((f) => `
    <button type="button" class="chip-filter ${f.key === activeCapitolFilter ? 'active' : ''}" data-ct-filter="${f.key}">
      ${escapeHtml(f.label)}
    </button>
  `).join('');

  $('capitolFilters').querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeCapitolFilter = btn.dataset.ctFilter;
      renderCapitolTrades(ct);
    });
  });

  const filtered = trades.filter((t) => {
    if (activeCapitolFilter === 'holding') return !!t.is_holding;
    if (activeCapitolFilter === 'big') return (t.value || 0) >= 50000;
    if (activeCapitolFilter === 'buy') return t.tx_type === 'buy';
    if (activeCapitolFilter === 'sell') return t.tx_type === 'sell';
    return true;
  });

  const tbody = $('capitolTableBody');
  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="c-muted">目前此篩選條件下無交易紀錄，或可點擊上方按鈕前往 Capitol Trades 官網檢視完整即時清單。</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map((t) => {
    const txPill = t.tx_type === 'buy'
      ? '<span class="pill pill-gain">買進 Buy</span>'
      : t.tx_type === 'sell'
        ? '<span class="pill pill-loss">賣出 Sell</span>'
        : `<span class="pill pill-neutral">${escapeHtml(t.tx_zh || t.tx_type)}</span>`;
    const partyBadge = t.party === 'republican'
      ? '<span class="pill pill-loss" style="font-size:0.62rem;padding:0.06rem 0.36rem;">共和黨</span>'
      : t.party === 'democrat'
        ? '<span class="pill pill-accent" style="font-size:0.62rem;padding:0.06rem 0.36rem;">民主黨</span>'
        : `<span class="pill pill-neutral" style="font-size:0.62rem;padding:0.06rem 0.36rem;">${escapeHtml(t.party_zh || '')}</span>`;
    const holdingTag = t.is_holding ? '<span class="pill pill-warn" style="font-size:0.62rem;padding:0.06rem 0.36rem;">★ 持股</span>' : '';
    const isBig = (t.value || 0) >= 100000;
    const priceStr = typeof t.price === 'number' ? `$${t.price.toFixed(2)}` : '--';

    return `
      <tr class="${t.is_holding ? 'capitol-row-holding' : ''}">
        <td class="mono" style="font-size:0.76rem;white-space:nowrap;">
          <div style="font-weight:600;">${escapeHtml(t.pub_date || '--')}</div>
          <div class="c-muted" style="font-size:0.7rem;">交易 ${escapeHtml(t.tx_date || '--')}</div>
        </td>
        <td>
          <div style="font-weight:600;">${escapeHtml(t.politician)}</div>
          <div style="display:flex;gap:0.3rem;align-items:center;margin-top:0.18rem;">
            ${partyBadge}
            <span class="c-muted" style="font-size:0.7rem;">${escapeHtml(t.chamber_zh || '')}</span>
          </div>
        </td>
        <td>${txPill}</td>
        <td>
          <div style="display:flex;align-items:center;gap:0.38rem;flex-wrap:wrap;">
            <strong class="mono">${escapeHtml(t.ticker)}</strong>
            ${holdingTag}
          </div>
          <div class="c-muted" style="font-size:0.72rem;max-width:210px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${escapeHtml(t.issuer_name)}">${escapeHtml(t.issuer_name)}</div>
        </td>
        <td class="text-right mono" style="font-weight:${isBig ? '700' : '600'};color:${isBig ? 'var(--warn)' : 'var(--ink)'};">
          ${escapeHtml(t.value_label || '--')}
        </td>
        <td class="text-right mono c-muted">${priceStr}</td>
        <td class="text-right" style="white-space:nowrap;">
          <a class="btn btn-secondary btn-sm" href="${escapeHtml(t.trade_url || 'https://www.capitoltrades.com/')}" target="_blank" rel="noopener">詳情 ↗</a>
          ${t.filing_url ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(t.filing_url)}" target="_blank" rel="noopener" title="官方申報書 PDF">PDF</a>` : ''}
        </td>
      </tr>`;
  }).join('');
}

async function loadReport() {
  $('reportTime').textContent = '載入晨報中...';
  try {
    const res = await fetch(`./report.json?_=${Date.now()}`);
    if (!res.ok) throw new Error('report.json 不存在');
    const data = await res.json();
    reportData = data;
    reportMarketData = data.market_data || null;

    if (reportMarketData && reportMarketData['TWD=X'] && typeof reportMarketData['TWD=X'].close === 'number') {
      fxRate = reportMarketData['TWD=X'].close;
    }

    const dt = new Date(data.generated_at);
    const dtStr = dt.toLocaleString('zh-TW', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    $('reportTime').textContent = `產生時間：${dtStr}`;

    renderMarketTickerStrip(reportMarketData);

    // Engine status pill
    const engineBadge = $('reportEngineBadge');
    const fallbackNotice = $('reportFallbackNotice');
    if (data.ai_status === 'ok' && data.ai_model) {
      engineBadge.className = 'pill pill-gain';
      engineBadge.textContent = `Gemini AI (${data.ai_model})`;
      fallbackNotice.classList.add('hidden');
    } else if (data.ai_status === 'fallback') {
      engineBadge.className = 'pill pill-accent';
      engineBadge.textContent = '量化深度分析 + 即時新聞引擎';
      fallbackNotice.classList.remove('hidden');
      fallbackNotice.textContent = `備註：${data.ai_error || '本次晨報由量化技術引擎與即時新聞自動彙整產生，確保每日分析不中斷。'}`;
    } else {
      engineBadge.className = 'pill pill-accent';
      engineBadge.textContent = 'AI 每日晨報';
      fallbackNotice.classList.add('hidden');
    }

    // Structured report or fallback
    const sr = data.structured_report;
    const banner = $('briefingBanner');
    if (sr && sr.sentiment) {
      banner.className = `briefing-banner tone-${sr.sentiment.tone || 'warn'}`;
      $('verdictEmoji').textContent = sr.sentiment.emoji || '🟡';
      $('verdictLabel').textContent = `今日市場燈號：${sr.sentiment.label}`;
      const kdOv = sr.kd_overview || {};
      $('reportKdSummary').textContent = kdOv.summary_text || data.kd_summary || '';
      const gCnt = (kdOv.golden_cross || []).length;
      const dCnt = (kdOv.death_cross || []).length;
      $('verdictRightPill').innerHTML = gCnt > 0
        ? `<span class="pill pill-gain">KD 黃金交叉 ${gCnt} 檔</span>`
        : dCnt > 0
          ? `<span class="pill pill-loss">KD 死亡交叉 ${dCnt} 檔</span>`
          : `<span class="pill pill-neutral">K>D ${kdOv.bullish_count || 0} 檔 · K<D ${kdOv.bearish_count || 0} 檔</span>`;
      renderCapitolTrades(sr.capitol_trades || null);
      renderDiagnosticsTable(sr.holdings_analysis || []);
      renderNewsFeed(sr.news || {}, sr.holdings_analysis || []);
    } else {
      banner.className = 'briefing-banner';
      $('verdictEmoji').textContent = '📊';
      $('verdictLabel').textContent = '今日投資晨報';
      $('reportKdSummary').textContent = data.kd_summary || '';
      renderCapitolTrades(null);
      renderDiagnosticsTable([]);
      renderNewsFeed({}, []);
    }

    $('reportContent').innerHTML = renderMarkdown(data.ai_report || '');

    // Apply report prices & OHLC history to holdings
    applyReportPricesToHoldings();
    calculate();
    drawKlineFor(activeKlineId);

    $('lastUpdate').textContent = `資料基準：晨報 ${dtStr}（點「立即更新」可嘗試抓取即時盤中報價）`;
  } catch (e) {
    console.error(e);
    $('reportTime').textContent = '尚未載入到晨報';
    $('reportContent').innerHTML = '<p class="c-muted">目前讀取不到 report.json，請點右上角「立即觸發新報告」於 GitHub Actions 執行一次後重新載入。</p>';
  }
}

function applyReportPricesToHoldings() {
  if (!reportMarketData) return;
  holdings.forEach((h) => {
    const m = reportMarketData[h.id];
    if (m && typeof m.close === 'number') {
      h.currentPrice = m.close;
      if (!priceSource[h.id]) priceSource[h.id] = 'report';
    }
    if (m && Array.isArray(m.history) && m.history.length) {
      const sym = getSymbol(h);
      if (!klineDataCache[sym]) {
        klineDataCache[sym] = reportHistoryToKd(m.history);
      }
      if (h.id === '0050' && kValue0050 === null && m.k_value != null) {
        kValue0050 = m.k_value;
      }
    }
  });
}

// ==================== Live Yahoo Update ====================

async function fetchYahoo(symbol) {
  const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=1d&range=3mo`);
  if (!res.ok) throw new Error('fetch failed');
  return res.json();
}

function extractOhlc(data) {
  const result = data.chart.result[0];
  const ts = result.timestamp || [];
  const q = result.indicators.quote[0];
  const opens = [], highs = [], lows = [], closes = [], dates = [];
  for (let i = 0; i < ts.length; i++) {
    if (q.close[i] == null) continue;
    opens.push(q.open[i]);
    highs.push(q.high[i]);
    lows.push(q.low[i]);
    closes.push(q.close[i]);
    dates.push(new Date(ts[i] * 1000));
  }
  return { opens, highs, lows, closes, dates };
}

async function updatePrices() {
  const btn = $('updateBtn');
  const icon = $('updateIcon');
  const text = $('updateText');
  icon.classList.add('spin');
  text.textContent = '更新中...';
  btn.disabled = true;

  let failCount = 0;
  try {
    try {
      const fx = await fetchYahoo('TWD=X');
      fxRate = fx.chart.result[0].meta.regularMarketPrice;
    } catch (e) { /* keep report fxRate */ }

    for (let i = 0; i < holdings.length; i++) {
      const h = holdings[i];
      const sym = getSymbol(h);
      try {
        const data = await fetchYahoo(sym);
        const res = data.chart.result[0];
        holdings[i].currentPrice = parseFloat(res.meta.regularMarketPrice.toFixed(2));
        priceSource[h.id] = 'live';
        const kd = extractOhlc(data);
        klineDataCache[sym] = kd;
        if (h.id === '0050' && kd.closes.length >= 9) {
          const latest = latestKD(kd.highs, kd.lows, kd.closes);
          if (latest) kValue0050 = latest.k;
        }
      } catch (e) {
        failCount++;
        const rm = reportMarketData && reportMarketData[h.id];
        if (rm && typeof rm.close === 'number') {
          holdings[i].currentPrice = rm.close;
          priceSource[h.id] = 'report';
        }
        if (rm && Array.isArray(rm.history) && rm.history.length) {
          klineDataCache[sym] = reportHistoryToKd(rm.history);
        }
        if (h.id === '0050' && rm && rm.k_value != null) {
          kValue0050 = rm.k_value;
        }
      }
    }

    const nowStr = new Date().toLocaleString('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    let msg = `最後更新：${nowStr}`;
    if (failCount === holdings.length) {
      msg += ' · 瀏覽器受 CORS 限制無法直連 Yahoo，已自動套用晨報收盤資料';
    } else if (failCount > 0) {
      msg += ` · 其中 ${failCount} 檔改用晨報資料備援`;
    } else {
      msg += ' · 全部標的已更新至即時報價';
    }
    $('lastUpdate').textContent = msg;
    calculate();
    drawKlineFor(activeKlineId);
  } finally {
    icon.classList.remove('spin');
    text.textContent = '立即更新';
    btn.disabled = false;
  }
}

// ==================== Interactive Charts ====================

async function loadAssetHistory() {
  try {
    const res = await fetch(`./asset_history.json?_=${Date.now()}`);
    if (!res.ok) throw new Error('no asset_history.json');
    assetHistory = await res.json();
  } catch (e) {
    assetHistory = [];
  }
  drawAssetTrend();
}

function getFilteredHistory() {
  if (!assetHistory.length) return [];
  if (trendRange === '7') return assetHistory.slice(-7);
  if (trendRange === '30') return assetHistory.slice(-30);
  return assetHistory;
}

function drawAssetTrend() {
  const canvas = $('assetTrendCanvas');
  const statusEl = $('assetTrendStatus');
  if (!canvas) return;

  const data = getFilteredHistory();
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.parentElement.clientWidth || 500;
  const cssH = 230;
  canvas.width = cssW * dpr;
  canvas.height = cssH * dpr;
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const border = cssVar('--border', '#E4DFD4');
  const inkMuted = cssVar('--ink-muted', '#868177');
  const accent = cssVar('--accent', '#1A4D3E');

  if (!data.length) {
    statusEl.textContent = '尚無歷史資產紀錄';
    ctx.fillStyle = inkMuted;
    ctx.font = '13px Inter, sans-serif';
    ctx.fillText('每日晨報執行後將自動累積資產成長曲線', 16, cssH / 2);
    return;
  }

  const first = data[0];
  const last = data[data.length - 1];
  const diff = last.total_assets - first.total_assets;
  const diffPct = first.total_assets ? (diff / first.total_assets) * 100 : 0;
  const tone = diff >= 0 ? 'c-gain' : 'c-loss';
  statusEl.innerHTML = `${first.date} → ${last.date}（共 ${data.length} 筆）· 區間變化 <strong class="mono ${tone}">${diff >= 0 ? '+' : ''}${formatShortTWD(diff)}（${formatPct(diffPct)}）</strong>`;

  const pad = { top: 18, right: 16, bottom: 28, left: 58 };
  const plotW = cssW - pad.left - pad.right;
  const plotH = cssH - pad.top - pad.bottom;

  const vals = data.map((d) => d.total_assets);
  const maxV = Math.max(...vals);
  const minV = Math.min(...vals);
  const span = (maxV - minV) || Math.max(1, maxV * 0.05);
  const yMax = maxV + span * 0.12;
  const yMin = Math.max(0, minV - span * 0.12);
  const yRange = (yMax - yMin) || 1;

  const n = data.length;
  const xOf = (i) => (n <= 1 ? pad.left + plotW / 2 : pad.left + (plotW * i) / (n - 1));
  const yOf = (v) => pad.top + (1 - (v - yMin) / yRange) * plotH;

  // Grid & Y labels
  ctx.strokeStyle = border;
  ctx.lineWidth = 1;
  ctx.fillStyle = inkMuted;
  ctx.font = '11px JetBrains Mono, monospace';
  for (let i = 0; i <= 4; i++) {
    const v = yMin + (yRange * i) / 4;
    const y = yOf(v);
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(cssW - pad.right, y);
    ctx.stroke();
    ctx.fillText(formatShortTWD(v), 4, y + 4);
  }

  // Area Gradient
  const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
  grad.addColorStop(0, `${accent}33`);
  grad.addColorStop(1, `${accent}02`);
  ctx.beginPath();
  ctx.moveTo(xOf(0), yOf(vals[0]));
  vals.forEach((v, i) => ctx.lineTo(xOf(i), yOf(v)));
  ctx.lineTo(xOf(n - 1), pad.top + plotH);
  ctx.lineTo(xOf(0), pad.top + plotH);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // Line
  ctx.beginPath();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2.2;
  ctx.lineJoin = 'round';
  vals.forEach((v, i) => {
    const x = xOf(i), y = yOf(v);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  // X Labels
  ctx.fillStyle = inkMuted;
  ctx.font = '10px JetBrains Mono, monospace';
  const idxs = n > 2 ? [0, Math.floor(n / 2), n - 1] : [0, n - 1];
  idxs.forEach((idx, pos) => {
    const lbl = data[idx].date.slice(5);
    const x = xOf(idx);
    const offset = pos === idxs.length - 1 ? -32 : pos === 0 ? 0 : -16;
    ctx.fillText(lbl, clamp(x + offset, pad.left, cssW - 38), cssH - 8);
  });

  // Hover Crosshair
  if (trendHoverIdx >= 0 && trendHoverIdx < n) {
    const pt = data[trendHoverIdx];
    const hx = xOf(trendHoverIdx);
    const hy = yOf(pt.total_assets);
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = inkMuted;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(hx, pad.top);
    ctx.lineTo(hx, pad.top + plotH);
    ctx.stroke();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(hx, hy, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.strokeStyle = cssVar('--bg-elevated', '#fff');
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

function bindTrendInteraction() {
  const canvas = $('assetTrendCanvas');
  const tip = $('assetTrendTooltip');
  if (!canvas || !tip) return;

  canvas.addEventListener('mousemove', (e) => {
    const data = getFilteredHistory();
    if (!data.length) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const padL = 58, padR = 16;
    const plotW = rect.width - padL - padR;
    const ratio = clamp((x - padL) / plotW, 0, 1);
    const idx = Math.round(ratio * (data.length - 1));
    trendHoverIdx = idx;
    drawAssetTrend();

    const pt = data[idx];
    tip.innerHTML = `
      <div class="mono c-muted" style="font-size:0.7rem;">${pt.date}</div>
      <div style="font-weight:700;margin-top:2px;">總資產 <span class="mono">${formatCurrency(pt.total_assets)}</span></div>
      <div class="c-muted">持股 <span class="mono">${formatCurrency(pt.market_value)}</span></div>
      <div class="c-muted">現金 <span class="mono">${formatCurrency(pt.cash)}</span></div>
    `;
    const leftPos = x > rect.width * 0.62 ? x - 170 : x + 14;
    tip.style.left = `${clamp(leftPos, 8, rect.width - 165)}px`;
    tip.style.top = '16px';
    tip.classList.add('visible');
  });

  canvas.addEventListener('mouseleave', () => {
    trendHoverIdx = -1;
    tip.classList.remove('visible');
    drawAssetTrend();
  });
}

function drawDistributionPie() {
  const canvas = $('distributionPieCanvas');
  const legendEl = $('distributionLegend');
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const size = 186;
  canvas.width = size * dpr;
  canvas.height = size * dpr;
  canvas.style.width = `${size}px`;
  canvas.style.height = `${size}px`;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);

  const dist = {};
  holdings.forEach((h) => {
    dist[h.category] = (dist[h.category] || 0) + h.shares * toTWD(h);
  });
  dist['現金'] = capital;

  const entries = Object.entries(dist).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((s, [, v]) => s + v, 0);
  if (total <= 0) {
    legendEl.innerHTML = '<div class="c-muted">尚無資產資料</div>';
    return;
  }

  const cx = size / 2, cy = size / 2, r = size / 2 - 6;
  let angle = -Math.PI / 2;
  const bgCard = cssVar('--bg-elevated', '#FFFFFF');

  entries.forEach(([cat, val]) => {
    const slice = (val / total) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, angle, angle + slice);
    ctx.closePath();
    ctx.fillStyle = CATEGORY_COLORS[cat] || '#868177';
    ctx.fill();
    ctx.strokeStyle = bgCard;
    ctx.lineWidth = 2;
    ctx.stroke();
    angle += slice;
  });

  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.62, 0, Math.PI * 2);
  ctx.fillStyle = bgCard;
  ctx.fill();

  legendEl.innerHTML = entries.map(([cat, val]) => {
    const pct = ((val / total) * 100).toFixed(1);
    return `
      <div class="legend-item">
        <span class="legend-dot" style="background:${CATEGORY_COLORS[cat] || '#868177'};"></span>
        <span class="legend-name">${escapeHtml(cat)}</span>
        <span class="legend-val">${formatShortTWD(val)}</span>
        <span class="legend-pct">${pct}%</span>
      </div>`;
  }).join('');
}

// ==================== Interactive Candlestick + MA + KD Chart ====================

async function drawKlineFor(id) {
  const h = holdings.find((x) => x.id === id);
  if (!h) return;
  $('klineExternalLink').href = getExternalLink(h);
  const statusEl = $('klineStatus');
  const sym = getSymbol(h);

  let kd = klineDataCache[sym];
  let source = '晨報歷史日線';
  if (!kd) {
    statusEl.textContent = '嘗試抓取日線資料中...';
    try {
      const data = await fetchYahoo(sym);
      kd = extractOhlc(data);
      klineDataCache[sym] = kd;
      source = '即時 Yahoo 日線';
    } catch (e) {
      statusEl.textContent = `${h.id} 尚無 K 線歷史資料（待明早晨報同步或手動更新）`;
      clearKlineCanvas();
      return;
    }
  }
  if (!kd.closes.length) {
    statusEl.textContent = '無可用 K 線資料';
    clearKlineCanvas();
    return;
  }
  const N = Math.min(kd.closes.length, 60);
  statusEl.textContent = `${h.id} ${h.name} · 近 ${N} 個交易日（${source}）`;
  drawCandlestickAndKD(kd);
}

function clearKlineCanvas() {
  const canvas = $('klineCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}

function drawCandlestickAndKD(kd) {
  const canvas = $('klineCanvas');
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.parentElement.clientWidth || 640;
  const cssH = 340;
  canvas.width = cssW * dpr;
  canvas.height = cssH * dpr;
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const N = Math.min(kd.closes.length, 60);
  const start = kd.closes.length - N;
  const ma5Full = calcMA(kd.closes, 5);
  const ma20Full = calcMA(kd.closes, 20);
  const ma60Full = calcMA(kd.closes, 60);
  const { kSeries: kFull, dSeries: dFull } = calculateKDSeries(kd.highs, kd.lows, kd.closes);

  const highs = kd.highs.slice(start);
  const lows = kd.lows.slice(start);
  const opens = kd.opens.slice(start);
  const closes = kd.closes.slice(start);
  const dates = kd.dates.slice(start);
  const ma5 = ma5Full.slice(start);
  const ma20 = ma20Full.slice(start);
  const ma60 = ma60Full.slice(start);
  const kArr = kFull.slice(start);
  const dArr = dFull.slice(start);

  const padL = 54, padR = 14, padT = 14;
  const priceH = 198;
  const gap = 32;
  const kdTop = padT + priceH + gap;
  const kdH = 68;
  const plotW = cssW - padL - padR;
  const xStep = plotW / N;
  const xOf = (i) => padL + i * xStep + xStep / 2;

  const allPriceVals = [...highs, ...lows, ...ma5.filter(Boolean), ...ma20.filter(Boolean), ...ma60.filter(Boolean)];
  const maxP = Math.max(...allPriceVals);
  const minP = Math.min(...allPriceVals);
  const padP = (maxP - minP) * 0.08 || 1;
  const topP = maxP + padP;
  const botP = minP - padP;
  const yPrice = (p) => padT + ((topP - p) / (topP - botP)) * priceH;
  const yKD = (v) => kdTop + ((100 - v) / 100) * kdH;

  const border = cssVar('--border', '#E4DFD4');
  const inkMuted = cssVar('--ink-muted', '#868177');
  const gain = cssVar('--gain', '#157A4F');
  const loss = cssVar('--loss', '#C0392B');

  // Price grid
  ctx.strokeStyle = border;
  ctx.fillStyle = inkMuted;
  ctx.font = '10px JetBrains Mono, monospace';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const p = botP + ((topP - botP) * i) / 4;
    const y = yPrice(p);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(cssW - padR, y);
    ctx.stroke();
    ctx.fillText(p.toFixed(1), 4, y + 3);
  }

  // Candlesticks
  const bodyW = Math.max(Math.min(xStep * 0.62, 10), 2.5);
  for (let i = 0; i < N; i++) {
    const x = xOf(i);
    const isUp = closes[i] >= opens[i];
    const col = isUp ? gain : loss;
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(x, yPrice(highs[i]));
    ctx.lineTo(x, yPrice(lows[i]));
    ctx.stroke();

    const yO = yPrice(opens[i]);
    const yC = yPrice(closes[i]);
    const topY = Math.min(yO, yC);
    const hY = Math.max(Math.abs(yC - yO), 1.5);
    ctx.fillRect(x - bodyW / 2, topY, bodyW, hY);
  }

  // MA Lines
  const drawCurve = (arr, color, yFn) => {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    let started = false;
    arr.forEach((v, i) => {
      if (v == null) return;
      const x = xOf(i), y = yFn(v);
      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  };
  drawCurve(ma5, '#D97706', yPrice);
  drawCurve(ma20, '#2563EB', yPrice);
  drawCurve(ma60, '#7C3AED', yPrice);

  // KD Sub-panel
  ctx.fillStyle = inkMuted;
  ctx.font = '10px JetBrains Mono, monospace';
  ctx.fillText('KD(9,3,3)', 4, kdTop - 5);

  [20, 50, 80].forEach((lvl) => {
    const y = yKD(lvl);
    ctx.save();
    ctx.strokeStyle = lvl === 20 ? `${loss}66` : border;
    if (lvl === 50 || lvl === 20) ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(cssW - padR, y);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = inkMuted;
    ctx.fillText(String(lvl), 24, y + 3);
  });

  drawCurve(kArr, '#D97706', yKD);
  drawCurve(dArr, '#2563EB', yKD);

  // X Axis Dates
  ctx.fillStyle = inkMuted;
  ctx.font = '10px JetBrains Mono, monospace';
  [0, Math.floor(N / 3), Math.floor((2 * N) / 3), N - 1].forEach((i) => {
    if (!dates[i]) return;
    const lbl = `${dates[i].getMonth() + 1}/${dates[i].getDate()}`;
    ctx.fillText(lbl, clamp(xOf(i) - 12, padL, cssW - 34), cssH - 6);
  });

  // Update HUD (either hovered bar or latest bar)
  const idx = klineHoverIdx >= 0 && klineHoverIdx < N ? klineHoverIdx : N - 1;
  if (klineHoverIdx >= 0 && klineHoverIdx < N) {
    const hx = xOf(idx);
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = inkMuted;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(hx, padT);
    ctx.lineTo(hx, kdTop + kdH);
    ctx.stroke();
    ctx.restore();
  }

  const dStr = dates[idx] ? `${dates[idx].getFullYear()}-${String(dates[idx].getMonth() + 1).padStart(2, '0')}-${String(dates[idx].getDate()).padStart(2, '0')}` : '';
  const kTxt = kArr[idx] != null ? kArr[idx].toFixed(1) : '--';
  const dTxt = dArr[idx] != null ? dArr[idx].toFixed(1) : '--';
  $('klineHud').innerHTML = `
    <span><strong>${dStr}</strong></span>
    <span>開 <strong>${opens[idx].toFixed(2)}</strong></span>
    <span>高 <strong>${highs[idx].toFixed(2)}</strong></span>
    <span>低 <strong>${lows[idx].toFixed(2)}</strong></span>
    <span>收 <strong class="${closes[idx] >= opens[idx] ? 'c-gain' : 'c-loss'}">${closes[idx].toFixed(2)}</strong></span>
    <span>MA5 <strong>${ma5[idx] != null ? ma5[idx].toFixed(1) : '--'}</strong></span>
    <span>MA20 <strong>${ma20[idx] != null ? ma20[idx].toFixed(1) : '--'}</strong></span>
    <span>K <strong style="color:#D97706;">${kTxt}</strong> / D <strong style="color:#2563EB;">${dTxt}</strong></span>
  `;
}

function bindKlineInteraction() {
  const canvas = $('klineCanvas');
  if (!canvas) return;
  canvas.addEventListener('mousemove', (e) => {
    const h = holdings.find((x) => x.id === activeKlineId);
    if (!h) return;
    const kd = klineDataCache[getSymbol(h)];
    if (!kd || !kd.closes.length) return;
    const N = Math.min(kd.closes.length, 60);
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const padL = 54, padR = 14;
    const plotW = rect.width - padL - padR;
    const idx = clamp(Math.floor(((x - padL) / plotW) * N), 0, N - 1);
    if (idx !== klineHoverIdx) {
      klineHoverIdx = idx;
      drawCandlestickAndKD(kd);
    }
  });
  canvas.addEventListener('mouseleave', () => {
    klineHoverIdx = -1;
    const h = holdings.find((x) => x.id === activeKlineId);
    if (!h) return;
    const kd = klineDataCache[getSymbol(h)];
    if (kd && kd.closes.length) drawCandlestickAndKD(kd);
  });
}

// ==================== Add Holding & Autocomplete ====================

function handleStockInput(val) {
  const box = $('suggestions');
  if (!val) { box.classList.remove('show'); return; }
  const q = val.toLowerCase();
  const matches = STOCK_DB.filter((s) => s.id.toLowerCase().includes(q) || s.name.includes(val));
  if (!matches.length) { box.classList.remove('show'); return; }

  box.innerHTML = matches.map((s) => `
    <div class="autocomplete-item" onclick="selectStock('${s.id}','${s.name}','${s.category}','${s.currency}')">
      <strong class="mono c-accent">${s.id}</strong>
      <span class="c-muted">${s.name} · ${s.currency}</span>
    </div>
  `).join('');
  box.classList.add('show');

  const exact = matches.find((s) => s.id.toLowerCase() === q || s.name === val);
  if (exact) {
    $('newName').value = exact.name;
    $('newCategory').value = exact.category;
    $('newCurrency').value = exact.currency;
  }
}

window.selectStock = function (id, name, category, currency) {
  $('newId').value = id;
  $('newName').value = name;
  $('newCategory').value = category;
  $('newCurrency').value = currency;
  $('suggestions').classList.remove('show');
};

function addHolding() {
  const id = $('newId').value.trim().toUpperCase();
  const name = $('newName').value.trim();
  const shares = parseFloat($('newShares').value);
  const buyPrice = parseFloat($('newBuyPrice').value);
  const currency = $('newCurrency').value;
  const category = $('newCategory').value;
  const tbRaw = $('newTargetBuy').value.trim();
  const tsRaw = $('newTargetSell').value.trim();
  if (!id || !name || !shares || !buyPrice) {
    alert('請填寫完整的股票代號、名稱、股數與成本均價');
    return;
  }
  if (holdings.some((h) => h.id === id)) {
    alert('這檔股票已在持股清單中，請直接使用編輯功能調整。');
    return;
  }
  holdings.push({
    id,
    name,
    shares,
    buyPrice,
    currentPrice: buyPrice,
    category,
    currency,
    targetBuy: tbRaw ? parseFloat(tbRaw) : null,
    targetSell: tsRaw ? parseFloat(tsRaw) : null,
  });
  saveHoldings();
  $('editForm').classList.add('hidden');
  ['newId', 'newName', 'newShares', 'newBuyPrice', 'newTargetBuy', 'newTargetSell'].forEach((k) => { $(k).value = ''; });
  populateSelectors();
  calculate();
  updatePrices();
}

// ==================== LINE Alert Rules & GitHub Sync ====================

function syncAlertControlsFromState() {
  if (!$('alertEnabled')) return;
  $('alertEnabled').checked = !!alertConfig.enabled;
  $('alertKdGolden').checked = !!alertConfig.kd_golden_cross;
  $('alertKdGoldenMaxK').value = alertConfig.kd_golden_max_k != null ? String(alertConfig.kd_golden_max_k) : '';
  $('alertKdDeath').checked = !!alertConfig.kd_death_cross;
  $('alertKdDeathMinK').value = alertConfig.kd_death_min_k != null ? String(alertConfig.kd_death_min_k) : '';
  $('alertKdOversold').checked = !!alertConfig.kd_oversold;
  $('alertKdOverbought').checked = !!alertConfig.kd_overbought;
  $('alertTargetPrice').checked = !!alertConfig.target_price;
  $('alertCapitolTrades').checked = !!alertConfig.capitol_trades;
  $('alertDailySummary').checked = !!alertConfig.daily_summary;
}

function readAlertControlsToState() {
  const gVal = $('alertKdGoldenMaxK').value;
  const dVal = $('alertKdDeathMinK').value;
  alertConfig = {
    ...DEFAULT_ALERT_CONFIG,
    enabled: $('alertEnabled').checked,
    kd_golden_cross: $('alertKdGolden').checked,
    kd_golden_max_k: gVal ? Number(gVal) : null,
    kd_death_cross: $('alertKdDeath').checked,
    kd_death_min_k: dVal ? Number(dVal) : null,
    kd_oversold: $('alertKdOversold').checked,
    kd_overbought: $('alertKdOverbought').checked,
    target_price: $('alertTargetPrice').checked,
    capitol_trades: $('alertCapitolTrades').checked,
    daily_summary: $('alertDailySummary').checked,
  };
  saveAlertConfig();
}

function copyHoldingsForSync() {
  readAlertControlsToState();
  const payload = {
    holdings: holdings.map((h) => {
      const row = { id: h.id, name: h.name, shares: h.shares, buyPrice: h.buyPrice, currency: h.currency };
      if (h.targetBuy) row.targetBuy = h.targetBuy;
      if (h.targetSell) row.targetSell = h.targetSell;
      return row;
    }),
    cash: capital,
    alerts: alertConfig,
  };
  const text = JSON.stringify(payload);
  const statusEl = $('copySyncStatus');
  const ok = () => {
    statusEl.textContent = '已複製持股與 LINE 通知規則 JSON！請貼至 GitHub Variables 的 HOLDINGS_JSON';
    setTimeout(() => { statusEl.textContent = ''; }, 6000);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(ok).catch(() => prompt('請手動複製以下 JSON：', text));
  } else {
    prompt('請手動複製以下 JSON：', text);
  }
}

// ==================== Event Bindings & Init ====================

function bindEvents() {
  $('themeToggleBtn').addEventListener('click', toggleTheme);
  $('updateBtn').addEventListener('click', updatePrices);
  $('reloadReportBtn').addEventListener('click', loadReport);
  $('copyHoldingsBtn').addEventListener('click', copyHoldingsForSync);
  $('jumpCapitolTabBtn').addEventListener('click', () => switchBriefingTab('capitol'));

  $('autoRefreshBtn').addEventListener('click', () => {
    autoRefresh = !autoRefresh;
    const btn = $('autoRefreshBtn');
    if (autoRefresh) {
      $('autoRefreshText').textContent = '自動更新中';
      btn.className = 'btn btn-gain';
      autoRefreshTimer = setInterval(updatePrices, 5 * 60 * 1000);
    } else {
      $('autoRefreshText').textContent = '自動更新';
      btn.className = 'btn btn-secondary';
      if (autoRefreshTimer) clearInterval(autoRefreshTimer);
    }
  });

  $('editCashBtn').addEventListener('click', () => {
    const val = prompt('請輸入目前的台幣戰略備用現金（NT$）：', String(capital));
    if (val === null) return;
    const num = Number(val.replace(/,/g, ''));
    if (Number.isNaN(num) || num < 0) {
      alert('請輸入有效的正整數金額');
      return;
    }
    capital = Math.round(num);
    saveCash();
    calculate();
  });

  $('copyReportBtn').addEventListener('click', () => {
    if (!reportData || !reportData.ai_report) return;
    navigator.clipboard?.writeText(reportData.ai_report).then(() => {
      const btn = $('copyReportBtn');
      btn.textContent = '已複製全文 ✓';
      setTimeout(() => { btn.textContent = '複製晨報全文'; }, 2500);
    });
  });

  // Briefing Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${target}`));
    });
  });

  // Trend range switcher
  $('trendRangeControl').querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      trendRange = btn.dataset.range;
      $('trendRangeControl').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
      drawAssetTrend();
    });
  });

  // Holdings sort switcher
  $('holdingsSortControl').querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      holdingsSort = btn.dataset.sort;
      $('holdingsSortControl').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
      calculate();
    });
  });

  // K value selector (synced with K-line chart)
  $('kValueSelect').addEventListener('change', (e) => selectKdStock(e.target.value));

  // Add holding form
  $('toggleAddFormBtn').addEventListener('click', () => $('editForm').classList.toggle('hidden'));
  $('cancelAddBtn').addEventListener('click', () => $('editForm').classList.add('hidden'));
  $('confirmAddBtn').addEventListener('click', addHolding);
  $('newId').addEventListener('input', (e) => handleStockInput(e.target.value));
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.autocomplete-wrap')) $('suggestions').classList.remove('show');
  });

  // LINE alert rule controls
  [
    'alertEnabled', 'alertKdGolden', 'alertKdGoldenMaxK',
    'alertKdDeath', 'alertKdDeathMinK', 'alertKdOversold',
    'alertKdOverbought', 'alertTargetPrice', 'alertCapitolTrades', 'alertDailySummary',
  ].forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener('change', readAlertControlsToState);
  });

  // Sticky nav active state on scroll
  const sections = ['overview', 'briefing', 'technical', 'holdings', 'discipline'];
  window.addEventListener('scroll', () => {
    const y = window.scrollY + 120;
    let current = sections[0];
    sections.forEach((id) => {
      const el = $(id);
      if (el && el.offsetTop <= y) current = id;
    });
    document.querySelectorAll('.nav-link').forEach((a) => {
      a.classList.toggle('active', a.dataset.nav === current);
    });
  }, { passive: true });

  window.addEventListener('resize', () => {
    drawAssetTrend();
    drawDistributionPie();
    if (activeKlineId) {
      const h = holdings.find((x) => x.id === activeKlineId);
      const kd = h && klineDataCache[getSymbol(h)];
      if (kd) drawCandlestickAndKD(kd);
    }
  });

  bindTrendInteraction();
  bindKlineInteraction();
}

window.addEventListener('DOMContentLoaded', () => {
  initTheme();
  loadLocalState();
  bindEvents();
  syncAlertControlsFromState();
  populateSelectors();
  calculate();
  loadReport();
  loadAssetHistory();
});

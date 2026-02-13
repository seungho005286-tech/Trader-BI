"use client";

import { useState, useCallback, useMemo, useEffect } from "react";
import {
  AreaChart, Area, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, Tooltip, CartesianGrid, ResponsiveContainer
} from "recharts";

// ═══════════════════════════════
//  CONSTANTS & HELPERS
// ═══════════════════════════════

const HL = "https://api.hyperliquid.xyz/info";
const C = { bg0:"#06090f", bg1:"#0d1117", bg2:"#161b22", bg3:"#21262d", border:"#30363d", tx0:"#f0f6fc", tx1:"#c9d1d9", tx2:"#8b949e", blue:"#58a6ff", cyan:"#39d2c0", green:"#3fb950", red:"#f85149", orange:"#d29922", purple:"#bc8cff", pink:"#f778ba" };

const fmt$ = v => { const n=v<0,a=Math.abs(v); let s; if(a>=1e6)s=(a/1e6).toFixed(2)+"M"; else if(a>=1e3)s=(a/1e3).toFixed(1)+"K"; else s=a.toFixed(2); return(n?"-$":"$")+s; };
const fmtPct = v => (v||0).toFixed(1)+"%";
const fmtDur = m => { if(m<1)return"<1m"; if(m<60)return Math.round(m)+"m"; if(m<1440)return Math.floor(m/60)+"h "+Math.round(m%60)+"m"; return Math.floor(m/1440)+"d "+Math.floor((m%1440)/60)+"h"; };
const fmtAddr = a => a ? a.slice(0,6)+"..."+a.slice(-4) : "";

// ═══════════════════════════════
//  HYPERLIQUID API (실제 배포 시 사용)
// ═══════════════════════════════

async function hlPost(type, extra = {}) {
  const r = await fetch(HL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, ...extra }) });
  if (!r.ok) throw new Error(`API error: ${r.status}`);
  return r.json();
}

async function fetchAllFills(addr, days = 180) {
  const all = []; let cursor = Date.now() - days * 864e5;
  for (let i = 0; i < 100; i++) {
    const fills = await hlPost("userFillsByTime", { user: addr, startTime: cursor, endTime: Date.now() });
    if (!Array.isArray(fills) || !fills.length) break;
    all.push(...fills);
    if (fills.length < 2000) break;
    const last = fills[fills.length - 1];
    const nc = typeof last.time === "number" ? last.time : new Date(last.time).getTime();
    if (nc <= cursor) break;
    cursor = nc + 1;
  }
  return all;
}

async function buildSymMap() {
  const map = {};
  try {
    const j = await hlPost("meta");
    (j.universe || []).forEach((t, i) => { const n = t.name || String(i); map[String(i)] = n; map[n] = n; });
  } catch (e) {}
  try {
    const j = await hlPost("spotMeta");
    const tm = {};
    (j.tokens || []).forEach(t => { tm[t.index] = t.name; });
    (j.universe || []).forEach((p, i) => {
      let l = p.name || "";
      if (p.tokens?.length >= 2) l = (tm[p.tokens[0]] || "?") + "/" + (tm[p.tokens[1]] || "USDC");
      map[String(10000 + i)] = l; map["@" + String(i + 1)] = l;
      if (p.name) map[p.name] = l;
    });
  } catch (e) {}
  return map;
}

function resolve(raw, map) {
  const s = String(raw).trim();
  if (map[s]) return map[s];
  if (/[A-Za-z]/.test(s)) return s;
  return s;
}

function buildTrades(fills, symMap) {
  const parsed = fills.map(f => {
    const du = String(f.dir || "").toUpperCase().replace(/\s+/g, "_");
    const side = String(f.side || "").toUpperCase();
    const px = parseFloat(f.px) || 0, sz = parseFloat(f.sz) || 0, pnl = parseFloat(f.closedPnl) || 0, fee = parseFloat(f.fee) || 0;
    let action = "";
    if (du === "OPEN_LONG") action = "OL"; else if (du === "CLOSE_LONG") action = "CL";
    else if (du === "OPEN_SHORT") action = "OS"; else if (du === "CLOSE_SHORT") action = "CS";
    else { if (pnl !== 0) { action = (side === "A" || side === "SELL") ? "CL" : "CS"; } else { action = (side === "B" || side === "BUY") ? "OL" : "OS"; } }
    return { time: f.time, coin: resolve(f.coin, symMap), action, px, sz, fee, origSz: sz };
  }).filter(f => f.coin && f.sz > 0 && f.px > 0);
  parsed.sort((a, b) => new Date(a.time) - new Date(b.time));

  const queues = {}, trades = [];
  for (const f of parsed) {
    if (!queues[f.coin]) queues[f.coin] = { long: [], short: [] };
    const q = queues[f.coin];
    if (f.action === "OL") q.long.push({ time: f.time, px: f.px, rem: f.sz, fee: f.fee, origSz: f.sz });
    else if (f.action === "OS") q.short.push({ time: f.time, px: f.px, rem: f.sz, fee: f.fee, origSz: f.sz });
    else if (f.action === "CL") {
      let rem = f.sz;
      while (rem > 1e-7 && q.long.length) {
        const o = q.long[0], mq = Math.min(rem, o.rem);
        const gross = (f.px - o.px) * mq, ef = o.fee * (mq / o.origSz), xf = f.fee * (mq / f.sz), fees = Math.abs(ef) + Math.abs(xf);
        trades.push({ coin: f.coin, dir: "LONG", et: o.time, ep: o.px, xt: f.time, xp: f.px, qty: mq, gross, fees, net: gross - fees, pct: o.px > 0 ? ((f.px - o.px) / o.px * 100) : 0, hold: (new Date(f.time) - new Date(o.time)) / 6e4 });
        o.rem -= mq; rem -= mq; if (o.rem < 1e-7) q.long.shift();
      }
    } else if (f.action === "CS") {
      let rem = f.sz;
      while (rem > 1e-7 && q.short.length) {
        const o = q.short[0], mq = Math.min(rem, o.rem);
        const gross = (o.px - f.px) * mq, ef = o.fee * (mq / o.origSz), xf = f.fee * (mq / f.sz), fees = Math.abs(ef) + Math.abs(xf);
        trades.push({ coin: f.coin, dir: "SHORT", et: o.time, ep: o.px, xt: f.time, xp: f.px, qty: mq, gross, fees, net: gross - fees, pct: o.px > 0 ? ((o.px - f.px) / o.px * 100) : 0, hold: (new Date(f.time) - new Date(o.time)) / 6e4 });
        o.rem -= mq; rem -= mq; if (o.rem < 1e-7) q.short.shift();
      }
    }
  }
  return trades.sort((a, b) => new Date(b.xt) - new Date(a.xt));
}

async function fetchSignal(watchlist) {
  const tfs = [{ l:"5M",i:"5m",n:100,m:5 },{ l:"15M",i:"15m",n:100,m:15 },{ l:"1H",i:"1h",n:100,m:60 },{ l:"4H",i:"4h",n:100,m:240 },{ l:"1D",i:"1d",n:60,m:1440 }];
  const result = {};
  for (const coin of watchlist) {
    result[coin] = [];
    for (const tf of tfs) {
      try {
        const candles = await hlPost("candleSnapshot", { req: { coin, interval: tf.i, startTime: Date.now() - tf.n * tf.m * 6e4, endTime: Date.now() } });
        if (!Array.isArray(candles) || candles.length < 15) { result[coin].push({ tf: tf.l, error: true }); continue; }
        const c = candles.map(x => parseFloat(x.c)), h = candles.map(x => parseFloat(x.h)), l = candles.map(x => parseFloat(x.l));
        const lastPx = c[c.length - 1];
        // ATR
        const trs = []; for (let i = 1; i < c.length; i++) trs.push(Math.max(h[i]-l[i], Math.abs(h[i]-c[i-1]), Math.abs(l[i]-c[i-1])));
        let atr = trs.slice(0, 14).reduce((s, v) => s + v, 0) / 14; for (let i = 14; i < trs.length; i++) atr = (atr * 13 + trs[i]) / 14;
        // RSI
        let g = 0, lo = 0; for (let i = 1; i <= 14; i++) { const d = c[i]-c[i-1]; d > 0 ? g += d : lo -= d; } let ag = g/14, al = lo/14; for (let i = 15; i < c.length; i++) { const d = c[i]-c[i-1]; ag = (ag*13+(d>0?d:0))/14; al = (al*13+(d<0?-d:0))/14; }
        const rsi = al === 0 ? 100 : 100 - (100 / (1 + ag / al));
        // EMA
        const ema = (d, p) => { if (d.length < p) return d[d.length-1]||0; let e = d.slice(0,p).reduce((s,v)=>s+v,0)/p; const k = 2/(p+1); for (let i = p; i < d.length; i++) e = d[i]*k+e*(1-k); return e; };
        const ema20 = ema(c, 20), ema50 = ema(c, 50);
        const trend = ema20 > ema50 * 1.001 ? "UP" : ema20 < ema50 * 0.999 ? "DOWN" : "FLAT";
        const mom = c.length >= 11 ? ((c[c.length-1]-c[c.length-11])/c[c.length-11]*100) : 0;
        let sc = 0; if (rsi > 30 && rsi < 70) sc++; if (ema20 > ema50) sc++; if (atr/lastPx < 0.05) sc++; if (mom > 0) sc++;
        result[coin].push({ tf: tf.l, lastPx, atr, atrPct: lastPx > 0 ? atr/lastPx*100 : 0, rsi, trend, mom, signal: sc >= 3 ? "STRONG" : sc >= 2 ? "NEUTRAL" : "WEAK" });
      } catch (e) { result[coin].push({ tf: tf.l, error: true }); }
    }
  }
  return result;
}

async function fetchMarket() {
  const d = await hlPost("metaAndAssetCtxs");
  const uni = d[0]?.universe || [], ctxs = d[1] || [];
  let totalOI = 0, totalVol = 0; const funding = [], summary = {};
  for (let i = 0; i < Math.min(uni.length, ctxs.length); i++) {
    const ctx = ctxs[i], name = (uni[i].name || "").toUpperCase();
    const mark = parseFloat(ctx.markPx || 0), oi = parseFloat(ctx.openInterest || 0), vol = parseFloat(ctx.dayNtlVlm || 0), fund = parseFloat(ctx.funding || 0);
    totalOI += oi * mark; totalVol += vol;
    if (["BTC","ETH","SOL"].includes(name)) summary[name] = { price: mark, funding: fund };
    funding.push({ name: uni[i].name, funding: fund, oi: oi * mark });
  }
  funding.sort((a, b) => Math.abs(b.funding) - Math.abs(a.funding));
  return { summary, totalOI, totalVol, funding: funding.slice(0, 25) };
}

// ═══════════════════════════════
//  KPI CALC
// ═══════════════════════════════

function calcKPI(trades) {
  if (!trades.length) return null;
  const w = trades.filter(t => t.net > 0), l = trades.filter(t => t.net <= 0);
  const gw = w.reduce((s, t) => s + t.net, 0), gl = Math.abs(l.reduce((s, t) => s + t.net, 0));
  const total = trades.reduce((s, t) => s + t.net, 0);
  const sorted = [...trades].sort((a, b) => new Date(a.xt) - new Date(b.xt));
  let peak = 0, cum = 0, mdd = 0; sorted.forEach(t => { cum += t.net; peak = Math.max(peak, cum); mdd = Math.min(mdd, cum - peak); });
  const rets = trades.map(t => t.net), avg = rets.reduce((s, v) => s + v, 0) / rets.length;
  const std = Math.sqrt(rets.reduce((s, v) => s + (v - avg) ** 2, 0) / rets.length);
  const downR = rets.filter(r => r < 0), downStd = downR.length ? Math.sqrt(downR.reduce((s, v) => s + (v - avg) ** 2, 0) / downR.length) : 1;
  const wr = w.length / trades.length;
  const avgW = w.length ? gw / w.length : 0, avgL = l.length ? gl / l.length : 1;
  return { total, count: trades.length, wins: w.length, losses: l.length, wr: wr * 100, pf: gl > 0 ? gw / gl : Infinity, avgW, avgL, avgHold: trades.reduce((s, t) => s + t.hold, 0) / trades.length, fees: trades.reduce((s, t) => s + t.fees, 0), best: Math.max(...rets), worst: Math.min(...rets), maxDD: mdd, sharpe: std > 0 ? (avg / std) * Math.sqrt(252) : 0, sortino: downStd > 0 ? (avg / downStd) * Math.sqrt(252) : 0, calmar: mdd < 0 ? total / Math.abs(mdd) : 0, expectancy: wr * avgW - (1 - wr) * avgL, kelly: avgL > 0 ? (wr - (1 - wr) / (avgW / avgL)) * 100 : 0 };
}

// ═══════════════════════════════
//  DEMO DATA
// ═══════════════════════════════

function genDemo() {
  const coins = ["BTC","ETH","SOL","HYPE","WIF","DOGE","PEPE","ARB","LINK","AVAX"];
  const trades = []; const now = Date.now();
  const rng = (a, b) => a + Math.random() * (b - a);
  const px = { BTC:97000, ETH:2650, SOL:195, HYPE:22, WIF:1.8, DOGE:0.32, PEPE:0.000012, ARB:0.95, LINK:18, AVAX:35 };
  for (let i = 0; i < 380; i++) {
    const coin = coins[Math.floor(Math.random() * coins.length)];
    const dir = Math.random() > 0.45 ? "LONG" : "SHORT";
    const bp = px[coin], sp = bp * rng(.001, .04), ep = bp + rng(-sp, sp), hm = rng(3, 2400);
    const win = Math.random() < .57, mp = rng(.1, 6) / 100;
    let xp; if (dir === "LONG") xp = win ? ep * (1 + mp) : ep * (1 - mp); else xp = win ? ep * (1 - mp) : ep * (1 + mp);
    const qty = rng(10, 2000) / ep, gross = dir === "LONG" ? (xp - ep) * qty : (ep - xp) * qty;
    const fees = Math.abs(gross) * rng(.01, .03), net = gross - fees;
    const xt = now - i * rng(1.5 * 36e5, 8 * 36e5), et = xt - hm * 6e4;
    trades.push({ coin, dir, et: new Date(et).toISOString(), ep, xt: new Date(xt).toISOString(), xp, qty, gross, fees, net, pct: ep > 0 ? ((dir === "LONG" ? (xp - ep) : (ep - xp)) / ep * 100) : 0, hold: hm });
  }
  const signal = {};
  ["BTC","ETH","SOL","HYPE"].forEach(coin => {
    const p = px[coin] || 100;
    signal[coin] = ["5M","15M","1H","4H","1D"].map(tf => {
      const mult = tf === "5M" ? .003 : tf === "15M" ? .006 : tf === "1H" ? .012 : tf === "4H" ? .028 : .042;
      const atr = p * mult * (0.8 + Math.random() * .4), rsi = 30 + Math.random() * 40;
      const trend = Math.random() > .4 ? "UP" : Math.random() > .5 ? "DOWN" : "FLAT";
      const mom = (Math.random() - .4) * 6;
      let sc = 0; if (rsi > 30 && rsi < 70) sc++; if (trend === "UP") sc++; if (mult < .05) sc++; if (mom > 0) sc++;
      return { tf, lastPx: p, atr, atrPct: atr / p * 100, rsi, trend, mom, signal: sc >= 3 ? "STRONG" : sc >= 2 ? "NEUTRAL" : "WEAK" };
    });
  });
  const names = ["BTC","ETH","SOL","HYPE","WIF","DOGE","PEPE","SUI","AVAX","LINK","ARB","OP","TIA","SEI","INJ","ONDO","PENDLE","JTO","PYTH","W","ENA","ETHFI","STRK","ZRO","BLAST"];
  const funding = names.map(n => ({ name: n, funding: (Math.random() - .35) * .003 }));
  funding.sort((a, b) => Math.abs(b.funding) - Math.abs(a.funding));
  const market = { summary: { BTC: { price: 97420, funding: .00082 }, ETH: { price: 2653, funding: .00045 }, SOL: { price: 196.5, funding: .00128 } }, totalOI: 8.2e9, totalVol: 4.7e9, funding };
  return { trades: trades.sort((a, b) => new Date(b.xt) - new Date(a.xt)), signal, market };
}

// ═══════════════════════════════
//  UI COMPONENTS
// ═══════════════════════════════

function KPICard({ label, value, color, icon }) {
  return (
    <div style={{ background: C.bg2, border: `1px solid ${C.border}`, borderRadius: 12, padding: "12px 14px", position: "relative", overflow: "hidden" }}>
      <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: 3, background: color, borderRadius: "12px 12px 0 0" }} />
      <div className="kpi-label" style={{ color: C.tx2, marginBottom: 5 }}>{icon} {label}</div>
      <div className="kpi-value" style={{ color }}>{value}</div>
    </div>
  );
}

function TabBtn({ active, label, icon, onClick }) {
  return (
    <button onClick={onClick} style={{ background: active ? C.bg2 : "transparent", color: active ? C.blue : C.tx2, border: active ? `1px solid ${C.border}` : "1px solid transparent", borderRadius: 8, padding: "6px 10px", fontSize: 12, fontWeight: 600, cursor: "pointer", transition: "all .15s", display: "flex", alignItems: "center", gap: 4, whiteSpace: "nowrap", flexShrink: 0 }}>
      <span style={{ fontSize: 14 }}>{icon}</span><span className="tab-label">{label}</span>
    </button>
  );
}

function Section({ title, children }) {
  return (
    <div style={{ marginBottom: 24 }}>
      <h3 style={{ color: C.cyan, fontSize: 13, fontWeight: 700, marginBottom: 10, letterSpacing: .8, textTransform: "uppercase", borderBottom: `1px solid ${C.bg3}`, paddingBottom: 7 }}>{title}</h3>
      {children}
    </div>
  );
}

function DataTable({ headers, rows }) {
  return (
    <div style={{ overflowX: "auto", borderRadius: 10, border: `1px solid ${C.border}`, WebkitOverflowScrolling: "touch" }}>
      <table style={{ width: "100%", minWidth: Math.max(480, headers.length * 80), borderCollapse: "collapse", fontSize: 12 }}>
        <thead><tr>{headers.map((h, i) => <th key={i} style={{ background: C.bg3, color: C.blue, padding: "9px 10px", textAlign: "left", fontWeight: 600, whiteSpace: "nowrap", borderBottom: `1px solid ${C.border}`, fontSize: 11 }}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((row, ri) => <tr key={ri} style={{ background: ri % 2 === 0 ? C.bg1 : C.bg2 }}>{row.map((cell, ci) => <td key={ci} style={{ padding: "7px 10px", color: C.tx1, whiteSpace: "nowrap", borderBottom: `1px solid ${C.border}`, ...(typeof cell === "object" && cell?.style ? cell.style : {}) }}>{typeof cell === "object" && cell?.v !== undefined ? cell.v : cell}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

const ChartWrap = ({ children, h = 220 }) => {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  if (!mounted) return <div style={{ background: C.bg2, borderRadius: 12, border: `1px solid ${C.border}`, height: h, display: "flex", alignItems: "center", justifyContent: "center" }}><span style={{ color: C.tx2, fontSize: 12 }}>Loading chart...</span></div>;
  return (
    <div style={{ background: C.bg2, borderRadius: 12, padding: "12px 8px 4px", border: `1px solid ${C.border}` }}>
      <ResponsiveContainer width="100%" height={h}>{children}</ResponsiveContainer>
    </div>
  );
};

const ttStyle = { contentStyle: { background: C.bg1, border: `1px solid ${C.border}`, borderRadius: 8, color: C.tx1, fontSize: 12 } };

// ═══════════════════════════════
//  TAB COMPONENTS
// ═══════════════════════════════

function DashTab({ trades, kpi }) {
  const eq = useMemo(() => {
    const s = [...trades].sort((a, b) => new Date(a.xt) - new Date(b.xt));
    let c = 0; return s.map((t, i) => { c += t.net; return { i: i + 1, cum: +c.toFixed(2) }; });
  }, [trades]);

  if (!kpi) return null;
  const cards = [
    { l: "NET P&L", v: fmt$(kpi.total), c: kpi.total >= 0 ? C.green : C.red, i: "💰" },
    { l: "WIN RATE", v: fmtPct(kpi.wr), c: kpi.wr >= 50 ? C.green : C.red, i: "📈" },
    { l: "TRADES", v: String(kpi.count), c: C.blue, i: "📊" },
    { l: "PROFIT FACTOR", v: kpi.pf === Infinity ? "∞" : kpi.pf.toFixed(2), c: kpi.pf >= 1.5 ? C.green : kpi.pf >= 1 ? C.orange : C.red, i: "⚖️" },
    { l: "BEST TRADE", v: fmt$(kpi.best), c: C.green, i: "🏆" },
    { l: "WORST TRADE", v: fmt$(kpi.worst), c: C.red, i: "💀" },
    { l: "MAX DD", v: fmt$(kpi.maxDD), c: C.red, i: "📉" },
    { l: "AVG HOLD", v: fmtDur(kpi.avgHold), c: C.blue, i: "⏱" },
  ];
  const tw = [...trades].sort((a, b) => b.net - a.net).slice(0, 5);
  const tl = [...trades].sort((a, b) => a.net - b.net).slice(0, 5);
  const Rank = ({ list, color }) => (
    <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
      {list.map((t, i) => <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 12px", background: C.bg2, borderRadius: 8, border: `1px solid ${C.border}` }}>
        <span style={{ color: C.tx1, fontSize: 13 }}>{t.coin} <span style={{ color: t.dir === "LONG" ? C.green : C.red, fontSize: 10, fontWeight: 600 }}>{t.dir}</span></span>
        <span style={{ color, fontWeight: 700, fontFamily: "monospace", fontSize: 13 }}>{fmt$(t.net)}</span>
      </div>)}
    </div>
  );

  return (
    <div>
      <div className="grid-kpi" style={{ marginBottom: 24 }}>{cards.map((c, i) => <KPICard key={i} label={c.l} value={c.v} color={c.c} icon={c.i} />)}</div>
      <Section title="Equity Curve">
        <ChartWrap h={280}><AreaChart data={eq}><defs><linearGradient id="eq" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor={C.cyan} stopOpacity={.25} /><stop offset="95%" stopColor={C.cyan} stopOpacity={0} /></linearGradient></defs><CartesianGrid strokeDasharray="3 3" stroke={C.bg3} /><XAxis dataKey="i" tick={{ fill: C.tx2, fontSize: 10 }} axisLine={{ stroke: C.border }} /><YAxis tick={{ fill: C.tx2, fontSize: 10 }} axisLine={{ stroke: C.border }} tickFormatter={v => "$" + v} /><Tooltip {...ttStyle} formatter={v => [fmt$(v), "Cumulative"]} labelFormatter={l => `Trade #${l}`} /><Area type="monotone" dataKey="cum" stroke={C.cyan} fill="url(#eq)" strokeWidth={2} /></AreaChart></ChartWrap>
      </Section>
      <div className="grid-2col">
        <Section title="🏆 Top Winners"><Rank list={tw} color={C.green} /></Section>
        <Section title="💀 Top Losers"><Rank list={tl} color={C.red} /></Section>
      </div>
    </div>
  );
}

function TradesTab({ trades }) {
  const [p, setP] = useState(0);
  const [coinFilter, setCoinFilter] = useState("ALL");
  const [dirFilter, setDirFilter] = useState("ALL");

  const coins = useMemo(() => ["ALL", ...Array.from(new Set(trades.map(t => t.coin))).sort()], [trades]);

  const filtered = useMemo(() => {
    let f = trades;
    if (coinFilter !== "ALL") f = f.filter(t => t.coin === coinFilter);
    if (dirFilter !== "ALL") f = f.filter(t => t.dir === dirFilter);
    return f;
  }, [trades, coinFilter, dirFilter]);

  const pp = 25, tot = Math.ceil(filtered.length / pp);
  const safeP = Math.min(p, Math.max(0, tot - 1));

  const filteredKpi = useMemo(() => {
    if (!filtered.length) return null;
    const w = filtered.filter(t => t.net > 0);
    return { count: filtered.length, pnl: filtered.reduce((s, t) => s + t.net, 0), wr: (w.length / filtered.length * 100) };
  }, [filtered]);

  // Reset page when filter changes
  useEffect(() => { setP(0); }, [coinFilter, dirFilter]);

  const exportCSV = () => {
    const header = "Coin,Direction,Entry Date,Entry Price,Exit Date,Exit Price,Gross,Fees,Net P&L,Return %,Hold (min)\n";
    const rows = filtered.map(t => `${t.coin},${t.dir},${new Date(t.et).toISOString()},${t.ep},${new Date(t.xt).toISOString()},${t.xp},${t.gross.toFixed(2)},${t.fees.toFixed(2)},${t.net.toFixed(2)},${t.pct.toFixed(2)},${Math.round(t.hold)}`).join("\n");
    const blob = new Blob([header + rows], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `trader_bi_trades_${new Date().toISOString().slice(0,10)}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  const rows = filtered.slice(safeP * pp, (safeP + 1) * pp).map(t => [
    t.coin,
    { v: t.dir, style: { color: t.dir === "LONG" ? C.green : C.red, fontWeight: 700 } },
    new Date(t.et).toLocaleDateString(),
    { v: "$" + parseFloat(t.ep).toFixed(2), style: { fontFamily: "monospace" } },
    new Date(t.xt).toLocaleDateString(),
    { v: "$" + parseFloat(t.xp).toFixed(2), style: { fontFamily: "monospace" } },
    { v: fmt$(t.net), style: { color: t.net >= 0 ? C.green : C.red, fontWeight: 700, fontFamily: "monospace" } },
    { v: fmtPct(t.pct), style: { color: t.pct >= 0 ? C.green : C.red } },
    fmtDur(t.hold),
  ]);

  const selStyle = { background: C.bg2, color: C.tx1, border: `1px solid ${C.border}`, borderRadius: 6, padding: "5px 10px", fontSize: 12, outline: "none", cursor: "pointer" };

  return (
    <div>
      {/* Toolbar */}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 12 }}>
        <select value={coinFilter} onChange={e => setCoinFilter(e.target.value)} style={selStyle}>
          {coins.map(c => <option key={c} value={c}>{c === "ALL" ? "🪙 All Coins" : c}</option>)}
        </select>
        <select value={dirFilter} onChange={e => setDirFilter(e.target.value)} style={selStyle}>
          <option value="ALL">↕️ All</option>
          <option value="LONG">🟢 Long</option>
          <option value="SHORT">🔴 Short</option>
        </select>
        {filteredKpi && (
          <div style={{ display: "flex", gap: 12, marginLeft: "auto", fontSize: 12 }}>
            <span style={{ color: C.tx2 }}>{filteredKpi.count} trades</span>
            <span style={{ color: filteredKpi.pnl >= 0 ? C.green : C.red, fontWeight: 600, fontFamily: "monospace" }}>{fmt$(filteredKpi.pnl)}</span>
            <span style={{ color: filteredKpi.wr >= 50 ? C.green : C.red }}>{fmtPct(filteredKpi.wr)} WR</span>
          </div>
        )}
        <button onClick={exportCSV} style={{ background: C.bg3, color: C.tx1, border: `1px solid ${C.border}`, borderRadius: 6, padding: "5px 12px", fontSize: 11, cursor: "pointer", marginLeft: filteredKpi ? 0 : "auto" }}>📥 CSV</button>
      </div>

      <DataTable headers={["Coin", "Dir", "Entry", "Entry Px", "Exit", "Exit Px", "Net P&L", "Return", "Hold"]} rows={rows} />
      <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 8, marginTop: 12 }}>
        <button onClick={() => setP(Math.max(0, safeP - 1))} disabled={safeP === 0} style={{ background: C.bg3, color: C.tx1, border: "none", borderRadius: 6, padding: "6px 14px", cursor: "pointer", opacity: safeP === 0 ? .3 : 1, fontSize: 12 }}>← Prev</button>
        <span style={{ color: C.tx2, fontSize: 12 }}>{safeP + 1}/{Math.max(1, tot)}</span>
        <button onClick={() => setP(Math.min(tot - 1, safeP + 1))} disabled={safeP >= tot - 1} style={{ background: C.bg3, color: C.tx1, border: "none", borderRadius: 6, padding: "6px 14px", cursor: "pointer", opacity: safeP >= tot - 1 ? .3 : 1, fontSize: 12 }}>Next →</button>
      </div>
    </div>
  );
}

function AnalyticsTab({ trades, kpi }) {
  const byCoin = useMemo(() => { const m = {}; trades.forEach(t => { (m[t.coin] = m[t.coin] || []).push(t); }); return Object.entries(m).map(([c, ts]) => { const k = calcKPI(ts); return { coin: c, pnl: +k.total.toFixed(2) }; }).sort((a, b) => b.pnl - a.pnl); }, [trades]);
  const byHour = useMemo(() => { const m = Array(24).fill(null).map((_, i) => ({ hour: `${i}h`, pnl: 0 })); trades.forEach(t => { m[new Date(t.xt).getHours()].pnl = +(m[new Date(t.xt).getHours()].pnl + t.net).toFixed(2); }); return m; }, [trades]);
  const byDay = useMemo(() => { const d = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"], m = d.map(x => ({ day: x, pnl: 0 })); trades.forEach(t => { m[new Date(t.xt).getDay()].pnl = +(m[new Date(t.xt).getDay()].pnl + t.net).toFixed(2); }); return m; }, [trades]);
  const dir = useMemo(() => { const lo = trades.filter(t => t.dir === "LONG"), sh = trades.filter(t => t.dir === "SHORT"); return [{ name: "Long", value: lo.length, pnl: lo.reduce((s, t) => s + t.net, 0) }, { name: "Short", value: sh.length, pnl: sh.reduce((s, t) => s + t.net, 0) }]; }, [trades]);
  const q = kpi ? [{ l: "Sharpe", v: kpi.sharpe.toFixed(2), g: kpi.sharpe > 1 }, { l: "Sortino", v: kpi.sortino.toFixed(2), g: kpi.sortino > 1 }, { l: "Calmar", v: kpi.calmar.toFixed(2), g: kpi.calmar > 1 }, { l: "Expectancy", v: fmt$(kpi.expectancy), g: kpi.expectancy > 0 }, { l: "Kelly %", v: fmtPct(kpi.kelly), g: kpi.kelly > 0 }, { l: "Avg Win", v: fmt$(kpi.avgW), g: true }, { l: "Avg Loss", v: fmt$(kpi.avgL), g: false }, { l: "Fees", v: fmt$(kpi.fees), g: false }] : [];

  return (
    <div>
      <Section title="Quant Metrics"><div className="grid-quant">{q.map((x, i) => <div key={i} style={{ background: C.bg2, borderRadius: 10, padding: "10px 12px", border: `1px solid ${C.border}` }}><div style={{ color: C.tx2, fontSize: 10, marginBottom: 3 }}>{x.l}</div><div style={{ color: x.g ? C.green : C.red, fontSize: 18, fontWeight: 700, fontFamily: "monospace" }}>{x.v}</div></div>)}</div></Section>
      <div className="grid-2col">
        <Section title="P&L by Coin"><ChartWrap h={Math.max(180, byCoin.slice(0, 10).length * 24 + 30)}><BarChart data={byCoin.slice(0, 10)} layout="vertical"><CartesianGrid strokeDasharray="3 3" stroke={C.bg3} /><XAxis type="number" tick={{ fill: C.tx2, fontSize: 9 }} tickFormatter={v => "$" + v} /><YAxis type="category" dataKey="coin" tick={{ fill: C.tx1, fontSize: 10 }} width={45} /><Tooltip {...ttStyle} formatter={v => fmt$(v)} /><Bar dataKey="pnl" radius={[0, 4, 4, 0]}>{byCoin.slice(0, 10).map((d, i) => <Cell key={i} fill={d.pnl >= 0 ? C.green : C.red} />)}</Bar></BarChart></ChartWrap></Section>
        <Section title="Long vs Short"><ChartWrap h={220}><PieChart><Pie data={dir} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={50} outerRadius={80} paddingAngle={4}><Cell fill={C.green} /><Cell fill={C.red} /></Pie><Tooltip {...ttStyle} /></PieChart></ChartWrap><div style={{ display: "flex", justifyContent: "center", gap: 20, marginTop: 8 }}>{dir.map((d, i) => <span key={i} style={{ color: i === 0 ? C.green : C.red, fontSize: 12, fontWeight: 600 }}>● {d.name}: {d.value} ({fmt$(d.pnl)})</span>)}</div></Section>
        <Section title="Hourly P&L"><ChartWrap h={190}><BarChart data={byHour}><CartesianGrid strokeDasharray="3 3" stroke={C.bg3} /><XAxis dataKey="hour" tick={{ fill: C.tx2, fontSize: 9 }} /><YAxis tick={{ fill: C.tx2, fontSize: 9 }} tickFormatter={v => "$" + v} /><Tooltip {...ttStyle} formatter={v => fmt$(v)} /><Bar dataKey="pnl" radius={[3, 3, 0, 0]}>{byHour.map((d, i) => <Cell key={i} fill={d.pnl >= 0 ? C.cyan : C.red} />)}</Bar></BarChart></ChartWrap></Section>
        <Section title="Daily P&L"><ChartWrap h={190}><BarChart data={byDay}><CartesianGrid strokeDasharray="3 3" stroke={C.bg3} /><XAxis dataKey="day" tick={{ fill: C.tx2, fontSize: 10 }} /><YAxis tick={{ fill: C.tx2, fontSize: 9 }} tickFormatter={v => "$" + v} /><Tooltip {...ttStyle} formatter={v => fmt$(v)} /><Bar dataKey="pnl" radius={[3, 3, 0, 0]}>{byDay.map((d, i) => <Cell key={i} fill={d.pnl >= 0 ? C.purple : C.red} />)}</Bar></BarChart></ChartWrap></Section>
      </div>
    </div>
  );
}

function SignalTab({ data, config }) {
  const sc = s => s === "STRONG" ? C.green : s === "WEAK" ? C.red : C.orange;
  const ti = t => t === "UP" ? "🟢" : t === "DOWN" ? "🔴" : "🟡";

  // Position sizing calculation per coin using 1D ATR
  const posSize = (coin, tfs) => {
    const daily = tfs.find(tf => tf.tf === "1D" && !tf.error);
    if (!daily) return null;
    const riskAmt = config.account_balance * (config.risk_per_trade / 100);
    const stopDist = daily.atr * 2; // 2x ATR stop
    const size = stopDist > 0 ? riskAmt / stopDist : 0;
    const notional = size * daily.lastPx;
    const lev = config.account_balance > 0 ? notional / config.account_balance : 0;
    const dailyVol = daily.atrPct;
    const volRegime = dailyVol > 5 ? "HIGH" : dailyVol > 2.5 ? "MEDIUM" : "LOW";
    const maxLev = volRegime === "HIGH" ? 2 : volRegime === "MEDIUM" ? 5 : 10;
    return { riskAmt, stopDist, size, notional, lev, dailyVol, volRegime, maxLev, price: daily.lastPx };
  };

  return (
    <div>
      {Object.entries(data).map(([coin, tfs]) => {
        const ps = posSize(coin, tfs);
        return (
          <div key={coin}>
            <Section title={`🪙 ${coin}`}>
              <DataTable headers={["TF", "Price", "ATR%", "RSI", "Trend", "Momentum", "Signal"]}
                rows={tfs.map(tf => tf.error ? [tf.tf, "—", "—", "—", "—", "—", "⚠️ N/A"] : [
                  tf.tf,
                  { v: "$" + tf.lastPx?.toFixed(2), style: { fontFamily: "monospace" } },
                  { v: tf.atrPct?.toFixed(2) + "%", style: { fontFamily: "monospace" } },
                  { v: tf.rsi?.toFixed(1), style: { color: tf.rsi > 70 ? C.red : tf.rsi < 30 ? C.green : C.tx1, fontWeight: 600 } },
                  { v: ti(tf.trend) + " " + tf.trend, style: { color: tf.trend === "UP" ? C.green : tf.trend === "DOWN" ? C.red : C.orange } },
                  { v: (tf.mom >= 0 ? "+" : "") + tf.mom?.toFixed(2) + "%", style: { color: tf.mom >= 0 ? C.green : C.red, fontFamily: "monospace" } },
                  { v: tf.signal, style: { color: sc(tf.signal), fontWeight: 700 } },
                ])} />
            </Section>
            {ps && (
              <div className="config-box" style={{ borderColor: `${C.cyan}40`, marginBottom: 24, marginTop: -12 }}>
                <div style={{ color: C.cyan, fontSize: 13, fontWeight: 700, marginBottom: 12 }}>📐 Position Sizing — {coin}</div>
                <div className="grid-possize">
                  {[
                    ["Account", fmt$(config.account_balance), C.tx1],
                    ["Risk", `${config.risk_per_trade}% = ${fmt$(ps.riskAmt)}`, C.orange],
                    ["Stop (2×ATR)", fmt$(ps.stopDist), C.red],
                    ["Size", ps.size < 1 ? ps.size.toFixed(4) + " " + coin : ps.size.toFixed(2) + " " + coin, C.tx0],
                    ["Notional", fmt$(ps.notional), C.blue],
                    ["Leverage", ps.lev.toFixed(1) + "x", ps.lev > ps.maxLev ? C.red : C.green],
                    ["Vol Regime", ps.volRegime, ps.volRegime === "HIGH" ? C.red : ps.volRegime === "MEDIUM" ? C.orange : C.green],
                    ["Max Lev", ps.maxLev + "x", C.tx2],
                  ].map(([l, v, c], i) => (
                    <div key={i}>
                      <div style={{ color: C.tx2, fontSize: 10, marginBottom: 2 }}>{l}</div>
                      <div style={{ color: c, fontSize: 14, fontWeight: 600, fontFamily: "monospace" }}>{v}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ═══════════════════════════════
//  TAB: Config
// ═══════════════════════════════

// ═══════════════════════════════
//  TAB: Config — shared components
// ═══════════════════════════════

const cfgInputStyle = { background: C.bg1, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 14px", color: C.tx0, fontSize: 14, fontFamily: "monospace", width: "100%", transition: "border .2s", outline: "none" };

function Field({ label, desc, children }) {
  return (
    <div style={{ marginBottom: 16 }}>
      <label style={{ color: C.tx1, fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>{label}</label>
      {desc && <div style={{ color: C.tx2, fontSize: 11, marginBottom: 6 }}>{desc}</div>}
      {children}
    </div>
  );
}

// Manages its own local state so typing never loses focus or characters
function LocalInput({ value, onChange, style, ...props }) {
  const [local, setLocal] = useState(value);
  // Sync from parent when value changes externally
  useEffect(() => { setLocal(value); }, [value]);
  return (
    <input
      {...props}
      value={local}
      onChange={e => { setLocal(e.target.value); onChange(e.target.value); }}
      style={style}
    />
  );
}

// Same for number inputs — allows intermediate empty/partial values
function NumInput({ value, onChange, min, max, step, style, ...props }) {
  const [local, setLocal] = useState(String(value));
  useEffect(() => { setLocal(String(value)); }, [value]);
  const handleChange = (e) => {
    const raw = e.target.value;
    setLocal(raw);
    const num = parseFloat(raw);
    if (!isNaN(num)) {
      let v = num;
      if (min !== undefined) v = Math.max(min, v);
      if (max !== undefined) v = Math.min(max, v);
      onChange(v);
    }
  };
  const handleBlur = () => {
    const num = parseFloat(local);
    if (isNaN(num)) { setLocal(String(value)); }
    else {
      let v = num;
      if (min !== undefined) v = Math.max(min, v);
      if (max !== undefined) v = Math.min(max, v);
      setLocal(String(v));
      onChange(v);
    }
  };
  return <input {...props} type="number" step={step} value={local} onChange={handleChange} onBlur={handleBlur} style={style} />;
}

function ConfigTab({ config, setConfig, onReload, mode, showToast }) {
  const [wlInput, setWlInput] = useState("");

  const handleAddCoin = () => {
    const coin = wlInput.trim().toUpperCase();
    if (coin) {
      setConfig(prev => prev.watchlist.includes(coin) ? prev : { ...prev, watchlist: [...prev.watchlist, coin] });
      setWlInput("");
    }
  };

  const handleRemoveCoin = (coin) => {
    setConfig(prev => ({ ...prev, watchlist: prev.watchlist.filter(c => c !== coin) }));
  };

  const handleGateChange = useCallback((idx, val) => {
    setConfig(prev => {
      const next = [...(prev.gate_checklist || [])];
      next[idx] = val;
      return { ...prev, gate_checklist: next };
    });
  }, [setConfig]);

  const handleGateAdd = () => {
    setConfig(prev => ({ ...prev, gate_checklist: [...(prev.gate_checklist || []), "새 항목"] }));
  };
  const handleGateRemove = (idx) => {
    setConfig(prev => ({ ...prev, gate_checklist: (prev.gate_checklist || []).filter((_, i) => i !== idx) }));
  };

  const gateItems = config.gate_checklist || [];

  return (
    <div className="config-wrap">
      {/* Data Settings */}
      <Section title="⚙️ Data Settings">
        <div className="config-box">
          <Field label="Lookback Days" desc="거래 내역을 몇 일 전까지 가져올지 설정합니다">
            <NumInput value={config.lookback_days} min={1} onChange={v => setConfig(prev => ({ ...prev, lookback_days: Math.round(v) }))} style={cfgInputStyle} />
          </Field>
        </div>
      </Section>

      {/* Risk Settings */}
      <Section title="💰 Risk Management">
        <div className="config-box">
          <div className="grid-2col">
            <Field label="Account Balance ($)" desc="포지션 사이징 계산에 사용됩니다">
              <NumInput value={config.account_balance} min={0} onChange={v => setConfig(prev => ({ ...prev, account_balance: v }))} style={cfgInputStyle} />
            </Field>
            <Field label="Risk per Trade (%)" desc="한 거래당 감수할 최대 손실 비율">
              <NumInput value={config.risk_per_trade} min={0.1} max={100} step={0.1} onChange={v => setConfig(prev => ({ ...prev, risk_per_trade: v }))} style={cfgInputStyle} />
            </Field>
            <Field label="Max Leverage" desc="허용 최대 레버리지">
              <NumInput value={config.max_leverage} min={0.5} step={0.5} onChange={v => setConfig(prev => ({ ...prev, max_leverage: v }))} style={cfgInputStyle} />
            </Field>
            <Field label="Stop Loss ATR Multiplier" desc="ATR의 몇 배를 손절폭으로 사용할지">
              <NumInput value={config.atr_multiplier} min={0.5} step={0.5} onChange={v => setConfig(prev => ({ ...prev, atr_multiplier: v }))} style={cfgInputStyle} />
            </Field>
          </div>
          {config.account_balance > 0 && (
            <div style={{ marginTop: 12, padding: "10px 14px", background: C.bg1, borderRadius: 8, border: `1px solid ${C.border}` }}>
              <span style={{ color: C.tx2, fontSize: 12 }}>1 거래당 리스크: </span>
              <span style={{ color: C.orange, fontSize: 14, fontWeight: 700, fontFamily: "monospace" }}>{fmt$(config.account_balance * config.risk_per_trade / 100)}</span>
            </div>
          )}
        </div>
      </Section>

      {/* Watchlist */}
      <Section title="🔬 Signal Watchlist">
        <div className="config-box">
          <Field label="Coins" desc="Signal 탭에서 분석할 코인 목록입니다">
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
              {config.watchlist.map(coin => (
                <span key={coin} style={{ background: C.bg3, color: C.tx1, padding: "5px 12px", borderRadius: 16, fontSize: 13, fontWeight: 600, display: "flex", alignItems: "center", gap: 6, border: `1px solid ${C.border}` }}>
                  {coin}
                  <span onClick={() => handleRemoveCoin(coin)} style={{ color: C.red, cursor: "pointer", fontSize: 15, lineHeight: 1 }}>×</span>
                </span>
              ))}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input value={wlInput} onChange={e => setWlInput(e.target.value)} onKeyDown={e => e.key === "Enter" && handleAddCoin()} placeholder="코인 이름 (예: DOGE)" style={{ ...cfgInputStyle, width: "auto", flex: 1 }} />
              <button onClick={handleAddCoin} style={{ background: C.blue, color: "#fff", border: "none", borderRadius: 8, padding: "10px 18px", fontSize: 13, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" }}>+ 추가</button>
            </div>
          </Field>
        </div>
      </Section>

      {/* Gate Checklist */}
      <Section title="🚦 Gate Checklist">
        <div className="config-box">
          <Field label="진입 전 체크 항목" desc="Gate 탭에서 사용할 체크리스트 항목을 편집합니다">
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {gateItems.map((item, idx) => (
                <div key={idx} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <span style={{ color: C.tx2, fontSize: 12, width: 24, textAlign: "center", flexShrink: 0 }}>{idx + 1}</span>
                  <LocalInput value={item} onChange={val => handleGateChange(idx, val)} style={{ ...cfgInputStyle, fontFamily: "'Segoe UI',system-ui,sans-serif" }} />
                  <button onClick={() => handleGateRemove(idx)} style={{ background: "transparent", border: "none", color: C.red, fontSize: 16, cursor: "pointer", padding: "4px 8px", flexShrink: 0 }}>✕</button>
                </div>
              ))}
            </div>
            <button onClick={handleGateAdd} style={{ marginTop: 10, background: C.bg3, color: C.tx1, border: `1px dashed ${C.border}`, borderRadius: 8, padding: "8px 16px", fontSize: 12, cursor: "pointer", width: "100%" }}>+ 항목 추가</button>
          </Field>
        </div>
      </Section>

      {/* Score Thresholds */}
      <Section title="🎯 Gate Score Thresholds">
        <div className="config-box">
          <div className="grid-2col">
            <Field label="GO 기준 (%)" desc="이 점수 이상이면 🟢 GO">
              <NumInput value={config.gate_go} min={1} max={100} onChange={v => setConfig(prev => ({ ...prev, gate_go: Math.round(v) }))} style={cfgInputStyle} />
            </Field>
            <Field label="CAUTION 기준 (%)" desc="이 점수 이상이면 🟡 CAUTION">
              <NumInput value={config.gate_caution} min={1} max={100} onChange={v => setConfig(prev => ({ ...prev, gate_caution: Math.round(v) }))} style={cfgInputStyle} />
            </Field>
          </div>
          <div style={{ display: "flex", gap: 16, marginTop: 12, flexWrap: "wrap" }}>
            <span style={{ color: C.green, fontSize: 12 }}>🟢 GO: {config.gate_go}~100%</span>
            <span style={{ color: C.orange, fontSize: 12 }}>🟡 CAUTION: {config.gate_caution}~{config.gate_go - 1}%</span>
            <span style={{ color: C.red, fontSize: 12 }}>🔴 NO TRADE: 0~{config.gate_caution - 1}%</span>
          </div>
        </div>
      </Section>

      {/* Reload button */}
      {mode !== "demo" && (
        <button onClick={onReload} style={{ background: `linear-gradient(135deg, ${C.blue}, ${C.cyan})`, color: "#fff", border: "none", borderRadius: 12, padding: "14px 28px", fontSize: 14, fontWeight: 700, cursor: "pointer", width: "100%", marginTop: 8 }}>
          🔄 설정 적용 후 다시 분석하기
        </button>
      )}
      {mode === "demo" && (
        <div style={{ color: C.tx2, fontSize: 12, textAlign: "center", marginTop: 12, padding: "10px", background: C.bg2, borderRadius: 8, border: `1px solid ${C.border}` }}>
          💡 Demo 모드에서는 Lookback, Watchlist 변경이 실제 데이터에 반영되지 않습니다. 나머지 설정(Risk, Gate)은 바로 적용됩니다.
        </div>
      )}

      {/* Auto-save notice + Reset */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 16, padding: "10px 14px", background: C.bg2, borderRadius: 8, border: `1px solid ${C.border}` }}>
        <span style={{ color: C.tx2, fontSize: 12 }}>💾 설정은 자동 저장됩니다</span>
        <button onClick={() => { setConfig(DEFAULT_CONFIG); try { localStorage.removeItem("traderbi_config"); } catch(e){} if (showToast) showToast("설정이 초기화되었습니다"); }} style={{ background: C.bg3, color: C.red, border: `1px solid ${C.border}`, borderRadius: 6, padding: "5px 12px", fontSize: 11, cursor: "pointer" }}>↩ 초기화</button>
      </div>
    </div>
  );
}

// ═══════════════════════════════
//  TAB: Gate
// ═══════════════════════════════

function GateTab({ config }) {
  const [checks, setChecks] = useState(() => config.gate_checklist.map(() => false));
  const [setup, setSetup] = useState({ coin: "", dir: "LONG", entry: "", stop: "", target: "" });
  const [journal, setJournal] = useState({ good: "", bad: "", lesson: "" });

  // Reset checks if checklist length changes
  useEffect(() => {
    setChecks(config.gate_checklist.map((_, i) => checks[i] || false));
  }, [config.gate_checklist.length]);

  const checked = checks.filter(Boolean).length;
  const total = config.gate_checklist.length;
  const pct = total > 0 ? (checked / total) * 100 : 0;
  const verdict = pct >= config.gate_go ? "GO" : pct >= config.gate_caution ? "CAUTION" : "NO TRADE";
  const verdictColor = verdict === "GO" ? C.green : verdict === "CAUTION" ? C.orange : C.red;
  const verdictEmoji = verdict === "GO" ? "🟢" : verdict === "CAUTION" ? "🟡" : "🔴";

  // Risk calc
  const entryPx = parseFloat(setup.entry) || 0;
  const stopPx = parseFloat(setup.stop) || 0;
  const targetPx = parseFloat(setup.target) || 0;
  const stopDist = Math.abs(entryPx - stopPx);
  const riskAmt = config.account_balance * (config.risk_per_trade / 100);
  const posSize = stopDist > 0 ? riskAmt / stopDist : 0;
  const rr = stopDist > 0 && targetPx > 0 ? Math.abs(targetPx - entryPx) / stopDist : 0;

  const taStyle = { background: C.bg1, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 14px", color: C.tx0, fontSize: 13, fontFamily: "'Segoe UI',system-ui,sans-serif", width: "100%", resize: "vertical", minHeight: 60, outline: "none" };

  return (
    <div className="grid-gate">
      {/* Left: Setup + Checklist */}
      <div>
        <Section title="📝 Trade Setup">
          <div className="config-box" style={{ padding: 16 }}>
            <div className="grid-2col" style={{ marginBottom: 10, gap: 10 }}>
              <input value={setup.coin} onChange={e => setSetup({ ...setup, coin: e.target.value })} placeholder="Coin (BTC)" style={{ background: C.bg1, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 12px", color: C.tx0, fontSize: 13, fontFamily: "monospace", outline: "none", width: "100%" }} />
              <select value={setup.dir} onChange={e => setSetup({ ...setup, dir: e.target.value })} style={{ background: C.bg1, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 12px", color: C.tx0, fontSize: 13, outline: "none", width: "100%" }}>
                <option value="LONG">LONG</option>
                <option value="SHORT">SHORT</option>
              </select>
            </div>
            <div className="grid-risk-calc">
              <input type="number" value={setup.entry} onChange={e => setSetup({ ...setup, entry: e.target.value })} placeholder="Entry $" style={{ width: "100%", background: C.bg1, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 12px", color: C.tx0, fontSize: 13, fontFamily: "monospace", outline: "none" }} />
              <input type="number" value={setup.stop} onChange={e => setSetup({ ...setup, stop: e.target.value })} placeholder="Stop $" style={{ width: "100%", background: C.bg1, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 12px", color: C.red, fontSize: 13, fontFamily: "monospace", outline: "none" }} />
              <input type="number" value={setup.target} onChange={e => setSetup({ ...setup, target: e.target.value })} placeholder="Target $" style={{ width: "100%", background: C.bg1, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 12px", color: C.green, fontSize: 13, fontFamily: "monospace", outline: "none" }} />
            </div>
            {entryPx > 0 && stopDist > 0 && (
              <div className="grid-risk-calc" style={{ marginTop: 12, padding: "10px", background: C.bg1, borderRadius: 8 }}>
                <div><div style={{ color: C.tx2, fontSize: 10 }}>Risk</div><div style={{ color: C.orange, fontSize: 14, fontWeight: 700, fontFamily: "monospace" }}>{fmt$(riskAmt)}</div></div>
                <div><div style={{ color: C.tx2, fontSize: 10 }}>Size</div><div style={{ color: C.tx0, fontSize: 14, fontWeight: 700, fontFamily: "monospace" }}>{posSize.toFixed(4)}</div></div>
                <div><div style={{ color: C.tx2, fontSize: 10 }}>R:R</div><div style={{ color: rr >= 2 ? C.green : rr >= 1 ? C.orange : C.red, fontSize: 14, fontWeight: 700, fontFamily: "monospace" }}>1:{rr.toFixed(1)}</div></div>
              </div>
            )}
          </div>
        </Section>

        <Section title="✅ Checklist">
          <div className="config-box" style={{ padding: 16 }}>
            {config.gate_checklist.map((item, idx) => (
              <label key={idx} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 4px", borderBottom: idx < total - 1 ? `1px solid ${C.bg3}` : "none", cursor: "pointer" }}>
                <input type="checkbox" checked={checks[idx] || false} onChange={() => { const n = [...checks]; n[idx] = !n[idx]; setChecks(n); }} style={{ width: 18, height: 18, accentColor: C.green }} />
                <span style={{ color: checks[idx] ? C.green : C.tx1, fontSize: 13, textDecoration: checks[idx] ? "none" : "none" }}>{item}</span>
              </label>
            ))}
          </div>
        </Section>
      </div>

      {/* Right: Score + Journal */}
      <div>
        <Section title="🎯 Score">
          <div className="config-box" style={{ padding: 24, textAlign: "center" }}>
            <div style={{ width: 120, height: 120, borderRadius: "50%", border: `4px solid ${verdictColor}`, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", margin: "0 auto 16px" }}>
              <div style={{ color: verdictColor, fontSize: 28, fontWeight: 800 }}>{checked}/{total}</div>
              <div style={{ color: C.tx2, fontSize: 12 }}>{Math.round(pct)}%</div>
            </div>
            <div style={{ fontSize: 32, fontWeight: 800, color: verdictColor, marginBottom: 8 }}>{verdictEmoji} {verdict}</div>
            <div style={{ color: C.tx2, fontSize: 12 }}>
              {verdict === "GO" ? "진입 조건 충족" : verdict === "CAUTION" ? "주의 — 추가 검토 필요" : "진입 금지"}
            </div>
          </div>
        </Section>

        <Section title="📓 Trade Journal">
          <div className="config-box" style={{ padding: 16 }}>
            <div style={{ marginBottom: 12 }}>
              <div style={{ color: C.green, fontSize: 12, fontWeight: 600, marginBottom: 4 }}>잘된 점</div>
              <textarea value={journal.good} onChange={e => setJournal({ ...journal, good: e.target.value })} placeholder="이 거래에서 잘한 것..." style={taStyle} />
            </div>
            <div style={{ marginBottom: 12 }}>
              <div style={{ color: C.red, fontSize: 12, fontWeight: 600, marginBottom: 4 }}>잘못된 점</div>
              <textarea value={journal.bad} onChange={e => setJournal({ ...journal, bad: e.target.value })} placeholder="개선할 점..." style={taStyle} />
            </div>
            <div>
              <div style={{ color: C.blue, fontSize: 12, fontWeight: 600, marginBottom: 4 }}>교훈</div>
              <textarea value={journal.lesson} onChange={e => setJournal({ ...journal, lesson: e.target.value })} placeholder="다음에 기억할 것..." style={taStyle} />
            </div>
          </div>
        </Section>
      </div>
    </div>
  );
}

function MarketTab({ market }) {
  if (!market) return null;
  return (<div>
    <Section title="Market Summary"><div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 16 }}>
      {Object.entries(market.summary).map(([n, d]) => (<div key={n} style={{ background: C.bg2, borderRadius: 10, padding: "12px 16px", border: `1px solid ${C.border}`, flex: "1 1 150px" }}><div style={{ color: C.tx2, fontSize: 11, marginBottom: 3 }}>{n}</div><div style={{ color: C.tx0, fontSize: 20, fontWeight: 700, fontFamily: "monospace" }}>${d.price.toLocaleString()}</div><div style={{ color: d.funding >= 0 ? C.green : C.red, fontSize: 11, marginTop: 3 }}>Funding: {(d.funding * 100).toFixed(4)}%</div></div>))}
      <div style={{ background: C.bg2, borderRadius: 10, padding: "12px 16px", border: `1px solid ${C.border}`, flex: "1 1 150px" }}><div style={{ color: C.tx2, fontSize: 11, marginBottom: 3 }}>Total OI</div><div style={{ color: C.blue, fontSize: 18, fontWeight: 700, fontFamily: "monospace" }}>{fmt$(market.totalOI)}</div></div>
      <div style={{ background: C.bg2, borderRadius: 10, padding: "12px 16px", border: `1px solid ${C.border}`, flex: "1 1 150px" }}><div style={{ color: C.tx2, fontSize: 11, marginBottom: 3 }}>24h Volume</div><div style={{ color: C.purple, fontSize: 18, fontWeight: 700, fontFamily: "monospace" }}>{fmt$(market.totalVol)}</div></div>
    </div></Section>
    <Section title="Funding Rates (Top 25)"><ChartWrap h={market.funding.length * 20 + 40}><BarChart data={market.funding} layout="vertical"><CartesianGrid strokeDasharray="3 3" stroke={C.bg3} /><XAxis type="number" tick={{ fill: C.tx2, fontSize: 9 }} tickFormatter={v => (v * 100).toFixed(3) + "%"} /><YAxis type="category" dataKey="name" tick={{ fill: C.tx1, fontSize: 9 }} width={42} /><Tooltip {...ttStyle} formatter={v => (v * 100).toFixed(4) + "%"} /><Bar dataKey="funding" radius={[0, 3, 3, 0]}>{market.funding.map((d, i) => <Cell key={i} fill={d.funding >= 0 ? C.green : C.red} />)}</Bar></BarChart></ChartWrap></Section>
  </div>);
}

// ═══════════════════════════════
//  MAIN PAGE
// ═══════════════════════════════

const DEFAULT_CONFIG = {
  lookback_days: 180,
  account_balance: 10000,
  risk_per_trade: 1,
  max_leverage: 5,
  atr_multiplier: 2,
  watchlist: ["BTC", "ETH", "SOL", "HYPE"],
  gate_checklist: [
    "시장 구조 확인 (추세/횡보)",
    "멀티TF 시그널 체크",
    "지지/저항 레벨 확인",
    "리스크/리워드 2:1 이상",
    "펀딩레이트 확인",
    "뉴스/이벤트 체크",
    "포지션 사이즈 계산 완료",
    "손절 가격 설정",
    "감정 상태 점검",
    "오버트레이딩 아닌지 확인",
  ],
  gate_go: 80,
  gate_caution: 60,
};

export default function Home() {
  const [mode, setMode] = useState(null);
  const [trades, setTrades] = useState([]);
  const [kpi, setKpi] = useState(null);
  const [signal, setSignal] = useState({});
  const [market, setMarket] = useState(null);
  const [tab, setTab] = useState("dash");
  const [addr, setAddr] = useState("");
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [config, setConfig] = useState(DEFAULT_CONFIG);

  // ── Load config from localStorage on mount ──
  useEffect(() => {
    try {
      const saved = localStorage.getItem("traderbi_config");
      if (saved) {
        const parsed = JSON.parse(saved);
        setConfig(prev => ({ ...prev, ...parsed }));
      }
    } catch (e) {}
  }, []);

  // ── Save config to localStorage on change ──
  const updateConfig = useCallback((nextOrFn) => {
    setConfig(prev => {
      const next = typeof nextOrFn === "function" ? nextOrFn(prev) : nextOrFn;
      try { localStorage.setItem("traderbi_config", JSON.stringify(next)); } catch (e) {}
      return next;
    });
  }, []);

  // ── Toast helper ──
  const showToast = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast(""), 2500);
  }, []);

  // ── URL param auto-load: ?addr=0x... ──
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const urlAddr = params.get("addr");
    if (urlAddr && urlAddr.startsWith("0x") && urlAddr.length > 10) {
      setInput(urlAddr);
      // Auto-trigger after a short delay
      setTimeout(() => {
        setAddr(urlAddr);
        setInput(urlAddr);
      }, 100);
    }
  }, []);

  const loadDemo = useCallback(() => {
    const d = genDemo();
    setTrades(d.trades); setKpi(calcKPI(d.trades)); setSignal(d.signal); setMarket(d.market);
    setAddr("0xDeMo...DaTa"); setMode("demo"); setTab("dash");
  }, []);

  const loadReal = useCallback(async (overrideAddr) => {
    const a = (overrideAddr || input).trim();
    if (!a.startsWith("0x") || a.length < 10) { setError("올바른 지갑 주소를 입력하세요 (0x...)"); return; }
    setError(""); setLoading(true); setAddr(a);
    try {
      setProgress("심볼 맵 생성 중...");
      const symMap = await buildSymMap();
      setProgress(`거래 내역 수집 중 (최대 ${config.lookback_days}일)...`);
      const fills = await fetchAllFills(a, config.lookback_days);
      if (!fills.length) { setError("거래 내역이 없습니다"); setLoading(false); return; }
      setProgress(`${fills.length}건 → FIFO 매칭 중...`);
      const t = buildTrades(fills, symMap);
      setTrades(t); setKpi(calcKPI(t));
      setProgress("시그널 분석 중...");
      const sig = await fetchSignal(config.watchlist);
      setSignal(sig);
      setProgress("시장 데이터 수집 중...");
      const mkt = await fetchMarket();
      setMarket(mkt);
      setMode("live"); setTab("dash");
    } catch (e) { setError("Error: " + e.message); }
    setLoading(false); setProgress("");
  }, [input, config]);

  const handleReload = useCallback(() => {
    if (addr && addr !== "0xDeMo...DaTa") loadReal(addr);
  }, [addr, loadReal]);

  const reset = () => { setMode(null); setTrades([]); setKpi(null); setSignal({}); setMarket(null); setAddr(""); setInput(""); setError(""); };

  // ── Loading screen ──
  if (loading) {
    return (
      <div style={{ minHeight: "100vh", background: C.bg0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" }}>
        <div style={{ width: 48, height: 48, border: `3px solid ${C.bg3}`, borderTop: `3px solid ${C.cyan}`, borderRadius: "50%", animation: "spin 1s linear infinite" }} />
        <p style={{ color: C.cyan, marginTop: 20, fontSize: 15 }}>{progress}</p>
        <p style={{ color: C.tx2, fontSize: 12, marginTop: 8 }}>{fmtAddr(addr)}</p>
      </div>
    );
  }

  // ── Landing ──
  if (!mode) {
    return (
      <div style={{ minHeight: "100vh", background: `linear-gradient(180deg, ${C.bg0} 0%, #080e1a 100%)`, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 20, position: "relative", overflow: "hidden" }}>
        <div style={{ position: "fixed", inset: 0, backgroundImage: `linear-gradient(${C.border}18 1px, transparent 1px), linear-gradient(90deg, ${C.border}18 1px, transparent 1px)`, backgroundSize: "50px 50px", pointerEvents: "none" }} />
        <div style={{ position: "fixed", width: 600, height: 600, borderRadius: "50%", background: `radial-gradient(circle, ${C.blue}18, transparent 70%)`, top: -150, left: -150, pointerEvents: "none", animation: "pulse 4s ease-in-out infinite" }} />
        <div style={{ position: "fixed", width: 500, height: 500, borderRadius: "50%", background: `radial-gradient(circle, ${C.purple}14, transparent 70%)`, bottom: -100, right: -100, pointerEvents: "none", animation: "pulse 5s ease-in-out infinite" }} />

        <div className="float-card" style={{ position: "fixed", top: 60, left: 40, animation: "float1 5s ease-in-out infinite", opacity: .55 }}>
          <div style={{ background: C.bg2 + "cc", border: `1px solid ${C.border}`, borderRadius: 10, padding: "10px 16px" }}><div style={{ color: C.tx2, fontSize: 10 }}>NET P&L</div><div style={{ color: C.green, fontSize: 20, fontWeight: 700, fontFamily: "monospace" }}>+$4,827</div></div>
        </div>
        <div className="float-card" style={{ position: "fixed", top: 80, right: 50, animation: "float2 6s ease-in-out infinite", opacity: .55 }}>
          <div style={{ background: C.bg2 + "cc", border: `1px solid ${C.border}`, borderRadius: 10, padding: "10px 16px" }}><div style={{ color: C.tx2, fontSize: 10 }}>SHARPE</div><div style={{ color: C.blue, fontSize: 20, fontWeight: 700, fontFamily: "monospace" }}>1.42</div></div>
        </div>
        <div className="float-card" style={{ position: "fixed", bottom: 120, left: 60, animation: "float2 7s ease-in-out infinite", opacity: .45 }}>
          <div style={{ background: C.bg2 + "cc", border: `1px solid ${C.border}`, borderRadius: 10, padding: "10px 16px" }}><div style={{ color: C.tx2, fontSize: 10 }}>WIN RATE</div><div style={{ color: C.cyan, fontSize: 18, fontWeight: 700 }}>58.3%</div></div>
        </div>
        <div className="float-card" style={{ position: "fixed", bottom: 100, right: 70, animation: "float1 5.5s ease-in-out infinite", opacity: .45 }}>
          <div style={{ background: C.bg2 + "cc", border: `1px solid ${C.border}`, borderRadius: 10, padding: "10px 16px" }}><div style={{ color: C.tx2, fontSize: 10 }}>GATE</div><div style={{ color: C.green, fontSize: 18, fontWeight: 700 }}>9/10 GO</div></div>
        </div>

        <div style={{ position: "relative", zIndex: 1, textAlign: "center", maxWidth: 520, width: "100%", padding: "0 16px", animation: "fadeUp .6s ease-out" }}>
          <div className="landing-title" style={{ color: "#fff", marginBottom: 6 }}>Trader <span style={{ background: `linear-gradient(135deg, ${C.blue}, ${C.cyan})`, WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent" }}>BI</span></div>
          <p className="landing-desc" style={{ color: C.tx2, marginBottom: 32, lineHeight: 1.7 }}>Hyperliquid 트레이딩 복기와 분석 도구<br /><span style={{ color: C.tx1 }}>지갑 주소만 입력하면 끝</span></p>

          <div className="landing-input-row" style={{ marginBottom: 12 }}>
            <input value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => e.key === "Enter" && loadReal()} placeholder="0x... wallet address"
              className="landing-input"
              onFocus={e => e.target.style.borderColor = C.blue} onBlur={e => e.target.style.borderColor = C.border} />
            <button onClick={() => loadReal()} className="landing-btn">⚡ Analyze</button>
          </div>
          {error && <p style={{ color: C.red, marginBottom: 8, fontSize: 13 }}>{error}</p>}

          <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
            <div style={{ flex: 1, height: 1, background: C.border }} />
            <span style={{ color: C.tx2, fontSize: 11 }}>또는</span>
            <div style={{ flex: 1, height: 1, background: C.border }} />
          </div>

          <button onClick={loadDemo} style={{ background: C.bg2, color: C.tx1, border: `1px solid ${C.border}`, borderRadius: 12, padding: "12px 24px", fontSize: 14, fontWeight: 600, cursor: "pointer", width: "100%" }}>🚀 Demo로 체험하기</button>

          <div style={{ display: "flex", gap: 10, justifyContent: "center", marginTop: 32, flexWrap: "wrap" }}>
            {[["Free", C.green], ["No API Key", C.blue], ["Read Only", C.cyan], ["Open Source", C.purple]].map(([t, c]) => (
              <span key={t} style={{ color: c, fontSize: 11, padding: "4px 14px", border: `1px solid ${c}40`, borderRadius: 20, background: `${c}10` }}>{t}</span>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // ── App ──
  const tabs = [
    { id: "dash", label: "Dashboard", icon: "📊" },
    { id: "trades", label: "Trades", icon: "💼" },
    { id: "analytics", label: "Analytics", icon: "📈" },
    { id: "signal", label: "Signal", icon: "🔬" },
    { id: "market", label: "Market", icon: "🌍" },
    { id: "gate", label: "Gate", icon: "🚦" },
    { id: "config", label: "Config", icon: "⚙️" },
  ];

  return (
    <div style={{ minHeight: "100vh", background: C.bg0, color: C.tx1 }}>
      <header className="app-header">
        <div className="header-top">
          <span style={{ fontSize: 18, fontWeight: 800, color: "#fff", cursor: "pointer", flexShrink: 0 }} onClick={reset}>Trader <span style={{ color: C.blue }}>BI</span></span>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            {mode === "demo" && <span style={{ color: C.orange, fontSize: 10, padding: "2px 8px", border: `1px solid ${C.orange}50`, borderRadius: 10, background: `${C.orange}15` }}>DEMO</span>}
            {mode === "live" && (
              <button onClick={() => { navigator.clipboard.writeText(window.location.origin + "?addr=" + addr); showToast("🔗 링크가 복사되었습니다"); }} style={{ background: C.bg3, color: C.tx2, border: "none", borderRadius: 6, padding: "3px 8px", fontSize: 11, cursor: "pointer" }} title="공유 링크 복사">🔗</button>
            )}
            <span style={{ color: C.tx2, fontSize: 11, fontFamily: "monospace" }}>{fmtAddr(addr)}</span>
            <button onClick={reset} style={{ background: C.bg3, color: C.tx2, border: "none", borderRadius: 6, padding: "4px 8px", fontSize: 11, cursor: "pointer" }}>✕</button>
          </div>
        </div>
        <div className="header-tabs">{tabs.map(t => <TabBtn key={t.id} active={tab === t.id} label={t.label} icon={t.icon} onClick={() => setTab(t.id)} />)}</div>
      </header>
      <main style={{ maxWidth: 1180, margin: "0 auto", padding: "16px 12px" }}>
        {tab === "dash" && <DashTab trades={trades} kpi={kpi} />}
        {tab === "trades" && <TradesTab trades={trades} />}
        {tab === "analytics" && <AnalyticsTab trades={trades} kpi={kpi} />}
        {tab === "signal" && <SignalTab data={signal} config={config} />}
        {tab === "market" && <MarketTab market={market} />}
        {tab === "gate" && <GateTab config={config} />}
        {tab === "config" && <ConfigTab config={config} setConfig={updateConfig} onReload={handleReload} mode={mode} showToast={showToast} />}
      </main>
      {/* Footer */}
      <footer style={{ borderTop: `1px solid ${C.border}`, padding: "16px", textAlign: "center", marginTop: 40 }}>
        <span style={{ color: C.tx2, fontSize: 11 }}>Trader BI v2.0 — Hyperliquid Trading Analytics — </span>
        <a href="https://github.com/seungho005286-tech/Trader-BI" target="_blank" rel="noopener noreferrer" style={{ color: C.blue, fontSize: 11, textDecoration: "none" }}>GitHub</a>
      </footer>
      {/* Toast */}
      {toast && (
        <div style={{ position: "fixed", bottom: 24, left: "50%", transform: "translateX(-50%)", background: C.bg2, color: C.cyan, border: `1px solid ${C.cyan}40`, borderRadius: 10, padding: "10px 24px", fontSize: 13, fontWeight: 600, zIndex: 200, boxShadow: `0 4px 20px ${C.bg0}cc`, animation: "fadeUp .3s ease-out" }}>
          {toast}
        </div>
      )}
    </div>
  );
}

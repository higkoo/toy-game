"use strict";

let state = null;
let catalog = null;
const ui = {
  filter: "all",
  substanceCardId: null,
  operationCardId: null,
  conditionCardIds: [],
  reintroduceIndex: null,
  amountText: "",
  amountUnit: null,
  amountSteps: 0,
  operationParams: {},
  drawerTab: null,
  detailCard: null,
  error: "",
  toast: null
};
let toastTimer = null;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// 显示精度：质量/体积最多 2 位小数，物质的量/浓度最多 4 位小数。
// 内部计算始终使用服务端原始浮点值，不在显示层舍入状态。
const fmtFixed = (v, digits) => {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return "—";
  const s = Number(v).toFixed(digits);
  // Only strip trailing zeros after a decimal point; integers like 20 must stay 20.
  return digits > 0 ? (s.replace(/0+$/, "").replace(/\.$/, "") || "0") : s;
};
const fmt = (v, digits = 4) => fmtFixed(v, digits);
const fmtMass = (v) => fmtFixed(v, 2);
const fmtVolume = (v) => fmtFixed(v, 2);

// Toy 纯前端版：将原来的本地 HTTP 接口替换为浏览器内直接调用 BeakerCore.LocalServer
// （与 server.py 的 /api/catalog /api/state /api/new /api/submit 语义一一对应，无网络请求）
async function api(path, options = {}) {
  const core = window.BeakerCore;
  if (!core || !core.LocalServer) throw new Error("游戏核心未加载（core.js）");
  const method = (options.method || "GET").toUpperCase();
  try {
    if (method === "GET") return core.LocalServer.get(path);
    const body = options.body ? JSON.parse(options.body) : {};
    return core.LocalServer.post(path, body);
  } catch (e) {
    throw new Error(e && e.message ? e.message : String(e));
  }
}

function showError(msg) {
  ui.error = msg || "";
  $("error-banner").textContent = ui.error ? `⚠ ${ui.error}` : "";
  $("error-banner").classList.toggle("hidden", !ui.error);
}

function showToast(msg) {
  ui.toast = msg;
  const el = $("draw-toast");
  el.textContent = `🃏 ${msg}`;
  el.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.add("hidden"); ui.toast = null; }, 4200);
}

function clearSelection() {
  ui.substanceCardId = null;
  ui.operationCardId = null;
  ui.conditionCardIds = [];
  ui.reintroduceIndex = null;
  ui.amountText = "";
  ui.amountUnit = null;
  ui.amountSteps = 0;
  ui.operationParams = {};
}

function sanitizeSelection() {
  const inv = state.players.player.inventory || [];
  const byId = Object.fromEntries(inv.map(c => [c.card_id, c]));
  if (!ui.substanceCardId || !byId[ui.substanceCardId]) {
    ui.substanceCardId = null; ui.amountText = ""; ui.amountUnit = null; ui.amountSteps = 0;
  }
  if (!ui.operationCardId || !byId[ui.operationCardId]) {
    ui.operationCardId = null; ui.operationParams = {};
  }
  ui.conditionCardIds = ui.conditionCardIds.filter(id => byId[id]);
  if (ui.reintroduceIndex !== null && !(state.beaker.temporary_storage || [])[ui.reintroduceIndex]) {
    ui.reintroduceIndex = null;
  }
}

function cardColor(c) {
  if (c.card_type === "operation") return "#f59e0b";
  if (c.card_type === "condition") return "#06b6d4";
  if (c.card_type === "catalyst") return "#22c55e";
  return ({ "酸": "#ef4444", "碱": "#a855f7", "盐": "#3b82f6", "氧化物": "#14b8a6", "单质": "#64748b", "其他": "#0ea5e9" })[c.category] || "#3b82f6";
}

function cardIcon(c) {
  if (c.card_type === "operation") return "⚙";
  if (c.card_type === "condition") return "🌡";
  if (c.card_type === "catalyst") return "⚡";
  return ({ "酸": "🧪", "碱": "💧", "盐": "🧂", "氧化物": "🪨", "单质": "⚙", "其他": "◈" })[c.category] || "⚗";
}

/* 化学式排版：仅用于化学式/方程式字符串，把原子后的数字转下标、^ 电荷转上标 */
function fmtChem(s) {
  return esc(s)
    .replace(/\^([0-9]*[+-])/g, "<sup>$1</sup>")
    .replace(/([A-Za-z)])(\d+)/g, "$1<sub>$2</sub>");
}

const COND_LABELS = { heated: "加热", cooled: "冷却", light: "光照", electrolysis: "通电", oxidizing: "氧化环境", catalyst_mno2: "MnO₂ 催化", aqueous: "水溶液" };
function condLabel(k) { return COND_LABELS[k] || k; }

function condHint(k) {
  return ({ heated: "加热（温度 ≥45 °C）", cooled: "冷却（温度 ≤5 °C）", light: "光照", electrolysis: "通电", oxidizing: "氧化环境（持续 2 次结算）", catalyst_mno2: "MnO₂ 催化", aqueous: "水溶液环境" })[k] || k;
}

function bucketLabel(k) {
  return ({ precipitates: "沉淀", unreacted_solids: "未反应固体", dissolved_species: "溶液" })[k] || k;
}

function reactionReqText(r) {
  const conds = [];
  const req = (r.conditions && r.conditions.required) || [];
  for (const c of req) {
    if (c === "aqueous") continue; // 烧杯里默认有液体，水溶液条件不额外刷屏
    conds.push(condLabel(c));
  }
  if (r.catalyst) conds.push("需 " + condLabel(r.catalyst));
  if (r.conditions && r.conditions.temperature_min !== null && r.conditions.temperature_min !== undefined) conds.push("≥" + r.conditions.temperature_min + "°C");
  if (r.conditions && r.conditions.temperature_max !== null && r.conditions.temperature_max !== undefined) conds.push("≤" + r.conditions.temperature_max + "°C");
  const extra = conds.length ? "［" + conds.join(" · ") + "］" : "";
  const risk = r.risk_level === "high_risk" ? "（高风险）" : r.risk_level === "forbidden" ? "（禁止）" : "";
  return { extra, risk, type: ({ precipitation: "沉淀", acid_base: "酸碱", acid_solid: "酸溶", dissolution: "溶解", redox: "氧化还原", decomposition: "分解" })[r.reaction_type] || r.reaction_type };
}

function toCanonical(c, value, unit) {
  const sub = c.phase;
  if (sub === "s") {
    if (unit === "g") return value;
    if (unit === "mol") return value * c.molar_mass;
    return NaN;
  }
  if (sub === "aq") {
    if (unit === "mL") return value;
    if (unit === "L") return value * 1000;
    return NaN;
  }
  if (sub === "g") return unit === "mol" ? value : NaN;
  return unit === "张" ? value : NaN;
}

// 滑块以「最小刻度整数步数」为内部单位，避免浮点累计误差。
function stepDecimals(step) {
  const text = String(step);
  const dot = text.indexOf(".");
  return dot < 0 ? 0 : text.length - dot - 1;
}

function sliderBounds(c) {
  const step = Number(c.minimum_increment) > 0 ? Number(c.minimum_increment) : 1;
  const maxSteps = Math.max(0, Math.floor(Number(c.available_amount || 0) / step + 1e-6));
  return { step, maxSteps };
}

function canonicalFromText(c, text, unit) {
  const raw = String(text ?? "").trim();
  if (raw === "" || !/^\d+(\.\d+)?$/.test(raw)) return NaN;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return NaN;
  return toCanonical(c, value, unit);
}

function stepsFromCanonical(c, canonical, maxSteps, step) {
  if (!Number.isFinite(canonical) || canonical <= 0) return 0;
  return Math.min(maxSteps, Math.max(0, Math.round(canonical / step)));
}

function formatCanonicalInUnit(c, canonical, unit) {
  const { step } = sliderBounds(c);
  if (unit === c.amount_unit) return fmtFixed(canonical, Math.max(stepDecimals(step), 0));
  if (c.phase === "s" && unit === "mol") return fmtFixed(canonical / c.molar_mass, 8);
  if (c.phase === "aq" && unit === "L") return fmtFixed(canonical / 1000, 8);
  return fmtFixed(canonical, 6);
}

function previewAmount() {
  const c = (state.players.player.inventory || []).find(x => x.card_id === ui.substanceCardId);
  if (!c) return { error: "", text: "" };
  const raw = ui.amountText.trim();
  if (raw === "") return { error: "请输入投入量，不能为空", text: "" };
  if (/^(nan|infinity|inf|-infinity|-inf)$/i.test(raw)) return { error: "不允许 NaN 或 Infinity，请输入有限数字", text: "" };
  if (!/^\d+(\.\d+)?$/.test(raw)) return { error: "只允许有限数字与小数（不允许负数、指数或非数字字符）", text: "" };
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return { error: "投入量必须大于 0 且为有效数字", text: "" };
  const canonical = toCanonical(c, value, ui.amountUnit);
  if (!Number.isFinite(canonical) || canonical <= 0) return { error: `单位 ${ui.amountUnit} 不适用于该卡`, text: "" };
  const step = c.minimum_increment;
  const ratio = canonical / step;
  if (Math.abs(ratio - Math.round(ratio)) > 1e-5) {
    return { error: `投入量必须符合最小刻度 ${step} ${c.amount_unit}`, text: "" };
  }
  if (canonical > c.available_amount + 1e-6) {
    return { error: `库存不足：剩余 ${fmt(c.available_amount)} ${c.amount_unit}`, text: "" };
  }
  const remaining = Math.max(0, c.available_amount - canonical);
  return {
    error: "",
    canonical,
    remaining,
    text: `预计剩余 ${fmt(remaining)} ${c.amount_unit}（库存将在统一结算成功后扣除）`
  };
}

function defaultParams(op) {
  if (op === "filter") return { targets: "all", destination: "store" };
  if (["dilute", "evaporate", "distill"].includes(op)) return { volume_ml: 50 };
  if (op === "decant") return { fraction: 0.5 };
  if (op === "crystallize") return { salt: "all" };
  return {};
}

function renderHeader() {
  // state.round is already clamped to max_rounds by the core, so a finished
  // game never shows "第 21 / 20 回合".
  const ended = !!state.winner;
  $("round-pill").textContent = `第 ${state.round} / ${state.max_rounds} 回合${ended ? "（已结束）" : ""}`;
  const win = $("win-banner");
  if (state.winner) {
    win.textContent = `对局结束：${state.winner === "player" ? "玩家获胜" : "机器人获胜"} — ${state.win_reason}`;
    win.classList.remove("hidden");
  } else win.classList.add("hidden");
}

function renderOpponent() {
  const bot = state.players.bot;
  $("bot-name").textContent = bot.name;
  const role = $("bot-role");
  role.textContent = bot.role;
  role.className = `role-badge ${bot.role === "进攻方" ? "attacker" : "defender"}`;
  const storageCount = (bot.storage_summary || []).length;
  $("bot-stats").textContent = `手牌 ${bot.card_count} 张 · 暂存 ${storageCount} 项`;
  $("bot-status").innerHTML = `上轮行动：<b>${esc(bot.last_action_summary || "等待中")}</b>` +
    (bot.no_operation_active ? " · <b style='color:#e11d48'>本轮禁用操作</b>" : "");
  const n = Math.min(8, Math.max(1, bot.card_count));
  $("opponent-backs").innerHTML = Array.from({ length: n }, (_, i) =>
    `<div class="card-back" style="--rot:${(i - (n - 1) / 2) * 2}deg"><div class="card-back-inner">⚗</div></div>`
  ).join("");
  $("opponent-action").textContent = state.last_round
    ? `第 ${state.last_round.round_no} 轮：${state.last_round.actions?.bot?.summary || "本轮不出牌"}`
    : "等待双方出牌";
  const debug = state.bot_debug;
  const dbgEl = $("opponent-debug");
  if (debug && debug.reason) {
    let short = debug.reason.replace(/^\[Bot\/[^\]]*\]\s*/, "").replace(/（模拟范围：[^）]*）/g, "");
    short = short.replace(/；评分\s*[0-9.]+，初始枚举.*通过校验\s*\d+\s*个/, "");
    dbgEl.textContent = `机器人思路：${short}`;
    dbgEl.title = debug.reason;
  } else {
    dbgEl.textContent = "";
    dbgEl.title = "";
  }
}

function renderCenter() {
  const t = state.task;
  const p = t.progress;
  // 实时目标进度（直接调核心 Target.met 只读判定，显示“当前 vs 目标”）
  let targetRows = [];
  try {
    const g = window.BeakerCore && window.BeakerCore.LocalServer && window.BeakerCore.LocalServer._game;
    const targets = (g && g.task && g.task.task_id === t.task_id) ? g.task.targets : null;
    if (targets) {
      targetRows = targets.map(tg => {
        const [ok, text] = tg.met(g.beaker);
        return `<div class="goal-row ${ok ? "ok" : "miss"}"><span class="goal-ic">${ok ? "✓" : "○"}</span><span>${esc(text).replace(/([A-Za-z)])(\d+)/g, "$1<sub>$2</sub>")}</span></div>`;
      });
    }
  } catch (e) {}
  if (!targetRows.length) targetRows = t.targets.map(x => `<div class="goal-row"><span>${esc(x)}</span></div>`);
  const extraGoals = [];
  if (t.require_clear_solution) {
    const solidKinds = (state.beaker.precipitates || []).length + (state.beaker.unreacted_solids || []).length;
    extraGoals.push(`<div class="goal-row ${solidKinds ? "miss" : "ok"}"><span class="goal-ic">${solidKinds ? "○" : "✓"}</span><span>溶液澄清无固体（当前${solidKinds ? "有 " + solidKinds + " 项固体" : "无固体"}）</span></div>`);
  }
  if ((t.forbidden_conditions || []).length) {
    t.forbidden_conditions.forEach(c => extraGoals.push(`<div class="goal-row forbid"><span class="goal-ic">禁</span><span>禁止出现条件：${esc(condHint(c))}</span></div>`));
  }
  (t.environmental_conditions || []).forEach(c => extraGoals.push(`<div class="goal-row"><span class="goal-ic">需</span><span>需要条件：${esc(condHint(c))}</span></div>`));

  $("task-hud").innerHTML = `
    <h3>${esc(t.task_id)} · ${esc(t.name)}</h3>
    <div class="task-desc">${esc(t.description)}</div>
    <div class="goal-list">${targetRows.join("")}${extraGoals.join("")}</div>
    <div class="hold-row"><span>维持进度</span><strong>${p.hold_progress} / ${t.hold_rounds}（${p.state === "won" ? "已达成" : p.state === "achieved" ? "维持中" : "未达成"}）</strong></div>
    <div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, p.hold_progress / Math.max(1, t.hold_rounds) * 100)}%"></div></div>`;

  const b = state.beaker;
  const liquidH = Math.min(188, b.liquid_volume_L * 188);
  const solidMol = [...b.precipitates, ...b.unreacted_solids].reduce((s, x) => s + x.amount, 0);
  const solidH = Math.min(32, solidMol * 900);
  $("svg-liquid").setAttribute("y", String(214 - liquidH));
  $("svg-liquid").setAttribute("height", String(liquidH));
  $("svg-meniscus").setAttribute("y1", String(214 - liquidH));
  $("svg-meniscus").setAttribute("y2", String(214 - liquidH));
  $("svg-solid").setAttribute("y", String(214 - solidH));
  $("svg-solid").setAttribute("height", String(solidH));
  $("svg-bubbles").innerHTML = (b.gases.length || b.temperature_C >= 45)
    ? '<circle cx="74" cy="170" r="3" fill="#d8fff8" opacity=".7"/><circle cx="106" cy="150" r="2" fill="#d8fff8" opacity=".6"/>'
    : "";

  $("metric-volume").textContent = `${fmtVolume(b.liquid_volume_L)} L`;
  $("metric-temp").textContent = `${fmtFixed(b.temperature_C, 0)} °C`;
  $("metric-ph").textContent = (b.pH_status === "unsupported" || isNaN(Number(b.pH))) ? "—" : b.pH;
  $("metric-ph").title = b.pH_status === "unsupported" ? "当前体系暂不支持精确 pH 计算：" + b.pH_method : b.pH_method;
  $("condition-chips").innerHTML = Object.entries(b.environmental_conditions || {}).map(([k, v]) =>
    `<span class="condition-chip">${esc(condLabel(k))} ${v.persistent ? "持续" : `余 ${v.remaining_rounds} 轮`}</span>`
  ).join("") || '<span class="condition-chip">无其他环境条件</span>';
  const effects = b.temperature_effects || [];
  $("temperature-effects").innerHTML = effects.length
    ? effects.map(e => `<span class="temp-chip ${e.delta > 0 ? "heat" : "cool"}">${e.delta > 0 ? "🔥 加热" : "❄️ 冷却"} ${e.delta > 0 ? "+" : ""}${fmtFixed(e.delta, 0)} °C · 余 ${e.remaining_rounds} 轮</span>`).join("")
    : '<span class="temp-chip neutral">常温 25 °C · 无温度效果</span>';

  const last = state.last_round;
  let hud = `<h3>上轮结算 <span class="hud-round-sub">${last ? "第 " + last.round_no + " 回合" : "（尚未开始）"}</span></h3>`;
  if (!last) {
    hud += '<div class="battle-line">选择卡牌并确认出牌，双方行动将同时结算。</div>';
  } else {
    hud += '<div class="moves-grid">' +
      `<div class="move-cell"><em>你</em><span>${esc(last.actions?.player?.summary || "不出牌")}</span></div>` +
      `<div class="move-cell"><em>机器人</em><span>${esc(last.actions?.bot?.summary || "不出牌")}</span></div></div>`;
    const ops = last.operation_results || [];
    if (ops.length) {
      hud += '<div class="op-list">' + ops.map(o => {
        const rejected = o.indexOf("操作被拒绝") >= 0 || o.indexOf("失败") >= 0;
        const clean = esc(o).replace(/^\[(player|bot)\]\s*/, m => m.includes("player") ? "你：" : "机器人：");
        return `<div class="op-line ${rejected ? "reject" : ""}">${rejected ? "⚠ " : ""}${clean}</div>`;
      }).join("") + "</div>";
    }
    const applied = last.reactions?.applied || [];
    const byEq = new Map();
    applied.forEach(a => byEq.set(a.equation, (byEq.get(a.equation) || 0) + (a.extent || 0)));
    const eqs = Array.from(byEq.entries());
    if (eqs.length) {
      const show = eqs.slice(0, 5).map(([eq, ext]) => `<div class="eq-line">${fmtChem(eq)} <span class="eq-ext">(${fmt(ext)} mol)</span></div>`);
      if (eqs.length > 5) show.push(`<div class="eq-more">还有 ${eqs.length - 5} 条不同反应，点下方「反应记录」看全部</div>`);
      hud += `<div class="eq-box"><div class="eq-box-head">发生了 ${applied.length} 次反应（合并后 ${eqs.length} 个方程式）</div>${show.join("")}</div>`;
    } else {
      hud += '<div class="battle-line muted">本轮没有发生反应</div>';
    }
    const riskFlags = last.reactions?.risk_flags || [];
    if (riskFlags.length) hud += `<div class="eq-warn">⚠ 触发 ${riskFlags.length} 个风险标签，相关方下一轮可能无法使用操作卡</div>`;
    (last.reactions?.messages || []).slice(0, 2).forEach(m => { hud += `<div class="eq-warn">⚠ ${esc(m)}</div>`; });
    const termination = last.reactions?.termination_reason || "";
    if (termination) hud += `<div class="eq-warn">⚠ ${esc(termination)}</div>`;
    const ts = last.task_status;
    if (ts && ts.state === "achieved") hud += `<div class="eq-ok">✓ 本回合结束时任务已达成！下回合守住即可获胜。</div>`;
    hud += `<div class="ph-warn">pH ${esc(last.ph_display)} · 守恒校验 ${esc(last.conservation)}</div>`;
  }
  $("battle-hud").innerHTML = hud;
}

function substanceCard(x, kind) {
  const metrics = [
    `<span class="sub-metric"><em>物质的量</em><b>${fmt(x.amount)} mol</b></span>`,
    `<span class="sub-metric"><em>质量</em><b>${fmtMass(x.mass_g)} g</b></span>`,
  ];
  if (kind === "solution") {
    metrics.push(
      `<span class="sub-metric"><em>浓度</em><b>${x.concentration === null ? "—" : `${fmt(x.concentration)} mol/L`}</b></span>`
    );
  }
  return `<div class="substance-item"><div class="sub-name">${fmtChem(x.display)}</div><div class="sub-metrics">${metrics.join("")}</div></div>`;
}

function renderBeakerContents() {
  const b = state.beaker;
  const groups = [
    { key: "solution", title: "溶液中的离子与分子", icon: "💧", rows: b.dissolved_species || [] },
    { key: "precipitate", title: "沉淀", icon: "↓", rows: b.precipitates || [] },
    { key: "solid", title: "未反应固体", icon: "▪", rows: b.unreacted_solids || [] },
  ].filter(g => g.rows.length);
  $("beaker-contents").innerHTML = groups.length
    ? `<div class="contents-zones">${groups.map(g => `
        <div class="contents-zone zone-${g.key}">
          <div class="zone-head"><span class="zone-icon">${g.icon}</span><span>${g.title}</span><span class="zone-count">${g.rows.length}</span></div>
          <div class="zone-items">${g.rows.map(x => substanceCard(x, g.key)).join("")}</div>
        </div>`).join("")}</div>`
    : '<div class="contents-empty-all">烧杯内暂无物质</div>';
}

function renderDrawer() {
  const tabs = $("drawer-tabs");
  tabs.querySelectorAll("button").forEach(b => {
    b.classList.toggle("active", b.dataset.tab === ui.drawerTab);
    if (b.dataset.tab === "storage") {
      const n = ((state.beaker && state.beaker.temporary_storage) || []).length;
      b.textContent = `暂存区${n ? ` (${n})` : ""}`;
    }
  });
  const panel = $("drawer-panel");
  if (!ui.drawerTab) { panel.classList.add("hidden"); panel.innerHTML = ""; return; }
  panel.classList.remove("hidden");
  const b = state.beaker;
  let html = "";
  if (ui.drawerTab === "exhaust") {
    const escapes = (b.escaped_gases || []).slice(-8).reverse()
      .map(g => `<div class="drawer-entry">逸出 ${esc(g.display)} ${fmt(g.amount)} mol · 第 ${g.round} 轮</div>`).join("");
    const overflows = (b.overflow_log || []).slice(-6).reverse()
      .map(o => `<div class="drawer-entry">溢出 ${fmtVolume(o.volume_L)} L · 第 ${o.round} 轮</div>`).join("");
    html = `<div class="drawer-section"><h4>气体逸出记录</h4>${escapes || '<div class="drawer-entry">无</div>'}</div>` +
      `<div class="drawer-section"><h4>溢出记录</h4>${overflows || '<div class="drawer-entry">无</div>'}</div>` +
      `<div class="drawer-entry">pH 说明：${esc(b.pH_method || "当前体系暂不支持精确 pH 计算")}</div>`;
  } else if (ui.drawerTab === "reactions") {
    const entries = [];
    for (const h of [...(state.history || [])].reverse()) {
      for (const a of (h.reactions?.applied || [])) entries.push(`<div class="drawer-entry">第 ${h.round_no} 轮 · ${fmtChem(a.equation)} · ξ=${fmt(a.extent)} mol</div>`);
      for (const m of (h.reactions?.messages || [])) entries.push(`<div class="drawer-entry">⚠ ${esc(m)}</div>`);
      if (h.reactions?.termination_reason) entries.push(`<div class="drawer-entry" style="color:#fca5a5">第 ${h.round_no} 轮结算终止：${esc(h.reactions.termination_reason)}</div>`);
    }
    html = entries.length ? entries.join("") : "<div class='drawer-entry'>暂无反应记录</div>";
  } else if (ui.drawerTab === "storage") {
    const items = b.temporary_storage || [];
    html = items.length ? items.map((x, i) => `<div class="drawer-entry">${fmtChem(x.display)} · ${fmt(x.amount)} mol · ${fmtMass(x.mass_g)} g · 来自${esc(bucketLabel(x.original_bucket))}
      <button class="btn small" data-reintro="${i}">重新投入</button></div>`).join("")
      : "<div class='drawer-entry'>暂存区为空（过滤固体后可选择暂存）</div>";
  }
  panel.innerHTML = html;
  panel.querySelectorAll("button[data-reintro]").forEach(btn => {
    btn.onclick = () => {
      ui.reintroduceIndex = Number(btn.dataset.reintro);
      ui.operationCardId = null;
      render();
    };
  });
}

function renderPlayer() {
  const me = state.players.player;
  $("player-name").textContent = me.name;
  const role = $("player-role");
  role.textContent = me.role;
  role.className = `role-badge ${me.role === "进攻方" ? "attacker" : "defender"}`;
  $("player-status").innerHTML =
    (me.no_operation_active ? "<b style='color:#e11d48'>本轮禁用操作（高风险惩罚）</b>" : "") +
    (me.no_operation_next_round ? " <b style='color:#e11d48'>下轮禁用操作</b>" : "");
  $("submit-btn").disabled = !!state.winner;
  $("hand-hint").textContent = "点击卡牌选中 / 再次点击取消；ⓘ 查看能发生什么反应";

  const allInv = me.inventory || [];
  const countOf = f => allInv.filter(c => f === "all" || (f === "condition" ? ["condition", "catalyst"].includes(c.card_type) : c.card_type === f)).length;
  $("hand-filters").querySelectorAll("button[data-filter]").forEach(b => {
    const f = b.dataset.filter;
    const label = ({ all: "全部", substance: "物质", operation: "操作", condition: "条件/催化" })[f] || f;
    b.textContent = `${label} (${countOf(f)})`;
  });

  const inv = allInv.filter(c => ui.filter === "all" ||
    (ui.filter === "condition" ? ["condition", "catalyst"].includes(c.card_type) : c.card_type === ui.filter));
  $("hand-row").innerHTML = inv.map(c => {
    const selected = ui.substanceCardId === c.card_id || ui.operationCardId === c.card_id || ui.conditionCardIds.includes(c.card_id);
    const color = cardColor(c);
    const risk = c.risk_level && c.risk_level !== "normal"
      ? `<span class="gc-risk ${c.risk_level}">${c.risk_level === "high_risk" ? "高风险" : c.risk_level === "forbidden" ? "禁止" : "注意"}</span>` : "";
    const stock = c.card_type === "substance"
      ? `库存 ${fmt(c.available_amount)} ${c.amount_unit}`
      : `持有 ${fmt(c.available_amount)} 张`;
    return `<div class="game-card${selected ? " selected" : ""}" style="--card-color:${color}" data-card="${c.card_id}">
      <button class="gc-info" data-info="${c.card_id}" title="查看详情">ⓘ</button>
      ${risk}
      <div class="gc-top"><span>${esc(c.element_label || c.card_type)}</span><span class="gc-icon">${cardIcon(c)}</span></div>
      <div class="gc-main"><div class="gc-formula">${c.card_type === "substance" ? fmtChem(c.formula) : esc(c.name)}</div>
        <div class="gc-name">${esc(c.name)}</div></div>
      <div class="gc-stock">${stock}</div>
    </div>`;
  }).join("") || '<div class="hint">当前筛选下没有卡牌</div>';

  $("hand-row").querySelectorAll(".game-card").forEach(el => {
    el.onclick = (e) => {
      if (e.target.closest("[data-info]")) return;
      onCardClick(el.dataset.card);
    };
  });
  $("hand-row").querySelectorAll("[data-info]").forEach(el => {
    el.onclick = (e) => {
      e.stopPropagation();
      ui.detailCard = el.dataset.info;
      renderModal();
    };
  });
  renderSelection();
}

function onCardClick(cardId) {
  const c = (state.players.player.inventory || []).find(x => x.card_id === cardId);
  if (!c) return;
  if (["condition", "catalyst"].includes(c.card_type)) {
    const i = ui.conditionCardIds.indexOf(cardId);
    if (i >= 0) ui.conditionCardIds.splice(i, 1);
    else ui.conditionCardIds.push(cardId);
  } else if (c.card_type === "substance") {
    if (ui.substanceCardId === cardId) {
      ui.substanceCardId = null; ui.amountText = ""; ui.amountUnit = null;
    } else {
      ui.substanceCardId = cardId;
      ui.amountText = fmt(c.available_amount);
      ui.amountUnit = c.amount_unit;
      const { step, maxSteps } = sliderBounds(c);
      ui.amountSteps = stepsFromCanonical(c, canonicalFromText(c, ui.amountText, ui.amountUnit), maxSteps, step);
    }
  } else if (c.card_type === "operation") {
    if (ui.operationCardId === cardId) {
      ui.operationCardId = null; ui.operationParams = {};
    } else {
      ui.operationCardId = cardId;
      ui.reintroduceIndex = null;
      ui.operationParams = defaultParams(c.operation);
    }
  }
  render();
}

function renderSelection() {
  const inv = state.players.player.inventory || [];
  const byId = Object.fromEntries(inv.map(c => [c.card_id, c]));
  const sub = ui.substanceCardId ? byId[ui.substanceCardId] : null;
  const op = ui.operationCardId ? byId[ui.operationCardId] : null;
  const parts = [];
  let html = "";
  if (sub) {
    const units = sub.phase === "s" ? ["g", "mol"] : sub.phase === "aq" ? ["mL", "L"] : ["mol"];
    const unitSel = units.map(u => `<option value="${u}"${ui.amountUnit === u ? " selected" : ""}>${u}</option>`).join("");
    const { step, maxSteps } = sliderBounds(sub);
    ui.amountSteps = Math.min(maxSteps, Math.max(0, ui.amountSteps || 0));
    html += `<div class="sel-row"><span class="sel-title">${esc(sub.name)}</span>
      <span>剩余库存 <b>${fmt(sub.available_amount)} ${sub.amount_unit}</b></span>
      <label>本次投入 <input type="text" inputmode="decimal" id="amount-input" value="${esc(ui.amountText)}" placeholder="输入数量"></label>
      <label>单位 <select id="unit-select">${unitSel}</select></label>
      <label class="sel-slider">滑块 <input type="range" id="amount-slider" min="0" max="${maxSteps}" step="1" value="${ui.amountSteps}"${maxSteps === 0 ? " disabled" : ""}></label>
      <span class="sel-current" id="amount-current"></span>
      <span class="sel-preview" id="amount-preview"></span>
      <span class="sel-error" id="amount-error"></span>
      <span class="hint">最小刻度 ${fmt(step, 6)} ${sub.amount_unit}</span></div>`;
    parts.push(`${sub.name} ${ui.amountText || "?"} ${ui.amountUnit}`);
  }
  if (op) {
    const p = ui.operationParams;
    html += `<div class="sel-row"><span class="sel-title">${esc(op.name)}</span><span>库存 ${fmt(op.available_amount)} 张</span>`;
    if (op.operation === "filter") {
      html += `<label>分离对象 <select id="op-targets">
        <option value="all"${p.targets === "all" ? " selected" : ""}>全部固体</option>
        <option value="precipitates"${p.targets === "precipitates" ? " selected" : ""}>仅沉淀</option>
      </select></label><label>去向 <select id="op-destination">
        <option value="store"${p.destination === "store" ? " selected" : ""}>A · 暂存区</option>
        <option value="discard"${p.destination === "discard" ? " selected" : ""}>B · 丢弃</option>
      </select></label>`;
    } else if (["dilute", "evaporate", "distill"].includes(op.operation)) {
      html += `<label>水量 <input type="number" id="op-volume" min="1" max="1000" value="${p.volume_ml ?? 50}"></label><span>mL</span>`;
    } else if (op.operation === "decant") {
      html += `<label>上清液比例 <input type="number" id="op-fraction" min="0.05" max="0.9" step="0.05" value="${p.fraction ?? 0.5}"></label>`;
    } else if (op.operation === "crystallize") {
      html += `<label>目标盐 <select id="op-salt">
        <option value="all">全部支持盐</option>
        <option value="NaCl"${p.salt === "NaCl" ? " selected" : ""}>NaCl</option>
        <option value="NaHCO3"${p.salt === "NaHCO3" ? " selected" : ""}>NaHCO₃</option>
        <option value="KNO3"${p.salt === "KNO3" ? " selected" : ""}>KNO₃</option>
      </select></label>`;
    }
    html += "</div>";
    parts.push(`操作：${op.name}`);
  }
  if (ui.reintroduceIndex !== null) {
    html += `<div class="sel-row"><span class="sel-title">重新投入暂存物 #${ui.reintroduceIndex + 1}</span>
      <span>（消耗操作名额，不使用物质卡）</span></div>`;
    parts.push("重新投入暂存物");
  }
  if (ui.conditionCardIds.length) {
    html += `<div class="sel-row">${ui.conditionCardIds.map(id =>
      `<span class="condition-chip-selected">${esc(byId[id]?.name || id)}<button class="btn small" data-remove-cond="${id}">×</button></span>`
    ).join("")}</div>`;
    parts.push(`条件：${ui.conditionCardIds.map(id => byId[id]?.name).join("、")}`);
  }
  if (!html) html = '<div class="hint">未选择卡牌：本轮不出牌。每回合开始时双方已自动各摸 1 张牌。</div>';
  $("selection-panel").innerHTML = html;

  if (sub) {
    const { step, maxSteps } = sliderBounds(sub);
    $("amount-input").oninput = e => {
      ui.amountText = e.target.value;
      const canonical = canonicalFromText(sub, ui.amountText, ui.amountUnit);
      const ratio = canonical / step;
      if (Number.isFinite(canonical) && canonical > 0
          && canonical <= sub.available_amount + 1e-6
          && Math.abs(ratio - Math.round(ratio)) <= 1e-5) {
        ui.amountSteps = stepsFromCanonical(sub, canonical, maxSteps, step);
        $("amount-slider").value = String(ui.amountSteps);
      }
      renderSelectionPreview();
    };
    $("amount-slider").oninput = e => {
      const steps = Math.min(maxSteps, Math.max(0, Number(e.target.value) || 0));
      ui.amountSteps = steps;
      ui.amountText = formatCanonicalInUnit(sub, steps * step, ui.amountUnit);
      $("amount-input").value = ui.amountText;
      renderSelectionPreview();
    };
    $("unit-select").onchange = e => {
      const prev = ui.amountUnit, next = e.target.value;
      const canonical = canonicalFromText(sub, ui.amountText, prev);
      if (Number.isFinite(canonical) && canonical > 0) {
        ui.amountText = formatCanonicalInUnit(sub, canonical, next);
        const ratio = canonical / step;
        if (canonical <= sub.available_amount + 1e-6
            && Math.abs(ratio - Math.round(ratio)) <= 1e-5) {
          ui.amountSteps = stepsFromCanonical(sub, canonical, maxSteps, step);
        }
      }
      ui.amountUnit = next;
      renderSelection();
    };
    renderSelectionPreview();
  }
  const bind = (id, key, parse = v => v) => {
    const el = $(id); if (el) el.onchange = () => { ui.operationParams[key] = parse(el.value); };
  };
  bind("op-targets", "targets");
  bind("op-destination", "destination");
  bind("op-volume", "volume_ml", v => parseFloat(v));
  bind("op-fraction", "fraction", v => parseFloat(v));
  bind("op-salt", "salt");
  $("selection-panel").querySelectorAll("[data-remove-cond]").forEach(btn => {
    btn.onclick = () => {
      ui.conditionCardIds = ui.conditionCardIds.filter(id => id !== btn.dataset.removeCond);
      render();
    };
  });
}

function renderSelectionPreview() {
  const preview = previewAmount();
  const err = $("amount-error");
  const ok = $("amount-preview");
  const cur = $("amount-current");
  if (err) err.textContent = preview.error || "";
  if (ok) ok.textContent = preview.text;
  const c = (state.players.player.inventory || []).find(x => x.card_id === ui.substanceCardId);
  if (cur) {
    cur.textContent = c && Number.isFinite(preview.canonical)
      ? `当前投入 ${fmt(preview.canonical)} ${c.amount_unit}`
      : "当前投入 —";
  }
}

function cardHelpInfo(c) {
  const data = (typeof window !== "undefined" && window.BEAKER_DATA) || {};
  const rawCards = (data.cards && data.cards.cards) || [];
  const rawRx = (data.reactions && data.reactions.reactions) || [];
  const raw = rawCards.find(x => x.id === c.card_id) || {};
  let coreSp = null;
  try { coreSp = (window.BeakerCore && window.BeakerCore.parseSpecies) || null; } catch (e) {}

  const yields = (raw.yields || []).map(y => {
    let name = y.species;
    try { name = coreSp ? coreSp(y.species).display : y.species; } catch (e) {}
    const coef = Number(y.coefficient || 1);
    return (coef > 1 ? coef + " " : "") + name;
  });

  // 相关反应：卡牌投入后提供的物种 / 自身物种作为反应物出现
  const speciesSet = new Set();
  if (raw.substance_id) {
    try {
      const selfParsed = coreSp ? coreSp(raw.substance_id) : null;
      if (selfParsed && selfParsed.key) speciesSet.add(selfParsed.key);
    } catch (e) { speciesSet.add(raw.substance_id); }
  }
  (raw.yields || []).forEach(y => speciesSet.add(y.species));

  const related = [];
  if (speciesSet.size) {
    for (const r of rawRx) {
      const hit = (r.reactants || []).some(e => speciesSet.has(e.species));
      if (!hit) continue;
      let eq = r.equation;
      try {
        const g = window.BeakerCore.LocalServer._game;
        const found = g && g.reactions ? g.reactions.find(x => x.id === r.id) : null;
        if (found) eq = found.display_equation();
      } catch (e) {}
      related.push({ eq, req: reactionReqText(r), desc: r.description || "" });
    }
  }
  return { yields, related, type: raw.phase, solidNote: c.card_type === "substance" && raw.dissolution_behavior === "insoluble" };
}

function renderModal() {
  const backdrop = $("card-detail-modal");
  if (!ui.detailCard) { backdrop.classList.add("hidden"); return; }
  const c = (state.players.player.inventory || []).find(x => x.card_id === ui.detailCard);
  if (!c) { ui.detailCard = null; backdrop.classList.add("hidden"); return; }
  const color = cardColor(c);
  $("card-detail-content").style.setProperty("--card-color", color);
  const info = cardHelpInfo(c);
  const typeName = ({ substance: "物质卡", operation: "操作卡", condition: "条件卡", catalyst: "催化剂" })[c.card_type] || c.card_type;
  const meta = [];
  meta.push(`类型：${typeName}`);
  meta.push(`可用库存：${fmt(c.available_amount)} ${c.amount_unit}`);
  if (c.card_type === "substance") {
    meta.push(`最小刻度：${c.minimum_increment} ${c.amount_unit}`);
    if (c.concentration) meta.push(`浓度：${c.concentration} mol/L`);
    meta.push(`状态：${({ aq: "溶液", s: "固体", g: "气体" })[c.phase] || c.phase}`);
  }
  const riskText = ({ normal: "普通", warning: "注意（可能触发副作用）", high_risk: "高风险（触发后下轮禁用操作卡）", forbidden: "禁止（不可使用）" })[c.risk_level || "normal"];

  let extraHtml = "";
  if (c.card_type === "substance") {
    if (info.yields.length) extraHtml += `<div class="detail-sec"><h4>投入后提供</h4><div class="yield-chips">${info.yields.map(y => `<span class="yield-chip">${esc(y).replace(/([A-Za-z)])(\d+)/g, "$1<sub>$2</sub>")}</span>`).join("")}</div></div>`;
    if (info.related.length) {
      const shown = info.related.slice(0, 6).map(r =>
        `<div class="rel-rx"><div class="rel-eq">${fmtChem(r.eq)}</div>${r.req.extra ? `<div class="rel-req">${esc(r.req.extra)}${r.req.risk ? " " + esc(r.req.risk) : ""}</div>` : (r.req.risk ? `<div class="rel-req">${esc(r.req.risk)}</div>` : "")}</div>`
      ).join("");
      const more = info.related.length > 6 ? `<div class="rel-more">共 ${info.related.length} 条相关反应，上面列出前 6 条</div>` : "";
      extraHtml += `<div class="detail-sec"><h4>这张牌能参与的反应（${info.related.length}）</h4><div class="rel-list">${shown}</div>${more}</div>`;
    } else {
      extraHtml += `<div class="detail-sec hint">这张牌不直接参与内置反应，主要提供基础离子或做惰性陪衬。</div>`;
    }
    if (info.solidNote) extraHtml += `<div class="detail-note">💡 难溶固体：只以固体形式存在，不会解离成离子；过滤可以把它从烧杯里拿走。</div>`;
  } else {
    const guide = ({
      filter: "把烧杯里的固体（沉淀或未溶固体）捞出来。去向选「A 暂存区」后，可以在下方「暂存区」点「重新投入」倒回烧杯；选「B 丢弃」就彻底清走，用来甩掉多余沉淀。",
      dilute: "往烧杯里加纯水，降低离子浓度（物质总量不变），常用来躲开浓度要求或配合任务。",
      evaporate: "加热蒸发掉一部分水，浓缩溶液、提高离子浓度；自带过程加热。",
      distill: "蒸发后冷凝回收纯水，把水和溶质分离（仅支持纯水体系）。",
      crystallize: "把溶液里的可溶盐析成固体晶体，用来收集特定产物。",
      decant: "把上层清液倒出一部分，固体留在杯里。"
    })[c.operation] || (c.card_type === "operation"
      ? "本轮选择一个操作执行，与物质卡互不冲突。"
      : (c.condition_name === "heated" || c.condition_name === "cooled")
        ? "作为附加条件与其他牌一起打出，本身不改变溶液成分；加热 / 冷却让烧杯 +20 / −20 °C，效果独立持续 3 轮、可叠加抵消。"
        : "作为附加条件与其他牌一起打出，本身不改变溶液成分；设定对应环境（光照 / 通电 / 氧化环境 / MnO₂ 催化），持续 2 次结算，不占用物质与操作名额。");
    extraHtml += `<div class="detail-sec"><h4>怎么用</h4><p class="detail-guide">${esc(guide)}</p></div>`;
  }

  $("card-detail-content").innerHTML = `
    <div class="detail-top"><button class="btn small modal-close" id="modal-close-btn">关闭</button></div>
    <h3>${c.card_type === "substance" ? fmtChem(c.formula) + " · " + esc(c.name) : esc(c.name)}</h3>
    <p class="detail-desc">${esc(c.description)}</p>
    <div class="meta">${meta.map(x => esc(x)).join(" · ")}<br>风险：${esc(riskText)}</div>
    ${extraHtml}`;
  $("modal-close-btn").onclick = () => { ui.detailCard = null; renderModal(); };
  backdrop.classList.remove("hidden");
}

function render() {
  if (!state) return;
  sanitizeSelection();
  renderHeader();
  renderOpponent();
  renderCenter();
  renderBeakerContents();
  renderDrawer();
  renderPlayer();
  renderModal();
}

async function init() {
  try {
    catalog = await api("/api/catalog");
    $("task-select").innerHTML = catalog.tasks.map(t => `<option value="${t.task_id}">${t.task_id} · ${t.name}</option>`).join("");
    state = await api("/api/state");
    render();
  } catch (e) { showError(e.message); }
}

$("hand-filters").onclick = e => {
  const btn = e.target.closest("button[data-filter]");
  if (!btn) return;
  ui.filter = btn.dataset.filter;
  $("hand-filters").querySelectorAll("button").forEach(b => b.classList.toggle("active", b === btn));
  renderPlayer();
};

$("drawer-tabs").onclick = e => {
  const btn = e.target.closest("button[data-tab]");
  if (!btn) return;
  ui.drawerTab = ui.drawerTab === btn.dataset.tab ? null : btn.dataset.tab;
  renderDrawer();
};

$("card-detail-modal").onclick = e => {
  if (e.target === $("card-detail-modal")) { ui.detailCard = null; renderModal(); }
};

function showAutoDrawToast() {
  const draw = state.players?.player?.last_draw;
  if (draw) showToast(`本轮自动获得：${draw.message}（第 ${draw.round ?? state.round} 轮）`);
}

$("submit-btn").onclick = async () => {
  showError("");
  if (ui.substanceCardId) {
    const check = previewAmount();
    if (check.error) { showError(check.error); return; }
  }
  const payload = {
    substance_card_id: ui.substanceCardId,
    substance_amount: ui.substanceCardId ? Number(ui.amountText) : null,
    substance_unit: ui.substanceCardId ? ui.amountUnit : null,
    operation_card_id: ui.operationCardId,
    operation_type: ui.reintroduceIndex !== null ? "reintroduce" : null,
    operation_params: ui.reintroduceIndex !== null ? { storage_index: ui.reintroduceIndex } : ui.operationParams,
    condition_card_ids: ui.conditionCardIds
  };
  try {
    state = await api("/api/submit", { method: "POST", body: JSON.stringify(payload) });
    clearSelection();
    render();
    showAutoDrawToast();
  } catch (e) { showError(e.message); }
};

$("new-game-btn").onclick = async () => {
  showError("");
  try {
    state = await api("/api/new", {
      method: "POST",
      body: JSON.stringify({
        task_id: $("task-select").value,
        human_role: $("role-select").value,
        seed: $("seed-input").value
      })
    });
    clearSelection();
    ui.drawerTab = null;
    aiClose();
    render();
    showAutoDrawToast();
  } catch (e) { showError(e.message); }
};

/* ==================== AI 教练（大模型，配置见 ai.js） ==================== */
const aiUi = { open: false, kind: "now", busy: false, ctrl: null, seq: 0, text: "", status: "", error: "", warn: false, cache: new Map() };

function aiReady() { return typeof BeakerAI !== "undefined" && BeakerAI.available(); }

function aiDefaultKind() {
  return state && state.winner !== null && state.winner !== undefined ? "review" : "now";
}

function aiKey(kind) {
  if (!state) return "";
  const prog = state.task && state.task.progress ? state.task.progress.state + ":" + (state.task.progress.hold_progress || 0) : "";
  return [state.seed, state.task && state.task.task_id, state.human_role, state.round_no, state.winner == null ? "-" : state.winner, prog, kind].join("|");
}

function aiPaint() {
  const modal = $("ai-modal");
  if (!modal) return;
  modal.classList.toggle("hidden", !aiUi.open);
  if (!aiUi.open) return;
  $("ai-status").textContent = aiUi.status || "";
  $("ai-status").classList.toggle("err", !!aiUi.error);
  $("ai-status").classList.toggle("warn", !!aiUi.warn);
  const body = $("ai-body");
  body.classList.toggle("ai-error", !!aiUi.error);
  body.textContent = aiUi.error || aiUi.text || "";
  $("ai-again-btn").disabled = aiUi.busy;
  $("ai-quick").querySelectorAll("button[data-q]").forEach(b => b.classList.toggle("active", b.dataset.q === aiUi.kind));
}

function aiFallback() {
  try { return typeof BeakerAI !== "undefined" && BeakerAI.localAdvice ? BeakerAI.localAdvice(state, aiUi.kind) : ""; }
  catch (e) { return ""; }
}

async function aiAsk(kind, force) {
  if (!state) return;
  aiUi.kind = kind || aiDefaultKind();
  if (!aiReady()) {
    if (aiUi.ctrl) { try { aiUi.ctrl.abort(); } catch (e) {} aiUi.ctrl = null; }
    aiUi.seq++;
    aiUi.busy = false; aiUi.error = ""; aiUi.warn = true;
    aiUi.text = aiFallback() || "AI 教练未配置大模型，暂时没有本地建议。";
    aiUi.status = "未配置大模型 · 已用本地兜底";
    aiPaint(); return;
  }
  if (aiUi.kind === "last" && !state.last_round) {
    if (aiUi.ctrl) { try { aiUi.ctrl.abort(); } catch (e) {} aiUi.ctrl = null; }
    aiUi.seq++;
    aiUi.busy = false; aiUi.error = ""; aiUi.warn = false; aiUi.status = "";
    aiUi.text = "现在是第 1 回合，还没有上一轮结算。先出牌吧，结算完再来问我。";
    aiPaint(); return;
  }
  const key = aiKey(aiUi.kind);
  if (!force && aiUi.cache.has(key)) {
    if (aiUi.ctrl) { try { aiUi.ctrl.abort(); } catch (e) {} aiUi.ctrl = null; }
    aiUi.seq++;
    aiUi.busy = false; aiUi.error = ""; aiUi.warn = false; aiUi.status = "已生成（相同局面沿用上一次回答）";
    aiUi.text = aiUi.cache.get(key);
    aiPaint(); return;
  }
  if (aiUi.ctrl) { try { aiUi.ctrl.abort(); } catch (e) {} }
  aiUi.ctrl = new AbortController();
  const seq = ++aiUi.seq;
  aiUi.busy = true; aiUi.error = ""; aiUi.warn = false; aiUi.text = ""; aiUi.status = "烧杯博士正在看牌…";
  aiPaint();
  const t0 = performance.now();
  try {
    const msgs = BeakerAI.buildMessages(state, aiUi.kind);
    const text = await BeakerAI.chat(msgs, {
      signal: aiUi.ctrl.signal,
      timeoutMs: 60000,
      onPiece: t => { if (seq === aiUi.seq) { aiUi.text = t; aiPaint(); } }
    });
    if (seq !== aiUi.seq) return;
    if (!text) throw new Error("模型没有返回内容");
    aiUi.text = text;
    aiUi.cache.set(key, text);
    aiUi.busy = false;
    aiUi.warn = false;
    aiUi.status = "已生成 · " + ((performance.now() - t0) / 1000).toFixed(1) + " 秒";
    aiPaint();
  } catch (e) {
    if (seq !== aiUi.seq) return;
    // 调用大模型失败绝不影响游戏本身：降级为本地规则引擎兜底建议
    aiUi.busy = false;
    aiUi.error = "";
    aiUi.warn = true;
    const msg = e && e.message ? e.message : String(e);
    const fb = aiFallback();
    aiUi.text = fb || ("AI 教练暂时连不上（" + msg + "）。可以点「再生成一次」重试。");
    aiUi.status = "AI 暂不可用（" + msg + "）· 已切换本地兜底；点「再生成一次」可重试";
    aiPaint();
  }
}

function aiOpen() {
  if (!state) return;
  aiUi.open = true;
  aiPaint();
  aiAsk(aiDefaultKind(), false);
}

function aiClose() {
  aiUi.open = false;
  aiUi.seq++;
  if (aiUi.ctrl) { try { aiUi.ctrl.abort(); } catch (e) {} aiUi.ctrl = null; }
  aiUi.busy = false;
  aiPaint();
}

$("ai-coach-btn").onclick = aiOpen;
$("ai-close-btn").onclick = aiClose;
$("ai-again-btn").onclick = () => aiAsk(aiUi.kind, true);
$("ai-quick").onclick = e => {
  const btn = e.target.closest("button[data-q]");
  if (!btn) return;
  aiAsk(btn.dataset.q, false);
};
$("ai-modal").onclick = e => { if (e.target === $("ai-modal")) aiClose(); };
document.addEventListener("keydown", e => { if (e.key === "Escape" && aiUi.open) aiClose(); });

function helpOpen(on) {
  const m = $("help-modal");
  if (m) m.classList.toggle("hidden", !on);
}
$("help-btn").onclick = () => helpOpen(true);
$("help-close-btn").onclick = () => helpOpen(false);
$("help-modal").onclick = e => { if (e.target === $("help-modal")) helpOpen(false); };
document.addEventListener("keydown", e => { if (e.key === "Escape") helpOpen(false); });

init();

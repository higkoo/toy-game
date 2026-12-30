"use strict";
/* 烧杯计划 · AI 教练
   大模型配置沿用 16 型人格测试（persona-squad）里的 DX 配置：
   endpoint / model / token 同样以 base64 存放，与该项目写法一致。 */
const AI_DX = (function () {
  const u = function (b) { try { return atob(b); } catch (e) { return ""; } };
  return {
    ep: u("aHR0cHM6Ly9hcGkuYWduZXMtYWkuY24vdjEvY2hhdC9jb21wbGV0aW9ucw=="),
    md: u("YWduZXMtMy4wLWZsYXNo"),
    tk: u("c2staTY3ejhra0FaT3Vob3JSZEhaV0Q3ZVNhTEJ4SEFjTDN2N0VkVGRuWHRicGpEWW5W")
  };
})();

const BeakerAI = (function () {
  const SYSTEM = [
    "你是《烧杯计划》化学卡牌对决的私人教练「烧杯博士」，帮玩家看懂局面、给出下一手的具体走法。",
    "",
    "规则摘要（必须遵守）：",
    "- 每回合玩家可以：最多 1 张物质卡（溶液默认 1 mol/L，可以只投一部分，如 10 mL；固体按 g 或 mol 投）、最多 1 张操作卡（过滤 / 稀释 / 蒸发 / 结晶 / 蒸馏 / 倾析）、任意张条件或催化卡（加热 / 冷却 / 光照 / 通电 / 氧化环境 / MnO₂ 催化），也可以空过。",
    "- 双方同时出牌、统一结算；每回合开始双方各自动摸 1 张牌。",
    "- 烧杯初始 100 mL 纯水、25 °C；液体上限 1 L（溢出按比例损失）；加热 / 冷却各 ±20 °C、持续 3 回合；温度范围 5–65 °C。",
    "- 任务达成后还要「维持 hold_rounds 个回合」（后续每回合结算时仍然满足才算赢）。20 回合内进攻方没完成，则防守方赢。",
    "- 结算顺序：投料 → 条件 → 操作 → 反应。反应只按游戏内置的反应规则判定（常见：生成沉淀 CaCO3、Cu(OH)2、AgCl、BaSO4、CaSO4；酸碱中和；碳酸盐遇酸放出 CO2；活泼金属遇酸放出 H2；CaCO3 遇酸会溶解并放出 CO2 等）。",
    "- 只用玩家手牌里真实存在的牌，不要编造牌名、数值或规则。",
    "",
    "回答要求：",
    "- 全中文、口语化，像教练在旁边说话；控制在 120 字以内、2–4 句话。",
    "- 如果问的是走法：第一句就给具体动作（牌名 + 投入量，例如「氯化钙溶液 10 mL」），后面一句说为什么 / 要防什么。",
    "- 不用 Markdown（不要 #、*、- 列表），不要复述题目，不要客套话，不要提自己是 AI 或模型。"
  ].join("\n");

  const COND_CN = { heated: "加热", cooled: "冷却", light: "光照", electrolysis: "通电", oxidizing: "氧化环境", catalyst_mno2: "MnO₂ 催化" };

  function available() { return !!(AI_DX.ep && AI_DX.md && AI_DX.tk); }

  function num(x, d) {
    const v = Number(x);
    if (!isFinite(v)) return String(x);
    d = d === undefined ? 4 : d;
    return String(+v.toFixed(d));
  }

  function pile(arr) {
    const list = (arr || []).map(x => ((x.display || x.species || "") + " " + num(x.amount) + " mol"));
    return list.length ? list.join("、") : "无";
  }

  function beakerLine(b) {
    const bits = [];
    bits.push("液体 " + num(b.liquid_volume_L, 3) + " L");
    bits.push("温度 " + num(b.temperature_C, 1) + " °C");
    bits.push("pH " + (b.pH == null ? "未知" : b.pH));
    bits.push("溶解离子：" + pile(b.dissolved_species));
    bits.push("沉淀：" + pile(b.precipitates));
    bits.push("未反应固体：" + pile(b.unreacted_solids));
    bits.push("气体：" + pile(b.gases));
    const conds = Object.keys(b.environmental_conditions || {});
    if (conds.length) bits.push("环境条件：" + conds.map(k => COND_CN[k] || k).join("、"));
    if ((b.overflow_log || []).length) bits.push("曾发生溢出");
    return bits.join("；");
  }

  function handLines(inv) {
    return (inv || []).map(c => {
      let s = "- " + c.name + "（" + num(c.available_amount) + " " + c.amount_unit;
      if (c.card_type === "substance") {
        if (c.concentration) s += "，浓度 " + c.concentration + " mol/L";
        if (c.description) s += "，" + c.description;
      } else if (c.description) {
        s += "，" + c.description;
      }
      return s + "）";
    }).join("\n");
  }

  function lastRoundLines(state) {
    const lr = state.last_round;
    if (!lr) return "这是本局第一轮，还没有上一轮结算。";
    const out = [];
    out.push("玩家出了：" + ((lr.actions && lr.actions.player && lr.actions.player.summary) || "不出牌")
      + "；机器人出了：" + ((lr.actions && lr.actions.bot && lr.actions.bot.summary) || "不出牌"));
    (lr.substance_results || []).forEach(s => out.push(s));
    (lr.operation_results || []).forEach(s => out.push(s));
    const applied = (lr.reactions && lr.reactions.applied) || [];
    if (applied.length) {
      const sum = {};
      applied.forEach(a => { sum[a.equation] = (sum[a.equation] || 0) + (a.extent || 0); });
      out.push("发生的反应：" + Object.keys(sum).map(eq => eq + "（合计 " + num(sum[eq]) + " mol）").join("；"));
    } else {
      out.push("没有发生反应。");
    }
    if (lr.task_status && lr.task_status.reasons && lr.task_status.reasons.length) {
      out.push("任务判定：" + lr.task_status.reasons.join("；"));
    }
    const rf = (lr.reactions && lr.reactions.risk_flags) || [];
    if (rf.length) out.push("风险提示：" + rf.map(f => (f.risk_level || "") + " / " + (f.penalty || f.reason || "")).join("；"));
    return out.join("\n");
  }

  function contextText(state) {
    const t = state.task || {};
    const prog = t.progress || {};
    const me = (state.players && state.players.player) || {};
    const inv = me.inventory || [];
    const lines = [];
    lines.push("【当前局面】");
    lines.push("回合：第 " + state.round + " / " + state.max_rounds + " 回合");
    lines.push("我的身份：" + (me.role || (state.human_role === "attacker" ? "进攻方" : "防守方"))
      + (state.human_role === "attacker" ? "（要在 20 回合内完成任务）" : "（要阻止机器人完成任务）"));
    lines.push("任务：" + (t.task_id || "") + " " + (t.name || "") + " —— " + (t.description || ""));
    const st = { pending: "未达成", achieved: "已达成，等维持", won: "已达成并维持完成" }[prog.state] || prog.state || "";
    lines.push("任务进度：" + st + "（维持 " + (prog.hold_progress || 0) + "/" + (t.hold_rounds || 1) + "）");
    lines.push("烧杯：" + beakerLine(state.beaker || {}));
    lines.push("我的状态：" + (me.no_operation_active || me.no_operation_next_round ? "本轮无法使用操作卡" : "正常（可以使用操作卡）"));
    lines.push("我的手牌（" + inv.length + " 张）：");
    lines.push(handLines(inv));
    if (me.last_action_summary) lines.push("我上轮行动：" + me.last_action_summary);
    lines.push("上轮结算：");
    lines.push(lastRoundLines(state));
    if (state.winner !== null && state.winner !== undefined) {
      lines.push("对局结果：" + (state.winner === "player" ? "玩家获胜" : "机器人获胜") + " —— " + (state.win_reason || ""));
    }
    return lines.join("\n");
  }

  const QUESTIONS = {
    now: "这一轮我该怎么出牌？请给出具体牌名和投入量，并说清楚为什么。",
    plan: "这局整体该怎么打？给我 2–3 步思路，并提醒我要防机器人什么。",
    last: "上一轮结算到底发生了什么？用大白话解释一下。",
    review: "这局结束了。请帮我复盘：赢/输的关键在哪、我哪步做得好、哪步亏了、下次怎么打。"
  };

  function buildMessages(state, kind) {
    const q = QUESTIONS[kind] || QUESTIONS.now;
    return [
      { role: "system", content: SYSTEM },
      { role: "user", content: contextText(state) + "\n\n【我的问题】" + q }
    ];
  }

  function clean(text) {
    return String(text || "").replace(/\r/g, "").replace(/^```\w*\n?/, "").replace(/```$/g, "").trim();
  }

  async function chat(messages, opts) {
    opts = opts || {};
    if (!available()) throw new Error("大模型配置缺失");
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(function () { timedOut = true; ctrl.abort(); }, opts.timeoutMs || 60000);
    let onAbort = null;
    if (opts.signal) {
      if (opts.signal.aborted) { clearTimeout(timer); throw new DOMException("aborted", "AbortError"); }
      onAbort = function () { ctrl.abort(); };
      opts.signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      const res = await fetch(AI_DX.ep, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + AI_DX.tk },
        signal: ctrl.signal,
        body: JSON.stringify({
          model: AI_DX.md,
          messages: messages,
          temperature: opts.temperature === undefined ? 0.7 : opts.temperature,
          max_tokens: opts.max_tokens || 480,
          stream: true
        })
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      if (!res.body) throw new Error("浏览器不支持流式响应");
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let full = "";
      while (true) {
        const seg = await reader.read();
        if (seg.done) break;
        buf += dec.decode(seg.value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i].trim();
          if (line.indexOf("data:") !== 0) continue;
          const d = line.slice(5).trim();
          if (!d || d === "[DONE]") continue;
          try {
            const j = JSON.parse(d);
            const piece = j.choices && j.choices[0] && j.choices[0].delta ? (j.choices[0].delta.content || "") : "";
            if (piece) { full += piece; if (opts.onPiece) opts.onPiece(clean(full)); }
          } catch (e) {}
        }
      }
      return clean(full);
    } catch (err) {
      if (timedOut) throw new Error("请求超时");
      throw err;
    } finally {
      clearTimeout(timer);
      if (opts.signal && onAbort) opts.signal.removeEventListener("abort", onAbort);
    }
  }

  /* ==================== 本地兜底（不联网，纯规则引擎） ==================== */
  function localActionText(state, action) {
    const inv = (state.players && state.players.player && state.players.player.inventory) || [];
    const byId = {};
    inv.forEach(c => { byId[c.card_id] = c; });
    const parts = [];
    if (action.substance_card_id) {
      const c = byId[action.substance_card_id];
      parts.push("投「" + (c ? c.name : action.substance_card_id) + "」" + num(action.substance_amount) + " " + (action.substance_unit || ""));
    }
    if (action.operation_card_id) {
      const c = byId[action.operation_card_id];
      parts.push("用「" + (c ? c.name : action.operation_card_id) + "」");
    } else if (action.operation_type === "reintroduce") {
      parts.push("重新投入暂存物");
    }
    (action.condition_card_ids || []).forEach(id => {
      const c = byId[id];
      parts.push("带上「" + (c ? c.name : id) + "」");
    });
    if (!parts.length) return "这一轮空过（什么都不出）";
    return parts.join("，");
  }

  function localAdvice(state, kind) {
    if (!state) return "";
    const head = "【本地兜底】大模型暂时连不上，下面由本地规则引擎算出，不影响你出牌：";
    if (kind === "last") {
      return head + "\n上一轮记录：\n" + lastRoundLines(state);
    }
    if (kind === "review" || (state.winner !== null && state.winner !== undefined)) {
      const won = state.winner === "player";
      const t = state.task || {};
      const lines = [head];
      lines.push("对局结果：" + (won ? "你赢了" : "你输了") + " —— " + (state.win_reason || ""));
      lines.push("任务：" + (t.task_id || "") + " " + (t.name || "") + " —— " + (t.description || ""));
      lines.push("上一轮记录：");
      lines.push(lastRoundLines(state));
      return lines.join("\n");
    }
    const t = state.task || {};
    const lines = [head];
    lines.push("任务：" + (t.task_id || "") + " " + (t.name || "") + " —— " + (t.description || ""));
    try {
      const core = (typeof window !== "undefined") ? window.BeakerCore : null;
      const game = core && core.LocalServer && core.LocalServer._game;
      if (core && game && game.winner === null && (state.winner === null || state.winner === undefined)) {
        const bot = new core.Bot("normal", 1);
        const act = bot.choose_action(game, "player");
        let detail = "";
        try {
          const sim = game.simulated_game({ player: act, bot: core.Action.empty() });
          const role = state.attacker_id === "player" ? "进攻方" : "防守方";
          detail = bot._decision_details(game, sim[0], sim[1], "player", role);
        } catch (e) {}
        lines.push("本地规则引擎建议这一手：" + localActionText(state, act) + "。");
        if (detail) lines.push("预计效果：" + detail + "（只模拟你单方出牌，实际以结算为准）");
      } else {
        lines.push("先看任务目标：凑够任务要的物质并保持住就赢。");
      }
    } catch (e) {
      lines.push("本地建议暂时算不出来（" + (e && e.message ? e.message : e) + "），先看任务目标和烧杯里现有的离子。");
    }
    return lines.join("\n");
  }

  return { available, buildMessages, chat, QUESTIONS, contextText, localAdvice };
})();

if (typeof window !== "undefined") window.BeakerAI = BeakerAI;
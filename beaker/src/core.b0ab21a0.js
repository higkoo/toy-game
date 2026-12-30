'use strict';
/* 烧杯计划 Beaker Project v0.1.3 —— 纯前端 JS 核心
   由 Python 原版 src/core/*.py 逐模块移植，供 B 站 Toy 静态托管使用。
   随机数为与 Python random.Random 逐位一致的 MT19937，固定 seed 可复现整局。 */
(function () {
  const G = (typeof window !== 'undefined') ? window : globalThis;
  const BEAKER_DATA = G.BEAKER_DATA;
  if (!BEAKER_DATA) throw new Error('缺少 BEAKER_DATA（data.js 需先于 core.js 加载）');

  const EPS = 1e-10;
  const MAX_LIQUID_VOLUME_L = 1.0;
  const ML_PER_L = 1000.0;
  const WATER_MOL_PER_L = 55.508;

  // ====================== 异常类（名称与原版 Python 一致） ======================
  class ValueError extends Error { constructor(m) { super(m); this.name = 'ValueError'; } }
  class SpeciesParseError extends ValueError { constructor(m) { super(m); this.name = 'SpeciesParseError'; } }
  class ConservationError extends Error { constructor(m) { super(m); this.name = 'ConservationError'; } }
  class OperationError extends ValueError { constructor(m) { super(m); this.name = 'OperationError'; } }
  class InventoryError extends ValueError { constructor(m) { super(m); this.name = 'InventoryError'; } }
  class GameActionError extends ValueError { constructor(m) { super(m); this.name = 'GameActionError'; } }

  // ====================== Python 兼容数值格式化 ======================
  // 标记「Python 里是 float 而非 int」的数值（用于 repr 输出一致，如 50.0 与 50）
  class PyFloat { constructor(v) { this.value = Number(v); } }

  function floatParts(x) {
    if (x === 0) return { sign: Object.is(x, -0) ? -1 : 1, m: 0n, e: 0 };
    const dv = new DataView(new ArrayBuffer(8));
    dv.setFloat64(0, x);
    const hi = dv.getUint32(0), lo = dv.getUint32(4);
    const sign = (hi >>> 31) ? -1 : 1;
    const exp = (hi >>> 20) & 0x7ff;
    const mantHi = hi & 0xfffff;
    if (exp === 0x7ff) return { sign, m: 0n, e: 0, special: true };
    if (exp === 0) return { sign, m: (BigInt(mantHi) << 32n) | BigInt(lo), e: -1074 };
    return { sign, m: (1n << 52n) | (BigInt(mantHi) << 32n) | BigInt(lo), e: exp - 1023 - 52 };
  }
  // |x| 按 decimals 位小数舍入（round-half-even）后的 BigInt
  function scaledRoundAbs(v, decimals) {
    const { m, e } = floatParts(v);
    if (m === 0n) return 0n;
    let num = m, den = 1n;
    if (decimals >= 0) num *= 10n ** BigInt(decimals); else den *= 10n ** BigInt(-decimals);
    if (e >= 0) num <<= BigInt(e); else den <<= BigInt(-e);
    let q = num / den, r = num % den;
    const twice = r * 2n;
    if (twice > den || (twice === den && (q & 1n) === 1n)) q += 1n;
    return q;
  }
  function scaledRoundSigned(x, nd) {
    const neg = x < 0;
    const q = scaledRoundAbs(Math.abs(x), nd);
    return neg ? -q : q;
  }
  // Python round(x, nd) → number（半偶舍入）
  function pyRound(x, nd) {
    if (nd === undefined || nd === null) return Number(scaledRoundSigned(x, 0));
    const factor = Math.pow(10, nd);
    const q = scaledRoundSigned(x, nd);
    return Number(q) / factor;
  }
  // Python round(x) → int（半偶）
  function pyRoundInt(x) { return Number(scaledRoundSigned(x, 0)); }

  // Python f"{x:.{digits}f}"
  function pyFixed(x, digits) {
    if (typeof x === 'string') return x;
    if (Number.isNaN(x)) return 'nan';
    if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf';
    const neg = x < 0 || Object.is(x, -0);
    const q = scaledRoundAbs(Math.abs(x), digits);
    let s = q.toString();
    if (digits > 0) {
      s = s.padStart(digits + 1, '0');
      s = s.slice(0, s.length - digits) + '.' + s.slice(s.length - digits);
    }
    return (neg ? '-' : '') + s;
  }
  // Python format(x, 'g')（默认 6 位有效数字）
  function pyG(x, precision, plus) {
    if (precision === undefined || precision === null) precision = 6;
    if (Number.isNaN(x)) return 'nan';
    if (!Number.isFinite(x)) return x > 0 ? ((plus ? '+' : '') + 'inf') : '-inf';
    if (x === 0) return plus ? '+0' : '0';
    const neg = x < 0;
    const v = Math.abs(x);
    let k = Math.floor(Math.log10(v));
    for (let t = 0; t < 4; t++) {
      if (v >= Math.pow(10, k + 1)) k += 1;
      else if (v < Math.pow(10, k)) k -= 1;
      else break;
    }
    const dec = precision - 1 - k;
    let q = scaledRoundAbs(v, dec);
    let digits = q.toString();
    if (digits.length > precision) { k += 1; digits = digits.slice(0, precision); }
    else if (digits.length < precision) digits = digits.padStart(precision, '0');
    const sign = neg ? '-' : (plus ? '+' : '');
    if (k < -4 || k >= precision) {
      const frac = digits.slice(1).replace(/0+$/, '');
      const expStr = (k < 0 ? '-' : '+') + String(Math.abs(k)).padStart(2, '0');
      return sign + digits[0] + (frac ? '.' + frac : '') + 'e' + expStr;
    }
    let intPart, fracPart;
    if (k >= 0) { intPart = digits.slice(0, k + 1); fracPart = digits.slice(k + 1); }
    else { intPart = '0'; fracPart = '0'.repeat(-k - 1) + digits; }
    fracPart = fracPart.replace(/0+$/, '');
    return sign + intPart + (fracPart ? '.' + fracPart : '');
  }
  // Python f"{x:.{digits}e}"
  function pyE(x, digits) {
    if (digits === undefined || digits === null) digits = 2;
    if (x === 0) return '0.' + '0'.repeat(digits) + 'e+00';
    const neg = x < 0;
    const v = Math.abs(x);
    let k = Math.floor(Math.log10(v));
    for (let t = 0; t < 4; t++) {
      if (v >= Math.pow(10, k + 1)) k += 1;
      else if (v < Math.pow(10, k)) k -= 1;
      else break;
    }
    let q = scaledRoundAbs(v, digits - k);
    let s = q.toString();
    if (s.length > digits + 1) { k += 1; s = s.slice(0, digits + 1); }
    else s = s.padStart(digits + 1, '0');
    const mant = s[0] + (digits > 0 ? '.' + s.slice(1) : '');
    return (neg ? '-' : '') + mant + 'e' + (k < 0 ? '-' : '+') + String(Math.abs(k)).padStart(2, '0');
  }
  // Python float repr 风格
  function pyFloatRepr(x) {
    if (Number.isInteger(x) && Math.abs(x) < 1e16) return x.toFixed(1);
    let s = String(x);
    s = s.replace(/e([+-])(\d)$/, 'e$10$2');
    return s;
  }
  // Python 容器 repr（用于 operation_params 的 str() 输出）
  function pyRepr(v) {
    if (v instanceof PyFloat) return pyFloatRepr(v.value);
    if (v === null || v === undefined) return 'None';
    if (typeof v === 'string') return "'" + v + "'";
    if (typeof v === 'boolean') return v ? 'True' : 'False';
    if (typeof v === 'number') return Number.isInteger(v) ? String(v) : pyFloatRepr(v);
    if (Array.isArray(v)) return '[' + v.map(pyRepr).join(', ') + ']';
    if (typeof v === 'object') {
      return '{' + Object.keys(v).map(k => "'" + k + "': " + pyRepr(v[k])).join(', ') + '}';
    }
    return String(v);
  }
  function pyItemsSortedRepr(params) {
    const keys = Object.keys(params).sort();
    return '[' + keys.map(k => "('" + k + "', " + pyRepr(params[k]) + ")").join(', ') + ']';
  }

  // ====================== species.js ======================
  const ATOMIC_MASSES = {
    "H": 1.008, "He": 4.0026, "Li": 6.94, "Be": 9.0122, "B": 10.81,
    "C": 12.011, "N": 14.007, "O": 15.999, "F": 18.998, "Ne": 20.180,
    "Na": 22.990, "Mg": 24.305, "Al": 26.982, "Si": 28.085, "P": 30.974,
    "S": 32.06, "Cl": 35.45, "Ar": 39.948, "K": 39.098, "Ca": 40.078,
    "Sc": 44.956, "Ti": 47.867, "V": 50.942, "Cr": 51.996, "Mn": 54.938,
    "Fe": 55.845, "Co": 58.933, "Ni": 58.693, "Cu": 63.546, "Zn": 65.38,
    "Ga": 69.723, "Ge": 72.630, "As": 74.922, "Se": 78.971, "Br": 79.904,
    "Rb": 85.468, "Sr": 87.62, "Ag": 107.868, "Cd": 112.414, "Sn": 118.710,
    "I": 126.904, "Ba": 137.327, "Pt": 195.084, "Au": 196.967,
    "Hg": 200.592, "Pb": 207.2
  };
  const CHARGE_RE = /^(.*?)(?:\^|\s)?(\d*)([+-])$/;
  const ELEMENT_RE = /([A-Z][a-z]?)(\d*)/;
  const SUPERSCRIPT_MAP = { "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", "+": "⁺", "-": "⁻" };
  function toSuperscript(s) { return Array.from(s).map(ch => SUPERSCRIPT_MAP[ch] || ch).join(''); }

  class Species {
    constructor(formula, charge, elements) { this.formula = formula; this.charge = charge; this.elements = elements; }
    get key() {
      if (this.charge === 0) return this.formula;
      const magnitude = Math.abs(this.charge);
      const sign = this.charge > 0 ? '+' : '-';
      const num = magnitude > 1 ? String(magnitude) : '';
      return this.formula + '^' + num + sign;
    }
    get display() {
      if (this.charge === 0) return this.formula;
      const magnitude = Math.abs(this.charge);
      const sign = this.charge > 0 ? '+' : '-';
      const num = magnitude > 1 ? String(magnitude) : '';
      return this.formula + toSuperscript(num + sign);
    }
    get is_ion() { return this.charge !== 0; }
    get molar_mass() {
      let total = 0.0;
      for (const el of Object.keys(this.elements)) {
        if (!(el in ATOMIC_MASSES)) throw new SpeciesParseError('未知元素: ' + el);
        total += ATOMIC_MASSES[el] * this.elements[el];
      }
      return total;
    }
    get total_atoms() { return Object.values(this.elements).reduce((a, b) => a + b, 0); }
  }

  function parseFormulaCounts(formula) {
    function parseExpr(start, closing) {
      const counts = {};
      let i = start;
      while (i < formula.length && (closing === null || formula[i] !== closing)) {
        const ch = formula[i];
        if (ch === '(' || ch === '[') {
          const closeCh = ch === '(' ? ')' : ']';
          const res = parseExpr(i + 1, closeCh);
          const subCounts = res[0]; i = res[1];
          if (i >= formula.length || formula[i] !== closeCh) throw new SpeciesParseError('括号不匹配: ' + formula);
          i += 1;
          const m = /^(\d+)/.exec(formula.slice(i));
          const mult = m ? parseInt(m[1], 10) : 1;
          if (m) i += m[1].length;
          for (const el of Object.keys(subCounts)) counts[el] = (counts[el] || 0) + subCounts[el] * mult;
        } else {
          ELEMENT_RE.lastIndex = 0;
          const sub = formula.slice(i);
          const m = ELEMENT_RE.exec(sub);
          if (!m || m.index !== 0) throw new SpeciesParseError("无法解析化学式: '" + formula + "' (位置 " + i + ')');
          const element = m[1], digits = m[2];
          const count = digits ? parseInt(digits, 10) : 1;
          counts[element] = (counts[element] || 0) + count;
          i += m[0].length;
        }
      }
      return [counts, i];
    }
    const res = parseExpr(0, null);
    const counts = res[0], end = res[1];
    if (end !== formula.length || Object.keys(counts).length === 0) throw new SpeciesParseError("无法解析化学式: '" + formula + "'");
    return counts;
  }

  const _speciesCache = new Map();
  function parseSpecies(raw) {
    const cached = _speciesCache.get(raw);
    if (cached) return cached;
    const text = String(raw).trim();
    if (!text) throw new SpeciesParseError('空化学式');
    const m = CHARGE_RE.exec(text);
    let formulaPart, charge;
    if (m) {
      formulaPart = m[1];
      const digits = m[2], sign = m[3];
      const magnitude = digits ? parseInt(digits, 10) : 1;
      charge = sign === '+' ? magnitude : -magnitude;
    } else { formulaPart = text; charge = 0; }
    if (!formulaPart) throw new SpeciesParseError("缺少化学式主体: '" + raw + "'");
    const counts = parseFormulaCounts(formulaPart);
    for (const el of Object.keys(counts)) {
      if (!(el in ATOMIC_MASSES)) throw new SpeciesParseError('未知元素: ' + el);
    }
    const sp = new Species(formulaPart, charge, counts);
    _speciesCache.set(raw, sp);
    return sp;
  }
  function speciesKey(raw) { return parseSpecies(raw).key; }
  function displayFormula(key) { return parseSpecies(key).display; }

  // ====================== units.js ======================
  function mlToL(ml) { return ml / ML_PER_L; }
  function lToMl(l) { return l * ML_PER_L; }
  function massToMoles(mass_g, molar_mass) {
    if (molar_mass <= 0) throw new ValueError('摩尔质量必须为正数');
    return mass_g / molar_mass;
  }
  function molesToMass(mol, molar_mass) { return mol * molar_mass; }
  function solutionMoles(c, v) {
    if (c < 0 || v < 0) throw new ValueError('浓度与体积不得为负数');
    return c * v;
  }
  function concentration(mol, volume_l) {
    if (volume_l <= EPS) return null;
    return mol / volume_l;
  }
  function amountFromInput(value, unit, molar_mass, concentration_mol_per_l, default_unit) {
    if (concentration_mol_per_l === undefined) concentration_mol_per_l = null;
    if (value <= 0) throw new ValueError('投入量必须大于 0');
    unit = String(unit).trim().toLowerCase();
    if (unit === 'mol') return value;
    if (unit === 'g') return massToMoles(value, molar_mass);
    if (unit === 'ml' || unit === 'l') {
      if (concentration_mol_per_l === null || concentration_mol_per_l === undefined) throw new ValueError('该卡不是溶液卡，不能使用体积单位');
      const volume_l = unit === 'ml' ? mlToL(value) : value;
      return solutionMoles(concentration_mol_per_l, volume_l);
    }
    throw new ValueError('不支持的单位: ' + unit + '（允许 mol / g / mL）');
  }
  // units.format_amount：5 位小数去零；小于 1e-5 用科学计数
  function unitsFormatAmount(mol) {
    if (mol >= 0.00001) {
      let s = pyFixed(mol, 5);
      s = s.replace(/0+$/, '').replace(/\.$/, '');
      return s;
    }
    return pyE(mol, 2);
  }

  // ====================== format.js ======================
  const MASS_DECIMALS = 2, VOLUME_DECIMALS = 2, AMOUNT_DECIMALS = 4, CONCENTRATION_DECIMALS = 4;
  function format_number(value, decimals, unit) {
    if (value === null || value === undefined) return '—';
    let text = pyFixed(value, decimals);
    text = text.replace(/0+$/, '').replace(/\.$/, '');
    if (text === '' || text === '-0') text = '0';
    return unit ? (text + ' ' + unit).trim() : text;
  }
  function format_mass(grams) { return format_number(grams, MASS_DECIMALS, 'g'); }
  function format_volume_ml(ml) { return format_number(ml, VOLUME_DECIMALS, 'mL'); }
  function format_volume_l(l) { return format_number(l, VOLUME_DECIMALS, 'L'); }
  function format_amount(mol) { return format_number(mol, AMOUNT_DECIMALS, 'mol'); }
  function format_concentration(v) { return format_number(v, CONCENTRATION_DECIMALS, 'mol/L'); }
  function format_inventory_amount(value, unit) {
    const key = String(unit || '').trim().toLowerCase();
    if (key === 'g') return format_number(value, MASS_DECIMALS, unit);
    if (key === 'ml' || key === 'l') return format_number(value, VOLUME_DECIMALS, unit);
    if (key === 'mol') return format_number(value, AMOUNT_DECIMALS, unit);
    return format_number(value, 0, unit);
  }

  // ====================== substance.js / cards.js ======================
  const VALID_CARD_TYPES = new Set(['substance', 'condition', 'operation', 'catalyst']);

  function substanceFromDict(data) {
    const checkMass = parseSpecies(data.formula).molar_mass;
    const declared = data.molar_mass !== undefined ? parseFloat(data.molar_mass) : checkMass;
    if (Math.abs(declared - checkMass) > 0.02) {
      throw new ValueError('物质卡 ' + data.id + ' 摩尔质量与化学式不一致: 声明 ' + declared + ', 计算 ' + checkMass.toFixed(3));
    }
    const yields = data.yields.map(entry => ({
      species: parseSpecies(entry.species).key,
      coefficient: parseFloat(entry.coefficient),
      phase: entry.phase,
    }));
    const source = parseSpecies(data.formula);
    const totals = {};
    let charge = 0.0;
    for (const y of yields) {
      const sp = parseSpecies(y.species);
      for (const el of Object.keys(sp.elements)) totals[el] = (totals[el] || 0.0) + sp.elements[el] * y.coefficient;
      charge += sp.charge * y.coefficient;
    }
    for (const el of Object.keys(source.elements)) {
      if (Math.abs((totals[el] || 0.0) - source.elements[el]) > 1e-8) throw new ValueError('物质卡 ' + data.id + ' 溶解/电离产物元素不守恒: ' + el);
    }
    for (const el of Object.keys(totals)) {
      if (!(el in source.elements)) throw new ValueError('物质卡 ' + data.id + ' 产物出现额外元素: ' + el);
    }
    if (Math.abs(charge - source.charge) > 1e-8) throw new ValueError('物质卡 ' + data.id + ' 溶解/电离产物电荷不守恒');
    return {
      id: data.id, name: data.name, formula: data.formula, category: data.category, phase: data.phase,
      molar_mass: checkMass,
      concentration: data.concentration !== undefined ? data.concentration : null,
      dissolution_behavior: data.dissolution_behavior,
      ionization_behavior: data.ionization_behavior,
      risk_level: data.risk_level !== undefined ? data.risk_level : 'normal',
      supported_conditions: (data.supported_conditions || []).slice(),
      description: data.description || '',
      yields,
      amount_unit: data.amount_unit,
      default_amount: parseFloat(data.default_amount),
      draw_weight: data.draw_weight !== undefined ? parseInt(data.draw_weight, 10) : 1,
      max_aq_concentration: data.max_aq_concentration !== undefined ? parseFloat(data.max_aq_concentration) : 5.0,
      get display_formula() { return parseSpecies(this.formula).display; },
    };
  }

  function cardFromDict(item) {
    const substance = item.card_type === 'substance' ? substanceFromDict(item) : null;
    const amount_unit = item.amount_unit || (substance === null ? '张' : 'mol');
    const default_amount = item.default_amount !== undefined ? parseFloat(item.default_amount) : (substance === null ? 1.0 : 0.0);
    const draw_amount = item.draw_amount !== undefined ? parseFloat(item.draw_amount) : (default_amount > 0 ? default_amount : 1.0);
    const minimum_increment = item.minimum_increment !== undefined ? parseFloat(item.minimum_increment) : 1.0;
    const card = {
      id: item.id, name: item.name, card_type: item.card_type,
      description: item.description || '',
      draw_weight: item.draw_weight !== undefined ? parseInt(item.draw_weight, 10) : 1,
      substance,
      condition_name: item.condition_name !== undefined ? item.condition_name : null,
      operation: item.operation !== undefined ? item.operation : null,
      risk_level: item.risk_level !== undefined ? item.risk_level : 'normal',
      element_label: item.element_label || '',
      amount_unit, default_amount, draw_amount, minimum_increment,
      substance_id: substance ? substance.formula : null,
    };
    Object.defineProperty(card, 'display', {
      get() { return this.substance ? this.substance.display_formula + ' ' + this.substance.phase : this.name; },
      enumerable: false,
    });
    return card;
  }

  function _checkUniqueIds(ids, label) {
    const seen = new Set();
    for (const item_id of ids) {
      if (seen.has(item_id)) throw new ValueError(label + '数据库中存在重复 id: ' + item_id);
      seen.add(item_id);
    }
  }

  function loadCardsFromData(data) {
    _checkUniqueIds(data.cards.map(item => item.id), '卡牌');
    const cards = {};
    for (const item of data.cards) {
      if (!VALID_CARD_TYPES.has(item.card_type)) throw new ValueError('未知卡牌类型: ' + item.card_type);
      cards[item.id] = cardFromDict(item);
    }
    return cards;
  }

  // ====================== beaker.js ======================
  class Amount {
    constructor(species, amount, phase) { this.species = species; this.amount = amount; this.phase = phase; }
    concentration(volume_l) { return this.phase === 'aq' ? concentration(this.amount, volume_l) : null; }
    get display() { return displayFormula(this.species); }
    get mass_g() { return molesToMass(this.amount, parseSpecies(this.species).molar_mass); }
    clone() { return new Amount(this.species, this.amount, this.phase); }
  }
  class TemperatureEffect {
    constructor(card_id, delta, remaining_rounds, owner, card_name) {
      this.card_id = card_id; this.delta = delta; this.remaining_rounds = remaining_rounds;
      this.owner = owner || ''; this.card_name = card_name || '';
    }
    clone() { return new TemperatureEffect(this.card_id, this.delta, this.remaining_rounds, this.owner, this.card_name); }
  }
  class ConditionStatus {
    constructor(name, remaining_rounds, persistent, source) {
      this.name = name; this.remaining_rounds = remaining_rounds; this.persistent = !!persistent; this.source = source || '';
    }
    clone() { return new ConditionStatus(this.name, this.remaining_rounds, this.persistent, this.source); }
  }
  class StorageItem {
    constructor(species, amount, mass_g, original_phase, original_bucket, owner, stored_round) {
      this.species = species; this.amount = amount; this.mass_g = mass_g; this.original_phase = original_phase;
      this.original_bucket = original_bucket; this.owner = owner; this.stored_round = stored_round;
    }
    get display() { return displayFormula(this.species); }
    clone() { return new StorageItem(this.species, this.amount, this.mass_g, this.original_phase, this.original_bucket, this.owner, this.stored_round); }
  }
  class PhResult {
    constructor(status, value, method, message, diagnostics) {
      this.status = status; this.value = value; this.method = method; this.message = message;
      this.diagnostics = diagnostics || {};
    }
    get display() {
      if (this.status === 'supported' && this.value !== null && this.value !== undefined) return pyFixed(this.value, 2);
      return '暂不支持精确计算';
    }
    clone() { return new PhResult(this.status, this.value, this.method, this.message, Object.assign({}, this.diagnostics)); }
  }

  function cloneAmountMap(m) {
    const out = {};
    for (const k of Object.keys(m)) out[k] = m[k].clone();
    return out;
  }

  const BEAKER_BUCKETS = ['dissolved_species', 'precipitates', 'unreacted_solids', 'gases'];
  const THERMAL_CONDITIONS = ['heated', 'cooled'];

  class BeakerState {
    constructor(liquid_volume, temperature) {
      this.liquid_volume = liquid_volume !== undefined ? liquid_volume : 0.0;
      this.temperature = temperature !== undefined ? temperature : 25.0;
      this.ph = null;
      this.dissolved_species = {};
      this.precipitates = {};
      this.unreacted_solids = {};
      this.gases = {};
      this.escaped_gases = [];
      this.environmental_conditions = {};
      this.temperature_effects = [];
      this.temporary_storage = {};
      this.overflow_log = [];
      this.pending_reactions = {};
    }
    clone() {
      const b = new BeakerState(this.liquid_volume, this.temperature);
      b.ph = this.ph ? this.ph.clone() : null;
      b.dissolved_species = cloneAmountMap(this.dissolved_species);
      b.precipitates = cloneAmountMap(this.precipitates);
      b.unreacted_solids = cloneAmountMap(this.unreacted_solids);
      b.gases = cloneAmountMap(this.gases);
      b.escaped_gases = this.escaped_gases.map(x => Object.assign({}, x));
      for (const k of Object.keys(this.environmental_conditions)) b.environmental_conditions[k] = this.environmental_conditions[k].clone();
      b.temperature_effects = this.temperature_effects.map(e => e.clone());
      for (const k of Object.keys(this.temporary_storage)) b.temporary_storage[k] = this.temporary_storage[k].map(it => it.clone());
      b.overflow_log = this.overflow_log.map(r => ({ round: r.round, volume_L: r.volume_L, losses: (r.losses || []).map(l => Object.assign({}, l)) }));
      for (const k of Object.keys(this.pending_reactions)) b.pending_reactions[k] = this.pending_reactions[k];
      return b;
    }
    bucket(name) {
      if (BEAKER_BUCKETS.indexOf(name) < 0) throw new ValueError('未知物质区域: ' + name);
      return this[name];
    }
    add(bucket_name, species_key, amount, phase) {
      if (amount < -EPS) throw new ValueError('物质的量不能为负: ' + species_key + ' = ' + amount);
      if (amount <= EPS) return;
      const bucket = this.bucket(bucket_name);
      const key = parseSpecies(species_key).key;
      if (key in bucket) bucket[key].amount += amount;
      else bucket[key] = new Amount(key, amount, phase);
    }
    take(bucket_name, species_key, amount) {
      const key = parseSpecies(species_key).key;
      const bucket = this.bucket(bucket_name);
      const entry = bucket[key];
      if (!entry || amount <= EPS) return 0.0;
      const removed = Math.min(entry.amount, amount);
      entry.amount -= removed;
      if (entry.amount <= EPS) delete bucket[key];
      return removed;
    }
    amount_in(bucket_name, species_key) {
      const key = parseSpecies(species_key).key;
      const entry = this.bucket(bucket_name)[key];
      return entry ? entry.amount : 0.0;
    }
    total_amount(species_key, phases) {
      const key = parseSpecies(species_key).key;
      let total = 0.0;
      for (const name of BEAKER_BUCKETS) {
        const entry = this[name][key];
        if (entry && (!phases || phases.indexOf(entry.phase) >= 0)) total += entry.amount;
      }
      return total;
    }
    amount_for_reaction(species_key, required_phase) {
      const key = parseSpecies(species_key).key;
      if (required_phase === 'aq') return this.amount_in('dissolved_species', key);
      if (required_phase === 's') return this.amount_in('precipitates', key) + this.amount_in('unreacted_solids', key);
      if (required_phase === 'g') return this.amount_in('gases', key);
      if (required_phase === 'l') return key === 'H2O' ? this.liquid_volume * WATER_MOL_PER_L : 0.0;
      return 0.0;
    }
    consume_for_reaction(species_key, required_phase, amount) {
      const key = parseSpecies(species_key).key;
      if (required_phase === 'aq') return this.take('dissolved_species', key, amount);
      if (required_phase === 's') {
        const from_precip = this.take('precipitates', key, amount);
        const remaining = amount - from_precip;
        const from_unreacted = this.take('unreacted_solids', key, remaining);
        return from_precip + from_unreacted;
      }
      if (required_phase === 'g') return this.take('gases', key, amount);
      if (required_phase === 'l') {
        if (key === 'H2O') {
          const removed = Math.min(this.liquid_volume * WATER_MOL_PER_L, amount);
          this.liquid_volume = Math.max(0.0, this.liquid_volume - removed / WATER_MOL_PER_L);
          return removed;
        }
        return 0.0;
      }
      return 0.0;
    }
    produce_from_reaction(species_key, phase, amount) {
      const key = parseSpecies(species_key).key;
      if (phase === 'aq') this.add('dissolved_species', key, amount, 'aq');
      else if (phase === 's') this.add('precipitates', key, amount, 's');
      else if (phase === 'g') this.add('gases', key, amount, 'g');
      else if (phase === 'l') { if (key === 'H2O') this.liquid_volume += amount / WATER_MOL_PER_L; }
      else throw new ValueError('未知产物相态: ' + phase);
    }
    condition_active(name) {
      if (name === 'heated') return this.temperature >= BeakerState.HEATED_THRESHOLD_C - EPS;
      if (name === 'cooled') return this.temperature <= BeakerState.COOLED_THRESHOLD_C + EPS;
      const status = this.environmental_conditions[name];
      return !!status && (status.persistent || status.remaining_rounds > 0);
    }
    compute_temperature() {
      let delta = 0.0;
      for (const e of this.active_temperature_effects()) delta += e.delta;
      return Math.min(BeakerState.MAX_TEMPERATURE_C, Math.max(BeakerState.MIN_TEMPERATURE_C, BeakerState.BASE_TEMPERATURE_C + delta));
    }
    _sync_temperature() { this.temperature = this.compute_temperature(); }
    active_temperature_effects() { return this.temperature_effects.filter(e => e.remaining_rounds > 0); }
    add_temperature_effect(card_id, delta, owner, card_name, remaining_rounds) {
      const rounds = (remaining_rounds === undefined || remaining_rounds === null) ? BeakerState.TEMPERATURE_EFFECT_ROUNDS : parseInt(remaining_rounds, 10);
      const effect = new TemperatureEffect(card_id, delta, rounds, owner, card_name);
      this.temperature_effects.push(effect);
      this._sync_temperature();
      return effect;
    }
    tick_temperature_effects() {
      for (const effect of this.temperature_effects) effect.remaining_rounds -= 1;
      this.temperature_effects = this.temperature_effects.filter(e => e.remaining_rounds > 0);
      this._sync_temperature();
    }
    set_condition(name, remaining_rounds, source, persistent) {
      if (THERMAL_CONDITIONS.indexOf(name) >= 0) throw new ValueError('加热/冷却由 temperature_effects 独立管理，请使用 add_temperature_effect()');
      this.environmental_conditions[name] = new ConditionStatus(name, remaining_rounds, !!persistent, source || '');
    }
    clear_condition(name) { delete this.environmental_conditions[name]; }
    tick_conditions() {
      for (const name of Object.keys(this.environmental_conditions)) {
        const status = this.environmental_conditions[name];
        if (!status.persistent) {
          status.remaining_rounds -= 1;
          if (status.remaining_rounds <= 0) this.clear_condition(name);
        }
      }
    }
    set_storage(owner, items) { this.temporary_storage[owner] = items.slice(); }
    get_storage(owner) { if (!this.temporary_storage[owner]) this.temporary_storage[owner] = []; return this.temporary_storage[owner]; }
    all_amounts() {
      const result = [];
      for (const name of BEAKER_BUCKETS) for (const k of Object.keys(this[name])) result.push(this[name][k]);
      return result;
    }
    element_inventory() {
      const atoms = {};
      let charge = 0.0;
      for (const entry of this.all_amounts()) {
        const sp = parseSpecies(entry.species);
        for (const el of Object.keys(sp.elements)) atoms[el] = (atoms[el] || 0.0) + sp.elements[el] * entry.amount;
        charge += sp.charge * entry.amount;
      }
      const water_mol = this.liquid_volume * WATER_MOL_PER_L;
      atoms['H'] = (atoms['H'] || 0.0) + 2.0 * water_mol;
      atoms['O'] = (atoms['O'] || 0.0) + water_mol;
      return { atoms, charge };
    }
    to_dict(include_storage_owner) {
      const self = this;
      function entries(bucket_name) {
        const volume = self.liquid_volume;
        const bucket = self.bucket(bucket_name);
        const out = [];
        for (const key of Object.keys(bucket).sort()) {
          const entry = bucket[key];
          if (!(entry.amount > EPS)) continue;
          out.push({
            species: key,
            display: displayFormula(key),
            amount: entry.amount,
            concentration: entry.phase === 'aq' ? entry.concentration(volume) : null,
            phase: entry.phase,
            mass_g: entry.mass_g,
          });
        }
        return out;
      }
      const storage_owner = include_storage_owner || 'player';
      const effects = this.active_temperature_effects().slice().sort((a, b) => {
        if (a.card_id < b.card_id) return -1; if (a.card_id > b.card_id) return 1;
        if (a.owner < b.owner) return -1; if (a.owner > b.owner) return 1;
        if (a.delta < b.delta) return -1; if (a.delta > b.delta) return 1;
        return a.remaining_rounds - b.remaining_rounds;
      });
      const cond = {};
      for (const k of Object.keys(this.environmental_conditions).sort()) {
        const v = this.environmental_conditions[k];
        cond[k] = { remaining_rounds: v.remaining_rounds, persistent: v.persistent, source: v.source };
      }
      const temp_effects = effects.map(e => ({
        card_id: e.card_id, card_name: e.card_name || e.card_id, delta: e.delta,
        remaining_rounds: e.remaining_rounds, owner: e.owner,
      }));
      const storage = this.get_storage(storage_owner).map(it => ({
        species: it.species, display: it.display, amount: it.amount, mass_g: it.mass_g,
        original_phase: it.original_phase, original_bucket: it.original_bucket, owner: it.owner, stored_round: it.stored_round,
      }));
      const pending = {};
      for (const k of Object.keys(this.pending_reactions)) pending[k] = this.pending_reactions[k];
      return {
        liquid_volume_L: this.liquid_volume,
        temperature_C: this.temperature,
        temperature_effects: temp_effects,
        pH: this.ph ? this.ph.display : '暂不支持精确计算',
        pH_status: this.ph ? this.ph.status : 'unsupported',
        pH_method: this.ph ? this.ph.method : '',
        dissolved_species: entries('dissolved_species'),
        precipitates: entries('precipitates'),
        unreacted_solids: entries('unreacted_solids'),
        gases: entries('gases'),
        escaped_gases: this.escaped_gases.map(x => Object.assign({}, x)),
        environmental_conditions: cond,
        temporary_storage: storage,
        overflow_log: this.overflow_log.map(r => ({ round: r.round, volume_L: r.volume_L, losses: (r.losses || []).map(l => Object.assign({}, l)) })),
        pending_reactions: pending,
      };
    }
  }
  BeakerState.BUCKETS = BEAKER_BUCKETS;
  BeakerState.THERMAL_CONDITIONS = THERMAL_CONDITIONS;
  BeakerState.BASE_TEMPERATURE_C = 25.0;
  BeakerState.MIN_TEMPERATURE_C = 5.0;
  BeakerState.MAX_TEMPERATURE_C = 65.0;
  BeakerState.HEAT_CARD_DELTA_C = 20.0;
  BeakerState.COOL_CARD_DELTA_C = -20.0;
  BeakerState.TEMPERATURE_EFFECT_ROUNDS = 3;
  BeakerState.HEATED_THRESHOLD_C = 45.0;
  BeakerState.COOLED_THRESHOLD_C = 5.0;
  BeakerState.AMBIENT_TEMPERATURE_C = 25.0;

  function apply_overflow(beaker, ledger, round_no) {
    const events = [];
    if (beaker.liquid_volume <= MAX_LIQUID_VOLUME_L + EPS) return events;
    const overflow_volume = beaker.liquid_volume - MAX_LIQUID_VOLUME_L;
    const fraction = overflow_volume / beaker.liquid_volume;
    ledger.add_removal('H2O', overflow_volume * WATER_MOL_PER_L, 'l', 'overflow');
    for (const key of Object.keys(beaker.dissolved_species)) {
      const entry = beaker.dissolved_species[key];
      if (!entry) continue;
      const lost = entry.amount * fraction;
      beaker.take('dissolved_species', key, lost);
      ledger.add_removal(key, lost, 'aq', 'overflow');
      events.push({ species: key, display: displayFormula(key), amount: lost, reason: 'overflow' });
    }
    beaker.liquid_volume = MAX_LIQUID_VOLUME_L;
    const record = { round: round_no, volume_L: overflow_volume, losses: events };
    beaker.overflow_log.push(record);
    return [record];
  }

  // ====================== validator.js ======================
  class MaterialLedger {
    constructor() { this.additions = []; this.removals = []; this.events = []; }
    add_input(species, amount, phase) {
      if (amount > EPS) this.additions.push(new Amount(parseSpecies(species).key, amount, phase));
    }
    add_removal(species, amount, phase, reason) {
      if (amount > EPS) {
        this.removals.push(new Amount(parseSpecies(species).key, amount, phase));
        if (reason) this.events.push(reason + ': ' + parseSpecies(species).display + ' -' + pyFixed(amount, 5) + ' mol');
      }
    }
    get water_additions() { return this.additions.filter(a => a.species === 'H2O').reduce((s, a) => s + a.amount, 0); }
    get water_removals() { return this.removals.filter(a => a.species === 'H2O').reduce((s, a) => s + a.amount, 0); }
    inventory() {
      const atoms = {};
      let charge = 0.0;
      for (const [entries, sign] of [[this.additions, 1.0], [this.removals, -1.0]]) {
        for (const entry of entries) {
          const sp = parseSpecies(entry.species);
          for (const el of Object.keys(sp.elements)) atoms[el] = (atoms[el] || 0.0) + sign * sp.elements[el] * entry.amount;
          charge += sign * sp.charge * entry.amount;
        }
      }
      return { atoms, charge };
    }
    clear() { this.additions = []; this.removals = []; this.events = []; }
  }

  const AGG_SEP = '\u241f';
  function aggKey(species, phase) { return species + AGG_SEP + phase; }
  function aggKeyDisplay(k) {
    const i = k.indexOf(AGG_SEP);
    return "('" + k.slice(0, i) + "', '" + k.slice(i + 1) + "')";
  }

  class MassBalanceValidator {
    static _sum_stoich(entries) {
      const atoms = {};
      let charge = 0.0;
      for (const entry of entries) {
        const sp = parseSpecies(entry.species);
        for (const el of Object.keys(sp.elements)) atoms[el] = (atoms[el] || 0.0) + sp.elements[el] * entry.coefficient;
        charge += sp.charge * entry.coefficient;
      }
      return [atoms, charge];
    }
    static validate_equation(reactants, products, label) {
      if (label === undefined) label = '';
      const [leftAtoms, leftCharge] = MassBalanceValidator._sum_stoich(reactants);
      const [rightAtoms, rightCharge] = MassBalanceValidator._sum_stoich(products);
      const elements = Array.from(new Set([...Object.keys(leftAtoms), ...Object.keys(rightAtoms)])).sort();
      for (const el of elements) {
        if (Math.abs((leftAtoms[el] || 0.0) - (rightAtoms[el] || 0.0)) > MassBalanceValidator.TOL) {
          throw new ConservationError('反应 ' + label + ' 元素不守恒: ' + el + ' 左 ' + (leftAtoms[el] || 0.0) + ' != 右 ' + (rightAtoms[el] || 0.0));
        }
      }
      if (Math.abs(leftCharge - rightCharge) > MassBalanceValidator.TOL) {
        throw new ConservationError('反应 ' + label + ' 电荷不守恒: 左 ' + leftCharge + ' != 右 ' + rightCharge);
      }
    }
    static validate_reaction(reactants, products, label) { MassBalanceValidator.validate_equation(reactants, products, label); }
    static _phase_aggregate(beaker) {
      const agg = new Map();
      for (const bucket_name of ['dissolved_species', 'precipitates', 'unreacted_solids', 'gases']) {
        const bucket = beaker.bucket(bucket_name);
        for (const key of Object.keys(bucket)) {
          const entry = bucket[key];
          const phase = (bucket_name === 'precipitates' || bucket_name === 'unreacted_solids') ? 's' : entry.phase;
          const k = aggKey(key, phase);
          agg.set(k, (agg.get(k) || 0.0) + entry.amount);
        }
      }
      agg.set(aggKey('H2O', 'l'), beaker.liquid_volume * WATER_MOL_PER_L);
      return agg;
    }
    static validate_state(beaker, check_volume) {
      if (check_volume === undefined) check_volume = true;
      if (beaker.liquid_volume < -MassBalanceValidator.TOL) throw new ConservationError('液体体积为负: ' + beaker.liquid_volume + ' L');
      if (check_volume && beaker.liquid_volume > MAX_LIQUID_VOLUME_L + 1e-5) throw new ConservationError('液体体积越界: ' + beaker.liquid_volume + ' L');
      for (const bucket_name of BEAKER_BUCKETS) {
        const bucket = beaker.bucket(bucket_name);
        for (const key of Object.keys(bucket)) {
          if (bucket[key].amount < -MassBalanceValidator.TOL) {
            throw new ConservationError('物质的量出现负数: ' + bucket_name + '/' + key + ' = ' + bucket[key].amount);
          }
        }
      }
      const inv = beaker.element_inventory();
      if (Math.abs(inv.charge) > MassBalanceValidator.TOL) throw new ConservationError('烧杯总电荷不为中性: ' + inv.charge);
    }
    static validate_reaction_step(before, after, extents, reactions_by_id) {
      const expected = new Map();
      for (const rid of Object.keys(extents)) {
        const extent = extents[rid];
        const reaction = reactions_by_id[rid];
        if (extent <= 0) continue;
        for (const entry of reaction.reactants) {
          const key = aggKey(parseSpecies(entry.species).key, entry.phase);
          expected.set(key, (expected.get(key) || 0.0) - extent * entry.coefficient);
        }
        for (const entry of reaction.products) {
          const key = aggKey(parseSpecies(entry.species).key, entry.phase);
          expected.set(key, (expected.get(key) || 0.0) + extent * entry.coefficient);
        }
      }
      const observed_before = MassBalanceValidator._phase_aggregate(before);
      const observed_after = MassBalanceValidator._phase_aggregate(after);
      const keys = new Set([...expected.keys(), ...observed_before.keys(), ...observed_after.keys()]);
      for (const key of keys) {
        const delta = (observed_after.get(key) || 0.0) - (observed_before.get(key) || 0.0);
        const pred = expected.get(key) || 0.0;
        if (Math.abs(delta - pred) > 1e-5) {
          throw new ConservationError('反应步进不符合化学计量: ' + aggKeyDisplay(key) + ' 实际变化 ' + pyFixed(delta, 8) + ', 预期 ' + pyFixed(pred, 8));
        }
      }
      // V0.1.3：反应波次中间态体积检查放宽（可能暂超 1 L，由后续波次消耗水或 apply_overflow 收敛），
      // 非负、电荷、化学计量仍逐波校验，最终 1 L 上限由 validate_transition / 全局校验把关。
      MassBalanceValidator.validate_state(after, false);
    }
    static validate_transition(before, after, ledger) {
      MassBalanceValidator.validate_state(before, false);
      MassBalanceValidator.validate_state(after, true);
      const b = before.element_inventory();
      const a = after.element_inventory();
      const flows = ledger.inventory();
      const elements = Array.from(new Set([...Object.keys(b.atoms), ...Object.keys(a.atoms), ...Object.keys(flows.atoms)])).sort();
      for (const el of elements) {
        const left = (b.atoms[el] || 0.0) + (flows.atoms[el] || 0.0);
        const right = a.atoms[el] || 0.0;
        if (Math.abs(left - right) > 1e-5) {
          throw new ConservationError('全局元素守恒失败: ' + el + ' 结算前+输入 ' + pyFixed(left, 8) + ' != 结算后 ' + pyFixed(right, 8));
        }
      }
      if (Math.abs((b.charge + flows.charge) - a.charge) > 1e-5) {
        throw new ConservationError('全局电荷守恒失败: 结算前+输入 ' + pyFixed(b.charge, 8) + ' != 结算后 ' + pyFixed(a.charge, 8));
      }
    }
  }
  MassBalanceValidator.TOL = 2e-7;

  // ====================== reaction.js ======================
  const VALID_RISKS = new Set(['normal', 'warning', 'high_risk', 'forbidden']);
  const VALID_RATE_CLASSES = new Set(['fast', 'delayed']);

  class ReactionCondition {
    constructor(required, temperature_min, temperature_max, catalyst, catalyst_upgrades_rate) {
      this.required = required || [];
      this.temperature_min = (temperature_min === undefined) ? null : temperature_min;
      this.temperature_max = (temperature_max === undefined) ? null : temperature_max;
      this.catalyst = catalyst || null;
      this.catalyst_upgrades_rate = !!catalyst_upgrades_rate;
    }
    base_conditions_met(beaker) {
      for (const cond of this.required) {
        if (cond === 'aqueous') { if (beaker.liquid_volume <= EPS) return false; }
        else if (cond === 'light') { if (!beaker.condition_active('light')) return false; }
        else if (cond === 'electrolysis') { if (!beaker.condition_active('electrolysis')) return false; }
        // V0.1.3：仅 R27 声明的氧化环境条件；不是通用氧化触发条件。
        else if (cond === 'oxidizing') { if (!beaker.condition_active('oxidizing')) return false; }
        else throw new ValueError('未知反应条件: ' + cond);
      }
      if (this.temperature_min !== null && beaker.temperature < this.temperature_min) return false;
      if (this.temperature_max !== null && beaker.temperature > this.temperature_max) return false;
      return true;
    }
    catalyst_present(beaker) { return this.catalyst !== null && beaker.condition_active(this.catalyst); }
    get catalyst_required() { return this.catalyst !== null && !this.catalyst_upgrades_rate; }
    is_satisfied(beaker) {
      if (!this.base_conditions_met(beaker)) return false;
      if (this.catalyst_required && !this.catalyst_present(beaker)) return false;
      return true;
    }
    unmet_reason(beaker) {
      if (!this.base_conditions_met(beaker)) return '基础反应条件不满足';
      if (this.catalyst_required && !this.catalyst_present(beaker)) return '缺少所需催化剂';
      return '';
    }
  }

  function reactionFromDict(data) {
    const reactants = data.reactants.map(e => ({ species: parseSpecies(e.species).key, coefficient: parseFloat(e.coefficient), phase: e.phase }));
    const products = data.products.map(e => ({ species: parseSpecies(e.species).key, coefficient: parseFloat(e.coefficient), phase: e.phase }));
    const risk = data.risk_level !== undefined ? data.risk_level : 'normal';
    const rate = data.rate_class !== undefined ? data.rate_class : 'fast';
    if (!VALID_RISKS.has(risk)) throw new ValueError('未知风险等级: ' + risk);
    if (!VALID_RATE_CLASSES.has(rate)) throw new ValueError('未知反应速率类别: ' + rate);
    const cond_data = data.conditions || {};
    const conditions = new ReactionCondition(
      cond_data.required || [],
      cond_data.temperature_min === undefined ? null : cond_data.temperature_min,
      cond_data.temperature_max === undefined ? null : cond_data.temperature_max,
      cond_data.catalyst || data.catalyst || null,
      !!cond_data.catalyst_upgrades_rate
    );
    const reaction = {
      id: data.id, equation: data.equation, reactants, products,
      reaction_type: data.reaction_type, rate_class: rate,
      approx_complete: data.approx_complete !== undefined ? !!data.approx_complete : true,
      catalyst: conditions.catalyst,
      catalyst_upgrades_rate: conditions.catalyst_upgrades_rate,
      equilibrium_constant: data.equilibrium_constant !== undefined ? data.equilibrium_constant : null,
      risk_level: risk, conditions,
      penalty: data.penalty !== undefined ? data.penalty : null,
      description: data.description || '',
      display_equation() {
        const fmt = (entries) => entries.map(e =>
          (e.coefficient === 1 ? '' : pyG(e.coefficient) + ' ') + displayFormula(e.species) + (e.phase !== 'aq' ? '(' + e.phase + ')' : '')
        ).join(' + ');
        return fmt(this.reactants) + ' → ' + fmt(this.products);
      },
      rate_class_for(beaker) {
        if (this.rate_class === 'delayed' && this.catalyst_upgrades_rate && this.conditions.catalyst_present(beaker)) return 'fast';
        return this.rate_class;
      },
      max_extent(beaker) {
        if (!this.reactants.length) return 0.0;
        let m = Infinity;
        for (const e of this.reactants) m = Math.min(m, beaker.amount_for_reaction(e.species, e.phase) / e.coefficient);
        return m;
      },
    };
    MassBalanceValidator.validate_equation(reactants, products, data.id);
    return reaction;
  }

  function loadReactionsFromData(data) {
    _checkUniqueIds(data.reactions.map(item => item.id), '反应');
    const reactions = data.reactions.map(reactionFromDict);
    reactions.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return reactions;
  }

  // ====================== engine.js ======================
  const MAX_WAVES = 16;
  const MAX_CYCLE_PERIOD = 6;
  const CYCLE_TURNOVER_TOL = 1e-6;
  const AGG_SEP2 = '\u241f';

  function ReactionReport() {
    this.waves = [];
    this.applied = [];
    this.gas_escapes = [];
    this.blocked_forbidden = [];
    this.risk_flags = [];
    this.overflow = [];
    this.messages = [];
    this.termination_reason = '';
    this.terminated_by = '';
    this.cycle_info = null;
    this.to_dict = function () {
      return {
        waves: this.waves.map(w => ({ wave: w.wave, extents: Object.assign({}, w.extents), equations: w.equations.slice() })),
        applied: this.applied.map(x => Object.assign({}, x)),
        gas_escapes: this.gas_escapes.map(x => Object.assign({}, x)),
        blocked_forbidden: this.blocked_forbidden.slice(),
        risk_flags: this.risk_flags.map(x => Object.assign({}, x)),
        overflow: this.overflow.map(x => ({ round: x.round, volume_L: x.volume_L, losses: (x.losses || []).map(l => Object.assign({}, l)) })),
        messages: this.messages.slice(),
        termination_reason: this.termination_reason,
        terminated_by: this.terminated_by,
        cycle_info: this.cycle_info ? Object.assign({}, this.cycle_info) : null,
      };
    };
  }

  class ReactionEngine {
    constructor(reactions) {
      this.reactions = reactions.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      this.by_id = {};
      for (const r of this.reactions) this.by_id[r.id] = r;
    }
    _update_pending_delayed(beaker) {
      const ready = new Set();
      for (const rid of Object.keys(beaker.pending_reactions)) {
        const reaction = this.by_id[rid];
        if (reaction === undefined || reaction.rate_class !== 'delayed'
            || !reaction.conditions.base_conditions_met(beaker) || reaction.rate_class_for(beaker) === 'fast') {
          delete beaker.pending_reactions[rid];
          continue;
        }
        if (beaker.pending_reactions[rid] <= 1) { ready.add(rid); beaker.pending_reactions[rid] = 0; }
        else beaker.pending_reactions[rid] -= 1;
      }
      return ready;
    }
    _candidates(beaker, ready_delayed) {
      const candidates = [];
      for (const reaction of this.reactions) {
        if (reaction.risk_level === 'forbidden') continue;
        if (!reaction.conditions.is_satisfied(beaker)) continue;
        if (reaction.rate_class === 'delayed' && reaction.rate_class_for(beaker) !== 'fast') {
          if (!ready_delayed.has(reaction.id)) continue;
        }
        if (reaction.max_extent(beaker) <= EPS) continue;
        candidates.push(reaction);
      }
      return candidates;
    }
    _allocate_extents(candidates, beaker) {
      const xi_max = {};
      for (const r of candidates) xi_max[r.id] = r.max_extent(beaker);
      const demand = new Map();
      for (const reaction of candidates) {
        for (const entry of reaction.reactants) {
          const k = entry.species + AGG_SEP2 + entry.phase;
          demand.set(k, (demand.get(k) || 0.0) + xi_max[reaction.id] * entry.coefficient);
        }
      }
      const scale = new Map();
      for (const [k, total_demand] of demand) {
        const idx = k.indexOf(AGG_SEP2);
        const species = k.slice(0, idx), phase = k.slice(idx + 1);
        const available = beaker.amount_for_reaction(species, phase);
        scale.set(k, total_demand > EPS ? Math.min(1.0, available / total_demand) : 1.0);
      }
      const extents = {};
      for (const reaction of candidates) {
        let factor = Infinity;
        for (const e of reaction.reactants) factor = Math.min(factor, scale.get(e.species + AGG_SEP2 + e.phase));
        extents[reaction.id] = xi_max[reaction.id] * factor;
      }
      return extents;
    }
    _apply_extents(beaker, extents) {
      const before = beaker.clone();
      const rids = Object.keys(extents).sort();
      for (const rid of rids) {
        const extent = extents[rid];
        if (extent <= EPS) continue;
        const reaction = this.by_id[rid];
        for (const entry of reaction.reactants) {
          const need = extent * entry.coefficient;
          const consumed = beaker.consume_for_reaction(entry.species, entry.phase, need);
          if (Math.abs(consumed - need) > 1e-6) {
            throw new ConservationError('反应 ' + rid + ' 反应物 ' + entry.species + ' 不足: 需要 ' + pyFixed(need, 8) + ', 实际 ' + pyFixed(consumed, 8));
          }
        }
      }
      for (const rid of rids) {
        const extent = extents[rid];
        if (extent <= EPS) continue;
        const reaction = this.by_id[rid];
        for (const entry of reaction.products) {
          beaker.produce_from_reaction(entry.species, entry.phase, extent * entry.coefficient);
        }
      }
      MassBalanceValidator.validate_reaction_step(before, beaker, extents, this.by_id);
    }
    static _group_species(reaction_ids, by_id) {
      const consumed = new Set(), produced = new Set();
      for (const rid of reaction_ids) {
        const reaction = by_id[rid];
        if (!reaction) continue;
        for (const entry of reaction.reactants) consumed.add(entry.species + AGG_SEP2 + entry.phase);
        for (const entry of reaction.products) produced.add(entry.species + AGG_SEP2 + entry.phase);
      }
      return [consumed, produced];
    }
    _is_self_sustaining(reaction_ids) {
      const [consumed, produced] = ReactionEngine._group_species(reaction_ids, this.by_id);
      if (consumed.size === 0) return false;
      for (const x of consumed) if (!produced.has(x)) return false;
      return true;
    }
    _detect_cycle(wave_log) {
      const n = wave_log.length;
      for (let period = 1; period <= MAX_CYCLE_PERIOD; period++) {
        if (n < 2 * period) break;
        const recent = wave_log.slice(n - period);
        const previous = wave_log.slice(n - 2 * period, n - period);
        let same = true;
        for (let i = 0; i < period; i++) if (recent[i].signature !== previous[i].signature) { same = false; break; }
        if (!same) continue;
        const recent_turnover = recent.reduce((s, w) => s + w.turnover, 0);
        const previous_turnover = previous.reduce((s, w) => s + w.turnover, 0);
        if (previous_turnover > EPS && recent_turnover < previous_turnover * (1.0 - CYCLE_TURNOVER_TOL)) continue;
        const idset = new Set();
        for (const w of recent) for (const rid of w.reaction_ids) idset.add(rid);
        const reaction_ids = Array.from(idset).sort();
        if (!this._is_self_sustaining(reaction_ids)) continue;
        return {
          period: period, reactions: reaction_ids, turnover: recent_turnover,
          detail: '检测到周期为 ' + period + ' 波的自持反应循环（' + reaction_ids.join('、') + '），已安全终止本轮级联反应',
        };
      }
      return null;
    }
    _escape_gases(beaker, ledger, round_no, report) {
      for (const key of Object.keys(beaker.gases).sort()) {
        const entry = beaker.gases[key];
        if (entry.amount <= EPS) continue;
        const record = { round: round_no, species: key, display: displayFormula(key), amount: entry.amount, reason: '开放容器，未反应气体逸出' };
        beaker.escaped_gases.push(record);
        report.gas_escapes.push(record);
        ledger.add_removal(key, entry.amount, 'g', 'gas_escape');
      }
      beaker.gases = {};
    }
    resolve(beaker, ledger, round_no) {
      const report = new ReactionReport();
      const state_before = beaker.clone();
      for (const reaction of this.reactions) {
        if (reaction.risk_level === 'forbidden' && reaction.conditions.is_satisfied(beaker) && reaction.max_extent(beaker) > EPS) {
          const msg = '已阻止禁止反应（forbidden）: ' + reaction.display_equation();
          report.blocked_forbidden.push(msg);
          report.messages.push(msg);
        }
      }
      const ready_delayed = this._update_pending_delayed(beaker);
      const wave_log = [];
      let waveLimitHit = true;
      for (let wave_no = 1; wave_no <= MAX_WAVES; wave_no++) {
        const candidates = this._candidates(beaker, ready_delayed);
        if (candidates.length === 0) { waveLimitHit = false; break; }
        const extents = this._allocate_extents(candidates, beaker);
        const active = {};
        for (const rid of Object.keys(extents)) if (extents[rid] > EPS) active[rid] = extents[rid];
        if (Object.keys(active).length === 0) { waveLimitHit = false; break; }
        this._apply_extents(beaker, active);
        const equations = [];
        for (const rid of Object.keys(active).sort()) {
          const extent = active[rid];
          const reaction = this.by_id[rid];
          equations.push(reaction.display_equation() + '  (ξ = ' + format_amount(extent) + ')');
          report.applied.push({
            reaction_id: rid, equation: reaction.display_equation(), extent: extent,
            reaction_type: reaction.reaction_type, risk_level: reaction.risk_level,
          });
          if (reaction.risk_level !== 'normal') {
            report.risk_flags.push({
              reaction_id: rid, risk_level: reaction.risk_level, penalty: reaction.penalty,
              equation: reaction.display_equation(),
            });
          }
        }
        report.waves.push({ wave: wave_no, extents: Object.assign({}, active), equations: equations });
        const rids_sorted = Object.keys(active).sort();
        wave_log.push({
          wave: wave_no,
          signature: rids_sorted.join(','),
          reaction_ids: rids_sorted,
          turnover: Object.values(active).reduce((s, v) => s + v, 0),
        });
        const cycle_info = this._detect_cycle(wave_log);
        if (cycle_info !== null) {
          report.termination_reason = cycle_info.detail;
          report.terminated_by = 'cycle';
          report.cycle_info = cycle_info;
          report.messages.push(cycle_info.detail);
          waveLimitHit = false;
          break;
        }
      }
      if (waveLimitHit) {
        report.termination_reason = '级联反应达到最大波数 ' + MAX_WAVES + '，已终止本轮反应结算';
        report.terminated_by = 'wave_limit';
        report.messages.push(report.termination_reason);
      }
      for (const reaction of this.reactions) {
        if (reaction.rate_class !== 'delayed' || reaction.rate_class_for(beaker) === 'fast') {
          delete beaker.pending_reactions[reaction.id];
          continue;
        }
        if (reaction.conditions.base_conditions_met(beaker) && reaction.max_extent(beaker) > EPS) {
          beaker.pending_reactions[reaction.id] = 1;
        } else {
          delete beaker.pending_reactions[reaction.id];
        }
      }
      this._escape_gases(beaker, ledger, round_no, report);
      report.overflow = apply_overflow(beaker, ledger, round_no);
      if (report.overflow.length > 0) {
        report.messages.push('液体体积超过 1 L，溢出 ' + format_volume_l(report.overflow[0].volume_L) + '，按浓度比例损失溶质');
      }
      const engine_ledger = new MaterialLedger();
      for (const escape of report.gas_escapes) engine_ledger.add_removal(escape.species, escape.amount, 'g', 'gas_escape');
      for (const overflow of report.overflow) {
        engine_ledger.add_removal('H2O', overflow.volume_L * WATER_MOL_PER_L, 'l', 'overflow');
        for (const loss of overflow.losses || []) engine_ledger.add_removal(loss.species, loss.amount, 'aq', 'overflow');
      }
      MassBalanceValidator.validate_transition(state_before, beaker, engine_ledger);
      return report;
    }
  }

  // ====================== ph.js ======================
  const KW_25C = 1.0e-14;
  const PH_NEUTRAL_25C = 7.0;

  class EquilibriumSolver {
    constructor(spec) {
      this.spec = spec || { kw: KW_25C, tolerance: 1e-9 };
      if (this.spec.kw === undefined) this.spec.kw = KW_25C;
      if (this.spec.tolerance === undefined) this.spec.tolerance = 1e-9;
      this._pool = {};
    }
    solve(beaker) { beaker.ph = this._compute(beaker); return beaker.ph; }
    _compute(beaker) {
      if (beaker.liquid_volume <= EPS) return new PhResult('unsupported', null, 'no_liquid', '无液相，无法定义 pH');
      if (Math.abs(beaker.temperature - 25.0) > 0.1) return new PhResult('unsupported', null, 'temperature_unsupported', '暂不支持精确计算（非 25 °C 体系）');
      const ions = {};
      for (const key of Object.keys(beaker.dissolved_species)) {
        const entry = beaker.dissolved_species[key];
        if (key !== 'H2O' && entry.amount > EPS) ions[key] = entry.amount / beaker.liquid_volume;
      }
      const keys = new Set(Object.keys(ions));
      const neutral_solutes = new Set();
      for (const key of Object.keys(beaker.dissolved_species)) {
        const entry = beaker.dissolved_species[key];
        if (entry.phase === 'aq' && key !== 'H2O' && entry.amount > EPS) neutral_solutes.add(key);
      }
      for (const k of keys) neutral_solutes.delete(k);
      if (neutral_solutes.size > 0) return new PhResult('unsupported', null, 'molecular_solute', '暂不支持精确计算（含未电离分子）');
      if (Object.keys(beaker.precipitates).length > 0 || Object.keys(beaker.unreacted_solids).length > 0) {
        return new PhResult('unsupported', null, 'solid_equilibrium', '暂不支持精确计算（存在固液平衡）');
      }
      const supported_spectators = new Set(['Cl^-', 'Na^+', 'K^+', 'H^+', 'OH^-']);
      for (const k of keys) {
        if (!supported_spectators.has(k)) return new PhResult('unsupported', null, 'complex_system', '暂不支持精确计算（含弱电解质、多元酸或水解离子）');
      }
      const h = ions['H^+'] || 0.0;
      const oh = ions['OH^-'] || 0.0;
      const cl = ions['Cl^-'] || 0.0;
      const na_k = (ions['Na^+'] || 0.0) + (ions['K^+'] || 0.0);
      if (keys.size === 0) return new PhResult('supported', PH_NEUTRAL_25C, 'pure_water', '25 °C 纯水（Kw = 1.0e-14）');
      const kw = this.spec.kw;
      if (h > EPS && cl > EPS && na_k <= EPS && oh <= EPS) {
        const h_plus = 0.5 * (cl + Math.sqrt(cl * cl + 4.0 * kw));
        const value = -Math.log10(h_plus);
        return new PhResult('supported', value, 'strong_acid_quadratic', '强一元酸精确解（电荷守恒 + Kw）', { 'H+': h_plus, 'OH-': kw / h_plus });
      }
      if (oh > EPS && na_k > EPS && cl <= EPS && h <= EPS) {
        const oh_minus = 0.5 * (na_k + Math.sqrt(na_k * na_k + 4.0 * kw));
        const value = 14.0 + Math.log10(oh_minus);
        return new PhResult('supported', value, 'strong_base_quadratic', '强一元碱精确解（电荷守恒 + Kw）', { 'H+': kw / oh_minus, 'OH-': oh_minus });
      }
      if (na_k > EPS && cl > EPS && h <= EPS && oh <= EPS && Math.abs(na_k - cl) <= this.spec.tolerance) {
        return new PhResult('supported', PH_NEUTRAL_25C, 'neutral_strong_salt', '强酸强碱中和体系（25 °C）');
      }
      return new PhResult('unsupported', null, 'unsupported_combination', '暂不支持精确计算（体系不在 V0.1 支持范围内）');
    }
  }

  // ====================== operations.js ======================
  const DEFAULT_MAX_AQ_CONCENTRATION = 5.0;
  const CRYSTALLIZATION_RULES = {
    'NaCl': { ions: { 'Na^+': 1, 'Cl^-': 1 }, threshold: 1.0 },
    'NaHCO3': { ions: { 'Na^+': 1, 'HCO3^-': 1 }, threshold: 0.5 },
    'KNO3': { ions: { 'K^+': 1, 'NO3^-': 1 }, threshold: 0.3 },
  };
  const VOLATILE_DISSOLVED_SPECIES = new Set(['H2O2']);
  const EVAPORATION_TEMPERATURE_C = 80.0;
  const DISTILLATION_TEMPERATURE_C = 80.0;
  const CRYSTALLIZATION_TEMPERATURE_C = 5.0;
  const SELF_CONTAINED_OPERATIONS = ['evaporate', 'distill', 'crystallize'];

  function numVal(v) { return (v instanceof PyFloat) ? v.value : Number(v); }

  function _solid_amounts(beaker) {
    const solids = {};
    for (const bucket of ['precipitates', 'unreacted_solids']) {
      const b = beaker.bucket(bucket);
      for (const key of Object.keys(b)) solids[key] = (solids[key] || 0.0) + b[key].amount;
    }
    return solids;
  }

  function _max_concentration_of(beaker, cards) {
    const limits = [];
    for (const key of Object.keys(beaker.dissolved_species)) {
      let found = false;
      for (const card of Object.values(cards)) {
        if (card.substance && card.substance.yields.some(y => y.species === key)) {
          limits.push(card.substance.max_aq_concentration);
          found = true;
          break;
        }
      }
      if (!found) limits.push(DEFAULT_MAX_AQ_CONCENTRATION);
    }
    return limits.length ? Math.min.apply(null, limits) : DEFAULT_MAX_AQ_CONCENTRATION;
  }

  function apply_substance_card(beaker, card, card_moles, volume_l, ledger) {
    const substance = card.substance;
    if (!substance) throw new OperationError('该卡不是物质卡');
    if (card_moles <= EPS) throw new OperationError('物质投入量必须大于 0');
    if (volume_l > MAX_LIQUID_VOLUME_L + EPS) throw new OperationError('单次加入溶液体积超过容器上限 ' + pyG(MAX_LIQUID_VOLUME_L) + ' L');
    if (substance.risk_level === 'forbidden') throw new OperationError('该物质被标记为 forbidden，不允许投入');
    if (volume_l > EPS) {
      beaker.liquid_volume += volume_l;
      ledger.add_input('H2O', volume_l * WATER_MOL_PER_L, 'l');
    }
    const produced = [];
    for (const y of substance.yields) {
      const amount = card_moles * y.coefficient;
      if (y.phase === 'aq') beaker.add('dissolved_species', y.species, amount, 'aq');
      else if (y.phase === 's') beaker.add('unreacted_solids', y.species, amount, 's');
      else if (y.phase === 'g') beaker.add('gases', y.species, amount, 'g');
      else if (y.phase === 'l' && y.species === 'H2O') {
        beaker.liquid_volume += amount / WATER_MOL_PER_L;
        ledger.add_input('H2O', amount, 'l');
      } else throw new OperationError('不支持的产物相态: ' + y.phase);
      ledger.add_input(y.species, amount, y.phase);
      produced.push(displayFormula(y.species) + ' ' + format_amount(amount));
    }
    return {
      message: '投入 ' + substance.display_formula + '（' + format_amount(card_moles) + '）：生成 ' + produced.join('、'),
      details: { card_id: card.id, moles: card_moles, volume_L: volume_l, produced },
    };
  }

  function execute_operation(beaker, owner, operation, params, ledger, round_no, cards) {
    cards = cards || {};
    if (operation === 'filter') return _op_filter(beaker, owner, params, ledger, round_no);
    if (operation === 'dilute') return _op_dilute(beaker, params, ledger);
    if (operation === 'evaporate') return _op_evaporate(beaker, params, ledger, cards, '蒸发');
    if (operation === 'distill') return _op_distill(beaker, params, ledger, cards);
    if (operation === 'decant') return _op_decant(beaker, params, ledger);
    if (operation === 'crystallize') return _op_crystallize(beaker, params, ledger);
    if (operation === 'reintroduce') return _op_reintroduce(beaker, owner, params, ledger);
    throw new OperationError('暂不支持的操作: ' + operation);
  }

  function _op_filter(beaker, owner, params, ledger, round_no) {
    const destination = params.destination !== undefined ? params.destination : 'store';
    if (destination !== 'store' && destination !== 'discard') throw new OperationError('过滤后必须选择丢弃（discard）或暂存（store）');
    const targets = params.targets !== undefined ? params.targets : 'all';
    const solids = _solid_amounts(beaker);
    if (Object.keys(solids).length === 0) throw new OperationError('操作对象不存在：烧杯内没有可过滤的固体颗粒');
    const selected = {};
    if (targets === 'all') { for (const k of Object.keys(solids)) selected[k] = solids[k]; }
    else if (targets === 'precipitates' || targets === 'unreacted_solids') {
      const bucket = beaker.bucket(targets);
      for (const key of Object.keys(bucket)) if (bucket[key].amount > EPS) selected[key] = bucket[key].amount;
      if (Object.keys(selected).length === 0) throw new OperationError('操作对象不存在：烧杯内没有可过滤的' + targets);
    } else {
      if (typeof targets !== 'object' || targets === null) throw new OperationError('过滤目标格式错误');
      const items = Array.isArray(targets) ? targets.map(k => [k, null]) : Object.keys(targets).map(k => [k, targets[k]]);
      for (const [key, amount] of items) {
        const canonical = parseSpecies(key).key;
        const available = solids[canonical] || 0.0;
        if (available <= EPS) throw new OperationError('操作对象不存在：烧杯内没有固体 ' + displayFormula(canonical));
        const take = amount === null ? available : Math.min(available, Number(amount));
        if (take <= EPS) throw new OperationError('过滤量必须大于 0');
        selected[canonical] = take;
      }
    }
    const removed = [];
    for (const key of Object.keys(selected).sort()) {
      const amount = selected[key];
      const from_precip = beaker.take('precipitates', key, amount);
      const from_unreacted = beaker.take('unreacted_solids', key, amount - from_precip);
      const actual = from_precip + from_unreacted;
      if (Math.abs(actual - amount) > 1e-6) throw new ConservationError('过滤物质的量不一致: ' + key);
      ledger.add_removal(key, actual, 's', destination === 'discard' ? 'filter_discard' : 'filter_store');
      if (destination === 'store') {
        const bucket = from_precip >= from_unreacted ? 'precipitates' : 'unreacted_solids';
        beaker.get_storage(owner).push(new StorageItem(key, actual, new Amount(key, actual, 's').mass_g, 's', bucket, owner, round_no));
      }
      removed.push(displayFormula(key) + ' ' + format_amount(actual));
    }
    const dest_text = destination === 'store' ? '暂存区' : '丢弃';
    return {
      message: '过滤分离固体（' + dest_text + '）：' + removed.join('、') + '；溶解离子未受影响',
      details: { destination, removed },
    };
  }

  function _op_dilute(beaker, params, ledger) {
    const volume_l = mlToL(numVal(params.volume_ml !== undefined ? params.volume_ml : 0.0));
    if (volume_l <= EPS) throw new OperationError('稀释水量必须大于 0 mL');
    if (beaker.liquid_volume <= EPS) throw new OperationError('烧杯内没有溶液，无法稀释');
    if (volume_l > MAX_LIQUID_VOLUME_L + EPS) throw new OperationError('单次加水量超过容器上限 ' + pyG(MAX_LIQUID_VOLUME_L) + ' L');
    beaker.liquid_volume += volume_l;
    ledger.add_input('H2O', volume_l * WATER_MOL_PER_L, 'l');
    return {
      message: '稀释：加入纯水 ' + format_volume_ml(volume_l * 1000) + '，液体体积变为 ' + format_volume_l(Math.min(beaker.liquid_volume, MAX_LIQUID_VOLUME_L)) + (beaker.liquid_volume > MAX_LIQUID_VOLUME_L + EPS ? '（超出 1 L 部分将按溢出规则处理）' : ''),
      details: { volume_added_L: volume_l },
    };
  }

  function _remove_water(beaker, volume_l, ledger, cards, label, enforce_solubility) {
    if (enforce_solubility === undefined) enforce_solubility = true;
    if (volume_l <= EPS) throw new OperationError(label + '量必须大于 0 mL');
    if (beaker.liquid_volume <= EPS) throw new OperationError('烧杯内没有液体，无法执行操作');
    const requested = Math.min(volume_l, beaker.liquid_volume);
    let min_volume = 0.0;
    const dissolved_keys = Object.keys(beaker.dissolved_species);
    if (enforce_solubility && dissolved_keys.length > 0) {
      const max_c = _max_concentration_of(beaker, cards);
      let mx = 0.0;
      for (const k of dissolved_keys) mx = Math.max(mx, beaker.dissolved_species[k].amount / max_c);
      min_volume = mx;
    }
    min_volume = Math.min(min_volume, beaker.liquid_volume);
    const actual = Math.min(requested, Math.max(0.0, beaker.liquid_volume - min_volume));
    if (actual <= EPS) throw new OperationError('溶液浓度已达 V0.1 简化上限，无法继续移除水分');
    beaker.liquid_volume -= actual;
    ledger.add_removal('H2O', actual * WATER_MOL_PER_L, 'l', label);
    return actual;
  }

  function _with_process_temperature(beaker, temperature, action) {
    const original = beaker.temperature;
    beaker.temperature = temperature;
    try { return action(); } finally { beaker.temperature = original; }
  }

  function _op_evaporate(beaker, params, ledger, cards, label) {
    const volume_l = mlToL(numVal(params.volume_ml !== undefined ? params.volume_ml : 0.0));
    const actual = _with_process_temperature(beaker, EVAPORATION_TEMPERATURE_C, () => _remove_water(beaker, volume_l, ledger, cards, label));
    return {
      message: label + '（操作卡自带加热过程）：移除水分 ' + format_volume_ml(actual * 1000) + '，剩余液体 ' + format_volume_l(beaker.liquid_volume) + '；溶质物质的量不变，浓度升高',
      details: { volume_removed_L: actual, process_temperature_C: EVAPORATION_TEMPERATURE_C },
    };
  }

  function _op_distill(beaker, params, ledger, cards) {
    const volatile = Object.keys(beaker.dissolved_species).filter(k => VOLATILE_DISSOLVED_SPECIES.has(k));
    const molecular = Object.keys(beaker.dissolved_species).filter(k => !parseSpecies(k).is_ion);
    if (volatile.length > 0 || molecular.length > 0) {
      const names = Array.from(new Set([...volatile, ...molecular])).sort().map(k => displayFormula(k)).join('、');
      throw new OperationError('当前体系含挥发性/未电离溶质（' + names + '），暂不支持精确蒸馏计算');
    }
    const volume_l = mlToL(numVal(params.volume_ml !== undefined ? params.volume_ml : 0.0));
    const actual = _with_process_temperature(beaker, DISTILLATION_TEMPERATURE_C, () => _remove_water(beaker, volume_l, ledger, cards, '蒸馏'));
    return {
      message: '蒸馏（操作卡自带加热汽化与冷凝过程）：收集蒸馏水 ' + format_volume_ml(actual * 1000) + '，烧杯剩余液体 ' + format_volume_l(beaker.liquid_volume) + '（不挥发溶质全部保留）',
      details: { volume_removed_L: actual, process_temperature_C: DISTILLATION_TEMPERATURE_C },
    };
  }

  function _op_decant(beaker, params, ledger) {
    if (beaker.liquid_volume <= EPS) throw new OperationError('烧杯内没有上清液，无法倾析');
    if (Object.keys(_solid_amounts(beaker)).length === 0) throw new OperationError('操作对象不存在：没有已沉降固体，无法倾析');
    const fraction = params.fraction !== undefined ? numVal(params.fraction) : 0.5;
    if (!(fraction > 0.0 && fraction <= 0.9)) throw new OperationError('倾析比例必须在 (0, 0.9] 之间');
    const dv = beaker.liquid_volume * fraction;
    const losses = [];
    for (const key of Object.keys(beaker.dissolved_species).sort()) {
      const entry = beaker.dissolved_species[key];
      const lost = entry.amount * fraction;
      const removed = beaker.take('dissolved_species', key, lost);
      ledger.add_removal(key, removed, 'aq', 'decant');
      if (removed > EPS) losses.push(displayFormula(key) + ' ' + format_amount(removed));
    }
    beaker.liquid_volume -= dv;
    ledger.add_removal('H2O', dv * WATER_MOL_PER_L, 'l', 'decant');
    return {
      message: '倾析：移出上清液 ' + format_volume_ml(dv * 1000) + '（按浓度损失溶质：' + (losses.length ? losses.join('、') : '无') + '），固体留在烧杯内',
      details: { volume_removed_L: dv, losses },
    };
  }

  function _op_crystallize(beaker, params, ledger) {
    if (beaker.liquid_volume <= EPS) throw new OperationError('烧杯内没有溶液，无法结晶');
    const target = params.salt !== undefined ? params.salt : 'all';
    let candidates;
    if (target === 'all') {
      candidates = CRYSTALLIZATION_RULES;
    } else {
      candidates = {};
      candidates[target] = (target in CRYSTALLIZATION_RULES) ? CRYSTALLIZATION_RULES[target] : null;
    }
    if (Object.values(candidates).some(v => v === null || v === undefined)) throw new OperationError('当前体系暂不支持该盐的结晶计算');
    const formed = [];
    const _run = () => {
      for (const salt of Object.keys(candidates).sort()) {
        const rule = candidates[salt];
        if (!rule) continue;
        const ions = rule.ions;
        const ion_keys = Object.keys(ions);
        let all_present = true;
        for (const k of ion_keys) if (!(beaker.amount_in('dissolved_species', k) > EPS)) { all_present = false; break; }
        if (!all_present) continue;
        let mol_limit = Infinity;
        for (const k of ion_keys) mol_limit = Math.min(mol_limit, beaker.amount_in('dissolved_species', k) / ions[k]);
        const concentration_v = mol_limit / beaker.liquid_volume;
        if (concentration_v + EPS < rule.threshold) continue;
        for (const k of ion_keys) {
          const removed = beaker.take('dissolved_species', k, mol_limit * ions[k]);
          ledger.add_removal(k, removed, 'aq', 'crystallize_internal');
        }
        beaker.add('precipitates', salt, mol_limit, 's');
        ledger.add_input(salt, mol_limit, 's');
        formed.push(displayFormula(salt) + '(s) ' + format_amount(mol_limit));
      }
    };
    _with_process_temperature(beaker, CRYSTALLIZATION_TEMPERATURE_C, _run);
    if (formed.length === 0) throw new OperationError('当前体系没有达到简化结晶阈值的支持盐对，暂不支持精确结晶计算');
    return {
      message: '结晶（操作卡自带冷却过程）析出：' + formed.join('、') + '（V0.1 按无水晶体简化处理）',
      details: { formed, process_temperature_C: CRYSTALLIZATION_TEMPERATURE_C },
    };
  }

  function _op_reintroduce(beaker, owner, params, ledger) {
    const storage = beaker.get_storage(owner);
    if (storage.length === 0) throw new OperationError('暂存区为空，无法重新投入');
    const index = params.storage_index !== undefined ? params.storage_index : 0;
    if (!Number.isInteger(index) || index < 0 || index >= storage.length) throw new OperationError('操作对象不存在：暂存区索引无效');
    const item = storage[index];
    const raw_amount = (params.amount !== undefined && params.amount !== null) ? numVal(params.amount) : null;
    const amount = raw_amount === null ? item.amount : Math.min(item.amount, raw_amount);
    if (amount <= EPS) throw new OperationError('重新投入量必须大于 0');
    const bucket = (item.original_bucket === 'precipitates' || item.original_bucket === 'unreacted_solids') ? item.original_bucket : 'precipitates';
    beaker.add(bucket, item.species, amount, 's');
    ledger.add_input(item.species, amount, 's');
    item.amount -= amount;
    item.mass_g = item.amount > EPS ? new Amount(item.species, item.amount, 's').mass_g : 0.0;
    if (item.amount <= EPS) storage.splice(index, 1);
    return {
      message: '重新投入暂存固体 ' + displayFormula(item.species) + ' ' + format_amount(amount) + '（消耗操作卡名额，未使用物质卡）',
      details: { species: item.species, amount, bucket },
    };
  }

  function validate_operation_preconditions(beaker, owner, operation, params) {
    const probe = beaker.clone();
    const ledger = new MaterialLedger();
    execute_operation(probe, owner, operation, params, ledger, 0);
    MassBalanceValidator.validate_transition(beaker, probe, ledger);
  }

  // ====================== tasks.js ======================
  class TaskTarget {
    constructor(species, minimum_amount, maximum_amount, required_phase, label) {
      this.species = species;
      this.minimum_amount = minimum_amount;
      this.maximum_amount = maximum_amount;
      this.required_phase = required_phase;
      this.label = label || '';
    }
    amount_in(beaker) {
      if (this.required_phase === 'aq') return beaker.amount_in('dissolved_species', this.species);
      if (this.required_phase === 's') return beaker.amount_in('precipitates', this.species) + beaker.amount_in('unreacted_solids', this.species);
      throw new ValueError('未知目标相态: ' + this.required_phase);
    }
    met(beaker) {
      const amount = this.amount_in(beaker);
      const name = displayFormula(this.species);
      if (this.minimum_amount > 0 && amount + EPS < this.minimum_amount) {
        return [false, name + '(' + this.required_phase + ') 需要 ≥ ' + format_amount(this.minimum_amount) + '，当前 ' + format_amount(amount)];
      }
      if (this.maximum_amount !== null && amount > this.maximum_amount + EPS) {
        return [false, name + '(' + this.required_phase + ') 需要 ≤ ' + format_amount(this.maximum_amount) + '，当前 ' + format_amount(amount)];
      }
      return [true, name + '(' + this.required_phase + ') = ' + format_amount(amount)];
    }
    get display() {
      const parts = [displayFormula(this.species)];
      if (this.minimum_amount > 0) parts.push('≥ ' + pyG(this.minimum_amount) + ' mol');
      if (this.maximum_amount !== null) parts.push('≤ ' + pyG(this.maximum_amount) + ' mol');
      parts.push('(' + this.required_phase + ')');
      return parts.join(' ');
    }
  }

  function taskFromDict(data) {
    const targets = data.targets.map(t => new TaskTarget(
      parseSpecies(t.species).key,
      t.minimum_amount !== undefined ? parseFloat(t.minimum_amount) : 0.0,
      (t.maximum_amount !== undefined && t.maximum_amount !== null) ? t.maximum_amount : null,
      t.required_phase !== undefined ? t.required_phase : 'aq',
      t.label !== undefined ? t.label : ''
    ));
    return {
      task_id: data.task_id,
      name: data.name,
      target_species: parseSpecies(data.target_species).key,
      minimum_amount: parseFloat(data.minimum_amount),
      required_phase: data.required_phase,
      environmental_conditions: (data.environmental_conditions || []).slice(),
      forbidden_conditions: (data.forbidden_conditions || []).slice(),
      hold_rounds: parseInt(data.hold_rounds, 10),
      description: data.description || '',
      targets,
      require_clear_solution: !!data.require_clear_solution,
      evaluate(beaker) {
        const reasons = [];
        const details = { targets: [] };
        for (const target of this.targets) {
          const [ok, text] = target.met(beaker);
          details.targets.push({ display: target.display, met: ok, detail: text });
          if (!ok) reasons.push(text);
        }
        for (const cond of this.environmental_conditions) if (!beaker.condition_active(cond)) reasons.push('缺少必要环境条件: ' + cond);
        for (const cond of this.forbidden_conditions) if (beaker.condition_active(cond)) reasons.push('存在禁止环境条件: ' + cond);
        if (this.require_clear_solution && (Object.keys(beaker.precipitates).length > 0 || Object.keys(beaker.unreacted_solids).length > 0)) {
          reasons.push('溶液不均一：烧杯内存在固体，需澄清无沉淀');
        }
        return [reasons.length === 0, reasons, details];
      },
      to_dict(progress) {
        return {
          task_id: this.task_id,
          name: this.name,
          target_species: displayFormula(this.target_species),
          minimum_amount: this.minimum_amount,
          required_phase: this.required_phase,
          environmental_conditions: this.environmental_conditions.slice(),
          forbidden_conditions: this.forbidden_conditions.slice(),
          hold_rounds: this.hold_rounds,
          description: this.description,
          require_clear_solution: this.require_clear_solution,
          targets: this.targets.map(t => t.display),
          progress: progress ? progress.to_dict() : { state: 'pending', hold_progress: 0, hold_rounds: this.hold_rounds },
        };
      },
    };
  }

  class HoldProgress {
    constructor() { this.state = 'pending'; this.hold_progress = 0; }
    update(met, hold_rounds) {
      if (this.state === 'won') return 'won';
      if (met) {
        if (this.state === 'pending') { this.state = 'achieved'; this.hold_progress = 0; }
        else { this.hold_progress += 1; if (this.hold_progress >= hold_rounds) this.state = 'won'; }
      } else { this.state = 'pending'; this.hold_progress = 0; }
      return this.state;
    }
    reset() { this.state = 'pending'; this.hold_progress = 0; }
    to_dict() { return { state: this.state, hold_progress: this.hold_progress }; }
    clone() { const h = new HoldProgress(); h.state = this.state; h.hold_progress = this.hold_progress; return h; }
  }

  function loadTasksFromData(data) {
    _checkUniqueIds(data.tasks.map(item => item.task_id), '任务');
    const tasks = {};
    for (const item of data.tasks) tasks[item.task_id] = taskFromDict(item);
    return tasks;
  }

  // ====================== inventory.js ======================
  function mergeKeyFor(card) {
    const sub = card.substance;
    if (sub === null) return JSON.stringify(['non_substance', card.card_type, card.operation || card.condition_name || card.id]);
    return JSON.stringify(['substance', sub.formula, sub.phase, sub.concentration, sub.dissolution_behavior, sub.ionization_behavior, card.amount_unit, card.minimum_increment]);
  }

  function inventoryEntryFromCard(card, amount) {
    return {
      card_id: card.id,
      substance_id: card.substance ? card.substance.formula : null,
      phase: card.substance ? card.substance.phase : '',
      concentration: card.substance ? card.substance.concentration : null,
      available_amount: amount,
      amount_unit: card.amount_unit,
      minimum_increment: card.minimum_increment,
      draw_amount: card.draw_amount,
      card_type: card.card_type,
      merge_key: mergeKeyFor(card),
    };
  }

  function to_canonical_amount(card, amount, unit) {
    if (!Number.isFinite(amount) || amount <= 0) throw new InventoryError('投入量必须是大于 0 的有效数字（不允许 NaN 或 Infinity）');
    const sub = card.substance;
    unit = String(unit).trim().toLowerCase();
    if (sub === null) {
      if (unit !== '张' && unit !== '个' && unit !== '1') throw new InventoryError('该卡按张数使用');
      return amount;
    }
    if (sub.phase === 's') {
      if (unit === 'g') return amount;
      if (unit === 'mol') return amount * sub.molar_mass;
      throw new InventoryError('固体卡只允许 g 或 mol，不能使用 ' + unit);
    }
    if (sub.phase === 'aq') {
      if (unit === 'ml') return amount;
      if (unit === 'l') return amount * 1000.0;
      throw new InventoryError('溶液卡只允许 mL 或 L，不能使用 ' + unit);
    }
    if (sub.phase === 'g') {
      if (unit === 'mol') return amount;
      throw new InventoryError('气体卡只允许 mol，不能使用 ' + unit);
    }
    throw new InventoryError('不支持的卡牌相态: ' + sub.phase);
  }

  function validate_increment(card, canonical_amount) {
    const step = card.minimum_increment;
    if (step <= 0) return;
    if (!Number.isFinite(canonical_amount)) throw new InventoryError('投入量必须是有效数字（不允许 NaN 或 Infinity）');
    const ratio = canonical_amount / step;
    if (Math.abs(ratio - pyRoundInt(ratio)) > 1e-5) {
      throw new InventoryError('投入量必须符合最小刻度 ' + pyG(step) + ' ' + card.amount_unit);
    }
  }

  class PlayerInventory {
    constructor(entries) { this.entries = entries || {}; }
    clone() {
      const inv = new PlayerInventory();
      for (const k of Object.keys(this.entries)) inv.entries[k] = Object.assign({}, this.entries[k]);
      return inv;
    }
    static _find_by_merge_key(inventory, card) {
      const key = mergeKeyFor(card);
      for (const entry of Object.values(inventory.entries)) if (entry.merge_key === key) return entry;
      return null;
    }
    add_card(card, cards, amount) {
      const gained = (amount === undefined || amount === null) ? card.draw_amount : Number(amount);
      if (gained <= 0) throw new InventoryError('获得数量必须大于 0');
      const existing = PlayerInventory._find_by_merge_key(this, card);
      if (existing !== null) {
        const before = existing.available_amount;
        existing.available_amount = pyRound(before + gained, 8);
        const canonical_card = cards[existing.card_id];
        const unit = existing.amount_unit;
        const gained_text = format_inventory_amount(gained, unit);
        const total_text = format_inventory_amount(existing.available_amount, unit);
        const message = '获得 ' + canonical_card.name + ' +' + gained_text + '，当前库存 ' + total_text + '。';
        return { card_id: card.id, gained_amount: gained, new_total: existing.available_amount, is_new: false, message };
      }
      const entry = inventoryEntryFromCard(card, gained);
      this.entries[card.id] = entry;
      const noun = card.card_type === 'substance' ? '物质卡' : '卡牌';
      const gained_text = format_inventory_amount(gained, card.amount_unit);
      const message = '获得新' + noun + '：' + card.name + ' +' + gained_text + '。';
      return { card_id: card.id, gained_amount: gained, new_total: entry.available_amount, is_new: true, message };
    }
    get(card_id) { return this.entries[card_id] || null; }
    available(card_id) { const e = this.entries[card_id]; return e ? e.available_amount : 0.0; }
    has_card(card_id) { const e = this.entries[card_id]; return !!e && e.available_amount > EPS; }
    consume(card, canonical_amount) {
      const entry = PlayerInventory._find_by_merge_key(this, card) || this.entries[card.id];
      if (!entry || entry.available_amount <= EPS) throw new InventoryError('库存不足：没有 ' + card.name);
      const amount = (canonical_amount === undefined || canonical_amount === null) ? entry.available_amount : Number(canonical_amount);
      if (amount <= EPS) throw new InventoryError('扣除量必须大于 0');
      if (amount > entry.available_amount + 1e-6) throw new InventoryError('库存不足：' + card.name + ' 剩余 ' + pyG(entry.available_amount) + ' ' + entry.amount_unit);
      entry.available_amount = Math.max(0.0, pyRound(entry.available_amount - amount, 8));
      if (entry.available_amount <= EPS) delete this.entries[entry.card_id];
      return entry.available_amount;
    }
    card_count() { return Object.keys(this.entries).length; }
    snapshot() {
      const out = {};
      for (const cid of Object.keys(this.entries)) out[cid] = this.entries[cid].available_amount;
      return out;
    }
    restore(snapshot, cards) {
      this.entries = {};
      for (const cid of Object.keys(snapshot)) {
        const amount = snapshot[cid];
        if (!(cid in cards) || amount <= EPS) continue;
        this.entries[cid] = inventoryEntryFromCard(cards[cid], amount);
      }
    }
  }

  // ====================== rng.js（与 Python random.Random 逐位一致） ======================
  class SeededRNG {
    constructor(seed) {
      this.mt = new Uint32Array(624);
      this.mti = 625;
      let n;
      if (seed === null || seed === undefined) {
        n = Math.floor(Math.random() * 0x7fffffff);
      } else {
        n = Math.trunc(Number(seed));
      }
      this.seedInt = n;
      this._initByArray(this._seedKey(n));
    }
    _seedKey(n) {
      let a = BigInt(n);
      if (a < 0n) a = -a;
      const key = [];
      while (a > 0n) { key.push(Number(a & 0xffffffffn)); a >>= 32n; }
      if (key.length === 0) key.push(0);
      return key;
    }
    _initGenrand(s) {
      this.mt[0] = s >>> 0;
      for (let i = 1; i < 624; i++) {
        const prev = this.mt[i - 1];
        this.mt[i] = (Math.imul(1812433253, prev ^ (prev >>> 30)) + i) >>> 0;
      }
      this.mti = 624;
    }
    _initByArray(key) {
      this._initGenrand(19650218);
      let i = 1, j = 0;
      let k = Math.max(624, key.length);
      for (; k > 0; k--) {
        const prev = this.mt[i - 1];
        this.mt[i] = (((this.mt[i] ^ Math.imul(prev ^ (prev >>> 30), 1664525)) >>> 0) + key[j] + j) >>> 0;
        i++; j++;
        if (i >= 624) { this.mt[0] = this.mt[623]; i = 1; }
        if (j >= key.length) j = 0;
      }
      for (k = 623; k > 0; k--) {
        const prev = this.mt[i - 1];
        this.mt[i] = (((this.mt[i] ^ Math.imul(prev ^ (prev >>> 30), 1566083941)) >>> 0) - i) >>> 0;
        i++;
        if (i >= 624) { this.mt[0] = this.mt[623]; i = 1; }
      }
      this.mt[0] = 0x80000000;
    }
    _genrand() {
      if (this.mti >= 624) {
        const mt = this.mt;
        for (let k = 0; k < 624 - 397; k++) {
          const y = (mt[k] & 0x80000000) | (mt[k + 1] & 0x7fffffff);
          mt[k] = mt[k + 397] ^ (y >>> 1) ^ ((y & 1) ? 0x9908b0df : 0);
        }
        for (let k = 624 - 397; k < 623; k++) {
          const y = (mt[k] & 0x80000000) | (mt[k + 1] & 0x7fffffff);
          mt[k] = mt[k + 397 - 624] ^ (y >>> 1) ^ ((y & 1) ? 0x9908b0df : 0);
        }
        const y = (mt[623] & 0x80000000) | (mt[0] & 0x7fffffff);
        mt[623] = mt[396] ^ (y >>> 1) ^ ((y & 1) ? 0x9908b0df : 0);
        this.mti = 0;
      }
      let y = this.mt[this.mti++];
      y ^= (y >>> 11);
      y ^= (y << 7) & 0x9d2c5680;
      y ^= (y << 15) & 0xefc60000;
      y ^= (y >>> 18);
      return y >>> 0;
    }
    random() {
      const a = this._genrand() >>> 5;
      const b = this._genrand() >>> 6;
      return (a * 67108864.0 + b) / 9007199254740992.0;
    }
    // Python bisect_right
    _bisectRight(a, x, lo, hi) {
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (x < a[mid]) hi = mid; else lo = mid + 1;
      }
      return lo;
    }
    choices(population, weights, k) {
      if (k === undefined) k = 1;
      const n = population.length;
      const cum = [];
      let s = 0;
      for (const w of weights) { s += w; cum.push(s); }
      const total = cum[cum.length - 1] + 0.0;
      const hi = n - 1;
      const out = [];
      for (let i = 0; i < k; i++) out.push(population[this._bisectRight(cum, this.random() * total, 0, hi)]);
      return out;
    }
    choice(seq) { return seq[Math.floor(this.random() * seq.length)]; }
    randint(a, b) { return a + Math.floor(this.random() * (b - a + 1)); }
    shuffle(seq) { for (let i = seq.length - 1; i > 0; i--) { const j = Math.floor(this.random() * (i + 1)); const t = seq[i]; seq[i] = seq[j]; seq[j] = t; } }
    clone() {
      const c = Object.create(SeededRNG.prototype);
      c.mt = new Uint32Array(this.mt);
      c.mti = this.mti;
      c.seedInt = this.seedInt;
      return c;
    }
    getState() { return { mt: new Uint32Array(this.mt), mti: this.mti }; }
    setState(st) { this.mt = new Uint32Array(st.mt); this.mti = st.mti; }
  }

  // ====================== game.js ======================
  const INITIAL_HAND_SIZE = 10;
  const INITIAL_WATER_VOLUME_L = 0.100;
  const MAX_ROUNDS = 20;

  class Action {
    constructor(opts) {
      opts = opts || {};
      this.substance_card_id = (opts.substance_card_id !== undefined && opts.substance_card_id !== null && opts.substance_card_id !== '') ? opts.substance_card_id : null;
      this.substance_amount = (opts.substance_amount !== undefined) ? opts.substance_amount : null;
      this.substance_unit = (opts.substance_unit !== undefined && opts.substance_unit !== null && opts.substance_unit !== '') ? opts.substance_unit : null;
      this.operation_card_id = (opts.operation_card_id !== undefined && opts.operation_card_id !== null && opts.operation_card_id !== '') ? opts.operation_card_id : null;
      this.operation_type = (opts.operation_type !== undefined && opts.operation_type !== null && opts.operation_type !== '') ? opts.operation_type : null;
      this.operation_params = opts.operation_params ? Object.assign({}, opts.operation_params) : {};
      this.condition_card_ids = opts.condition_card_ids ? opts.condition_card_ids.slice() : [];
    }
    static empty() { return new Action(); }
    all_card_ids() {
      const ids = [];
      if (this.substance_card_id) ids.push(this.substance_card_id);
      if (this.operation_card_id) ids.push(this.operation_card_id);
      for (const c of this.condition_card_ids) ids.push(c);
      return ids;
    }
  }

  class Player {
    constructor(id, task) {
      this.id = id;
      this.inventory = new PlayerInventory();
      this.task = task || null;
      this.drawn_this_round = false;
      this.no_operation_active = false;
      this.no_operation_next_round = false;
      this.last_draw = null;
      this.last_action_summary = '本轮不出牌';
    }
    has_card(card_id) { return this.inventory.has_card(card_id); }
    clonePlayer() {
      const p = new Player(this.id, this.task);
      p.inventory = this.inventory.clone();
      p.drawn_this_round = this.drawn_this_round;
      p.no_operation_active = this.no_operation_active;
      p.no_operation_next_round = this.no_operation_next_round;
      p.last_draw = this.last_draw ? Object.assign({}, this.last_draw) : null;
      p.last_action_summary = this.last_action_summary;
      return p;
    }
  }

  class Game {
    constructor(opts) {
      opts = opts || {};
      this.cards = opts.cards || loadCardsFromData(BEAKER_DATA.cards);
      this.reactions = opts.reactions || loadReactionsFromData(BEAKER_DATA.reactions);
      this.tasks = opts.tasks || loadTasksFromData(BEAKER_DATA.tasks);
      this.engine = new ReactionEngine(this.reactions);
      this.ph_solver = new EquilibriumSolver();
      this.rng = new SeededRNG(opts.seed === undefined ? null : opts.seed);
      this.seed = this.rng.seedInt;
      this.round_no = 1;
      this.max_rounds = MAX_ROUNDS;
      this.beaker = new BeakerState(INITIAL_WATER_VOLUME_L, 25.0);
      this.beaker.set_storage('player', []);
      this.beaker.set_storage('bot', []);
      const task_id = opts.task_id !== undefined ? opts.task_id : 'T01';
      if (!(task_id in this.tasks)) throw new ValueError('未知任务: ' + task_id);
      this.task = this.tasks[task_id];
      const human_role = opts.human_role !== undefined ? opts.human_role : 'attacker';
      if (human_role !== 'attacker' && human_role !== 'defender') throw new ValueError('human_role 必须是 attacker 或 defender');
      this.human_role = human_role;
      const attacker_id = human_role === 'attacker' ? 'player' : 'bot';
      const defender_id = human_role === 'attacker' ? 'bot' : 'player';
      this.players = {
        player: new Player('player', attacker_id === 'player' ? this.task : null),
        bot: new Player('bot', attacker_id === 'bot' ? this.task : null),
      };
      this.attacker_id = attacker_id;
      this.defender_id = defender_id;
      this.hold = new HoldProgress();
      this.winner = null;
      this.win_reason = '';
      this.history = [];
      this._excluded_draw_card_ids = Game.excluded_draw_card_ids(this.cards, this.task);
      this._draw_pool = Object.values(this.cards).filter(c => c.draw_weight > 0 && !this._excluded_draw_card_ids.has(c.id));
      this._draw_weights = this._draw_pool.map(c => c.draw_weight);
      for (const pid of ['player', 'bot']) this._initial_deal(pid);
      this._auto_draw_round_start();
      this.ph_solver.solve(this.beaker);
    }
    static target_product_keys(task) {
      const keys = new Set();
      for (const t of task.targets) if (t.minimum_amount > 0) keys.add(t.species + AGG_SEP + t.required_phase);
      if (task.minimum_amount > 0) keys.add(task.target_species + AGG_SEP + task.required_phase);
      return keys;
    }
    static excluded_draw_card_ids(cards, task) {
      const required = Game.target_product_keys(task);
      const excluded = new Set();
      if (required.size === 0) return excluded;
      for (const card of Object.values(cards)) {
        const sub = card.substance;
        if (sub === null || card.draw_weight <= 0) continue;
        const yields = new Set(sub.yields.map(y => y.species + AGG_SEP + y.phase));
        let all = true;
        for (const r of required) if (!yields.has(r)) { all = false; break; }
        if (all) excluded.add(card.id);
      }
      return excluded;
    }
    _pick_card() { return this.rng.choices(this._draw_pool, this._draw_weights, 1)[0]; }
    _initial_deal(player_id) {
      const pool = this._draw_pool.slice();
      const weights = this._draw_weights.slice();
      const player = this.players[player_id];
      const n = Math.min(INITIAL_HAND_SIZE, pool.length);
      for (let k = 0; k < n; k++) {
        const card = this.rng.choices(pool, weights, 1)[0];
        const idx = pool.indexOf(card);
        pool.splice(idx, 1);
        weights.splice(idx, 1);
        player.inventory.add_card(card, this.cards);
      }
    }
    _auto_draw(player_id) {
      const card = this._pick_card();
      const player = this.players[player_id];
      const result = player.inventory.add_card(card, this.cards);
      player.drawn_this_round = true;
      player.last_draw = {
        round: this.round_no, card_id: card.id, card_name: card.name,
        gained_amount: result.gained_amount, unit: card.amount_unit,
        new_total: result.new_total, is_new: result.is_new, message: result.message,
        card_type: card.card_type, auto: true,
      };
      return {
        player_id, card_id: card.id, card_name: card.name, gained_amount: result.gained_amount,
        unit: card.amount_unit, new_total: result.new_total, is_new: result.is_new, message: result.message,
      };
    }
    _auto_draw_round_start() {
      if (this.winner !== null) return;
      for (const pid of ['player', 'bot']) this._auto_draw(pid);
    }
    draw(player_id) { throw new GameActionError('v0.1.2 已取消主动摸牌，每回合开始时双方各自动获得 1 张牌'); }
    clone_for_simulation() {
      const c = Object.create(Game.prototype);
      c.cards = this.cards; c.reactions = this.reactions; c.tasks = this.tasks;
      c.engine = this.engine; c.ph_solver = this.ph_solver;
      c.rng = this.rng.clone(); c.seed = this.seed;
      c.round_no = this.round_no; c.max_rounds = this.max_rounds;
      c.beaker = this.beaker.clone();
      c.task = this.task; c.human_role = this.human_role;
      c.attacker_id = this.attacker_id; c.defender_id = this.defender_id;
      c.players = { player: this.players.player.clonePlayer(), bot: this.players.bot.clonePlayer() };
      c.hold = this.hold.clone();
      c.winner = this.winner; c.win_reason = this.win_reason;
      c.history = this.history.slice();
      c._excluded_draw_card_ids = new Set(this._excluded_draw_card_ids);
      c._draw_pool = this._draw_pool.slice();
      c._draw_weights = this._draw_weights.slice();
      return c;
    }
    inventory_view(player_id) {
      const result = [];
      const entries = this.players[player_id].inventory.entries;
      for (const card_id of Object.keys(entries).sort()) {
        const entry = entries[card_id];
        const card = this.cards[card_id];
        const sub = card.substance;
        result.push({
          card_id, name: card.name, card_type: card.card_type, element_label: card.element_label,
          description: card.description, risk_level: card.risk_level, display: card.display,
          formula: sub ? sub.display_formula : null,
          phase: sub ? sub.phase : null,
          category: sub ? sub.category : null,
          concentration: sub ? sub.concentration : null,
          molar_mass: sub ? sub.molar_mass : null,
          substance_id: card.substance_id,
          available_amount: entry.available_amount,
          amount_unit: entry.amount_unit,
          minimum_increment: entry.minimum_increment,
          draw_amount: entry.draw_amount,
          default_amount: entry.draw_amount,
          operation: card.operation,
          condition_name: card.condition_name,
        });
      }
      return result;
    }
    validate_action(player_id, action) {
      const player = this.players[player_id];
      const ids = action.all_card_ids();
      if (ids.length !== new Set(ids).size) throw new GameActionError('同一张卡牌不能重复使用');

      let substance_card = null, substance_moles = 0.0, substance_volume_l = 0.0;
      if (action.substance_card_id) {
        const card_id = action.substance_card_id;
        if (!player.has_card(card_id)) throw new GameActionError('物质不足：库存中没有该卡牌');
        substance_card = this.cards[card_id];
        if (substance_card.card_type !== 'substance') throw new GameActionError('该卡不是物质卡');
        if (substance_card.risk_level === 'forbidden') throw new GameActionError('该物质为 forbidden，不允许使用');
        if (action.substance_amount === null || action.substance_amount === undefined || action.substance_amount <= 0) throw new GameActionError('物质投入量必须大于 0');
        const unit = String(action.substance_unit || substance_card.amount_unit).trim().toLowerCase();
        let canonical_substance_amount;
        try {
          canonical_substance_amount = to_canonical_amount(substance_card, action.substance_amount, unit);
          validate_increment(substance_card, canonical_substance_amount);
        } catch (exc) {
          if (exc instanceof InventoryError) throw new GameActionError(String(exc.message));
          throw exc;
        }
        if (canonical_substance_amount > player.inventory.available(card_id) + 1e-6) {
          throw new GameActionError('库存不足：' + substance_card.name + ' 剩余 ' + pyG(player.inventory.available(card_id)) + ' ' + substance_card.amount_unit + '，本次需要 ' + pyG(canonical_substance_amount) + ' ' + substance_card.amount_unit);
        }
        const sub = substance_card.substance;
        let moles;
        try { moles = amountFromInput(action.substance_amount, unit, sub.molar_mass, sub.concentration); }
        catch (exc) { if (exc instanceof ValueError) throw new GameActionError(String(exc.message)); throw exc; }
        if (unit === 'ml' || unit === 'l') {
          const volume_l = unit === 'ml' ? mlToL(action.substance_amount) : action.substance_amount;
          if (volume_l > MAX_LIQUID_VOLUME_L + 1e-9) throw new GameActionError('液体体积超过容器上限 ' + pyG(MAX_LIQUID_VOLUME_L) + ' L');
          substance_volume_l = volume_l;
        }
        if (moles <= 0) throw new GameActionError('物质投入量换算结果必须大于 0');
        substance_moles = moles;
      }

      let operation_card = null;
      if (action.operation_card_id) {
        if (!player.has_card(action.operation_card_id)) throw new GameActionError('库存中没有该操作卡');
        operation_card = this.cards[action.operation_card_id];
        if (operation_card.card_type !== 'operation') throw new GameActionError('该卡不是操作卡');
      }
      if (action.operation_type === 'reintroduce') {
        if (action.operation_card_id) throw new GameActionError('重新投入暂存物不需要操作卡，仅消耗操作卡名额');
        if (this.beaker.get_storage(player_id).length === 0) throw new GameActionError('操作对象不存在：暂存区为空');
      } else if (action.operation_type) {
        throw new GameActionError('使用操作必须指定库存中的操作卡');
      }

      const condition_entries = [];
      for (const card_id of action.condition_card_ids) {
        if (!player.has_card(card_id)) throw new GameActionError('库存中没有该条件/催化剂卡');
        const card = this.cards[card_id];
        if (card.card_type !== 'condition' && card.card_type !== 'catalyst') throw new GameActionError('只有条件卡和催化剂卡可以作为附加条件使用');
        condition_entries.push([card, player_id]);
      }

      const uses_operation = operation_card !== null || action.operation_type === 'reintroduce';
      if (uses_operation && (player.no_operation_active || player.no_operation_next_round)) throw new GameActionError('高风险惩罚：本轮无法使用操作卡');

      const probe = this.beaker.clone();
      if (substance_card !== null) apply_substance_card(probe, substance_card, substance_moles, substance_volume_l, new MaterialLedger());
      this._apply_condition_cards(probe, condition_entries);
      if (operation_card !== null) {
        const params = (action.operation_params && Object.keys(action.operation_params).length) ? action.operation_params : this._default_operation_params(operation_card.operation);
        try { execute_operation(probe, player_id, operation_card.operation, params, new MaterialLedger(), this.round_no, this.cards); }
        catch (exc) { if (exc instanceof OperationError) throw new GameActionError(String(exc.message)); throw exc; }
      } else if (action.operation_type === 'reintroduce') {
        try {
          const params = (action.operation_params && Object.keys(action.operation_params).length) ? action.operation_params : {};
          execute_operation(probe, player_id, 'reintroduce', params, new MaterialLedger(), this.round_no);
        } catch (exc) { if (exc instanceof OperationError) throw new GameActionError(String(exc.message)); throw exc; }
      }
    }
    _apply_condition_cards(beaker, entries) {
      const messages = [];
      const thermal = entries.filter(p => THERMAL_CONDITIONS.indexOf(p[0].condition_name) >= 0);
      const others = entries.filter(p => THERMAL_CONDITIONS.indexOf(p[0].condition_name) < 0);
      const thermal_parts = [];
      for (const [card, source] of thermal) {
        const delta = card.condition_name === 'heated' ? BeakerState.HEAT_CARD_DELTA_C : BeakerState.COOL_CARD_DELTA_C;
        beaker.add_temperature_effect(card.id, delta, source, card.name, BeakerState.TEMPERATURE_EFFECT_ROUNDS);
        thermal_parts.push('[' + source + '] ' + card.name + ' ' + pyG(delta, undefined, true) + ' °C（余 ' + BeakerState.TEMPERATURE_EFFECT_ROUNDS + ' 轮）');
      }
      if (thermal_parts.length) messages.push('温度效果：' + thermal_parts.join('、') + '；最终温度 ' + pyG(beaker.temperature) + ' °C');
      for (const [card, source] of others) {
        if (!card.condition_name) continue;
        const rounds = card.card_type === 'catalyst' ? 1 : 2;
        beaker.set_condition(card.condition_name, rounds, source, false);
      }
      return messages;
    }
    _default_operation_params(operation) {
      if (operation === 'filter') return { targets: 'all', destination: 'store' };
      if (operation === 'dilute' || operation === 'evaporate' || operation === 'distill') return { volume_ml: new PyFloat(50.0) };
      if (operation === 'decant') return { fraction: 0.5 };
      if (operation === 'crystallize') return { salt: 'all' };
      return {};
    }
    _substance_to_moles_and_volume(card, amount, unit) {
      const sub = card.substance;
      let volume_l = 0.0;
      if (unit === 'ml' || unit === 'l') volume_l = unit === 'ml' ? mlToL(amount) : amount;
      const moles = amountFromInput(amount, unit, sub.molar_mass, sub.concentration);
      return [moles, volume_l];
    }
    _describe_action(player_id, action) {
      const parts = [];
      if (action.substance_card_id) {
        const card = this.cards[action.substance_card_id];
        parts.push('物质卡 ' + card.display + ' ' + pyG(action.substance_amount) + ' ' + action.substance_unit);
      }
      if (action.operation_card_id) {
        const card = this.cards[action.operation_card_id];
        const pstr = (action.operation_params && Object.keys(action.operation_params).length) ? pyRepr(action.operation_params) : '';
        parts.push('操作卡 ' + card.name + ' ' + pstr);
      } else if (action.operation_type === 'reintroduce') {
        parts.push('重新投入暂存物 ' + pyRepr(action.operation_params));
      }
      for (const card_id of action.condition_card_ids) parts.push('条件/催化剂 ' + this.cards[card_id].name);
      const summary = parts.length ? parts.join('；') : '本轮不出牌';
      this.players[player_id].last_action_summary = summary;
      return { player: player_id, summary };
    }
    _resolve(actions, tick) {
      const work = this.clone_for_simulation();
      const result = work._settle(actions, tick);
      if (tick) this._adopt(work);
      return result;
    }
    _adopt(other) {
      this.beaker = other.beaker;
      this.hold = other.hold;
      this.winner = other.winner;
      this.win_reason = other.win_reason;
      this.round_no = other.round_no;
      this.history = other.history;
      this.rng.setState(other.rng.getState());
      for (const pid of ['player', 'bot']) {
        const target = this.players[pid], source = other.players[pid];
        target.inventory = source.inventory;
        target.drawn_this_round = source.drawn_this_round;
        target.no_operation_active = source.no_operation_active;
        target.no_operation_next_round = source.no_operation_next_round;
        target.last_draw = source.last_draw;
        target.last_action_summary = source.last_action_summary;
      }
    }
    _settle(actions, tick) {
      if (tick === undefined) tick = true;
      for (const pid of ['player', 'bot']) this.validate_action(pid, actions[pid]);

      const ledger = new MaterialLedger();
      const state_before = this.beaker.clone();
      const substance_results = [];
      const operation_results = [];
      const revealed = {};
      const contributed_species = { player: new Set(), bot: new Set() };
      const consumed_cards = { player: [], bot: [] };

      for (const pid of ['player', 'bot']) revealed[pid] = this._describe_action(pid, actions[pid]);

      for (const pid of ['player', 'bot']) {
        const action = actions[pid];
        if (action.substance_card_id) {
          const card = this.cards[action.substance_card_id];
          const unit = String(action.substance_unit || card.amount_unit).toLowerCase();
          const [moles, volume_l] = this._substance_to_moles_and_volume(card, action.substance_amount, unit);
          const result = apply_substance_card(this.beaker, card, moles, volume_l, ledger);
          substance_results.push('[' + pid + '] ' + result.message);
          for (const y of card.substance.yields) contributed_species[pid].add(y.species);
        }
      }

      const condition_entries = [];
      for (const pid of ['player', 'bot']) {
        for (const card_id of actions[pid].condition_card_ids) {
          const card = this.cards[card_id];
          condition_entries.push([card, pid]);
          consumed_cards[pid].push(card_id);
        }
      }
      const condition_messages = this._apply_condition_cards(this.beaker, condition_entries);

      const op_order = (this.round_no % 2 === 1) ? ['player', 'bot'] : ['bot', 'player'];
      for (const pid of op_order) {
        const action = actions[pid];
        if (action.operation_card_id) {
          const card = this.cards[action.operation_card_id];
          const params = (action.operation_params && Object.keys(action.operation_params).length) ? action.operation_params : this._default_operation_params(card.operation);
          try {
            const result = execute_operation(this.beaker, pid, card.operation, params, ledger, this.round_no, this.cards);
            operation_results.push('[' + pid + '] ' + result.message);
            consumed_cards[pid].push(card.id);
          } catch (exc) {
            if (exc instanceof OperationError) operation_results.push('[' + pid + '] 操作被拒绝：' + exc.message);
            else throw exc;
          }
        } else if (action.operation_type === 'reintroduce') {
          const params = (action.operation_params && Object.keys(action.operation_params).length) ? action.operation_params : {};
          const result = execute_operation(this.beaker, pid, 'reintroduce', params, ledger, this.round_no, this.cards);
          operation_results.push('[' + pid + '] ' + result.message);
        }
      }

      const report = this.engine.resolve(this.beaker, ledger, this.round_no);
      for (const message of condition_messages) report.messages.push(message);
      this.ph_solver.solve(this.beaker);

      for (const flag of report.risk_flags) {
        if (flag.risk_level === 'high_risk' && flag.penalty === 'next_round_no_operation') {
          const reaction = this.engine.by_id[flag.reaction_id];
          for (const pid of ['player', 'bot']) {
            if (reaction.reactants.some(e => contributed_species[pid].has(e.species))) this.players[pid].no_operation_next_round = true;
          }
          report.messages.push('高风险标签触发：相关操作者下一轮无法使用操作卡');
        }
      }

      const [met, reasons] = this.task.evaluate(this.beaker);
      this.hold.update(met, this.task.hold_rounds);
      const task_status = { met_now: met, reasons, state: this.hold.state, hold_progress: this.hold.hold_progress, hold_rounds: this.task.hold_rounds };
      if (this.hold.state === 'won') {
        this.winner = this.attacker_id;
        this.win_reason = '进攻方完成任务「' + this.task.name + '」并维持 ' + this.task.hold_rounds + ' 回合';
      }

      MassBalanceValidator.validate_transition(state_before, this.beaker, ledger);

      for (const pid of ['player', 'bot']) {
        const action = actions[pid];
        const inventory = this.players[pid].inventory;
        for (const card_id of consumed_cards[pid]) inventory.consume(this.cards[card_id], 1.0);
        if (action.substance_card_id) {
          const card = this.cards[action.substance_card_id];
          const unit = String(action.substance_unit || card.amount_unit).toLowerCase();
          inventory.consume(card, to_canonical_amount(card, action.substance_amount, unit));
        }
      }

      if (tick) {
        this.round_no += 1;
        if (this.winner === null && this.round_no > this.max_rounds) {
          this.winner = this.defender_id;
          this.win_reason = '达到最大回合数 ' + this.max_rounds + '，防守方阻止任务获胜';
        }
        if (this.winner === null) {
          for (const pid of ['player', 'bot']) {
            const p = this.players[pid];
            p.no_operation_active = p.no_operation_next_round;
            p.no_operation_next_round = false;
            p.drawn_this_round = false;
            p.last_draw = null;
          }
          this.beaker.tick_conditions();
          this.beaker.tick_temperature_effects();
          this._auto_draw_round_start();
        }
      }

      const result = {
        round_no: tick ? this.round_no - 1 : this.round_no,
        actions: revealed,
        substance_results,
        operation_results,
        reaction_report: report,
        task_status,
        winner: this.winner,
        win_reason: this.win_reason,
        ph_display: this.beaker.ph ? this.beaker.ph.display : '暂不支持精确计算',
        conservation: '通过',
      };
      if (tick) this.history.push(result);
      return result;
    }
    submit_round(actions) {
      if (this.winner !== null) throw new GameActionError('对局已结束');
      return this._resolve(actions, true);
    }
    simulated_game(actions) {
      const clone = this.clone_for_simulation();
      const result = clone._settle(actions, false);
      return [clone, result];
    }
    simulate(actions) { return this.simulated_game(actions)[1]; }
    last_result() { return this.history.length ? this.history[this.history.length - 1] : null; }
    _storage_summary(items) {
      return items.map(it => ({ display: displayFormula(it.species), species: it.species, amount: it.amount, mass_g: it.mass_g }));
    }
    get display_round() { return Math.min(this.round_no, this.max_rounds); }
    state_dict() {
      const self = this;
      const bot = this.players.bot;
      return {
        round: this.display_round,
        round_no: this.round_no,
        max_rounds: this.max_rounds,
        seed: this.seed,
        human_role: this.human_role,
        attacker_id: this.attacker_id,
        defender_id: this.defender_id,
        winner: this.winner,
        win_reason: this.win_reason,
        task: this.task.to_dict(this.hold),
        draw_pool_excluded: Array.from(this._excluded_draw_card_ids).sort(),
        beaker: this.beaker.to_dict('player'),
        players: {
          player: {
            id: 'player', name: '玩家',
            role: this.attacker_id === 'player' ? '进攻方' : '防守方',
            card_count: this.players.player.inventory.card_count(),
            drawn_this_round: this.players.player.drawn_this_round,
            last_draw: this.players.player.last_draw ? Object.assign({}, this.players.player.last_draw) : null,
            last_action_summary: this.players.player.last_action_summary,
            storage_summary: this._storage_summary(this.beaker.get_storage('player')),
            inventory: this.inventory_view('player'),
            no_operation_active: this.players.player.no_operation_active,
            no_operation_next_round: this.players.player.no_operation_next_round,
          },
          bot: {
            id: 'bot', name: '机器人',
            role: this.attacker_id === 'bot' ? '进攻方' : '防守方',
            card_count: bot.inventory.card_count(),
            drawn_this_round: bot.drawn_this_round,
            last_draw: bot.last_draw ? { message: '摸牌 1 张', round: bot.last_draw.round } : null,
            last_action_summary: bot.last_action_summary,
            storage_summary: this._storage_summary(this.beaker.get_storage('bot')),
            no_operation_active: bot.no_operation_active,
            no_operation_next_round: bot.no_operation_next_round,
          },
        },
        hands: { player: this.inventory_view('player') },
        penalties: {
          player: { no_operation_active: this.players.player.no_operation_active, no_operation_next_round: this.players.player.no_operation_next_round },
          bot: { no_operation_active: bot.no_operation_active, no_operation_next_round: bot.no_operation_next_round },
        },
        last_round: Game._serialize_round(this.last_result()),
        history: this.history.slice(-12).map(r => Game._serialize_round(r)),
      };
    }
    static _serialize_round(result) {
      if (result === null || result === undefined) return null;
      return {
        round_no: result.round_no,
        actions: result.actions,
        substance_results: result.substance_results,
        operation_results: result.operation_results,
        reactions: result.reaction_report.to_dict(),
        task_status: result.task_status,
        winner: result.winner,
        win_reason: result.win_reason,
        ph_display: result.ph_display,
        conservation: result.conservation,
      };
    }
  }

  // ====================== bot.js ======================
  const DIFFICULTIES = ['easy', 'normal', 'hard'];
  const BOT_THERMAL_CONDITIONS = ['heated', 'cooled'];

  function is_empty_action(action) {
    return !action.substance_card_id && (action.substance_amount === null || action.substance_amount === undefined)
      && !action.substance_unit && !action.operation_card_id && !action.operation_type
      && Object.keys(action.operation_params || {}).length === 0
      && (!action.condition_card_ids || action.condition_card_ids.length === 0);
  }

  class Bot {
    constructor(difficulty, seed) {
      if (difficulty === undefined || difficulty === null) difficulty = 'normal';
      if (DIFFICULTIES.indexOf(difficulty) < 0) throw new ValueError('未知难度: ' + difficulty);
      this.difficulty = difficulty;
      this.rng = new SeededRNG(seed === undefined ? null : seed);
      this.last_decision = {};
    }
    static _opponent_of(player_id) { return player_id === 'bot' ? 'player' : 'bot'; }
    choose_action(game, player_id) {
      if (player_id === undefined) player_id = 'bot';
      const opponent_id = Bot._opponent_of(player_id);
      const role = player_id === game.attacker_id ? '进攻方' : '防守方';
      const candidates = this._enumerate_actions(game, player_id);
      const enumerated_count = candidates.length;
      const enumerated_keys = new Set(candidates.map(a => this._action_key(a)));
      let expanded_count = 0;
      const rejected = new Map();
      const bump = (k) => rejected.set(k, (rejected.get(k) || 0) + 1);

      const try_score = (action) => {
        try {
          game.validate_action(player_id, action);
          const acts = {}; acts[player_id] = action; acts[opponent_id] = Action.empty();
          const [after_game, result] = game.simulated_game(acts);
          return { action, score: this._evaluate(game, after_game, result, player_id, action), result, after_game };
        } catch (exc) {
          const nm = (exc && exc.name) ? exc.name : 'Error';
          if (nm === 'GameActionError' || nm === 'ConservationError' || nm === 'ValueError'
              || nm === 'OperationError' || nm === 'InventoryError' || nm === 'SpeciesParseError') {
            bump(nm + ': ' + (exc.message || String(exc)));
            return null;
          }
          throw exc;
        }
      };

      const scored = [];
      for (const action of candidates) {
        const item = try_score(action);
        if (item !== null) scored.push(item);
      }
      const cmpScored = (x, y) => {
        if (x.score !== y.score) return y.score - x.score;
        const ka = this._action_key(x.action), kb = this._action_key(y.action);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      };

      if (scored.length === 0) {
        const chars = Array.from(rejected.entries()).sort((a, b) => b[1] - a[1]).slice(0, 3);
        const top_reasons = chars.length ? chars.map(([k, c]) => k + ' ×' + c).join('；') : '库存为空';
        const reason = '[Bot/' + this.difficulty + '/' + role + '] 第 ' + game.round_no + ' 轮不出牌：初始枚举 '
          + enumerated_count + ' 个候选，无合法行动。原因：' + top_reasons
          + '（模拟范围：仅机器人单方行动，对手视为不出牌）';
        this._record_decision(game, player_id, role, Action.empty(), null, null, enumerated_count, 0, enumerated_count, 0, reason);
        return Action.empty();
      }

      scored.sort(cmpScored);
      let top = scored.slice(0, 8);

      if (this.difficulty !== 'easy') {
        const expanded = this._expand(game, player_id, top);
        expanded_count = expanded.length;
        for (const action of expanded) {
          const key = this._action_key(action);
          if (enumerated_keys.has(key)) continue;
          enumerated_keys.add(key);
          const item = try_score(action);
          if (item !== null) scored.push(item);
        }
        scored.sort(cmpScored);
        top = scored.slice(0, 10);
      }

      const legal_count = scored.length;
      const total_candidates = enumerated_keys.size;

      let best = top[0];
      if (this.difficulty === 'hard') {
        let best_score = -Infinity;
        for (const candidate of top) {
          let after_game, result;
          try {
            const acts = {}; acts[player_id] = candidate.action; acts[opponent_id] = Action.empty();
            [after_game, result] = game.simulated_game(acts);
          } catch (e) { continue; }
          const replies = this._enumerate_actions(after_game, opponent_id, 10);
          let worst = this._evaluate(game, after_game, result, player_id, candidate.action);
          for (const reply of replies) {
            try {
              after_game.validate_action(opponent_id, reply);
              const acts2 = {}; acts2[player_id] = Action.empty(); acts2[opponent_id] = reply;
              const [next_game, next_result] = after_game.simulated_game(acts2);
              worst = Math.min(worst, this._evaluate(game, next_game, next_result, player_id, reply));
            } catch (e) { continue; }
          }
          if (worst > best_score) { best_score = worst; best = candidate; }
        }
      }

      const goal = role === '进攻方' ? '优先完成任务' : '优先阻止任务/破坏目标产物';
      const detail = this._decision_details(game, best.after_game || game, best.result, player_id, role);
      let extra = '';
      if (is_empty_action(best.action)) extra = '；虽有合法行动，但其评分均不优于不出牌（避免替对手推进任务或空耗卡牌）';
      const reason = '[Bot/' + this.difficulty + '/' + role + '] 第 ' + game.round_no + ' 轮选择「' + this._describe(best.action, game)
        + '」：' + goal + '「' + game.task.name + '」；' + detail + '；评分 ' + pyFixed(best.score, 2)
        + '，初始枚举 ' + enumerated_count + ' 个候选，扩展新增 ' + expanded_count + ' 个，共 ' + total_candidates
        + ' 个，通过校验 ' + legal_count + ' 个' + extra + '（模拟范围：仅机器人单方行动，对手视为不出牌，非实际结算结果）';
      this._record_decision(game, player_id, role, best.action, best.score, best.result,
        enumerated_count, expanded_count, total_candidates, legal_count, reason);
      return best.action;
    }
    _describe(action, game) {
      const parts = [];
      if (action.substance_card_id) {
        const card = game.cards[action.substance_card_id];
        parts.push('投入 ' + card.display + ' ' + pyG(action.substance_amount) + ' ' + action.substance_unit);
      }
      if (action.operation_card_id) parts.push('操作 ' + game.cards[action.operation_card_id].name);
      else if (action.operation_type === 'reintroduce') parts.push('重新投入暂存物');
      if (action.condition_card_ids && action.condition_card_ids.length) {
        parts.push('条件 ' + action.condition_card_ids.map(cid => game.cards[cid].name).join('、'));
      }
      return parts.length ? parts.join('；') : '不出牌';
    }
    _decision_details(before, after, result, player_id, role) {
      const deltas = [];
      for (const target of after.task.targets) {
        const b = this._target_amount(before.beaker, target);
        const a = this._target_amount(after.beaker, target);
        if (Math.abs(a - b) > EPS || (target.minimum_amount > 0 && a >= target.minimum_amount)) {
          deltas.push(target.display + ' ' + pyFixed(b, 4) + '→' + pyFixed(a, 4) + ' mol');
        }
      }
      const notes = [];
      if (deltas.length) notes.push('目标变化 ' + deltas.join('，'));
      if (result !== null && result !== undefined) {
        const applied = result.reaction_report.applied.map(a => a.reaction_id);
        if (applied.length) notes.push('触发反应 ' + applied.join('、'));
        if (result.reaction_report.risk_flags.length) notes.push('风险 ' + result.reaction_report.risk_flags.map(f => f.risk_level).join('、'));
      }
      if (before.hold.state !== after.hold.state) notes.push('维持状态 ' + before.hold.state + '→' + after.hold.state);
      else if (before.hold.hold_progress !== after.hold.hold_progress) notes.push('维持进度 ' + before.hold.hold_progress + '→' + after.hold.hold_progress);
      if (!notes.length) notes.push('烧杯状态无显著变化');
      return notes.join('；');
    }
    _record_decision(game, player_id, role, action, score, result, enumerated, expanded, total, legal, reason) {
      this.last_decision = {
        player_id, role, difficulty: this.difficulty,
        round_no: game.round_no, task_id: game.task.task_id,
        action_summary: this._describe(action, game),
        is_empty: is_empty_action(action),
        score: score,
        candidates: enumerated,
        enumerated_candidates: enumerated,
        expanded_candidates: expanded,
        total_candidates: total,
        legal_candidates: legal,
        simulation_scope: '仅模拟机器人单方行动，对手视为不出牌；不代表实际结算结果',
        reason: reason,
        reactions: result ? result.reaction_report.applied.map(a => a.reaction_id) : [],
      };
    }
    _action_key(action) {
      const params = pyItemsSortedRepr(action.operation_params || {});
      const sid = action.substance_card_id === null || action.substance_card_id === undefined ? 'None' : action.substance_card_id;
      const samt = (action.substance_amount === null || action.substance_amount === undefined) ? 'None' : String(action.substance_amount);
      const sunit = (action.substance_unit === null || action.substance_unit === undefined) ? 'None' : action.substance_unit;
      const oid = action.operation_card_id === null || action.operation_card_id === undefined ? 'None' : action.operation_card_id;
      const otype = action.operation_type === null || action.operation_type === undefined ? 'None' : action.operation_type;
      const conds = '[' + (action.condition_card_ids || []).map(c => "'" + c + "'").join(', ') + ']';
      return sid + ':' + samt + ':' + sunit + '|' + oid + ':' + otype + ':' + params + '|' + conds;
    }
    _inventory_cards(game, player_id) {
      const result = {};
      const entries = game.players[player_id].inventory.entries;
      for (const card_id of Object.keys(entries)) {
        const entry = entries[card_id];
        if (entry.available_amount > 0 && card_id in game.cards) result[card_id] = [game.cards[card_id], entry.available_amount];
      }
      return result;
    }
    _substance_amounts(card, available) {
      const step = card.minimum_increment;
      const max_steps = Math.trunc(available / step + 1e-6);
      if (max_steps <= 0) return [];
      const desired_steps = new Set();
      for (const target of [card.draw_amount, available, available * 0.5]) {
        desired_steps.add(Math.min(max_steps, Math.max(1, pyRoundInt(target / step))));
      }
      for (const fraction of [0.25, 0.5, 1.0]) {
        desired_steps.add(Math.min(max_steps, Math.max(1, Math.trunc(max_steps * fraction))));
      }
      const amounts = [];
      const steps_sorted = Array.from(desired_steps).sort((a, b) => a - b);
      for (const steps of steps_sorted) {
        const amount = pyRound(steps * step, 6);
        if (amount <= available + 1e-6 && amount > 0) {
          try {
            validate_increment(card, amount);
            to_canonical_amount(card, amount, card.amount_unit);
            amounts.push(amount);
          } catch (e) { continue; }
        }
      }
      return amounts;
    }
    _enumerate_operations(game, player_id) {
      const ops = [];
      for (const [card_id, pair] of Object.entries(this._inventory_cards(game, player_id))) {
        const card = pair[0];
        if (card.card_type !== 'operation') continue;
        const op = card.operation;
        let param_sets;
        if (op === 'filter') param_sets = [{ targets: 'all', destination: 'store' }, { targets: 'all', destination: 'discard' }];
        else if (op === 'dilute' || op === 'evaporate' || op === 'distill') param_sets = [{ volume_ml: new PyFloat(50.0) }, { volume_ml: new PyFloat(100.0) }];
        else if (op === 'decant') param_sets = [{ fraction: 0.5 }];
        else if (op === 'crystallize') param_sets = [{ salt: 'all' }];
        else param_sets = [{}];
        for (const params of param_sets) ops.push(new Action({ operation_card_id: card_id, operation_params: params }));
      }
      const storage = game.beaker.get_storage(player_id);
      for (let index = 0; index < storage.length; index++) {
        ops.push(new Action({ operation_type: 'reintroduce', operation_params: { storage_index: index } }));
      }
      return ops;
    }
    _condition_options(game, player_id) {
      const options = [[]];
      const seen = new Set();
      for (const [card_id, pair] of Object.entries(this._inventory_cards(game, player_id))) {
        const card = pair[0];
        if ((card.card_type === 'condition' || card.card_type === 'catalyst') && !seen.has(card.condition_name)) {
          seen.add(card.condition_name);
          options.push([card_id]);
        }
      }
      return options.slice(0, 6);
    }
    _enumerate_actions(game, player_id, limit) {
      const actions = [Action.empty()];
      for (const [card_id, pair] of Object.entries(this._inventory_cards(game, player_id))) {
        const card = pair[0], available = pair[1];
        if (card.card_type === 'substance') {
          for (const amount of this._substance_amounts(card, available)) {
            actions.push(new Action({ substance_card_id: card_id, substance_amount: amount, substance_unit: card.amount_unit }));
          }
        }
      }
      for (const op of this._enumerate_operations(game, player_id)) actions.push(op);
      return (limit !== undefined && limit !== null) ? actions.slice(0, limit) : actions;
    }
    _operation_type(action, game) {
      if (action.operation_card_id) return game.cards[action.operation_card_id].operation;
      return action.operation_type;
    }
    _is_thermal_condition(card_ids, game) {
      return card_ids.some(cid => BOT_THERMAL_CONDITIONS.indexOf(game.cards[cid].condition_name) >= 0);
    }
    _expand(game, player_id, top) {
      const conditions = this._condition_options(game, player_id).slice(1);
      const ops = this._enumerate_operations(game, player_id);
      const expanded = [];
      for (const scored of top) {
        const base = scored.action;
        const base_operation = this._operation_type(base, game);
        for (const cond of conditions) {
          if (SELF_CONTAINED_OPERATIONS.indexOf(base_operation) >= 0) continue;
          expanded.push(new Action({
            substance_card_id: base.substance_card_id, substance_amount: base.substance_amount, substance_unit: base.substance_unit,
            operation_card_id: base.operation_card_id, operation_type: base.operation_type,
            operation_params: Object.assign({}, base.operation_params), condition_card_ids: cond,
          }));
        }
        for (const op of ops) {
          if (op.operation_card_id && base.operation_card_id) continue;
          if (op.operation_type && base.operation_type) continue;
          expanded.push(new Action({
            substance_card_id: base.substance_card_id, substance_amount: base.substance_amount, substance_unit: base.substance_unit,
            operation_card_id: op.operation_card_id, operation_type: op.operation_type,
            operation_params: Object.assign({}, op.operation_params),
            condition_card_ids: base.condition_card_ids.slice(),
          }));
        }
      }
      for (const cond of conditions) {
        for (const op of ops.slice(0, 4)) {
          const op_type = this._operation_type(op, game);
          if (SELF_CONTAINED_OPERATIONS.indexOf(op_type) >= 0 && this._is_thermal_condition(cond, game)) continue;
          expanded.push(new Action({
            operation_card_id: op.operation_card_id, operation_type: op.operation_type,
            operation_params: Object.assign({}, op.operation_params), condition_card_ids: cond,
          }));
        }
      }
      return expanded;
    }
    _target_amount(beaker, target) { return target.amount_in(beaker); }
    _relevant_reactant_bonus(game, action, bot_id) {
      if (!action.substance_card_id) return 0.0;
      const card = game.cards[action.substance_card_id];
      if (!card || !card.substance) return 0.0;
      const added = new Set(card.substance.yields.map(y => y.species + AGG_SEP + y.phase));
      const is_attacker = bot_id === game.attacker_id;
      let bonus = 0.0;
      for (const target of game.task.targets) {
        if (target.minimum_amount <= 0) continue;
        const key = target.species + AGG_SEP + target.required_phase;
        if (added.has(key)) continue;
        for (const reaction of game.reactions) {
          if (reaction.risk_level === 'forbidden' || !reaction.conditions.is_satisfied(game.beaker)) continue;
          const reactants = reaction.reactants.map(e => e.species + AGG_SEP + e.phase);
          const shares = reactants.some(k => added.has(k));
          if (is_attacker) {
            const products = reaction.products.map(e => e.species + AGG_SEP + e.phase);
            if (products.indexOf(key) >= 0 && shares) { bonus += 1.0; break; }
          } else {
            if (reactants.indexOf(key) >= 0 && shares) { bonus += 1.0; break; }
          }
        }
      }
      return Math.min(bonus, 2.0);
    }
    _evaluate(before, after, result, bot_id, action) {
      const task = after.task;
      const is_attacker = bot_id === after.attacker_id;
      let score = 0.0;

      let progress_sum = 0.0;
      for (const target of task.targets) {
        const amount = this._target_amount(after.beaker, target);
        if (target.minimum_amount > 0) progress_sum += Math.min(amount / target.minimum_amount, 1.5);
        if (target.maximum_amount !== null && amount > target.maximum_amount) {
          progress_sum -= Math.min((amount - target.maximum_amount) / target.maximum_amount, 2.0) * 0.5;
        }
      }
      if (task.require_clear_solution && (Object.keys(after.beaker.precipitates).length > 0 || Object.keys(after.beaker.unreacted_solids).length > 0)) progress_sum -= 0.5;
      for (const cond of task.environmental_conditions) if (!after.beaker.condition_active(cond)) progress_sum -= 0.3;
      for (const cond of task.forbidden_conditions) if (after.beaker.condition_active(cond)) progress_sum -= 0.5;

      const sign = is_attacker ? 1.0 : -1.0;
      score += sign * progress_sum * 10.0;

      for (const target of task.targets) {
        const before_amount = this._target_amount(before.beaker, target);
        const after_amount = this._target_amount(after.beaker, target);
        const delta = after_amount - before_amount;
        if (target.minimum_amount > 0) {
          score += sign * delta / target.minimum_amount * 6.0;
          if (is_attacker && before_amount < target.minimum_amount && target.minimum_amount <= after_amount) score += 12.0;
          if (!is_attacker && before_amount >= target.minimum_amount) {
            if (after_amount < target.minimum_amount) score += 20.0;
            else if (after_amount < before_amount - EPS) score += 10.0 * Math.min(1.0, (before_amount - after_amount) / target.minimum_amount);
          }
        }
        if (target.maximum_amount !== null) {
          score -= sign * Math.max(delta, 0.0) / Math.max(target.maximum_amount, 1e-6) * 4.0;
        }
      }

      if (after.hold.state === 'won') score += is_attacker ? 500.0 : -500.0;
      score += sign * after.hold.hold_progress * 14.0;
      if (after.hold.state === 'achieved' && before.hold.state === 'pending') score += sign * 5.0;
      if (!is_attacker && before.hold.state === 'achieved' && after.hold.state === 'pending') score += 25.0;

      if (result.reaction_report.gas_escapes.length > 0) score -= 0.5;
      if (result.reaction_report.overflow.length > 0) score -= 4.0;
      if (result.reaction_report.risk_flags.length > 0) score -= 8.0;
      if (result.reaction_report.blocked_forbidden.length > 0) score -= 5.0;
      if (Object.keys(after.beaker.precipitates).length + Object.keys(after.beaker.unreacted_solids).length > 3) score -= 0.5;

      if (action !== null && action !== undefined) {
        score += this._relevant_reactant_bonus(after, action, bot_id);
        const uses_aux = !!(action.condition_card_ids.length > 0 || action.operation_card_id || action.operation_type);
        if (uses_aux && result.reaction_report.applied.length === 0) {
          let newly_forbidden = false;
          for (const c of task.forbidden_conditions) {
            if (after.beaker.condition_active(c) && !before.beaker.condition_active(c)) { newly_forbidden = true; break; }
          }
          if (!newly_forbidden) score -= 1.5;
        }
      }
      return score;
    }
  }

  // ====================== 本地 API（对应 src/web/server.py 的等价移植，无网络请求） ======================
  const LocalServer = {
    _game: null,
    _bot: null,
    _getGame() {
      if (this._game === null) {
        this._game = new Game({ seed: 2026, task_id: 'T01' });
        this._bot = new Bot('normal', 2026);
      }
      return this._game;
    },
    _statePayload() {
      const game = this._getGame();
      const payload = game.state_dict();
      payload.bot_debug = this._bot ? this._bot.last_decision : null;
      return payload;
    },
    get(path) {
      if (path === '/api/state' || path === '/api/new') return this._statePayload();
      if (path === '/api/catalog') {
        const game = this._getGame();
        return {
          tasks: Object.values(game.tasks).map(t => t.to_dict()),
          reactions: game.reactions.map(r => r.display_equation()),
          card_count: Object.keys(game.cards).length,
        };
      }
      throw new ValueError('未知路径');
    },
    post(path, data) {
      data = data || {};
      if (path === '/api/new') {
        const seed_raw = data.seed;
        let seed = null;
        if (seed_raw !== undefined && seed_raw !== null && seed_raw !== '') {
          const parsed = parseInt(seed_raw, 10);
          if (!Number.isFinite(parsed)) throw new ValueError('随机种子必须是整数');
          seed = parsed;
        }
        const task_id = data.task_id !== undefined ? data.task_id : 'T01';
        const human_role = data.human_role !== undefined ? data.human_role : 'attacker';
        this._game = new Game({ seed, task_id, human_role });
        this._bot = new Bot('normal', seed);
        return this._statePayload();
      }
      if (path === '/api/draw') throw new ValueError('v0.1.2 已取消手动摸牌，每回合开始时双方各自动获得 1 张牌');
      if (path === '/api/submit') {
        const game = this._getGame();
        if (game.winner !== null) throw new ValueError('对局已结束，请开始新对局');
        const human_action = new Action({
          substance_card_id: data.substance_card_id,
          substance_amount: data.substance_amount,
          substance_unit: data.substance_unit,
          operation_card_id: data.operation_card_id,
          operation_type: data.operation_type,
          operation_params: data.operation_params,
          condition_card_ids: data.condition_card_ids,
        });
        game.validate_action('player', human_action);
        const bot_action = this._bot.choose_action(game, 'bot');
        game.submit_round({ player: human_action, bot: bot_action });
        return this._statePayload();
      }
      throw new ValueError('未知接口');
    },
  };

  // ====================== 导出 ======================
  const BeakerCore = {
    VERSION: '0.1.3',
    Game, Bot, Action, BeakerState, ReactionEngine, EquilibriumSolver, MaterialLedger,
    MassBalanceValidator, PlayerInventory, HoldProgress, SeededRNG, LocalServer,
    parseSpecies, displayFormula, speciesKey, loadCardsFromData, loadReactionsFromData, loadTasksFromData,
    pyFixed, pyG, pyRound,
  };
  G.BeakerCore = BeakerCore;
  if (typeof module !== 'undefined' && module.exports) module.exports = BeakerCore;
})();

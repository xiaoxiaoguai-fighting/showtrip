export function priceNum(value) {
  const text = String(value ?? "").replace(/[¥￥,\s]/g, "");
  const match = text.match(/^(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const fuzzyDigits = (text.match(/x/gi) || []).length;
  return fuzzyDigits
    ? Number.parseInt(match[1], 10) * 10 ** fuzzyDigits
    : Number(match[1]);
}

export const isFuzzyPrice = (value) => /x/i.test(String(value ?? ""));

export function assertValidDate(dateStr, fieldName) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new Error(`${fieldName} 必须是 YYYY-MM-DD`);
  }
  const date = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== dateStr) {
    throw new Error(`${fieldName} 不是有效日期`);
  }
}

export function addDays(dateStr, days) {
  assertValidDate(dateStr, "date");
  const date = new Date(`${dateStr}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function isEventProduct(info) {
  const text = [info?.title, info?.name, info?.category, info?.type, info?.pk, info?.productId]
    .filter(Boolean)
    .join(" ");
  if (/一日游|景点|景区门票|观光|酒店|住宿|跟团游/.test(text)) return false;
  if (/(?:^|\s)(?:hotel|poi)_/i.test(text)) return false;
  return /演唱会|音乐会|话剧|音乐剧|舞台剧|脱口秀|相声|歌剧|舞剧|巡演|演出|livehouse|音乐节|赛事|比赛|展览/i.test(text);
}

function dateTimeMs(value) {
  const match = String(value ?? "").match(
    /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/,
  );
  if (!match) return null;
  const [, date, hourText, minuteText, secondText] = match;
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText ?? 0);
  if (hour > 23 || minute > 59 || second > 59) return null;
  try {
    assertValidDate(date, "dateTime");
  } catch {
    return null;
  }
  return Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
    hour,
    minute,
    second,
  );
}

export function isTransportFeasible(candidate, context) {
  const direction = candidate?.direction;
  if (direction !== "outbound" && direction !== "return") {
    return { ok: false, reason: "交通方向无效，仅支持 outbound 或 return" };
  }
  assertValidDate(context?.showDate, "showDate");
  const isOutbound = direction === "outbound";
  const timeMs = dateTimeMs(isOutbound ? candidate?.arrDateTime : candidate?.depDateTime);
  if (timeMs === null) return { ok: false, reason: "交通时间缺失或格式无效" };

  if (!isOutbound) {
    const earliestReturnMs = Date.parse(`${addDays(context.showDate, 1)}T00:00:00Z`);
    return timeMs >= earliestReturnMs
      ? { ok: true, reason: "返程日期不早于演出次日" }
      : { ok: false, reason: "散场当晚返程不可行，需在演出次日或之后出发" };
  }

  const hasShowTime = context.showTime !== null
    && context.showTime !== undefined
    && context.showTime !== "";
  if (!hasShowTime) {
    const arrivalDate = String(candidate.arrDateTime).slice(0, 10);
    return arrivalDate === addDays(context.showDate, -1)
      ? { ok: true, reason: "开演前到达缓冲充足" }
      : { ok: false, reason: "未知开演时间，需在演出日前一天到达" };
  }

  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(context.showTime)) {
    return { ok: false, reason: "开演时间格式无效" };
  }
  const showMs = Date.parse(`${context.showDate}T${context.showTime}:00Z`);
  return timeMs <= showMs - 3 * 60 * 60 * 1000
    ? { ok: true, reason: "开演前到达缓冲充足" }
    : { ok: false, reason: "去程到达晚于开演前3小时" };
}

function readQuantity(source, field, defaultValue, minimum) {
  const value = source[field] === undefined ? defaultValue : source[field];
  if (!Number.isInteger(value) || value < minimum) {
    throw new RangeError(`${field} 必须为不小于${minimum}的整数`);
  }
  return value;
}

export function buildBudget(input) {
  const source = input ?? {};
  const travelers = readQuantity(source, "travelers", 1, 1);
  const days = readQuantity(source, "days", 1, 1);
  const hotelNights = readQuantity(source, "hotelNights", 0, 0);
  const rows = [];
  const pending = [];

  const addRow = (item, rawPrice, quantity) => {
    const unitPrice = priceNum(rawPrice);
    const fuzzy = unitPrice !== null && isFuzzyPrice(rawPrice);
    const subtotal = unitPrice === null ? null : unitPrice * quantity;
    if (unitPrice === null) pending.push(item);
    rows.push({ item, unitPrice, quantity, subtotal, fuzzy });
  };

  addRow("演出门票", source.ticketPrice, travelers);
  addRow("去程交通", source.outboundPrice, travelers);
  addRow("返程交通", source.returnPrice, travelers);
  addRow("住宿", source.hotelPrice, hotelNights);
  const attractions = Array.isArray(source.attractions) ? source.attractions : [];
  for (const attraction of attractions) {
    const name = String(attraction?.name ?? "").trim() || "未命名景点";
    const rawPrice = attraction?.freePoiStatus === "FREE"
      ? 0
      : attraction?.ticketInfo?.price;
    addRow(`景点门票：${name}`, rawPrice, travelers);
  }
  addRow("餐饮", 100, travelers * days);
  addRow("市内交通", 50, travelers * days);

  return {
    rows,
    knownTotal: rows.reduce(
      (total, row) => row.subtotal === null ? total : total + row.subtotal,
      0,
    ),
    pending,
    fuzzy: rows.some((row) => row.fuzzy),
  };
}

export function rankEventPlans(plans) {
  const ranked = plans.map((plan, index) => {
    let budget;
    try {
      budget = buildBudget(plan.budget ?? plan);
      assertValidDate(plan.showDate, "showDate");
      const transport = Array.isArray(plan.transport)
        ? plan.transport
        : [plan.outbound, plan.return].filter(Boolean);
      const outboundCount = transport.filter(
        (candidate) => candidate?.direction === "outbound",
      ).length;
      const returnCount = transport.filter(
        (candidate) => candidate?.direction === "return",
      ).length;
      const reasons = [];
      if (outboundCount === 0) reasons.push("缺少去程交通");
      if (returnCount === 0) reasons.push("缺少返程交通");
      if (outboundCount > 1) reasons.push("去程交通重复");
      if (returnCount > 1) reasons.push("返程交通重复");
      for (const candidate of transport) {
        const result = isTransportFeasible(candidate, plan);
        if (!result.ok) reasons.push(result.reason);
      }
      const value = {
        ...plan,
        budget,
        knownTotal: budget.knownTotal,
        pending: [...budget.pending],
        fuzzy: budget.fuzzy,
        budgetComplete: budget.pending.length === 0,
        ...(reasons.length ? { reason: reasons.join("；") } : {}),
      };
      return { index, ok: reasons.length === 0, value };
    } catch (error) {
      const value = {
        ...plan,
        ...(budget ? {
          budget,
          knownTotal: budget.knownTotal,
          pending: [...budget.pending],
          fuzzy: budget.fuzzy,
        } : { pending: [] }),
        budgetComplete: budget ? budget.pending.length === 0 : false,
        reason: error instanceof Error ? error.message : String(error),
      };
      return { index, ok: false, value };
    }
  });

  const feasible = ranked
    .filter((entry) => entry.ok)
    .sort((a, b) => Number(b.value.budgetComplete) - Number(a.value.budgetComplete)
      || a.value.knownTotal - b.value.knownTotal
      || a.index - b.index)
    .map((entry) => entry.value);
  const excluded = ranked.filter((entry) => !entry.ok).map((entry) => entry.value);
  return { feasible, excluded };
}

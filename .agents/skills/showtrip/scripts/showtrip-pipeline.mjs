#!/usr/bin/env node
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  addDays,
  assertValidDate,
  buildBudget,
  isEventProduct,
  isFuzzyPrice,
  isTransportFeasible,
  priceNum,
} from "./showtrip-core.mjs";

const run = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const localBin = fileURLToPath(new URL("../../../../node_modules/.bin", import.meta.url));

const systemMessages = [];
let cacheDirectory = "";
let replayDirectory = "";

function collectSystemMessage(response) {
  const message = String(response?.systemMessage ?? "").trim();
  if (message && !systemMessages.includes(message)) systemMessages.push(message);
}

function cacheFile(directory, command, args) {
  const hash = createHash("sha256").update(JSON.stringify({ command, args })).digest("hex");
  return join(directory, `${command}-${hash}.json`);
}

function replay(command, args) {
  const file = cacheFile(replayDirectory, command, args);
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") {
      throw new Error(`FlyAI 回放缺少缓存：${command}（${file}）`);
    }
    throw error;
  }
  const response = JSON.parse(raw);
  if (response?.status !== 0) {
    throw new Error(`FlyAI 回放缓存状态无效：${command}（status=${response?.status ?? "缺失"}）`);
  }
  return response;
}

async function flyai(command, args) {
  if (replayDirectory) return replay(command, args);
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const { stdout } = await run("flyai", [command, ...args], {
        timeout: 60_000,
        env: { ...process.env, PATH: `${process.env.PATH}:${localBin}` },
      });
      const response = JSON.parse(stdout);
      if (response?.status === 0) {
        if (cacheDirectory) {
          mkdirSync(cacheDirectory, { recursive: true });
          writeFileSync(cacheFile(cacheDirectory, command, args), stdout);
        }
        return response;
      }
      lastError = new Error(`返回状态 status=${response?.status ?? "缺失"}`);
    } catch (error) {
      lastError = error;
    }
    if (attempt < 2) await sleep(2500 * (attempt + 1));
  }
  const detail = String(lastError?.stderr || lastError?.message || lastError || "未知错误").trim();
  throw new Error(`FlyAI 命令阶段 ${command} 失败（3 次尝试已耗尽）：${detail}`);
}

const optionNames = new Set([
  "event",
  "from",
  "show-date",
  "city",
  "show-time",
  "venue",
  "depart-date",
  "return-date",
  "budget",
  "cache-dir",
  "replay-dir",
]);

function parseOptions(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith("--")) throw new Error(`不支持位置参数：${argument}`);
    const name = argument.slice(2);
    if (!optionNames.has(name)) throw new Error(`未知参数：${argument}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${argument} 缺少值`);
    options[name] = value;
    index += 1;
  }
  for (const required of ["event", "from", "show-date"]) {
    if (!options[required]) throw new Error(`--${required} 为必填参数`);
  }
  for (const field of ["show-date", "depart-date", "return-date"]) {
    if (options[field]) assertValidDate(options[field], `--${field}`);
  }
  options.departDate = options["depart-date"] ?? addDays(options["show-date"], -1);
  options.returnDate = options["return-date"] ?? addDays(options["show-date"], 1);
  if (options.departDate > options["show-date"]) {
    throw new Error("--depart-date 不能晚于 --show-date");
  }
  if (options.returnDate <= options["show-date"]) {
    throw new Error("--return-date 必须晚于 --show-date，散场当晚不作为默认返程时间");
  }
  if (options["show-time"] && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(options["show-time"])) {
    throw new Error("--show-time 必须是 HH:mm");
  }
  if (options.budget !== undefined) {
    const budget = Number(options.budget);
    if (!Number.isFinite(budget) || budget <= 0) throw new Error("--budget 必须是正数");
  }
  return options;
}

const pick = (list, count) => (Array.isArray(list) ? list : []).slice(0, count).filter(Boolean);
const normalize = (value) => String(value ?? "")
  .toLowerCase()
  .replace(/[\s·・\-—_「」【】]/g, "");
const eventKeyword = (value) => normalize(
  String(value).replace(/演唱会|音乐会|门票|演出|巡演|live/gi, ""),
);
const cityOf = (info) => {
  const title = String(info?.title ?? "");
  return title.match(/【(.+?)】/)?.[1] ?? title.match(/^([^·]+)·/)?.[1] ?? "";
};
const firstSegment = (item) => item?.journeys?.[0]?.segments?.[0] ?? {};
const lastSegment = (item) => item?.journeys?.[0]?.segments?.at(-1) ?? {};

function fullTitleMatches(info, query) {
  const normalizedQuery = normalize(query);
  const title = String(info?.title ?? "");
  return Boolean(normalizedQuery) && [
    title,
    title.replace(/^【.+?】/, ""),
  ].some((value) => normalize(value) === normalizedQuery);
}

function eventDate(info) {
  const fields = ["showDate", "eventDate", "performanceDate", "startDate", "date"];
  const values = [
    ...fields.map((field) => info?.[field]),
    info?.title,
  ].filter(Boolean);
  for (const value of values) {
    const match = String(value).match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/);
    if (match) {
      return `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
    }
  }
  return "";
}

function eventVenue(info) {
  return ["venueName", "venue", "location", "address"]
    .map((field) => info?.[field])
    .find((value) => typeof value === "string" && value.trim()) ?? "";
}

function venueMatches(info, venue) {
  const actual = normalize(eventVenue(info));
  const expected = normalize(venue);
  return Boolean(actual && expected) && actual.includes(expected);
}

function selectTargetEvent(matches, options) {
  if (matches.length === 1) {
    const [event] = matches;
    const date = eventDate(event);
    if (date && date !== options["show-date"]) {
      throw new Error(`唯一匹配场次日期冲突：返回日期为 ${date}，用户指定为 ${options["show-date"]}，请核对后重新指定`);
    }
    const venue = eventVenue(event);
    if (options.venue && venue && !venueMatches(event, options.venue)) {
      throw new Error(`唯一匹配场次场馆冲突：返回场馆为「${venue}」，用户指定为「${options.venue}」，请核对后重新指定`);
    }
    return event;
  }
  const eligible = matches.filter((info) => {
    const date = eventDate(info);
    const dateConflicts = date && date !== options["show-date"];
    const venueConflicts = options.venue && eventVenue(info) && !venueMatches(info, options.venue);
    return !dateConflicts && !venueConflicts;
  });
  const titleMatches = eligible.filter((info) => fullTitleMatches(info, options.event));
  if (titleMatches.length === 1) return titleMatches[0];
  const venueCandidates = options.venue
    ? eligible.filter((info) => venueMatches(info, options.venue))
    : [];
  if (venueCandidates.length === 1) return venueCandidates[0];
  const dateCandidates = eligible.filter((info) => eventDate(info) === options["show-date"]);
  if (dateCandidates.length === 1) return dateCandidates[0];
  throw new Error(
    `检测到多个匹配场次，返回数据无法按指定日期、场馆或完整演出标题唯一确定；请提供更精确场次：\n${matches.map((info) => `- ${info.title}`).join("\n")}`,
  );
}

async function findTargetEvent(options) {
  for (const query of [options.event, `${options.event}门票`]) {
    const response = await flyai("keyword-search", ["--query", query]);
    collectSystemMessage(response);
    const events = pick(response?.data?.itemList, 20)
      .map((item) => item.info ?? item)
      .filter((info) => isEventProduct(info));
    const keyword = eventKeyword(options.event);
    const matches = events.filter((info) => {
      const title = normalize(info.title);
      const artistMatches = !keyword || title.includes(keyword) || fullTitleMatches(info, options.event);
      const cityMatches = !options.city || cityOf(info) === options.city;
      return artistMatches && cityMatches;
    });
    if (matches.length) {
      const event = selectTargetEvent(matches, options);
      return {
        event,
        alternatives: matches.filter((info) => info !== event).slice(0, 3),
      };
    }
  }
  throw new Error(
    `未找到目标艺人或演出「${options.event}」；不会自动替换为不相关演出，请更换关键词或由用户选择替代场次`,
  );
}

function toCandidate(item, kind, direction) {
  const first = firstSegment(item);
  const last = lastSegment(item);
  return {
    ...item,
    kind,
    direction,
    price: item.adultPrice ?? item.ticketPrice ?? item.price,
    depDateTime: first.depDateTime,
    arrDateTime: last.arrDateTime,
    transportNo: first.marketingTransportNo || "班次待确认",
  };
}

function compareByPrice(a, b) {
  const aPrice = priceNum(a.price);
  const bPrice = priceNum(b.price);
  if (aPrice === null && bPrice === null) return 0;
  if (aPrice === null) return 1;
  if (bPrice === null) return -1;
  return aPrice - bPrice;
}

function feasibleCandidates(items, kind, direction, context) {
  return (Array.isArray(items) ? items : [])
    .map((item) => toCandidate(item, kind, direction))
    .filter((candidate) => isTransportFeasible(candidate, context).ok)
    .sort(compareByPrice);
}

function formatPrice(value) {
  const amount = priceNum(value);
  if (amount === null) return "待确认";
  return `¥${formatAmount(amount)}${isFuzzyPrice(value) ? "+ 起（估）" : ""}`;
}

function formatAmount(value) {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function formatDateTime(value) {
  return value ? String(value).replace("T", " ").slice(5, 16) : "时间待确认";
}

function transportDescription(candidate) {
  if (!candidate) return "交通待确认";
  const first = firstSegment(candidate);
  const last = lastSegment(candidate);
  return `${formatDateTime(candidate.depDateTime)} ${first.depStationName || "出发站待确认"} → ${last.arrStationName || "到达站待确认"} ${formatDateTime(candidate.arrDateTime)}`;
}

function imageMarkdown(url) {
  return typeof url === "string" && url.trim() ? `![](${url})` : "";
}

function linkMarkdown(label, url) {
  return typeof url === "string" && url.trim() ? `[${label}](${url})` : "";
}

function poiDescription(value) {
  const text = String(value ?? "");
  const characters = Array.from(text);
  return characters.length > 60 ? `${characters.slice(0, 60).join("")}…` : text;
}

function transportTable(outbound, returnLeg, outboundAlternatives, returnAlternatives) {
  const rows = [
    ["去程推荐", outbound],
    ...outboundAlternatives.map((candidate) => ["去程备选", candidate]),
    ...(returnLeg ? [["返程推荐", returnLeg]] : []),
    ...returnAlternatives.map((candidate) => ["返程备选", candidate]),
  ];
  return rows.map(([label, candidate]) => (
    `| ${label} | ${candidate.kind === "flight" ? "航班" : "火车"} ${candidate.transportNo} | ${transportDescription(candidate)} | ${formatPrice(candidate.price)} |`
  )).join("\n");
}

function hotelSection(hotels, options) {
  if (!hotels.length) return "住宿待确认；实时查询未返回可用酒店。";
  return hotels.map((hotel, index) => [
    `### ${index === 0 ? "首选" : `备选 ${index}`}：${hotel.name || "酒店名称待确认"}${hotel.star ? `（${hotel.star}）` : ""}`,
    imageMarkdown(hotel.mainPic),
    `- 位置：${hotel.address || "待确认"}${hotel.interestsPoi ? ` · ${hotel.interestsPoi}` : ""}`,
    `- 价格：${formatPrice(hotel.price)}/晚`,
    linkMarkdown("点击预订酒店", hotel.detailUrl),
  ].filter(Boolean).join("\n\n")).join("\n\n");
}

function isEarlyReturn(returnLeg) {
  const returnHour = Number(String(returnLeg?.depDateTime ?? "").match(/[T ](\d{2}):/)?.[1]);
  return returnHour < 12;
}

function scheduledAttractions(options, pois, returnLeg) {
  return [
    options.departDate === options["show-date"] ? null : pois[0],
    !isEarlyReturn(returnLeg) ? pois[1] : null,
  ].filter(Boolean);
}

function itinerarySection({ options, event, outbound, returnLeg, pois }) {
  const showDay = `### 演出日（${options["show-date"]}）\n- 上午：${pois[0]?.name || "市区自由活动"}${pois[0]?.description ? ` — ${poiDescription(pois[0].description)}` : ""}\n${pois[0]?.jumpUrl ? `- ${linkMarkdown("查看景点门票", pois[0].jumpUrl)}\n` : ""}- 下午：回酒店休整，预留至少三小时前往场馆\n- 晚上：${event.title}，散场后乘公共交通或错峰叫车返回酒店`;
  const returnTransport = returnLeg
    ? `${transportDescription(returnLeg)} 返回 ${options.from}`
    : "返程交通待确认，不默认安排散场当晚返程";
  const returnDay = isEarlyReturn(returnLeg)
    ? `### 返程日（${options.returnDate}）\n- 返程班次较早，不安排上午景点；请按班次提前前往车站或机场\n- ${returnTransport}`
    : `### 返程日（${options.returnDate}）\n- 上午：${pois[1]?.name || "周边自由活动"}\n- ${returnTransport}`;
  const sections = [
    options.departDate === options["show-date"]
      ? `### 抵达 + 演出日（${options["show-date"]}）\n- ${transportDescription(outbound)}，抵达后前往酒店寄存行李\n- 抵达后：按实际到达时间前往酒店或场馆，并保留开演前至少三小时的缓冲\n- 晚上：${event.title}，散场后乘公共交通或错峰叫车返回酒店`
      : `### 抵达日（${options.departDate}）\n- ${transportDescription(outbound)}，抵达后前往酒店寄存行李\n- 傍晚：酒店周边用餐并休息`,
  ];
  for (
    let date = addDays(options.departDate, 1);
    date < options.returnDate;
    date = addDays(date, 1)
  ) {
    sections.push(date === options["show-date"]
      ? showDay
      : `### 自由活动日（${date}）\n- 全天：自由活动；未指定付费景点，不编造门票价格`);
  }
  sections.push(returnDay);
  return {
    markdown: sections.join("\n\n"),
    attractions: scheduledAttractions(options, pois, returnLeg),
  };
}

function budgetSection(budget, userBudget) {
  const rows = budget.rows.map((row) => {
    const estimate = ["餐饮", "市内交通"].includes(row.item) ? "（估）" : "";
    const unit = row.unitPrice === null
      ? "待确认"
      : `¥${formatAmount(row.unitPrice)}${row.fuzzy ? "+ 起" : ""}${estimate}`;
    const subtotal = row.subtotal === null
      ? "待确认"
      : `¥${formatAmount(row.subtotal)}${row.fuzzy ? "+ 起" : ""}${estimate}`;
    return `| ${row.item} | ${unit} | ×${row.quantity} | ${subtotal} |`;
  });
  const pending = budget.pending.length
    ? `**待确认项**：${budget.pending.join("、")}。这些项目未计入已知小计，实际总成本可能在已知小计基础上进一步增加，不能据此声称绝对最便宜或最终总成本。`
    : "**待确认项**：无；餐饮和市内交通仍为估算值，实际以下单与消费为准。";
  const table = [
    "| 项目 | 单价 | 数量 | 已知小计 |\n|---|---|---|---|",
    ...rows,
    `| **已知小计（含餐饮和市内交通估算）** | | | **¥${formatAmount(budget.knownTotal)}${budget.fuzzy ? "+ 起" : ""}** |`,
  ].join("\n");
  let budgetNote = "";
  if (userBudget) {
    const amount = Number(userBudget);
    const overrun = budget.knownTotal - amount;
    budgetNote = overrun > 0
      ? `用户预算：¥${formatAmount(amount)}；已知小计超出预算 ¥${formatAmount(overrun)}。`
      : `用户预算：¥${formatAmount(amount)}；已知小计未超出预算。`;
  }
  return [table, pending, budgetNote].filter(Boolean).join("\n\n");
}

function renderMarkdown({
  options,
  event,
  alternatives,
  city,
  outbound,
  returnLeg,
  outboundAlternatives,
  returnAlternatives,
  hotels,
  itinerary,
  budget,
  systemMessages,
}) {
  const title = String(event.title).replace(/【.+?】/, "");
  const dateVerification = eventDate(event) === options["show-date"]
    ? ""
    : "（用户指定，下单前核对）";
  const ticketPriceSuffix = priceNum(event.price) !== null && !isFuzzyPrice(event.price) ? " 起" : "";
  const sections = [
    `# 跟着演出去旅行 · ${title}\n\n> 出发地：${options.from} · 目的地：${city} · 数据来自飞猪 FlyAI 实时查询`,
    [
      "## 目标演出",
      imageMarkdown(event.picUrl),
      `**${event.title}**\n\n- 日期：${options["show-date"]}${dateVerification}\n- 开演时间：${options["show-time"] || "待确认"}\n- 场馆：${options.venue || "待确认"}\n- 票价：${formatPrice(event.price)}${ticketPriceSuffix}`,
      linkMarkdown("点击预订演出票", event.jumpUrl),
      alternatives.length ? `同艺人其他匹配场次：\n${alternatives.map((item) => {
        const link = linkMarkdown("查看演出", item.jumpUrl);
        return `- ${item.title}${link ? ` ${link}` : ""}`;
      }).join("\n")}` : "",
    ].filter(Boolean).join("\n\n"),
    [
      `## 交通方案（${options.departDate} 出发 / ${options.returnDate} 返程）`,
      "| 方案 | 航班/车次 | 时间 | 价格 |\n|---|---|---|---|\n" + transportTable(outbound, returnLeg, outboundAlternatives, returnAlternatives),
      linkMarkdown("预订推荐去程", outbound.jumpUrl),
      returnLeg ? linkMarkdown("预订推荐返程", returnLeg.jumpUrl) : "返程交通待确认；请选择演出次日或之后的班次。",
    ].filter(Boolean).join("\n\n"),
    `## 住宿推荐（${options.departDate} 入住 / ${options.returnDate} 退房）\n\n${hotelSection(hotels, options)}`,
    `## 行程规划\n\n${itinerary.markdown}`,
    `## 预算总览（1 人）\n\n${budgetSection(budget, options.budget)}`,
    "## 追演提醒\n\n- 热门演出尽早通过官方渠道下单，并确认退改规则\n- 提前确认场馆入口与散场公共交通\n- 携带充电宝，遵守场馆禁限带物品规定\n- 返程安排在演出次日或之后，避免散场当晚赶车",
  ];
  if (systemMessages.length) {
    sections.push(["## 系统消息", ...systemMessages.map((message) => `> ${message}`)].join("\n\n"));
  }
  return `${sections.join("\n\n").trim()}\n`;
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  cacheDirectory = options["cache-dir"] ?? "";
  replayDirectory = options["replay-dir"] ?? "";
  const { event, alternatives } = await findTargetEvent(options);
  const city = cityOf(event) || options.city;
  if (!city) throw new Error("无法确认演出城市，请使用 --city 明确指定");

  const [flightOut, flightBack, trainOut, trainBack] = await Promise.all([
    flyai("search-flight", ["--origin", options.from, "--destination", city, "--dep-date", options.departDate, "--sort-type", "3"]),
    flyai("search-flight", ["--origin", city, "--destination", options.from, "--dep-date", options.returnDate, "--sort-type", "3"]),
    flyai("search-train", ["--origin", options.from, "--destination", city, "--dep-date", options.departDate, "--sort-type", "3"]),
    flyai("search-train", ["--origin", city, "--destination", options.from, "--dep-date", options.returnDate, "--sort-type", "3"]),
  ]);
  for (const response of [flightOut, flightBack, trainOut, trainBack]) {
    collectSystemMessage(response);
  }
  const context = { showDate: options["show-date"], showTime: options["show-time"] ?? null };
  const outboundCandidates = [
    ...feasibleCandidates(flightOut?.data?.itemList, "flight", "outbound", context),
    ...feasibleCandidates(trainOut?.data?.itemList, "train", "outbound", context),
  ].sort(compareByPrice);
  if (!outboundCandidates.length) {
    throw new Error("无可行去程：请提前出发，确保开演前至少三小时到达；开演时间未知时需在演出日前一天到达");
  }
  const returnCandidates = [
    ...feasibleCandidates(flightBack?.data?.itemList, "flight", "return", context),
    ...feasibleCandidates(trainBack?.data?.itemList, "train", "return", context),
  ].sort(compareByPrice);
  const outbound = outboundCandidates[0];
  const returnLeg = returnCandidates[0] ?? null;

  const hotelArgs = ["--dest-name", city, "--check-in-date", options.departDate, "--check-out-date", options.returnDate];
  const [nearbyHotels, cityHotels, poiResponse] = await Promise.all([
    flyai("search-hotel", [...hotelArgs, "--key-words", options.venue || "体育馆"]),
    flyai("search-hotel", hotelArgs),
    flyai("search-poi", ["--city-name", city]),
  ]);
  for (const response of [nearbyHotels, cityHotels, poiResponse]) {
    collectSystemMessage(response);
  }
  const hotels = pick(nearbyHotels?.data?.itemList, 3);
  const seen = new Set(hotels.map((hotel) => hotel.name));
  for (const hotel of pick(cityHotels?.data?.itemList, 6)) {
    if (hotels.length >= 3) break;
    if (!seen.has(hotel.name)) {
      hotels.push(hotel);
      seen.add(hotel.name);
    }
  }
  const pois = pick(poiResponse?.data?.itemList, 3);
  const hotelNights = Math.round(
    (Date.parse(`${options.returnDate}T00:00:00Z`) - Date.parse(`${options.departDate}T00:00:00Z`)) / 86_400_000,
  );
  const itinerary = itinerarySection({ options, event, outbound, returnLeg, pois });
  const budget = buildBudget({
    ticketPrice: event.price,
    outboundPrice: outbound.price,
    returnPrice: returnLeg?.price,
    hotelPrice: hotels[0]?.price,
    hotelNights,
    days: hotelNights + 1,
    travelers: 1,
    attractions: itinerary.attractions,
  });
  const markdown = renderMarkdown({
    options,
    event,
    alternatives,
    city,
    outbound,
    returnLeg,
    outboundAlternatives: outboundCandidates.slice(1, 4),
    returnAlternatives: returnCandidates.slice(1, 3),
    hotels,
    itinerary,
    budget,
    systemMessages,
  });
  mkdirSync("demo", { recursive: true });
  const output = join("demo", `行程单-${city.replace(/[\\/:*?"<>|]/g, "_")}-${options.departDate}.md`);
  writeFileSync(output, markdown);
  console.error(`[ShowTrip] 行程单已生成：${output}`);
  console.log(output);
}

main().catch((error) => {
  console.error(`[ShowTrip] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});

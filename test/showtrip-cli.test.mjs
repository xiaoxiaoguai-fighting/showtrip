import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const cliPath = join(projectRoot, "scripts/showtrip-pipeline.mjs");

const fakeFlyai = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const command = args[0];
const get = (flag) => {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
};
if (process.env.SHOWTRIP_TEST_LOG) {
  fs.appendFileSync(process.env.SHOWTRIP_TEST_LOG, JSON.stringify(args) + "\n");
}
const scenario = process.env.SHOWTRIP_TEST_SCENARIO;
const messageByCommand = {
  "keyword-search": "演出系统消息",
  "search-flight": "航班系统消息",
  "search-train": "火车系统消息",
  "search-hotel": "酒店系统消息",
  "search-poi": "景点系统消息",
};
const systemMessage = scenario === "system-messages"
  ? messageByCommand[command]
  : "离线测试系统消息";
const empty = () => ({ status: 0, systemMessage, data: { itemList: [] } });
let response = empty();
if (scenario === "nonzero" && command === "keyword-search") {
  process.stderr.write("离线限流故障");
  process.exit(17);
}
if (scenario === "bad-json" && command === "keyword-search") {
  process.stdout.write("{not-json");
  process.exit(0);
}
if (command === "keyword-search") {
  const query = get("--query") || "";
  const matchesTarget = scenario !== "missing-artist" && query.includes("测试艺人");
  const baseInfo = {
    title: "【上海】测试艺人 2026 巡回演唱会",
    price: scenario === "fuzzy-price" ? "¥4xx" : "500",
    category: "演唱会",
  };
  let infos = matchesTarget ? [baseInfo] : [];
  if (scenario === "missing-artist") {
    infos = [{ title: "【北京】无关艺人演唱会", price: "100", category: "演唱会" }];
  }
  if (scenario === "ambiguous-events") {
    infos = [
      { ...baseInfo, title: "【上海】测试艺人演唱会 A 场", jumpUrl: "https://example.com/a" },
      { ...baseInfo, title: "【上海】测试艺人演唱会 B 场", jumpUrl: "https://example.com/b" },
    ];
  }
  if (["dated-events", "blank-alternative"].includes(scenario)) {
    infos = [
      {
        ...baseInfo,
        title: "【上海】测试艺人演唱会 12 月 6 日场",
        showDate: "2026-12-06",
        jumpUrl: "https://example.com/wrong-date",
      },
      {
        ...baseInfo,
        title: "【上海】测试艺人演唱会 12 月 5 日场",
        showDate: "2026-12-05",
        jumpUrl: "https://example.com/correct-date",
      },
      ...(scenario === "blank-alternative" ? [{
        ...baseInfo,
        title: "【上海】测试艺人演唱会 12 月 7 日场",
        showDate: "2026-12-07",
        jumpUrl: "   ",
      }] : []),
    ];
  }
  if (scenario === "venue-events") {
    infos = [
      { ...baseInfo, title: "【上海】测试艺人演唱会 A 场", venueName: "其他体育馆", jumpUrl: "https://example.com/wrong-venue" },
      { ...baseInfo, title: "【上海】测试艺人演唱会 B 场", venueName: "测试体育馆", jumpUrl: "https://example.com/correct-venue" },
    ];
  }
  if (scenario === "single-date-conflict") {
    infos = [{
      ...baseInfo,
      showDate: "2026-12-06",
      jumpUrl: "https://example.com/wrong-date",
    }];
  }
  if (scenario === "single-venue-conflict") {
    infos = [{
      ...baseInfo,
      venueName: "A馆",
      jumpUrl: "https://example.com/wrong-venue",
    }];
  }
  if (scenario === "title-events") {
    infos = [
      { ...baseInfo, title: "【上海】测试艺人 2026 上海站 加场", jumpUrl: "https://example.com/wrong-title" },
      { ...baseInfo, title: "【上海】测试艺人 2026 上海站", jumpUrl: "https://example.com/correct-title" },
    ];
  }
  if (scenario === "dot-city-titles" && query.includes("张震岳")) {
    infos = [{
      ...baseInfo,
      title: "上海·张震岳 “跟着感觉走”巡回演唱会-上海站",
      showDate: "2026-12-26",
      jumpUrl: "https://example.com/zhang-zhenyue",
    }];
  }
  if (scenario === "dot-city-titles" && query.includes("周兴哲")) {
    infos = [{
      ...baseInfo,
      title: "北京·2026周兴哲《Odyssey·Stars旅程·星空》演唱会-北京站",
      showDate: "2026-12-26",
      jumpUrl: "https://example.com/zhou-xingzhe",
    }];
  }
  response = {
    status: 0,
    systemMessage,
    data: { itemList: infos.map((info) => ({ info })) },
  };
}
if (command === "search-flight" && scenario === "late-feasible-flight" && get("--origin") === "杭州") {
  const items = Array.from({ length: 7 }, (_, index) => {
    const feasible = index === 6;
    const depDate = get("--dep-date");
    return {
      ticketPrice: feasible ? "250.00" : "100.00",
      journeys: [{
        journeyType: "直达",
        segments: [{
          depCityName: "杭州",
          depStationName: "萧山国际机场",
          depDateTime: depDate + " 12:00:00",
          arrCityName: "上海",
          arrStationName: "浦东国际机场",
          arrDateTime: feasible ? depDate + " 15:00:00" : "2026-12-05 18:30:00",
          duration: "180分钟",
          transportType: "飞机",
          marketingTransportNo: "F10" + (index + 1),
          seatClassName: "经济舱",
        }],
        totalDuration: "180分钟",
      }],
      jumpUrl: "https://example.com/flight-" + (index + 1),
    };
  });
  response = { status: 0, systemMessage, data: { itemList: items } };
}
if (command === "search-train") {
  const departDate = get("--dep-date");
  const outbound = get("--origin") === "杭州";
  const infeasible = scenario === "no-outbound" && outbound;
  const sameDayArrival = ["same-day-arrival", "same-day-late-return"].includes(scenario) && outbound;
  const returnTime = scenario === "early-return"
    ? ["09:27:00", "11:01:00"]
    : ["late-return", "same-day-late-return"].includes(scenario)
      ? ["15:00:00", "17:00:00"]
      : ["10:00:00", "12:00:00"];
  const depDateTime = departDate + " " + (sameDayArrival ? "12:00:00" : outbound ? "15:00:00" : returnTime[0]);
  const arrDateTime = infeasible
    ? "2026-12-05 18:30:00"
    : departDate + " " + (sameDayArrival ? "14:00:00" : outbound ? "18:00:00" : returnTime[1]);
  const legacyPrice = scenario === "legacy-train-price";
  const item = {
    ...(legacyPrice ? { price: outbound ? "300" : "200" } : { adultPrice: outbound ? "¥300.0" : "¥200.0" }),
    journeys: [{
      journeyType: "直达",
      segments: [{
        depCityName: outbound ? "杭州" : "上海",
        depStationName: outbound ? "杭州东" : "上海站",
        depDateTime,
        arrCityName: outbound ? "上海" : "杭州",
        arrStationName: outbound ? "上海站" : "杭州东",
        arrDateTime,
        duration: outbound ? "180分钟" : "120分钟",
        transportType: "火车",
        marketingTransportNo: outbound ? "G101" : "G102",
        seatClassName: "二等座",
      }],
      totalDuration: outbound ? "180分钟" : "120分钟",
    }],
    jumpUrl: outbound ? "https://example.com/train-out" : "https://example.com/train-back",
  };
  response = {
    status: 0,
    systemMessage,
    data: { itemList: [item] },
  };
}
if (command === "search-hotel") {
  response = {
    status: 0,
    systemMessage,
    data: {
      itemList: get("--key-words") ? [] : [{
        name: "测试酒店",
        star: "四星",
        address: "测试路 1 号",
        price: null,
      }],
    },
  };
}
if (command === "search-poi") {
  const description = scenario === "long-poi-description"
    ? "123456789012345678901234567890123456789012345678901234567890截断后不应出现"
    : "离线景点描述";
  const pricedCombination = scenario === "same-day-late-return";
  response = {
    status: 0,
    systemMessage,
    data: {
      itemList: [
        {
          name: "测试景点",
          description,
          ...(pricedCombination ? { freePoiStatus: "NOT_FREE", ticketInfo: { price: "120" } } : {}),
        },
        {
          name: "返程景点",
          description: "返程日景点描述",
          ...(pricedCombination ? { freePoiStatus: "NOT_FREE", ticketInfo: { price: "80" } } : {}),
        },
        ...(pricedCombination ? [{
          name: "未排入景点",
          description: "不应进入行程或预算",
          freePoiStatus: "NOT_FREE",
          ticketInfo: { price: "999" },
        }] : []),
      ],
    },
  };
}
if (scenario === "system-messages") {
  const delays = {
    "search-flight": 1000,
    "search-train": 100,
    "search-hotel": 800,
    "search-poi": 100,
  };
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delays[command] || 0);
}
process.stdout.write(JSON.stringify(response));
`;

function makeHarness(scenario) {
  const cwd = mkdtempSync(join(tmpdir(), "showtrip-cli-test-"));
  const binDir = join(cwd, "bin");
  mkdirSync(binDir);
  const executable = join(binDir, "flyai");
  let executableCliPath = cliPath;
  if (scenario === "command-missing") {
    const scriptsDir = join(cwd, ".agents/skills/showtrip/scripts");
    mkdirSync(scriptsDir, { recursive: true });
    for (const file of ["showtrip-pipeline.mjs", "showtrip-core.mjs"]) {
      cpSync(join(projectRoot, ".agents/skills/showtrip/scripts", file), join(scriptsDir, file));
    }
    executableCliPath = join(scriptsDir, "showtrip-pipeline.mjs");
  } else {
    writeFileSync(executable, fakeFlyai);
    chmodSync(executable, 0o755);
  }
  const log = join(cwd, "flyai-calls.log");
  const env = {
    ...process.env,
    PATH: scenario === "command-missing" ? binDir : `${binDir}:${process.env.PATH}`,
    SHOWTRIP_TEST_SCENARIO: scenario,
    SHOWTRIP_TEST_LOG: log,
  };
  return { cwd, env, log, cliPath: executableCliPath };
}

function runCli(harness, args) {
  return spawnSync(process.execPath, [harness.cliPath, ...args], {
    cwd: harness.cwd,
    env: harness.env,
    encoding: "utf8",
    timeout: 20_000,
  });
}

function generatedFiles(cwd) {
  const demo = join(cwd, "demo");
  return existsSync(demo) ? readdirSync(demo) : [];
}

const validArgs = [
  "--event", "测试艺人",
  "--from", "杭州",
  "--show-date", "2026-12-05",
  "--show-time", "19:30",
  "--city", "上海",
  "--venue", "测试体育馆",
  "--depart-date", "2026-12-04",
  "--return-date", "2026-12-06",
  "--budget", "2000",
];

const realCacheDir = join(projectRoot, "docs/demo-cache/flyai");
const realReplayArgs = [
  "--event", "张震岳",
  "--from", "杭州",
  "--show-date", "2026-12-26",
  "--city", "上海",
  "--venue", "浦发银行东方体育中心",
  "--depart-date", "2026-12-25",
  "--return-date", "2026-12-27",
  "--budget", "2000",
  "--replay-dir", realCacheDir,
];

function runRealReplay(cwd, replayDir = realCacheDir) {
  const args = realReplayArgs.map((value, index) => (
    realReplayArgs[index - 1] === "--replay-dir" ? replayDir : value
  ));
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    env: { ...process.env, PATH: "/usr/bin:/bin" },
    encoding: "utf8",
    timeout: 20_000,
  });
}

test("CLI requires --show-date before querying FlyAI", (t) => {
  const harness = makeHarness("success");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, ["--event", "测试艺人", "--from", "杭州"]);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--show-date/);
  assert.equal(existsSync(harness.log), false);
  assert.deepEqual(generatedFiles(harness.cwd), []);
});

test("CLI rejects unrelated events when the requested artist is not found", (t) => {
  const harness = makeHarness("missing-artist");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, [
    "--event", "不存在艺人",
    "--from", "杭州",
    "--show-date", "2026-12-05",
    "--depart-date", "2026-12-04",
    "--return-date", "2026-12-06",
  ]);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /未找到目标(?:艺人|演出)/);
  assert.equal(result.stdout, "");
  assert.deepEqual(generatedFiles(harness.cwd), []);
});

test("CLI exits without a bookable itinerary when no outbound leg is feasible", (t) => {
  const harness = makeHarness("no-outbound");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /无可行去程/);
  assert.match(result.stderr, /提前出发/);
  assert.equal(result.stdout, "");
  assert.deepEqual(generatedFiles(harness.cwd), []);
});

test("CLI renders a complete offline itinerary with honest budget and media fallbacks", (t) => {
  const harness = makeHarness("success");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.equal(result.status, 0, result.stderr);
  const files = generatedFiles(harness.cwd);
  assert.equal(files.length, 1);
  assert.equal(result.stdout.trim(), join("demo", files[0]));
  const markdown = readFileSync(join(harness.cwd, "demo", files[0]), "utf8");
  assert.match(markdown, /测试艺人 2026 巡回演唱会/);
  assert.doesNotMatch(markdown, /无关艺人/);
  assert.match(markdown, /日期：2026-12-05（用户指定，下单前核对）/);
  assert.doesNotMatch(markdown, /已核验/);
  assert.match(markdown, /已知小计/);
  assert.match(markdown, /¥1450/);
  assert.match(markdown, /待确认/);
  assert.match(markdown, /住宿/);
  assert.match(markdown, /餐饮/);
  assert.match(markdown, /市内交通/);
  assert.doesNotMatch(markdown, /!\[\]\(\s*\)/);
  assert.doesNotMatch(markdown, /\]\(\s*\)/);
  assert.doesNotMatch(markdown, /undefined|null/);
  assert.ok(markdown.trim().endsWith("> 离线测试系统消息"));

  const calls = readFileSync(harness.log, "utf8").trim().split("\n").map(JSON.parse);
  const trainDates = calls.filter(([command]) => command === "search-train").map(
    (args) => args[args.indexOf("--dep-date") + 1],
  );
  assert.deepEqual(trainDates.sort(), ["2026-12-04", "2026-12-06"]);
});

test("CLI selects a FlyAI 1.0.16 city-dot title and continues itinerary generation", (t) => {
  const harness = makeHarness("dot-city-titles");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, [
    "--event", "张震岳",
    "--from", "杭州",
    "--show-date", "2026-12-26",
    "--city", "上海",
  ]);

  assert.equal(result.status, 0, result.stderr);
  const files = generatedFiles(harness.cwd);
  assert.equal(files.length, 1);
  const markdown = readFileSync(join(harness.cwd, "demo", files[0]), "utf8");
  assert.ok(markdown.includes("上海·张震岳 “跟着感觉走”巡回演唱会-上海站"));
  assert.match(markdown, /\[点击预订演出票\]\(https:\/\/example\.com\/zhang-zhenyue\)/);
  assert.match(markdown, /目的地：上海/);
  assert.match(markdown, /日期：2026-12-26/);
});

test("CLI uses only the leading middle dot as the city separator", (t) => {
  const harness = makeHarness("dot-city-titles");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, [
    "--event", "周兴哲",
    "--from", "杭州",
    "--show-date", "2026-12-26",
    "--city", "北京",
  ]);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  assert.ok(markdown.includes("北京·2026周兴哲《Odyssey·Stars旅程·星空》演唱会-北京站"));
  assert.match(markdown, /\[点击预订演出票\]\(https:\/\/example\.com\/zhou-xingzhe\)/);
  assert.match(markdown, /目的地：北京/);
});

test("CLI rejects ambiguous sessions and lists the candidates instead of choosing the first", (t) => {
  const harness = makeHarness("ambiguous-events");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /更精确场次/);
  assert.match(result.stderr, /A 场/);
  assert.match(result.stderr, /B 场/);
  assert.equal(result.stdout, "");
  assert.deepEqual(generatedFiles(harness.cwd), []);
});

test("CLI uses the returned show date to select the session and its jump URL", (t) => {
  const harness = makeHarness("dated-events");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  assert.match(markdown, /\[点击预订演出票\]\(https:\/\/example\.com\/correct-date\)/);
  assert.match(markdown, /\*\*【上海】测试艺人演唱会 12 月 5 日场\*\*/);
});

test("CLI uses the returned venue to disambiguate sessions", (t) => {
  const harness = makeHarness("venue-events");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  assert.match(markdown, /\[点击预订演出票\]\(https:\/\/example\.com\/correct-venue\)/);
});

test("CLI rejects a single session whose returned date conflicts with --show-date", (t) => {
  const harness = makeHarness("single-date-conflict");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /日期冲突/);
  assert.match(result.stderr, /2026-12-06/);
  assert.match(result.stderr, /2026-12-05/);
  assert.equal(result.stdout, "");
  assert.deepEqual(generatedFiles(harness.cwd), []);
});

test("CLI rejects a single session whose returned venue conflicts with --venue", (t) => {
  const harness = makeHarness("single-venue-conflict");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));
  const args = validArgs.map((value, index) => (
    validArgs[index - 1] === "--venue" ? "B馆" : value
  ));

  const result = runCli(harness, args);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /场馆冲突/);
  assert.match(result.stderr, /A馆/);
  assert.match(result.stderr, /B馆/);
  assert.equal(result.stdout, "");
  assert.deepEqual(generatedFiles(harness.cwd), []);
});

test("CLI uses a complete event title to disambiguate sessions without returned dates", (t) => {
  const harness = makeHarness("title-events");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));
  const args = validArgs.map((value, index) => (
    validArgs[index - 1] === "--event" ? "测试艺人 2026 上海站" : value
  ));

  const result = runCli(harness, args);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  assert.match(markdown, /\[点击预订演出票\]\(https:\/\/example\.com\/correct-title\)/);
  assert.match(markdown, /日期：2026-12-05（用户指定，下单前核对）/);
});

test("CLI surfaces command-not-found after retry exhaustion with the command stage", (t) => {
  const harness = makeHarness("command-missing");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /FlyAI 命令阶段 keyword-search/);
  assert.match(result.stderr, /3 次/);
  assert.match(result.stderr, /ENOENT/);
  assert.equal(existsSync(harness.log), false);
  assert.doesNotMatch(result.stderr, /未找到目标|无可行去程/);
  assert.deepEqual(generatedFiles(harness.cwd), []);
});

test("CLI surfaces nonzero FlyAI exits after three attempts with the command stage", (t) => {
  const harness = makeHarness("nonzero");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /FlyAI 命令阶段 keyword-search/);
  assert.match(result.stderr, /3 次/);
  assert.match(result.stderr, /离线限流故障/);
  const calls = readFileSync(harness.log, "utf8").trim().split("\n");
  assert.equal(calls.length, 3);
  assert.doesNotMatch(result.stderr, /未找到目标|无可行去程/);
});

test("CLI surfaces malformed FlyAI JSON after three attempts with the command stage", (t) => {
  const harness = makeHarness("bad-json");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /FlyAI 命令阶段 keyword-search/);
  assert.match(result.stderr, /3 次/);
  assert.match(result.stderr, /JSON/);
  const calls = readFileSync(harness.log, "utf8").trim().split("\n");
  assert.equal(calls.length, 3);
  assert.doesNotMatch(result.stderr, /未找到目标|无可行去程/);
});

test("CLI appends every distinct system message in fixed pipeline stage order", (t) => {
  const harness = makeHarness("system-messages");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  const expectedMessages = ["演出", "航班", "火车", "酒店", "景点"];
  assert.ok(markdown.trim().endsWith([
    "## 系统消息",
    ...expectedMessages.map((message) => `> ${message}系统消息`),
  ].join("\n\n")), markdown);
  for (const message of expectedMessages) {
    assert.equal(markdown.match(new RegExp(`${message}系统消息`, "g")).length, 1);
  }
});

test("CLI omits links for alternatives whose jump URL is whitespace", (t) => {
  const harness = makeHarness("blank-alternative");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  assert.match(markdown, /12 月 7 日场/);
  assert.doesNotMatch(markdown, /12 月 7 日场\s*\[查看演出\]/);
  assert.doesNotMatch(markdown, /\]\(\s*\)/);
});

test("CLI does not duplicate the starting-price suffix for fuzzy ticket prices", (t) => {
  const harness = makeHarness("fuzzy-price");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  assert.match(markdown, /票价：¥400\+ 起（估）/);
  assert.doesNotMatch(markdown, /起（估）\s+起|起\s+起/);
});

test("CLI remains compatible with legacy train price fields", (t) => {
  const harness = makeHarness("legacy-train-price");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  assert.match(markdown, /¥1450/);
});

test("CLI keeps budget table rows contiguous", (t) => {
  const harness = makeHarness("success");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  const budget = markdown.split("## 预算总览（1 人）\n\n")[1].split("\n\n## 追演提醒")[0];
  assert.match(
    budget,
    /\| 项目 \| 单价 \| 数量 \| 已知小计 \|\n\|---\|---\|---\|---\|\n\| 演出门票/,
  );
  assert.doesNotMatch(budget, /\n\n\|/);
});

test("CLI removes return-day activities for a return before noon", (t) => {
  const harness = makeHarness("early-return");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  const returnDay = markdown.split("### 返程日（2026-12-06）\n")[1].split("\n\n## 预算总览")[0];
  assert.doesNotMatch(returnDay, /^- 上午：|返程景点|周边自由活动/m);
  assert.match(returnDay, /按班次提前前往车站或机场/);
  assert.match(returnDay, /12-06 09:27/);
});

test("CLI keeps a return-day activity for a late return", (t) => {
  const harness = makeHarness("late-return");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  const returnDay = markdown.split("### 返程日（2026-12-06）\n")[1].split("\n\n## 预算总览")[0];
  assert.match(returnDay, /上午：返程景点/);
  assert.match(returnDay, /12-06 15:00/);
});

test("CLI explains a budget overrun and pending-cost increase", (t) => {
  const harness = makeHarness("success");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));
  const args = validArgs.map((value, index) => (
    validArgs[index - 1] === "--budget" ? "1000" : value
  ));

  const result = runCli(harness, args);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  assert.match(markdown, /用户预算：¥1000；已知小计超出预算 ¥450。/);
  assert.match(markdown, /实际总成本可能在已知小计基础上进一步增加/);
  assert.doesNotMatch(markdown, /用户预算参考/);
});

test("CLI marks truncated POI descriptions with an ellipsis", (t) => {
  const harness = makeHarness("long-poi-description");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  assert.match(
    markdown,
    /123456789012345678901234567890123456789012345678901234567890…/,
  );
  assert.doesNotMatch(markdown, /截断后不应出现/);
});

test("CLI writes raw FlyAI cache and replays identical output without flyai", (t) => {
  const cacheHarness = makeHarness("success");
  const replayHarness = makeHarness("command-missing");
  t.after(() => rmSync(cacheHarness.cwd, { recursive: true, force: true }));
  t.after(() => rmSync(replayHarness.cwd, { recursive: true, force: true }));
  const cacheDir = join(cacheHarness.cwd, "cache");

  const cached = runCli(cacheHarness, [...validArgs, "--cache-dir", cacheDir]);

  assert.equal(cached.status, 0, cached.stderr);
  const cacheFiles = readdirSync(cacheDir);
  assert.equal(cacheFiles.length, 8);
  for (const file of cacheFiles) {
    assert.equal(JSON.parse(readFileSync(join(cacheDir, file), "utf8")).status, 0);
  }
  const [cachedOutput] = generatedFiles(cacheHarness.cwd);
  const cachedMarkdown = readFileSync(join(cacheHarness.cwd, "demo", cachedOutput), "utf8");

  const replayed = runCli(replayHarness, [...validArgs, "--replay-dir", cacheDir]);

  assert.equal(replayed.status, 0, replayed.stderr);
  const [replayedOutput] = generatedFiles(replayHarness.cwd);
  assert.equal(replayedOutput, cachedOutput);
  assert.equal(
    readFileSync(join(replayHarness.cwd, "demo", replayedOutput), "utf8"),
    cachedMarkdown,
  );
  assert.equal(existsSync(replayHarness.log), false);
});

test("CLI fails clearly when a replay cache entry is missing", (t) => {
  const harness = makeHarness("command-missing");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));
  const replayDir = join(harness.cwd, "empty-cache");
  mkdirSync(replayDir);

  const result = runCli(harness, [...validArgs, "--replay-dir", replayDir]);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /回放缺少缓存/);
  assert.match(result.stderr, /keyword-search/);
  assert.equal(result.stdout, "");
  assert.equal(existsSync(harness.log), false);
  assert.deepEqual(generatedFiles(harness.cwd), []);
});

test("CLI reads ticketPrice from the real cached flight response shape", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "showtrip-real-flight-price-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const replayDir = join(cwd, "cache");
  cpSync(realCacheDir, replayDir, { recursive: true });
  for (const file of readdirSync(replayDir).filter((name) => name.startsWith("search-train-"))) {
    const path = join(replayDir, file);
    const response = JSON.parse(readFileSync(path, "utf8"));
    response.data.itemList = [];
    writeFileSync(path, JSON.stringify(response));
  }

  const result = runRealReplay(cwd, replayDir);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(cwd);
  const markdown = readFileSync(join(cwd, "demo", file), "utf8");
  assert.match(markdown, /\| 去程推荐 \| 航班 MU6340 \|.*\| ¥250 \|/);
  assert.match(markdown, /\| 返程推荐 \| 航班 MU6339 \|.*\| ¥250 \|/);
  assert.doesNotMatch(markdown, /\| (?:去程|返程)交通 \| 待确认/);
});

test("CLI real-cache replay budgets the scheduled Disney ticket and excludes unscheduled POIs", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "showtrip-real-attraction-budget-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));

  const result = runRealReplay(cwd);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(cwd);
  const markdown = readFileSync(join(cwd, "demo", file), "utf8");
  assert.match(
    markdown,
    /\| 景点门票：上海迪士尼度假区 \| ¥500\+ 起 \| ×1 \| ¥500\+ 起 \|/,
  );
  assert.match(markdown, /\*\*¥2690\+ 起\*\*/);
  assert.match(markdown, /已知小计超出预算 ¥690/);
  assert.doesNotMatch(markdown, /景点门票：(?:东方明珠广播电视塔|上海野生动物园)/);
});

test("CLI considers the full transport list before selecting the cheapest feasible option", (t) => {
  const harness = makeHarness("late-feasible-flight");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));

  const result = runCli(harness, validArgs);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  assert.match(markdown, /\| 去程推荐 \| 航班 F107 \|.*\| ¥250 \|/);
  assert.doesNotMatch(markdown, /\| 去程推荐 \| 火车 G101/);
  assert.doesNotMatch(markdown, /F10[1-6]/);
});

test("CLI merges same-day arrival and show without morning attractions", (t) => {
  const harness = makeHarness("same-day-arrival");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));
  const args = validArgs.map((value, index) => (
    validArgs[index - 1] === "--depart-date" ? "2026-12-05" : value
  ));

  const result = runCli(harness, args);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  const itinerary = markdown.split("## 行程规划\n\n")[1].split("\n\n## 预算总览")[0];
  assert.match(itinerary, /### 抵达 \+ 演出日（2026-12-05）/);
  assert.equal(itinerary.match(/### .*2026-12-05/g).length, 1);
  assert.doesNotMatch(itinerary, /### 抵达日|### 演出日/);
  assert.doesNotMatch(itinerary, /上午：|测试景点/);
  assert.match(itinerary, /12-05 14:00/);
  assert.match(itinerary, /酒店或场馆/);
  assert.match(itinerary, /晚上：【上海】测试艺人 2026 巡回演唱会/);
});

test("CLI preserves custom intermediate dates as unpriced free-activity days", (t) => {
  const harness = makeHarness("success");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));
  const args = validArgs.map((value, index) => {
    if (validArgs[index - 1] === "--depart-date") return "2026-12-03";
    if (validArgs[index - 1] === "--return-date") return "2026-12-07";
    return value;
  });

  const result = runCli(harness, args);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  const firstFreeDay = markdown.split("### 自由活动日（2026-12-04）\n")[1]?.split("\n\n###")[0];
  const secondFreeDay = markdown.split("### 自由活动日（2026-12-06）\n")[1]?.split("\n\n###")[0];
  assert.match(firstFreeDay ?? "", /全天：自由活动/);
  assert.match(secondFreeDay ?? "", /全天：自由活动/);
  assert.doesNotMatch(`${firstFreeDay}\n${secondFreeDay}`, /¥\d/);
  assert.ok(
    markdown.indexOf("自由活动日（2026-12-04）") < markdown.indexOf("演出日（2026-12-05）"),
  );
  assert.ok(
    markdown.indexOf("演出日（2026-12-05）") < markdown.indexOf("自由活动日（2026-12-06）"),
  );
});

test("CLI keeps intermediate days and budgets only the late-return attraction after same-day arrival", (t) => {
  const harness = makeHarness("same-day-late-return");
  t.after(() => rmSync(harness.cwd, { recursive: true, force: true }));
  const args = validArgs.map((value, index) => {
    if (validArgs[index - 1] === "--depart-date") return "2026-12-05";
    if (validArgs[index - 1] === "--return-date") return "2026-12-08";
    return value;
  });

  const result = runCli(harness, args);

  assert.equal(result.status, 0, result.stderr);
  const [file] = generatedFiles(harness.cwd);
  const markdown = readFileSync(join(harness.cwd, "demo", file), "utf8");
  const itinerary = markdown.split("## 行程规划\n\n")[1].split("\n\n## 预算总览")[0];
  const dates = [...itinerary.matchAll(/^### .+（(\d{4}-\d{2}-\d{2})）$/gm)].map((match) => match[1]);
  assert.deepEqual(dates, ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"]);
  assert.match(itinerary, /### 自由活动日（2026-12-06）/);
  assert.match(itinerary, /### 自由活动日（2026-12-07）/);
  assert.match(itinerary, /### 返程日（2026-12-08）\n- 上午：返程景点/);
  assert.match(itinerary, /12-08 15:00/);
  assert.doesNotMatch(itinerary, /测试景点/);

  const budget = markdown.split("## 预算总览（1 人）\n\n")[1].split("\n\n## 追演提醒")[0];
  assert.match(budget, /\| 景点门票：返程景点 \| ¥80 \| ×1 \| ¥80 \|/);
  assert.doesNotMatch(budget, /景点门票：(?:测试景点|未排入景点)/);
  assert.match(budget, /\*\*¥1680\*\*/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  addDays,
  assertValidDate,
  buildBudget,
  isEventProduct,
  isFuzzyPrice,
  isTransportFeasible,
  priceNum,
  rankEventPlans,
} from "../.agents/skills/showtrip/scripts/showtrip-core.mjs";

const fixtures = JSON.parse(
  readFileSync(new URL("./fixtures/candidates.json", import.meta.url), "utf8"),
);

const outbound = { direction: "outbound", arrDateTime: "2026-12-05T16:30" };
const returnLeg = { direction: "return", depDateTime: "2026-12-06T10:00" };

function makePlan(id, budgetOverrides = {}) {
  return {
    id,
    showDate: "2026-12-05",
    showTime: "19:30",
    transport: [{ ...outbound }, { ...returnLeg }],
    budget: {
      ticketPrice: "100",
      outboundPrice: "100",
      returnPrice: "100",
      hotelPrice: "100",
      hotelNights: 1,
      days: 1,
      travelers: 1,
      ...budgetOverrides,
    },
  };
}

test("priceNum parses exact and fuzzy prices without treating invalid input as zero", () => {
  assert.equal(priceNum("¥173.50"), 173.5);
  assert.equal(priceNum("4xx"), 400);
  assert.equal(priceNum("见链接"), null);
  assert.equal(isFuzzyPrice("¥4xx"), true);
});

test("date helpers validate real dates and preserve day arithmetic", () => {
  assert.equal(addDays("2026-11-28", 1), "2026-11-29");
  assert.throws(() => assertValidDate("2026-02-30", "show-date"), /show-date/);
});

test("isEventProduct rejects attraction tours and accepts event tickets", () => {
  for (const { info, expected } of fixtures.eventProducts) {
    assert.equal(isEventProduct(info), expected, info.title);
  }
});

test("isEventProduct rejects lodging, group tours, and mixed hotel/poi products", () => {
  const products = [
    { title: "某艺人演唱会附近酒店" },
    { title: "某艺人演唱会住宿套餐", category: "酒店" },
    { title: "某艺人演唱会+市区跟团游" },
    { title: "某艺人演唱会", pk: "hotel_123" },
    { title: "某艺人演唱会", pk: "poi_123" },
  ];

  for (const info of products) {
    assert.equal(isEventProduct(info), false, info.title);
  }
});

test("isEventProduct keeps declared music festival, sports, and exhibition types", () => {
  const products = [
    { title: "上海草莓音乐节", category: "音乐节" },
    { title: "上海申花主场比赛", category: "体育赛事" },
    { title: "上海国际艺术展", category: "展览" },
  ];

  for (const info of products) {
    assert.equal(isEventProduct(info), true, info.title);
  }
});

test("isTransportFeasible accepts official space-separated and ISO T date-times", () => {
  const context = { showDate: "2026-12-05", showTime: "19:30" };

  assert.equal(isTransportFeasible({
    direction: "outbound",
    arrDateTime: "2026-12-05 15:30:00",
  }, context).ok, true);
  assert.equal(isTransportFeasible({
    direction: "outbound",
    arrDateTime: "2026-12-05T15:30:00",
  }, context).ok, true);
  assert.equal(isTransportFeasible({
    direction: "return",
    depDateTime: "2026-12-06 10:00:00",
  }, context).ok, true);
});

test("isTransportFeasible enforces the three-hour outbound buffer and unknown-time rule", () => {
  for (const { candidate, context, expected, expectedOk, name } of fixtures.outboundCases) {
    const result = isTransportFeasible(candidate, context);
    if (expected) {
      assert.deepEqual(result, expected, name);
    } else {
      assert.equal(result.ok, expectedOk, name);
    }
  }
});

test("isTransportFeasible rejects same-night returns and allows next-day returns", () => {
  for (const { candidate, context, expectedOk, name } of fixtures.returnCases) {
    assert.equal(isTransportFeasible(candidate, context).ok, expectedOk, name);
  }
});

test("buildBudget keeps unknown prices pending and includes fuzzy lower bounds", () => {
  const result = buildBudget(fixtures.budgetInput);

  assert.equal(result.knownTotal, 2800);
  assert.deepEqual(result.pending, ["返程交通"]);
  assert.equal(result.fuzzy, true);
  assert.equal(result.rows.find((row) => row.item === "返程交通").subtotal, null);
  assert.equal(result.rows.find((row) => row.item === "餐饮").subtotal, 400);
  assert.equal(result.rows.find((row) => row.item === "市内交通").subtotal, 200);
});

test("buildBudget marks an unknown return price pending instead of zero", () => {
  const result = buildBudget({ returnPrice: null });

  assert.equal(result.pending.includes("返程交通"), true);
  assert.equal(result.rows.find((row) => row.item === "返程交通").subtotal, null);
});

test("buildBudget prices only scheduled attractions and handles free and missing tickets", () => {
  const result = buildBudget({
    ticketPrice: "100",
    outboundPrice: "100",
    returnPrice: "100",
    hotelPrice: "0",
    hotelNights: 0,
    days: 1,
    travelers: 1,
    attractions: [
      {
        name: "上海迪士尼度假区",
        freePoiStatus: "NOT_FREE",
        ticketInfo: { price: "¥5xx", ticketName: "1日票 成人票" },
      },
      { name: "外滩", freePoiStatus: "FREE", ticketInfo: null },
      { name: "价格待确认景点", freePoiStatus: "NOT_FREE", ticketInfo: null },
    ],
    optionalAttractions: [
      { name: "未排入景点", freePoiStatus: "NOT_FREE", ticketInfo: { price: "999" } },
    ],
  });

  assert.equal(result.knownTotal, 950);
  assert.deepEqual(result.pending, ["景点门票：价格待确认景点"]);
  assert.deepEqual(
    result.rows.filter((row) => row.item.startsWith("景点门票：")).map((row) => [
      row.item,
      row.unitPrice,
      row.subtotal,
    ]),
    [
      ["景点门票：上海迪士尼度假区", 500, 500],
      ["景点门票：外滩", 0, 0],
      ["景点门票：价格待确认景点", null, null],
    ],
  );
  assert.equal(result.rows.some((row) => row.item.includes("未排入景点")), false);
});

test("rankEventPlans prioritizes complete budgets and keeps group ordering stable", () => {
  const result = rankEventPlans(fixtures.plans);

  assert.deepEqual(
    result.feasible.map((plan) => plan.id),
    ["tie-first", "tie-second", "higher-total-cost-city", "lower-total-cost-city"],
  );
  assert.deepEqual(
    result.feasible.map((plan) => plan.budgetComplete),
    [true, true, true, false],
  );
  assert.deepEqual(result.feasible[3].pending, ["返程交通"]);
  assert.equal(result.excluded.length, 1);
  assert.equal(result.excluded[0].id, "same-night-return-excluded");
  assert.match(result.excluded[0].reason, /返程/);
  assert.deepEqual(result.excluded[0].pending, []);
  assert.equal(result.excluded[0].budgetComplete, true);
});

test("rankEventPlans sorts an all-incomplete group by knownTotal and original order", () => {
  const result = rankEventPlans([
    makePlan("incomplete-high", { ticketPrice: "300", returnPrice: null }),
    makePlan("incomplete-tie-first", { ticketPrice: "200", returnPrice: null }),
    makePlan("incomplete-low", { returnPrice: null }),
    makePlan("incomplete-tie-second", { ticketPrice: "200", returnPrice: null }),
  ]);

  assert.deepEqual(
    result.feasible.map((plan) => plan.id),
    ["incomplete-low", "incomplete-tie-first", "incomplete-tie-second", "incomplete-high"],
  );
  for (const plan of result.feasible) {
    assert.equal(plan.budgetComplete, false);
    assert.deepEqual(plan.pending, ["返程交通"]);
  }
});

test("isTransportFeasible rejects invalid directions instead of treating them as returns", () => {
  assert.deepEqual(
    isTransportFeasible(
      { direction: "arrival", depDateTime: "2026-12-06T10:00" },
      { showDate: "2026-12-05", showTime: "19:30" },
    ),
    { ok: false, reason: "交通方向无效，仅支持 outbound 或 return" },
  );
});

test("rankEventPlans excludes missing, duplicate, and invalid transport directions", () => {
  const cases = [
    {
      plan: { ...makePlan("empty-transport"), transport: [] },
      reasons: [/缺少去程交通/, /缺少返程交通/],
    },
    {
      plan: { ...makePlan("missing-outbound"), transport: [{ ...returnLeg }] },
      reasons: [/缺少去程交通/],
    },
    {
      plan: { ...makePlan("missing-return"), transport: [{ ...outbound }] },
      reasons: [/缺少返程交通/],
    },
    {
      plan: {
        ...makePlan("duplicate-outbound"),
        transport: [{ ...outbound }, { ...outbound }, { ...returnLeg }],
      },
      reasons: [/去程交通重复/],
    },
    {
      plan: {
        ...makePlan("duplicate-return"),
        transport: [{ ...outbound }, { ...returnLeg }, { ...returnLeg }],
      },
      reasons: [/返程交通重复/],
    },
    {
      plan: {
        ...makePlan("invalid-direction"),
        transport: [
          { ...outbound },
          { direction: "arrival", depDateTime: "2026-12-06T10:00" },
        ],
      },
      reasons: [/交通方向无效/],
    },
  ];
  const result = rankEventPlans([...cases.map(({ plan }) => plan), makePlan("valid")]);

  assert.deepEqual(result.feasible.map((plan) => plan.id), ["valid"]);
  assert.equal(result.excluded.length, cases.length);
  for (const { plan, reasons } of cases) {
    const excluded = result.excluded.find((entry) => entry.id === plan.id);
    assert.ok(excluded, plan.id);
    for (const pattern of reasons) assert.match(excluded.reason, pattern, plan.id);
  }
});

test("buildBudget rejects invalid quantities with RangeError", () => {
  const cases = [
    ...[0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "2", null]
      .flatMap((value) => [["travelers", value], ["days", value]]),
    ...[-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, "1", null]
      .map((value) => ["hotelNights", value]),
  ];

  for (const [field, value] of cases) {
    assert.throws(
      () => buildBudget({ [field]: value }),
      (error) => error instanceof RangeError && error.message.includes(field),
      `${field}=${String(value)}`,
    );
  }

  assert.doesNotThrow(() => buildBudget({ travelers: 1, days: 1, hotelNights: 0 }));
});

test("rankEventPlans isolates invalid dates, quantities, and malformed plans", () => {
  const result = rankEventPlans([
    { ...makePlan("invalid-date"), showDate: "2026-02-30" },
    makePlan("valid"),
    makePlan("invalid-quantity", { travelers: 0 }),
    null,
  ]);

  assert.deepEqual(result.feasible.map((plan) => plan.id), ["valid"]);
  assert.deepEqual(
    result.excluded.map((plan) => plan.id),
    ["invalid-date", "invalid-quantity", undefined],
  );
  assert.match(result.excluded[0].reason, /showDate/);
  assert.match(result.excluded[1].reason, /travelers/);
  assert.match(result.excluded[2].reason, /./);
  for (const plan of [...result.feasible, ...result.excluded]) {
    assert.equal(typeof plan.budgetComplete, "boolean");
  }
});

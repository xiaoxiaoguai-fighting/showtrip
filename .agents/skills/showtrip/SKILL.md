---
name: showtrip
description: Use when planning a bookable trip around a specified event or comparing event cities by transport feasibility and total budget.
---

# ShowTrip

## 职责边界

模型负责理解意图、补齐必要信息、选择调用模式和解释结果；脚本负责日期计算、交通可行性、预算、排序和 Markdown 生成。不得在模型内心算价格、日期或总成本，不得改写脚本的计算结论。

实时演出、票价、航班、火车、酒店和景点数据只能来自 FlyAI。公开联网工具只可辅助确认演出日期、场馆和开演时间，不可采用其中的价格。不要修改官方 FlyAI Skill，不要读取或输出密钥。

## 正向完整规划

先确认目标演出/艺人、出发城市、演出日期和场馆；日期或场馆未确认时先追问。用户指定演出后，在仓库根目录执行：

```bash
node .agents/skills/showtrip/scripts/showtrip-pipeline.mjs \
  --event "艺人或演出名" --from "出发城市" --show-date YYYY-MM-DD \
  [--city "目的城市"] [--show-time HH:mm] [--venue "场馆"] \
  [--depart-date YYYY-MM-DD] [--return-date YYYY-MM-DD] [--budget 金额] \
  [--cache-dir "缓存目录"] [--replay-dir "回放目录"]
```

根入口 `node scripts/showtrip-pipeline.mjs ...` 等价，仅转发到上述规范实现。

- `--event`、`--from`、`--show-date` 必填；日期必须是真实的 `YYYY-MM-DD`。
- 默认演出前一天出发、演出次日返程；返程不得默认为散场当晚。`depart-date=show-date` 时合并为“抵达 + 演出日”，不安排上午景点，按实际到达时间安排酒店/场馆与演出；早于或晚于演出日的自定义中间日期必须保留，可输出不编价格的自由活动段。
- 未提供 `--show-time` 时，去程必须在演出日前一天到达；提供时须在开演前至少三小时到达。
- 演出候选支持演唱会、音乐节、赛事/比赛和展览等类型，但必须排除酒店、住宿、跟团游及 `hotel_`/`poi_` 混合商品。
- 交通价格依次兼容 `adultPrice`、`ticketPrice` 和旧 `price`。必须对完整 `itemList` 先转换候选并过滤可行性，再按已知价格排序，最后限制推荐与备选展示数量，不得先截取前 6 条。
- 标准输出是生成的 Markdown 相对路径，诊断和错误写标准错误；文件位于当前目录 `demo/`。
- `--cache-dir` 将每个 `status=0` 的 FlyAI 原始 JSON 以 `command+args` 的 SHA-256 稳定哈希命名保存；只保存公开商品响应，不保存账号或凭据。
- `--replay-dir` 只读取同样的哈希缓存，不调用 `flyai`；缺少缓存文件时明确报错并非零退出。相同参数和缓存应生成相同行程。
- 找不到目标艺人/演出时非零退出，不自动换成无关演出；无可行去程时非零退出并提示提前出发，不生成可下单行程。
- Markdown 分开列出已知小计与待确认项，包含餐饮和市内交通估算；每个实际排入行程的景点都以 FlyAI `ticketInfo.price` 进入预算，`FREE=0`，`NOT_FREE` 缺价格进入待确认项，可选或未排入景点不得混入。已知小计超过用户预算时明确超出金额，待确认项非空时提示实际总成本可能进一步增加。正向 CLI 固定按 1 人出预算，不接收人数参数。
- 返程班次早于 12:00 时不安排返程日上午景点，晚返程才保留活动；POI 描述截断必须带省略号。
- 缺图片或链接时省略对应标签；`systemMessage` 位于末尾。

## 反向选场评分

模型先理解预算、时间窗和出发地，用 FlyAI 枚举候选并确认日期/场馆。同艺人多城市最多选择两个候选深算交通与住宿，其余候选不深算。为每个深算候选整理：

```json
{
  "id": "唯一标识",
  "artist": "艺人",
  "city": "城市",
  "showDate": "2026-12-05",
  "showTime": "19:30",
  "transport": [
    { "direction": "outbound", "arrDateTime": "2026-12-05T16:30" },
    { "direction": "return", "depDateTime": "2026-12-06T10:00" }
  ],
  "budget": {
    "ticketPrice": "500",
    "outboundPrice": "300",
    "returnPrice": "200",
    "hotelPrice": "200",
    "hotelNights": 2,
    "days": 3,
    "travelers": 1,
    "attractions": [
      {
        "name": "实际排入的景点",
        "freePoiStatus": "NOT_FREE",
        "ticketInfo": { "price": "¥5xx" }
      }
    ]
  }
}
```

价格使用 FlyAI 原始值；未知价格用 `null`，不可按零计算。开演时间未知时 `showTime` 用 `null`。`attractions` 仅放实际排入行程的景点；免费景点使用 `freePoiStatus: "FREE"`，收费但缺价时 `ticketInfo.price` 用 `null`。将 `{ "plans": [...] }` 通过 stdin 交给评分命令：

```bash
printf '%s' '{"plans":[]}' | node .agents/skills/showtrip/scripts/showtrip-score.mjs
```

stdout 是 `rankEventPlans` 的 JSON：`feasible` 为可行方案，`excluded` 为缺交通、日期/数量无效或时间不可行的方案及原因。每个方案含 `budget`、`knownTotal`、`pending`、`fuzzy` 和 `budgetComplete`。完整预算组排在缺价组之前，各组再按已知成本排序；坏 JSON、缺少 `plans` 或 `plans` 非数组时非零退出。

只推荐 `feasible` 中方案，并解释其排序与限制。`budgetComplete=false` 时只能说“已知小计较低”，同时列出 `pending`，不得称为绝对最便宜或最终总成本；`excluded` 不得进入推荐。

## 结果检查

- 正向输出是否对应用户指定场次，而非搜索池中的热门替代品。
- 去程是否满足到达缓冲，返程是否在演出次日或之后。
- 预算是否同时展示已知小计、待确认项、餐饮、市内交通，以及每个实际排入景点的门票；未排入景点不得进入预算。
- 是否省略空图片/空链接，且保留末尾 `systemMessage`。
- 反向选场是否最多深算两个候选，并原样依据评分 JSON 解释。

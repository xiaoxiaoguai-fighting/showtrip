#!/usr/bin/env node
import { rankEventPlans } from "./showtrip-core.mjs";

async function readStdin() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input;
}

try {
  const input = await readStdin();
  if (!input.trim()) throw new Error("stdin 需要包含 plans 数组的 JSON，不能为空");
  let payload;
  try {
    payload = JSON.parse(input);
  } catch (error) {
    throw new Error(`stdin 不是有效 JSON：${error.message}`);
  }
  if (!payload || Array.isArray(payload) || typeof payload !== "object") {
    throw new Error("JSON 顶层必须是包含 plans 数组的对象");
  }
  if (!Array.isArray(payload.plans)) {
    throw new Error("plans 字段必须是数组");
  }
  process.stdout.write(`${JSON.stringify(rankEventPlans(payload.plans), null, 2)}\n`);
} catch (error) {
  console.error(`[ShowTrip score] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}

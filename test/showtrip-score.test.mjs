import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rankEventPlans } from "../.agents/skills/showtrip/scripts/showtrip-core.mjs";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const scorePath = `${projectRoot}/.agents/skills/showtrip/scripts/showtrip-score.mjs`;
const fixtures = JSON.parse(
  readFileSync(new URL("./fixtures/candidates.json", import.meta.url), "utf8"),
);

function runScore(input) {
  return spawnSync(process.execPath, [scorePath], {
    cwd: projectRoot,
    input,
    encoding: "utf8",
    timeout: 10_000,
  });
}

test("score command reads plans from stdin and returns rankEventPlans JSON", () => {
  const result = runScore(JSON.stringify({ plans: fixtures.plans }));

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), rankEventPlans(fixtures.plans));
  assert.deepEqual(
    JSON.parse(result.stdout).feasible.map((plan) => plan.id),
    ["tie-first", "tie-second", "higher-total-cost-city", "lower-total-cost-city"],
  );
});

test("score command accepts an empty plans array", () => {
  const result = runScore('{"plans":[]}');

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { feasible: [], excluded: [] });
});

test("score command rejects malformed JSON with a nonzero exit", () => {
  const result = runScore("{not-json");

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /JSON/);
  assert.equal(result.stdout, "");
});

test("score command rejects a missing or non-array plans field", () => {
  for (const input of ['{}', '{"plans":{}}', '[]', ""]) {
    const result = runScore(input);

    assert.notEqual(result.status, 0, input);
    assert.match(result.stderr, /plans|JSON/, input);
    assert.equal(result.stdout, "", input);
  }
});

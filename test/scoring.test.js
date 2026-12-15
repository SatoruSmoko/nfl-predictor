import test from "node:test";
import assert from "node:assert/strict";
import { scoringBreakdown } from "../lib/model.js";

test("projected scores break down into touchdowns and field goals", () => {
  assert.equal(scoringBreakdown(13), "1 TD · 2 FG");
  assert.equal(scoringBreakdown(24), "3 TD · 1 FG");
  assert.equal(scoringBreakdown(21), "3 TD");
  assert.equal(scoringBreakdown(20), "2 TD · 2 FG");
  assert.equal(scoringBreakdown(17), "2 TD · 1 FG");
  assert.equal(scoringBreakdown(9), "3 FG");
  assert.equal(scoringBreakdown(7), "1 TD");
  assert.equal(scoringBreakdown(3), "1 FG");
  assert.equal(scoringBreakdown(0), "0");
});

test("safeties only appear when the total cannot be made from TD and FG", () => {
  assert.equal(scoringBreakdown(2), "1 S");
  assert.equal(scoringBreakdown(5), "1 FG · 1 S");
  assert.equal(scoringBreakdown(8), "2 FG · 1 S");
  assert.equal(scoringBreakdown(1), "1 pt");
});

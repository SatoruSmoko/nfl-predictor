import test from "node:test";
import assert from "node:assert/strict";
import { scoringBreakdown } from "../lib/model.js";

test("projected scores break down into realistic touchdown and field-goal mixes", () => {
  assert.equal(scoringBreakdown(24), "3 TD · 1 FG");
  assert.equal(scoringBreakdown(21), "3 TD");
  assert.equal(scoringBreakdown(20), "2 TD · 2 FG");
  assert.equal(scoringBreakdown(17), "2 TD · 1 FG");
  assert.equal(scoringBreakdown(13), "1 TD · 2 FG");
  assert.equal(scoringBreakdown(7), "1 TD");
  assert.equal(scoringBreakdown(3), "1 FG");
  assert.equal(scoringBreakdown(0), "0");
});

test("a 15-point projection gets a touchdown instead of five field goals", () => {
  assert.equal(scoringBreakdown(15), "1 TD · 2 FG · 1 S");
});

test("low totals stay kick-heavy", () => {
  assert.equal(scoringBreakdown(9), "3 FG");
  assert.equal(scoringBreakdown(6), "2 FG");
  assert.equal(scoringBreakdown(11), "3 FG · 1 S");
  assert.equal(scoringBreakdown(1), "1 pt");
});

test("safeties appear when they are the best way to reach the total", () => {
  assert.equal(scoringBreakdown(2), "1 S");
  assert.equal(scoringBreakdown(5), "1 FG · 1 S");
  assert.equal(scoringBreakdown(8), "2 FG · 1 S");
});

test("every breakdown adds up to the projected total", () => {
  for (let points = 0; points <= 60; points++) {
    const text = scoringBreakdown(points);
    if (points === 0) {
      assert.equal(text, "0");
      continue;
    }
    if (points === 1) {
      assert.equal(text, "1 pt");
      continue;
    }
    let sum = 0;
    for (const part of text.split(" · ")) {
      const [, count, unit] = part.match(/^(\d+) (TD|FG|S)$/) || [];
      assert.ok(count, `unparsable part "${part}" in "${text}"`);
      const pointsPer = unit === "TD" ? 7 : unit === "FG" ? 3 : 2;
      sum += Number(count) * pointsPer;
    }
    assert.equal(sum, points, `"${text}" should equal ${points}`);
  }
});

test("long form spells out the scoring mix", () => {
  assert.equal(scoringBreakdown(24, { long: true }), "3 touchdowns, 1 field goal");
  assert.equal(scoringBreakdown(15, { long: true }), "1 touchdown, 2 field goals, 1 safety");
  assert.equal(scoringBreakdown(2, { long: true }), "1 safety");
  assert.equal(scoringBreakdown(1, { long: true }), "1 point");
});

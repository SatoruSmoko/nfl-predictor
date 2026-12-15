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
  assert.equal(scoringBreakdown(0), "0");
});

test("a 15-point projection reads as two touchdowns, not five field goals", () => {
  assert.equal(scoringBreakdown(15), "≈2 TD");
  assert.equal(scoringBreakdown(18), "≈2 TD · 1 FG");
  assert.equal(scoringBreakdown(22), "≈3 TD");
});

test("low totals stay kick-heavy", () => {
  assert.equal(scoringBreakdown(9), "3 FG");
  assert.equal(scoringBreakdown(6), "2 FG");
  assert.equal(scoringBreakdown(2), "2 pts");
  assert.equal(scoringBreakdown(1), "1 pt");
});

test("safeties never appear", () => {
  for (let points = 0; points <= 60; points++) {
    assert.doesNotMatch(scoringBreakdown(points), /(^| )S( |$)/);
  }
});

test("every breakdown is within one point of the projected total", () => {
  for (let points = 0; points <= 60; points++) {
    const text = scoringBreakdown(points);
    if (points < 6) continue;
    let sum = 0;
    for (const part of text.replace(/^≈/, "").split(" · ")) {
      const [, count, unit] = part.match(/^(\d+) (TD|FG)$/) || [];
      assert.ok(count, `unparsable part "${part}" in "${text}"`);
      sum += Number(count) * (unit === "TD" ? 7 : 3);
    }
    assert.ok(Math.abs(sum - points) <= 1, `"${text}" should be within 1 of ${points}`);
    if (sum !== points) assert.match(text, /^≈/, `"${text}" should be marked approximate`);
  }
});

test("long form spells out the scoring mix", () => {
  assert.equal(scoringBreakdown(24, { long: true }), "3 touchdowns, 1 field goal");
  assert.equal(scoringBreakdown(15, { long: true }), "about 2 touchdowns");
  assert.equal(scoringBreakdown(2, { long: true }), "2 points");
  assert.equal(scoringBreakdown(1, { long: true }), "1 point");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyProbeRounds, collectFailedTests } from "../src/flake-detector.js";

test("classifyProbeRounds separates flaky, alwaysFailing and stable tests in sorted order", () => {
  const rounds = [
    { round: 1, tests: [{ name: "z stable", passed: true }, { name: "b flaky", passed: true }, { name: "a flaky", passed: false }] },
    { round: 2, tests: [{ name: "z stable", passed: true }, { name: "b flaky", passed: false }, { name: "a flaky", passed: true }] },
    { round: 3, tests: [{ name: "z stable", passed: true }, { name: "b flaky", passed: true }, { name: "a flaky", passed: true }, { name: "c always", passed: false }] },
    { round: 4, tests: [{ name: "c always", passed: false }] }
  ];
  const result = classifyProbeRounds(rounds);
  assert.deepEqual(result.flaky, ["a flaky", "b flaky"]);
  assert.deepEqual(result.alwaysFailing, ["c always"]);
  assert.deepEqual(result.stable, ["z stable"]);
  assert.equal(result.details.length, 2);
  assert.deepEqual(result.details.find((entry) => entry.name === "a flaky").failedIn, [1]);
  assert.deepEqual(result.details.find((entry) => entry.name === "a flaky").passedIn, [2, 3]);
  assert.deepEqual(result.details.find((entry) => entry.name === "b flaky").failedIn, [2]);
});

test("classifyProbeRounds handles empty input and missing tests arrays", () => {
  const result = classifyProbeRounds([{ round: 1 }, { round: 2, tests: [] }]);
  assert.deepEqual(result, { flaky: [], alwaysFailing: [], stable: [], details: [] });
});

test("collectFailedTests aggregates failures across rounds sorted by name", () => {
  const failures = collectFailedTests([
    { round: 1, tests: [{ name: "b", passed: false }, { name: "a", passed: true }] },
    { round: 2, tests: [{ name: "b", passed: false }, { name: "a", passed: false }] },
    { round: 3 }
  ]);
  assert.deepEqual(failures, [
    { name: "a", roundsFailed: [2] },
    { name: "b", roundsFailed: [1, 2] }
  ]);
});

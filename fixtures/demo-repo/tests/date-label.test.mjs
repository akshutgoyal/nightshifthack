import assert from "node:assert/strict";
import { formatDateLabel } from "../src/date-label.js";

export default [
  {
    name: "date: labels a UTC instant with its UTC calendar date",
    run() {
      assert.equal(formatDateLabel("2026-12-17T23:30:00.000Z"), "2026-12-17");
    }
  }
];

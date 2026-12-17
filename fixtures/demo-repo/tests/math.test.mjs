import assert from "node:assert/strict";
import { add, clamp } from "../src/math.js";

export default [
  {
    name: "math: adds two numbers",
    run() {
      assert.equal(add(2, 3), 5);
    }
  },
  {
    name: "math: clamps values into range",
    run() {
      assert.equal(clamp(15, 0, 10), 10);
      assert.equal(clamp(-3, 0, 10), 0);
    }
  }
];

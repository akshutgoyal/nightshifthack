import assert from "node:assert/strict";
import { profileCache } from "../src/cache.js";

export default [
  {
    name: "cache: stores a user profile",
    run() {
      profileCache.set("42", { name: "Ada" });
      assert.equal(profileCache.get("42").name, "Ada");
    }
  },
  {
    // BUG (order-dependent): assumes a fresh process, but "stores a user profile" leaves an entry
    // behind when it runs earlier in the shuffled order.
    name: "cache: starts empty",
    run() {
      assert.equal(profileCache.size, 0, "cache should be empty before this test runs");
    }
  }
];

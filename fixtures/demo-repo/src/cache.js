// Shared in-memory profile cache. Because it is a module-level singleton, entries survive
// between tests that run in the same process unless a test clears it first.
export const profileCache = new Map();

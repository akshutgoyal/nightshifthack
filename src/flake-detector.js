/**
 * Pure flake classification. A test is flaky when it failed in at least one probe round and
 * passed in at least one other. A test that failed in every round is a consistent failure,
 * not a flake. Tests are sorted by name so downstream agents see a deterministic report.
 */
export function classifyProbeRounds(rounds) {
  const byName = new Map();

  for (const round of rounds) {
    for (const test of round.tests ?? []) {
      if (!byName.has(test.name)) {
        byName.set(test.name, { name: test.name, passedIn: [], failedIn: [] });
      }
      const entry = byName.get(test.name);
      if (test.passed) entry.passedIn.push(round.round);
      else entry.failedIn.push(round.round);
    }
  }

  const flaky = [];
  const alwaysFailing = [];
  const stable = [];
  const details = [];

  for (const entry of [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.failedIn.length > 0 && entry.passedIn.length > 0) {
      flaky.push(entry.name);
      details.push(entry);
    } else if (entry.failedIn.length > 0) {
      alwaysFailing.push(entry.name);
    } else {
      stable.push(entry.name);
    }
  }

  return { flaky, alwaysFailing, stable, details };
}

/** Collect every test that failed in at least one verification round. */
export function collectFailedTests(rounds) {
  const failures = new Map();
  for (const round of rounds) {
    for (const test of round.tests ?? []) {
      if (test.passed) continue;
      if (!failures.has(test.name)) failures.set(test.name, []);
      failures.get(test.name).push(round.round);
    }
  }
  return [...failures.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, roundsFailed]) => ({ name, roundsFailed }));
}

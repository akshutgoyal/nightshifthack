import assert from "node:assert/strict";
import { test } from "node:test";
import { checkQualityGate, fetchSonarOverview } from "../src/sonar.js";

const baseArgs = {
  hostUrl: "https://sonar.example.com",
  projectKey: "project_key",
  token: "secret",
  branch: undefined
};

test("checkQualityGate fails closed without a token or project key", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return { ok: true, json: async () => ({}) }; };
  const noToken = await checkQualityGate({ ...baseArgs, token: "", fetchImpl });
  assert.equal(noToken.status, "blocked");
  assert.match(noToken.reason, /SONAR_TOKEN/);
  const noKey = await checkQualityGate({ ...baseArgs, projectKey: "", fetchImpl });
  assert.equal(noKey.status, "blocked");
  assert.match(noKey.reason, /SONAR_PROJECT_KEY/);
  assert.equal(called, false);
});

test("checkQualityGate rejects invalid host URLs without fetching", async () => {
  const result = await checkQualityGate({ ...baseArgs, hostUrl: "https://[bad", fetchImpl: async () => { throw new Error("should not fetch"); } });
  assert.equal(result.status, "blocked");
  assert.match(result.reason, /Invalid SONAR_HOST_URL/);
});

test("checkQualityGate calls the Web API and maps an OK gate", async () => {
  let requestedUrl;
  let requestedInit;
  const fetchImpl = async (url, init) => {
    requestedUrl = url;
    requestedInit = init;
    return {
      ok: true,
      json: async () => ({
        projectStatus: {
          status: "OK",
          conditions: [{ metricKey: "new_coverage", status: "OK", actualValue: "91.2", errorThreshold: "80" }]
        }
      })
    };
  };
  const result = await checkQualityGate({ ...baseArgs, branch: "nightshift/fix-1", fetchImpl });
  assert.equal(requestedUrl.origin, "https://sonar.example.com");
  assert.equal(requestedUrl.pathname, "/api/qualitygates/project_status");
  assert.equal(requestedUrl.searchParams.get("projectKey"), "project_key");
  assert.equal(requestedUrl.searchParams.get("branch"), "nightshift/fix-1");
  assert.equal(requestedInit.headers.Authorization, "Bearer secret");
  assert.equal(result.status, "OK");
  assert.equal(result.branch, "nightshift/fix-1");
  assert.equal(result.projectKey, "project_key");
  assert.deepEqual(result.conditions, [{ metricKey: "new_coverage", status: "OK", actualValue: "91.2", errorThreshold: "80" }]);
});

test("checkQualityGate returns ERROR statuses and defaults branch to default", async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({ projectStatus: { status: "ERROR", conditions: [{ metricKey: "new_coverage", status: "ERROR" }] } })
  });
  const result = await checkQualityGate({ ...baseArgs, hostUrl: "https://sonar.example.com/", fetchImpl });
  assert.equal(result.status, "ERROR");
  assert.equal(result.branch, "default");
  assert.deepEqual(result.conditions, [{ metricKey: "new_coverage", status: "ERROR" }]);
});

test("checkQualityGate blocks on HTTP, network, JSON and schema failures", async () => {
  const http = await checkQualityGate({ ...baseArgs, fetchImpl: async () => ({ ok: false, status: 500 }) });
  assert.equal(http.status, "blocked");
  assert.match(http.reason, /HTTP 500/);

  const network = await checkQualityGate({ ...baseArgs, fetchImpl: async () => { throw new Error("socket hang up"); } });
  assert.equal(network.status, "blocked");
  assert.match(network.reason, /socket hang up/);

  const badJson = await checkQualityGate({ ...baseArgs, fetchImpl: async () => ({ ok: true, json: async () => { throw new Error("not json"); } }) });
  assert.equal(badJson.status, "blocked");
  assert.match(badJson.reason, /invalid JSON/);

  const noStatus = await checkQualityGate({ ...baseArgs, fetchImpl: async () => ({ ok: true, json: async () => ({ projectStatus: {} }) }) });
  assert.equal(noStatus.status, "blocked");
  assert.match(noStatus.reason, /missing projectStatus\.status/);

  const noConditions = await checkQualityGate({ ...baseArgs, fetchImpl: async () => ({ ok: true, json: async () => ({ projectStatus: { status: "OK" } }) }) });
  assert.equal(noConditions.status, "OK");
  assert.deepEqual(noConditions.conditions, []);
});

const overviewMeasures = [
  { metric: "alert_status", value: "OK" },
  { metric: "bugs", value: "3" },
  { metric: "vulnerabilities", value: "0" },
  { metric: "code_smells", value: "12" },
  { metric: "coverage", value: "87.5" },
  { metric: "duplicated_lines_density", value: "1.2" },
  { metric: "ncloc", value: "4200" },
  { metric: "sqale_rating", value: "1.0" },
  { metric: "reliability_rating", value: "1.0" },
  { metric: "security_rating", value: "1.0" }
];

test("fetchSonarOverview requests the measures API and maps the snapshot fields", async () => {
  let requestedUrl;
  let requestedInit;
  const fetchImpl = async (url, init) => {
    requestedUrl = url;
    requestedInit = init;
    return { ok: true, json: async () => ({ component: { key: "project_key", measures: overviewMeasures } }) };
  };
  const result = await fetchSonarOverview({ ...baseArgs, fetchImpl });

  assert.equal(requestedUrl.origin, "https://sonar.example.com");
  assert.equal(requestedUrl.pathname, "/api/measures/component");
  assert.equal(requestedUrl.searchParams.get("component"), "project_key");
  assert.equal(
    requestedUrl.searchParams.get("metricKeys"),
    "alert_status,bugs,vulnerabilities,code_smells,coverage,duplicated_lines_density,ncloc,sqale_rating,reliability_rating,security_rating"
  );
  assert.equal(requestedInit.headers.Authorization, "Bearer secret");
  assert.equal(result.available, true);
  assert.equal(result.qualityGate, "OK");
  assert.equal(result.bugs, 3);
  assert.equal(result.vulnerabilities, 0);
  assert.equal(result.codeSmells, 12);
  assert.equal(result.coverage, 87.5);
  assert.equal(result.duplicatedLinesDensity, 1.2);
  assert.equal(result.linesOfCode, 4200);
  assert.equal(result.maintainabilityRating, "1.0");
  assert.equal(result.reliabilityRating, "1.0");
  assert.equal(result.securityRating, "1.0");
  assert.equal(result.projectKey, "project_key");
  assert.equal(typeof result.checkedAt, "string");
  assert.ok(!Number.isNaN(Date.parse(result.checkedAt)));
});

test("fetchSonarOverview fails soft without token or project key", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return { ok: true, json: async () => ({}) }; };
  const noToken = await fetchSonarOverview({ ...baseArgs, token: "", fetchImpl });
  assert.equal(noToken.available, false);
  assert.match(noToken.reason, /SONAR_TOKEN/);
  const noKey = await fetchSonarOverview({ ...baseArgs, projectKey: "", fetchImpl });
  assert.equal(noKey.available, false);
  assert.match(noKey.reason, /SONAR_PROJECT_KEY/);
  assert.equal(called, false);
});

test("fetchSonarOverview rejects invalid host URLs without fetching", async () => {
  const result = await fetchSonarOverview({ ...baseArgs, hostUrl: "https://[bad", fetchImpl: async () => { throw new Error("should not fetch"); } });
  assert.equal(result.available, false);
  assert.match(result.reason, /Invalid SONAR_HOST_URL/);
});

test("fetchSonarOverview fails soft on HTTP, network, JSON and schema failures", async () => {
  const http = await fetchSonarOverview({ ...baseArgs, fetchImpl: async () => ({ ok: false, status: 500 }) });
  assert.equal(http.available, false);
  assert.match(http.reason, /HTTP 500/);

  const network = await fetchSonarOverview({ ...baseArgs, fetchImpl: async () => { throw new Error("socket hang up"); } });
  assert.equal(network.available, false);
  assert.match(network.reason, /socket hang up/);

  const badJson = await fetchSonarOverview({ ...baseArgs, fetchImpl: async () => ({ ok: true, json: async () => { throw new Error("not json"); } }) });
  assert.equal(badJson.available, false);
  assert.match(badJson.reason, /invalid JSON/);

  const noComponent = await fetchSonarOverview({ ...baseArgs, fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
  assert.equal(noComponent.available, false);
  assert.match(noComponent.reason, /missing component\.measures/);

  const noMeasures = await fetchSonarOverview({ ...baseArgs, fetchImpl: async () => ({ ok: true, json: async () => ({ component: {} }) }) });
  assert.equal(noMeasures.available, false);
  assert.match(noMeasures.reason, /missing component\.measures/);
});

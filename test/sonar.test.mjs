import assert from "node:assert/strict";
import { test } from "node:test";
import { checkQualityGate } from "../src/sonar.js";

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
  const result = await checkQualityGate({ ...baseArgs, hostUrl: "http://[bad", fetchImpl: async () => { throw new Error("should not fetch"); } });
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

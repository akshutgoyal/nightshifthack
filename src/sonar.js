/**
 * Ask SonarQube for the quality gate status of a project (main branch by default).
 * Fail-closed: a missing token, network error, or malformed response returns status "blocked",
 * and the cycle guard only merges when status is exactly "OK".
 */
export async function checkQualityGate({ hostUrl, projectKey, token, branch, fetchImpl = fetch, timeoutMs = 15_000 }) {
  const checkedAt = new Date().toISOString();

  if (!token) {
    return { status: "blocked", reason: "SONAR_TOKEN is not configured; refusing to merge (fail closed).", checkedAt };
  }
  if (!projectKey) {
    return { status: "blocked", reason: "SONAR_PROJECT_KEY is not configured; refusing to merge (fail closed).", checkedAt };
  }

  let url;
  try {
    const base = hostUrl.endsWith("/") ? hostUrl : `${hostUrl}/`;
    url = new URL("/api/qualitygates/project_status", base);
  } catch {
    return { status: "blocked", reason: `Invalid SONAR_HOST_URL: ${hostUrl}`, checkedAt };
  }
  url.searchParams.set("projectKey", projectKey);
  if (branch) url.searchParams.set("branch", branch);

  let response;
  try {
    response = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    return { status: "blocked", reason: `SonarQube request failed: ${error.message}`, checkedAt };
  }

  if (!response.ok) {
    return { status: "blocked", reason: `SonarQube API returned HTTP ${response.status}`, checkedAt };
  }

  let body;
  try {
    body = await response.json();
  } catch {
    return { status: "blocked", reason: "SonarQube API returned invalid JSON", checkedAt };
  }

  const projectStatus = body?.projectStatus;
  if (!projectStatus?.status) {
    return { status: "blocked", reason: "SonarQube response is missing projectStatus.status", checkedAt };
  }

  const conditions = (projectStatus.conditions ?? []).map((condition) => {
    const mapped = { metricKey: condition.metricKey, status: condition.status };
    if (condition.actualValue !== undefined) mapped.actualValue = condition.actualValue;
    if (condition.errorThreshold !== undefined) mapped.errorThreshold = condition.errorThreshold;
    return mapped;
  });

  return {
    status: projectStatus.status,
    conditions,
    checkedAt,
    projectKey,
    branch: branch ?? "default"
  };
}

const OVERVIEW_METRIC_KEYS = [
  "alert_status",
  "bugs",
  "vulnerabilities",
  "code_smells",
  "coverage",
  "duplicated_lines_density",
  "ncloc",
  "sqale_rating",
  "reliability_rating",
  "security_rating"
];

function overviewNumber(measures, metric) {
  const raw = measures.get(metric);
  if (raw === undefined || raw === null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function overviewString(measures, metric) {
  const raw = measures.get(metric);
  if (raw === undefined || raw === null || raw === "") return null;
  return String(raw);
}

/**
 * Fetch a best-effort SonarQube Cloud project health snapshot for the morning report.
 * Fail-soft: never throws; returns { available: false, reason } when data cannot be read.
 */
export async function fetchSonarOverview({ hostUrl, projectKey, token, fetchImpl = fetch, timeoutMs = 15_000 }) {
  const checkedAt = new Date().toISOString();

  if (!token) {
    return { available: false, reason: "SONAR_TOKEN is not configured" };
  }
  if (!projectKey) {
    return { available: false, reason: "SONAR_PROJECT_KEY is not configured" };
  }

  let url;
  try {
    const base = hostUrl.endsWith("/") ? hostUrl : `${hostUrl}/`;
    url = new URL("/api/measures/component", base);
  } catch {
    return { available: false, reason: `Invalid SONAR_HOST_URL: ${hostUrl}` };
  }
  url.searchParams.set("component", projectKey);
  url.searchParams.set("metricKeys", OVERVIEW_METRIC_KEYS.join(","));

  let response;
  try {
    response = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    return { available: false, reason: `SonarQube request failed: ${error.message}` };
  }

  if (!response.ok) {
    return { available: false, reason: `SonarQube API returned HTTP ${response.status}` };
  }

  let body;
  try {
    body = await response.json();
  } catch {
    return { available: false, reason: "SonarQube API returned invalid JSON" };
  }

  const measuresList = body?.component?.measures;
  if (!body?.component || !Array.isArray(measuresList)) {
    return { available: false, reason: "SonarQube response is missing component.measures" };
  }

  const measures = new Map();
  for (const measure of measuresList) {
    if (measure && typeof measure.metric === "string") {
      measures.set(measure.metric, measure.value);
    }
  }

  return {
    available: true,
    qualityGate: overviewString(measures, "alert_status"),
    bugs: overviewNumber(measures, "bugs"),
    vulnerabilities: overviewNumber(measures, "vulnerabilities"),
    codeSmells: overviewNumber(measures, "code_smells"),
    coverage: overviewNumber(measures, "coverage"),
    duplicatedLinesDensity: overviewNumber(measures, "duplicated_lines_density"),
    linesOfCode: overviewNumber(measures, "ncloc"),
    maintainabilityRating: overviewString(measures, "sqale_rating"),
    reliabilityRating: overviewString(measures, "reliability_rating"),
    securityRating: overviewString(measures, "security_rating"),
    checkedAt,
    projectKey
  };
}

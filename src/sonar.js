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

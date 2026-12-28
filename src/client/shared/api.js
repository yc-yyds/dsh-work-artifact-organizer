// Shared workspace persistence and JSON API helpers.

function lastWorkspace() {
  try { return window.localStorage.getItem(LAST_WORKSPACE) || ""; }
  catch { return rememberedId; }
}

function rememberWorkspace(id) {
  rememberedId = id;
  try {
    if (id) window.localStorage.setItem(LAST_WORKSPACE, id);
    else window.localStorage.removeItem(LAST_WORKSPACE);
  } catch {
    // If storage is disabled, the current workbench remains usable.
  }
}

class ApiError extends Error {
  constructor(code, message, field) {
    super(message || "");
    this.name = "ApiError";
    this.code = code || "generic";
    this.field = field;
  }
}

async function requestJson(url, body, signal) {
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, clientVersion: CLIENT_VERSION }),
      signal,
    });
  } catch (error) {
    throw new ApiError("network", error && error.message ? error.message : "");
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    const missingRoute = response.status === 404 || response.status === 405;
    throw new ApiError(missingRoute ? "version_mismatch" : "bad_response", "");
  }
  if (!payload || typeof payload !== "object") {
    throw new ApiError("bad_response", "");
  }
  if ((payload.ok === true || payload.pluginVersion !== undefined) && payload.pluginVersion !== CLIENT_VERSION) {
    throw new ApiError("version_mismatch");
  }
  if (payload.ok !== true) {
    const info = payload.error && typeof payload.error === "object" ? payload.error : {};
    throw new ApiError(info.code || "generic", info.message || "", info.field);
  }
  return payload;
}

async function apiPost(route, body, signal) {
  const payload = await requestJson(API_BASE + "/" + route, body, signal);
  if (route === "archive") {
    if (!("archive" in payload)) throw new ApiError("version_mismatch");
    return payload;
  }
  if (typeof payload.revision !== "string" || !("fallbackId" in payload)) {
    throw new ApiError("version_mismatch");
  }
  if (!Array.isArray(payload.categories) || !payload.categories.every(isCategory)) {
    throw new ApiError("bad_response", "");
  }
  if ((route === "create" || route === "update") && !isCategory(payload.category)) {
    throw new ApiError("bad_response", "");
  }
  return payload;
}

async function apiArchive(route, body, signal) {
  const payload = await requestJson(ARCHIVE_API_BASE + "/" + route, body, signal);
  if (payload.pluginVersion !== CLIENT_VERSION) throw new ApiError("version_mismatch");
  return payload;
}

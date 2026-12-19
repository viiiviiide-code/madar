const TOKEN_KEY = "madar_token";
const USER_KEY = "madar_user";

export const auth = {
  getToken: () => localStorage.getItem(TOKEN_KEY),
  getUser: () => {
    try { return JSON.parse(localStorage.getItem(USER_KEY) || "null"); }
    catch { return null; }
  },
  setSession: (token, user) => {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  },
  clearSession: () => {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  },
};

// وقتی توکن نامعتبر/منقضی باشد (۴۰۱)، سراسر اپ باید به صفحهٔ ورود برگردد.
let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn || (() => {}); };

function authHeaders() {
  const t = auth.getToken();
  return t ? { Authorization: "Bearer " + t } : {};
}

async function handle(r) {
  if (r.status === 401) {
    auth.clearSession();
    onUnauthorized();
    throw new Error("ورود لازم است");
  }
  let data;
  try { data = await r.json(); } catch { data = null; }
  if (!r.ok) throw new Error((data && data.error) || "خطا در ارتباط با سرور");
  return data;
}

const j = (r) => handle(r);
const send = (m) => (url, body) =>
  fetch(url, {
    method: m,
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
  }).then(j);
const get = (url) => fetch(url, { headers: { ...authHeaders() } }).then(j);
const del = (url) => fetch(url, { method: "DELETE", headers: { ...authHeaders() } }).then(j);

export const api = {
  login: (username, password) =>
    fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    }).then(j),
  me: () => get("/api/me"),
  changePassword: (currentPassword, newPassword) =>
    send("PUT")("/api/account/password", { currentPassword, newPassword }),

  users: () => get("/api/users"),
  templateSyncPreview: (templateId) => get(`/api/templates/${templateId}/sync`),
  templateSyncApply: (templateId) => send("POST")(`/api/templates/${templateId}/sync`, {}),
  linkTemplateSource: (templateId, sourceId) => send("POST")(`/api/templates/${templateId}/link-source`, { source_id: sourceId }),
  setTemplateHidden: (templateId, hidden) => send("PUT")(`/api/templates/${templateId}/hidden`, { hidden: hidden ? 1 : 0 }),
  copyTemplateToUser: (templateId, userId, label) => send("POST")(`/api/templates/${templateId}/copy-to-user`, { user_id: userId, label }),
  addUser: (username, password, role, owner) => send("POST")("/api/users", { username, password, role, owner: !!owner }),
  updateUser: (id, patch) => send("PUT")("/api/users/" + id, patch),
  delUser: (id) => del("/api/users/" + id),
  userPermissions: (userId) => get(`/api/users/${userId}/permissions`),
  grantPermission: (userId, { template_id, project_id }) =>
    send("POST")(`/api/users/${userId}/permissions`, { template_id, project_id }),
  revokePermission: (userId, permId) => del(`/api/users/${userId}/permissions/${permId}`),

  settings: () => get("/api/settings"),
  saveSettings: (obj) => send("PUT")("/api/settings", obj),

  types: () => get("/api/types"),
  thumb: (u, w = 480) => get("/api/thumb?u=" + encodeURIComponent(u) + "&w=" + w),
  addType: (t) => send("POST")("/api/types", t),
  delType: (id) => del("/api/types/" + id),

  platforms: () => get("/api/platforms"),
  addPlatform: (label, logo_url, type) => send("POST")("/api/platforms", { label, logo_url: logo_url || null, type: type === "tv" ? "tv" : "social" }),
  updatePlatform: (id, patch) => send("PUT")("/api/platforms/" + id, patch),
  delPlatform: (id) => del("/api/platforms/" + id),

  keywords: (prefix) => get("/api/keywords?prefix=" + encodeURIComponent(prefix)),
  fieldValues: (field) => get("/api/field-values?field=" + encodeURIComponent(field)),
  statLabels: (prefix) => get("/api/stat-labels" + (prefix ? "?prefix=" + encodeURIComponent(prefix) : "")),

  templates: () => get("/api/templates"),
  addTemplate: (t) => send("POST")("/api/templates", t),
  updateTemplate: (id, t) => send("PUT")("/api/templates/" + id, t),
  reorderActivities: (templateId, ids) => send("PUT")(`/api/templates/${templateId}/order`, { ids }),
  reorderWorks: (projectId, ids) => send("PUT")(`/api/projects/${projectId}/works-order`, { ids }),
  hlsStatus: () => get("/api/hls/status"),
  hlsBackfill: () => send("POST")("/api/hls/backfill", {}),
  hlsSetWindow: (start, end) => send("PUT")("/api/hls/window", { start, end }),
  setTemplateHeaderTitle: (id, header_title) => send("PUT")(`/api/templates/${id}/header-title`, { header_title }),
  toggleTemplateLock: (id, locked) => send("PUT")(`/api/templates/${id}/lock`, { locked }),
  delTemplate: (id) => del("/api/templates/" + id),
  featuredWorks: (templateId) => get("/api/templates/" + templateId + "/featured-works"),
  templateReport: (templateId) => get("/api/templates/" + templateId + "/report"),

  projects: (opts = {}) => {
    const qs = new URLSearchParams();
    if (opts.templateId) qs.set("templateId", opts.templateId);
    else if (opts.from && opts.to) { qs.set("from", opts.from); qs.set("to", opts.to); }
    const s = qs.toString();
    return get("/api/projects" + (s ? "?" + s : ""));
  },
  allProjects: () => get("/api/projects/all"),
  project: (id) => get("/api/projects/" + id),
  addProject: (p) => send("POST")("/api/projects", p),
  updateProject: (id, p) => send("PUT")("/api/projects/" + id, p),
  delProject: (id) => del("/api/projects/" + id),
  duplicateProject: (id, templateId) => send("POST")(`/api/projects/${id}/duplicate`, { template_id: templateId ?? null }),
  saveStats: (id, stats) => send("PUT")(`/api/projects/${id}/stats`, { stats }),

  works: (params) => {
    const qs = new URLSearchParams(params).toString();
    return get("/api/works?" + qs);
  },
  work: (id) => get("/api/works/" + id),
  addWork: (w) => send("POST")("/api/works", w),
  mergeWorks: (projectId, ids) => send("POST")(`/api/projects/${projectId}/works/merge`, { ids }),
  // تطبیق اثرهای اکسل با فایل‌ها (server/recon.js)
  importRows: (projectId, rows, dry = false) => send("POST")(`/api/projects/${projectId}/import-rows`, { rows, dry }),
  claimFile: (projectId, f) => send("POST")(`/api/projects/${projectId}/files/claim`, f),
  recon: (projectId) => get(`/api/projects/${projectId}/recon`),
  attachFile: (projectId, looseId, workId, expect) => send("POST")(`/api/projects/${projectId}/files/attach`, { loose_id: looseId, work_id: workId, expect }),
  detachFile: (workId, mediaId) => send("POST")(`/api/works/${workId}/files/detach`, { media_id: mediaId }),
  dropLooseFile: (projectId, looseId) => del(`/api/projects/${projectId}/files/${looseId}`),
  updateWork: (id, w) => send("PUT")("/api/works/" + id, w),
  updateWorkEngagement: (id, patch) => send("PUT")(`/api/works/${id}/engagement`, patch),
  delWork: (id) => del("/api/works/" + id),
  duplicateWork: (id, projectId, move) => send("POST")(`/api/works/${id}/duplicate`, { project_id: projectId, move: !!move }),
  similar: (id) => get(`/api/works/${id}/similar`),
  getShareLink: (workId) => send("POST")(`/api/works/${workId}/share`, {}),
  revokeShareLink: (workId) => del(`/api/works/${workId}/share`),
  // صفحهٔ نخست پیش از ورود
  publicLanding: () => fetch("/api/public/landing").then(j),
  landing: () => get("/api/landing"),
  landingCandidates: (q) => get("/api/landing/candidates?q=" + encodeURIComponent(q || "")),
  saveLanding: (patch) => send("PUT")("/api/landing", patch),
  publicWork: (token) => fetch("/api/public/works/" + encodeURIComponent(token)).then(j),

  upload: (file) => {
    const fd = new FormData();
    fd.append("file", file);
    return fetch("/api/upload", { method: "POST", headers: { ...authHeaders() }, body: fd }).then(j);
  },
  // XHR-based upload with real progress percentage (fetch doesn't expose upload progress)
  // optional `signal` (AbortController) cancels the upload; network failures are
  // rejected with err.network = true so the upload queue can retry them.
  uploadWithProgress: (file, onProgress, signal) =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      if (signal) {
        if (signal.aborted) { reject(Object.assign(new Error("لغو شد"), { aborted: true })); return; }
        signal.addEventListener("abort", () => xhr.abort(), { once: true });
      }
      xhr.onabort = () => reject(Object.assign(new Error("لغو شد"), { aborted: true }));
      xhr.open("POST", "/api/upload");
      const t = auth.getToken();
      if (t) xhr.setRequestHeader("Authorization", "Bearer " + t);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
      };
      xhr.onload = () => {
        if (xhr.status === 401) { auth.clearSession(); onUnauthorized(); reject(new Error("ورود لازم است")); return; }
        try {
          const data = JSON.parse(xhr.responseText);
          if (xhr.status >= 200 && xhr.status < 300) resolve(data);
          else reject(new Error(data?.error || "خطا در بارگذاری"));
        } catch {
          // e.g. nginx 413/502 HTML pages instead of JSON
          reject(new Error(xhr.status === 413 ? "حجم فایل بیش از حد مجاز است" : "خطا در بارگذاری"));
        }
      };
      xhr.onerror = () => reject(Object.assign(new Error("خطا در ارتباط با سرور"), { network: true }));
      const fd = new FormData();
      fd.append("file", file);
      xhr.send(fd);
    }),
};

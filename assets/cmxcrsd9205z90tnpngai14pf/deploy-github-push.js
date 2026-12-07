/**
 * Push-only GitHub REST API exporter for the /deploy/ directory as-is.
 * - Ephemeral in-memory target store (owner, repo, branch, token) with blank fields
 * - Strips .putty metadata, sync files, and forbidden phrases from commits & zip exports
 * - Single-commit push via Git Data API (git/trees, git/commits, git/refs)
 */

const EPHEMERAL_TARGETS = new Map();
const BANNED_PHRASE_REGEX = /play\s+with\s+putty/gi;

const SYNC_ASSET_FILENAMES = new Set([
  "gitsync.html",
  "syncbuttons.html",
  "deploy-github-push.js",
  "putty-github-push-only.js",
  "putty-sync-bundle.js",
  "putty-github-sync.js",
  "ephemeral-github-target.js",
]);

/* -------------------------------------------------------------------------- */
/* 1. Ephemeral Target Store & Blank Prompt                                   */
/* -------------------------------------------------------------------------- */

export function getEphemeralTarget(sessionKey = "default") {
  return EPHEMERAL_TARGETS.get(sessionKey) || null;
}

export function setEphemeralTarget(sessionKey, { owner, repo, branch, token }) {
  const entry = {
    owner: String(owner ||
repo: String(repo || "").trim(),
    branch: String(branch || "").trim(),
    token: String(token || "").trim(),
  };
  if (!entry.owner || !entry.repo || !entry.branch || !entry.token) {
    throw new Error("Username, repository, branch, and token are all required.");
  }
  EPHEMERAL_TARGETS.set(sessionKey, entry);
  return entry;
}

export function clearEphemeralTarget(sessionKey = "default") {
  EPHEMERAL_TARGETS.delete(sessionKey);
}

/**
 * Prompts for blank Username, Repository, Branch, and Token in ephemeral memory.
 */
export function promptBlankGitHubTarget({
  sessionKey = "default",
  forcePrompt = false,
} = {}) {
  const existing = getEphemeralTarget(sessionKey);
  if (
    !forcePrompt &&
    existing?.owner &&
    existing?.repo &&
    existing?.branch &&
    existing?.token
  ) {
    return Promise.resolve(existing);
  }

  return new Promise((resolve, reject) => {
    const backdrop = document.createElement("div");
    backdrop.style.cssText =
      "position:fixed;inset:0;background:rgba(0,0,0,0.65);display:flex;align-items:center;justify-content:center;z-index:99999;padding:16px;";

    const form = document.createElement("form");
    form.style.cssText =
      "width:100%;max-width:360px;background:#14171f;color:#f3f4f6;border:1px solid #2d3343;border-radius:10px;padding:16px;display:flex;flex-direction:column;gap:10px;font-family:system-ui,sans-serif;box-shadow:0 12px 32px rgba(0,0,0,0.5);";

    const makeField = (labelText, type, name) => {
      const wrap = document.createElement("label");
      wrap.style.cssText =
        "display:flex;flex-direction:column;gap:4px;font-size:12px;color:#cbd5e1;";
      wrap.textContent = labelText;

      const input = document.createElement("input");
      input.type = type;
      input.name = name;
      input.value = "";
      input.required = true;
      input.autocomplete = "off";
      input.style.cssText =
        "padding:8px 10px;border-radius:6px;border:1px solid #374151;background:#0b0d12;color:#f9fafb;font-size:13px;outline:none;";
      wrap.appendChild(input);
      return { wrap, input };
    };

    const title = document.createElement("div");
    title.textContent = "GitHub Export Target (Session Only)";
    title.style.cssText = "font-size:14px;font-weight:600;color:#fff;";

    const ownerField = makeField("Username / Owner", "text", "owner");
    const repoField = makeField("Repository Name", "text", "repo");
    const branchField = makeField("Branch", "text", "branch");
    const tokenField = makeField("Fine-Grained PAT", "password", "token");

    const actions = document.createElement("div");
    actions.style.cssText =
      "display:flex;justify-content:flex-end;gap:8px;margin-top:4px;";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "Cancel";
    cancelBtn.style.cssText =
      "padding:6px 12px;border-radius:6px;border:1px solid #374151;background:#1f2937;color:#e5e7eb;cursor:pointer;font-size:13px;";

    const submitBtn = document.createElement("button");
    submitBtn.type = "submit";
    submitBtn.textContent = "Export";
    submitBtn.style.cssText =
      "padding:6px 12px;border-radius:6px;border:none;background:#16a34a;color:#fff;font-weight:600;cursor:pointer;font-size:13px;";

    const cleanup = () => backdrop.remove();

    cancelBtn.addEventListener("click", () => {
      cleanup();
      reject(new Error("GitHub export target prompt canceled."));
    });

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      try {
        const saved = setEphemeralTarget(sessionKey, {
          owner: ownerField.input.value,
          repo: repoField.input.value,
          branch: branchField.input.value,
          token: tokenField.input.value,
        });
        cleanup();
        resolve(saved);
      } catch (err) {
        reject(err);
      }
    });

    actions.append(cancelBtn, submitBtn);
    form.append(
      title,
      ownerField.wrap,
      repoField.wrap,
      branchField.wrap,
      tokenField.wrap,
      actions
    );
    backdrop.appendChild(form);
    document.body.appendChild(backdrop);

    ownerField.input.focus();
  });
}

/* -------------------------------------------------------------------------- */
/* 2. Deploy Path Extraction, Exclusions & Phrase Scrubbing                  */
/* -------------------------------------------------------------------------- */

export function normalizeRepoPath(rawPath) {
  return String(rawPath || "")
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/{2,}/g, "/");
}

export function scrubForbiddenPhrase(text = "") {
  return String(text)
    .replace(BANNED_PHRASE_REGEX, "workspace")
    .replace(/[ \t]{2,}/g, " ");
}

export function isSyncAssetPath(cleanPath, extraAssetNames = []) {
  const parts = normalizeRepoPath(cleanPath).split("/");
  const fileName = parts[parts.length - 1] || "";
  if (DEFAULT_SYNC_ASSET_FILENAMES.has(fileName)) return true;
  if (extraAssetNames.includes(fileName)) return true;
  return false;
}

/**
 * Extracts only files inside a deploy/ directory and strips the leading "deploy/"
 * prefix so deploy contents are pushed as-is to the repo root.
 */
export function extractDeployRelativePath(rawPath) {
  const clean = normalizeRepoPath(rawPath);
  if (!clean) return null;
  const parts = clean.split("/");
  if (parts.includes("..")) return null;

  if (parts[0] === "deploy") {
    const rest = parts.slice(1).join("/");
    return rest || null;
  }

  const deployIdx = parts.indexOf("deploy");
  if (deployIdx !== -1 && deployIdx < parts.length - 1) {
    return parts.slice(deployIdx + 1).join("/");
  }

  return null;
}

export function shouldExcludeDeployPath(
  relPath,
  { syncSelfPaths = [], extraExcludePrefixes = [], extraAssetNames = [] } = {}
) {
  const clean = normalizeRepoPath(relPath);
  if (!clean) return true;

  const selfSet = new Set(
    syncSelfPaths.map((p) => extractDeployRelativePath(p) || normalizeRepoPath(p))
  );
  if (selfSet.has(clean)) return true;
  if (isSyncAssetPath(clean, extraAssetNames)) return true;

  const segments = clean.split("/");
  if (segments.includes("..")) return true;

  const fileName = segments[segments.length - 1];

  // Exclude .putty files and folders
  if (
    segments.some(
      (s) => s === ".putty" || s.startsWith(".putty") || s.endsWith(".putty")
    )
  ) {
    return true;
  }

  // Exclude local overrides or env files
  if (segments.some((s) => s.endsWith(".local")) || fileName.startsWith(".env")) {
    return true;
  }

  for (const prefix of extraExcludePrefixes) {
    const norm = normalizeRepoPath(prefix);
    if (norm && (clean === norm || clean.startsWith(`${norm}/`))) {
      return true;
    }
  }

  return false;
}

/**
 * Builds a clean map of { [deployRelativePath]: stringContent } as-is without
 * source/ rewrites or base-path changes.
 */
export function prepareDeployExportMap(
  deployFiles = {},
  { syncSelfPaths = [], extraExcludePrefixes = [], extraAssetNames = [] } = {}
) {
  const out = {};

  for (const [rawPath, content] of Object.entries(deployFiles || {})) {
    if (typeof content !== "string") continue;
    const relPath = extractDeployRelativePath(rawPath) ?? normalizeRepoPath(rawPath);
    if (
      shouldExcludeDeployPath(relPath, {
        syncSelfPaths,
        extraExcludePrefixes,
        extraAssetNames,
      })
    ) {
      continue;
    }

    out[relPath] = scrubForbiddenPhrase(content);
  }

  return out;
}

/* -------------------------------------------------------------------------- */
/* 3. Push-Only Single-Commit GitHub Exporter                                 */
/* -------------------------------------------------------------------------- */

export async function pushDeployAsSingleCommit({
  owner,
  repo,
  branch,
  token,
  message,
  files,
  initEmptyRepo = true,
  syncSelfPaths = [],
  extraExcludePrefixes = [],
  extraAssetNames = [],
}) {
  const cleanOwner = String(owner || "").trim();
  const cleanRepo = String(repo || "").trim();
  const cleanBranch = String(branch || "").trim();
  const cleanToken = String(token || "").trim();
  const cleanMessage = scrubForbiddenPhrase(
    String(message || "").trim() || `Deploy export (${new Date().toISOString()})`
  );

  if (!cleanOwner || !cleanRepo || !cleanBranch || !cleanToken) {
    throw new Error("Owner, repo, branch, and token are required for GitHub push.");
  }

  const cleanFiles = prepareDeployExportMap(files, {
    syncSelfPaths,
    extraExcludePrefixes,
    extraAssetNames,
  });

  const treeEntries = Object.entries(cleanFiles).map(([path, content]) => ({
    path,
    mode: "100644",
    type: "blob",
    content,
  }));

  if (treeEntries.length === 0) {
    throw new Error("No deploy files left to push after filtering.");
  }

  const baseUrl = `https://api.github.com/repos/${encodeURIComponent(cleanOwner)}/${encodeURIComponent(cleanRepo)}`;
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${cleanToken}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
  };

  async function ghRequest(path, init = {}, label = "") {
    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers || {}) },
    });
    if (!res.ok) {
      const rawBody = await res.text().catch(() => "");
      let detail = rawBody || res.statusText;
      try {
        const parsed = JSON.parse(rawBody);
        if (parsed?.message) detail = parsed.message;
      } catch {}
      if (res.status === 404) {
        throw new Error(
          `404 Not Found (${label || path}): Verify "${cleanOwner}/${cleanRepo}", PAT scope, and branch "${cleanBranch}". (${detail})`
        );
      }
      if (res.status === 422) {
        throw new Error(
          `422 Unprocessable Entity (${label || path}): Check branch head fast-forward or payload paths. (${detail})`
        );
      }
      throw new Error(`GitHub API ${res.status} on ${path}: ${detail}`);
    }
    return res.json();
  }

  const refPath = `/git/ref/heads/${encodeURIComponent(cleanBranch)}`;
  const refRes = await fetch(`${baseUrl}${refPath}`, { headers });

  if (refRes.status === 404 && initEmptyRepo) {
    const initTree = await ghRequest(
      "/git/trees",
      { method: "POST", body: JSON.stringify({ tree: treeEntries }) },
      "initial tree"
    );
    const initCommit = await ghRequest(
      "/git/commits",
      {
        method: "POST",
        body: JSON.stringify({ message: cleanMessage, tree: initTree.sha, parents: [] }),
      },
      "initial commit"
    );
    await ghRequest(
      "/git/refs",
      {
        method: "POST",
        body: JSON.stringify({ ref: `refs/heads/${cleanBranch}`, sha: initCommit.sha }),
      },
      "create branch ref"
    );
    return {
      commitSha: initCommit.sha,
      treeSha: initTree.sha,
      htmlUrl: initCommit.html_url,
    };
  }

  if (!refRes.ok) {
    const body = await refRes.text().catch(() => "");
    throw new Error(`GitHub API ${refRes.status} on ${refPath}: ${body || refRes.statusText}`);
  }

  const refData = await refRes.json();
  const parentCommitSha = refData.object.sha;
  const parentCommit = await ghRequest(`/git/commits/${parentCommitSha}`, {}, "parent commit");

  const newTree = await ghRequest(
    "/git/trees",
    {
      method: "POST",
      body: JSON.stringify({
        base_tree: parentCommit.tree.sha,
        tree: treeEntries,
      }),
    },
    "create tree"
  );

  const newCommit = await ghRequest(
    "/git/commits",
    {
      method: "POST",
      body: JSON.stringify({
        message: cleanMessage,
        tree: newTree.sha,
        parents: [parentCommitSha],
      }),
    },
    "create commit"
  );

  await ghRequest(
    refPath,
    {
      method: "PATCH",
      body: JSON.stringify({ sha: newCommit.sha, force: false }),
    },
    "update branch ref"
  );

  return {
    commitSha: newCommit.sha,
    treeSha: newTree.sha,
    htmlUrl: newCommit.html_url,
  };
}

/* -------------------------------------------------------------------------- */
/* 4. Push-Only Handler                                                       */
/* -------------------------------------------------------------------------- */

export function createDeployPushHandler({
  sessionKey = "deploy-gh-push",
  readDeployFiles,
  syncSelfPaths = [],
  extraExcludePrefixes = [],
  extraAssetNames = [],
  onStatus = console.log,
} = {}) {
  async function pushDeploy({ forcePrompt = false, message } = {}) {
    const target = await promptBlankGitHubTarget({
      sessionKey,
      forcePrompt,
    });

    onStatus("Collecting deploy files as-is...");
    const cleanFiles = prepareDeployExportMap(await readDeployFiles(), {
      syncSelfPaths,
      extraExcludePrefixes,
      extraAssetNames,
    });

    const commitMessage = scrubForbiddenPhrase(
      message || `Deploy static build (${new Date().toISOString()})`
    );

    onStatus(
      `Pushing single commit to ${target.owner}/${target.repo}@${target.branch}...`
    );

    const res = await pushDeployAsSingleCommit({
      owner: target.owner,
      repo: target.repo,
      branch: target.branch,
      token: target.token,
      message: commitMessage,
      files: cleanFiles,
      syncSelfPaths,
      extraExcludePrefixes,
      extraAssetNames,
    });

    onStatus(
      `Pushed ${res.commitSha.slice(0, 7)} to ${target.owner}/${target.repo}@${target.branch}: ${res.htmlUrl}`
    );
    return res;
  }

  function mount({ exportBtn, resetTargetBtn } = {}) {
    let busy = false;

    exportBtn?.addEventListener("click", async () => {
      if (busy) return;
      busy = true;
      exportBtn.disabled = true;
      try {
        await pushDeploy();
      } catch (err) {
        onStatus(`Push failed: ${err.message}`);
        console.error(err);
      } finally {
        busy = false;
        exportBtn.disabled = false;
      }
    });

    resetTargetBtn?.addEventListener("click", async () => {
      clearEphemeralTarget(sessionKey);
      onStatus("Cleared session target. Enter username, repo, branch, and token.");
      try {
        await promptBlankGitHubTarget({ sessionKey, forcePrompt: true });
      } catch (err) {
        onStatus(err.message);
      }
    });

    return {
      pushDeploy,
      promptTarget: () =>
        promptBlankGitHubTarget({ sessionKey, forcePrompt: true }),
      clearTarget: () => clearEphemeralTarget(sessionKey),
    };
  }

  return { mount, pushDeploy };
}
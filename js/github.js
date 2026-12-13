// LedgerTrading — keeps the account in a GitHub repository you own.
// Every save is one commit containing account.json, settings.json, fills.csv and a README snapshot.
// The access key stays on this device; it is never written to the repository.

import { store, bus, sleep } from "./core.js";

const API = "https://api.github.com";
let cfg = store.get("gh", { token: "", owner: "", repo: "", branch: "" });
let state = { status: cfg.token ? "idle" : "off", info: "", lastSync: store.get("gh.lastSync", 0) };
let lastPushed = store.get("gh.lastPushed", {}); // path -> content hash
let knownHead = store.get("gh.head", null);

function setStatus(status, info = "") { state = { ...state, status, info }; bus.emit("sync", state); }
const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33) ^ s.charCodeAt(i); return (h >>> 0).toString(36) + s.length; };
const encPath = p => p.split("/").map(encodeURIComponent).join("/");

async function api(method, path, body, { token = cfg.token, raw = false } = {}) {
  const r = await fetch(API + path, {
    method, cache: "no-store",
    headers: {
      Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
      Authorization: "Bearer " + token, "X-GitHub-Api-Version": "2022-11-28",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 204) return null;
  const text = await r.text();
  if (!r.ok) {
    let msg = text; try { msg = JSON.parse(text).message; } catch {}
    throw Object.assign(new Error(msg || `GitHub ${r.status}`), { status: r.status });
  }
  return raw ? text : text ? JSON.parse(text) : null;
}

export const github = {
  get cfg() { return { ...cfg }; },
  get state() { return state; },
  ready: () => !!(cfg.token && cfg.owner && cfg.repo && cfg.branch),

  /** Verify a key and repository, then remember them. */
  async link({ token, repo, branch }) {
    const [owner, name] = String(repo || "").trim().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "").split("/");
    if (!token || !owner || !name) throw new Error("Enter the access key and the repository as owner/name");
    const info = await api("GET", `/repos/${owner}/${name}`, null, { token });
    if (info.permissions && !info.permissions.push) throw new Error("This key can read the repository but can't write to it. Give it Contents: Read and write.");
    cfg = { token: token.trim(), owner: info.owner.login, repo: info.name, branch: (branch || "").trim() || info.default_branch || "main", visibility: info.private ? "private" : "public" };
    store.set("gh", cfg); knownHead = null; store.set("gh.head", null); lastPushed = {}; store.set("gh.lastPushed", {});
    setStatus("idle");
    return cfg;
  },
  unlink() { cfg = { token: "", owner: "", repo: "", branch: "" }; store.set("gh", cfg); setStatus("off"); },

  async listRepos(token) {
    try { return (await api("GET", "/user/repos?per_page=100&sort=updated", null, { token })).map(r => r.full_name); } catch { return []; }
  },
  /** Create the data repository in the key owner's account (the key needs Administration: Read and write). */
  async createRepo(token, name, isPrivate) {
    const r = await api("POST", "/user/repos", { name, private: !!isPrivate, auto_init: true, description: "LedgerTrading account data" }, { token });
    return r.full_name;
  },

  async readFile(path) {
    try { return await api("GET", `/repos/${cfg.owner}/${cfg.repo}/contents/${encPath(path)}?ref=${encodeURIComponent(cfg.branch)}`, null, { raw: true }); }
    catch (e) { if (e.status === 404) return null; throw e; }
  },

  async pull() {
    if (!github.ready()) return null;
    setStatus("syncing", "loading");
    try {
      const [acct, settings] = await Promise.all([github.readFile("account.json"), github.readFile("settings.json")]);
      setStatus("idle");
      return { account: acct ? JSON.parse(acct) : null, settings: settings ? JSON.parse(settings) : null };
    } catch (e) {
      setStatus(navigator.onLine ? "error" : "offline", e.message);
      throw e;
    }
  },

  /** Commit the given files (path -> text) as one commit. Unchanged files are skipped. */
  async push(files, message, { onConflict } = {}) {
    if (!github.ready()) return false;
    const changed = Object.entries(files).filter(([p, c]) => lastPushed[p] !== hash(c));
    if (!changed.length) return true;
    if (!navigator.onLine) { setStatus("offline", "saved on this iPad; will sync when online"); return false; }
    setStatus("syncing");
    const base = `/repos/${cfg.owner}/${cfg.repo}`;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        let head;
        try { head = (await api("GET", `${base}/git/ref/heads/${encodeURIComponent(cfg.branch)}`)).object.sha; }
        catch (e) {
          if (e.status !== 404 && e.status !== 409) throw e;
          // Empty repository: create the branch with a first file.
          await api("PUT", `${base}/contents/README.md`, { message: "Create LedgerTrading data repository", content: btoa("# LedgerTrading data\n"), branch: cfg.branch });
          continue;
        }
        if (knownHead && head !== knownHead && onConflict) {
          const remote = await github.readFile("account.json");
          const keep = await onConflict(remote ? JSON.parse(remote) : null);
          if (keep === "remote") { knownHead = head; store.set("gh.head", head); setStatus("idle"); return false; }
        }
        const commit = await api("GET", `${base}/git/commits/${head}`);
        const tree = await api("POST", `${base}/git/trees`, {
          base_tree: commit.tree.sha,
          tree: changed.map(([path, content]) => ({ path, mode: "100644", type: "blob", content })),
        });
        const next = await api("POST", `${base}/git/commits`, { message, tree: tree.sha, parents: [head] });
        await api("PATCH", `${base}/git/refs/heads/${encodeURIComponent(cfg.branch)}`, { sha: next.sha });
        knownHead = next.sha; store.set("gh.head", knownHead);
        for (const [p, c] of changed) lastPushed[p] = hash(c);
        store.set("gh.lastPushed", lastPushed);
        state.lastSync = Date.now(); store.set("gh.lastSync", state.lastSync);
        setStatus("idle");
        return true;
      } catch (e) {
        if (e.status === 422 && attempt < 2) { await sleep(800); continue; } // branch moved under us
        setStatus(e.status === 401 ? "error" : navigator.onLine ? "error" : "offline", e.status === 401 ? "access key rejected" : e.message);
        return false;
      }
    }
    return false;
  },
  /** Mark the current remote head as known (after loading from GitHub). */
  async rememberHead() {
    try { knownHead = (await api("GET", `/repos/${cfg.owner}/${cfg.repo}/git/ref/heads/${encodeURIComponent(cfg.branch)}`)).object.sha; store.set("gh.head", knownHead); } catch {}
  },
};

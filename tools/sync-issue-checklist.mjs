#!/usr/bin/env node
// Close the loop from merged PR body to Issue checklist.
//
// Format in PR body (repeatable):
//   Check: #123 标签说明
//
// Keyword matches an unchecked `- [ ]` line in issue #123. Matching is
// substring-based after lowercasing; it deliberately skips checkbox lines
// inside HTML comments / template metadata blocks.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const CHECK_RE = /^\s*Check:\s*#(\d+)\s+(.+?)\s*$/gim;
const TASK_RE = /^(\s*[-*]\s+\[)([ xX])(\]\s+.*)$/;
const META_START = /^\s*<!--\s*(?:pi-governance-meta|template-meta)/i;
const META_END = /^\s*-->\s*$/;

export function parseCheckDirectives(body) {
  const out = [];
  let m;
  CHECK_RE.lastIndex = 0;
  while ((m = CHECK_RE.exec(String(body || ""))) !== null) {
    out.push({ issue: Number(m[1]), keyword: m[2].trim() });
  }
  return out;
}

export function isMetaBlock(line, state) {
  if (state.inMeta) {
    if (META_END.test(line)) state.inMeta = false;
    return true;
  }
  if (META_START.test(line)) { state.inMeta = true; return true; }
  return false;
}

export function findTaskLine(body, keyword, opts = {}) {
  const lines = String(body || "").split(/\r?\n/);
  const key = String(keyword || "").toLowerCase().trim();
  if (!key) return -1;
  const state = { inMeta: false };
  for (let i = 0; i < lines.length; i++) {
    if (opts.skipMeta !== false && isMetaBlock(lines[i], state)) continue;
    const m = TASK_RE.exec(lines[i]);
    if (!m || m[2].toLowerCase() !== " ") continue;
    if (m[3].toLowerCase().includes(key)) return i;
  }
  return -1;
}

export function toggleTaskLine(body, lineIndex) {
  const lines = String(body || "").split(/\r?\n/);
  if (lineIndex < 0 || lineIndex >= lines.length) return { ok: false, body };
  const m = TASK_RE.exec(lines[lineIndex]);
  if (!m) return { ok: false, body };
  lines[lineIndex] = m[1] + "x" + m[3];
  return { ok: true, body: lines.join("\n") };
}

export function planUpdates(prBody, issues) {
  const directives = parseCheckDirectives(prBody);
  const updates = [];
  for (const d of directives) {
    const issue = issues[d.issue];
    if (!issue || typeof issue.body !== "string") {
      updates.push({ ...d, status: "issue-not-found" });
      continue;
    }
    const line = findTaskLine(issue.body, d.keyword);
    if (line < 0) {
      updates.push({ ...d, status: "no-match" });
      continue;
    }
    const next = toggleTaskLine(issue.body, line);
    updates.push({
      ...d, status: "match", line,
      issueNumber: d.issue,
      original: issue.body.split(/\r?\n/)[line],
      body: next.body,
    });
  }
  return updates;
}

function defaultApi(method, endpoint, payload) {
  const token = process.env.GITHUB_TOKEN || "";
  const repo = process.env.GITHUB_REPOSITORY || "";
  const args = [
    "api", "-X", method,
    "-H", "Accept: application/vnd.github+json",
    "-H", `Authorization: Bearer ${token}`,
    ...(payload ? ["--input", "-"] : []),
    `/repos/${repo}/${endpoint}`,
  ];
  const input = payload ? JSON.stringify(payload) : undefined;
  const silent = { ...args };
  const r = spawnSync("gh", args, { encoding: "utf8", input });
  return {
    status: r.status == null ? 1 : r.status,
    stdout: r.stdout || "",
    stderr: String(r.stderr || "").replace(new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), "***"),
    _redactedArgs: silent.map((a) => (a === token ? "***" : a)),
  };
}

export function applyUpdates(updates, api) {
  const run = api || defaultApi;
  const results = [];
  for (const u of updates) {
    if (u.status !== "match") { results.push({ issue: u.issue, keyword: u.keyword, status: u.status }); continue; }
    const r = run("PATCH", `issues/${u.issueNumber}`, { body: u.body });
    results.push({
      issue: u.issueNumber,
      keyword: u.keyword,
      status: r.status === 0 ? "updated" : "api-error",
      code: r.status,
      error: r.status === 0 ? "" : String(r.stderr || "").slice(0, 300),
    });
  }
  return results;
}

export function parseEvent(event) {
  const pr = event && event.pull_request ? event.pull_request : null;
  if (!pr || !pr.body) return { ok: false, reason: "事件没有 pull_request.body" };
  const merged = !!(pr.merged || pr.merged_at);
  if (!merged) return { ok: false, reason: "PR 未合入" };
  const base = event.repository && event.repository.name_with_owner;
  const direct = pr.base && pr.base.repo && pr.base.repo.full_name;
  return { ok: true, body: pr.body, repo: direct || base || process.env.GITHUB_REPOSITORY || "" };
}

function cli(argv) {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath || !fs.existsSync(eventPath)) {
    console.error("需要 GITHUB_EVENT_PATH（本脚本只能在 PR 合入事件里写 Issue）");
    return 1;
  }
  let event;
  try { event = JSON.parse(fs.readFileSync(eventPath, "utf8")); }
  catch (e) { console.error("事件 JSON 解析失败：" + e.message); return 1; }
  const parsed = parseEvent(event);
  if (!parsed.ok) { console.error(parsed.reason); return 1; }
  const directives = parseCheckDirectives(parsed.body);
  if (!directives.length) { console.log("PR 正文没有 Check: 指令，跳过"); return 0; }
  const issues = {};
  for (const d of directives) {
    if (issues[d.issue]) continue;
    const r = defaultApi("GET", `issues/${d.issue}`);
    if (r.status !== 0) {
      console.error(`读取 issue #${d.issue} 失败：${r.stderr}`);
      return 1;
    }
    try { issues[d.issue] = JSON.parse(r.stdout); }
    catch { console.error(`issue #${d.issue} 不是 JSON`); return 1; }
  }
  const results = applyUpdates(planUpdates(parsed.body, issues));
  let failed = false;
  for (const r of results) {
    if (r.status === "updated") console.log(`✓ #${r.issue} ${r.keyword}`);
    else { failed = true; console.error(`x #${r.issue} ${r.keyword}: ${r.status} ${r.error || ""}`); }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exit(cli(process.argv.slice(2)));
}

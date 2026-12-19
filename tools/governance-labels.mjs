#!/usr/bin/env node
// Define and (optionally) create the human/agent lane labels in a GitHub repo.
// Default: dry-run. `--apply` is the only path that invokes `gh`.
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const LABELS = [
  { name: "human:architecture", color: "b60205", description: "涉及架构/信任边界，禁止 Agent 自动认领" },
  { name: "agent:ready", color: "0e8a16", description: "规格锁死、零歧义，允许 Agent 认领" },
  { name: "lane:agent-1", color: "1d76db", description: "并发车道 1" },
  { name: "lane:agent-2", color: "5319e7", description: "并发车道 2" },
  { name: "lane:agent-3", color: "0052cc", description: "并发车道 3" },
  { name: "lane:agent-4", color: "006b75", description: "并发车道 4" },
  { name: "status:in-progress", color: "fbca04", description: "正在推进" },
  { name: "status:blocked", color: "d93f0b", description: "被依赖或审批阻塞" },
  { name: "track:docs-tests", color: "c5def5", description: "纯文档、单测与脚本；严禁触碰 pi-app 核心源码与冻结配置" },
  { name: "track:no-seed", color: "c5def5", description: "与历史遗留代码解耦、优先认领" },
  { name: "stage0-break-glass", color: "d93f0b", description: "冻结核心路径的紧急破窗标签，仅人工可加" },
  { name: "allow-gate-edit", color: "f9d0c4", description: "允许修改门禁/工作流等治理文件" },
  { name: "allow-core-edit", color: "f9d0c4", description: "允许修改信任边界核心实现" },
  { name: "large-pr-approved", color: "d4c5f9", description: "已批准的爆炸半径豁免" },
  { name: "stale-base-ok", color: "d4c5f9", description: "已批准的基础分支落后豁免" },
  // 领域风险层：用真实风险替代机械行数阈值（不再加 size:XL 这类标签）。
  { name: "review:security", color: "5319e7", description: "涉及认证、权限、CI 工作流或安全边界" },
  { name: "review:ci", color: "006b75", description: "修改 CI 路由、缓存或合并自动化" },
  { name: "impact:breaking", color: "e11d21", description: "破坏性 API/ABI/schema 或行为变更" },
];

export function renderShell(repo = "sovoyf999/pi-desktop") {
  return [
    "#!/bin/sh",
    "set -eu",
    ...LABELS.map((l) =>
      `gh label create ${JSON.stringify(l.name)} --repo ${JSON.stringify(repo)} `
      + `--color ${JSON.stringify(l.color)} --description ${JSON.stringify(l.description)} `
      + `2>/dev/null || gh label edit ${JSON.stringify(l.name)} --repo ${JSON.stringify(repo)} `
      + `--color ${JSON.stringify(l.color)} --description ${JSON.stringify(l.description)}`),
    "",
  ].join("\n");
}

export function applyLabels(repo, runner) {
  const run = runner || ((args) => spawnSync("gh", args, { encoding: "utf8" }));
  const results = [];
  for (const l of LABELS) {
    const base = ["label", "create", l.name, "--repo", repo, "--color", l.color, "--description", l.description];
    let r = run(base);
    if (!r || r.status === 0) { results.push({ name: l.name, ok: true, created: true }); continue; }
    r = run(["label", "edit", l.name, "--repo", repo, "--color", l.color, "--description", l.description]);
    results.push({ name: l.name, ok: !!(r && r.status === 0), created: false, error: r && r.status !== 0 ? String(r.stderr || "edit failed") : "" });
  }
  return results;
}

function cli(argv) {
  const apply = argv.includes("--apply");
  const i = argv.indexOf("--repo");
  const repo = i >= 0 && argv[i + 1] ? argv[i + 1] : "sovoyf999/pi-desktop";
  if (apply) {
    const results = applyLabels(repo);
    const bad = results.filter((r) => !r.ok);
    if (bad.length) {
      for (const r of bad) console.error(`xx ${r.name}: ${r.error}`);
      return 1;
    }
    console.log(`labels OK: ${results.length} labels applied to ${repo}`);
    return 0;
  }
  console.log(renderShell(repo));
  console.error("# dry-run: pipe the script to sh with --apply to actually call gh");
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exit(cli(process.argv.slice(2)));
}

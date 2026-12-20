// verify-fermix.mjs 的自测：在临时仓库里逐条制造违规，确认每条都会真的变红。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const realScript = path.join(here, "verify-fermix.mjs");
const realBuild = path.join(here, "build-fermix-android.mjs");
const realCompat = path.join(here, "fermix-android-compat.h");

let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra) : "")); }
}

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fermix-gate-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.mkdirSync(path.join(dir, "ssot"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
  fs.copyFileSync(realScript, path.join(dir, "tools/verify-fermix.mjs"));
  fs.copyFileSync(realBuild, path.join(dir, "tools/build-fermix-android.mjs"));
  fs.copyFileSync(realCompat, path.join(dir, "tools/fermix-android-compat.h"));
  const files = {
    "ssot/manifest.json": JSON.stringify({
      schema: 1,
      fermix: {
        repo: "https://github.com/fermix-lang/fermix",
        commit: "1197baaa0d3bd5ddca563224784abd36a0c4bcd3",
        compilerVersion: "1.0.0-beta.1",
        abiVersion: "1.0.0-beta.1",
        abiProtocol: "FMX1",
      },
    }),
    "tools/check-runtime-pack.py": "# fermix check\n",
    "THIRD-PARTY.md": "| Fermix | Apache-2.0 / MulanPSL-2.0 | https://github.com/fermix-lang/fermix (1.0.0-beta.1) |\n",
    ".github/workflows/ci.yml": "steps:\n  - run: node tools/verify-fermix.mjs\n  - run: node tools/verify-fermix.test.mjs\n",
    "pi-app/src/main/assets/skills/fermix/SKILL.md":
      "---\nname: fermix\ndescription: \"Fermix helper\"\n---\n\n零依赖 check --format=json emit export-h bindgen-rust emit-fmxi build run test let mut\n",
    "pi-app/src/main/java/dev/pidesktop/PiService.java":
      "class PiService { void ensureBuiltinSkills() { /* home/.pi/agent/skills */ } }\n",
  };
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}
function run(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-fermix.mjs")], { cwd: dir, encoding: "utf8" });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
function edit(dir, rel, body) {
  fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), body);
}
const cleanup = [];
function repo() { const d = makeRepo(); cleanup.push(d); return d; }

let d = repo();
let r = run(d);
chk("clean_passes", r.code === 0 && /FERMIX GATE: PASS/.test(r.out), r.out.slice(0, 300));

// 构建脚本缺失
d = repo(); fs.unlinkSync(path.join(d, "tools/build-fermix-android.mjs"));
r = run(d);
chk("missing_build_script_fails", r.code !== 0 && /缺少 tools\/build-fermix-android\.mjs/.test(r.out), r.out.slice(0, 200));

// 硬编码宿主机绝对路径
d = repo();
edit(d, "tools/build-fermix-android.mjs", fs.readFileSync(realBuild, "utf8") + '\nconst x = "/usr/bin/clang";\n');
r = run(d);
chk("hardcoded_path_fails", r.code !== 0 && /硬编码宿主机路径/.test(r.out), r.out.slice(0, 200));

// 少了 C23 / strip 要求
d = repo();
edit(d, "tools/build-fermix-android.mjs", fs.readFileSync(realBuild, "utf8").replace(/-std=c23/g, "-std=c17"));
r = run(d);
chk("missing_c23_fails", r.code !== 0 && /-std=c23/.test(r.out), r.out.slice(0, 200));

// 兼容头缺 timespec_get 兜底
d = repo(); edit(d, "tools/fermix-android-compat.h", "/* empty */\n");
r = run(d);
chk("compat_header_fails", r.code !== 0 && /timespec_get/.test(r.out), r.out.slice(0, 200));

// THIRD-PARTY 少了 MulanPSL-2.0
d = repo(); edit(d, "THIRD-PARTY.md", "Fermix Apache-2.0 https://github.com/fermix-lang/fermix 1.0.0-beta.1\n");
r = run(d);
chk("third_party_license_fails", r.code !== 0 && /MulanPSL-2\.0/.test(r.out), r.out.slice(0, 200));

// ci.yml 没跑自测
d = repo(); edit(d, ".github/workflows/ci.yml", "steps:\n  - run: node tools/verify-fermix.mjs\n");
r = run(d);
chk("ci_missing_selftest_fails", r.code !== 0 && /verify-fermix\.test\.mjs/.test(r.out), r.out.slice(0, 200));

// pin 不是 40 位 hex
d = repo();
{
  const p = path.join(d, "ssot/manifest.json");
  const m = JSON.parse(fs.readFileSync(p, "utf8"));
  m.fermix.commit = "latest";
  fs.writeFileSync(p, JSON.stringify(m));
}
r = run(d);
chk("bad_pin_fails", r.code !== 0 && /fermix\.commit/.test(r.out), r.out.slice(0, 200));

// runtime pack 没校验 fermix
d = repo(); edit(d, "tools/check-runtime-pack.py", "# nothing\n");
r = run(d);
chk("runtime_pack_missing_fermix_fails", r.code !== 0 && /check-runtime-pack\.py/.test(r.out), r.out.slice(0, 200));

// 构建脚本 --help 可运行且给出用法
const h = spawnSync(process.execPath, [realBuild, "--help"], { encoding: "utf8" });
chk("build_help_works", h.status === 0 && /用法/.test(h.stdout || ""), (h.stdout || "") + (h.stderr || ""));

// 内置 skill 缺失
d = repo(); fs.unlinkSync(path.join(d, "pi-app/src/main/assets/skills/fermix/SKILL.md"));
r = run(d);
chk("missing_skill_fails", r.code !== 0 && /缺少内置技能/.test(r.out), r.out.slice(0, 200));

// SKILL.md frontmatter 名字不对
d = repo();
edit(d, "pi-app/src/main/assets/skills/fermix/SKILL.md",
  "---\nname: other\ndescription: \"x\"\n---\n\ncheck --format=json emit export-h bindgen-rust emit-fmxi build run test let mut 零依赖\n");
r = run(d);
chk("skill_frontmatter_fails", r.code !== 0 && /frontmatter name/.test(r.out), r.out.slice(0, 200));

// SKILL.md 漏了语法差异提醒
d = repo();
edit(d, "pi-app/src/main/assets/skills/fermix/SKILL.md",
  "---\nname: fermix\ndescription: \"x\"\n---\n\ncheck --format=json emit export-h bindgen-rust emit-fmxi build run test 零依赖\n");
r = run(d);
chk("skill_missing_hint_fails", r.code !== 0 && /let mut/.test(r.out), r.out.slice(0, 200));

// PiService 缺首启播种
d = repo(); edit(d, "pi-app/src/main/java/dev/pidesktop/PiService.java", "class PiService {}\n");
r = run(d);
chk("missing_skill_seeding_fails", r.code !== 0 && /ensureBuiltinSkills/.test(r.out), r.out.slice(0, 200));

for (const x of cleanup) fs.rmSync(x, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("VERIFY FERMIX SELFTEST FAILED"); process.exit(1); }
console.log("VERIFY FERMIX SELFTEST PASS");

// verify-webfetch-unit.mjs 的自测：真实仓库通过、用例数对得上、回归会红。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra) : "")); }
}
function runIn(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-webfetch-unit.mjs")], {
    cwd: dir, encoding: "utf8", env: { ...process.env },
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

const real = runIn(root);
chk("real_repo_passes", real.code === 0 && /webfetch unit gate OK: 9\/9/.test(real.out), real.out.slice(0, 300));
const src = fs.readFileSync(path.join(here, "verify-webfetch-unit.mjs"), "utf8");
const caseNums = [...src.matchAll(/^\/\/ (\d+)\. /gm)].map((m) => Number(m[1]));
chk("case_count_matches", caseNums.length > 0 && Math.max(...caseNums) === 9, {
  maxCase: caseNums.length ? Math.max(...caseNums) : 0,
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "webfetch-test-"));
try {
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-webfetch-unit.mjs"), path.join(dir, "tools/verify-webfetch-unit.mjs"));
  fs.mkdirSync(path.join(dir, "pi-app/src/main/assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "pi-app/src/main/assets/pi-webfetch.js"), `
export function normalizeFetchUrl() { return null; }
export function decodeEntities(x) { return x; }
export function htmlToText(x) { return x; }
export function fetchWebPage() { return Promise.resolve({}); }
export const MAX_CHARS = 1;
export default function register() {}
`);
  fs.writeFileSync(path.join(dir, "pi-app/src/main/assets/pi-websearch.js"), `
export function normalizeQuery(x) { return x; }
export function cleanResultUrl(x) { return x; }
export function parseDuckDuckGoHtml() { return []; }
export function parseBingHtml() { return []; }
export async function searchWeb() { return { query: "", engine: "", results: [] }; }
export const MAX_QUERY_CHARS = 1;
export default function register() {}
`);
  const r = runIn(dir);
  chk("broken_extension_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("WEBFETCH SELFTEST FAILED"); process.exit(1); }
console.log("WEBFETCH SELFTEST PASS");

#!/usr/bin/env node
/**
 * ANIMA AGENT 4.0 — 脱敏扫描器（可被第三方独立复算）
 *
 * 用途：对发布包做「凭据/隐私残留」静态扫描，输出分级结果。
 * 运行：node tools/scan-secrets.js [目录]     默认扫描包根目录
 * 退出码：0 = 无 HIGH 级命中；1 = 存在 HIGH 级命中（不得发布）
 *
 * 分级口径：
 *   HIGH  真实可用凭据形态（超长口令字面量、私钥块、真实 API Key、内网固定 IP + 口令组合）
 *   MED   可疑但不必然可用（示例占位符以外的高熵字符串、内网 IP、用户名+网段）
 *   LOW   仅为结构说明（配置键名、示例占位符）
 */

const fs = require('fs');
const path = require('path');

const ROOT = process.argv[2] ? path.resolve(process.argv[2]) : path.join(__dirname, '..');
const SELF = path.resolve(__filename);

// ── 规则集（模式均为「形态」判断，不内置任何真实值）────────────────
const RULES = [
  // HIGH
  { id: 'PRIVATE_KEY_BLOCK', level: 'HIGH', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { id: 'JWT_LIKE', level: 'HIGH', re: /eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{10,}/ },
  { id: 'APIKEY_SK', level: 'HIGH', re: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { id: 'APIKEY_LONG_HEX32_IN_QUOTE', level: 'HIGH', re: /['"][A-Za-z0-9]{32,64}['"]/ },
  { id: 'BASIC_AUTH_INLINE', level: 'HIGH', re: /Buffer\.from\(\s*['"][^'"]+:[^'"]{6,}['"]/ },
  { id: 'NET_USE_WITH_PASS', level: 'HIGH', re: /net use\s+\\\\.+\/user:\S+\s+\S{6,}/ },
  { id: 'INTERNAL_IP_WITH_PORT', level: 'MED', re: /\b(?:10|127|100\.6[4-9]|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?::\d{2,5})?/ },
  { id: 'HOME_PATH_ABS', level: 'MED', re: /[A-Za-z]:[\\/]Users[\\/][A-Za-z0-9_.-]+/ },
  { id: 'DID_KEY', level: 'MED', re: /did:key:z6Mk[A-Za-z0-9]{20,}/ },
  { id: 'EMAIL_LIKE', level: 'MED', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.(?:com|cn|net|org|io)\b/ },
  { id: 'PLACEHOLDER', level: 'LOW', re: /<YOUR_[A-Z_]+>|<NAS_[A-Z]+>/ }
];

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage']);
const TEXT_EXT = new Set(['.js', '.json', '.md', '.html', '.css', '.txt', '.yml', '.yaml', '.ps1', '.sh', '.bat', '.cmd']);

const findings = [];
let scanned = 0;

(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(p);
      continue;
    }
    if (path.resolve(p) === SELF) continue;                 // 扫描器自身不算
    if (!TEXT_EXT.has(path.extname(entry.name).toLowerCase())) continue;
    const text = fs.readFileSync(p, 'utf-8');
    scanned++;
    const lines = text.split(/\r?\n/);
    for (const rule of RULES) {
      lines.forEach(function (line, i) {
        const m = line.match(rule.re);
        if (!m) return;
        // 允许通过行内注解豁免：// scan-allow:<RULE_ID>  （仅用于规则示例/自测夹具）
        if (line.indexOf('scan-allow:' + rule.id) !== -1) return;
        findings.push({
          level: rule.level,
          rule: rule.id,
          file: path.relative(ROOT, p).replace(/\\/g, '/'),
          line: i + 1,
          sample: m[0].replace(/[A-Za-z0-9]{6,}/g, function (s) { return s.slice(0, 3) + '***'; })
        });
      });
    }
  }
})(ROOT);

// ── 报告 ─────────────────────────────────────────────────────────
const byLevel = { HIGH: 0, MED: 0, LOW: 0 };
findings.forEach(function (f) { byLevel[f.level]++; });

console.log('ANIMA AGENT 4.0 — 脱敏扫描');
console.log('根目录: ' + ROOT);
console.log('扫描文件: ' + scanned);
console.log('命中: HIGH=' + byLevel.HIGH + ' MED=' + byLevel.MED + ' LOW=' + byLevel.LOW);
if (findings.length) {
  console.log('\n明细:');
  findings
    .sort(function (a, b) { return a.level.localeCompare(b.level) || a.file.localeCompare(b.file); })
    .forEach(function (f) {
      console.log('  [' + f.level + '] ' + f.rule + ' ' + f.file + ':' + f.line + '  ' + f.sample);
    });
}
console.log('\n结论: ' + (byLevel.HIGH === 0 ? 'PASS（无 HIGH 级残留）' : 'FAIL（存在 HIGH 级残留，禁止发布）'));
process.exit(byLevel.HIGH === 0 ? 0 : 1);

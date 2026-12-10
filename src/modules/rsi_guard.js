/**
 * rsi_guard.js — RSI 开机守卫（4.0 底座通用版 · 源自 2026-09-14 自进化补丁）
 *
 * 职责：每次 Electron 启动校验「通道固化」不变式
 *   - config 类违规 → 自动修复（数据层，安全）
 *   - 代码类违规 → 只告警 + 落日志，不擅改源码（避免自我破坏）
 *
 * 不变式：
 *   IN-1  config.nasInbox.path 必须位于 mesh/mailbox/
 *   IN-2  config.meshNodeId 必须存在
 *   IN-3  src/ipc/llm.js 不得出现 mesh/shared/
 *   IN-4  src/modules/inbox_sensor.js 不得出现 mesh/shared
 *   IN-5  src/ipc/inbox.js 不得出现 "/to-" 路径拼接
 *   IN-11~13 身份解析单一权威（N5）：解析器存在/四文件委托/两树一致
 *
 * 日志：<resources>/data/.anima/rsi_guard.log（追加）
 * 设计原则：绝不 throw（守卫自身不得导致平台启动失败）
 * 4.0 变更：不再把任何具体节点名写进配置修复分支；节点身份由 node_id 解析器给出。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const APP_ROOT = path.join(__dirname, '..', '..');
const ANIMA = path.join(APP_ROOT, '..', 'data', '.anima');
const CONFIG = path.join(ANIMA, 'config.json');
const LOG = path.join(ANIMA, 'rsi_guard.log');
const VERSION = 'RSI-GUARD-v4.0-base';

function resolveSelfNodeId() {
  try {
    var c = JSON.parse(fs.readFileSync(CONFIG, 'utf8') || '{}');
    return require('./node_id').resolveNodeId(c);
  } catch (_) {
    try { return require('./node_id').defaultNodeId(); } catch (__) { return 'anima-node'; }
  }
}

function log(s) {
  try { fs.appendFileSync(LOG, new Date().toISOString() + ' ' + s + '\n', 'utf8'); } catch (_) {}
}
function rd(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; }
}

function run() {
  const res = { version: VERSION, ts: new Date().toISOString(), pass: [], fail: [], fixed: [] };
  let cfg = null;
  try { cfg = JSON.parse(rd(CONFIG) || '{}'); } catch (_) {}

  // IN-1 / IN-2 — 配置层，可自动修复
  try {
    var selfId = resolveSelfNodeId();
    if (cfg && cfg.nasInbox && cfg.nasInbox.path && cfg.nasInbox.path.indexOf('mesh/mailbox') !== 0) {
      res.fixed.push('IN-1 nasInbox.path: ' + cfg.nasInbox.path + ' -> mesh/mailbox/' + selfId + '/inbox');
      cfg.nasInbox.path = 'mesh/mailbox/' + selfId + '/inbox';
      cfg.nasInbox.sharedPath = 'mesh/mailbox/' + selfId + '/inbox';
      cfg.rsiGuardFix = { at: new Date().toISOString(), rule: 'IN-1' };
      fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2), 'utf8');
    } else { res.pass.push('IN-1 nasInbox.path OK'); }

    if (cfg && cfg.meshNodeId) { res.pass.push('IN-2 meshNodeId OK = ' + cfg.meshNodeId); }
    else {
      cfg = cfg || {};
      cfg.meshNodeId = selfId;
      fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2), 'utf8');
      res.fixed.push('IN-2 meshNodeId 缺失 -> 补 ' + selfId);
    }
  } catch (e) { res.fail.push('IN-1/2 执行异常: ' + e.message); }

  // IN-3/4/5 — 代码层，只告警
  const codeChecks = [
    ['IN-3', path.join(APP_ROOT, 'src', 'ipc', 'llm.js'), 'mesh/shared/'],
    ['IN-4', path.join(APP_ROOT, 'src', 'modules', 'inbox_sensor.js'), 'mesh/shared'],
    ['IN-5', path.join(APP_ROOT, 'src', 'ipc', 'inbox.js'), "'/to-'"]
  ];
  codeChecks.forEach(function (c) {
    const s = rd(c[1]);
    if (s === null) { res.fail.push(c[0] + ' 文件不可读: ' + c[1]); return; }
    if (s.indexOf(c[2]) !== -1) { res.fail.push(c[0] + ' 违规残留 "' + c[2] + '" in ' + path.basename(c[1])); }
    else { res.pass.push(c[0] + ' OK (' + path.basename(c[1]) + ')'); }
  });

  // IN-6 — 本地双扫（E-13 裁决）
  try {
    const sensorSrc = rd(path.join(APP_ROOT, 'src', 'modules', 'inbox_sensor.js'));
    if (sensorSrc === null) { res.fail.push('IN-6 文件不可读: inbox_sensor.js'); }
    else if (sensorSrc.indexOf('local-inbox') === -1) { res.fail.push('IN-6 本地双扫缺失 (local-inbox)'); }
    else { res.pass.push('IN-6 OK (local-inbox)'); }
  } catch (e) { res.fail.push('IN-6 执行异常: ' + e.message); }

  // IN-7~IN-10 — 身份定源不变式（RSI-E16），只读校验：
  //   IN-7  heartd.js 心跳 id 必须来自 this._nodeId()（不得硬编码）
  //   IN-8  soma_reflex.js 重注册 id 必须来自 nid()
  //   IN-9  identity.js 必须含 reuseNodeId 复用守卫（防身份回滚）
  //   IN-10 llm.js 不得残留硬编码默认 nodeId 字面量
  try {
    const identInvariants = [
      ['IN-7', path.join(APP_ROOT, 'src', 'modules', 'heartd.js'), 'this._nodeId()', true],
      ['IN-8', path.join(APP_ROOT, 'src', 'modules', 'soma_reflex.js'), 'nid()', true],
      ['IN-9', path.join(APP_ROOT, 'src', 'ipc', 'identity.js'), 'reuseNodeId', true],
      ['IN-10', path.join(APP_ROOT, 'src', 'ipc', 'llm.js'), "args.id || 'stellar-nyx'", false]
    ];
    identInvariants.forEach(function (c) {
      const s2 = rd(c[1]);
      if (s2 === null) { res.fail.push(c[0] + ' 文件不可读: ' + path.basename(c[1])); return; }
      const has = s2.indexOf(c[2]) !== -1;
      if (has === c[3]) { res.pass.push(c[0] + ' OK (' + path.basename(c[1]) + ')'); }
      else { res.fail.push(c[0] + ' 身份定源违规: ' + c[2] + ' ' + (c[3] ? '缺失' : '残留') + ' in ' + path.basename(c[1])); }
    });
  } catch (e) { res.fail.push('IN-7~10 执行异常: ' + e.message); }


  // IN-11~IN-13 — 身份解析单一权威（RSI-E17/N5），只读校验：
  //   IN-11 modules/node_id.js 必须存在且导出正确优先序（本节点身份解析唯一权威）
  //   IN-12 六个调用点必须委托解析器（不得内联各自为政的优先序链）
  //   IN-13 LIVE 与 MAC 两树的 node_id.js 必须字节一致（消除树间裂分）
  try {
    var NID_ORDER = 'nodeId>meshNodeId>nasInbox.nodeId';
    var RESOLVER_REL = path.join('modules', 'node_id.js');
    var resolverPath = path.join(APP_ROOT, 'src', RESOLVER_REL);
    var rs = rd(resolverPath);
    if (rs === null) {
      res.fail.push('IN-11 解析器缺失: modules/node_id.js');
    } else if (rs.indexOf(NID_ORDER) === -1) {
      res.fail.push('IN-11 优先序字面量不符: 期望 ' + NID_ORDER);
    } else {
      var rm = null;
      try { rm = require(resolverPath); } catch (_) {}
      if (!rm || typeof rm.resolveNodeId !== 'function' || rm.ORDER !== NID_ORDER) {
        res.fail.push('IN-11 解析器不可用或导出不符 (require)');
      } else {
        res.pass.push('IN-11 OK (node_id.js ' + rm.VERSION + ' ORDER=' + rm.ORDER + ')');
      }
    }
    var deleg = [
      ['ipc', 'inbox.js'],
      ['ipc', 'llm.js'],
      ['modules', 'heartd.js'],
      ['modules', 'soma_reflex.js']
    ];
    var badDeleg = [];
    deleg.forEach(function (d) {
      var s3 = rd(path.join(APP_ROOT, 'src', d[0], d[1]));
      if (s3 === null) { badDeleg.push(d[1] + '(不可读)'); return; }
      if (s3.indexOf('resolveNodeId') === -1) { badDeleg.push(d[1]); }
    });
    if (badDeleg.length) { res.fail.push('IN-12 未委托解析器: ' + badDeleg.join(',')); }
    else { res.pass.push('IN-12 OK (4 文件全委托 resolveNodeId)'); }

    var macResolver = path.join(APP_ROOT, '..', '..', 'mac', 'src', RESOLVER_REL);
    var ms = rd(macResolver);
    if (ms === null) { res.pass.push('IN-13 SKIP (mac 树不在本包)'); }
    else if (ms === rs) { res.pass.push('IN-13 OK (LIVE/MAC node_id.js 字节一致)'); }
    else { res.fail.push('IN-13 树间裂分: LIVE/MAC node_id.js 不一致'); }
  } catch (e) { res.fail.push('IN-11~13 执行异常: ' + e.message); }
  const verdict = res.fail.length === 0 ? 'PASS' : 'VIOLATION';
  log(verdict + ' ' + JSON.stringify(res));
  return res;
}

module.exports = { run: run, VERSION: VERSION, runOnLoad: run() };

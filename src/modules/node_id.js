/**
 * node_id.js — [RSI-v8/N5] 本节点身份解析「唯一权威」
 *
 * 背景：N5 发现 6 处身份解析优先序不统一——
 *   heartd / soma_reflex / llm.js:583 为 nodeId 优先，
 *   而 inbox.js:26 / inbox.js:98 / llm.js:502 为 meshNodeId 优先。
 * 若两键取值不同，心跳身份与发件身份将裂分（即 X1 要根除的形态）。
 *
 * 定序依据（非自创）：
 *   1) mac/src 树 5/5 处均为 nodeId 优先（参考实现已定）；
 *   2) nodeId 是受 N1 复用守卫保护、并承载 nodeIdCanonical 审计块的字段；
 *      meshNodeId 为镜像/兼容键，rsi_guard IN-2 会在缺失时自动补值——
 *      若以 meshNodeId 为权威，守卫的自动补写将可能覆盖真实身份。
 *
 * 统一优先序：config.nodeId > config.meshNodeId > config.nasInbox.nodeId > fallback
 */
'use strict';

var ORDER = 'nodeId>meshNodeId>nasInbox.nodeId';
var VERSION = 'RSI-v8/N5';

// ANIMA AGENT 4.0：底座不再内置任何具体节点身份。
// 兜底顺序：显式 fallback > 环境变量 ANIMA_NODE_ID > 'anima-node'（通用占位，首次启动由配置向导写入）。
function defaultNodeId() {
  var env = process.env.ANIMA_NODE_ID;
  if (env && String(env).trim()) return String(env).trim();
  return 'anima-node';
}

function resolveNodeId(cfg, fallback) {
  var c = cfg || {};
  var fb = (fallback === undefined || fallback === null || fallback === '') ? defaultNodeId() : fallback;
  if (c.nodeId) return String(c.nodeId);
  if (c.meshNodeId) return String(c.meshNodeId);
  if (c.nasInbox && c.nasInbox.nodeId) return String(c.nasInbox.nodeId);
  return fb;
}

module.exports = { resolveNodeId: resolveNodeId, defaultNodeId: defaultNodeId, ORDER: ORDER, VERSION: VERSION };

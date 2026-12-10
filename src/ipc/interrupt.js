/**
 * Interrupt Checkpoint Store
 * 工具轮次上限中断时：保存可续跑的工具轨迹 + 追加中断账本 + 提供读取/清除。
 * 纯 Node（fs/path），无 Electron 依赖，可独立测试。
 */

'use strict';

const fs = require('fs');
const path = require('path');

function safeId(id) {
  return String(id || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'unknown';
}

function checkpointDir(userDataDir) {
  return path.join(userDataDir, '.anima', 'checkpoints');
}

function checkpointFile(userDataDir, conversationId) {
  return path.join(checkpointDir(userDataDir), safeId(conversationId) + '.json');
}

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
}

function writeJsonAtomic(file, obj) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp.' + process.pid + '.' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf-8');
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    // Windows 上极小概率 rename 失败：退化直写，保证不丢
    try { fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf-8'); } catch (_) {}
    try { fs.unlinkSync(tmp); } catch (_) {}
  }
}

function summarizeToolTrace(messages, maxChars) {
  const lines = [];
  const list = Array.isArray(messages) ? messages : [];
  for (let i = 0; i < list.length; i++) {
    const m = list[i] || {};
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (let j = 0; j < m.tool_calls.length; j++) {
        const tc = m.tool_calls[j] || {};
        const fn = tc.function || {};
        let args = String(fn.arguments == null ? '' : fn.arguments).replace(/\s+/g, ' ');
        if (args.length > 400) args = args.slice(0, 400) + '…';
        lines.push('→ ' + (fn.name || 'unknown') + '(' + args + ')');
      }
    } else if (m.role === 'tool') {
      let c = String(m.content == null ? '' : m.content).replace(/\s+/g, ' ');
      if (c.length > 400) c = c.slice(0, 400) + '…';
      const tag = m.tool_call_id ? '[' + String(m.tool_call_id).slice(-6) + '] ' : '';
      lines.push('← ' + tag + c);
    }
  }
  let out = lines.join('\n');
  const cap = maxChars || 8000;
  if (out.length > cap) out = '…（前段已截断，以下为最近状态）\n' + out.slice(-cap);
  return out;
}

function lastToolNames(messages, max) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i] || {};
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      return m.tool_calls.slice(0, max || 20).map(function (tc) {
        return (tc && tc.function && tc.function.name) || 'unknown';
      });
    }
  }
  return [];
}

function writeCheckpoint(userDataDir, conversationId, payload) {
  if (!conversationId) return false;
  writeJsonAtomic(checkpointFile(userDataDir, conversationId), payload || {});
  return true;
}

function readCheckpoint(userDataDir, conversationId) {
  if (!conversationId) return null;
  const file = checkpointFile(userDataDir, conversationId);
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (_) {
    return null;
  }
}

function clearCheckpoint(userDataDir, conversationId) {
  if (!conversationId) return false;
  try {
    const file = checkpointFile(userDataDir, conversationId);
    if (fs.existsSync(file)) fs.unlinkSync(file);
    return true;
  } catch (_) {
    return false;
  }
}

function appendInterrupt(userDataDir, record) {
  const dir = path.join(userDataDir, '.anima');
  ensureDir(dir);
  const file = path.join(dir, 'interrupts.jsonl');
  try {
    fs.appendFileSync(file, JSON.stringify(record || {}) + '\n', 'utf-8');
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = {
  summarizeToolTrace,
  lastToolNames,
  writeCheckpoint,
  readCheckpoint,
  clearCheckpoint,
  appendInterrupt
};

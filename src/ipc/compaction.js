/**
 * Compaction — 长对话滑动窗口 + 自动摘要
 *
 * 设计原则（对齐本节点记忆体系）：
 *  1. 不丢信息：被压缩的原文全文落盘存档，磁盘可查；上下文里只放摘要
 *  2. 可观测：返回压缩条数与摘要，UI 显式展示，不静默改写
 *  3. 幂等可缓存：同一段历史只摘要一次（prefixHash 校验），避免每轮重复付费
 *  4. 失败降级：摘要失败则不压缩、不破坏原 messages，只回报原因
 *  5. 切分安全：切点必须落在 user 消息上，绝不切断 tool_calls / tool 结果组
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_TRIGGER = 0.70;   // 占用达到窗口 70% 触发压缩
const DEFAULT_TARGET = 0.45;    // 压到 45% 以下
const DEFAULT_KEEP_TURNS = 6;   // 最近 6 轮（12 条）保留原文
const SUMMARY_MAX_CHARS = 1200; // 摘要目标长度

function sha256(s) {
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 16);
}

function textOf(m) {
  if (!m) return '';
  if (typeof m.content === 'string') return m.content;
  if (m.content) return JSON.stringify(m.content);
  return '';
}

/** 开头连续的 system 块（人格 / 纪律 / 能力声明 / 记忆注入）——原样保留，不参与压缩 */
function splitHead(messages) {
  let i = 0;
  while (i < messages.length && messages[i].role === 'system') i++;
  return { head: messages.slice(0, i), body: messages.slice(i) };
}

/**
 * 找压缩切点：从 body 末尾往前保留 keepCount 条，再往前对齐到最近的 user 消息。
 * 返回 body 内的切分索引（该索引起保留原文）；找不到则返回 -1。
 */
function findCutIndex(body, keepCount) {
  if (!body.length) return -1;
  const wantFrom = Math.max(0, body.length - keepCount);
  for (let i = wantFrom; i < body.length; i++) {
    if (body[i].role === 'user') return i;
  }
  // 后半段没有 user：退回到往前找最后一个 user
  for (let i = wantFrom - 1; i >= 0; i--) {
    if (body[i].role === 'user') return i;
  }
  return -1;
}

function buildSummaryPrompt(transcript) {
  return '下面是一段较早的对话记录。请压缩成可供后续继续工作的要点摘要，丢弃寒暄、重复与过程噪音。\n'
    + '严格按以下四段输出，纯文本，总长不超过 ' + SUMMARY_MAX_CHARS + ' 字：\n'
    + '【已确认事实】\n- ...\n【已做决定】\n- ...\n【未完成/待办】\n- ...\n【关键数据/标识】\n- ...\n'
    + '若某段无内容写「无」。不要添加评论、不要复述本指令。\n\n'
    + '=== 对话记录 ===\n' + transcript;
}

/** 单条消息的估算占用 */
function msgTokens(m, estimateTokens) {
  if (!m) return 0;
  let n = 4;
  const t = textOf(m);
  if (t) n += estimateTokens(t);
  if (m.tool_calls) n += estimateTokens(JSON.stringify(m.tool_calls));
  return n;
}

function serialize(messages, maxChars) {
  const lines = [];
  let total = 0;
  for (const m of messages) {
    const role = m.role === 'tool' ? ('工具:' + (m.name || '')) : m.role;
    let t = textOf(m);
    if (m.tool_calls) t += ' 〔调用工具:' + m.tool_calls.map(c => c.function && c.function.name).join(',') + '〕';
    if (!t) continue;
    const line = '[' + role + '] ' + t;
    if (total + line.length > maxChars) {
      lines.push(line.slice(0, Math.max(0, maxChars - total)) + '…（已截断）');
      break;
    }
    lines.push(line);
    total += line.length;
  }
  return lines.join('\n');
}

function readCache(cacheFile) {
  try {
    if (!fs.existsSync(cacheFile)) return null;
    return JSON.parse(fs.readFileSync(cacheFile, 'utf-8'));
  } catch (_) { return null; }
}

function writeCache(cacheFile, data) {
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify(data, null, 2), 'utf-8');
    return true;
  } catch (_) { return false; }
}

function archiveOriginal(archiveDir, convId, compactedMessages, meta) {
  try {
    fs.mkdirSync(archiveDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(archiveDir, (convId || 'noconv') + '_' + stamp + '.md');
    const body = compactedMessages.map(m => {
      const role = m.role === 'tool' ? ('tool:' + (m.name || '')) : m.role;
      return '### [' + role + ']\n' + textOf(m) + '\n';
    }).join('\n');
    const header = '# 对话压缩存档\n\n> 时间：' + new Date().toISOString()
      + '\n> 会话：' + (convId || '(无)')
      + '\n> 原因：上下文占用 ' + (meta.pctBefore * 100).toFixed(1) + '%，压缩 ' + compactedMessages.length + ' 条'
      + '\n> 说明：以下为被摘要替换的原文全文，仅从上下文窗口移出，内容未删改。\n\n---\n\n';
    fs.writeFileSync(file, header + body, 'utf-8');
    return file;
  } catch (_) { return null; }
}

/**
 * 主流程
 * @param {object} o
 *  o.messages         完整 messages
 *  o.contextWindow    窗口上限
 *  o.estimateTokens   (text) -> number
 *  o.estimateMessagesTokens (messages) -> number
 *  o.llmCall          async ({messages, maxTokens, temperature}) => {success, reply|error}
 *  o.convId           会话 id（缓存键）
 *  o.cacheDir         压缩缓存目录
 *  o.archiveDir       原文存档目录
 *  o.triggerRatio / o.targetRatio / o.keepTurns
 */
async function compact(o) {
  const msgs = o.messages || [];
  const win = o.contextWindow || 0;
  const est = o.estimateMessagesTokens || (() => 0);
  const trigger = o.triggerRatio || DEFAULT_TRIGGER;
  const target = o.targetRatio || DEFAULT_TARGET;
  const keepCount = (o.keepTurns || DEFAULT_KEEP_TURNS) * 2;

  const base = {
    compacted: false, messages: msgs, removedCount: 0, keptCount: msgs.length,
    summary: '', summaryTokens: 0, cacheHit: false, archivePath: null, error: null,
    pctBefore: win > 0 ? est(msgs) / win : 0, pctAfter: win > 0 ? est(msgs) / win : 0
  };

  if (!win || base.pctBefore < trigger) return base;

  const { head, body } = splitHead(msgs);
  if (body.length < 4) {
    return Object.assign(base, { error: '可用历史太短，不值得压缩' });
  }

  // ── 预算反推切点：一次算准，不做「压一次不够再压一次」的重复付费 ──
  // 保留预算 = 目标占比×窗口 − 系统头开销 − 摘要预留
  const SUMMARY_RESERVE = 1600;
  const keepBudget = Math.max(0, target * win - est(head) - SUMMARY_RESERVE);
  let cut = -1;
  let acc = 0;
  for (let i = body.length - 1; i >= 1; i--) {
    const t = msgTokens(body[i], o.estimateTokens || (() => 0));
    if (acc + t > keepBudget) break;
    acc += t;
    if (body[i].role === 'user') cut = i; // 从后往前，最后赋值者＝预算内最靠前的合法切点
  }
  // 预算内没有 user 边界 → 退回按轮次保留（安全但不一定压到目标）
  if (cut <= 0) {
    cut = findCutIndex(body, (o.keepTurns || DEFAULT_KEEP_TURNS) * 2);
  }
  if (cut <= 0) {
    return Object.assign(base, { error: '找不到安全的切分点' });
  }

  const toCompact = body.slice(0, cut);
  const toKeep = body.slice(cut);
  if (!toCompact.length) return Object.assign(base, { error: '无可压缩内容' });

  // 缓存校验：同一段历史只摘要一次
  const prefixHash = sha256(toCompact.map(m => m.role + '|' + textOf(m)).join('\n'));
  const cid = convId(o);
  const cacheFile = o.cacheDir ? path.join(o.cacheDir, sha256(cid) + '.json') : null;
  const cached = cacheFile ? readCache(cacheFile) : null;

  let summary = '';
  let cacheHit = false;
  let archivePath = null;

  if (cached && cached.prefixHash === prefixHash && cached.summary) {
    summary = cached.summary;
    cacheHit = true;
    archivePath = cached.archivePath || null;
  } else {
    const transcript = serialize(toCompact, 60000);
    let resp;
    try {
      resp = await o.llmCall({
        messages: [
          { role: 'system', content: '你是精确的对话压缩器。只输出要求的四段摘要，不输出其他内容。' },
          { role: 'user', content: buildSummaryPrompt(transcript) }
        ],
        maxTokens: 1500,
        temperature: 0.2
      });
    } catch (e) {
      return Object.assign(base, { error: '摘要调用异常: ' + e.message });
    }
    if (!resp || !resp.success || !resp.reply || !resp.reply.trim()) {
      return Object.assign(base, { error: '摘要生成失败: ' + ((resp && resp.error) || '空返回') });
    }
    summary = resp.reply.trim();
    archivePath = o.archiveDir
      ? archiveOriginal(o.archiveDir, cid, toCompact, { pctBefore: base.pctBefore })
      : null;
    if (cacheFile) {
      writeCache(cacheFile, {
        prefixHash: prefixHash, summary: summary, archivePath: archivePath,
        at: new Date().toISOString(), count: toCompact.length
      });
    }
  }

  const summaryMsg = {
    role: 'system',
    content: '【早期对话摘要｜已压缩 ' + toCompact.length + ' 条，'
      + (archivePath ? '原文存档：' + archivePath : '原文仅在本地会话文件')
      + '】\n' + summary
      + '\n（以上为摘要，需要细节时可用 memory_recall 或让用户翻原始记录，不要凭空补全。）'
  };

  const rebuilt = head.concat([summaryMsg], toKeep);
  const pctAfter = win > 0 ? est(rebuilt) / win : 0;

  const result = {
    compacted: true, messages: rebuilt, removedCount: toCompact.length,
    keptCount: toKeep.length, summary,
    summaryTokens: o.estimateTokens ? o.estimateTokens(summary) : 0,
    cacheHit, archivePath, error: null, pctBefore: base.pctBefore, pctAfter
  };
  // 仍高于目标：不重复摘要，只标注（保留最近轮次的策略已经尽力）
  if (pctAfter > target) {
    result.error = '单条消息过大或历史量级过高，压缩后仍占 ' + (pctAfter * 100).toFixed(1) + '%';
  }
  return result;
}

function convId(o) {
  return o.convId ? String(o.convId) : ('noconv-' + sha256((o.messages || []).map(m => textOf(m).slice(0, 200)).join('')));
}

module.exports = {
  compact,
  __test__: { splitHead, findCutIndex, serialize, sha256, buildSummaryPrompt, DEFAULT_TRIGGER, DEFAULT_TARGET }
};

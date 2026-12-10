/**
 * 记忆检索模块 (M4+)
 * Iris 🌈🦋 — 2026-08-05
 *
 * 跨窗口/跨会话记忆召回：从 memory/*.json + conversations/*.json + MEMORY.md
 * 多源读取，按关键词相关性评分，返回 top N 供对话上下文注入。
 *
 * 用法：
 *   var mr = require('./memory_retrieval');
 *   mr.retrieveMemories(query, { dir: animaDir, limit: 5 })
 *     -> { success: true, entries: [{id, date, source, summary, score, content}...] }
 *   mr.buildMemoryContext(query, opts) -> 注入用的文本块
 */

const fs = require('fs');
const path = require('path');

/**
 * 中文/英文混合分词：提取中文连续串 + 英文单词（>=2 字符）
 */
function tokenize(text) {
  if (!text) return [];
  var tokens = [];
  var s = String(text).toLowerCase();
  // 英文单词
  var en = s.match(/[a-z0-9][a-z0-9_\-.]{1,}/g);
  if (en) tokens = tokens.concat(en);
  // 中文连续串（2-8 字窗口）
  var cn = s.match(/[\u4e00-\u9fa5]{2,8}/g);
  if (cn) tokens = tokens.concat(cn);
  // 去重
  return tokens.filter(function(t, i) { return tokens.indexOf(t) === i; });
}

/**
 * 对单个文本与查询做相关性评分
 * @returns {number} 0-100
 */
function scoreText(text, tokens) {
  if (!text || !tokens.length) return 0;
  var lower = String(text).toLowerCase();
  var hits = 0;
  for (var i = 0; i < tokens.length; i++) {
    if (lower.indexOf(tokens[i]) >= 0) hits++;
  }
  var coverage = hits / tokens.length;
  // 全文命中加权 + 短文本加成（摘要更精准）
  var base = coverage * 100;
  var lengthPenalty = Math.min(lower.length / 2000, 1) * 15; // 长文本略微降权
  var boost = coverage >= 0.6 ? 10 : (coverage >= 0.3 ? 5 : 0);
  return Math.max(0, Math.round(base - lengthPenalty + boost));
}

/**
 * 读取 memory/*.json（记忆中心条目）
 */
function readMemoryFiles(animaDir) {
  var entries = [];
  var memDir = path.join(animaDir, 'memory');
  try {
    if (!fs.existsSync(memDir)) fs.mkdirSync(memDir, { recursive: true });
    var files = fs.readdirSync(memDir).filter(function(f) { return f.endsWith('.json'); });
    for (var i = 0; i < files.length; i++) {
      try {
        var d = JSON.parse(fs.readFileSync(path.join(memDir, files[i]), 'utf-8'));
        var text = [d.summary, d.title, d.content].filter(Boolean).join('\n');
        entries.push({
          id: d.id || files[i].replace(/\.json$/, ''),
          date: d.date || d.updatedAt || '',
          source: 'memory',
          summary: (d.summary || d.title || text || '').substring(0, 300),
          content: (d.content || d.summary || '').substring(0, 2000),
          searchText: text
        });
      } catch (_) {}
    }
  } catch (_) {}
  return entries;
}

/**
 * 读取 conversations/*.json（对话，取标题 + 首条用户消息 + 摘要）
 */
function readConversations(animaDir) {
  var entries = [];
  var convDir = path.join(animaDir, 'conversations');
  try {
    if (!fs.existsSync(convDir)) return entries;
    var files = fs.readdirSync(convDir).filter(function(f) { return f.endsWith('.json'); });
    for (var i = 0; i < files.length; i++) {
      try {
        var conv = JSON.parse(fs.readFileSync(path.join(convDir, files[i]), 'utf-8'));
        if (!conv.messages || !conv.messages.length) continue;
        var firstUser = '';
        var lastQ = '';
        for (var j = 0; j < conv.messages.length; j++) {
          if (conv.messages[j].role === 'user') {
            if (!firstUser) firstUser = conv.messages[j].content.substring(0, 200);
            lastQ = conv.messages[j].content.substring(0, 200);
          }
        }
        var joined = conv.messages.slice(0, 20).map(function(m) { return m.content; }).join('\n');
        entries.push({
          id: conv.id || files[i].replace(/\.json$/, ''),
          date: conv.updatedAt || conv.id || '',
          source: 'conversation',
          title: conv.title || firstUser.substring(0, 30),
          summary: (conv.summary || firstUser || '').substring(0, 300),
          content: joined.substring(0, 2000),
          searchText: [conv.title, conv.summary, joined].filter(Boolean).join('\n')
        });
      } catch (_) {}
    }
  } catch (_) {}
  return entries;
}

/**
 * 读取 MEMORY.md（追加式长记忆，按 ## 分块）
 */
function readMemoryMarkdown(animaDir) {
  var entries = [];
  var mdfile = path.join(animaDir, 'MEMORY.md');
  try {
    if (!fs.existsSync(mdfile)) return entries;
    var raw = fs.readFileSync(mdfile, 'utf-8');
    var blocks = raw.split(/\n(?=##\s)/);
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i].trim();
      if (b.length < 20) continue;
      var titleMatch = b.match(/^##\s+(.+)$/m);
      var dateMatch = b.match(/(\d{4}-\d{2}-\d{2})/);
      entries.push({
        id: 'MEMORY.md#' + i,
        date: dateMatch ? dateMatch[1] : '',
        source: 'MEMORY.md',
        title: titleMatch ? titleMatch[1].substring(0, 60) : '长期记忆',
        summary: b.substring(0, 300),
        content: b.substring(0, 2000),
        searchText: b
      });
    }
  } catch (_) {}
  return entries;
}

/**
 * 检索记忆（多源 + 评分）
 * @param {string} query - 查询文本
 * @param {object} opts - { dir: anima目录, limit: 返回条数, minScore: 最低分 }
 * @returns {Promise<{success, entries}>}
 */
async function retrieveMemories(query, opts) {
  opts = opts || {};
  var animaDir = opts.dir || path.join(__dirname, '..', '..', 'data', '.anima');
  var limit = opts.limit || 5;
  var minScore = opts.minScore === undefined ? 12 : opts.minScore;

  try {
    var tokens = tokenize(query);
    if (!tokens.length) return { success: true, entries: [] };

    var all = []
      .concat(readMemoryFiles(animaDir))
      .concat(readConversations(animaDir))
      .concat(readMemoryMarkdown(animaDir));

    var scored = [];
    for (var i = 0; i < all.length; i++) {
      var score = scoreText(all[i].searchText, tokens);
      if (score >= minScore) {
        scored.push({
          id: all[i].id,
          date: all[i].date,
          source: all[i].source,
          title: all[i].title || '',
          summary: all[i].summary || '',
          content: all[i].content || '',
          score: score
        });
      }
    }

    scored.sort(function(a, b) { return b.score - a.score; });
    var entries = scored.slice(0, limit);
    return { success: true, entries: entries, total: scored.length };
  } catch (err) {
    return { success: false, error: err.message, entries: [] };
  }
}

/**
 * 构建注入对话上下文的记忆文本块
 */
async function buildMemoryContext(query, opts) {
  opts = opts || {};
  var r = await retrieveMemories(query, opts);
  if (!r.success || !r.entries.length) return { success: true, used: 0, text: '' };

  var lines = [];
  lines.push('【历史记忆上下文】以下是从你与用户的过往对话/记忆中检索到的相关信息，按相关性排序。若与当前问题相关请参考，不相关则忽略：');
  r.entries.forEach(function(e, idx) {
    var head = (e.date || '') + (e.title ? ' | ' + e.title : '') + ' [' + e.source + ']';
    var body = (e.summary || e.content || '').substring(0, 400);
    lines.push('');
    lines.push('▍记忆#' + (idx + 1) + ' ' + head);
    lines.push(body);
  });

  return { success: true, used: r.entries.length, text: lines.join('\n') };
}

module.exports = {
  tokenize: tokenize,
  scoreText: scoreText,
  retrieveMemories: retrieveMemories,
  buildMemoryContext: buildMemoryContext
};

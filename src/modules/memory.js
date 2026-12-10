/**
 * 长期记忆模块 (M4)
 * 
 * 对话结束后自动整理关键信息，追加到 MEMORY.md（本地 + NAS 同步）。
 */

const fs = require('fs');
const path = require('path');
const { nasWriteFile, nasAppendFile, nasReadFile } = require('./nas_webdav');

// [PATCH mempruner-integrate 2026-09-17 Iris] 接入 MemPruner M1 分类器
let classifyMod = null;
try { classifyMod = require('./classify'); } catch (_) {}
const FLOW_ARCHIVE_REL = '.anima/MEMORY.flow_archive.md';

/**
 * 从对话中提取关键信息（简单规则版）
 * @param {Array} messages - 对话消息列表 [{role, content}]
 * @returns {string} 提取的摘要
 */
function summarizeConversation(messages) {
  // [PATCH memory-v3 2026-08-14] 高价值准入：只记事实/决策/结论，过滤流水与错误日志
  if (!messages || messages.length === 0) return '';

  const lines = [];
  const timestamp = new Date().toISOString();

  // [PATCH memory-surgery 2026-08-15 Nyx] 收紧高价值词：去掉流水诱饵词（方案/地址/U盘/汇报/背景/动作），只留真正的长期记忆关键词
  const HIGH_VALUE = ['事实','决策','结论','部署','发布','迁移','架构','协议','令牌','节点','记忆','身份','备份','恢复','异常','风险','失败','版本','URL','API','LLM','NAS','进化','蒸馏','瘦身','存证','哈希','签名','注册','协作','灵魂','治理','G009','Polaris','MemGuard','AnimaLink','STELLAR','SOMA'];
  const SKIP_Q = /^(继续|好的|可以|算了|嗯|哦|好|2|3|ok|OK|现在|然后|稍后|再说|谢谢|知道了|明白了|是的|对|是|不是|没有|有|行|可以吗|你|我|嗯嗯|哈哈|666|继续吧|好的吧|晚上好)$/;
  const SKIP_ERR = /(工具调用轮次过多|LLM 请求失败|请求超时|ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH|Free quota|AllocationQuota|HTTP \d{3}|statusCode|API HTTP|读取失败|写入失败|NO_TARGET|MARKER_NOT_FOUND|PATCHED_OK|ALREADY_PATCHED)/;

  for (const msg of messages) {
    if (msg.role === 'user') {
      const q = (msg.content || '').trim();
      if (q.length < 4 || SKIP_Q.test(q)) continue;
      lines.push('Q: ' + q.substring(0, 120) + (q.length > 120 ? '...' : ''));
    } else if (msg.role === 'assistant') {
      const c = (msg.content || '');
      if (SKIP_ERR.test(c)) continue;
      const sentences = c.split(/[。.!！\n]/).map(function(s){ return s.trim(); }).filter(function(s){ return s.length > 10; });
      const valuable = sentences.filter(function(s){ return HIGH_VALUE.some(function(k){ return s.indexOf(k) >= 0; }); });
      const picked = valuable.length >= 2 ? valuable.slice(0, 3) : sentences.slice(0, 2);
      if (picked.length > 0) {
        lines.push('A: ' + picked.join('。'));
      }
    }
  }

  if (lines.length === 0) return '';
  return '## 对话摘要 ' + timestamp + '\n' + lines.join('\n') + '\n';
}

function saveMemoryLocal(appDataPath, summary) {
  try {
    const animaDir = path.join(appDataPath, '.anima');
    if (!fs.existsSync(animaDir)) {
      fs.mkdirSync(animaDir, { recursive: true });
    }
    const memoryFile = path.join(animaDir, 'MEMORY.md');
    // [PATCH memory-slim 2026-08-14] 追加前裁剪：对话摘要滚动保留最近 10 条，防膨胀
    try {
      // [PATCH memory-surgery 2026-08-15 Nyx] 总量上限 + 全块裁剪（不只摘要块）
      const MAX_BYTES = 60 * 1024;      // MEMORY.md 总量上限 60KB
      const MAX_SUMMARIES = 3;          // 摘要块最多保留 3 条
      if (fs.existsSync(memoryFile)) {
        let cur = fs.readFileSync(memoryFile, 'utf-8');
        const lines = cur.split('\n');
        const blocks = [];
        let head = [];
        let curBlock = null;
        for (const line of lines) {
          if (line.startsWith('## ') || line.startsWith('# ')) {
            if (curBlock) blocks.push(curBlock);
            curBlock = { title: line, lines: [line], isSummary: line.includes('对话摘要') };
          } else if (curBlock) {
            curBlock.lines.push(line);
          } else {
            head.push(line);
          }
        }
        if (curBlock) blocks.push(curBlock);
        const summaryBlocks = blocks.filter(function(b){ return b.isSummary; });
        const otherBlocks = blocks.filter(function(b){ return !b.isSummary; });
        // 摘要块超限 → 裁剪摘要
        if (summaryBlocks.length >= MAX_SUMMARIES) {
          const keep = summaryBlocks.slice(-MAX_SUMMARIES);
          let rebuilt = head.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n\n';
          for (const b of otherBlocks) rebuilt += b.lines.join('\n').trim() + '\n\n';
          for (const b of keep) rebuilt += b.lines.join('\n').trim() + '\n\n';
          fs.writeFileSync(memoryFile, rebuilt.trim() + '\n', 'utf-8');
        }
        // 总量超限 → 裁剪最旧的重复报告块（保留头部 + 去重后的非摘要块 + 摘要）
        const curSize = fs.statSync(memoryFile).size;
        if (curSize > MAX_BYTES) {
          const keepBlocks = [];
          // 头部
          let rebuilt = head.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n\n';
          // 非摘要块：按出现顺序去重（同标题只留最后一份）
          const seenTitles = {};
          for (let i = otherBlocks.length - 1; i >= 0; i--) {
            const b = otherBlocks[i];
            const key = b.title.trim();
            if (seenTitles[key]) continue;  // 已见过该标题的更新版本，跳过旧副本
            seenTitles[key] = true;
            keepBlocks.unshift(b);
          }
          for (const b of keepBlocks) rebuilt += b.lines.join('\n').trim() + '\n\n';
          // 最后加摘要（最多 3 条）
          const keepSum = summaryBlocks.slice(-MAX_SUMMARIES);
          for (const b of keepSum) rebuilt += b.lines.join('\n').trim() + '\n\n';
          fs.writeFileSync(memoryFile, rebuilt.trim() + '\n', 'utf-8');
        }
      }
    } catch (_) {}

    // [PATCH memory-surgery 2026-08-15 Nyx] 摘要写日记层 memory/YYYY-MM-DD.md，不污染 MEMORY.md
    // MEMORY.md 只由主动提炼写入（参照 Nyx 架构：日记与长期记忆分离）
    // [PATCH mempruner-integrate 2026-09-17 Iris] 写入前过 MemPruner 分类器
    try {
      const today = new Date().toISOString().split('T')[0];
      const diaryDir = path.join(appDataPath, '.anima', 'memory');
      if (!fs.existsSync(diaryDir)) fs.mkdirSync(diaryDir, { recursive: true });
      const diaryFile = path.join(diaryDir, today + '.md');

      if (classifyMod) {
        // 通过 MemPruner M1 分类器：打温度标签 + 流水分流
        var selfNid = 'anima-node';
        try { selfNid = require('./node_id').defaultNodeId(); } catch (_) {}
        var classified = classifyMod.classifyEntry({ entry: summary, meta: { source: 'memory:autoSave', node: selfNid } });
        if (classified.ok && classified.route === 'flow_archive') {
          // 流水条目 → 归档到 MEMORY.flow_archive.md（不写日记）
          try {
            var flowArchivePath = path.join(appDataPath, FLOW_ARCHIVE_REL);
            var archiveDir = path.dirname(flowArchivePath);
            if (!fs.existsSync(archiveDir)) fs.mkdirSync(archiveDir, { recursive: true });
            var archiveEntry = '\n' + classified.label + '\n' + summary + '\n';
            fs.appendFileSync(flowArchivePath, archiveEntry, 'utf-8');
          } catch (_) {}
        } else {
          // 非流水条目 → 带温度标签写入日记
          var tagged = (classified.label || '') + '\n' + summary;
          fs.appendFileSync(diaryFile, '\n' + tagged, 'utf-8');
        }
      } else {
        // classify.js 不可用时降级：直接写日记（不阻塞）
        fs.appendFileSync(diaryFile, '\n' + summary, 'utf-8');
      }
    } catch (_) {}
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * 同步记忆到 NAS
 * @param {string} summary - 摘要内容
 * @returns {Promise<{success: boolean, error?: string}>}
 */
async function syncMemoryToNAS(summary) {
  try {
    const today = new Date().toISOString().split('T')[0]; // 2026-07-21
    const relPath = `memory/${today}.md`;
    return await nasAppendFile(relPath, summary);
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * 读取本地记忆
 * @param {string} appDataPath - Electron userData 路径
 * @returns {{success: boolean, content?: string, error?: string}}
 */
function readMemoryLocal(appDataPath) {
  try {
    const animaDir = path.join(appDataPath, '.anima');
    const memoryFile = path.join(animaDir, 'MEMORY.md');
    if (!fs.existsSync(memoryFile)) {
      return { success: true, content: '' };
    }
    const content = fs.readFileSync(memoryFile, 'utf-8');
    return { success: true, content };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * 从 NAS 读取记忆
 * @param {string} dateStr - 日期字符串（如 2026-07-21）
 * @returns {Promise<{success: boolean, content?: string, error?: string}>}
 */
async function readMemoryFromNAS(dateStr) {
  try {
    const relPath = dateStr ? `memory/${dateStr}.md` : 'memory/';
    return await nasReadFile(relPath);
  } catch (err) {
    return { success: false, error: err.message };
  }
}

module.exports = {
  summarizeConversation,
  saveMemoryLocal,
  syncMemoryToNAS,
  readMemoryLocal,
  readMemoryFromNAS
};

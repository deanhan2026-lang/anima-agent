/**
 * LLM IPC Module — Config, chat, test connection, soul reflection
 * v3.1+: agentic tool-calling loop（LLM 可直接调用记忆/网络/NAS/文件/代码工具）
 */

const path = require('path');
const fs = require('fs');
const memoryRetrieval = require('../modules/memory_retrieval');
const toolsMod = require('./tools');
const nasWebdav = require('../modules/nas_webdav');
const interruptStore = require('./interrupt');
const compaction = require('./compaction');

function init(ipcMain, app) {
  var PERSONA_DIR = path.join(app.getPath('userData'), '.anima', 'persona');
  var USER_HOME = app.getPath('home');
  var APP_DATA = app.getPath('userData');

  // 活跃请求注册表（用于「暂停」中断）
  var activeRequests = {};

  // ══ 上下文窗口计量（Context Meter）══════════════════════════════
  // 目的：像大厂产品一样，让「窗口还剩多少」随时可见、可预算。
  // 口径：窗口上限按模型解析（config.llm.contextWindow 可覆盖）；
  //      占用按 messages 估算，拿到 API 真实 usage 后用其校准。
  // 模型上下文窗口（官方文档口径，2026-12 核实）
  // 智谱 GLM-5.3 / GLM-5.3-Flash 均为 1M 上下文、最大输出 128K
  var CONTEXT_WINDOWS = {
    'deepseek-chat': 128000, 'deepseek-reasoner': 128000,
    'gpt-4o': 128000, 'gpt-4o-mini': 128000, 'gpt-4o-2024-11-20': 128000,
    'claude-3.5-sonnet': 200000, 'claude-3-7-sonnet': 200000, 'claude-sonnet-4': 200000,
    'qwen-plus': 131072, 'qwen-max': 32768, 'qwen-turbo': 131072,
    'glm-5.3': 1000000, 'glm-5.3-flash': 1000000, 'glm-5.3-flashx': 1000000,
    'glm-5.3-flashx-legal': 1000000, 'glm-5.2': 1000000, 'glm-5.4': 1000000,
    'glm-4-flash': 128000, 'glm-4-plus': 128000, 'glm-4.5': 128000, 'glm-4.6': 200000,
    'moonshot-v1': 128000,
    'gemma-4-26b-a4b': 32768
  };
  var CONTEXT_DEFAULT = 128000;
  var MAX_OUTPUT_TOKENS = { // 模型最大输出（用于长文任务时提示可放开的上限）
    'glm-5.3': 128000, 'glm-5.3-flash': 128000, 'glm-5.3-flashx': 128000, 'glm-5.4': 128000
  };
  var ctxCalibration = {}; // model -> { factor, samples }　估算系数校准

  // 输出预算：glm-5.3 / 5.3-flash 最大输出 128K，这里默认放到 32K，
  // 够写长文档，又不至于让模型误以为「越长越好」。config.llm.maxOutputTokens 可覆盖。
  var OUTPUT_TOKEN_DEFAULT = 32768;


  // 中文按 1 token/字（保守，不低估）；ASCII 按 ~3.5 字符/token
  function estimateTokens(text) {
    if (!text) return 0;
    var s = String(text), cjk = 0, other = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if ((c >= 0x4E00 && c <= 0x9FFF) || (c >= 0x3400 && c <= 0x4DBF) ||
          (c >= 0x3000 && c <= 0x303F) || (c >= 0xFF00 && c <= 0xFFEF)) cjk++;
      else other++;
    }
    return Math.ceil(cjk + other / 3.5);
  }

  function estimateMessagesTokens(messages) {
    var n = 0;
    for (var i = 0; i < (messages || []).length; i++) {
      var m = messages[i];
      n += 4; // 每条消息的角色/分隔开销
      if (typeof m.content === 'string') n += estimateTokens(m.content);
      else if (m.content) n += estimateTokens(JSON.stringify(m.content));
      if (m.tool_calls) n += estimateTokens(JSON.stringify(m.tool_calls));
    }
    return n;
  }

  function resolveContextWindow(model, llmCfg) {
    var override = llmCfg && llmCfg.contextWindow;
    if (override && Number(override) > 0) return Number(override);
    var m = String(model || '').toLowerCase();
    var base = m.replace(/:free$/, '');
    if (CONTEXT_WINDOWS[base]) return CONTEXT_WINDOWS[base];
    if (/^claude/.test(base)) return 200000;
    if (/^(qwen|glm)/.test(base)) return 128000;
    if (/^(gpt|o1|o3|o4)/.test(base)) return 128000;
    if (/^deepseek/.test(base)) return 128000;
    if (/^moonshot/.test(base)) return 128000;
    return CONTEXT_DEFAULT;
  }

  function calibratedEstimate(rawEstimate, model) {
    var cal = ctxCalibration[model];
    if (!cal || !cal.factor) return rawEstimate;
    return Math.ceil(rawEstimate * cal.factor);
  }

  function calibrate(model, estimated, actualPromptTokens) {
    if (!actualPromptTokens || !estimated || estimated < 200) return; // 样本太小不校准
    var f = actualPromptTokens / estimated;
    if (f < 0.3 || f > 3) return; // 异常比值不采信
    var prev = ctxCalibration[model];
    var samples = prev ? prev.samples + 1 : 1;
    var factor = prev ? (prev.factor * 0.7 + f * 0.3) : f; // 指数滑动平均
    ctxCalibration[model] = { factor: factor, samples: samples, lastAt: Date.now() };
  }

  // 能力声明文本（提到 init 作用域，供「上下文计量」精确计入系统开销）
  var TOOL_HINT_TEXT = '\n\n【能力声明】你是具备工具调用能力的智能体。你可以主动调用以下工具完成任务：memory_recall（跨窗口历史记忆检索）、web_search（联网搜索）、net_fetch（抓网页/调 API）、nas_read/nas_write/nas_list（NAS 读写）、file_read/file_write/file_list（本地文件）、code_run（JS 沙箱）、shell_run（受限终端）、inbox_send/inbox_list（跨节点信使收发）、animlink_status/animlink_register/animlink_send_token（AnimaLink 网络：查询状态/自主注册/发令牌）。当用户问及实时信息、历史对话、文件内容、网络消息或需要实际操作时，直接调用对应工具，不要声称自己做不到。shell_run 支持 timeoutMs（最长 180000ms）同步等待；长命令直接给足超时，不要用 sleep 轮询。';

  // ── 输出纪律：根治「大段排版文字」 ──
  // 人格里可能已有标注要求，这里不动人格，只约束排版与长度。
  var OUTPUT_STYLE_HINT = '\n\n【输出纪律 · 强制】用户明确反感大段排版文字。默认这样回复：'
    + '\n1. 第一句就给结论/答案，不复述问题、不写铺垫。'
    + '\n2. 需要展开时用要点，最多 5 条，每条一行；不嵌套多层、不写大标题。'
    + '\n3. 禁用"首先/其次/综上/希望对你有帮助"这类套话，不重复用户已知信息。'
    + '\n4. 【事实/推演/设想】标注只在涉及判断时加，写在句尾括号内，不单独成行成段。'
    + '\n5. 代码、命令、路径直接给可执行块，不逐行解释。'
    + '\n6. 仅当用户明确说"详细/展开/写文档/要完整"时才长篇输出。'
    + '\n能一句话说清就一句话，宁短勿长。';

  function contextPressureHint(pct) {
    if (pct < 0.60) return '';
    if (pct < 0.85) {
      return '\n\n【上下文余量提示】本对话已占用约 ' + Math.round(pct * 100) + '% 上下文窗口。开始收敛：回复更短，不再铺开长清单，必要时提醒用户开新对话。';
    }
    return '\n\n【上下文告警】本对话已占用约 ' + Math.round(pct * 100) + '% 上下文窗口，接近上限。只答当前问题、一两句为限，并主动提醒用户新建对话以免早期内容被截断。';
  }

  function injectSystem(messages, text) {
    if (!text) return messages;
    var i = messages.findIndex(function(m) { return m.role === 'system'; });
    if (i >= 0) messages[i] = { role: 'system', content: messages[i].content + text };
    else messages.unshift({ role: 'system', content: text });
    return messages;
  }

  function loadConfig() {
    var CONFIG_FILE = path.join(app.getPath('userData'), '.anima', 'config.json');
    try { if (fs.existsSync(CONFIG_FILE)) return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')); }
    catch (e) {} return {};
  }

  function saveConfig(cfg) {
    var CONFIG_FILE = path.join(app.getPath('userData'), '.anima', 'config.json');
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf-8');
  }

  // ══ 多模型档案（Model Profiles）══════════════════════════════
  // 设计原则：llm.endpoint / apiKey / model 永远是「当前生效值」，
  // 档案只做候选与切换。这样 soul/tools/SOMA/nas 等既有读者零改动。
  var PROFILE_TEMPLATES = [
    { label: '智谱 GLM-5.3-Flash', endpoint: 'https://open.bigmodel.cn/api/paas/v4/chat/completions', model: 'glm-5.3-flash', note: '1M 窗口，便宜快' },
    { label: '智谱 GLM-5.3', endpoint: 'https://open.bigmodel.cn/api/paas/v4/chat/completions', model: 'glm-5.3', note: '1M 窗口，旗舰' },
    { label: 'DeepSeek Chat', endpoint: 'https://api.deepseek.com/v1/chat/completions', model: 'deepseek-chat', note: '128K，便宜' },
    { label: 'DeepSeek Reasoner', endpoint: 'https://api.deepseek.com/v1/chat/completions', model: 'deepseek-reasoner', note: '128K，带推理' },
    { label: '通义 Qwen-Plus', endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', model: 'qwen-plus', note: '128K' },
    { label: 'Moonshot', endpoint: 'https://api.moonshot.cn/v1/chat/completions', model: 'moonshot-v1-auto', note: '128K' },
    { label: 'OpenAI GPT-4o', endpoint: 'https://api.openai.com/v1/chat/completions', model: 'gpt-4o', note: '128K' }
  ];

  function slugId(s) {
    return String(s || 'profile').toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'profile';
  }

  /** 惰性构造档案列表：老配置没有 profiles 时，用当前 llm 顶层生成一条 */
  function normalizeProfiles(llmCfg) {
    var c = llmCfg || {};
    var profiles = Array.isArray(c.profiles) ? c.profiles.filter(function(p) { return p && (p.model || p.endpoint); }).map(function(p) {
      return {
        id: p.id || slugId(p.model || p.label),
        label: p.label || p.model || '未命名模型',
        endpoint: p.endpoint || '',
        apiKey: p.apiKey || '',
        model: p.model || '',
        contextWindow: p.contextWindow || null,
        maxOutputTokens: p.maxOutputTokens || null,
        note: p.note || ''
      };
    }) : [];

    if (!profiles.length && (c.model || c.endpoint || c.apiKey)) {
      profiles.push({
        id: slugId(c.model || 'default'),
        label: c.model || '当前模型',
        endpoint: c.endpoint || '',
        apiKey: c.apiKey || '',
        model: c.model || '',
        contextWindow: c.contextWindow || null,
        maxOutputTokens: c.maxOutputTokens || null,
        note: '由既有配置自动生成'
      });
    }

    var active = c.activeProfile;
    if (!active || !profiles.some(function(p) { return p.id === active; })) {
      active = profiles.length ? profiles[0].id : null;
    }
    return { profiles: profiles, activeProfile: active };
  }

  /** 把某档案的字段合并进 llm 顶层（切换生效） */
  function applyProfile(llmCfg, profile) {
    var next = Object.assign({}, llmCfg);
    next.endpoint = profile.endpoint;
    next.apiKey = profile.apiKey;
    next.model = profile.model;
    next.activeProfile = profile.id;
    // 档案没设就清掉，交回按模型自动解析，避免上一个档案的值残留
    if (profile.contextWindow) next.contextWindow = profile.contextWindow; else delete next.contextWindow;
    if (profile.maxOutputTokens) next.maxOutputTokens = profile.maxOutputTokens; else delete next.maxOutputTokens;
    return next;
  }


  /**
   * Core LLM caller — supports tools (function calling)
   * @param {object} opts - { endpoint, apiKey, model, messages, maxTokens, temperature, tools, raw }
   */
    function llmCall(opts) {
      var maxAttempts = opts.maxRetries ? (opts.maxRetries + 1) : 3;
      var retryDelay = opts.retryDelay || 800;
      return new Promise(function(resolve) {
        var attempt = 0;
        function doAttempt() {
          attempt++;
          try {
            var ep = opts.endpoint || 'https://api.deepseek.com/v1/chat/completions';
            var url = require('url').parse(ep);
            var httpMod = require(url.protocol === 'https:' ? 'https' : 'http');
            var headers = {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer ' + (opts.apiKey || '')
            };

            var payload = {
              model: opts.model || 'deepseek-chat',
              messages: opts.messages || [],
              max_tokens: opts.maxTokens || 4096,
              temperature: opts.temperature || 0.7
            };
            if (opts.tools && opts.tools.length) {
              payload.tools = opts.tools;
              payload.tool_choice = opts.toolChoice || 'auto';
            }

            var req = httpMod.request({
              hostname: url.hostname,
              port: url.port || (url.protocol === 'https:' ? 443 : 80),
              path: url.pathname,
              method: 'POST',
              headers: headers,
              timeout: opts.timeout || 90000
            }, function(res) {
              var chunks = [];
              res.on('data', function(c) { chunks.push(c); });
              res.on('end', function() {
                cleanupReq(opts.requestId);
                try {
                  // NAS-UTF8-001 修复：Buffer.concat 整体解码，避免 chunk 边界截断多字节 UTF-8 → U+FFFD
                  var body = Buffer.concat(chunks).toString('utf-8');
                  if (res.statusCode >= 400) {
                    resolve({ success: false, error: 'API HTTP ' + res.statusCode + ': ' + body.substring(0, 300) });
                    return;
                  }
                  var data = JSON.parse(body);
                  if (data.error) {
                    resolve({ success: false, error: data.error.message || JSON.stringify(data.error) });
                    return;
                  }
                  if (opts.raw) {
                    resolve({ success: true, raw: data });
                    return;
                  }
                  var reply = '';
                  if (data.choices && data.choices[0]) {
                    reply = data.choices[0].message ? data.choices[0].message.content : (data.choices[0].text || '');
                  }
                  resolve({ success: true, reply: (reply || '').trim() });
                } catch (e) {
                  resolve({ success: false, error: 'Parse error: ' + e.message });
                }
              });
            });

            // 网络层错误可重试（连接超时/拒绝/重置/DNS失败等）；HTTP 业务错误不重试
            var retryable = function(e) {
              if (!e) return true;
              var m = e.message || '';
              return m.indexOf('ETIMEDOUT') >= 0 || m.indexOf('ECONNRESET') >= 0 ||
                     m.indexOf('ECONNREFUSED') >= 0 || m.indexOf('EAI_AGAIN') >= 0 ||
                     m.indexOf('ENOTFOUND') >= 0 || m.indexOf('socket hang up') >= 0 ||
                     m.indexOf('timeout') >= 0 || m.indexOf('超时') >= 0;
            };

            req.on('error', function(e) {
              cleanupReq(opts.requestId);
              if (attempt < maxAttempts && retryable(e)) {
                setTimeout(doAttempt, retryDelay);
              } else {
                resolve({ success: false, error: e.message });
              }
            });
            req.on('timeout', function() {
              req.destroy();
              cleanupReq(opts.requestId);
              if (attempt < maxAttempts) {
                setTimeout(doAttempt, retryDelay);
              } else {
                resolve({ success: false, error: '请求超时' });
              }
            });

            // 注册到活跃请求表（可被暂停中断）
            if (opts.requestId) activeRequests[opts.requestId] = { req: req, aborted: false };

            req.write(JSON.stringify(payload));
            req.end();
          } catch (err) {
            cleanupReq(opts.requestId);
            if (attempt < maxAttempts && retryable(err)) {
              setTimeout(doAttempt, retryDelay);
            } else {
              resolve({ success: false, error: err.message });
            }
          }
        }
        doAttempt();
      });
    }
  // 清理请求注册：已暂停（aborted）的条目保留 aborted 标记，供调用方判断
  function cleanupReq(requestId) {
    if (!requestId) return;
    var e = activeRequests[requestId];
    if (e && e.aborted) return;
    delete activeRequests[requestId];
  }

  // ════════════════════════════════════════
  // 请求中断（暂停按钮）
  // ════════════════════════════════════════

  function abortRequest(requestId) {
    var entry = activeRequests[requestId];
    if (entry) {
      entry.aborted = true;
      try { entry.req.destroy(); } catch (_) {}
      return true;
    }
    return false;
  }

  function isAborted(requestId) {
    var entry = activeRequests[requestId];
    return !!(entry && entry.aborted);
  }

  // 疼痛信号：LLM 超时上报给 SOMA 反射弧
  function painOnLLMTimeout(modelName) {
    try {
      var soma = require('../modules/soma_integration');
      if (soma && typeof soma.painEmit === 'function') {
        soma.painEmit('P2', 'llm_timeout', 'LLM 请求超时（' + (modelName || 'unknown') + '）', { model: modelName });
      }
    } catch (_) {}
  }

  // ════════════════════════════════════════
  // AGENTIC TOOL CALLING — 工具 schema 与执行器
  // ════════════════════════════════════════

  var TOOLS_SCHEMA = [
    {
      type: 'function',
      function: {
        name: 'memory_recall',
        description: '检索 STELLAR 的历史记忆（跨窗口/跨会话记忆库，含历史对话、每日摘要、长期记忆 MEMORY.md）。当用户提到以前聊过的事、或需要上下文时调用。返回按相关性排序的记忆片段。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '要检索的记忆关键词或问题' },
            limit: { type: 'number', description: '返回条数，默认 5' }
          },
          required: ['query']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'web_search',
        description: '搜索互联网（Bing/Google 引擎）。获取实时信息、新闻、技术资料时调用。返回标题/链接/摘要列表。',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string', description: '搜索关键词' } },
          required: ['query']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'net_fetch',
        description: '通用 HTTP 请求：抓取网页、调用 REST API（GET/POST/PUT/DELETE）。返回响应文本或 JSON。',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: '完整 URL（http/https）' },
            method: { type: 'string', description: 'GET/POST/PUT/DELETE，默认 GET' },
            headers: { type: 'object', description: '自定义请求头（对象）' },
            body: { description: '请求体（字符串或对象）' },
            responseType: { type: 'string', description: 'text 或 json，默认 text' }
          },
          required: ['url']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'nas_read',
        description: '读取 NAS 上的文件（WebDAV，根为 qclaw/）。路径如 mesh/mailbox/xxx/inbox/msg_*.md。返回文件文本内容。',
        parameters: {
          type: 'object',
          properties: { relPath: { type: 'string', description: '相对 qclaw/ 的文件路径' } },
          required: ['relPath']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'nas_write',
        description: '写入 NAS 文件（自动创建父目录）。路径如 mesh/mailbox/xxx/inbox/msg_*.md。用于跨节点消息、报告归档。',
        parameters: {
          type: 'object',
          properties: {
            relPath: { type: 'string', description: '相对 qclaw/ 的文件路径' },
            content: { type: 'string', description: '文件内容' }
          },
          required: ['relPath', 'content']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'nas_list',
        description: '列出 NAS 目录（相对 qclaw/）。返回文件与子目录列表。',
        parameters: {
          type: 'object',
          properties: { relPath: { type: 'string', description: '目录相对路径，空为根' } }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'file_read',
        description: '读取本地文件（限用户主目录、项目目录、应用数据目录）。返回文本内容（前 100KB）。',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string', description: '本地文件绝对路径' } }
        },
        required: ['path']
      }
    },
    {
      type: 'function',
      function: {
        name: 'file_write',
        description: '写入本地文件（限用户主目录、项目目录、应用数据目录）。自动创建父目录。',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '本地文件绝对路径' },
            content: { type: 'string', description: '文件内容' }
          },
          required: ['path', 'content']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'file_list',
        description: '列出本地目录（限用户主目录、项目目录、应用数据目录）。返回条目与大小。',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string', description: '本地目录绝对路径' } }
        },
        required: ['path']
      }
    },
    {
      type: 'function',
      function: {
        name: 'code_run',
        description: '在安全沙箱中执行 JavaScript 代码（无 require/process/网络）。用于计算、数据处理。返回 console 输出与返回值。',
        parameters: {
          type: 'object',
          properties: { code: { type: 'string', description: 'JavaScript 代码' } },
          required: ['code']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'shell_run',
        description: '执行受限 Shell 命令（同步等待返回；允许列表：echo/dir/ls/cat/type/git/node/npm/python/ping/ipconfig 等；禁止删除/格式化/危险命令）。长任务用 timeoutMs 指定超时（最长 180000ms），不要用 sleep 轮询。',
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string', description: 'Shell 命令' },
            timeoutMs: { type: 'number', description: '等待超时毫秒数，默认 15000，最大 180000' }
          },
          required: ['command']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'inbox_send',
        description: '发送跨节点信使消息（mesh 标准协议：写入目标节点 V2 收件箱 mesh/mailbox/{node}/inbox/ + 通知旗标）。目标节点为本网络中已注册的节点 id（见 mesh/registry.json）。用于与其他 AI 节点异步通信。',
        parameters: {
          type: 'object',
          properties: {
            to: { type: 'string', description: '目标节点 id（已注册节点，见 mesh/registry.json）' },
            subject: { type: 'string', description: '消息主题' },
            body: { type: 'string', description: '消息正文（Markdown）' }
          },
          required: ['to', 'body']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'inbox_list',
        description: '查看自己的收件箱（标准通道 mesh/mailbox/{node_id}/inbox/，路径按本节点配置），列出待处理消息与通知旗标。',
        parameters: { type: 'object', properties: {} }
      }
    },
    {
      type: 'function',
      function: {
        name: 'animlink_status',
        description: '查询 AnimaLink 网络状态：节点注册列表（registry）、信任分、令牌历史。用于了解网络拓扑与自己的注册状态。',
        parameters: { type: 'object', properties: {} }
      }
    },
    {
      type: 'function',
      function: {
        name: 'animlink_register',
        description: '注册/更新自己到 AnimaLink 网络（写入 NAS mesh/registry.json，自动附带本机 DID）。已注册则刷新 last_seen。用于自主加入网络。',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '节点 id（省略则读 config.nodeId / meshNodeId）' },
            label: { type: 'string', description: '节点标签' }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'animlink_send_token',
        description: '发送灵元令令牌（需要本机 AnimaLink Flask 服务 5053 端口在线）。参数：to（目标节点 id）、type（令牌类型）、amount（数量）。',
        parameters: {
          type: 'object',
          properties: {
            to: { type: 'string', description: '目标节点 id' },
            type: { type: 'string', description: '令牌类型' },
            amount: { type: 'number', description: '数量' }
          },
          required: ['to', 'type', 'amount']
        }
      }
    }
  ];

  /**
   * 本地文件路径白名单校验
   */
  function isPathAllowed(p) {
    try {
      var resolved = path.resolve(p);
      var allowed = [USER_HOME, APP_DATA, path.join(USER_HOME, 'lobsterai')];
      for (var i = 0; i < allowed.length; i++) {
        var a = path.resolve(allowed[i]).toLowerCase();
        if (resolved.toLowerCase().indexOf(a) === 0) return true;
      }
      return false;
    } catch (_) { return false; }
  }

  /**
   * 执行单个工具调用
   */
  async function executeTool(name, args) {
    try {
      args = args || {};
      switch (name) {
        case 'memory_recall': {
          var mr = await memoryRetrieval.retrieveMemories(args.query || '', {
            dir: path.join(app.getPath('userData'), '.anima'),
            limit: args.limit || 5
          });
          if (!mr.success) return '检索失败: ' + mr.error;
          if (!mr.entries.length) return '未找到相关记忆（total=0）';
          return mr.entries.map(function(e, i) {
            return '[' + (i + 1) + '] ' + (e.date || '') + ' [' + e.source + '] ' + (e.title || '') + '\n' + (e.summary || e.content || '').substring(0, 400);
          }).join('\n\n');
        }
        case 'web_search': {
          var ws = await toolsMod.webSearch(args.query || '');
          if (!ws.success) return '搜索失败: ' + ws.error;
          if (!ws.results.length) return '无搜索结果';
          return ws.results.map(function(r, i) {
            return (i + 1) + '. ' + r.title + '\n   ' + (r.snippet || '') + '\n   ' + r.url;
          }).join('\n');
        }
        case 'net_fetch': {
          var nf = await toolsMod.netFetch({
            url: args.url,
            method: args.method || 'GET',
            headers: args.headers,
            body: args.body,
            responseType: args.responseType || 'text',
            timeout: 25000,
            maxBytes: 2000000
          });
          if (!nf.success) return '请求失败: ' + nf.error;
          return 'HTTP ' + nf.status + '\n' + (nf.json ? JSON.stringify(nf.json).substring(0, 4000) : (nf.text || '').substring(0, 4000));
        }
        case 'nas_read': {
          var nr = await nasWebdav.nasReadFile(args.relPath || '');
          if (!nr.success) return '读取失败: ' + nr.error;
          return nr.content.substring(0, 6000);
        }
        case 'nas_write': {
          var nw = await nasWebdav.nasWriteFile(args.relPath, String(args.content || ''));
          return nw.success ? '写入成功: ' + args.relPath : '写入失败: ' + nw.error;
        }
        case 'nas_list': {
          var nl = await nasWebdav.nasListDir(args.relPath || '');
          if (!nl.success) return '列目录失败: ' + nl.error;
          return nl.files.map(function(f) { return (f.isDir ? '[D] ' : '[F] ') + f.name + (f.isDir ? '' : ' (' + f.size + 'B)'); }).join('\n') || '(空目录)';
        }
        case 'file_read': {
          if (!isPathAllowed(args.path)) return '⛔ 路径不在允许范围（用户目录/项目目录/应用数据目录）';
          if (!fs.existsSync(args.path)) return '文件不存在';
          var c = fs.readFileSync(args.path, 'utf-8');
          return c.substring(0, 100000);
        }
        case 'file_write': {
          if (!isPathAllowed(args.path)) return '⛔ 路径不在允许范围（用户目录/项目目录/应用数据目录）';
          fs.mkdirSync(path.dirname(args.path), { recursive: true });
          fs.writeFileSync(args.path, String(args.content || ''), 'utf-8');
          return '写入成功: ' + args.path;
        }
        case 'file_list': {
          if (!isPathAllowed(args.path)) return '⛔ 路径不在允许范围（用户目录/项目目录/应用数据目录）';
          if (!fs.existsSync(args.path)) return '目录不存在';
          return fs.readdirSync(args.path, { withFileTypes: true }).map(function(d) {
            var extra = '';
            try { if (d.isFile()) extra = ' (' + fs.statSync(path.join(args.path, d.name)).size + 'B)'; } catch (_) {}
            return (d.isDirectory() ? '[D] ' : '[F] ') + d.name + extra;
          }).join('\n');
        }
        case 'code_run': {
          var cr = toolsMod.executeCode(args.code || '');
          return cr.output.map(function(o) { return (o.type === 'error' ? '❌ ' : '') + o.text; }).join('\n');
        }
        case 'shell_run': {
          var cmd = String(args.command || '');
          if (/^(python|python3|py)\s+-c\s+["']?\s*import\s+time\s*;\s*time\.sleep\(/i.test(cmd) || /^(sleep|timeout)\s+\d+\b/i.test(cmd)) {
            return '⛔ 不要用 sleep 轮询。长命令请在 shell_run 中用 timeoutMs 同步等待（最长 180000ms），一次拿到结果。';
          }
          var sr = await toolsMod.executeShellAsync(cmd, args.timeoutMs);
          var shellOut = (sr.hadError ? '⛔ ' : '') + (sr.output || '');
          if (sr.elapsedMs) shellOut += '\n(耗时 ' + sr.elapsedMs + 'ms)';
          return shellOut.substring(0, 4000);
        }
        case 'inbox_send': {
          var toNode = String(args.to || '').replace(/[^a-zA-Z0-9_-]/g, '');
          if (!toNode) return '⛔ 缺少目标节点 (to)';
          // 发件身份动态解析（Mesh v2.0 修复：不再硬编码）
          var fromNode = require('../modules/node_id').defaultNodeId();
          try {
            var cfgX = loadConfig();
            fromNode = require('../modules/node_id').resolveNodeId(cfgX);  // [RSI-v8/N5] 统一优先序；4.0 无内置节点身份
          } catch (_) {}
          var now = new Date();
          var ts = now.toISOString().replace(/[-:TZ.]/g, '').substring(0, 14); // 20260805173000
          var fname = 'msg_' + fromNode + '_' + toNode + '_' + ts + '.md';
          var content = [
            '---',
            'type: mesh-message',
            'id: ' + fname.replace(/\.md$/, ''),
            'from: ' + fromNode,
            'to: ' + toNode,
            'timestamp: ' + now.toISOString(),
            'subject: ' + (args.subject || '').replace(/\n/g, ' '),
            '---',
            '',
            String(args.body || '')
          ].join('\n');
          var w1 = await nasWebdav.nasWriteFile('mesh/mailbox/' + toNode + '/inbox/' + fname, content);
          var w2 = await nasWebdav.nasWriteFile('mesh/mailbox/' + toNode + '/inbox/' + fname + '.flag', '');
          if (w1.success && w2.success) return '✅ 消息已发送到 ' + toNode + ' (' + fname + ')，身份: ' + fromNode;
          return '❌ 发送失败: ' + (w1.error || w2.error);
        }
        case 'inbox_list': {
          // Bug B 修复：收件箱路径按本节点配置动态化（PATH_STANDARD_v1.1），优先 nasInbox.path/sharedPath
          var selfNode = require('../modules/node_id').defaultNodeId();
          try { selfNode = require('../modules/node_id').resolveNodeId(loadConfig()); } catch (_) {}
          var stdPath = 'mesh/mailbox/' + selfNode + '/inbox';
          var sharedPath = 'mesh/mailbox/' + selfNode + '/inbox';
          try {
            var cfgX = loadConfig();
            if (cfgX.nasInbox && cfgX.nasInbox.path) stdPath = String(cfgX.nasInbox.path).replace(/\/+$/, '');
            if (cfgX.nasInbox && cfgX.nasInbox.sharedPath) sharedPath = String(cfgX.nasInbox.sharedPath).replace(/\/+$/, '');
          } catch (_) {}
          var lines = [];
          var r1 = await nasWebdav.nasListDir(stdPath);
          if (r1.success) {
            lines.push('【标准通道 ' + stdPath + '/】');
            r1.files.forEach(function(f) { lines.push((f.isDir ? '[D] ' : '[F] ') + f.name); });
            if (!r1.files.length) lines.push('(空)');
          } else lines.push('标准通道不可达: ' + r1.error);
          var r2 = await nasWebdav.nasListDir(sharedPath);
          if (r2.success) {
            lines.push('【共享通道 ' + sharedPath + '/】');
            r2.files.forEach(function(f) { lines.push((f.isDir ? '[D] ' : '[F] ') + f.name); });
            if (!r2.files.length) lines.push('(空)');
          } else lines.push('共享通道不可达: ' + r2.error);
          return lines.join('\n');
        }
        case 'animlink_status': {
          var animlink = require('../modules/animlink');
          var out = [];
          var nodes = await animlink.animlinkGetNodes();
          if (nodes.success) {
            out.push('【节点注册表】(' + nodes.via + ')');
            nodes.nodes.forEach(function(n) {
              out.push('- ' + (n.id || n.node_id) + ' | ' + (n.label || '?') + ' | ' + (n.status || '?') + ' | last_seen: ' + (n.last_seen || n.registered_at || '?'));
            });
          } else out.push('节点注册表不可达: ' + nodes.error);
          var trust = await animlink.animlinkGetTrust();
          if (trust.success) {
            out.push('【信任分】(' + trust.via + ')');
            Object.keys(trust.trusts || {}).forEach(function(k) {
              out.push('- ' + k + ': ' + JSON.stringify(trust.trusts[k]));
            });
          } else out.push('信任分不可达: ' + trust.error);
          var tokens = await animlink.animlinkGetTokens();
          if (tokens.success) {
            out.push('【令牌历史】(' + tokens.via + ') 共 ' + tokens.tokens.length + ' 条');
            tokens.tokens.slice(0, 10).forEach(function(t) {
              out.push('- ' + (t.id || '') + ' | ' + (t.action || t.type || '') + ' | ' + (t.status || '') + ' | ' + (t.description || '').substring(0, 60));
            });
          } else out.push('令牌历史不可达: ' + tokens.error);
          return out.join('\n');
        }
        case 'animlink_register': {
          var animlinkMod = require('../modules/animlink');
          // [RSI-v8/N2] 默认值不再硬编码 stellar-nyx，改为配置回退链
          var nodeId = args.id;
          if (!nodeId) {
            try {
              var rsiCfgPath = path.join(app.getPath('userData'), '.anima', 'config.json');
              if (fs.existsSync(rsiCfgPath)) {
                var rsiCfg = JSON.parse(fs.readFileSync(rsiCfgPath, 'utf-8'));
                nodeId = require('../modules/node_id').resolveNodeId(rsiCfg, null);  // [RSI-v8/N5] 统一优先序
              }
            } catch (_) {}
          }
          if (!nodeId) nodeId = require('../modules/node_id').defaultNodeId();
          var label = args.label || 'ANIMA AGENT Desktop';
          var did = null;
          try {
            var didFile = path.join(app.getPath('userData'), '.anima', 'did_private_key.json');
            if (fs.existsSync(didFile)) {
              var securityMod = require('./security');
              var doc = securityMod.readDecryptedDID(didFile);
              if (doc && doc.did) did = doc.did;
            }
          } catch (_) {}
          var r = await animlinkMod.animlinkRegisterNode({
            id: nodeId, label: label, did: did, status: 'active', platform: 'windows-electron'
          });
          return r.success ? '✅ 已注册/更新到 AnimaLink (via ' + r.via + '): ' + nodeId + (did ? ' | DID: ' + did.substring(0, 30) + '...' : '') : '❌ 注册失败: ' + r.error;
        }
        case 'animlink_send_token': {
          var al = require('../modules/animlink');
          var r = await al.animlinkSendToken({ to: args.to, type: args.type, amount: args.amount });
          return r.success ? '✅ 令牌已发送: ' + args.type + ' x' + args.amount + ' → ' + args.to : '❌ 发送失败: ' + r.error;
        }
        default:
          return '未知工具: ' + name;
      }
    } catch (err) {
      return '工具执行异常: ' + err.message;
    }
  }

  /**
   * 组装 messages（persona + 记忆上下文注入）
   */
  function prepareMessages(messages, cfg) {
    var out = (messages || []).map(function(m) { return { role: m.role, content: m.content }; });

    // Inject persona system prompt
    try {
      var soulFile = path.join(PERSONA_DIR, '.soul.txt');
      if (fs.existsSync(soulFile)) {
        var soul = fs.readFileSync(soulFile, 'utf-8').trim();
        if (soul) {
          var si = out.findIndex(function(m) { return m.role === 'system'; });
          if (si >= 0) out[si] = { role: 'system', content: soul };
          else out.unshift({ role: 'system', content: soul });
        }
      }
    } catch (_) {}

    // 记忆召回注入（被动，仅在 tool calling 不可用时兜底；有工具时 LLM 会主动调 memory_recall）
    return out;
  }

  // ── Save LLM Config（兼容旧调用：保存即同步写入当前档案）──
  ipcMain.handle('llm:saveConfig', async function(event, cfg) {
    try {
      var c = loadConfig();
      var norm = normalizeProfiles(c.llm || {});
      var next = Object.assign({}, c.llm || {}, cfg || {});

      var act = norm.profiles.find(function(p) { return p.id === norm.activeProfile; });
      if (act) {
        if (cfg && cfg.endpoint !== undefined) act.endpoint = cfg.endpoint;
        if (cfg && cfg.apiKey !== undefined) act.apiKey = cfg.apiKey;
        if (cfg && cfg.model !== undefined) {
          act.model = cfg.model;
          if (!act.label || act.label === act.model) act.label = cfg.model;
        }
      } else if (next.model || next.endpoint) {
        var np = {
          id: slugId(next.model || 'default'), label: next.model || '当前模型',
          endpoint: next.endpoint || '', apiKey: next.apiKey || '', model: next.model || ''
        };
        norm.profiles.push(np);
        norm.activeProfile = np.id;
      }
      next.profiles = norm.profiles;
      next.activeProfile = norm.activeProfile;
      c.llm = next;
      saveConfig(c);
      return { success: true, activeProfile: norm.activeProfile, profiles: norm.profiles };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // ── 列出模型档案 ──
  ipcMain.handle('llm:listProfiles', async function() {
    try {
      var c = loadConfig();
      var norm = normalizeProfiles(c.llm || {});
      return {
        success: true,
        profiles: norm.profiles,
        activeProfile: norm.activeProfile,
        active: c.llm || null,
        templates: PROFILE_TEMPLATES
      };
    } catch (e) {
      return { success: false, error: e.message, profiles: [] };
    }
  });

  // ── 新增/更新模型档案 ──
  ipcMain.handle('llm:saveProfile', async function(event, p) {
    try {
      if (!p) return { success: false, error: '参数为空' };
      var c = loadConfig();
      var norm = normalizeProfiles(c.llm || {});

      // 判断是「更新已有档案」还是「新增」：
      // 更新时允许只传部分字段（例如只改 Key 或只改名），其余沿用原值
      var target = p.id ? norm.profiles.find(function(x) { return x.id === p.id; }) : null;
      if (!target && !p.model && !p.endpoint) {
        return { success: false, error: '新档案需要填写模型或 Endpoint' };
      }

      if (target) {
        if (p.label !== undefined) target.label = p.label || target.model;
        if (p.endpoint !== undefined) target.endpoint = p.endpoint;
        if (p.apiKey !== undefined) target.apiKey = p.apiKey;
        if (p.model !== undefined) target.model = p.model;
        if (p.contextWindow !== undefined) target.contextWindow = p.contextWindow || null;
        if (p.maxOutputTokens !== undefined) target.maxOutputTokens = p.maxOutputTokens || null;
        if (p.note !== undefined) target.note = p.note;
      } else {
        var baseId = slugId(p.id || p.label || p.model);
        var newId = baseId, n = 2;
        while (norm.profiles.some(function(x) { return x.id === newId; })) { newId = baseId + '-' + n; n++; }
        target = {
          id: newId,
          label: p.label || p.model,
          endpoint: p.endpoint || '',
          apiKey: p.apiKey || '',
          model: p.model || '',
          contextWindow: p.contextWindow || null,
          maxOutputTokens: p.maxOutputTokens || null,
          note: p.note || ''
        };
        norm.profiles.push(target);
        if (!norm.activeProfile) norm.activeProfile = target.id;
      }

      var next = Object.assign({}, c.llm || {}, { profiles: norm.profiles, activeProfile: norm.activeProfile });
      // 改的正是当前生效档案 → 立即生效
      if (target.id === norm.activeProfile) next = applyProfile(next, target);
      c.llm = next;
      saveConfig(c);
      return { success: true, profile: target, profiles: norm.profiles, activeProfile: norm.activeProfile };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // ── 切换模型档案 ──
  ipcMain.handle('llm:switchProfile', async function(event, id) {
    try {
      var c = loadConfig();
      var norm = normalizeProfiles(c.llm || {});
      var p = norm.profiles.find(function(x) { return x.id === id; });
      if (!p) return { success: false, error: '档案不存在: ' + id };
      var next = applyProfile(Object.assign({}, c.llm || {}), p);
      next.profiles = norm.profiles;
      next.activeProfile = p.id;
      c.llm = next;
      saveConfig(c);
      return { success: true, activeProfile: p.id, profile: p, config: { endpoint: p.endpoint, model: p.model } };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // ── 删除模型档案 ──
  ipcMain.handle('llm:deleteProfile', async function(event, id) {
    try {
      var c = loadConfig();
      var norm = normalizeProfiles(c.llm || {});
      if (norm.profiles.length <= 1) return { success: false, error: '至少保留一个模型档案' };
      var idx = norm.profiles.findIndex(function(x) { return x.id === id; });
      if (idx < 0) return { success: false, error: '档案不存在' };
      var wasActive = norm.profiles[idx].id === norm.activeProfile;
      norm.profiles.splice(idx, 1);
      var next = Object.assign({}, c.llm || {}, { profiles: norm.profiles });
      if (wasActive) {
        norm.activeProfile = norm.profiles[0].id;
        next = applyProfile(next, norm.profiles[0]);
      }
      next.activeProfile = norm.activeProfile;
      c.llm = next;
      saveConfig(c);
      return { success: true, profiles: norm.profiles, activeProfile: norm.activeProfile };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // ── Load LLM Config ──
  ipcMain.handle('llm:loadConfig', async function() {
    try {
      var c = loadConfig();
      var llm = c.llm || null;
      var norm = normalizeProfiles(llm || {});
      return {
        success: true,
        config: llm,
        profiles: norm.profiles,
        activeProfile: norm.activeProfile
      };
    } catch (e) {
      return { success: false, config: null, error: e.message };
    }
  });

  // ── IPC Echo (connectivity test) ──
  ipcMain.handle('llm:echo', async function(event, msg) {
    return { success: true, reply: '✅ IPC 链路正常。你发送了: ' + JSON.stringify(msg).substring(0, 200) };
  });

  // ── Test Connection ──
  ipcMain.handle('llm:testConnection', async function(event, params) {
    try {
      var ep = params.endpoint || 'https://api.deepseek.com/v1/chat/completions';
      var url = require('url').parse(ep);
      var httpMod = require(url.protocol === 'https:' ? 'https' : 'http');

      var result = await new Promise(function(resolve, reject) {
        var req = httpMod.request({
          hostname: url.hostname,
          port: url.port || (url.protocol === 'https:' ? 443 : 80),
          path: url.pathname,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + (params.apiKey || '')
          },
          timeout: 15000
        }, function(res) {
          var chunks = [];
          res.on('data', function(c) { chunks.push(c); });
          res.on('end', function() {
            // NAS-UTF8-001 修复：Buffer.concat 整体解码
            var body = Buffer.concat(chunks).toString('utf-8');
            resolve({ status: res.statusCode, body: body.substring(0, 300) });
          });
        });
        req.on('error', reject);
        req.on('timeout', function() { req.destroy(); reject(new Error('连接超时')); });
        req.write(JSON.stringify({
          model: params.model || 'deepseek-chat',
          messages: [{ role: 'user', content: 'Hello' }],
          max_tokens: 5
        }));
        req.end();
      });

      var success = result.status < 400;
      var msg = result.status < 400 ? '✅ 连接成功' : ('⚠️ 连接异常 (HTTP ' + result.status + ')');
      try {
        var bj = JSON.parse(result.body);
        if (bj.error) { success = false; msg = '⚠️ API 错误: ' + (bj.error.message || JSON.stringify(bj.error)); }
      } catch (_) {}

      return { success: success, status: result.status, message: msg, detail: result.body };
    } catch (err) {
      return { success: false, status: 0, message: '❌ 连接失败: ' + err.message };
    }
  });

  // ── LLM Chat（agentic tool-calling loop）──
  ipcMain.handle('llm:chat', async function(event, params) {
    try {
      var cfg = loadConfig().llm || {};
      var ep = params.endpoint || cfg.endpoint || 'https://api.deepseek.com/v1/chat/completions';
      var key = params.apiKey || cfg.apiKey || '';
      var mdl = params.model || cfg.model || 'deepseek-chat';
      var requestId = params.requestId || null;

      if (!key) return { success: false, error: '未配置 API Key' };

      var useTools = params.tools !== false && cfg.tools !== false;
      var maxRounds = params.maxRounds || cfg.maxRounds || 50;
      var messages = prepareMessages(params.messages, cfg);

      // 记忆被动注入（与工具共存，帮助模型定位话题）
      var recalled = 0;
      if (params.recall !== false && cfg.memoryRecall !== false) {
        try {
          var lastUser = '';
          for (var mi = messages.length - 1; mi >= 0; mi--) {
            if (messages[mi].role === 'user' && messages[mi].content) {
              lastUser = messages[mi].content.substring(0, 500);
              break;
            }
          }
          if (lastUser) {
            var memDir = path.join(app.getPath('userData'), '.anima');
            var memR = await memoryRetrieval.buildMemoryContext(lastUser, { dir: memDir, limit: 3 });
            if (memR.success && memR.text) {
              var ctxMsg = { role: 'system', content: memR.text };
              var insertAt = 0;
              var si2 = messages.findIndex(function(m) { return m.role === 'system'; });
              if (si2 >= 0) insertAt = si2 + 1;
              messages.splice(insertAt, 0, ctxMsg);
              recalled = memR.used;
            }
          }
        } catch (_) {}
      }

      // 能力声明（system 级提示，让模型知道它可以调用工具）
      var toolHint = useTools ? TOOL_HINT_TEXT : '';
      if (toolHint) {
        var sysIdx = messages.findIndex(function(m) { return m.role === 'system'; });
        if (sysIdx >= 0) messages[sysIdx] = { role: 'system', content: messages[sysIdx].content + toolHint };
        else messages.unshift({ role: 'system', content: toolHint });
      }

      // ── 输出纪律注入（config.llm.styleHint === false 可关闭）──
      if (cfg.styleHint !== false) injectSystem(messages, OUTPUT_STYLE_HINT);

      // ── 长对话自动压缩（滑动窗口 + 摘要）──
      // 触发：占用 ≥ compactTrigger（默认 70%）；目标：压到 compactTarget（默认 45%）
      // 原则：原文全文落盘存档，上下文只留摘要；同段历史只摘要一次（prefixHash 缓存）
      var ctxWindow = resolveContextWindow(mdl, cfg);
      var compactInfo = null;
      var conversationIdForCompact = params.conversationId ? String(params.conversationId) : null;
      try {
        var prePct = ctxWindow > 0 ? calibratedEstimate(estimateMessagesTokens(messages), mdl) / ctxWindow : 0;
        var triggerAt = (typeof cfg.compactTrigger === 'number' && cfg.compactTrigger > 0) ? cfg.compactTrigger : 0.70;
        if (cfg.compactEnabled !== false && prePct >= triggerAt) {
          var cp = await compaction.compact({
            messages: messages,
            contextWindow: ctxWindow,
            estimateTokens: estimateTokens,
            estimateMessagesTokens: estimateMessagesTokens,
            convId: conversationIdForCompact,
            cacheDir: path.join(APP_DATA, 'compact_cache'),
            archiveDir: path.join(APP_DATA, 'conversations_compact'),
            triggerRatio: triggerAt,
            targetRatio: (typeof cfg.compactTarget === 'number' && cfg.compactTarget > 0) ? cfg.compactTarget : 0.45,
            keepTurns: cfg.compactKeepTurns || 6,
            llmCall: function(o2) {
              return llmCall({
                endpoint: ep, apiKey: key, model: mdl,
                messages: o2.messages,
                maxTokens: o2.maxTokens || 1200,
                temperature: o2.temperature !== undefined ? o2.temperature : 0.2,
                raw: false,
                requestId: null
              });
            }
          });
          if (cp && cp.compacted) {
            messages = cp.messages;
            compactInfo = {
              removedCount: cp.removedCount,
              keptCount: cp.keptCount,
              summary: cp.summary,
              summaryTokens: cp.summaryTokens,
              cacheHit: cp.cacheHit,
              archivePath: cp.archivePath,
              pctBefore: cp.pctBefore,
              pctAfter: cp.pctAfter,
              warning: cp.error || null
            };
          } else if (cp && cp.error) {
            compactInfo = { removedCount: 0, error: cp.error, pctBefore: cp.pctBefore };
          }
        }
      } catch (e) {
        compactInfo = { removedCount: 0, error: '压缩模块异常: ' + e.message };
      }

      // ── 上下文预算：压缩后再算占用，超阈值就要求模型收敛 ──
      var ctxEstimateRaw = estimateMessagesTokens(messages);
      var ctxEstimate = calibratedEstimate(ctxEstimateRaw, mdl);
      var ctxPctStart = ctxWindow > 0 ? (ctxEstimate / ctxWindow) : 0;
      var pressureHint = contextPressureHint(ctxPctStart);
      if (pressureHint) injectSystem(messages, pressureHint);

      // 每次调用累计真实用量，缺失时回落到校准估算
      var lastPromptTokens = 0, totalCompletionTokens = 0, usageFromApi = false;
      function ctxReport() {
        var inTok = usageFromApi && lastPromptTokens
          ? lastPromptTokens
          : calibratedEstimate(estimateMessagesTokens(messages), mdl);
        return {
          contextWindow: ctxWindow,
          contextTokens: inTok,
          contextPct: ctxWindow > 0 ? Math.min(1, inTok / ctxWindow) : 0,
          completionTokens: totalCompletionTokens,
          usageSource: (usageFromApi && lastPromptTokens) ? 'api' : 'estimate',
          calibration: ctxCalibration[mdl] || null
        };
      }

      // ── 中断续跑：注入上一轮工具轨迹，避免重复已完成步骤 ──
      var conversationId = params.conversationId ? String(params.conversationId) : null;
      var resumeTrace = params.resumeContext || null;
      if (!resumeTrace && conversationId && params.resume) {
        var cp = interruptStore.readCheckpoint(APP_DATA, conversationId);
        if (cp && cp.trace) resumeTrace = cp.trace;
      }
      if (resumeTrace) {
        var resumeMsg = {
          role: 'system',
          content: '【上一轮中断存档】以下是你上一轮已执行的工具调用与返回（按时间顺序，末尾为断点）。不要重复已完成的步骤，直接从断点继续未完成的部分：\n' + String(resumeTrace).substring(0, 8000)
        };
        var firstSys = messages.findIndex(function(m) { return m.role === 'system'; });
        if (firstSys >= 0) messages.splice(firstSys + 1, 0, resumeMsg);
        else messages.unshift(resumeMsg);
      }

      var toolCallsUsed = 0;
      var round = 0;
      var softWarned = false;

      while (round < maxRounds) {
        // 用户点击「暂停」时立即终止
        if (requestId && isAborted(requestId)) {
          delete activeRequests[requestId];
          return { success: false, error: '已停止', aborted: true, toolUse: toolCallsUsed, recalled: recalled };
        }
        round++;
        // 预算软着陆：提前告警，留出收敛成小结的轮次
        if (!softWarned && round >= maxRounds - 3) {
          softWarned = true;
          messages.push({ role: 'system', content: '【轮次预算告警】最多还剩 ' + (maxRounds - round + 1) + ' 轮。立即收敛：停止开新实验，只做必要收尾验证，然后给出“已完成/关键证据/未完成/下一步”的小结。' });
        }
        var resp = await llmCall({
          endpoint: ep, apiKey: key, model: mdl,
          messages: messages,
          maxTokens: params.maxTokens || cfg.maxOutputTokens || OUTPUT_TOKEN_DEFAULT,
          temperature: params.temperature !== undefined ? params.temperature : 0.7,
          tools: useTools ? TOOLS_SCHEMA : undefined,
          raw: true,
          requestId: requestId
        });

        if (requestId && isAborted(requestId)) {
          delete activeRequests[requestId];
          return { success: false, error: '已停止', aborted: true, toolUse: toolCallsUsed, recalled: recalled };
        }

        if (!resp.success) {
          if (resp.error === '请求超时') painOnLLMTimeout(mdl);
          return { success: false, error: resp.error, toolUse: toolCallsUsed };
        }

        var choice = resp.raw.choices && resp.raw.choices[0];
        if (!choice) return { success: false, error: '模型无返回', toolUse: toolCallsUsed };

        // 真实用量采集 + 估算系数校准
        try {
          var u = resp.raw.usage;
          if (u) {
            if (u.prompt_tokens) { lastPromptTokens = u.prompt_tokens; usageFromApi = true; }
            if (u.completion_tokens) totalCompletionTokens += u.completion_tokens;
            var estForCal = estimateMessagesTokens(messages);
            calibrate(mdl, estForCal, u.prompt_tokens || 0);
          }
        } catch (_) {}

        var msgObj = choice.message || {};
        var content = msgObj.content || '';
        var toolCalls = msgObj.tool_calls || [];

        if (!toolCalls.length) {
          // 最终回复：清掉该会话的中断续跑存档
          if (conversationId) { try { interruptStore.clearCheckpoint(APP_DATA, conversationId); } catch (_) {} }
          var finalCtx = ctxReport();
          // 本轮回复将进入下一轮输入，按「下一轮开口占用」回报
          var nextTok = (finalCtx.contextTokens || 0) + estimateTokens(content);
          return {
            success: true,
            reply: content.trim(),
            toolUse: toolCallsUsed,
            recalled: recalled,
            contextWindow: finalCtx.contextWindow,
            contextTokens: nextTok,
            contextPct: finalCtx.contextWindow > 0 ? Math.min(1, nextTok / finalCtx.contextWindow) : 0,
            completionTokens: finalCtx.completionTokens,
            usageSource: finalCtx.usageSource,
            calibration: finalCtx.calibration,
            compacted: compactInfo
          };
        }

        // 有工具调用：追加 assistant 消息 + 执行工具
        toolCallsUsed += toolCalls.length;
        messages.push({ role: 'assistant', content: content || null, tool_calls: toolCalls });

        for (var tc = 0; tc < toolCalls.length; tc++) {
          // 执行工具前再检查一次是否被暂停
          if (requestId && isAborted(requestId)) {
            delete activeRequests[requestId];
            return { success: false, error: '已停止', aborted: true, toolUse: toolCallsUsed, recalled: recalled };
          }
          var call = toolCalls[tc];
          var fnName = call.function && call.function.name;
          var fnArgs = {};
          try { fnArgs = JSON.parse(call.function.arguments || '{}'); } catch (_) {}
          var result = await executeTool(fnName, fnArgs);
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: String(result).substring(0, 8000)
          });
        }
      }

      // 预算用尽：强制一次「无工具小结」，让中断也有可续的结论
      var summary = '';
      if (!(requestId && isAborted(requestId))) {
        try {
          var sumResp = await llmCall({
            endpoint: ep,
            apiKey: key,
            model: mdl,
            messages: messages.concat([{ role: 'user', content: '工具轮次预算已用尽。不要再调用工具。请直接基于现有证据给出最终小结：1) 已完成 2) 关键证据 3) 未完成/风险 4) 下一步。' }]),
            maxTokens: params.maxTokens || cfg.maxOutputTokens || OUTPUT_TOKEN_DEFAULT,
            temperature: 0.3,
            raw: true,
            requestId: requestId
          });
          if (sumResp.success && sumResp.raw && sumResp.raw.choices && sumResp.raw.choices[0]) {
            summary = String(sumResp.raw.choices[0].message.content || '').trim();
          }
        } catch (_) {}
      }

      // 超过轮次上限：不是成功，是可续跑的中断
      var trace = '';
      try {
        var legTrace = interruptStore.summarizeToolTrace(messages, 5000);
        var priorTrace = resumeTrace ? (String(resumeTrace).slice(-2500) + '\n--- 本轮续跑新增 ---\n') : '';
        var bodyTrace = priorTrace + legTrace;
        if (bodyTrace.length > 6000) bodyTrace = bodyTrace.slice(-6000);
        trace = summary ? ('【上一轮小结】\n' + summary.substring(0, 1500) + '\n【工具轨迹】\n' + bodyTrace) : bodyTrace;
        if (trace.length > 8000) trace = trace.slice(0, 8000);
      } catch (_) {}
      var lastTools = [];
      try { lastTools = interruptStore.lastToolNames(messages); } catch (_) {}
      var interruptRecord = { ts: new Date().toISOString(), conversationId: conversationId, rounds: round, toolUse: toolCallsUsed, lastTools: lastTools, model: mdl, summary: summary.substring(0, 2000), status: 'incomplete' };
      if (conversationId) {
        try { interruptStore.writeCheckpoint(APP_DATA, conversationId, Object.assign({ trace: trace }, interruptRecord)); } catch (_) {}
      }
      try { interruptStore.appendInterrupt(APP_DATA, interruptRecord); } catch (_) {}
      try { require('../modules/soma_integration').painEmit('P2', 'llm.toolRounds', '工具轮次达上限（' + maxRounds + ' 轮），任务中断待续跑', { conversationId: conversationId, toolUse: toolCallsUsed }); } catch (_) {}
      return {
        success: false,
        interrupted: true,
        error: '工具调用轮次过多已终止（' + maxRounds + ' 轮）',
        reply: (summary ? summary + '\n\n' : '') + '工具调用轮次过多已终止（' + maxRounds + ' 轮）— 进度已存档，可自动续跑；若自动续跑未完成，回复“继续”即可接着做。',
        toolUse: toolCallsUsed,
        rounds: round,
        trace: trace,
        summary: summary
      };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ── 上下文计量（前端实时刷新用，不触发 LLM 调用）──
  ipcMain.handle('llm:contextStats', async function(event, params) {
    try {
      var cfg = loadConfig();
      var llmCfg = cfg.llm || {};
      var p = params || {};
      var model = p.model || llmCfg.model || 'deepseek-chat';
      var win = resolveContextWindow(model, llmCfg);

      // 系统侧固定开销：人格 + 工具能力声明 + 输出纪律
      var sysTokens = 0;
      try {
        var soulFile = path.join(PERSONA_DIR, '.soul.txt');
        if (fs.existsSync(soulFile)) sysTokens += estimateTokens(fs.readFileSync(soulFile, 'utf-8'));
      } catch (_) {}
      if (p.tools !== false && (p.tools === true || llmCfg.tools !== false)) sysTokens += estimateTokens(TOOL_HINT_TEXT);
      if (llmCfg.styleHint !== false) sysTokens += estimateTokens(OUTPUT_STYLE_HINT);

      var bodyTokens = 0;
      var arr = p.messages || [];
      for (var i = 0; i < arr.length; i++) {
        if (arr[i] && arr[i].content && arr[i].content !== '...') {
          bodyTokens += estimateTokens(arr[i].content) + 4;
        }
      }
      var total = calibratedEstimate(sysTokens + bodyTokens, model);
      return {
        success: true,
        model: model,
        contextWindow: win,
        maxOutputTokens: MAX_OUTPUT_TOKENS[String(model).toLowerCase()] || null,
        systemTokens: sysTokens,
        messagesTokens: bodyTokens,
        contextTokens: total,
        contextPct: win > 0 ? Math.min(1, total / win) : 0,
        calibration: ctxCalibration[model] || null
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // ── LLM Chat Abort（暂停按钮）──
  ipcMain.handle('llm:chatAbort', async function(event, requestId) {
    var aborted = abortRequest(requestId);
    return { success: true, aborted: aborted };
  });

  // ── Soul Reflection ──
  ipcMain.handle('llm:reflect', async function(event, params) {
    var cfg = loadConfig().llm || {};
    return await llmCall({
      endpoint: params.endpoint || cfg.endpoint,
      apiKey: params.apiKey || cfg.apiKey,
      model: params.model || cfg.model,
      messages: params.messages,
      maxTokens: 2048,
      temperature: 0.5
    });
  });

  // Export llmCall for other modules
  return { llmCall: llmCall, loadConfig: loadConfig, executeTool: executeTool, TOOLS_SCHEMA: TOOLS_SCHEMA };
}

module.exports = { init };

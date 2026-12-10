/**
 * Tools IPC Module — Skills, Code Playground, File Manager, Document Factory
 * Security: sandboxed JS execution, shell command validation
 */

const path = require('path');
const fs = require('fs');
const { execSync, exec } = require('child_process');
const security = require('./security');
const { dialog, clipboard, shell: electronShell, BrowserWindow } = require('electron');

// ════════════════════════════════════════
// 模块级工具函数（供 IPC 与 LLM 工具调用复用）
// ════════════════════════════════════════

function executeCode(code) {
  try {
    var vm = require('vm');
    var output = [];
    var sandbox = {
      console: {
        log: function() { output.push({ type: 'log', text: Array.prototype.join.call(arguments, ' ') }); },
        error: function() { output.push({ type: 'error', text: Array.prototype.join.call(arguments, ' ') }); },
        warn: function() { output.push({ type: 'warn', text: Array.prototype.join.call(arguments, ' ') }); }
      },
      // Block dangerous globals
      require: undefined,
      process: undefined,
      global: undefined,
      setTimeout: function() {},
      setInterval: function() {},
      setImmediate: function() {},
      Buffer: Buffer,
      JSON: JSON, Math: Math, Date: Date, RegExp: RegExp,
      String: String, Number: Number, Boolean: Boolean,
      Array: Array, Object: Object, Map: Map, Set: Set, Promise: Promise,
      Error: Error, TypeError: TypeError, RangeError: RangeError,
      parseInt: parseInt, parseFloat: parseFloat,
      isNaN: isNaN, isFinite: isFinite,
      encodeURI: encodeURI, decodeURI: decodeURI,
      result: undefined
    };
    var ctx = vm.createContext(sandbox);
    new vm.Script('result = (() => {\n' + code + '\n})()').runInContext(ctx, { timeout: 5000 });
    if (sandbox.result !== undefined) output.push({ type: 'result', text: String(sandbox.result) });
    if (output.length === 0) output.push({ type: 'info', text: '代码执行完成（无输出）' });
    return { success: true, output: output };
  } catch (err) {
    return { success: true, output: [{ type: 'error', text: err.message }], hadError: true };
  }
}

function clampShellTimeout(v, def) {
  var n = Number(v);
  if (!isFinite(n) || n <= 0) n = def;
  return Math.max(1000, Math.min(n, 180000));
}

function executeShell(command, timeoutMs) {
  var validation = security.validateShellCommand(command);
  if (!validation.valid) {
    return { success: true, output: '⛔ ' + validation.reason, hadError: true };
  }
  try {
    var output = execSync(command, {
      encoding: 'utf-8',
      timeout: clampShellTimeout(timeoutMs, 15000),
      windowsHide: true
    });
    return { success: true, output: output };
  } catch (err) {
    return { success: true, output: err.stderr || err.message, hadError: true };
  }
}

// 异步版：长命令不阻塞 Electron 主进程，供 LLM 工具调用使用
function executeShellAsync(command, timeoutMs) {
  return new Promise(function(resolve) {
    var validation = security.validateShellCommand(command);
    if (!validation.valid) {
      resolve({ success: true, output: '⛔ ' + validation.reason, hadError: true, elapsedMs: 0 });
      return;
    }
    var started = Date.now();
    exec(command, {
      encoding: 'utf-8',
      timeout: clampShellTimeout(timeoutMs, 60000),
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    }, function(err, stdout, stderr) {
      var out = (stdout || '') + (stderr ? (stdout ? '\n' : '') + stderr : '');
      if (err && !out) out = err.message;
      if (err && err.killed) out += '\n⏱ 命令超时被终止';
      resolve({ success: true, output: out, hadError: !!err, elapsedMs: Date.now() - started });
    });
  });
}

// ── 通用 HTTP GET 文本（跟随重定向）──
function httpGetText(url, timeoutMs, hop) {
  hop = hop || 0;
  return new Promise(function(resolve, reject) {
    if (hop > 4) { reject(new Error('重定向次数过多')); return; }
    var httpMod = url.indexOf('https://') === 0 ? require('https') : require('http');
    var u = new URL(url);
    var req = httpMod.get({
      hostname: u.hostname,
      port: u.port || (url.indexOf('https://') === 0 ? 443 : 80),
      path: u.pathname + u.search,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
      },
      timeout: timeoutMs || 10000
    }, function(res) {
      if ([301, 302, 307, 308].indexOf(res.statusCode) >= 0 && res.headers.location) {
        res.resume();
        var loc = res.headers.location;
        var next = loc.indexOf('http') === 0 ? loc : new URL(loc, url).toString();
        httpGetText(next, timeoutMs, hop + 1).then(resolve, reject);
        return;
      }
      var chunks = [];
      var total = 0;
      res.on('data', function(c) { chunks.push(c); total += c.length; if (total > 2000000) { req.destroy(); reject(new Error('响应过大')); } });
      res.on('end', function() { resolve(Buffer.concat(chunks).toString('utf-8')); });
    });
    req.on('error', reject);
    req.on('timeout', function() { req.destroy(); reject(new Error('超时')); });
  });
}

// ── Bing 结果解析 ──
function parseBingResults(html) {
  var results = [];
  var blocks = html.split(/<li class="b_algo"/).slice(1);
  for (var i = 0; i < blocks.length && i < 8; i++) {
    try {
      var titleM = blocks[i].match(/<h2[^>]*><a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a><\/h2>/);
      if (!titleM) continue;
      var url = titleM[1];
      var title = titleM[2].replace(/<[^>]+>/g, '').trim();
      var snipM = blocks[i].match(/<p[^>]*>([\s\S]*?)<\/p>/);
      var snippet = snipM ? snipM[1].replace(/<[^>]+>/g, '').trim() : '';
      if (title) results.push({ title: title, url: url, snippet: snippet });
    } catch (_) {}
  }
  return results;
}

// ── Google 结果解析 ──
function parseGoogleResults(html) {
  var results = [];
  var blocks = html.split(/<div class="g"|<div class="Gx5Zad"/).slice(1);
  for (var i = 0; i < blocks.length && i < 8; i++) {
    try {
      var urlM = blocks[i].match(/href="(https?:\/\/[^"]+)"/);
      var titleM = blocks[i].match(/<h3[^>]*>([\s\S]*?)<\/h3>/);
      if (!urlM || !titleM) continue;
      var url = urlM[1];
      if (url.indexOf('google.') >= 0 && url.indexOf('url?q=') < 0) continue;
      var title = titleM[1].replace(/<[^>]+>/g, '').trim();
      var text = blocks[i].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      var snippet = text.substring(0, 150).trim();
      results.push({ title: title, url: url, snippet: snippet });
    } catch (_) {}
  }
  return results;
}

async function webSearch(query) {
  try {
    var q = encodeURIComponent(query || '');
    // Strategy 1: cn.bing.com（实测可用，无需重定向）
    try {
      var html = await httpGetText('https://cn.bing.com/search?q=' + q, 12000);
      var results = parseBingResults(html);
      if (results.length) return { success: true, results: results, engine: 'bing' };
    } catch (_) {}
    // Strategy 2: www.bing.com（跟随重定向）
    try {
      var html2 = await httpGetText('https://www.bing.com/search?q=' + q + '&setlang=zh-hans&mkt=zh-CN', 12000);
      var results2 = parseBingResults(html2);
      if (results2.length) return { success: true, results: results2, engine: 'bing' };
    } catch (_) {}
    // Strategy 3: Google
    try {
      var gHtml = await httpGetText('https://www.google.com/search?q=' + q, 12000);
      var gResults = parseGoogleResults(gHtml);
      if (gResults.length) return { success: true, results: gResults, engine: 'google' };
    } catch (_) {}
    return { success: false, error: '所有搜索引擎均不可用（可能无外网或触发反爬）' };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ── 通用 HTTP 请求（net:fetch）──
async function netFetch(params) {
  var url = params.url || '';
  if (!/^https?:\/\//.test(url)) return { success: false, error: '仅支持 http/https 协议' };
  try {
    var method = (params.method || 'GET').toUpperCase();
    var timeoutMs = params.timeout || 20000;
    var maxBytes = params.maxBytes || 3000000;
    var body = params.body;
    var headers = params.headers || {};

    var httpMod = url.indexOf('https://') === 0 ? require('https') : require('http');
    var u = new URL(url);

    var result = await new Promise(function(resolve, reject) {
      var chunks = [];
      var total = 0;
      var req = httpMod.request({
        hostname: u.hostname,
        port: u.port || (url.indexOf('https://') === 0 ? 443 : 80),
        path: u.pathname + u.search,
        method: method,
        headers: Object.assign({
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ANIMA-AGENT/4.0',
          'Accept': '*/*'
        }, headers),
        timeout: timeoutMs
      }, function(res) {
        res.on('data', function(c) {
          total += c.length;
          if (total > maxBytes) { req.destroy(); reject(new Error('响应超过大小限制 ' + maxBytes + ' 字节')); return; }
          chunks.push(c);
        });
        res.on('end', function() {
          var buf = Buffer.concat(chunks);
          resolve({ status: res.statusCode, headers: res.headers, buffer: buf });
        });
      });
      req.on('error', reject);
      req.on('timeout', function() { req.destroy(); reject(new Error('请求超时')); });
      if (body) {
        if (typeof body === 'string') req.write(body);
        else req.write(JSON.stringify(body));
      }
      req.end();
    });

    var out = {
      success: true,
      status: result.status,
      headers: result.headers
    };
    var responseType = params.responseType || 'text';
    if (responseType === 'json') {
      try { out.json = JSON.parse(result.buffer.toString('utf-8')); }
      catch (e) { out.error = 'JSON 解析失败: ' + e.message; out.text = result.buffer.toString('utf-8').substring(0, 2000); }
    } else if (responseType === 'base64') {
      out.base64 = result.buffer.toString('base64');
    } else {
      out.text = result.buffer.toString('utf-8').substring(0, maxBytes);
    }
    return out;
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function init(ipcMain, app, llmModule) {
  var CONFIG_FILE = path.join(app.getPath('userData'), '.anima', 'config.json');

  function loadConfig() {
    try { if (fs.existsSync(CONFIG_FILE)) return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')); }
    catch (e) {} return {};
  }

  // ════════════════════════════════════════
  // NETWORK ACCESS (net:fetch) — 通用 HTTP 工具
  // ════════════════════════════════════════
  ipcMain.handle('net:fetch', async function(event, params) {
    return await netFetch(params || {});
  });

  // 导出给 skills:execute 复用
  global.__stellarNetFetch = netFetch;

  // ════════════════════════════════════════
  // SKILLS
  // ════════════════════════════════════════
  var AVAILABLE_SKILLS = [
    { id: 'code_exec', name: '代码执行', desc: '运行 JavaScript 代码', icon: '💻' },
    { id: 'web_search', name: 'Web 搜索', desc: '搜索互联网信息', icon: '🔍' },
    { id: 'file_browse', name: '文件浏览', desc: '浏览和读取文件', icon: '📁' },
    { id: 'terminal', name: '终端命令', desc: '执行 Shell 命令', icon: '🖥️' },
    { id: 'clipboard', name: '剪贴板', desc: '读写系统剪贴板', icon: '📋' }
  ];

  ipcMain.handle('skills:list', async function() {
    var c = loadConfig();
    var enabled = c.skills || {};
    return {
      success: true,
      skills: AVAILABLE_SKILLS.map(function(s) {
        s.enabled = enabled[s.id] !== false;
        return s;
      })
    };
  });

  ipcMain.handle('skills:saveConfig', async function(event, cfg) {
    try {
      var c = loadConfig();
      c.skills = cfg;
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2), 'utf-8');
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // ── Skill Execution (with sandboxing) ──
  ipcMain.handle('skills:execute', async function(event, params) {
    try {
      switch (params.skillId) {
        case 'code_exec':
          return executeCode(params.params.code);
        case 'file_browse':
          return browseFiles(params.params.path, app);
        case 'clipboard':
          return handleClipboard(params.params);
        case 'web_search':
          return webSearch(params.params.query);
        case 'terminal':
          return executeShell(params.params.command);
        default:
          return { success: false, error: '未知技能: ' + params.skillId };
      }
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  function browseFiles(dirPath, appInstance) {
    var target = dirPath || appInstance.getPath('home');
    if (!fs.existsSync(target)) return { success: false, error: '目录不存在' };
    var items = fs.readdirSync(target, { withFileTypes: true }).map(function(d) {
      var item = { name: d.name, isDirectory: d.isDirectory(), isFile: d.isFile() };
      try {
        var stat = fs.statSync(path.join(target, d.name));
        item.size = stat.size;
        item.modified = stat.mtime.toISOString();
      } catch (_) {}
      return item;
    });
    return { success: true, path: target, items: items };
  }

  function handleClipboard(params) {
    if (params.action === 'read') return { success: true, text: clipboard.readText() };
    if (params.action === 'write') { clipboard.writeText(params.text); return { success: true }; }
    return { success: false, error: '未知操作' };
  }

  // ════════════════════════════════════════
  // CODE PLAYGROUND
  // ════════════════════════════════════════
  ipcMain.handle('code:runJs', async function(event, code) {
    return executeCode(code);
  });

  ipcMain.handle('code:runShell', async function(event, params) {
    var result = executeShell(params.command);
    return result;
  });

  // ════════════════════════════════════════
  // FILE MANAGER
  // ════════════════════════════════════════
  ipcMain.handle('file:listDir', async function(event, dirPath) {
    try {
      var target = dirPath || app.getPath('home');
      if (!fs.existsSync(target)) return { success: false, error: '目录不存在' };
      var items = fs.readdirSync(target, { withFileTypes: true }).map(function(d) {
        var item = { name: d.name, isDirectory: d.isDirectory(), isFile: d.isFile() };
        try {
          var stat = fs.statSync(path.join(target, d.name));
          item.size = stat.size;
          item.modified = stat.mtime.toISOString();
        } catch (_) {}
        return item;
      });
      return { success: true, path: target, items: items };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('file:read', async function(event, filePath) {
    try {
      if (!fs.existsSync(filePath)) return { success: false, error: '文件不存在' };
      var content = fs.readFileSync(filePath, 'utf-8');
      return { success: true, content: content, size: content.length };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('file:write', async function(event, params) {
    try {
      fs.writeFileSync(params.filePath, params.content, 'utf-8');
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('file:readBinary', async function(event, filePath) {
    try {
      if (!fs.existsSync(filePath)) return { success: false, error: '文件不存在' };
      var buf = fs.readFileSync(filePath);
      return { success: true, base64: buf.toString('base64'), size: buf.length };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('file:writeBinary', async function(event, params) {
    try {
      fs.writeFileSync(params.filePath, Buffer.from(params.base64, 'base64'));
      return { success: true, size: Buffer.from(params.base64, 'base64').length };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('file:info', async function(event, filePath) {
    try {
      if (!fs.existsSync(filePath)) return { success: false, error: '不存在' };
      var stat = fs.statSync(filePath);
      return {
        success: true,
        name: path.basename(filePath),
        size: stat.size,
        modified: stat.mtime.toISOString(),
        created: stat.birthtime.toISOString(),
        isDirectory: stat.isDirectory(),
        isFile: stat.isFile()
      };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('file:selectDir', async function() {
    var win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    var result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    if (result.canceled) return { success: false, canceled: true };
    return { success: true, path: result.filePaths[0] };
  });

  ipcMain.handle('file:selectFile', async function() {
    var win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    var result = await dialog.showOpenDialog(win, { properties: ['openFile'] });
    if (result.canceled) return { success: false, canceled: true };
    return { success: true, path: result.filePaths[0] };
  });

  ipcMain.handle('file:saveDialog', async function(event, defaultName) {
    var win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    var result = await dialog.showSaveDialog(win, { defaultPath: defaultName || 'download.bin' });
    if (result.canceled || !result.filePath) return { success: false, canceled: true };
    return { success: true, path: result.filePath };
  });

  // ════════════════════════════════════════
  // DOCUMENT FACTORY
  // ════════════════════════════════════════
  ipcMain.handle('doc:generate', async function(event, params) {
    try {
      var templates = {
        bp: '你是一位专业的商业计划书撰写专家。根据以下信息生成融资商业计划书核心内容摘要。\n\n项目名称：{name}\n简介：{desc}\n融资金额：{amount}\n阶段：{stage}\n团队：{team}\n\n输出结构化摘要：1.项目概述 2.市场分析 3.产品与竞争优势 4.商业模式 5.团队介绍 6.融资需求与用途。Markdown格式。',
        pitch: '你是一位路演演讲撰稿人。撰写3分钟路演演讲稿。\n\n项目名称：{name}\n核心亮点：{highlight}\n\n要求：简洁有力、突出差异化、结尾有行动号召。',
        intro: '你是一位企业品牌文案。撰写400字企业介绍。\n\n名称：{name}\n业务：{biz}\n成立：{founded}\n团队：{team}\n技术：{tech}',
        proposal: '你是一位项目提案专家。撰写提案框架。\n\n名称：{name}\n背景：{bg}\n目标：{goal}\n计划：{plan}\n\n含：1.概述 2.背景与必要性 3.目标与范围 4.实施方案 5.资源需求 6.预期成果。Markdown格式。',
        report: '你是一位技术报告专家。撰写分析报告。\n\n主题：{topic}\n维度：{dims}\n来源：{source}\n\n含：1.概述 2.现状分析 3.关键技术 4.对比评估 5.建议。Markdown格式。'
      };

      var tpl = templates[params.template] || templates.intro;
      var prompt = tpl;
      for (var k in params.params) {
        if (params.params.hasOwnProperty(k)) {
          prompt = prompt.replace(new RegExp('\\{' + k + '\\}', 'g'), params.params[k] || '');
        }
      }

      var cfg = params.llmConfig || loadConfig().llm || {};
      if (!cfg.apiKey) return { success: false, error: '请先配置 LLM' };

      return await llmModule.llmCall({
        endpoint: cfg.endpoint,
        apiKey: cfg.apiKey,
        model: cfg.model || 'deepseek-chat',
        messages: [{ role: 'user', content: prompt }],
        maxTokens: 8192,
        temperature: 0.7
      });
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
}

module.exports = { init, executeCode, executeShell, executeShellAsync, webSearch, netFetch, httpGetText };

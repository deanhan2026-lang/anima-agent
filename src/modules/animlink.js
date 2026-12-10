/**
 * AnimaLink 网络接入模块 (M2)
 * 
 * 桌面启动时自动注册到 AnimaLink，提供节点列表、信任分、令牌历史等 API。
 * AnimaLink 地址：http://127.0.0.1:5053（可用 ANIMA_ANIMLINK_BASE 覆盖）
 * NAS 直写：发生故障时直接写 NAS WebDAV（mesh/registry.json）
 *
 * ANIMA AGENT 4.0：SMB 兜底层不再内置主机名与账号口令，
 * 全部由 config.json 的 nasSmb / 环境变量提供；未配置时直接跳过该层。
 */

const http = require('http');
const nasWebdav = require('./nas_webdav');

const ANIMALINK_BASE = process.env.ANIMA_ANIMLINK_BASE || 'http://127.0.0.1:5053';

/**
 * SMB 兜底所需的挂载参数（全部来自配置/环境变量，底座不保存任何口令）
 * @returns {{unc:string,user:string,pass:string}|null}
 */
function smbMountInfo() {
  var unc = process.env.ANIMA_SMB_UNC || '';
  var user = process.env.ANIMA_SMB_USER || '';
  var pass = process.env.ANIMA_SMB_PASS || '';
  if (!unc || !pass) {
    try {
      var c = nasWebdav.getConfig ? nasWebdav.getConfig() : {};
      var s = (c && c.nasSmb) || {};
      unc = unc || s.unc || '';
      user = user || s.username || s.user || '';
      pass = pass || s.password || s.pass || '';
    } catch (_) {}
  }
  if (!unc || !pass) return null;   // 未配置 → 不尝试 SMB，绝不回落到硬编码口令
  return { unc: unc, user: user || 'guest', pass: pass };
}

/**
 * 尝试建立 SMB 会话并返回目标文件的 UNC 路径
 * @param {string} relPath - 相对共享根的路径，如 qclaw/mesh/registry.json
 * @returns {string|null} 可读 UNC 路径；未配置时为 null
 */
function smbResolve(relPath) {
  var info = smbMountInfo();
  if (!info) return null;
  try {
    require('child_process').execSync(
      'net use "' + info.unc + '" /user:' + info.user + ' "' + info.pass + '" 2>nul',
      { timeout: 5000, windowsHide: true, encoding: 'utf-8' }
    );
  } catch (_) {}
  return info.unc.replace(/\\+$/, '') + '\\' + String(relPath).replace(/\//g, '\\');
}

/**
 * 调用 AnimaLink API
 * @param {string} method - GET / POST
 * @param {string} endpoint - API 端点（如 /animlink/api/nodes）
 * @param {object} body - POST 请求体
 * @returns {Promise<object>}
 */
function animlinkRequest(method, endpoint, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(ANIMALINK_BASE + endpoint);

    const options = {
      hostname: url.hostname,
      port: url.port || 5053,
      path: url.pathname + url.search,
      method,
      headers: {
        'Content-Type': 'application/json'
      },
      timeout: 5000
    };

    const req = http.request(options, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
          resolve({ status: res.statusCode, data });
        } catch (e) {
          resolve({ status: res.statusCode, data: Buffer.concat(chunks).toString('utf-8') });
        }
      });
    });

    req.on('error', (e) => reject(e));
    req.on('timeout', () => { req.destroy(); reject(new Error('AnimaLink 请求超时')); });

    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

/**
 * 获取节点列表（WebDAV → SMB → Flask 三层回退）
 */
async function animlinkGetNodes() {
  function parseRegistry(content) {
    var r = JSON.parse(content);
    return Object.values(r.nodes || {});
  }

  // Layer 1: NAS WebDAV（主路径）
  try {
    var r1 = await nasWebdav.nasReadFile('mesh/registry.json');
    if (r1.success && r1.content) return { success: true, nodes: parseRegistry(r1.content), via: 'webdav' };
  } catch (_) {}

  // Layer 2: SMB 本地文件系统（仅在已配置 SMB 凭据时启用）
  try {
    var fs = require('fs');
    var smb = smbResolve('qclaw/mesh/registry.json');
    if (smb && fs.existsSync(smb)) return { success: true, nodes: parseRegistry(fs.readFileSync(smb,'utf-8')), via: 'smb' };
  } catch (_) {}

  // Layer 3: Flask API（兜底）
  try {
    var r3 = await animlinkRequest('GET', '/animlink/api/nodes');
    if (r3.status === 200) return { success: true, nodes: r3.data.nodes || r3.data, via: 'flask' };
  } catch (_) {}

  return { success: false, error: '所有路径均不可达（WebDAV/SMB/Flask）' };
}

/**
 * 获取信任分（WebDAV → SMB → Flask 三层回退）
 */
async function animlinkGetTrust() {
  function parseTrust(content) {
    var data = JSON.parse(content);
    if (data.scores) return data.scores;
    if (data.nodes) {
      var t = {};
      Object.keys(data.nodes).forEach(function(k) { t[k] = data.nodes[k].trust_seed || data.nodes[k].trust || 0; });
      return t;
    }
    return {};
  }

  // Layer 1: WebDAV trust_scores
  try {
    var r1 = await nasWebdav.nasReadFile('tokens/trust_scores.json');
    if (r1.success && r1.content) return { success: true, trusts: parseTrust(r1.content), via: 'webdav' };
  } catch (_) {}

  // Layer 2: SMB（仅在已配置 SMB 凭据时启用）
  try {
    var fs = require('fs');
    var smb = smbResolve('qclaw/tokens/trust_scores.json');
    if (smb && fs.existsSync(smb)) return { success: true, trusts: parseTrust(fs.readFileSync(smb,'utf-8')), via: 'smb' };
  } catch (_) {}

  // Layer 3: Flask
  try {
    var r3 = await animlinkRequest('GET', '/animlink/api/trust');
    if (r3.status === 200) return { success: true, trusts: r3.data.scores || r3.data, via: 'flask' };
  } catch (_) {}

  return { success: false, error: '不可达' };
}

/**
 * 获取令牌历史（WebDAV → SMB → Flask 三层回退）
 */
async function animlinkGetTokens() {
  function parseTokens(content) {
    var data = JSON.parse(content);
    // 适配两种格式: {tokens:[...]} 或 {scores:{...}}
    if (data.tokens) return data.tokens;
    if (data.scores) {
      var tokens = [];
      Object.keys(data.scores).forEach(function(id) {
        var s = data.scores[id];
        tokens.push({
          id: id,
          action: s.role || 'trust_score',
          trust: s.score || s.trust || 0,
          description: (s.notes || '') + ' (via ' + (s.platform || '?') + ')',
          status: s.score > 0.5 ? 'delivered' : 'pending',
          updated: data.updated_at
        });
      });
      return tokens;
    }
    return [];
  }

  // Layer 1: NAS WebDAV
  try {
    var r1 = await nasWebdav.nasReadFile('tokens/trust_scores.json');
    if (r1.success && r1.content) return { success: true, tokens: parseTokens(r1.content), via: 'webdav' };
  } catch (_) {}

  // Layer 2: SMB（仅在已配置 SMB 凭据时启用）
  try {
    var fs = require('fs');
    var smb = smbResolve('qclaw/tokens/trust_scores.json');
    if (smb && fs.existsSync(smb)) return { success: true, tokens: parseTokens(fs.readFileSync(smb,'utf-8')), via: 'smb' };
  } catch (_) {}

  // Layer 3: Flask API
  try {
    var r3 = await animlinkRequest('GET', '/animlink/api/tokens');
    if (r3.status === 200) return { success: true, tokens: r3.data.tokens || r3.data, via: 'flask' };
  } catch (_) {}

  return { success: false, error: '所有路径均不可达' };
}

/**
 * 发送令牌
 * @param {object} params - { to, type, amount }
 * @returns {Promise<{success: boolean, error?: string}>}
 */
async function animlinkSendToken(params) {
  try {
    const result = await animlinkRequest('POST', '/animlink/api/tokens/send', params);
    if (result.status === 200 || result.status === 201) {
      return { success: true };
    }
    return { success: false, error: `HTTP ${result.status}` };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * 注册节点到 AnimaLink 网络（优先 NAS WebDAV 直写，回退 Flask）
 * @param {object} nodeInfo - { id, label, did, status }
 * @returns {Promise<{success: boolean, error?: string}>}
 */
async function animlinkRegisterNode(nodeInfo) {
  // ── 方法1：直接写入 NAS mesh registry（主路径，跨所有终端）──
  try {
    const regPath = 'mesh/registry.json';
    const readResult = await nasWebdav.nasReadFile(regPath);

    // ⚠️ 防覆盖保护：读取失败时绝不写入（否则会以空 nodes 覆盖 NAS 权威 registry）
    if (!readResult.success || !readResult.content) {
      console.log(`⚠️ [AnimaLink] registry 读取失败（${readResult.error || '空内容'}），跳过 NAS 写入，防止覆盖权威数据`);
      return { success: false, error: 'registry 读取失败，跳过写入（防覆盖）' };
    }

    let registry = { schema: 'mesh-registry-v2', updated_at: '', nodes: {} };
    try {
      const parsed = JSON.parse(readResult.content);
      if (!parsed.nodes || Object.keys(parsed.nodes).length === 0) {
        console.log('⚠️ [AnimaLink] registry 内容为空或 nodes 缺失，跳过写入（防覆盖）');
        return { success: false, error: 'registry nodes 为空，跳过写入（防覆盖）' };
      }
      registry.schema = parsed.schema || 'mesh-registry-v2';
      registry.nodes = parsed.nodes || {};
    } catch (_) {
      // 解析失败 → 不写入
      console.log('⚠️ [AnimaLink] registry JSON 解析失败，跳过写入（防覆盖）');
      return { success: false, error: 'registry 解析失败，跳过写入（防覆盖）' };
    }

    // 合并节点（相同 id 更新，不同 id 追加）
    registry.nodes[nodeInfo.id] = {
      ...(registry.nodes[nodeInfo.id] || {}),
      ...nodeInfo,
      last_seen: new Date().toISOString()
    };
    registry.updated_at = new Date().toISOString();

    const writeResult = await nasWebdav.nasWriteFile(regPath, JSON.stringify(registry, null, 2));
    if (writeResult.success) {
      console.log(`✅ [AnimaLink] 节点 ${nodeInfo.id} 已注册到 NAS mesh registry`);
      return { success: true, via: 'nas-webdav' };
    }
    console.log(`⚠️ [AnimaLink] NAS 写入失败: ${writeResult.error}，尝试 Flask`);
  } catch (err) {
    console.log(`⚠️ [AnimaLink] NAS 直写异常: ${err.message}，尝试 Flask`);
  }

  // ── 方法2：Flask AnimaLink API（备用路径）──
  try {
    const result = await animlinkRequest('POST', '/animlink/api/nodes/register', nodeInfo);
    if (result.status === 200 || result.status === 201) {
      return { success: true, via: 'flask-api' };
    }
    return { success: false, error: `HTTP ${result.status}` };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

module.exports = {
  animlinkGetNodes,
  animlinkGetTrust,
  animlinkGetTokens,
  animlinkSendToken,
  animlinkRegisterNode
};

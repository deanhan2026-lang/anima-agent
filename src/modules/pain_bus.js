/**
 * Pain Bus — 疼痛信号模块 (P0) + SOMA→LLM 唤醒桥 (TK-SOMA-WAKE-001 portable)
 *
 * 桌面端内置疼痛信号机制，定义 4 级疼痛。
 * 信号存储：本地 %APPDATA%/.anima/pain_signals/
 *
 * v2.1（2026-08-10, Iris）：防卡死加固
 * - 扫描上限 MAX_SCAN：只读取最近 N 个信号文件（按时间倒序），避免历史积压导致同步遍历卡死主进程
 * - 结果缓存 CACHE_TTL：listAll/listOpen/getStats 5 秒内复用，降低高频调用开销
 * - 实测背景：U 盘便携版曾积压 15654 个 open 信号，全量遍历耗时 ~39s
 *
 * v2.2（2026-08-13, Iris）：SOMA→LLM 唤醒桥移植（对齐本机 pain_bus.py TK-SOMA-WAKE-001）
 * - P0/P1 疼痛信号触发时主动唤醒 LLM（POST gateway hooks/wake，3s 超时静默）
 * - 防风暴：5 分钟冷却期内 P1 降级 next-heartbeat，P0 始终 now
 * - 唤醒目标可配置：config.json soma.wakeUrl / soma.wakeToken / 环境变量 SOMA_WAKE_URL / SOMA_HOOK_TOKEN
 * - 失败静默：唤醒失败不崩 pain_bus，写 pain_log.jsonl 审计
 */

const fs = require('fs');
const path = require('path');

// 疼痛等级
const PAIN_LEVELS = {
  P0: { label: '紧急', priority: 0, color: '#ef4444', wakeLlm: true },
  P1: { label: '重要', priority: 1, color: '#f59e0b', wakeLlm: true },
  P2: { label: '提醒', priority: 2, color: '#3b82f6', wakeLlm: false },
  P3: { label: '记录', priority: 3, color: '#6b7280', wakeLlm: false }
};

// ─── SOMA→LLM 唤醒桥默认配置（可被 config.json soma.* 或环境变量覆盖）───
const DEFAULT_WAKE_URL = 'http://127.0.0.1:58213/hooks/wake';
const DEFAULT_WAKE_TOKEN = process.env.SOMA_HOOK_TOKEN || 'soma-wake-20260812-9f4e2c7a';
const WAKE_COOLDOWN_MS = 5 * 60 * 1000; // 5 分钟防风暴
const WAKE_TIMEOUT_MS = 3000;           // 3 秒超时静默

class PainBus {
  constructor(animaDir) {
    this.signalsDir = path.join(animaDir, 'pain_signals');
    this._listeners = [];
    this.MAX_SCAN = 300;      // 最多扫描最近 300 个信号文件
    this.CACHE_TTL = 5000;    // 列表/统计缓存 5 秒
    this._cache = { all: null, allAt: 0, open: null, openAt: 0, stats: null, statsAt: 0 };
    // 唤醒桥配置（默认值；initSOMA 时用 config.json 覆盖）
    this._wake = {
      url: DEFAULT_WAKE_URL,
      token: DEFAULT_WAKE_TOKEN,
      enabled: true,
      stateFile: path.join(animaDir, 'pain_state.json'),
      logFile: path.join(animaDir, 'pain_log.jsonl')
    };
    this._ensureDir();
  }

  /**
   * 订阅疼痛信号（反射弧等订阅者）
   */
  onEmit(callback) {
    if (typeof callback === 'function') this._listeners.push(callback);
  }

  /**
   * 覆盖唤醒桥配置（由 soma_integration.initSOMA 从 config.json 注入）
   * @param {object} cfg - { url?, token?, enabled? }
   */
  setWakeConfig(cfg) {
    if (!cfg) return;
    if (typeof cfg.url === 'string' && cfg.url) this._wake.url = cfg.url;
    if (typeof cfg.token === 'string' && cfg.token) this._wake.token = cfg.token;
    if (typeof cfg.enabled === 'boolean') this._wake.enabled = cfg.enabled;
  }

  _ensureDir() {
    if (!fs.existsSync(this.signalsDir)) {
      fs.mkdirSync(this.signalsDir, { recursive: true });
    }
  }

  _signalPath(id) {
    return path.join(this.signalsDir, `${id}.json`);
  }

  /**
   * 扫描最近 MAX_SCAN 个信号文件路径（文件名按时间倒序）
   * 只 readdir + 排序（内存操作，快），避免全量 parse
   */
  _scanFiles() {
    try {
      return fs.readdirSync(this.signalsDir)
        .filter(f => f.startsWith('pain_') && f.endsWith('.json'))
        .sort()
        .reverse()
        .slice(0, this.MAX_SCAN);
    } catch (_) { return []; }
  }

  _readSignals(files) {
    const out = [];
    for (const f of files) {
      try {
        out.push(JSON.parse(fs.readFileSync(path.join(this.signalsDir, f), 'utf-8')));
      } catch (_) {}
    }
    return out;
  }

  // ─── SOMA→LLM 唤醒桥（TK-SOMA-WAKE-001 portable）────────────────────────

  _loadWakeState() {
    try {
      if (fs.existsSync(this._wake.stateFile)) {
        return JSON.parse(fs.readFileSync(this._wake.stateFile, 'utf-8'));
      }
    } catch (_) {}
    return {};
  }

  _saveWakeState(state) {
    try {
      fs.writeFileSync(this._wake.stateFile, JSON.stringify(state, null, 2), 'utf-8');
    } catch (_) {}
  }

  _appendWakeLog(entry) {
    try {
      fs.appendFileSync(this._wake.logFile, JSON.stringify(entry) + '\n', 'utf-8');
    } catch (_) {}
  }

  /**
   * 唤醒 LLM 主会话（POST gateway hooks/wake）
   * 零依赖（http/https 标准库），3 秒超时，异常静默不崩 pain_bus。
   * @returns {Promise<boolean>}
   */
  _wakeLlm(text, mode) {
    return new Promise((resolve) => {
      if (!this._wake.enabled) return resolve(false);
      let url;
      try { url = new URL(this._wake.url); } catch (_) { return resolve(false); }
      const httpMod = url.protocol === 'https:' ? require('https') : require('http');
      const body = JSON.stringify({ text: text, mode: mode || 'now' });
      const req = httpMod.request({
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname,
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + this._wake.token,
          'Content-Type': 'application/json'
        }
      }, (res) => {
        res.resume(); // drain
        const ok = res.statusCode >= 200 && res.statusCode < 300;
        if (!ok) {
          this._appendWakeLog({ event: 'wake_llm_error', status: res.statusCode, mode, timestamp: new Date().toISOString() });
        }
        resolve(ok);
      });
      req.on('error', (err) => {
        this._appendWakeLog({ event: 'wake_llm_error', error: err.message, mode, timestamp: new Date().toISOString() });
        resolve(false);
      });
      req.setTimeout(WAKE_TIMEOUT_MS, () => { req.destroy(new Error('timeout')); });
      req.write(body);
      req.end();
    });
  }

  /**
   * P0/P1 疼痛信号 → 主动唤醒 LLM（防风暴：5 分钟冷却，P1 降级 next-heartbeat）
   * 异步执行，不阻塞 emit 返回。
   */
  _maybeWakeLlm(signal) {
    const levelInfo = PAIN_LEVELS[signal.level];
    if (!levelInfo || !levelInfo.wakeLlm) return;

    const state = this._loadWakeState();
    let mode = 'now';
    if (signal.level === 'P1' && state.lastWakeTs) {
      try {
        const last = new Date(state.lastWakeTs).getTime();
        if (Date.now() - last < WAKE_COOLDOWN_MS) mode = 'next-heartbeat';
      } catch (_) {}
    }

    this._wakeLlm(signal.message || signal.source, mode).then((ok) => {
      state.lastWakeTs = new Date().toISOString();
      this._saveWakeState(state);
      this._appendWakeLog({
        event: 'wake_llm', ok, mode,
        painId: signal.id, level: signal.level, timestamp: new Date().toISOString()
      });
    });
  }

  /**
   * 触发疼痛信号
   * @param {string} level - P0/P1/P2/P3
   * @param {string} source - 触发源（如 nas_unreachable, llm_timeout）
   * @param {string} message - 描述
   * @param {object} meta - 附加数据
   * @returns {object} 信号对象
   */
  emit(level, source, message, meta = {}) {
    const id = `pain_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
    const signal = {
      id,
      level,
      source,
      message,
      meta,
      status: 'open',
      createdAt: new Date().toISOString(),
      resolvedAt: null
    };

    this._ensureDir();
    fs.writeFileSync(this._signalPath(id), JSON.stringify(signal, null, 2), 'utf-8');

    // 也存一份按来源索引的列表
    this._appendToSourceIndex(source, id);

    // 通知订阅者（反射弧自动反应）
    this._listeners.forEach(function(cb) {
      try { cb(signal); } catch (_) {}
    });

    // ★ SOMA→LLM 唤醒桥：P0/P1 主动唤醒大脑（不阻塞 emit）
    this._maybeWakeLlm(signal);

    // 新信号使缓存失效
    this._cache = { all: null, allAt: 0, open: null, openAt: 0, stats: null, statsAt: 0 };

    console.log(`[PainBus] ${level} 来自 ${source}: ${message}`);
    return signal;
  }

  _appendToSourceIndex(source, signalId) {
    const idxFile = path.join(this.signalsDir, '_by_source.json');
    let idx = {};
    try {
      if (fs.existsSync(idxFile)) {
        idx = JSON.parse(fs.readFileSync(idxFile, 'utf-8'));
      }
    } catch (_) { idx = {}; }
    if (!idx[source]) idx[source] = [];
    idx[source].push({ signalId, timestamp: new Date().toISOString() });
    // 控制索引大小：每个来源最多保留 200 条
    if (idx[source].length > 200) idx[source] = idx[source].slice(-200);
    fs.writeFileSync(idxFile, JSON.stringify(idx, null, 2), 'utf-8');
  }

  /**
   * 解决疼痛信号
   * @param {string} id - 信号 ID
   */
  resolve(id) {
    const sigPath = this._signalPath(id);
    if (!fs.existsSync(sigPath)) return { success: false, error: '信号不存在' };
    try {
      const signal = JSON.parse(fs.readFileSync(sigPath, 'utf-8'));
      signal.status = 'resolved';
      signal.resolvedAt = new Date().toISOString();
      fs.writeFileSync(sigPath, JSON.stringify(signal, null, 2), 'utf-8');
      this._cache = { all: null, allAt: 0, open: null, openAt: 0, stats: null, statsAt: 0 };
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  /**
   * 获取所有未解决的疼痛信号（限最近 MAX_SCAN 个，带缓存）
   * @param {string} level - 可选，按等级过滤
   * @returns {Array}
   */
  listOpen(level) {
    const now = Date.now();
    if (this._cache.open && now - this._cache.openAt < this.CACHE_TTL) {
      const cached = this._cache.open;
      return level ? cached.filter(s => s.level === level) : cached.slice();
    }
    const signals = this._readSignals(this._scanFiles())
      .filter(s => s.status === 'open')
      .sort((a, b) => {
        const pa = PAIN_LEVELS[a.level]?.priority ?? 99;
        const pb = PAIN_LEVELS[b.level]?.priority ?? 99;
        return pa - pb;
      });
    this._cache.open = signals;
    this._cache.openAt = now;
    return level ? signals.filter(s => s.level === level) : signals.slice();
  }

  /**
   * 获取所有信号（含已解决，限最近 MAX_SCAN 个，带缓存）
   */
  listAll() {
    const now = Date.now();
    if (this._cache.all && now - this._cache.allAt < this.CACHE_TTL) {
      return this._cache.all.slice();
    }
    const signals = this._readSignals(this._scanFiles())
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    this._cache.all = signals;
    this._cache.allAt = now;
    return signals.slice();
  }

  /**
   * 获取统计信息（基于最近 MAX_SCAN 个信号，带缓存）
   */
  getStats() {
    const now = Date.now();
    if (this._cache.stats && now - this._cache.statsAt < this.CACHE_TTL) {
      return this._cache.stats;
    }
    const all = this.listAll();
    const stats = {
      total: all.length,
      open: all.filter(s => s.status === 'open').length,
      byLevel: {
        P0: all.filter(s => s.level === 'P0' && s.status === 'open').length,
        P1: all.filter(s => s.level === 'P1' && s.status === 'open').length,
        P2: all.filter(s => s.level === 'P2' && s.status === 'open').length,
        P3: all.filter(s => s.level === 'P3' && s.status === 'open').length
      }
    };
    this._cache.stats = stats;
    this._cache.statsAt = now;
    return stats;
  }
}

module.exports = { PainBus, PAIN_LEVELS };

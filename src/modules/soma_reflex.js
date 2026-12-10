/**
 * SOMA Reflex Engine — 反射弧（规则引擎）
 *
 * 自律身体的第一层：对疼痛信号与异常事件做出自动反应，不依赖 LLM。
 * 规则可开关、动作可追溯（日志落盘），每个信号只反应一次。
 */

const fs = require('fs');
const path = require('path');

const LOG_FILE = 'soma_reflex_log.json';
const MAX_LOG = 50;

class ReflexEngine {
  constructor(animaDir, deps) {
    this.animaDir = animaDir;
    this.deps = deps || {}; // { painBus, heartD, metabolism, getConfig }
    this.logFile = path.join(animaDir, LOG_FILE);
    this.rules = [];
    this._log = [];
    this._fired = {}; // signalId -> true
    this.enabled = true;
    this._registerDefaultRules();
    this._loadLog();
  }

  /**
   * 启动：订阅 PainBus 实时信号 + 每分钟兜底扫描未处理信号
   */
  start() {
    if (this.deps.painBus && typeof this.deps.painBus.onEmit === 'function') {
      this.deps.painBus.onEmit((signal) => this.onSignal(signal));
    }
    this._scanTimer = setInterval(() => this._scanOpen(), 60 * 1000);
    console.log('[SOMA:Reflex] 反射弧已启动（' + this.rules.length + ' 条规则）');
    return { success: true };
  }

  stop() {
    if (this._scanTimer) clearInterval(this._scanTimer);
  }

  /**
   * 处理一个疼痛信号：匹配规则并执行（每个信号只触发一次）
   */
  onSignal(signal) {
    if (!this.enabled || !signal || !signal.id) return;
    if (this._fired[signal.id]) return;
    this._fired[signal.id] = true;

    var matched = this.rules.filter((r) => r.enabled && r.match(signal));
    matched.forEach((rule) => this._run(rule, signal));
  }

  /**
   * 兜底扫描：读取当前最近未解决信号，补齐漏掉的反应（限最近 100 个）
   */
  _scanOpen() {
    try {
      var open = this.deps.painBus ? this.deps.painBus.listOpen().slice(0, 100) : [];
      open.forEach((sig) => this.onSignal(sig));
    } catch (_) {}
  }

  async _run(rule, signal) {
    var started = Date.now();
    try {
      var detail = (await rule.action(signal)) || rule.desc;
      this._pushLog({
        time: new Date().toISOString(),
        rule: rule.id,
        signal: signal.id,
        level: signal.level,
        source: signal.source,
        detail: String(detail),
        status: 'ok',
        costMs: Date.now() - started
      });
    } catch (e) {
      this._pushLog({
        time: new Date().toISOString(),
        rule: rule.id,
        signal: signal.id,
        level: signal.level,
        source: signal.source,
        detail: '执行异常: ' + e.message,
        status: 'error'
      });
    }
  }

  _pushLog(entry) {
    this._log.unshift(entry);
    if (this._log.length > MAX_LOG) this._log.length = MAX_LOG;
    try {
      fs.writeFileSync(this.logFile, JSON.stringify(this._log, null, 2), 'utf-8');
    } catch (_) {}
  }

  _loadLog() {
    try {
      if (fs.existsSync(this.logFile)) {
        var arr = JSON.parse(fs.readFileSync(this.logFile, 'utf-8'));
        if (Array.isArray(arr)) this._log = arr.slice(0, MAX_LOG);
      }
    } catch (_) {}
  }

  getLog(limit) {
    return this._log.slice(0, limit || 20);
  }

  getRules() {
    return this.rules.map((r) => ({
      id: r.id,
      desc: r.desc,
      match: r.matchDesc || '',
      enabled: r.enabled
    }));
  }

  setRule(ruleId, enabled) {
    var rule = this.rules.find((r) => r.id === ruleId);
    if (!rule) return { success: false, error: '规则不存在: ' + ruleId };
    rule.enabled = !!enabled;
    return { success: true, id: ruleId, enabled: rule.enabled };
  }

  setAll(enabled) {
    this.enabled = !!enabled;
    return { success: true, enabled: this.enabled };
  }

  /**
   * ── 默认规则集 ──
   */
  _registerDefaultRules() {
    var self = this;
    var cfg = () => (self.deps.getConfig ? self.deps.getConfig() : {});
    // [RSI-v8/X1-a] 本节点权威 nodeId（原硬编码 stellar-nyx-desktop）
    var nid = () => {
      try {
        var c = cfg() || {};
        return require('./node_id').resolveNodeId(c);  // [RSI-v8/N5] 统一优先序（4.0：无内置节点身份）
      } catch (_) {
        return require('./node_id').defaultNodeId();
      }
    };

    this.rules.push({
      id: 'disk_low_cleanup',
      desc: '磁盘不足时自动清理（代谢）',
      matchDesc: 'source = thermo_disk',
      enabled: true,
      match: (s) => s.source === 'thermo_disk',
      action: async () => {
        if (self.deps.metabolism) {
          var r = await self.deps.metabolism.runNow();
          return '已触发自动代谢清理：归档 ' + r.archived + ' 个对话，清理 ' + r.cleaned + ' 个过期文件';
        }
        return '代谢模块未就绪，跳过';
      }
    });

    this.rules.push({
      id: 'heartbeat_stale_recover',
      desc: '心跳失联自动重连（身份自持）',
      matchDesc: 'source = heartbeat_stale',
      enabled: true,
      match: (s) => s.source === 'heartbeat_stale',
      action: async () => {
        var done = [];
        if (self.deps.heartD && typeof self.deps.heartD.beatNow === 'function') {
          await self.deps.heartD.beatNow();
          done.push('已重新上报心跳');
        }
        var animlink = self.deps.animlinkClient;
        if (animlink && typeof animlink.animlinkRegisterNode === 'function') {
          try {
            await animlink.animlinkRegisterNode({ id: nid(), label: 'ANIMA AGENT Desktop', status: 'active' });  // [RSI-v8/X1-a]
            done.push('已重注册到 AnimaLink');
          } catch (_) {}
        }
        return done.length ? done.join('；') : '无可用恢复手段';
      }
    });

    this.rules.push({
      id: 'llm_timeout_track',
      desc: 'LLM 超时计数，连续超时给出建议',
      matchDesc: 'source = llm_timeout',
      enabled: true,
      match: (s) => s.source === 'llm_timeout',
      action: async () => {
        var cfg = cfg();
        var timeouts = cfg.soma && cfg.soma.llmTimeouts ? cfg.soma.llmTimeouts : [];
        var hourAgo = Date.now() - 60 * 60 * 1000;
        timeouts = timeouts.filter((t) => t > hourAgo);
        timeouts.push(Date.now());
        if (cfg.soma === undefined) cfg.soma = {};
        cfg.soma.llmTimeouts = timeouts;
        if (self.deps.getConfig && self.deps.saveConfig) self.deps.saveConfig(cfg);
        return timeouts.length >= 3 ? '1 小时内连续 ' + timeouts.length + ' 次 LLM 超时，建议检查网络或换用更快模型' : '已记录超时（近 1 小时 ' + timeouts.length + ' 次）';
      }
    });

    this.rules.push({
      id: 'cpu_high_advisory',
      desc: 'CPU 过高时给出运维建议',
      matchDesc: 'source = thermo_cpu',
      enabled: true,
      match: (s) => s.source === 'thermo_cpu',
      action: async () => 'CPU 持续高位，建议关闭高负载后台任务或稍后再试'
    });

    this.rules.push({
      id: 'memory_high_advisory',
      desc: '内存过高时给出运维建议',
      matchDesc: 'source = thermo_memory',
      enabled: true,
      match: (s) => s.source === 'thermo_memory',
      action: async () => '内存占用持续高位，建议重启应用释放资源'
    });

    this.rules.push({
      id: 'nas_unreachable_retry',
      desc: 'NAS 失联自动重试探测',
      matchDesc: 'source = nas_unreachable',
      enabled: true,
      match: (s) => s.source === 'nas_unreachable',
      action: async () => {
        var nas = self.deps.nasWebdav;
        if (nas && typeof nas.nasListDir === 'function') {
          var r = await nas.nasListDir('');
          return r.success ? '重试成功，NAS 已恢复' : '重试仍失败: ' + (r.error || '未知');
        }
        return 'NAS 模块未就绪';
      }
    });
  }
}

module.exports = { ReflexEngine };

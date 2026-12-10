/**
 * SOMA Metabolism — 代谢层
 *
 * 定时维护身体：归档旧对话（软归档而非硬删）、清理过期痛觉信号/日志/临时文件，
 * 保证长期运行不臃肿。可手动触发，统计可追溯。
 */

const fs = require('fs');
const path = require('path');

class Metabolism {
  constructor(animaDir, deps) {
    this.animaDir = animaDir;
    this.deps = deps || {}; // { painBus, getConfig }
    this.archiveDir = path.join(animaDir, 'conversations_archive');
    this.stats = { lastRun: null, nextRun: null, runs: 0, archived: 0, cleaned: 0 };
    this._timer = null;
  }

  start() {
    var cfg = (this.deps.getConfig ? this.deps.getConfig() : {}) || {};
    var intervalMin = (cfg.soma && cfg.soma.metabolismIntervalMin) || 60;
    var self = this;

    // 启动后 2 分钟先跑一次（避开启动高峰）
    setTimeout(function() { self._run().catch(function(){}); }, 2 * 60 * 1000);

    this._timer = setInterval(function() { self._run().catch(function(){}); }, intervalMin * 60 * 1000);
    this._updateNext(intervalMin);
    console.log('[SOMA:Metabolism] 代谢层已启动（每 ' + intervalMin + ' 分钟）');
    return { success: true };
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
  }

  _updateNext(intervalMin) {
    this.stats.nextRun = new Date(Date.now() + (intervalMin || 60) * 60 * 1000).toISOString();
  }

  async _run() {
    var r = await this.runNow();
    var cfg = (this.deps.getConfig ? this.deps.getConfig() : {}) || {};
    var intervalMin = (cfg.soma && cfg.soma.metabolismIntervalMin) || 60;
    this._updateNext(intervalMin);
    return r;
  }

  /**
   * 立即执行一次代谢清理
   */
  runNow() {
    var now = Date.now();
    var cfg = (this.deps.getConfig ? this.deps.getConfig() : {}) || {};
    var keepDays = (cfg.soma && cfg.soma.convKeepDays) || 30;
    var archived = 0;
    var cleaned = 0;
    var details = [];

    // 1. 归档超过保留期的对话（移动到 archive 目录，不删除）
    try {
      var convDir = path.join(this.animaDir, 'conversations');
      if (fs.existsSync(convDir)) {
        fs.mkdirSync(this.archiveDir, { recursive: true });
        var convs = fs.readdirSync(convDir).filter(function(f) { return f.endsWith('.json'); });
        convs.forEach(function(f) {
          try {
            var fp = path.join(convDir, f);
            var st = fs.statSync(fp);
            if (now - st.mtimeMs > keepDays * 86400000) {
              var dest = path.join(this.archiveDir, f.replace(/\.json$/, '') + '.' + new Date(st.mtimeMs).toISOString().slice(0, 10) + '.archived.json');
              if (!fs.existsSync(dest)) {
                fs.renameSync(fp, dest);
                archived++;
              }
            }
          } catch (_) {}
        }, this);
        if (archived > 0) details.push('归档对话 ' + archived + ' 个（保留 ' + keepDays + ' 天）');
      }
    } catch (_) {}

    // 2. 清理已解决超过 7 天的痛觉信号
    cleaned += this._cleanPainSignals(7 * 86400000);

    // 3. 清理超过 30 天的日志
    try {
      if (fs.existsSync(this.animaDir)) {
        var logs = fs.readdirSync(this.animaDir).filter(function(f) { return f.endsWith('.log'); });
        logs.forEach(function(f) {
          try {
            var fp = path.join(this.animaDir, f);
            if (now - fs.statSync(fp).mtimeMs > 30 * 86400000) {
              fs.unlinkSync(fp);
              cleaned++;
            }
          } catch (_) {}
        }, this);
      }
    } catch (_) {}

    // 4. 清理临时文件（.tmp / .part / cache 目录内超过 7 天）
    try {
      var cacheDir = path.join(this.animaDir, 'cache');
      if (fs.existsSync(cacheDir)) {
        var items = fs.readdirSync(cacheDir);
        items.forEach(function(f) {
          try {
            var fp = path.join(cacheDir, f);
            if (now - fs.statSync(fp).mtimeMs > 7 * 86400000) {
              fs.unlinkSync(fp);
              cleaned++;
            }
          } catch (_) {}
        });
      }
    } catch (_) {}

    // 5. 归档后通知 PainBus（P3 记录级）
    if (this.deps.painBus && (archived > 0 || cleaned > 0)) {
      try {
        this.deps.painBus.emit('P3', 'metabolism_done', '代谢完成：归档 ' + archived + ' 个对话，清理 ' + cleaned + ' 个过期文件', { archived: archived, cleaned: cleaned });
      } catch (_) {}
    }

    // 更新统计（无论手动/定时触发都记录）
    this.stats.lastRun = new Date().toISOString();
    this.stats.runs++;
    this.stats.archived += archived;
    this.stats.cleaned += cleaned;

    return { success: true, archived: archived, cleaned: cleaned, details: details };
  }

  _cleanPainSignals(maxAgeMs) {
    var removed = 0;
    try {
      var dir = path.join(this.animaDir, 'pain_signals');
      if (!fs.existsSync(dir)) return 0;
      var now = Date.now();
      // 只扫描最近 500 个信号文件（按时间倒序），避免历史积压导致同步遍历卡死
      var files = fs.readdirSync(dir)
        .filter(function(f) { return f.startsWith('pain_') && f.endsWith('.json'); })
        .sort()
        .reverse()
        .slice(0, 500);
      files.forEach(function(f) {
        try {
          var fp = path.join(dir, f);
          var sig = JSON.parse(fs.readFileSync(fp, 'utf-8'));
          if (sig.status === 'resolved' && (now - new Date(sig.resolvedAt || sig.createdAt).getTime() > maxAgeMs)) {
            fs.unlinkSync(fp);
            removed++;
          }
        } catch (_) {}
      });
    } catch (_) {}
    return removed;
  }

  getStatus() {
    return {
      lastRun: this.stats.lastRun,
      nextRun: this.stats.nextRun,
      runs: this.stats.runs,
      archived: this.stats.archived,
      cleaned: this.stats.cleaned
    };
  }
}

module.exports = { Metabolism };

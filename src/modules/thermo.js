/**
 * Thermo — 资源水位监控模块 (P1)
 *
 * 监控 CPU/内存/磁盘使用率，阈值告警。
 * 阈值：CPU > 80%（P2）、内存 > 80%（P2）、磁盘 < 10%（P1）
 *
 * v2 修复（2026-08-07, Nyx P1）：
 * - 采样间隔 5s → 60s（SOMA 分钟级理念）
 * - 同一来源 10 分钟冷却，避免警报风暴
 * - 连续 3 次超阈值才告警，避免瞬时抖动
 */

const os = require('os');
const fs = require('fs');
const path = require('path');

class Thermo {
  constructor(animaDir, painBus) {
    this.animaDir = animaDir;
    this.painBus = painBus;
    this._timer = null;
    this._history = [];
    this._lastEmit = {};      // source -> last emit timestamp
    this._thCount = {};       // source -> consecutive over-threshold count
    this.MAX_HISTORY = 120;   // 保存最近 120 个采样点（1 分钟 * 120 = 2 小时）
    this.SAMPLE_INTERVAL = 60 * 1000;     // 60 秒采样
    this.COOLDOWN_MS = 10 * 60 * 1000;    // 10 分钟冷却
    this.CONSECUTIVE = 3;                 // 连续 3 次超阈值才告警
  }

  /**
   * 启动监控（每 60 秒采样一次）
   */
  start() {
    this._sample(); // 立即采样
    this._timer = setInterval(() => this._sample(), this.SAMPLE_INTERVAL);
    console.log('[Thermo] 资源监控已启动 (60s 采样, 10min 冷却)');
    return { success: true };
  }

  /**
   * 停止监控
   */
  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  /**
   * 采样一次
   */
  _sample() {
    const sample = {
      timestamp: new Date().toISOString(),
      cpu: this._getCPUUsage(),
      memory: this._getMemoryUsage(),
      disk: this._getDiskUsage()
    };

    // 检测阈值
    this._checkThresholds(sample);

    // 保存历史
    this._history.push(sample);
    if (this._history.length > this.MAX_HISTORY) {
      this._history.shift();
    }

    return sample;
  }

  /**
   * 获取 CPU 使用率（近似值，基于 1 秒间隔）
   */
  _getCPUUsage() {
    const cpus = os.cpus();
    let totalIdle = 0;
    let totalTick = 0;
    for (const cpu of cpus) {
      for (const type in cpu.times) {
        totalTick += cpu.times[type];
      }
      totalIdle += cpu.times.idle;
    }
    const idle = totalIdle / cpus.length;
    const total = totalTick / cpus.length;
    return parseFloat(((1 - idle / total) * 100).toFixed(1));
  }

  /**
   * 获取内存使用率
   */
  _getMemoryUsage() {
    const total = os.totalmem();
    const free = os.freemem();
    const used = total - free;
    return {
      total: this._formatBytes(total),
      free: this._formatBytes(free),
      used: this._formatBytes(used),
      percent: parseFloat(((used / total) * 100).toFixed(1))
    };
  }

  /**
   * 获取磁盘使用率（通过 os 模块获取当前盘）
   */
  _getDiskUsage() {
    // Windows: 检查 C: 盘根目录
    try {
      const root = process.platform === 'win32' ? 'C:\\' : '/';
      const stats = fs.statfsSync(root);
      const free = stats.bfree * stats.bsize;
      const total = stats.blocks * stats.bsize;
      const used = total - free;
      return {
        total: this._formatBytes(total),
        free: this._formatBytes(free),
        used: this._formatBytes(used),
        freePercent: parseFloat(((free / total) * 100).toFixed(1)),
        usedPercent: parseFloat(((used / total) * 100).toFixed(1))
      };
    } catch (e) {
      return { total: 'N/A', free: 'N/A', used: 'N/A', freePercent: 100, usedPercent: 0 };
    }
  }

  /**
   * 阈值检测（带冷却 + 连续计数，防止警报风暴）
   */
  _checkThresholds(sample) {
    if (!this.painBus) return;

    const now = Date.now();

    const emit = (source, level, message, value) => {
      // 连续超阈值计数
      this._thCount[source] = (this._thCount[source] || 0) + 1;
      if (this._thCount[source] < this.CONSECUTIVE) return;
      // 冷却检查
      const last = this._lastEmit[source] || 0;
      if (now - last < this.COOLDOWN_MS) return;
      // 发送并记录
      this._lastEmit[source] = now;
      this._thCount[source] = 0;
      this.painBus.emit(level, source, message, { value: value });
    };

    const reset = (source) => { this._thCount[source] = 0; };

    // CPU > 80%
    if (sample.cpu > 80) {
      emit('thermo_cpu', 'P2', `CPU 使用率 ${sample.cpu}% 超阈值 80%`, sample.cpu);
    } else {
      reset('thermo_cpu');
    }

    // 内存 > 80%
    if (sample.memory.percent > 80) {
      emit('thermo_memory', 'P2', `内存使用率 ${sample.memory.percent}% 超阈值 80%`, sample.memory.percent);
    } else {
      reset('thermo_memory');
    }

    // 磁盘 < 10%
    if (sample.disk.freePercent < 10) {
      emit('thermo_disk', 'P1', `磁盘剩余 ${sample.disk.freePercent}% 低于阈值 10%`, sample.disk.freePercent);
    } else {
      reset('thermo_disk');
    }
  }

  _formatBytes(bytes) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let size = bytes;
    while (size >= 1024 && i < units.length - 1) {
      size /= 1024;
      i++;
    }
    return `${size.toFixed(1)} ${units[i]}`;
  }

  /**
   * 获取最新采样
   */
  getLatest() {
    return this._history.length > 0 ? this._history[this._history.length - 1] : null;
  }

  /**
   * 获取采样历史
   */
  getHistory() {
    return [...this._history];
  }

  /**
   * 获取系统信息
   */
  getSystemInfo() {
    return {
      hostname: os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      cpus: os.cpus().length,
      uptime: Math.floor(os.uptime()),
      loadAvg: os.loadavg(),
      totalMemory: this._formatBytes(os.totalmem())
    };
  }
}

module.exports = { Thermo };

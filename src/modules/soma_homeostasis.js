/**
 * SOMA Homeostasis — 稳态层
 *
 * 汇总疼痛信号 + 资源水位 → 身体状态（健康/注意/异常/危急）
 * 计算离线存活等级（L0 完全 / L1 降级 / L2 最小自持 / L3 仅代谢）
 * 跟踪活动模式（活跃/待机/休眠）
 */

const BODY_STATES = {
  healthy:   { label: '健康',   color: '#22c55e', icon: '🟢' },
  attention: { label: '注意',   color: '#eab308', icon: '🟡' },
  sick:      { label: '异常',   color: '#f97316', icon: '🟠' },
  critical:  { label: '危急',   color: '#ef4444', icon: '🔴' }
};

const SURVIVAL_LEVELS = {
  L0: '完全自持（网络 + LLM）',
  L1: '降级自持（仅 LLM）',
  L2: '最小自持（仅本地记忆）',
  L3: '仅代谢（本地时钟）'
};

class Homeostasis {
  constructor(animaDir, deps) {
    this.animaDir = animaDir;
    this.deps = deps || {};
    this.lastActiveAt = Date.now();
  }

  /**
   * 用户活动戳（由聊天等页面调用）
   */
  touchActivity() {
    this.lastActiveAt = Date.now();
    return { success: true };
  }

  activityMode() {
    var idleMs = Date.now() - this.lastActiveAt;
    if (idleMs < 30 * 60 * 1000) return 'active';
    if (idleMs < 2 * 60 * 60 * 1000) return 'idle';
    return 'asleep';
  }

  activityModeLabel(mode) {
    var m = mode || this.activityMode();
    return m === 'active' ? '活跃' : m === 'idle' ? '待机' : '休眠';
  }

  /**
   * 计算身体状态
   * @param {object} painStats - painBus.getStats()
   * @param {object} sample - thermo.getLatest()
   */
  computeBodyState(painStats, sample) {
    var byLevel = (painStats && painStats.byLevel) || { P0: 0, P1: 0, P2: 0, P3: 0 };
    if (byLevel.P0 > 0) return 'critical';
    if (byLevel.P1 > 0) return 'sick';
    if (byLevel.P2 > 0) return 'attention';
    if (sample) {
      var cpu = typeof sample.cpu === 'number' ? sample.cpu : 0;
      var mem = (sample.memory && sample.memory.percent) || 0;
      var diskFree = (sample.disk && sample.disk.freePercent) || 100;
      if (cpu > 85 || mem > 85) return 'sick';
      if (cpu > 70 || mem > 70 || diskFree < 15) return 'attention';
    }
    return 'healthy';
  }

  /**
   * 计算离线存活等级
   * L0 完全：有网络（NAS/AnimaLink 可达）且有 LLM
   * L1 降级：有 LLM 无网络
   * L2 最小自持：无 LLM，但本地记忆可用
   * L3 仅代谢：只剩本地时钟与文件系统
   */
  computeSurvival(hasLLM, hasMemory, hasNetwork) {
    if (hasNetwork && hasLLM) return 'L0';
    if (hasLLM) return 'L1';
    if (hasMemory) return 'L2';
    return 'L3';
  }

  static get BODY_STATES() { return BODY_STATES; }
  static get SURVIVAL_LEVELS() { return SURVIVAL_LEVELS; }
}

module.exports = { Homeostasis, BODY_STATES, SURVIVAL_LEVELS };

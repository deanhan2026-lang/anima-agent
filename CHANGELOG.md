# CHANGELOG

## 文档维护 — 2026-12-10（tag 后）

- `README.md` 改为中英双语，明确本版本是 Windows 桌面节点基线，不是 headless / CLI / SDK 通用运行时。
- 补充空配置行为、NAS 降级语义、工具沙箱边界与 API Key 明文落盘风险。
- 同步更新 `SHA256SUMS.txt`；`v4.0.0` tag 保持指向原发布内容，不移动标签。

## 4.0.0 — 2026-12-10

**主题：把 2026-12-09 为节点瞬（Kronos-瞬）做的运行时优化，通用化 + 脱敏后收进底座。**

基线：STELLAR NYX 3.1.3 桌面节点（`stellar-nyx-desktop`）。
本版本改名为 **ANIMA AGENT 4.0**，作为全节点共用的底座程序发布。

### 新增（源自 12-09 瞬侧优化）

1. **多模型档案 Model Profiles**（`src/ipc/llm.js`）
   - 新增 `llm.profiles[]` + `activeProfile`，可保存/切换/删除多套 endpoint+apiKey+model+窗口
   - 惰性迁移：老配置无 `profiles` 时按当前顶层字段自动生成一条，无需迁移脚本
   - 关键约束：`endpoint/apiKey/model` 始终是"当前生效值"，档案只做候选，旧代码零改动
   - IPC：`llm:listProfiles` / `llm:saveProfile` / `llm:switchProfile` / `llm:deleteProfile`
   - 设置页新增档案管理 UI；`preload.js` 补齐对应桥接方法

2. **上下文计量 Context Meter**（`src/ipc/llm.js`、`src/pages/chat/chat.html`）
   - 模型窗口表（GLM-5.3 系列 1M / Claude 200K / Qwen·DeepSeek·GPT 128K），支持 `llm.contextWindow` 覆盖
   - token 估算（中文 1/字、ASCII ~3.5 字符/token）+ **真实 usage 反向校准**（指数滑动平均，样本 <200 或比值异常不采信）
   - 返回体新增 `contextWindow` / `contextTokens` / `contextPct` / `usageSource` / `maxOutputTokens`
   - 对话页常驻余量徽标；≥60% 注入收敛提示，≥85% 注入告警并建议新开对话
   - `llm:contextStats` 供 UI 预取

3. **长对话自动压缩 Compaction**（新文件 `src/ipc/compaction.js`，10 KB）
   - 触发 70% / 目标 45% / 保留最近 6 轮；由 `llm.compactTrigger` / `compactTarget` / `keepTurns` 调整
   - 五条原则：原文落盘存档（不丢信息）、UI 显示压缩条数与占比（可观测）、prefixHash 缓存（幂等不重复付费）、摘要失败不改写 messages（降级）、切点只落在 user 边界（绝不切断 tool_calls 组）
   - 预算反推切点，避免"压一次不够再压一次"的重复计费

4. **输出纪律 Output Discipline**（`src/ipc/llm.js`）
   - 系统提示强制：第一句给结论 / 最多 5 条要点 / 禁"首先其次综上"套话 / 不铺大段排版 / 只在被要求时长篇
   - 不改人格文本；`llm.styleHint: false` 可关

### 变更（底座化 / 脱敏）

| 项 | 3.1.3 | 4.0.0 |
|---|---|---|
| 产品标识 | STELLAR NYX 3.1 / `stellar-nyx-desktop` | ANIMA AGENT 4.0 / `anima-agent` |
| 版本号 | 3.1.3（`main.js` 内联） | 4.0.0（`package.json` + `main.js` 一致） |
| 节点身份 | 代码内写死 `kronos-shun` / `stellar-nyx-<ts>` | `node_id.defaultNodeId()`：`ANIMA_NODE_ID` → `anima-node` |
| NAS 地址 | 代码内固定内网地址 | `nasUrl` / `ANIMA_NAS_URL`，缺失即报错 |
| NAS 凭据 | 内置明文账号口令兜底（2 处） | 无内置值，缺失即**大声失败**（沿用 11-02 教训） |
| SMB 兜底 | 内置主机 + 明文口令（3 处） | `nasSmb` / `ANIMA_SMB_*`，未配置跳过该层 |
| 收件箱路径 | 写死某节点目录 + 绝对用户路径 | 按节点身份 + `os.homedir()` 推算 |
| rsi_guard 修复分支 | 把配置改成某固定节点名 | 用解析出的本节点身份 |
| AnimaLink 信任别名 | HTML 内写死设备→节点映射 | 配置 `animlink.trustAlias`（新增 IPC `animlink:trustAlias`） |
| 人格包 | `src/assets/bundled-soul.tar.gz`（某节点灵魂） | 已移出，人格由使用者导入 |
| 调试脚本 | `scripts/` 下 12 个一次性诊断脚本（含口令/旧 IP） | 已移出发布包 |
| 运行时残留 | `classify.log`、`chat.html.win_backup` | 已清理 |

### 删除

- `scripts/`（check-mesh、check-nas-dirs、fix-animlink-smb[2]、send-ack、test-nas-endpoints、test-smb、test-webdav-get、update-nas-ip、update-nas-path、zip、build）—— 一次性调试脚本，含明文凭据与废弃地址
- `src/assets/bundled-soul.tar.gz` —— 节点专属灵魂包，不入底座
- `src/modules/classify.log`、`src/pages/chat/chat.html.win_backup` —— 运行时数据/备份

### 新增文件

- `tests/selftest.js` —— 11 条断言（身份解析 / 凭据大声失败 / 源码无残留 / 压缩切分安全），`node tests/selftest.js` 可复算
- `tools/scan-secrets.js` —— 分级脱敏扫描器（HIGH/MED/LOW），HIGH>0 时退出码 1
- `config.example.json` —— 全字段示例（占位符，无真实值）
- `SECURITY.md` —— 脱敏口径与扫描结果
- `docs/ACCEPTANCE_CHECKLIST.md` —— 验收清单
- `CHANGELOG.md` —— 本文件

### 兼容性

- 配置向后兼容：3.1 的 `config.json` 可直接用；首次启动 `rsi_guard` 会把 `meshNodeId` 补成本机解析出的身份
- 页面 API 兼容：渲染层仍以 `window.stellarNyx` 暴露（未重命名，避免 16 个页面全改），新增 `animlinkTrustAlias`
- 不做兼容：代码内的旧节点名/旧内网地址/内置口令一律移除，需在配置或环境变量补齐后启动

### 已知边界

- LLM API Key 仍以明文存于本机 `data/.anima/config.json`（未做加密存储）
- 压缩摘要质量依赖所选模型；摘要失败时只降级不报错，UI 显示失败原因
- `run_tests`/`shell_run` 仍是受限沙箱，未做网络隔离（与 3.1 一致）

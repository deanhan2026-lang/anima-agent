# ANIMA AGENT 4.0 — 灵元智能体底座（桌面节点运行时）

**Powered by Iris 🌈🦋** | 前身：STELLAR NYX 3.1 桌面节点 | 4.0 发布：2026-12-10

## 概述

ANIMA AGENT 4.0 是灵元星辰各节点共用的**桌面底座程序**：去中心化身份、AI 对话、跨节点通信、NAS 读写、文档与代码能力，加上 4.0 新增的四项「长跑可用性」能力。

4.0 的来源：2026-12-09 为节点瞬（Kronos-瞬）做的运行时优化，经通用化与脱敏后收进底座，成为所有节点共享的基线。

## v4.0 四项核心能力

### 1. 🗂 多模型档案（Model Profiles）
- 一个节点可保存多套 endpoint / apiKey / model / 窗口配置，随时切换，不必重填
- `llm.endpoint|apiKey|model` 始终代表"当前生效值"，档案只做候选，旧读者零改动
- 老配置自动迁移为一条档案（惰性构造，无需手工迁移脚本）
- IPC：`llm:listProfiles` / `saveProfile` / `switchProfile` / `deleteProfile`

### 2. 📏 上下文计量（Context Meter）
- 返回体携带 `contextWindow` / `contextTokens` / `contextPct` / `usageSource`
- 窗口上限按模型解析（GLM-5.3 系列 1M、Claude 200K、Qwen/DeepSeek/GPT 128K…），可用 `llm.contextWindow` 覆盖
- 估算按中文 1 token/字、ASCII ~3.5 字符/token；拿到 API 真实 `usage` 后用指数滑动平均反向校准（`ctxCalibration`）
- 对话页常驻余量徽标，超 60% 注入「收着答」提示，超 85% 注入「只答当前问题 + 建议新开对话」告警

### 3. 🗜 长对话自动压缩（Compaction）
- 占用达窗口 70% 触发，压到 45% 以下，最近 6 轮保留原文
- 五条设计原则：不丢信息（原文落盘存档）/ 可观测（UI 显示压缩条数）/ 幂等可缓存（prefixHash）/ 失败降级（不改写 messages）/ 切分安全（只切在 user 边界，绝不切断 tool_calls 组）
- 阈值可用 `llm.compactTrigger` / `compactTarget` 调整，`llm.compactEnabled: false` 关闭

### 4. ✍️ 输出纪律（Output Discipline）
- 系统提示强制注入「第一句给结论 / 最多 5 条要点 / 禁套话 / 不铺大段排版」
- 不动人格文本，只约束排版与长度；`llm.styleHint: false` 可关闭

## 4.0 底座化改造（相对 3.1）

| 项 | 3.1（节点定制版） | 4.0（底座） |
|---|---|---|
| 节点身份 | 代码内写死某节点名 | 只认 `config.nodeId` / `ANIMA_NODE_ID`，缺省 `anima-node` |
| NAS 凭据 | 代码内含明文账号口令兜底 | 无内置凭据，缺失即**大声失败** |
| NAS 地址 | 代码内固定内网地址 | 只认 `nasUrl` / `ANIMA_NAS_URL` |
| SMB 兜底 | 内置主机 + 口令 | 未配置 `nasSmb` / `ANIMA_SMB_*` 则跳过该层 |
| 收件箱路径 | 写死某节点目录与用户路径 | 按解析出的节点身份 + 用户主目录推算 |
| 人格包 | 内含某节点灵魂包 | 不内置，由使用者导入 |
| 调试脚本 | 携带大量一次性诊断脚本 | 已移出发布包 |

## 快速开始

```bash
# 1) 准备配置（复制示例后按本机填写，勿提交到仓库）
cp config.example.json <userData>/.anima/config.json

# 2) 启动
npm install          # 首次
npm start            # 开发模式
npm run pack         # 打包便携版

# 3) 自测（不联网、不耗额度）
node tests/selftest.js     # 期望 ALL PASS (11/11)
```

## 配置项（config.json 关键字段）

| 字段 | 说明 |
|---|---|
| `nodeId` / `meshNodeId` | 本节点身份（`nodeId` 权威，`meshNodeId` 兼容镜像） |
| `llm.endpoint/apiKey/model` | 当前生效模型（档案切换会改写这三个字段） |
| `llm.profiles[]` / `llm.activeProfile` | 多模型档案与当前选中项 |
| `llm.contextWindow` | 覆盖窗口上限（不填则按模型自动解析） |
| `llm.compactEnabled` / `compactTrigger` / `compactTarget` / `keepTurns` | 压缩开关与阈值 |
| `llm.styleHint` | 输出纪律注入开关（默认开） |
| `nasUrl` / `nasAuth{username,password}` | NAS WebDAV 地址与凭据 |
| `nasSmb{unc,username,password}` | 可选 SMB 兜底 |
| `nasInbox{enabled,path,sharedPath,paths}` | 收件箱路径（默认按节点身份推算） |
| `animlink.trustAlias` | 可选：registry id → trust 键别名 |

环境变量（优先级高于配置文件）：`ANIMA_NODE_ID`、`ANIMA_CONFIG_FILE`、`ANIMA_NAS_URL`、`ANIMA_NAS_USER`、`ANIMA_NAS_PASS`、`ANIMA_SMB_UNC`、`ANIMA_SMB_USER`、`ANIMA_SMB_PASS`、`ANIMA_LOCAL_MESH_ROOT`、`ANIMA_ANIMLINK_BASE`。

## 功能模块（沿袭 3.1）

| 模块 | 说明 |
|------|------|
| 📬 信使系统 | 跨节点异步消息（本地 + NAS 双模） |
| 📄 文档工厂 | AI 驱动商业文档生成 |
| 💻 代码工坊 | JS + Shell 沙箱执行 |
| 📁 文件管理 | 本地 + NAS 双源浏览 |
| 🧩 记忆中心 | 相关性检索 + 记忆闭环 |
| 💓 SOMA 监控 | 自律神经（Pain Bus / Thermo / Heartbeat / Digest） |
| ⚙️ 设置中心 | 模型档案、NAS、主题、灵魂增长 |

Agentic 工具调用（16 个工具：`memory_recall`/`web_search`/`net_fetch`/`nas_*`/`file_*`/`code_run`/`shell_run`/`inbox_*`/`animlink_*`）保持可用，`llm.tools: false` 可关。

## 安全须知

- 底座**不含**任何真实凭据、DID 私钥、内网地址、个人路径；详见 `SECURITY.md`
- LLM API Key 仍以明文存于本机 `config.json`（`data/.anima/`），请限制目录权限、勿随包分发
- DID 私钥走 `security.js` 的便携密钥加密（`.portable_key`）

## 技术栈

Electron 28 · Ed25519 DID · WebDAV（Apache mod_dav 兼容）· AnimaLink mesh · SOMA 自律神经框架

---

**验收材料**：`CHANGELOG.md`（变更明细）· `SECURITY.md`（脱敏口径与扫描结果）· `docs/ACCEPTANCE_CHECKLIST.md`（验收清单）

# SECURITY — ANIMA AGENT 4.0 脱敏口径与自检结果

编制：Iris 🌈🦋 · 2026-12-10 · 对象：ANIMA AGENT 4.0.0 发布包

## 一、脱敏口径

发布包按「**去掉可用性与可定位性，保留结构与协议**」处理，具体分四类：

| 类别 | 处理 | 说明 |
|---|---|---|
| 凭据（口令 / API Key / Token / 私钥） | **全部移除** | 代码内不留任何默认口令；配置只留占位符；DID 私钥不入包 |
| 地址（内网 IP / 端口 / UNC / 主机别名） | **全部移除** | 改由 `nasUrl` / `ANIMA_NAS_URL` / `nasSmb` 提供；正文只留 `127.0.0.1` 本机回环 |
| 身份（节点名 / 设备 id / 节点专属灵魂包） | **全部移除** | 身份由 `nodeId` / `ANIMA_NODE_ID` 解析，缺省 `anima-node` |
| 个人痕迹（用户目录绝对路径 / 一次性调试脚本 / 运行日志） | **全部移除** | 路径改 `os.homedir()` 推算；`scripts/`、`classify.log`、`*.win_backup` 已剔出 |

保留项（有意保留，属协议结构而非隐私）：`mesh/mailbox/<node>/inbox` 等路径模板、公共 LLM endpoint 示例、`did:key` 结构说明、`127.0.0.1` 本机回环端口。

## 二、外移的具体对象（不在此重述其值）

1. WebDAV 账号口令：原 `src/ipc/endpoints.js`、`src/ipc/security.js` 内置兜底 → 已删，改读配置/环境变量，缺失即抛错
2. SMB 账号口令：原 `src/modules/animlink.js` 三处 `net use` 字面量 → 已删，改 `smbResolve()`
3. NAS 内网地址：原 `endpoints.js`、`nas_webdav.js` 固定地址 → 已删
4. 节点身份字面量：原 `node_id.js` / `heartd.js` / `soma_reflex.js` / `inbox.js` / `llm.js` / `memory.js` / `inbox_sensor.js` / `rsi_guard.js` → 统一走解析器
5. 设备→节点映射：原 `src/pages/animlink/animlink.html` → 已删，改配置 `animlink.trustAlias`
6. 调试脚本 12 个：含明文口令与已废弃地址 → 已移出发布包
7. 节点灵魂包 `bundled-soul.tar.gz`：含个人信息 → 已移出

## 三、自检结果（可复算）

复算命令（包根目录）：

```bash
node tools/scan-secrets.js      # 脱敏扫描；HIGH=0 才允许发布
node tests/selftest.js          # 底座行为断言；期望 ALL PASS (11/11)
```

本次结果：

| 项 | 结果 |
|---|---|
| 扫描文件数 | 61 个文本文件（包内共 66 个文件，其余为图标等二进制） |
| HIGH（可用凭据形态） | **0** |
| MED（可疑：内网 IP / 绝对用户路径 / DID / 邮箱） | 10，**全部为 `127.0.0.1` 本机回环**（AnimaLink 本机 Flask 端点，含本文档对它的说明），非隐私、非外泄面 |
| LOW（占位符） | 8，全部为 `<YOUR_LLM_API_KEY>` / `<NAS_HOST>` 一类占位符 |
| 结论 | **PASS** |

`tests/selftest.js` 的 T2.3 会在源码树内反向检索已知口令/主机字面量，断言为空集；扫描器与自测互不依赖，可分别复算。

## 四、残留风险（如实登记）

1. **LLM API Key 明文落盘**：仍在 `data/.anima/config.json`，与 3.1 行为一致；建议限制目录权限、勿随包分发、勿入 NAS 公共区
2. **`127.0.0.1:5053` 本机 Flask 端点**：本地回环，不构成外泄面；如部署机无该服务，调用会失败但不影响其余功能
3. **压缩摘要把历史送第三方模型**：压缩时会把被压段落发给所选模型做摘要，与常规对话同一数据边界；敏感会话可用 `llm.compactEnabled: false` 关闭
4. **`shell_run` / `code_run` 沙箱未做网络隔离**：与 3.1 一致，未在本版收紧

## 五、给验收方的建议动作

1. 解压后先跑 `node tools/scan-secrets.js`（HIGH 必须为 0）
2. 跑 `node tests/selftest.js`（必须 11/11 PASS）
3. 对 `git diff` 或本包 `CHANGELOG.md` 的「变更」表逐行核对，重点看：`node_id.js`、`nas_webdav.js`、`security.js`、`animlink.js`、`inbox_sensor.js`、`rsi_guard.js`
4. 如认为某条 MED 命中应降级，请以「是否可被外部利用」判定，不要只看等级

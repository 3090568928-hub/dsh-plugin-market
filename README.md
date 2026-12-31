# DSH 插件市场云端索引仓（dsh-plugin-market）

> 零外部依赖纯 Node.js 云端化构建、精选清单合并、失败粘性保留与 GitHub Pages 自动分发的插件市场索引仓。

[![Refresh Index](https://github.com/3090568928-hub/dsh-plugin-market/actions/workflows/refresh-index.yml/badge.svg)](https://github.com/3090568928-hub/dsh-plugin-market/actions/workflows/refresh-index.yml)
[![Node](https://img.shields.io/badge/runtime-Node.js%2020%2B%2F22%2B-475569)](#本地运行与测试)
[![Deps](https://img.shields.io/badge/deps-zero%20(stdlib)-475569)](#构建与合并机制)
[![Plugins](https://img.shields.io/badge/indexed-3373%20plugins-38bdf8)](#当前构建状态快照)

## 项目定位与核心价值

社区插件索引如果依赖个人电脑定时抓取，不仅容易受单机断电/网络波动影响，还可能因上游临时限流导致有效条目大面积丢失。

`dsh-plugin-market` 采用零外部依赖的纯 Node.js（Node 20+/22+）构建脚本与 GitHub Actions 定时工作流，将 DeepSeek Harness 插件市场索引完全托管在云端：支持**精选优先合并**、**失败粘性保留（`retained`）**、**50% 骤降熔断保护**与多 CDN 回退拉取，通过 GitHub Pages 与 jsDelivr 向客户端稳定分发。

## 目录导航

- [公网分发地址](#公网分发地址)
- [云端索引构建流水线](#云端索引构建流水线)
- [构建与合并机制](#构建与合并机制)
- [当前构建状态快照](#当前构建状态快照)
- [本地运行与测试](#本地运行与测试)
- [环境变量与参数说明](#环境变量与参数说明)
- [云端定时自动刷新](#云端定时自动刷新)
- [安全与完整性校验](#安全与完整性校验)
- [目录结构与常见问题排障](#目录结构与常见问题排障)
- [English Documentation](#english-documentation)

## 公网分发地址

| 渠道 | 地址 | 说明 |
| :--- | :--- | :--- |
| **GitHub Pages（主索引）** | `https://3090568928-hub.github.io/dsh-plugin-market/index.json` | 完整合并后的插件市场索引 |
| **GitHub Pages（构建状态）** | `https://3090568928-hub.github.io/dsh-plugin-market/state.json` | 最近一次构建统计与 SHA-256 |
| **jsDelivr 镜像** | `https://cdn.jsdelivr.net/gh/3090568928-hub/dsh-plugin-market@main/index.json` | 全球 CDN 加速镜像 |

## 云端索引构建流水线

```mermaid
flowchart LR
    BASE["上游 npm 基线索引 (DSH_BASE_INDEX_URL)"] --> MRG["优先级合并引擎 (scripts/build.mjs)"]
    GH["GitHub Search API (topic:dsh-plugin)"] --> CDN["多源读取 (jsDelivr / fastly / raw / API)"]
    CDN --> MRG
    CUR["精选清单 (curated.json)"] --> MRG
    PREV["上一版 index.json (粘性保留 retained)"] --> MRG
    MRG --> CHK["结构校验 + 50% 骤降熔断保护"]
    CHK --> OUT["原子写出 index.json & state.json"]
    OUT --> PG["GitHub Actions → Pages / jsDelivr 分发"]
```

## 构建与合并机制

`scripts/build.mjs`（357 行，零第三方依赖）按以下六个阶段执行构建：

1. **拉取基线索引**：从 `DSH_BASE_INDEX_URL`（默认 `https://aaamechanic.github.io/dsh-plugin-market/index.json`）拉取上游社区 npm 插件基线索引。
2. **发现活跃 GitHub 插件**：调用 GitHub Search API 扫描 `topic:dsh-plugin` 仓库，按优先级从 `cdn.jsdelivr.net` → `fastly.jsdelivr.net` → `raw.githubusercontent.com` → GitHub Contents API 读取 `package.json`（含 `engines.dsh`）与最新提交 SHA（单请求 `15s` 超时）。
3. **四级优先级合并**：`curated.json` 精选条目 > 上游 npm 基线 > 本次新发现 GitHub 插件 > 上一版粘性保留（`retained`）的 GitHub 插件。
4. **规范化与排序**：去重、剔除冗余 `keywords`，按 GitHub 星标降序与包名升序稳定排列。
5. **结构校验与骤降熔断**：严格校验格式、唯一性、SemVer、时间戳、`https://` Git 地址与 40 位 SHA；启用 50% 骤降熔断保护，防止上游瞬态故障清空索引。
6. **原子落盘**：生成 `index.json` 与 `state.json`（含条数、分布、耗时、字节数与 SHA-256），无任何本机令牌文件或运行日志落盘。

## 当前构建状态快照

以下数据直接取自仓内 `state.json`（`builtAt: 2026-12-31T08:46:23.363Z`）：

| 指标 | 数值 | 说明 |
| :--- | :---: | :--- |
| **`total`** | `3,373` | 索引总插件数 |
| **`npm` / `git`** | `3,314` / `59` | npm 包与 GitHub 直连插件分布 |
| **`base`** | `3,315` | 上游基线索引条数 |
| **`curated`** | `7` | `curated.json` 精选插件数 |
| **`discovered` / `retained`** | `77` / `12` | 本次新发现与粘性保留条目 |
| **`durationMs`** | `20,490 ms` | 本次云端构建耗时 |
| **`bytes`** | `4,282,392 B` | `index.json` 文件体积 |
| **`sha256`** | `095e16c4...e8883631` | 完整性校验摘要（完整值见 `state.json`） |

## 本地运行与测试

需要 Node.js **20+**（推荐 Node 22+），无需 `npm install`：

```powershell
# 1. 仅执行构建与校验，不写入磁盘
node scripts/build.mjs --dry-run

# 2. 正式刷新 index.json 与 state.json
node scripts/build.mjs

# 3. 确需绕过 50% 骤降熔断保护时（慎用）
node scripts/build.mjs --allow-shrink

# 4. 运行语法、数据完整性、Workflow 模板与合并/保留单元测试
node tests/test-build.mjs
```

## 环境变量与参数说明

| 名称 | 类型 | 默认值 / 作用 |
| :--- | :--- | :--- |
| `--dry-run` | CLI 参数 | 仅执行拉取、合并与校验，不修改 `index.json` / `state.json` |
| `--allow-shrink` | CLI 参数 | 跳过 50% 骤降熔断保护（仅在确认上游大规模下架时使用） |
| `GITHUB_TOKEN` / `GH_TOKEN` | 环境变量 | 可选；仅从环境变量读取以提高 GitHub API 配额（Actions 中直接使用内置令牌） |
| `DSH_BASE_INDEX_URL` | 环境变量 | 可选；覆盖上游 npm 插件基线索引 URL |

## 云端定时自动刷新

工作流 `.github/workflows/refresh-index.yml` 已启用云端自动化维护：

- **触发频率**：每日 UTC `02:00` 与 `14:00`（北京时间 `10:00` 与 `22:00`）定时执行，亦支持 `workflow_dispatch` 手动触发。
- **并发与提交策略**：设置 `concurrency.group: refresh-index`（`cancel-in-progress: false`）；仅在 `index.json` 实际变化时以 `github-actions[bot]` 提交推送并触发 Pages 部署，无变化时自动跳过提交。
- **权限与凭证**：仅使用 Actions 内置 `GITHUB_TOKEN`，零个人 PAT 存储。

手动触发云端刷新：

```powershell
gh workflow run refresh-index.yml --repo 3090568928-hub/dsh-plugin-market
```

## 安全与完整性校验

- 全链路仅允许 `https://` Git 仓库地址并校验 40 位十六进制 Commit SHA、SemVer 与唯一性。
- 内置 50% 骤降熔断保护，避免上游返回空数据或限流时覆盖健康索引。
- 凭证仅允许通过环境变量传入，源码与产出物均不含个人密钥或本机绝对路径。

## 目录结构与常见问题排障

```text
dsh-plugin-market/
├── .github/workflows/refresh-index.yml  # 每日两次定时构建与自动提交
├── scripts/build.mjs                    # 零依赖纯 Node.js 索引构建器（357 行）
├── tests/test-build.mjs                 # 语法、完整性、Workflow 与合并保留单测
├── curated.json                         # 精选插件清单
├── index.json                           # 合并生成的完整市场索引
├── state.json                           # 最近一次构建统计与 SHA-256
└── README.md
```

| 现象 | 常见原因 | 处理方式 |
| :--- | :--- | :--- |
| GitHub API 返回限流 `403` / `429` | 未配置令牌触发匿名额度上限 | 在本地通过环境变量传入 `GITHUB_TOKEN` 或依赖云端 Actions 执行 |
| 构建因骤降熔断退出 | 新索引条数较旧版减少超过 50% | 检查上游基线接口是否异常；确认属实再考虑 `--allow-shrink` |
| 部分 GitHub 仓库读取失败 | 网络抖动或仓库缺少 `package.json` | 脚本会自动回退 CDN/API 并在下一轮粘性保留健康条目 |
| 云端任务运行但未产生新 commit | `index.json` 与上一版完全一致 | 属预期幂等行为（`index.json unchanged; skipping commit`） |

---

<details>
<summary>English Documentation</summary>

# dsh-plugin-market

**Repository:** <https://github.com/3090568928-hub/dsh-plugin-market>

Cloud-native DeepSeek Harness plugin marketplace index built with zero-dependency Node.js (20+/22+) and published automatically via GitHub Actions, GitHub Pages, and jsDelivr.

- **Public Endpoints**: `index.json` and `state.json` on GitHub Pages (`3090568928-hub.github.io/dsh-plugin-market/`) and jsDelivr CDN mirror.
- **Merge Priority**: `curated.json` > upstream npm baseline > newly discovered `topic:dsh-plugin` GitHub repos > sticky `retained` entries from previous index.
- **Safety & Reliability**: Strict schema/SemVer/SHA-40/HTTPS validation, 50% shrink circuit-breaker, multi-CDN fallback with 15s timeouts, env-only `GITHUB_TOKEN`, and idempotent twice-daily Actions schedule (`02:00` & `14:00` UTC).
- **Local Commands**: `node scripts/build.mjs --dry-run`, `node scripts/build.mjs`, `node tests/test-build.mjs`.

</details>

# dsh-plugin-market

DeepSeek Harness 插件市场索引仓库（纯 Node.js 云端化构建 + 精选清单 + 失败粘性保留 + GitHub Pages 自动分发）。

## 公网索引地址

- **GitHub Pages**：`https://3090568928-hub.github.io/dsh-plugin-market/index.json`
- **构建状态**：`https://3090568928-hub.github.io/dsh-plugin-market/state.json`
- **jsDelivr 镜像**：`https://cdn.jsdelivr.net/gh/3090568928-hub/dsh-plugin-market@main/index.json`

## 架构概览

`scripts/build.mjs` 使用零外部依赖的纯 Node.js（Node 20+/22+）实现：

1. 拉取上游社区 npm 插件基线索引；
2. 通过 GitHub Search API 扫描 `topic:dsh-plugin` 活跃仓库，读取 `package.json`（含 `engines.dsh`）与最新提交 SHA（优先 jsDelivr / fastly CDN，回退 raw 与 GitHub API）；
3. 按优先级合并：`curated.json` 精选条目 > 上游 npm 基线 > 本次新发现 GitHub 插件 > 上一版粘性保留（`retained`）的 GitHub 插件；
4. 去重、剔除冗余 `keywords`、按 GitHub 星标降序与包名升序排列；
5. 严格校验结构（格式、唯一性、SemVer、时间戳、`https://` Git 地址、40 位 SHA）并启用 50% 骤降熔断保护；
6. 原子写出 `index.json` 与 `state.json`（含总条数、npm/git 分布、耗时、字节数与 SHA-256），不依赖任何本机令牌文件或日志落盘。

## 本地运行与测试

```powershell
# 仅构建校验，不写入磁盘
node scripts/build.mjs --dry-run

# 正式刷新 index.json 与 state.json（可选通过环境变量传入 GITHUB_TOKEN 提高 API 额度）
node scripts/build.mjs

# 运行语法、数据完整性、Workflow 模板与合并/保留单元测试
node tests/test-build.mjs
```

## 一键启用云端定时自动刷新

本仓库已在 `docs/refresh-index.yml.example` 提供完整的 GitHub Actions 定时工作流模板（每天 UTC `02:00` 与 `14:00` 自动运行，即北京时间早 10 点 / 晚 10 点，亦支持手动触发；仅在 `index.json` 实际变更时提交推送并触发 Pages 部署，直接使用 Actions 内置 `GITHUB_TOKEN`，零个人 PAT）。

待本地 `gh` CLI 具备 `workflow` 权限后，执行以下命令即可激活：

```powershell
gh auth refresh -s workflow
git mv docs/refresh-index.yml.example .github/workflows/refresh-index.yml
git commit -m "ci: enable scheduled index refresh workflow"
git push origin main
```

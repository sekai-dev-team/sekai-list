# Sekai List

面向手机的 Linear 增强前端。Vue 3 PWA 支持自定义底栏、标签筛选、任务关系、象限和进度分析。FastAPI 处理账号绑定、Linear 请求与可选的 Agent 对话。Agent 通过官方 Linear MCP 使用限定工具，SSE 按运行 ID 续传。

## 手机派单与工作区

手机上选择 Orca 的 `sekai-list-public`。新需求新建工作区，基线选择 `origin/dev`，写明目标和验收条件。同一需求的补充、修复、复验在原工作区继续。主目录跟踪 dev，只做串行集成。命令行示例（用唯一需求名替换 example-task）：

```sh
git fetch origin dev
orca worktree create --repo name:sekai-list-public --name example-task --base-branch origin/dev --setup run
```

进入新目录核对 `git status -sb` 和 `git rev-parse HEAD origin/dev`，新建时两个提交应相同。没有 Orca 时，在主目录 fetch 后执行 `git worktree add --no-track -b example-task ../example-task origin/dev`。

## 开发

Linux 需要 Python 3.14.4（含 venv）、Node 26.14.0、npm 12.2.3 和 flock。Orca 从根目录 `orca.yaml` 运行 `./run setup`，请等待安装结束再启动或验证。共享脚本尚未获准或跳过 setup 时，检查脚本后手动运行同一命令。安装需要联网，缺少 ensurepip 时使用 curl 下载并校验固定版本的 pip。缺少浏览器系统库时运行 `frontend/node_modules/.bin/playwright install-deps chromium`。

- 根目录执行 `./run dev`，打开终端显示的 Local 地址，Ctrl+C 同时关闭前后端。Vite 和 API 均只监听 127.0.0.1，由系统分配空闲端口。可通过前端地址的 `/healthz` 检查代理。预览禁用 Python 外联，真实绑定不可用。模拟登录和手机操作用 `./run e2e`。
- 每棵工作树独享 `.venv`、`frontend/node_modules` 和 `.local/`。后者作为 HOME，保存预览用的 `.accounts/`、浏览器程序、缓存与临时目录。离线测试另建一次性 SQLite，E2E 单独启动 Vite 和全新 Chromium 上下文。手工浏览请每个需求使用独立空白浏览器配置。不要复制个人环境、登录态或数据库，不接生产。
- 完成后先停止服务，确认改动已推送且无需保留本地资料，再归档对应工作区。归档可能清除忽略文件。

## 串行合入

同一时间只处理一个需求。轮到合入时在需求工作区执行 `git fetch origin dev`，核对基线，用 `git merge origin/dev` 整合新增提交并解决冲突。运行 `./run verify`，检查 `git diff --cached`、`git diff origin/dev...HEAD` 和工作区状态，确保只包含公开代码和文档。记录已验证提交。

在干净的主目录确认分支为 dev，再 fetch 并确认本地 dev 与 origin/dev 一致，且最新 origin/dev 是已验证提交的祖先。执行 `git merge --ff-only <已验证提交>` 和 `git push origin dev`。基线变化或推送被拒时保留改动，回需求工作区重新整合、复验。检查 GitHub Actions 对应提交和 `git status -sb`。禁止强推。main 仅由主人手动发布。

## 验证与维护

- `./run check` 检查 Vue/TS 类型、ESLint、Prettier、Vite 与 Service Worker 构建、Ruff 和 mypy。
- `./run test` 执行 Node 单测与离线 Python API 契约测试。c8 对 src 下 TS 的行、分支、函数门槛分别为 53.7%、78%、50.7%，不统计 Vue 模板。coverage.py 对 app 行覆盖要求 89.65%。报告位于 frontend/coverage/lcov.info 和 backend/coverage.xml。
- `./run e2e` 用 Chromium 拦截 API，验证登录和手机视图换位。后端测试另用临时目录、模拟 Linear/MCP 与 SSE，不接入线上账号。
- `./run health` 用 Knip 检查文件和依赖，Vulture 检查高置信度死代码，jscpd 限制源代码重复率在 1% 以内。dependency-cruiser 禁止循环和领域层反向引用界面，import-linter 禁止适配器依赖路由。
- `./run verify` 串行运行上述四组。push 和 PR 执行同样检查并保存覆盖率报告。每周在独立分支检查依赖更新，重建锁后从干净环境复验。每月复核覆盖率基线、重复代码和临时库恢复测试。回滚代码用 git revert，远端任务写入需另行核对。

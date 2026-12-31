# Sekai List

面向手机的 Linear 增强前端。Vue 3 PWA 支持自定义底栏、标签筛选、任务关系、象限和进度分析。FastAPI 处理账号绑定、Linear 请求与可选的 Agent 对话。Agent 通过官方 Linear MCP 使用限定工具，SSE 按运行 ID 续传。

## 开发

在 Linux 上准备 Python 3.14.4（含 venv 和 pip）、Node 26.14.0、npm 12.2.3。根目录执行 `./run setup` 安装锁定依赖及 Chromium。缺少浏览器系统库时运行 `frontend/node_modules/.bin/playwright install-deps chromium`。首次验证执行 `./run verify`。模拟环境无需凭据。

另开两个终端从根目录启动本地应用。

```sh
cd backend && ../.venv/bin/uvicorn app.main:app --host 127.0.0.1
```

```sh
cd frontend && npm run dev -- --host 127.0.0.1
```

打开 http://127.0.0.1:5173 。连接 Linear 前可复制 backend/.env.example 为 backend/.env 并限定工作区。首次选择「创建并绑定」，使用独立测试工作区。界面操作会真实修改远端任务。不要将开发服务器暴露到公网。可选 Agent 需要兼容接口地址、模型和密钥，启用前确认允许向该服务发送任务内容。账号库和加密密钥须成对保管，对话库也可能含任务内容。禁止将这些文件加入版本库。

## 验证与维护

- `./run check` 检查 Vue/TS 类型、ESLint、Prettier、Vite 与 Service Worker 构建、Ruff 和 mypy。
- `./run test` 执行 Node 单测与离线 Python API 契约测试。c8 对 src 下 TS 的行、分支、函数门槛分别为 53.7%、78%、50.7%，不统计 Vue 模板。coverage.py 对 app 行覆盖要求 89.65%。报告位于 frontend/coverage/lcov.info 和 backend/coverage.xml。
- `./run e2e` 用 Chromium 拦截 API，验证登录和手机视图换位。后端测试另用临时目录、模拟 Linear/MCP 与 SSE，不接入线上账号。
- `./run health` 用 Knip 检查文件和依赖，Vulture 检查高置信度死代码，jscpd 限制源代码重复率在 1% 以内。dependency-cruiser 禁止循环和领域层反向引用界面，import-linter 禁止适配器依赖路由。
- `./run verify` 串行运行上述四组。push 和 PR 执行同样检查并保存覆盖率报告。每周在独立分支检查依赖更新，重建锁后从干净环境复验。每月复核覆盖率基线、重复代码和临时库恢复测试。回滚代码用 git revert，远端任务写入需另行核对。

## 可选的 /go 编排接入

当前端和 API 可访问同机编排服务时，可为 API 设置 GO_CONTROLLER_DB 为编排层初始化的 SQLite 绝对路径。默认关闭。库与本机目录仅供受信任的服务账号访问，禁止放在静态目录或跨主机共享 SQLite。API 核对登录会话与控制器登记的工作区、本人身份，目录信息不写入浏览器缓存。更换账号后重新登录。

在「设置 → 项目设置」选择项目，填写 GitHub HTTPS 仓库或编排主机上的绝对目录。Git 须填写基准分支，远端可访问性在首次创建工作树时确认。普通目录由多单共用，注意文件冲突。未绑定和无项目的工单各自保留工作目录。更改绑定后按同单提示新发选择命令。

清单与评论区共用运行快照，前台运行中约每 5 秒刷新，空闲约 15 秒。上下文百分比是估算值。断网恢复只读状态，勿为刷新而重复发送命令。

## 手动发布

在 Actions 中确认 dev 最新提交的 CI 成功，并由运维端单独审核和暂存同一提交的发布包。在手机浏览器打开 Actions → Production → Run workflow，选择 dev 并运行。只接受指定发布人的手动请求。私有部署服务核对提交、批准记录和工作流，串行切换并健康检查，按本次运行编号回报结果。超时请先核对实际版本。推送不会自动部署，main 由本人手动合并。

跨主机接入时，API 可配置 GO_CONTROLLER_SOCKET，指向经 SSH 转发的私有 Unix 套接字。套接字两端目录只允许服务账号访问。控制器只接收服务端会话中的工作区与用户标识及项目参数，核对本人后在本机操作库。转发不可用时返回 503。

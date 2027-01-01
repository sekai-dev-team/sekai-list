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

清单与评论区共用命令动态。工单状态由 Linear 单独维护。等待执行、准备环境、正在执行、正在提交结果、已完成、执行失败分别对应 Queued、Preparing、Running、Delivering、Completed、Failed。计时从原评论创建到交付结束，包含等待和回写。完成后收起，只在控制器返回确切回复 ID 时显示总用时。缺少原时间的旧记录不推算。执行器成功提交求助也算完成。仅确认未执行时可将原命令填入空草稿，检查后手动发送。结果不明请先核对回执。

私有控制器需同时提供 /query 的命令快照（stage、command、origin、serverTime、ended、receipts、queued、retryable、uncertain）和 /events 的 change 与 alive 行。时间均为 Unix 秒，receipts 用正式评论 ID 索引耗时。经私有套接字传递本人身份，浏览器使用会话头接收 /go/events 的 SSE 失效通知并重新读取 /go/activity。断线或回到前台后读取最新快照，30 秒轮询兜底。请关闭代理缓冲，检查首帧及心跳。旧版控制器不展示新动态。

## 自动发布与重试

指定发布人推送到 dev 后，CI 在 GitHub 托管环境执行完整验证，并上传带提交 SHA 和尝试编号的前端 dist、后端 app 和依赖锁，保留 14 天。首次 CI 成功后，独立的 Production 工作流自动等待私网服务拉取并全量发布。无需暂存或点击批准。main 仍由本人手动合并，其他分支、PR、取消、失败和重跑不发布。Actions 中可能出现跳过的 Production 记录。

私网服务仅接收本库当前 dev 头对应的最新可信 push CI，核对工作流、发布人、构件归属及摘要、后端文件和线上版本祖先关系。工作流、运行依赖锁或控制器存储接口变化须先由运维复核并更新私网校验值。托管任务无内网通道和生产凭据。发布串行执行，切换前备份，切换后检查静态资源、API、访问控制和版本，失败由服务器独立恢复。每次结果记录在提交状态 production/<运行编号>/<尝试编号>。

超时先请运维核对生产版本和回退状态。临时故障修复后，由指定发布人在 Actions → Production → Run workflow 选择 dev 发起新请求，复用当前成功的原始 CI 构件。构件过期、CI 已重跑或需要回滚时，在 dev 提交新版本（回滚用 git revert），等待新的 CI。紧急恢复可由运维暂停拉取并在私网使用发布前快照，不依赖 GitHub。代码恢复不撤销数据写入。

跨主机接入时，API 可配置 GO_CONTROLLER_SOCKET，指向经 SSH 转发的私有 Unix 套接字。套接字两端目录只允许服务账号访问。控制器只接收服务端会话中的工作区与用户标识及项目参数，核对本人后在本机操作库。转发不可用时返回 503。

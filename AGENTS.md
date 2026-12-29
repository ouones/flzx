# AGENTS

FLZX — traffic forwarding panel: Go admin API + SQLite + Vite/React UI + Go agent.

## Structure

| Dir | Role | Entry |
|-----|------|-------|
| `go-backend/` | Admin API (GORM + SQLite, net/http) | `cmd/paneld/main.go` |
| `go-agent/` | Pure Go node agent (manages `realm` + `nftables`) | `main.go` |
| `vite-frontend/` | React dashboard (shadcn bridge + Tailwind v4) | `src/App.tsx` |
| `doc/` | Current FLZX guides and release changelog (VitePress) | `.vitepress/config.mts` |
| `skills/flzx-api/` | FLZX API operations skill and domain references | `SKILL.md` |

## Commands

```bash
# Backend
(cd go-backend && go run ./cmd/paneld)        # SERVER_ADDR defaults to :6365
(cd go-backend && make build)
(cd go-backend && go test ./...)

# Frontend
(cd vite-frontend && pnpm install)
(cd vite-frontend && pnpm run dev)             # host 0.0.0.0:3000
(cd vite-frontend && pnpm run build)           # tsc && vite build
(cd vite-frontend && pnpm run lint)            # eslint --fix (no typecheck command)

# Agent
(cd go-agent && go run .)

# Docs
(cd doc && npm ci && npm run dev)            # npm run build -> doc/.vitepress/dist
```

## Conventions

- **Auth**: raw JWT in `Authorization` header — **no `Bearer` prefix** (both frontend and backend).
- **API envelope**: all responses `{code, msg, data, ts}` (code 0 = success).
- **Frontend UI**: import from `src/shadcn-bridge/heroui/*`, never `@heroui/*` or `@nextui-org/*`.
- **Identity**: use FLZX everywhere (UI, logs, fixtures, documentation, configuration, env vars, system services, and nftables table `flzx_kernel`). Keep upstream attribution and license files (`README.md`, `NOTICE`, `LICENSE*`), without legacy FLYX/FLVX/flux-panel compatibility shims.
- **Tailwind theme**: `globals.css` must import `tailwind-theme.pcss` or semantic classes break.
- **Backend DB**: handlers use Repository methods, never `repo.DB()` directly.
- **GORM models**: always define `TableName()` (GORM pluralizes by default).
- **GORM tags**: no `type:jsonb` or `type:serial` (SQLite incompatible).
- **Commits**: commit under the git identity of the person you are working for — whoever makes the change is the author. Never set `user.name` / `user.email` to someone else (e.g. the repo owner) and never impersonate another contributor. Don't add AI `Co-Authored-By` trailers (e.g. `Co-Authored-By: Claude …`), and don't use an AI tool's identity as the commit author.
- **Go versions**: `go.mod` says 1.26.0 for both Go modules (`go-backend`, `go-agent`); CI and the Docker images build with pinned Go 1.27.5.

## Releases

- Before triggering a release (`docker-build.yml`, input `version`), add a `## <version>` section to `doc/changelog.md` (Chinese, user-facing, date line under the heading, a **升级** line when node agents must be upgraded) and merge it: the release notes take that section, falling back to the commit list since the previous tag (`.github/scripts/release-notes.sh`).
- Keep `doc/changelog.md`, `doc/index.md`, and affected pages in `doc/guide/` aligned with current FLZX features. The docs can be built with `(cd doc && npm run build)`; publishing the docs site is a separate action.
- When API behavior changes, update the corresponding `skills/flzx-api/references/` files. Preserve the raw-JWT header, multi-user permissions, request field names, and units.
- Keep demo version strings and fixtures (`vite-frontend/src/demo/`) aligned with changed endpoints or UI fields. CI builds the demo with `VITE_DEMO=true VITE_BASE=/flzx/demo/` and runs `vite-frontend/scripts/demo/check.mjs`.

## Anti-patterns

- `install.sh`: `REPO` defaults to `shanyang242/flzx`. The release job rewrites `REPO`, the version and `PINNED_VERSION` in the release copy, so don't hand-edit those for a release.
- Preserve existing tests. No Vitest/Jest runner is configured; `src/pages/forward/import-format.test.ts` uses Node's built-in test API.
- Don't reintroduce `@heroui/*` or `@nextui-org/*` packages.

## Testing

- Backend: `(cd go-backend && go test ./...)` — includes contract tests in `tests/contract/`.
- Frontend: CI runs ESLint, the TypeScript/Vite build and the demo browser check; an import-format test is retained in source.
- CI runs `gofmt -l`, `go vet` and `go test ./...` on `go-backend`, `eslint .` on the frontend, and builds the backend image (amd64, not pushed).

## Build quirks

- `vite-frontend` uses `rolldown-vite` (Rust bundler), not standard Vite.
- `vite.config.ts`: build uses default minify and treeshake, no sourcemaps.
- The backend image is built from the repo root (`docker build -f go-backend/Dockerfile .`, ignore file `go-backend/Dockerfile.dockerignore`). It builds the Go backend with CGO disabled and persists SQLite under `/app/data`.
- SQLite uses `initializeSchema` to create tables on an empty volume. Restarts reuse a matching schema. Incompatible databases are left intact.
- The release workflow builds `go-agent` with `CGO_ENABLED=0` (no UPX compression) as `flzx-agent-amd64` / `flzx-agent-arm64`.
- The release also pushes the node agent image `ghcr.io/<owner>/flzx-agent` from `go-agent/docker/` with SHA256-verified `realm` pre-installed under `/etc/flzx-agent/kernels/realm/bin/`. In the container (`FLZX_AGENT_CONTAINER=1`) there is no systemd.

## Agent skills

### Issue tracker

规格和任务使用 ouones/flzx 的 GitHub Issues，详见 [跟踪器约定](docs/agents/issue-tracker.md)。

### Triage labels

使用五个默认分流标签，详见 [标签映射](docs/agents/triage-labels.md)。

### Domain docs

项目使用单一领域术语表和架构决策记录，详见 [领域文档约定](docs/agents/domain.md)。

## 开发效率与代理调度

### 1. 开发前置准备

- 主代理在派发依赖环境的任务前，确认所需的依赖、工具能力、网络、测试账号、数据、预览版本及可用资源。只检查本次任务需要的条件。
- 主代理统一准备可复用的测试环境，向子代理提供入口、版本、数据使用方式和已知限制。避免重复搭建服务或安装依赖。不依赖该环境的工作可并行推进。

### 2. 阻塞与上报

- 遇到环境权限不足、认证失败、凭据缺失、网络不可达、MCP 不可用或工具能力不足时，子代理立即向主代理报告受阻步骤、关键错误和影响范围。需要用户提供资源、权限或配置时，主代理及时告知用户。
- 不得绕过鉴权。未经主代理确认，子代理不得自行搭建复杂替代方案或改变既定测试方式。涉及全局配置或对外开放服务时须取得用户明确授权。
- 同一问题连续两次尝试没有有效进展，停止该方向并上报，重新评估方案。环境阻塞无需等到第二次才报告。继续完成不受影响的工作。

### 3. 测试分级与回归范围

- 实现子代理优先补充能复现问题的测试，只跑受影响功能的定向回归。主代理统一安排集成检查，避免每个子代理重复执行全量测试、完整构建和浏览器综合验收。
- 测试准备可与开发、审查并行。主体开发、代码审查及集中修复完成后，冻结候选提交，再统一执行正式综合验收。
- 验收期间如有变更，按实际影响范围补测。复用证据时记录对应提交、覆盖范围及适用条件，不能将旧版本结果计为新版本实测。

### 4. 产品经理参与及人工验收

- 页面布局、地图、可视化、动画和复杂交互应尽早提供可操作预览。核心体验可用时就交给产品经理确认，避免在未确认的方案上大量追加开发。无关工作可继续并行。
- 优先核对用户实际看到的结果。例如地图应在默认和放大后检查标记与真实地理位置，不能仅凭投影计算或点击命中测试通过就判定位置正确。
- 工具无法可靠验证的项目直接交给产品经理人工验收，提供预览入口、最短操作步骤和预期结果。真机触控、双指缩放、设备原生行为和主观体验不反复尝试用模拟替代。

### 5. Code Review 与修复范围

主代理分别核对工程规范和产品规格，汇总、去重、核实发现后分级处理。

| 优先级 | 典型问题 | 处理方式 |
| --- | --- | --- |
| P0 | 安全、越权、数据丢失、核心功能不可用 | 必须修复并复验 |
| P1 | 明确功能错误、规格偏差、重大体验问题 | 必须修复并定向回归 |
| P2 | 局部性能、冗余代码、次要体验问题 | 集中处理，避免逐项启动修复任务 |
| P3 | 命名偏好、潜在优化、非必要抽象 | 记录建议，不阻塞交付 |

修复后优先复审变更范围和原问题。没有新的重大风险时，不重复完整审查周期，不为低风险建议引入额外重构。

### 6. 子代理任务与进度管理

- 每次派单明确范围、输入资料、交付物、验收标准和停止条件。优先传递文件路径、提交和交接记录，避免重复探索。避免单个代理同时承担大规模开发、环境排障、综合验收和文档整理。
- 子代理在关键阶段保存已完成工作、验证证据、阻塞和剩余步骤。上下文过长、长时间没有有效进展或重复排查时，主代理及时干预，必要时保存现场并由新代理接手。不要仅因耗时长中断仍在有效推进的任务，也不要因更换代理重复已完成工作。

### 7. 资源与成本控制

- 根据 CPU、内存、磁盘、临时目录和网络条件安排并发。资源受限时错开高负载构建、依赖安装、全量测试及浏览器任务。
- 复用已有脚本、依赖、构建产物和测试数据。保留必要日志，向代理传递关键错误、结果摘要和证据位置，避免重复输出大段日志。

### 8. 交付与质量判断

- 分别说明开发完成、自动化验证、人工验收和可合并状态。最终报告区分通过、失败、跳过、未验证和已知风险，明确标注合成事件、模拟视口和真机操作。
- 用户反馈与测试结论冲突时，优先核对实际体验，重新评估相关验收结论。核心产品目标未满足时，不以通过的测试数量代替产品验收。

## 浏览器与视觉验收

- 浏览器操作、自动化浏览器测试、视觉验收和截图默认统一使用远程 Camofox MCP。主代理派发涉及浏览器的任务时，必须把本节约束明确传给子代理。
- 未经用户明确授权，禁止在开发服务器启动 Playwright、Chrome、Chromium、Firefox 等本地浏览器或无头实例，也不得执行会自动启动浏览器的脚本，包括 Playwright E2E 和 `vite-frontend/scripts/demo/check.mjs`。可阅读脚本，将场景转为远程操作。非浏览器单测、静态检查和纯构建可在本机执行。
- 优先确认远程浏览器能访问当前版本的授权预览及所需数据。远端不能直接访问开发机的 `localhost`。不得擅自修改全局 MCP 配置、公开后台或暴露敏感数据和凭据。
- 远程浏览器不可用时立即报告，不得自行回退本地浏览器。缺少所需能力时列入人工验收清单，继续无需浏览器的检查。

# 验收报告

本页记录 FLZX 1.1.1 2D 全球链路验收（#24 / #31）、1.1.1 综合验收（#18，父规格 #12）以及 1.1.0 转发网络可视化与延迟验收（#9）的历史基线与实测。

## 2D 全球链路综合验收（#24 / #31）

### 交接修复复验（当前实现分支）

执行日期：2026-12-29。复验基线为集成 `feat/pacific-world-map-24` 提交 `515ccc52ba6cd0d00f044e83cd524bb488e3110b` 加交接补丁 `review-fixes.patch`，并在其上补充同地区避让标记、密集线路徽标的细引线，以及地图测试与文档计数。本节只记录本分支实际执行的非浏览器与隔离后端验证；浏览器端到端、远程 Camofox 与四态截图尚待最终统一验收。

- 前端：Node 22.24.0 单元测试 `113/113` 通过（命令与 CI 相同，已含 `src/components/map/**/*.test.ts` 共 21 项地图测试，其中新增避让标记与徽标引线 3 项）；`tsc --noEmit` 通过；`vite build` 通过（产出 `dist/assets/map-view-*.js`）；`eslint .` 0 error（保留 5 条既有测试文件 warning）。
- 隔离后端（仅 HTTP，无浏览器）：独立临时目录、SQLite 数据库与本机回环端口启动当前 `cmd/paneld`。首次默认启动生成 16 位随机管理员初始密码（凭据文件与 `jwt_secret` 均为 0600，日志不含密码），登录返回 `requirePasswordChange: true` 与 `Secure; HttpOnly; SameSite=Strict` 的 `__Host-flzx` 会话 Cookie；改密前管理接口返回业务码 403「请先修改默认用户名和密码」，保留 `admin_user` 或当前密码被拒绝；成功改密后删除一次性凭据文件、清理旧 Cookie 并使旧会话失效（401）。使用新用户名和新密码重新登录后 `requirePasswordChange: false`，`session/current` 与 `node/list` 成功；同一数据库与密钥重启主控后原会话仍有效；退出登录清理 Cookie 并使旧会话返回 401。另一独立库以非默认 `FLZX_INIT_ADMIN_USER` 和强密码初始化时无需强制改密，登录与 `node/list` 正常。
- 403 排查结论：浏览器接口要求 POST、唯一的 `X-FLZX-Browser: 1`、与我方同源的唯一 `Origin`，且不得携带 `Authorization`；缺少或不满足时返回 HTTP 403「请从面板页面发起请求」，来源不匹配返回 HTTP 403「不允许此请求来源」。已登录但尚未完成首次改密时，管理接口返回响应体内 `code: 403`「请先修改默认用户名和密码」；普通用户访问管理接口返回 `code: 403`「权限不足」。未确认上次中断前具体触发的是哪一条，但独立复验覆盖了上述全部分支并通过。
- 代码核对：底图、经纬网、标记、弧线与点击区域共用太平洋居中（160°E）投影；世界陆地路径按接缝裁切，单测断言香港、美国、洛杉矶、东京、北京位于陆地，太平洋／印度洋／南大西洋为海面，接缝边点与最大跨段弦长受控，香港至美国弧线连续穿过太平洋。浮卡按地图可见区域夹紧并在缩放／滚动／窗口变化时重算，卡片内点击、选字与滚动不清选；长列表可滚动到底部；减少动态效果仅保留小圆点。键盘支持标记→地区→线路逐级 Esc、Home／0 完整复位并保留原生控件交互。地区详情按圆点／菱形区分受管服务器与外部节点，外部节点同时保留域名与解析 IP；线路徽标显示独立结果数与规则数并保留状态，聚合状态与选择入口一致。转发／隧道列表旧请求不会覆盖新结果、提前结束加载或触发额外快照读取；地图几何在 `MapView` 计算一次后传给线路层与徽标层，不新增探测。
- 避让引线：同地区双标记或相邻地区标记被避让推开（偏移 ≥ 10 个地图单位）时，从标记实际中心绘制细虚线连回其真实地区锚点，锚点圆点置于标记下方；点击命中区域、触控拾取与线路端点继续使用避让后的实际标记中心。密集线路徽标避让偏移 ≥ 12 个地图单位时，从徽标连接到所属线路中点并沿用线路状态色；实测 25 条线路的密集场景偏移可达 130–200 个地图单位，搜索半径上限 520 的极端情况也始终有引线可追溯归属。
- 未在本轮执行：本地浏览器端到端、演示站浏览器检查、远程 Camofox 验收与四张截图重拍（本轮明确禁止本地浏览器，远程验证已暂停）。下文 105 项等浏览器结果属于 `515ccc5` 既有基线，不代表当前修复分支；当前分支的浮卡、缩放、键盘、引线和四态文档需在最终统一验收中通过远程 Camofox 对授权预览复验。

### 515ccc5 基线验收记录（历史）

执行日期：2026-12-29。验收基线为本地集成 `feat/pacific-world-map-24` 提交 `bc0c3972a55c2e48e050ebe4466f0b6ef0697d45`，交付分支 `feat/pacific-map-31-closeout`。受控浏览器数据、生产前端构建、临时数据库和日志均在 `/home/agent/.tmp/flzx-map-31` 与独立端口（前端 `13131`、后端 `16331`）运行；工作树清理后，四态截图保存在 `doc/screenshots/`，本报告保存在 `doc/guide/acceptance.md`。

### 结论

需求范围内的四页、明暗主题、触控与键盘、密集／无数据、跨太平洋线路、权限与搜索、原管理流程和无额外探测均通过，**通过验收**，未发现需要修改业务代码的阻断项。本轮只移除了 3D 页面遗留且生产代码已无引用的 `components/globe/flag-layout.ts` 及其单测，并同步使用指南、版本说明、演示检查与版本号；没有新增接口、数据库字段或独立小样／场景切换器。存在真实限制见文末。

### 四态截图与对照基准

四张截图均由成品前端生产构建（`vite build` 后的 `dist/`）配合受控浏览器接口数据实际渲染，视口 `1440×635`，示例数据为 7 台受管服务器、6 个地区、1 个外部节点（美国）、10 条跨地区线路；页面无异常，默认 0 条线路、7 个标记，选中香港仅显示 4 条关联线路（`HK>JP`、`HK>SG`、`HK>US`、`US>HK`），全部线路显示 10 条且 `HK>US` 路径无 `NaN`、几何连续。

| 状态 | 实际成品截图 | 产品确认基准图 |
| --- | --- | --- |
| 默认 | [`doc/screenshots/pacific-map-default.png`](../screenshots/pacific-map-default.png) | `/home/agent/flzx-shots/overview.png` |
| 悬停香港 | [`doc/screenshots/pacific-map-hover-hk.png`](../screenshots/pacific-map-hover-hk.png) | `/home/agent/flzx-shots/hongkong.png` |
| 选中香港 | [`doc/screenshots/pacific-map-selected-hk.png`](../screenshots/pacific-map-selected-hk.png) | `/home/agent/flzx-shots/routes.png` |
| 显示全部线路 | [`doc/screenshots/pacific-map-all-routes.png`](../screenshots/pacific-map-all-routes.png) | `/home/agent/flzx-shots/all.png` |

实际界面与基准图的偏差及原因（基准图尺寸同为 1440×635，均为独立卡片；正式名称、分组和状态按 #24 为准）：

| 项目 | 基准图 | 实际成品 | 说明 |
| --- | --- | --- | --- |
| 页面外壳 | 只有居中地图卡片（约 1320×584） | 保留左侧导航、页面标题、刷新／设置按钮、DB-IP 署名，地图卡片约 1102×471 | 实际页面是管理台内嵌组件，不与基准独立小样布局一致 |
| 卡片标题栏 | 图标 + 18px「全球链路」+ 次行统计；复位、显示全部线路、收起地图在标题栏 | 单行「全球链路 7 台服务器 · 6 个地区 · 1 个外部节点」；标题栏有显示全部线路、收起地图，复位为地图右上角「↺ 复位」按钮 | 信息一致，排版与复位位置不同 |
| 图例 | 地图左下角两项：服务器地区、外部节点 | 地图上方独立状态栏：服务器地区（全部在线／部分离线／全部离线）、外部节点、成功／失败／无有效结果／暂停／混合 | 按 #24 增补在线与线路状态文字，位置由画布内移至画布上方 |
| 地区命名与计数 | 城市名：香港、东京、新加坡、洛杉矶、法兰克福、悉尼；计数「2/2」「1/1」 | 正式国家／地区名：香港、日本、新加坡、美国、德国、澳大利亚；计数「在线 2/2」「在线 1/1」 | 按 #24 使用国家或地区级定位与名称，服务器原名仍在浮卡与列表 |
| 右侧列表结构 | 单一「地区列表 6」 | 「选择地区或线路」+ 可折叠「服务器地区 6」与「外部节点地区 1」（美国 · 1 个主机） | 按 #24 区分受管与外部节点两组；美国同时出现在两组 |
| 悬停浮卡 | 「香港 HK · 共 2 台」，两行服务器带绿点在线 | 「香港 · 2 台服务器 · 全部在线」，两行服务器「香港 · BGP／香港 · CMI」+ 文字「在线」 | 状态同时提供文字；不显示「HK」代码行 |
| 选中状态 | 顶部开关旁无筛选条，右侧列表保留并高亮香港，底部「已筛选香港 · 4 条线路 · 点击空白恢复」，弧线无延迟标签 | 增加「地图筛选 香港 · 清除地图筛选 ×」条；右栏两组列表下追加可滚动地区详情与相关线路；弧线显示「61 ms」「2 条线路」「35 ms」标签，无关节点与线路弱化 | 交互信息等价且提供逐级明细；4 条线路数量一致 |
| 全部线路 | 10 条无标签弧线，底部「显示全部线路 · 10 条 · 悬停查看入口出口」 | 10 条线路在弧线中点显示延迟／线路数标签，状态栏显示图例，底部提示「点击地区圆点或线路筛选」 | 线路条目与数量一致；标签便于直接读值，悬停仍提供名称与起止点 |
| 标记与底图 | 浅灰陆地、细海岸线、淡经纬网、绿色圆点与琥珀菱形 | 同一配色、投影与太平洋中心（`data-map-center=160`），标记带水波纹 | 地图容器更窄使标记相对画布占比略大；香港圆点与浮卡位置按实际投影一致 |
| 选中时右栏高度 | 列表完整显示 | 1440×635 下右栏在分组下方显示地区详情，需要栏内滚动查看全部 4 条线路和服务器 | 面板 `max-height` 与地图等高并支持滚动，较大视口更宽裕 |

### 综合验证与实测结果

以下结果均为本轮实际执行：

- 后端：`gofmt -l .` 无输出，`go vet ./...` 通过，`go test ./...` 全部包通过（总耗时约 3 分 41 秒，含契约测试与 200 段／万段相关既有测试）。本轮未改后端逻辑，未重新执行隔离 Realm 计费与真实 1.1.0 升级脚本，沿用 1.1.1 基线结果。
- 前端：`tsc --noEmit` 通过，`vite build` 通过（5.20 秒，产物含 `map-view-*.js`），ESLint 0 error（保留 5 条既有测试文件 warning）。Node 单元测试 `98/98` 通过（含地图投影、弧线几何、模型、路径与选择测试；移除了随旧 3D 旗帜布局删除的 4 项测试）。
- 在线演示：`VITE_DEMO=true VITE_BASE=/flzx/demo/ vite build` 通过，`node scripts/demo/check.mjs dist-demo` 输出 `demo ok: 7 admin + 3 user pages`。检查新增断言：管理端地图中心 160 且无 canvas、5 个受管圆点与 HK／US 两个同地区外部菱形均可见且不重叠、5 条线路精确为 `CN>HK,CN>JP,CN>SG,CN>US,HK>US`、`CN>US` 弧线穿过太平洋中心且坐标有效。
- 浏览器端到端（成品生产构建静态服务 + 真实后端，端口 `13131`／`16331`）：常规组 **105/105** 通过（447.60 秒），包括 API 与导航、完整路径、外部节点与无额外探测、同地区无小环、权限、大快照、IX、目标标签，以及本轮地图 31 项：`test_pacific_map.py` 6 项、`test_pacific_map_routes.py` 4 项、`test_pacific_map_selection_29.py` 3 项、`test_pacific_map_touch.py` 4 项、`test_map_markers_26.py` 4 项、`test_pacific_map_filtering_30.py` 4 项、`test_pacific_map_24_closeout.py` 6 项。首次强制改密组 **13/13** 通过（75.40 秒）。
- 重点复跑（生产预览数据上）：拖动／缩放／相邻地区点按 4 项通过；过期、失败、暂停、混合、共享探测和独立同值结果由线路状态与选择用例覆盖通过；清选开关恢复及管理列表保存／排序与可见刷新交错的 6 项全部通过，覆盖 `forward/update`、`tunnel/update`、`node/update-order`、`tunnel/update-order`、`forward/update-order` 旧响应晚到不覆盖新名称或新顺序。
- 无额外探测：`test_admin_four_page_filters_external_scenario_without_extra_probe` 在概览、服务器、隧道、转发四页筛选和切换后断言 `network/refresh` 与 `network/snapshot` 计数不变；`test_issue29_keyboard_equivalence_probe_identity_and_parent_members` 与 `test_route_toggle_defaults_refresh_and_preserves_search_and_selection` 验证地图操作、复位、保留搜索及探测身份去重。
- 文档：`doc && npm run build`（VitePress，最终树 42.90 秒）通过，四态截图已加入 `doc/guide/preview.md`，指南与更新日志已更新。

### 验收条件对应

- 四态与地区命名／分组／状态：四张实际截图、上表偏差说明和受控数据指标；地区名、在线／外部两组、纯外部地区点选与同地区双标记避让由 `test_map_markers_26.py`、`test_pacific_map_selection_29.py`、`test_pacific_map_routes.py` 验证。
- 明暗主题、键盘、手机缩放点按：`test_map_theme_readability_and_reduced_motion` 检查浅色／深色对比度与减少动态效果；`test_issue29_keyboard_equivalence_probe_identity_and_parent_members`、`test_globe_flags.py::test_keyboard_same_region_region_flag_related_line_and_escape` 覆盖聚焦、确认、Esc 与逐级返回；`test_pacific_map_touch.py` 4 项覆盖 320／390 宽手机双指缩放、单指拖动、滚动页面、拖动结束不误选、香港／台湾／日本／韩国相邻标记点按、复位与列表替代操作。
- 线路与返回：`test_pacific_bidirectional_routes_arrows_endpoints_and_hover`、`test_route_status_styles_legend_and_aggregation`、`test_route_endpoints_follow_actual_managed_and_external_markers` 验证跨太平洋连续弧线、双向错开、箭头、端点与标记中心一致、悬停转发名和状态样式；`test_issue29_selection_priority_blank_reset_back_same_region_and_search` 验证空白清选、复位、恢复开关与逐级返回。
- 密集、无数据、未定位、同地区、混合与去重：`test_issue26_dense_us_dual_markers_long_scroll_and_groups`（3 台受管 + 20 个外部节点只画两个标记、浮卡滚动、两组计数、同主机多端口去重与最后引用移除）、`test_issue26_pure_external_domain_addresses_and_last_reference`、`test_map_remains_usable_without_locatable_nodes`、`test_unlocated_external_nodes_stay_in_details_and_filter`、`test_issue29_filter_first_aggregation_marker_colors_and_details`（共享探测、独立同值结果、暂停、过期、失败、离线、同地区不画环、端口互联不增线路）。
- 权限、搜索与管理回归：`test_map_counts_respect_visible_permissions_on_four_pages`、`test_issue26_visible_scope_and_revocation_hide_members`、`test_issue30_admin_four_pages_intersection_path_and_unlocated`、`test_issue30_detail_jumps_respect_role_and_external_boundary`、`test_issue30_line_parent_selection_invalidates_after_member_removal`、`test_issue30_normal_user_revocation_and_path_context_sync`，以及完整路径、计费、转发配置、端口互联、IX 入口标签和用户权限既有用例全部通过。

### 真实限制与未覆盖项

- 地图浏览器用例使用受控 API 数据驱动真实成品页面；完整路径、权限与主控真实接口另由同轮 `test_api.py`、`test_dashboard.py` 和 Go 契约测试覆盖，但未在多台真实公网节点集群上重复截图。
- 演示站数据仍为 6 台服务器／5 个地区／2 个外部节点，与四态截图的 7／6／1 受控数据不同，但两者都覆盖同地区受管圆点与外部菱形避让、跨太平洋线路和纯外部目标；演示检查已锁定其精确线路与几何。
- 手机、触控与键盘验证运行在 headless Chromium 的 320／390 宽触摸上下文和桌面键盘事件，未覆盖真实低端手机、Safari／Firefox 内核与长时间运行；`doc/guide/preview.md` 原有 1.1.0 桌面／手机界面截图未重拍，只新增本轮地图四态截图。
- 拖拽排序与陈旧刷新交错通过受控延迟响应复现并通过，未在真实慢网络上重复压力测试；超大规则集仍受既有单次 200 条渲染上限和快照建模开销约束，本轮未重跑 100／1,000／10,000 段负载测量。

---

## 1.1.1 综合验收（#12 / #18）

执行日期：2026-12-28。验收基线为本地集成分支 `feat/forward-network-1.1.1` 提交 `adabad165fe73ddaacf42b53add70f3fa1f4363e`，交付分支为 `test/persistent-upgrade-compat`；旧版对照使用仓库中的实际 `1.1.0` 标签 `240ff80e074740e6ca827da739b12acd7a20a578`。所有升级、重启、计费和浏览器验证都在临时数据库、临时工作目录及隔离命名空间中执行，没有修改生产数据或服务。

### 结论

1.1.1 的综合场景通过，没有发现阻断发布的范围内缺陷；验收期间修复了在线演示把非入口受管服务器误判为外部节点的问题并补充回归。本轮为**有条件通过**：

- 完整 IX 场景 `120(HK) → 160(JP)` 与 `150(SG) → 50(US)` 在桌面和手机浏览器均显示四面旗帜、两条真实线路、两台受管服务器和两个外部节点；标记后两条路径合并并可追踪、解除后分开，地球始终只画两条真实线路，不新增互联段或规则卡片。相关用例见 `tests/e2e/test_ix_acceptance.py`，既有 E2E 继续覆盖多对一、权限隔离、密集地区旗帜、分组、表格、排序、搜索、筛选、暂停、自动串联和延迟展示。
- 使用实际 `1.1.0` 标签构建的旧主控创建持久数据，再由当前主控在同一 SQLite 文件上升级、重启：23 项检查全部通过（`tests/acceptance/results/upgrade-from-1.1.0.json`）。升级后无需重新保存规则即显示四地区、两台受管服务器和两个外部节点；原有表数据、浏览器会话、转发流量/计费字段和延迟设置保留；普通账号看不到隐藏配置，也不能越权读取候选或写入/解除标记；标记在重启和改名后保留，解除后规则、探测结果、流量及计费不变。
- 真实路由契约测试证明标记和解除不触发额外探测命令（标记前 2 条 `TcpPing`，标记前后数量一致），并且 `forward/list`、`user/package`、快照段、节点、外部节点和探测结果在标记前后逐字段一致。隔离 Realm + 真实 `paneld` + nftables 计费验收对当前构建、1.1.0 旧 Agent 和 1.0.6 旧 Agent 均通过 11 条流量场景与端口互联前后对照（`port_link.ok: true`、`failures: []`），结果为 `tests/acceptance/results/panel-billing.json`、`panel-billing-old-agent-1.1.0.json`、`panel-billing-old-agent-1.0.6.json`。
- 后端 `go vet ./...` 与 `go test -count=1 ./...`、节点 Agent `go vet ./...` 与 `go test -count=1 ./...` 全部通过。前端 ESLint 0 error（保留 5 条既有测试文件 warning）、生产构建通过、Node 单元测试 `87/87` 通过、离线演示检查输出 `demo ok: 7 admin + 3 user pages`；VitePress 文档构建通过。
- Playwright 正常组 `56/56` 通过（原 54 项加上完整 IX 桌面/手机两项），首次强制改密组 `13/13` 通过。

### 评审修复复验（#12 / #15 / #17，基线 `3ae85f5`）

修复分支 `fix/port-link-review-fixes` 复核了端口互联标记的写入一致性、权限泄露和确认陈旧问题：

- 创建标记在主控事务内基于完整真实图（含其他账号隐藏规则、自动衔接和标记）校验，并用既有 `forwardUpdates` 保存标记和 `forwardPortMu` 协调写入、DNS 预取与配置变更；并发互指、隐藏账号回路、隐藏自动衔接、普通用户创建前所有权变化均拒绝且不落库。解除在保存标记持有期间拒绝执行，避免配置下发失败回滚时复活已解除关系；隧道更新也持有受影响规则的保存标记。
- 快照保留自动边，压制会与自动边成环的合法手动标记；纯自动环仍按原语义展示。普通用户候选不再受隐藏标记影响，未知与越权解除统一返回「端口互联标记不存在」，创建遇到隐藏目标冲突返回中性提示。
- 确认标记时携带当前目标 `upstreamTarget` 与入口 `downstreamEntryAddress` 身份；目标同下标替换、目标分支被删除、入口地址变化或所选入口端口已不存在时均返回重新选择提示，弹窗刷新可选项后需重新确认；旧请求省略身份字段时保留原有「不存在」错误。API 参考、用户指南、在线演示与浏览器/契约测试已同步。
- 补充复核：普通账号遇到不可见的已有标记、自动衔接或循环冲突时统一返回不分类的「无法标记这两个端口」，管理员或当前权限可直接观察到的标记/自动衔接/循环冲突保留具体原因；判断仅复用已加载的完整快照，不额外加载全图。契约测试逐一覆盖三类隐藏冲突，浏览器与契约测试覆盖删除目标和入口端口变化后的重新选择。

实测（2026-12-28，基线 `3ae85f5`）：后端 `gofmt -l .` 为空、`go vet ./...` 通过、`go test -count=1 ./...` 全量通过（含新增端口互联契约、并发、回滚窗口、所有权重校验、隐藏冲突中性与快照环压制测试）；前端 `pnpm run build`、ESLint 检查通过；Node 单元测试 `87/87`；离线演示输出 `demo ok: 7 admin + 3 user pages`。使用仓库 `/tmp/e2e-venv` 实跑正常组 58 项全部通过（含新增陈旧目标/入口重新选择浏览器用例和完整 IX 桌面/手机场景）。本轮未重新执行隔离 Realm 计费与真实 1.1.0 标签升级脚本，沿用既有基线结果；标记与解除不修改规则、探测、流量和计费的行为由真实路由契约测试复跑覆盖。

### 完整 IX 场景与浏览器回归

新增 `tests/e2e/test_ix_acceptance.py` 覆盖：

- 管理员桌面：地球显示 `2 台服务器 · 4 个地区`、`2 个外部节点`、四个地区旗帜、`HK>JP 31 ms` 与 `SG>US 57 ms`，且不存在 `JP>SG` / `JP>US`；完整路径初始为两条「入口 → 落地」。弹窗说明文案、自动带入 `198.51.100.12:20001`、按入口 IP 搜索、取消不保存、确认后合并为两张卡片的「入口 → 落地」且保留原两段延迟；互联图标详情显示方向、地址和「此段转发由外部服务提供，已手动标记。」；分组搜索、表格视图继续可用；解除时取消保留、确认后恢复两条路径，地球在标记前后始终只有两条真实线路。
- 手机（390×844，触摸）：四面旗帜均可见且触控区域不小于 44px，线路延迟可读；标记后路径纵排、无横向溢出，地球仍保持两台服务器/四个地区和两条线路。
- 其它 Spec 行为由现有 E2E 回归覆盖并在本轮完整重跑：多对一和共享下游追踪（`test_forward_network.py`）、权限隔离（`test_user_permissions.py`、`test_network_external_details.py`）、密集地区旗帜与背面隐藏/旋转/复位（`test_globe_flags.py`、`test_network_globe.py`）、分组/表格/排序/搜索/筛选/暂停/自动串联/延迟状态（`test_forward_network.py`、`test_network_globe.py`、`test_network_review_regression.py`）。
- 本轮修复：演示站管理员地球曾把 3 台仅作为规则目标、未作为隧道入口的受管服务器误算成外部节点（显示 5 个外部节点）；现按管理员可见全部受管服务器、普通用户只含入口节点的范围构图，演示检查锁定 `6 台服务器 · 5 个地区 · 2 个外部节点` 并覆盖标记/解除流程（`vite-frontend/scripts/demo/check.mjs`）。

### 从实际 1.1.0 标签的持久升级、重启与权限

复跑命令：`tests/acceptance/run_upgrade_1.1.0.sh tests/acceptance/results/upgrade-from-1.1.0.json`。脚本用 `git archive 1.1.0` 构建旧主控，经旧主控真实 API 创建两台节点（自动 HK 与手动 SG 归属地）、两条隧道、普通用户及两条规则，并写入持久会话、流量计费字段、统计行和延迟设置，再停止旧主控并由当前主控在同一 SQLite 文件上启动和重复重启。默认使用仓库自带四地区样例 MMDB，保证结果可重复。

证据文件 `tests/acceptance/results/upgrade-from-1.1.0.json` 中 23 项检查全部为 `true`，关键事实：

- 升级前后 `schema_version` 均为 `12`；启动自动创建 `forward_port_link` 表；升级前已有的 `node`、`tunnel`、`chain_tunnel`、`user`、`user_tunnel`、`forward`、`forward_port`、`vite_config`、`statistics_flow` 行逐字段完全一致。
- 1.1.0 快照中 `externalNodes` 为空；升级后未编辑规则即出现两个外部节点 `198.51.100.12`（JP/日本/端口 20001）和 `198.51.100.33`（US/美国/端口 40001），地区集合为 `HK`,`JP`,`SG`,`US`，`nodes` 仍为两台受管服务器，段仍为两条 `terminal`，没有推断 `160 → 150` 中间线路。
- 升级前保存的普通用户浏览器会话升级后仍有效；升级前后规则 `inFlow/rawInFlow` 与用户套餐 `inFlow/outFlow: 777/888`、延迟设置 `latency_auto_enabled=false`、`latency_check_interval_seconds=240` 均保持。
- 另一无授权普通用户快照为可见范围且不含任何隐藏节点、段或外部节点；读取候选、跨规则创建和删除标记均被主控拒绝。规则所有者可看到候选并创建标记，普通用户不能越权解除。
- 标记在保存后、主控重启后和规则改名后保留；解除后路径分开，`forward`、`forward_port`、`statistics_flow`、用户套餐及快照探测结果与标记前完全一致。

### 标记前后规则、探测、流量与计费对照

- 契约测试 `go test ./tests/contract -run TestNetworkPortLinkAcceptanceNoRuleProbeTrafficOrBillingChanges -v -count=1` 使用真实路由、SQLite、样例归属地库和会记录命令的模拟节点 WebSocket：先对两条规则执行单段刷新（产生 2 条 `TcpPing`），标记创建后等待检查没有新增探测命令；快照 `results`、`segments`、`nodes`、`externalNodes`、`forward/list`、`user/package` 的 JSON 序列在标记前后和解绑后均完全相同。
- 隔离 Realm 计费脚本在原有 11 条流量场景后，对真实 nftables 计数、落地连接统计、规则列表、用户套餐和快照结果进行标记前后对照，并再次在解除后对照；当前构建、1.1.0 旧 Agent、1.0.6 旧 Agent 三份结果的 `port_link.ok`、`rules_probes_traffic_billing_unchanged` 和 `unmark_unchanged` 均为 `true`。

| 验收对象 | 手动刷新 p50 / p95 | 普通/零/单向倍率2/双向原始 in/out | 配额场景原始 in/out | 端口互联对照 |
| --- | --- | --- | --- | --- |
| 当前构建 | 4.04 / 5.62 ms | 1320/1216；1320/1216；1320/1216；1320/1216 | 616540 / 616436 | 通过 |
| 1.1.0 Agent（标签 `1.1.0`） | 3.53 / 4.39 ms | 同上 | 616020 / 616332 | 通过 |
| 1.0.6 Agent（`1201cc7`） | 3.31 / 5.05 ms | 同上 | 616384 / 616332 | 通过 |

当前构建的计费倍率结果保持：普通计费 1320/1216、零倍率计费 0/0 且保留原始流量、单向倍率 2 为 2640/2432、双向为 2640/2432；共享上游 1/2 为 820/716 与 1020/916、共享下游 1840/1632；PROXY v1 为 2268/270；关闭下游上游 316/216、下游 264/164；Alice 套餐 11024/8198、Bob 616540/616436 且 `overQuota: true`，配额规则暂停后 nft 计数清零。手动刷新仍为前 30 次成功、第 31 次 429。三份结果均 `ok: true`、`failures: []`。

### 旧 Agent 兼容性与文档演示

- 1.1.0 与 1.0.6 的节点助手均从实际源码基线导出，只编译旧版节点助手并连接当前主控，在隔离 netns/Realm 2.9.6/nftables 下完成全部上报、计费、配额、延迟和端口互联场景，无需升级 Agent。
- 更新了 `doc/index.md`、`doc/guide/forward.md`、`doc/guide/servers.md`、`doc/guide/upgrade.md`、`doc/guide/preview.md`、`doc/changelog.md`（1.1.1 外部节点、旗帜与端口互联说明）、`skills/flzx-api/` 参考（快照 `externalNodes`、目标字段、权限边界、端口互联响应与无副作用说明）以及 `tests/acceptance/README.md` 复跑命令。
- 在线演示同步加入旗帜、外部节点明细和端口互联标记/解除流程检查；`doc && npm run build` 通过。

### 未覆盖项与风险（1.1.1）

- 浏览器 E2E 的完整 IX 与界面回归使用模拟 API；真实主控的鉴权、持久升级、重启、权限裁剪由升级脚本、契约测试和隔离计费脚本覆盖，二者互补但不等同于多台真实公网服务器集群。
- 升级脚本的四个地区使用仓库样例 MMDB 做确定性映射；实际部署的地区显示依赖随镜像打包的 DB-IP Country Lite 数据。验收未访问外网查询 IP，也未修改生产数据库。
- 旧 Agent 兼容性通过复用真实上报与 `kernel.Manager` 的 Go overlay 节点助手在隔离 netns 中验证，不是完整 systemd/Docker 生产安装；升级脚本中为让旧主控允许创建规则将节点状态置为在线（无实时节点连接），节点实时行为由隔离计费与旧 Agent 用例单独验证。
- 密集旗帜、触控、主题与旋转在 headless Chromium 桌面/手机视口验证，未覆盖真实低端手机、不同浏览器内核和长时间运行；`doc/guide/preview.md` 沿用现有截图，未重新拍摄 1.1.1 新界面。
- 1.1.0 既有边界继续存在：完整路径/分组/表格/地球明细单次最多渲染 200 条，超大规则集快照/建模开销仍随规则数增长，跨月重置仅由可控时钟单元测试覆盖；本轮未重新执行 100/1,000/10,000 段负载测量，沿用下方 1.1.0 基线数据。

---

## 1.1.0 验收基线（历史）

本报告记录 FLZX 转发网络可视化、完整路径与分段延迟（#1）以及性能、计费、兼容性验收与文档交付（#9）的验收结果。验收基线为 `feat/forward-network` 提交 `d81cca0`（合并 `ac1993b`），旧版 Agent 兼容基线为 1.0.6 源码 `1201cc7`。执行日期：2026-12-28。

### 结论

本轮验收的主要场景通过，但存在明确未覆盖项和容量限制，属于**有条件通过**：

- 当前面板与 1.0.6 Agent 在隔离 Realm、真实面板上报和 nftables 计费下均通过 11 条场景；手动刷新 p95 分别为 `4.12 ms` 和 `6.04 ms`，均表现为前 30 次成功、第 31 次返回 `429`。
- 8 项数据库建库、升级、重复启动与备份恢复测试通过；后端全量 `go test ./...` 与 `go vet ./...` 通过。跨月流量重置只在可控时钟单元测试中验证，未等待真实自然月切换。
- 前端生产构建和离线演示检查通过（7 个管理员页面 + 3 个普通用户页面）；Node 单元测试 `71/71` 通过；Playwright 正常组 37 项和首次改密组 13 项均取得通过结果，其中正常组首轮在宿主并发下有 2 项超时，隔离复跑 2/2 通过，大快照筛选用例另行复跑 1/1 通过。
- 共享 1 vCPU / 1.9 GiB headless 环境下，100 / 1,000 / 10,000 段热快照集中 p95 为 `4.3 / 24.3 / 333.4 ms`，分散 p95 为 `5.0 / 20.8 / 232.1 ms`；分散探测覆盖率分别为 `100% / 99.5% / 89.43%`。1,000 段热快照 p95 低于 300 ms 的初始目标达到；10,000 段集中场景超过 300 ms。
- 有界渲染把完整路径、分组、表格和地球明细单次限制在 200 条入口或成员。搜索与筛选仍按完整数据匹配，但快照生成、建模、筛选和排序仍随规则数增长；**不能把有界渲染理解为所有场景、所有设备和所有操作在超大规则集下都能无条件即时访问**。真低端设备未覆盖。
- DB-IP 署名、用户指南、接口参考和待发布更新日志已更新；VitePress 文档构建通过。

### 环境与范围

- 验收环境为共享的 x86_64 Linux 主机：1 vCPU、1.9 GiB 内存，headless Chromium；未使用真实低端手机或低端桌面设备。
- 真实链路计费验收通过 Linux user+network namespace 隔离，使用真实 `paneld`、经 SHA-256 校验的 Realm 2.9.6、复用 Agent 真实上报与 `kernel.Manager` 的节点助手，以及独立 netns 和 nftables 表；不是多台物理公网节点组成的生产集群。
- 完整路径、地球和分段延迟的浏览器场景主要使用模拟 API 响应验证界面行为；真实面板、鉴权、上报、计费、DNS/地区和延迟状态另由后端契约测试及隔离 Realm 验收覆盖。
- 负载测量使用 100 / 1,000 / 10,000 段合成快照，分别覆盖集中和分散分布；浏览器指标来自 headless Chromium，不代表真实低端设备或真实生产数据分布。
- 完整复跑命令见仓库 `tests/acceptance/README.md`；原始结果文件位于 `tests/acceptance/results/`。

### 后端：真实 Realm、面板结算与兼容性

`tests/acceptance/results/panel-billing.json`（当前构建）与 `panel-billing-old-agent-1.0.6.json`（1.0.6 Agent 源码 `1201cc7`）均满足 `ok: true`、`failures: []`。当前构建的 11 条场景结果如下：

| 场景 | 原始流量 in/out（字节） | 计费流量 in/out（字节） | 说明 |
| --- | ---: | ---: | --- |
| 普通倍率 | 1320 / 1216 | 1320 / 1216 | 倍率 1、单向 |
| 零倍率 | 1320 / 1216 | 0 / 0 | 保留原始统计，不扣套餐 |
| 单向倍率 2 | 1320 / 1216 | 2640 / 2432 | 原始字节按倍率 2 计算 |
| 双向 | 1320 / 1216 | 2640 / 2432 | 双向模式 |
| 共享上游 1 | 820 / 716 | 820 / 716 | 汇入同一下游 |
| 共享上游 2 | 1020 / 916 | 1020 / 916 | 汇入同一下游 |
| 共享下游 | 1840 / 1632 | 1840 / 1632 | 落地收到 2 次连接、1200 字节 |
| PROXY v1 | 2268 / 270 | 2268 / 270 | 落地收到 `PROXY TCP4 ...` 头，共 2039 字节 |
| 关闭下游的上游 | 316 / 216 | 316 / 216 | 上游仍可测通 |
| 关闭下游 | 264 / 164 | 264 / 164 | 下游失败 |
| 配额耗尽 | 615916 / 616124 | 615916 / 616124 | 规则自动暂停，nft 计数清零 |

补充结果：

- 用户套餐核对：Alice 计费流量 `11024 / 8198`、未超额；Bob `615916 / 616124`、`overQuota: true`，与规则计费合计一致。
- 下游关闭时：上游延迟状态 `ok`（`0.072862 ms`），下游 `failed`、`latencyMs: null`，消息为「所有TCP连接尝试都失败」；快照中的上下游状态与单段刷新一致。
- 配额耗尽后：规则状态 `0`（暂停），快照和刷新均返回 `paused`，nft 暂停前计数为 `615916 / 616124`，暂停后为 `0 / 0`。
- 手动刷新限流：连续 31 次请求中前 30 次 `code=0`，第 31 次 `code=429`；当前构建手动刷新 p50 `3.3 ms`、p95 `4.12 ms`，1.0.6 Agent p50 `4.17 ms`、p95 `6.04 ms`。
- 1.0.6 Agent（源码 `1201cc7`）同样通过 11 条场景、前 30 次成功第 31 次 `429`；其配额场景原始/计费计数为 `616332 / 616436`，关闭下游场景为 `264 / 152`，属于该次流量样本差异，均与预期一致。

复跑命令见 `tests/acceptance/README.md` 第 1 节（当前 Agent 与 1.0.6 Agent 兼容复跑）。

### 数据库升级、重启与备份恢复

以下 8 项测试通过：

1. `TestFreshSchemaRefusesUnversionedNodeWithoutChangingIt`：空库遇到未版本化旧节点表时拒绝修改。
2. `TestOpenPreservesUnsupportedForwardDatabase`：不兼容旧转发库保持原样并拒绝打开。
3. `TestOpenCreatesOnlyCoreSQLiteTables`：空库只创建当前核心表。
4. `TestOpenRestartsCurrentSchemaAndRejectsDifferentVersion`：重复启动复用当前结构，拒绝不兼容版本。
5. `TestUpgradeV12NodeProtocolBlock`：旧库补充协议屏蔽字段，重复启动保留业务值。
6. `TestUpgradeV11WithBusinessRowsAndRevokedSessions`：v11 业务数据、计费数据和撤销会话在升级及重启后保持正确。
7. `TestUpgradeV12NodeCountryOverride`：手动归属地字段升级、重复打开和值保留。
8. `TestBackupRestorePreservesForwardNetworkData`：备份恢复保留节点手动地区、协议屏蔽、转发计费数据和延迟检测设置。

后端全量 `go test -count=1 ./...` 通过，`go vet ./...` 无输出。复跑命令见 `tests/acceptance/README.md` 第 2 节。

**限制**：跨月流量重置与恢复仅由可控时钟单元测试覆盖，没有等待真实自然月切换，也没有在真实跨月时刻做端到端验证。

### 负载、渲染与兼容性

#### 后端热快照与探测覆盖

共享 1 vCPU / 1.9 GiB 环境、每组预热后测量 10 次：

| 段数 | 集中热快照 p95 | 分散热快照 p95 | 集中探测覆盖 | 分散探测覆盖 |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 4.3 ms | 5.0 ms | 100% | 100% |
| 1,000 | 24.3 ms | 20.8 ms | 100% | 99.5% |
| 10,000 | 333.4 ms | 232.1 ms | 100% | 89.43% |

说明：探测覆盖使用一个 180 秒周期和模拟时钟测量，集中/分散分别统计。1,000 段初始目标为热快照 p95 低于 300 ms，已达到；10,000 段集中热快照 p95 为 `333.4 ms`，说明万段场景下快照生成仍可能超过 300 ms，本版未承诺万段也满足同一阈值。10,000 段分散覆盖为 `89.43%`，且 10,000 段快照响应约 8.1 MB，不能视为所有部署都能实时处理。

#### 浏览器渲染与有界降级

生产构建结果（`tests/acceptance/results/frontend-load-production.json`）如下：

| 段数 / 模式 | 渲染 s | DOM 节点 | 规则卡片/行 | JS 堆 | 表格切换 ms | 搜索填充 ms | 地球拖动 p95 | 列表拖动 p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 集中 | 2.584 | 3892 | 100 | 11.9 MB | 439.3 | 173.8 | 26.1 | 28.2 |
| 100 分散 | 1.423 | 3892 | 100 | 11.9 MB | 400.5 | 162.4 | 24.3 | 25.8 |
| 1,000 集中 | 2.667 | 7401 | 200 | 18.2 MB | 813.7 | 191.4 | 24.1 | 42.5 |
| 1,000 分散 | 1.788 | 7393 | 200 | 18.2 MB | 848.3 | 191.3 | 23.7 | 35.3 |
| 10,000 集中 | 5.251 | 7401 | 200 | 42.1 MB | 435.8 | 163.9 | 40.0 | 20.5 |
| 10,000 分散 | 2.154 | 7401 | 200 | 39.6 MB | 352.8 | 213.0 | 17.4 | 20.6 |

开发服务器结果（`tests/acceptance/results/frontend-load.json`）同样保留在仓库中：1,000 段地球拖动 p95 为 `31.3 / 29.1 ms`，10,000 段分散地球拖动 p95 曾达到 `60.1 ms`；此前开发环境另一次记录过 1,000 段地球拖动 p95 `35.4 ms`。这些是开发环境历史测量，波动明显，不能替代生产构建或低端设备结论。

有界渲染与筛选限制：

- 完整路径、分组、表格和地球线路明细单次最多渲染 200 条入口或成员，超出时显示总数和上限提示。验证了 10,000 段时规则卡片/表格行/分组行均限制为 200 条，地球线路明细限制为 200 条。
- 搜索和筛选按完整规则/快照数据匹配；10,000 段测试中，表格和分组视图可通过搜索 `Rule 9999` 以及端口筛选定位到第 9,999 条规则并打开详情。完整路径视图一次仍最多渲染 200 条入口，筛选后超过上限时继续提示。
- 该限制只约束 DOM 渲染数量，不会减少服务端快照生成、浏览器内的快照建模、地球聚合、筛选、排序和分组计算；10,000 段下这些处理仍可能造成秒级等待和数十 MB 堆占用。未渲染的规则需要先搜索或筛选缩小范围后操作，拖动排序也只作用于当前显示的规则。
- 真低端设备、真实手机和长时间运行下的内存变化未覆盖；因此不能将 10,000 段下的有限场景通过表述为所有场景可无条件访问。

### 前端测试与演示

- 生产构建：`pnpm run build` 通过。
- 离线演示：`VITE_DEMO=true VITE_BASE=/flzx/demo/ pnpm exec vite build --outDir dist-demo` 后运行 `node scripts/demo/check.mjs dist-demo`，输出 `demo ok: 7 admin + 3 user pages`。
- Node 单元测试：`71/71` 通过。
- Playwright 正常组 37 项：首轮在宿主并发下 35 项通过、2 项超时（`test_navigate_to_forward_page` 和 `test_large_snapshot_renders_bounded_and_remains_operable`）；隔离复跑这 2 项 `2/2` 通过，大快照筛选用例另行隔离复跑 `1/1` 通过。记录时应保留“首轮 2 次超时、隔离复跑通过”的事实，不能表述为单次无并发全量通过。
- Playwright 首次改密组 13 项：`13/13` 通过。

### 文档、署名与发布说明

- 用户指南 `doc/guide/forward.md`、`doc/guide/servers.md` 补充完整路径、地球、分段延迟、手动归属地、渲染上限和筛选限制说明。
- API skill 参考 `skills/flzx-api/` 补充网络快照/单段刷新、延迟设置、地区字段、限流和渲染限制说明，并保留原始 JWT 已停用、网页会话和多用户权限边界。
- DB-IP 署名已更新到 `NOTICE`、`go-backend/geo/NOTICE.md`、用户指南和 API 参考：使用随镜像打包的 DB-IP Country Lite 2026-12（IP Geolocation by DB-IP，CC BY 4.0），运行时只读本地 MMDB，不向外部服务提交待查 IP；归属地仅表示国家或地区，不代表机房精确位置，本地库缺失或损坏时返回未知地区且不影响服务器和转发管理。
- `doc/changelog.md` 增加 `## 未发布` 章节，说明功能、升级建议、真实流量计费提示和界面限制。
- `(cd doc && npm ci && npm run build)` 通过；文档内未包含机器专属绝对路径。

### 复跑入口

完整命令与依赖说明见 `tests/acceptance/README.md`，主要入口为：

```bash
# 真实 Realm/面板结算（当前 Agent）
REALM=/path/to/realm GEO_DB=/path/to/country.mmdb \
  tests/acceptance/run_panel_billing.sh tests/acceptance/results/panel-billing.json

# 数据库 8 项升级恢复测试与后端全量/vet
(cd go-backend && go test ./internal/store/repo -run 'Test(FreshSchemaRefusesUnversionedNodeWithoutChangingIt|OpenPreservesUnsupportedForwardDatabase|OpenCreatesOnlyCoreSQLiteTables|OpenRestartsCurrentSchemaAndRejectsDifferentVersion|UpgradeV12NodeProtocolBlock|UpgradeV11WithBusinessRowsAndRevokedSessions|UpgradeV12NodeCountryOverride|BackupRestorePreservesForwardNetworkData)' -v -count=1)
(cd go-backend && go vet ./... && go test -count=1 ./...)

# 负载与前端构建/测试
(cd go-backend && FLZX_RUN_LOAD=1 go test ./tests/load -run TestNetworkSnapshotLoad -v -count=1)
(cd go-backend && FLZX_RUN_LOAD=1 go test ./internal/http/handler -run TestLatencySchedulerCoverageLoad -v -count=1)
(cd vite-frontend && pnpm run build)
(cd vite-frontend && VITE_DEMO=true VITE_BASE=/flzx/demo/ pnpm exec vite build --outDir dist-demo && node scripts/demo/check.mjs dist-demo)
(cd doc && npm ci && npm run build)
```

### 未覆盖项与残留风险

- **真低端设备未覆盖**：仅有共享 1 vCPU / 1.9 GiB 的 headless Chromium 结果；低端桌面、真实手机、不同浏览器和长时间运行的内存/掉帧未验证。
- **超大规则集不是无条件可用**：200 条仅限制渲染数量，快照生成、建模、筛选、排序和分组仍随规则数增长；10,000 段集中热快照 p95 `333.4 ms`、渲染最高约 `5.251 s`、堆占用最高约 `42.1 MB`，分散探测覆盖 `89.43%`，未渲染规则需先缩小范围。
- **时间相关验证有限**：跨月流量重置和恢复仅由可控时钟单元测试覆盖，未做真实自然月切换。
- **环境模拟边界**：隔离 Realm 计费使用本地 netns 和节点助手，不是多台物理公网节点；大多数前端界面场景使用模拟 API，真实面板集成由后端契约和隔离计费验收补充。
- **兼容范围**：旧 Agent 仅验证了 1.0.6 源码 `1201cc7`；更早版本未验证，旧节点仅返回汇总错误时归类为检测失败，不推断具体原因。
- **归属地精度**：DB-IP Country Lite 为国家/地区级数据，不能代表机房精确位置；根据 #1 补充说明，此前 8,841 个 AWS 样本的地区一致率为 `81.33%`，仅代表该样本，异常定位需要管理员手动纠正或恢复自动识别。
- **测试执行方式**：Playwright 正常组首轮在宿主并发下有 2 项超时，依靠隔离复跑确认通过；不是一次无并发全量运行的 37/37 结果。

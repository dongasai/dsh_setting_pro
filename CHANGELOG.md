[根目录](./AGENTS.md) > **变更记录 (Changelog)**

# CHANGELOG.md — dsh_setting_pro 完整变更史

> 本文件从 [AGENTS.md](AGENTS.md) 拆出：那份是**每个 agent 回合都要注入的工作区指令**，
> 历史叙事独占约 1/3 体积，把它留在原地等于每次注入一段过期历史。
>
> **这里是原始记录，逐条照搬、不改写**（含当时写错的数字与被后续推翻的结论 ——
> 保留原文才能回溯「当时为什么这么判」）。每条都对应一个 git 提交，可 `git log` 复核。
>
> 想知道**现在**是怎么回事：约束与连带项看 [AGENTS.md](AGENTS.md)，
> 取舍看 [IMPLEMENTATION.md](IMPLEMENTATION.md)，用法看 [README.md](README.md)。
>
> ⚠️ 条目里的**现场数字**（探针项数、行数、路由数、字典键数、字号）都是**当时**的快照，
> 后续改动过的以代码与 `node probe.mjs` 当前输出为准，**别照着旧条目改代码**。
> 已知的两处漂移：① 探针项数（现 574）；② 机器名字号 —— 0.5.0/0.6.0 那两条写的 `16px`
> 是当时的值，现在 `.dspro_brandName` 是 **20px/600 + 行高 24px**
> （2026-10-18 用户指定，探针已把这两个值钉住）。

## 变更记录 (Changelog)

- `2026-12-31T12:34:31+08:00` · **发布（功能）：更新箭头按 x/y/z 三档显示，发 0.15.0**
  版本 `0.14.0` → `0.15.0`，包含上一条的更新等级功能（z 黄色单箭头 / y 红色单箭头 + ✳ /
  x 红色双箭头 + ✳，Host 在 `newer.level` 报等级）。只改 `package.json` 版本与文档版本行；
  探针 574 项、`node --check` 两半通过；tag `0.15.0`。

- `2026-12-31T10:50:00+08:00` · **功能（版本检查）：logo 更新箭头按更新等级分三档**
  （用户：「x y z 三个等级不同的显示；z 当前的黄色小箭头；y 红色箭头 + ✳ 提醒；x 双线红色箭头 + 提醒」；
  确认 x/y/z 按 semver major/minor/patch 判、提醒做成 ✳ 徽标、双线箭头是上下叠的两个向上箭头）。
  Host 的 `summariseVersions` 在 `newer` 里加 `level`（`x`/`y`/`z`，预发布段不算更高档）；
  client 按 level 换 `data-level` 与图标：z 黄色单箭头（原样）、y 红色单箭头 + ✳、x 红色双箭头 + ✳；
  y/x 悬停多「✳ 提醒：」与等级文案；旧版 Host 没给 level 时退回 z（不把未知装成红色警告）。
  设置页的「有新版本」行也带等级。探针 554 → **574 项**，字典 119 → **123 键**。
  改 `index.js` + `client.js` + `probe.mjs`（及文档）：**重启 dsh 生效**（只刷页面时 Host 还没报 level，会按 z 显示）。

- `2026-12-27T12:00:00+08:00` · **发布（兼容）：DSH 0.4.0-rc.1 的 `engines.dsh` 范围放宽**
  目标版本 `next=0.4.0-rc.1`（同时继续支持当前运行版 `0.3.0-rc.4`、`latest=0.3.0-rc.5`）。
  只改 `package.json` 的 `engines.dsh`：`^0.3.0-rc.2` → `>=0.3.0-rc.2 <0.5.0-0`；无行为变更。
  用 0.4.0-rc.1 的隔离 profile 启动验证通过；探针 554 项、`node --check` 两半通过。

- `2026-12-16T18:55:00+08:00` · **修复（兼容）：DSH 0.3.0-rc.2 下七条路由全部 400，设置页/机器名/重启失灵**
  （用户问「本插件关闭了么」；排查后本插件并未被禁用，profile 与 client 半边都在，`__dsproSidebar` / `__dsproTree` 存在）。
  根因：DSH 0.2.2-rc.2 起 `ctx.connection.requestRejection` 已被移除，准入改由 webServer 按路由 `auth` 策略完成；
  `index.js` 的 `rejected()` 仍无条件调用该函数，抛 `TypeError` 后被 webServer 的统一 catch 转成 `400` 空响应，
  四个接口（status/version/machine/agent-tools）实测全是 400，连 web 页面 fetch 也被挡。
  修复：七条路由全部显式加 `auth: 'required'`；`rejected()` 先判断 `ctx.connection?.requestRejection` 是不是函数，
  不是就跳过（新宿主由 webServer 准入），是才调用并保留原有的拒绝行为（异常按 403 处理）。
  探针第 6/7 类新增「0.3+ 无 requestRejection 时状态仍 200」与「七条路由 auth=required」断言，551 → **554 项**。
  只改 `index.js` / `probe.mjs`（及文档）→ **重启 dsh** 生效。

- `2026-12-13T09:50:00+08:00` · **修复（工作区树）：定位当前会话在扁平树/无标记场景下点了没效果**
  （用户报：「定位当前会话 ,我点击没效果 ,比如现在点击就没效果」；live 页面实测定位）。
  现场根因有两层：① 真实 DSH 工作区树是**扁平 DOM**（`role="tree"` 列表里每个 workspace 行同级包一层 span），
  层级靠 `padding-left` 表示而不是 DOM 嵌套；旧 `collectRows` 按 DOM 嵌套算深度，46 个组全算成 depth 0，
  step 3 找到带 `folderActive` 的祖先后要找 `depth+1` 直接子组，下一项仍是 depth 0 于是直接 `break` 退出。
  ② 目标分组（`dsh_setting_pro`）折叠且“直接包含当前会话”，官方规则
  `active = containsCurrentDescendant || (group.expanded && group.containsCurrent)` 让它**没有** `folderActive`；
  当前会话行也没渲染，旧逻辑“无选中行 + 无标记”就静默停手。
  修复（[client.js](client.js)）：`collectRows` 优先按 `padding-left` 排名算逻辑深度（读不到再退回 DOM 嵌套深度）；
  `isMarked` 放宽为包含 `folderActive`；step 3 在有标记祖先但直接子组无标记时，逐轮试探展开一个未展开的直接子组
  （命中会话/露出标记即停；副作用是可能先展开同级无关折叠组），并兜底展开子树更深处折叠组；step 4 保留无标记全局盲展兜底。
  暴露 `window.__dsproTree`（`sync/locate/toolbar/root`）便于排查。
  探针 549 → **551 项**（新增“折叠直含当前会话但无 `folderActive`”回归）。
  发布为 **0.13.5**（tag `0.13.5`）。

- `2026-12-09T03:30:00+0800` · **修复（左侧栏）：宽度持久化在真机上不生效 —— `ctx.layout` 抛错吃掉了 `ctx.get` 兜底**
  （用户报两次：先「没有效果啊」，再「我拖动宽了,刷新就恢复原始宽度了,期望刷新后不变」）。
  上一条 0.13.0 的实现（探针 507 项全绿）在真机上**一次都没写盘**：浏览器里
  `localStorage.getItem('dsh.setting-pro.sidebarWidth')` 恒为 `null`。
  根因（读 `@deepseek-ai/cordis/lib/index.js` + 真机复现）：`ctx.layout` 在 `layout` **不在本插件
  `inject` 里**时是**抛错**（`cannot get property "layout" without inject`），而代码写成
  `layout = ctx.layout || (typeof ctx.get === 'function' ? ctx.get('layout') : null)` ——
  抛错直接跳进 `catch`，**`ctx.get('layout')` 根本轮不到执行**，于是 200ms × 50 次的轮询也永远拿不到
  layout service，hook 一次都没挂上。探针当时用假 ctx 直接给了 `layout` 属性，**测不出这一层**。
  修复（纯 client.js + manifest 声明，无 Host/路由改动）：
  ① `inject` 加 `layout`（`['slots', 'locale', 'layout']`），`package.json` 的 `dsh.client.inject` 加
  `@deepseek-ai/dsh-client-ui-layout`，让 cordis 等服务就绪、也保证包先到达；
  ② `ctx.layout` 与 `ctx.get('layout')` 各包一个 `try`，互不吞错；
  ③ **恢复只依赖「调用 `setSidebar`」**，不依赖改写；包装 `panels.setSidebar/toggleSidebar` 时
  try + 赋值后校验 + 失败回滚（bound actions 可能是只读对象），包装不上就退回 **DOM 观察**
  （`MutationObserver` 盯 frame 的 `grid-template-columns`，拖拽改的就是它 —— 写盘不需要任何私有 API），
  收起重开时若回到默认 280 再 `setSidebar(saved)`；④ 加只读诊断入口 `window.__dsproSidebar`
  （`hooked` / `mode` / `reason` / `saved` / `retries`），真机上直接看得到「挂没挂上、为什么没挂上」。
  另外补了一个同源的坑：`clampSidebarWidth(null)` 以前走 `Number(null) = 0` 被夹成 **264**，
  于是「没有已存宽度」被当成「已存 264」并真的恢复 —— 刷新一次侧栏就从 280 变 264。
  现在非 number 且非「干净的数字字符串」一律返回 `null`，并钉住「无已存宽度时不许调 `setSidebar`」。
  包装成功时也顺手挂上 `MutationObserver`（**双保险**，靠 `width === state.saved` 早退不双写盘）。
  探针 529 → **549 项**：假 ctx 让 `ctx.layout` 抛错、只有 `ctx.get` 能拿到服务（回归原 bug）、
  只读 actions 无 frame（记原因不抛）/ 有 frame（domMode、grid 变化写盘、同值不重复写、
  收起重开恢复、dispose 断开 observer）、hooks+观察双保险不双写、`clamp(null/undefined/'') → null`、
  无已存宽度时不恢复。
  只改 `client.js` / `package.json` / `probe.mjs`（及文档）→ **刷新页面**即生效。
  发布为 **0.13.4**（tag `0.13.4`）：`package.json` 0.13.3 → 0.13.4，README 版本表 / git 源安装示例 /
  「当前 tag」行、AGENTS 结构图与版本阶梯 / 约束 32 同步。

- `2026-12-05T16:40:00+0800` · **修复（更新通道）：选了通道却「看着像没保存」—— 存下来的值必须始终显示得出来**
  （用户报：「更新通道」下拉改完无法保存）。先复现：写盘与读回**都是对的**
  （`dsh.setting-pro.channel` 存 `alpha`、关闭重开、刷新页面后 store 与下拉都是 `alpha`）；
  真正的问题是**显示层**—— `<select value=…>` 的 value 不在 `<option>` 里时，浏览器**静默显示第一个选项**
  （这里是 `auto`）。于是只要「记着的通道」这一轮不在 Host 的 `info.channels` 里
  （registry 查不到它，或查询失败让 `channels` 空掉），重开设置页看到的就是 `auto` ——
  用户看到的现象与「改了没保存」一模一样，而值其实一直在用。
  修复（纯 client.js，无 Host/路由改动）：新增纯函数 `channelOptions(info, channel)`，
  选项表 = `auto` + Host 报的每个 dist-tag + **记着但这次没查到的那条**（只追加一条、不重复 auto）；
  追加的那条标 `stale`，文案加 `channelStaleSuffix`「（记着，但这次没查到它的版本）」，
  既保留用户的选择、又不假装它有版本号（延续约束 15/25「说不清就说不清」的纪律）。
  `DICT` zh/en 各加一个键；`VersionBlock` 的 `<select>` 改用这份选项表（`value` 恒等于 `getChannel()`）。
  探针：`channelOptions` 五种输入（正常 / 缺通道 / 空 channels / 载荷未到 / channels 里混进 auto）、
  `initChannel` 与 `setChannel` 的 localStorage 往返（空白退回 auto、同值不重复写盘 —— 用桩记写入次数）、
  以及**渲染断言**「store 记着 `beta`、载荷里没有 `beta` 时，下拉的 value 仍是 `beta` 且选项表里有它」
  （以前缺这一条，value 落不到任何 option 上也不会红）。探针 507 → **529 项**。
  只改 `client.js` 与 `probe.mjs`（及文档）→ **刷新页面**即生效。
  发布为 **0.13.3**（tag `0.13.3`）：`package.json` 0.13.2 → 0.13.3，README 版本表 / git 源安装示例 /
  「当前 tag」行、AGENTS 结构图与版本阶梯同步；字典键 118 → 119（zh/en 各加 `channelStaleSuffix`）。

- `2026-12-03T01:30:00+0800` · **功能（左侧栏）：持久化左侧栏拖拽宽度，刷新后不再重置**
  （用户报：「现在左侧栏的宽度能拖动修改,但是无法保存,刷新后会重置」；要求在本插件增加该功能）。
  实现（纯 client.js，无 Host/路由改动）：新增 localStorage 键 `dsh.setting-pro.sidebarWidth`
  （默认 280、范围 264–420，与官方 `SIDEBAR_MIN/MAX/DEFAULT` 对齐），只持久化用户拖出的非零首选宽度，
  不持久化折叠状态。`startSidebarWidthPersistence(ctx)` 轮询/注入 `ctx.layout.panels`（无公开
  `setSidebar` API，包装内部 `panels.setSidebar/toggleSidebar`）：初始化时若有已存宽度且当前非折叠则恢复；
  拖拽 `setSidebar` 后写入 storage；`toggleSidebar` 重开时若官方回到默认 280 且已存宽度不同，则在
  `setTimeout(0)` 后恢复已存宽度。`apply()` 里通过 `ctx.effect` 挂载，dispose 时恢复原方法。
  探针：新增 region 19，覆盖常量/clamp/read/write/DOM 读取、init 恢复、拖拽持久化、dispose 恢复、
  toggle 重开恢复（fake `window.setTimeout` 调度真实 timer，测试用 `await` 等待）。探针 479 → **507 项**。
  只改 `client.js` 与 `probe.mjs`（及文档）→ **刷新页面**即生效。

- `2026-12-01T13:10:00+0800` · **修复（机器名）：Edge「安装为应用/创建快捷方式」名字跟着机器名走**
  （用户报：「我修改了机器名字,但是 作为edge浏览器添加为快捷方式的 名字没跟着修改」）。
  根因：Edge 安装 PWA / 创建快捷方式读的是 `<link rel="manifest">` 指向的 Web App Manifest
  的 `name`/`short_name`，不是 `document.title`；插件此前只在 `startTabTitleSource()` 里改了
  tab title，manifest 仍是 `dsh-web-frontend/dist/manifest.webmanifest` 里的静态
  `DeepSeek Harness` / `DSH`。
  修复（纯 client.js，无 Host/路由改动）：新增 `startManifestSource()`，订阅 `machineNameStore`；
  有机器名时 fetch 一次原始 manifest，打补丁 `name`/`short_name = 机器名`，把 `start_url` / `scope`
  / `icons[].src` 按原始 manifest URL 绝对化（blob URL 的基址不是站点根，相对路径会坏），
  生成 `blob:` URL 挂到 `<link rel="manifest">`，同时同步 `<meta name="apple-mobile-web-app-title">`；
  清空名字时恢复原始 href 与 meta，revoke blob URL。官方不重写 manifest link，所以只订阅 store，
  不需要轮询/Observer。fetch/blob 失败静默 no-op，不影响页面其他功能。
  探针：fake DOM 补 `document.head` 查询（`querySelector/querySelectorAll` 同时搜 head+body）、
  `document.baseURI`、`link[rel="manifest"]` / `meta[name="apple-mobile-web-app-title"]` 初始节点、
  `URL.createObjectURL/revokeObjectURL` 桩与 manifest fetch mock；`matches()` 修复 `tag[attr="val"]`
  复合选择器（此前只认纯 attr 前缀，导致 head 里的 link/meta 查不到）。新增 13 项断言：
  有名字时 blob manifest、name/short_name、绝对化路径、apple-mobile-web-app-title、effect 名、
  probe 句柄、清空恢复、blob revoke。探针 466 → **479 项**。
  只改 `client.js` 与 `probe.mjs` → **刷新页面**即生效。

- `2026-11-12T02:20:00+0800` · **修复（工作区树）：定位当前会话改成滚到树的垂直正中**
  （用户报：「定位当前会话，定位到树的中间位置，目前是最底部/最顶部」）。
  现场实测（`dsh_debug_web` 直连页面，视口 2519×1279）：官方树滚动容器是 `_list`
  （`overflow-y:auto`、`scrollHeight 2502 / clientHeight 557`），当前会话行 `top=610`、
  容器 `top=466` —— 行贴在容器**顶部**。根因：旧实现只 `scrollIntoView({block:'nearest'})`，
  而 `nearest` 的语义是「能看见就不动、看不见就贴到最近那条边」，所以从任何一端看过去，
  定位完这一行永远贴在顶边或底边，永远不在中间。
  修复：新增 `centerInBox(row)` + 纯函数 `treeCenterScrollTop(rowTop, rowHeight, boxTop, boxHeight,
  scrollTop, scrollHeight)` —— 向上找最近的可滚动祖先（官方 `_list`），量两边
  `getBoundingClientRect()`，只改**这个容器**的 `scrollTop`（目标 = 当前值 + 「行中心 → 容器中心」
  的偏移，夹在 `[0, scrollHeight - boxHeight]`）；内容不足一屏落 0（无处可滚，不把树滚出空白）；
  `scrollIntoView({block:'center'})` 只留作「拿不到几何信息 / 找不到可滚动祖先」的兜底
  （它会计滚所有祖先滚动容器，整个页面也可能跟着跳，所以不当主路）。
  实测新算法：`box.scrollTop 0 → 93.5` 后行中心 `278.5` = 容器中心 `278.5`（正中）。
  探针：假 DOM 补 `getComputedStyle` / `getBoundingClientRect` / `overflowY` / `scrollTop` /
  `scrollHeight` / `clientHeight` / 裸属性选择器 `[data-row-key]`，假树新增 `scroll` 选项
  （给 `_list` 挂真滚动几何、每行位置按当前 `scrollTop` 现算）；新增 8 项断言 ——
  纯函数四条（居中 / 不足一屏 / 夹上限 / 夹 0）、「滚到正中」、「居中靠改容器而不是连带滚外层」、
  「已居中时重复点不偏移」、兜底路径必须是 `block:'center'`（`nearest` 立刻红）。
  完成基线：**466 项全绿**。另修一条与机器状态耦合的旧断言 `runtime: unit 形状正确`：
  兜底单元名是 `dsh` 而非 `.service`，旧写法在沙箱里（`cgroup 叶子是 scope`）必红 ——
  改成同时接受 `.service` 与兜底名（兜底名从 `resolveUnit` 现取，不写死）。
  只改 `client.js` 与 `probe.mjs` → **刷新页面**即生效。
  发布为 **0.13.2**（tag `0.13.2`）：`package.json` 0.13.1 → 0.13.2，README 版本表 / git 源安装示例 /
  「当前 tag」行、AGENTS 结构图与版本阶梯同步；探针 466 项全绿。

- `2026-11-11T12:15:00+0800` · **发布（0.13.1）：工作区树图标命名空间修复进版**。
  `package.json` 0.13.0 → **0.13.1**，新 tag `0.13.1`；README 版本行 / git 源安装示例 / 「当前 tag」行、
  AGENTS 结构图与版本阶梯全部跟到 0.13.1。
  ⚠️ **口径说明**：本地还留着一个 `0.13` tag（打在 0.13.0 那个提交上），它**从未推到远端**，
  而 0.13.0 正好带着「图标落进 HTML 命名空间、按钮看不见」那个 bug —— 所以按用户决定**不再推它、
  也不复用它**，改用新号 0.13.1 发版；远端只有 0.13.1。若有人已经装过 `#0.13`，升到 `#0.13.1` 即可。

- `2026-11-11T12:10:00+0800` · **修复（工作区树）：收起/展开按钮「看不见」——手写 SVG 落进了 HTML 命名空间**。
  用户报「我无法看到展开收起按钮」，并在截图里用红框圈出分区头右侧那片空白（正是按钮该在的位置）。
  现场实测（`dsh_debug_web` 直连页面）：按钮**确实存在**——`28×28`、`aria-label` 正常、点击可用、
  `data-hidden="false"`、`display:flex`，都在 `sectionHeader` 末尾；但按钮里的图标**一点线都没画**：
  `svg.namespaceURI === 'http://www.w3.org/1999/xhtml'`（HTML 命名空间，浏览器不把其内部当 SVG 渲染），
  内部 `path` 的 `getBoundingClientRect()` 是 `0×0`、`svg.getBBox` 是 `undefined`；
  而同样内容用 `createElementNS` 造出来、临时挂上再量，`getBBox()` 返回 `{x:4,y:5.5,w:8,h:8.1}` —— 能正常描边。
  所以症状是「按钮框在、背景透明、图标全空」＝**看起来就是一片空白**，不可见但可点。
  根因：`makeIcon`（树按钮）与更新箭头那段都用 `document.createElement('svg')` / `createElement('path')`，
  零依赖手写 DOM 只有 `createElementNS(SVG_NS, …)` 才是 SVG 元素。
  修复：① 新增 `createSvg(tagName)`（内部 `document.createElementNS(SVG_NS, tag)`，`typeof` 兜底退回
  `createElement` 不抛错），两处图标全部改走它；② 补上 `.<toolbar>[data-hidden="true"]{display:none}` ——
  旧版只打 `data-hidden` 标记、**没有任何对应 CSS 规则**，搜索展开时其实没生效；
  ③ 去掉工具栏多余的 `margin-right`（`sectionHeader` 自带 `gap:4px`，两者叠加会多出一倍间距）。
  探针：假 DOM 补 `createElementNS` 并记录 `namespaceURI`（以前**没有**这个方法，代码自然不会崩，
  「图标落进 HTML 命名空间」这件事探针根本看不见）；新增真节点断言（`svg`/`path` 命名空间、
  每按钮都有图标）、`data-hidden` CSS 规则存在、`createSvg` 为唯一造图标入口；变异测试已验：
  把 `createSvg` 退回 `createElement` → 2 项红；删掉那条 CSS → 1 项红。
  探针 447 → **455 项**。另修一条**本来就与环境耦合的旧断言**：`runtime: 沙箱里判为不支持`
  在作者沙箱里绿、在真实宿主（`dsh.service`）里红 —— 改成只钉与环境无关的形状（`supported` 是布尔、
  与 `reason` 自洽、单元名形状、`unitSource` 三档）。只改 `client.js` 与 `probe.mjs` → **刷新页面**即生效。

- `2026-11-03T01:50:00+0800` · **功能：工作区树一键收起/展开 + 一键定位当前会话（0.13.0）**。
  用户连提两条：先「给工作区 tree 增加一键收起/展开按钮」，再「增加一键定位当前会话按钮」。
  澄清后指的是 **DSH Web 左侧栏的工作区会话树**（`dsh-client-ui-workspace` 那棵），不是任何插件自己的树。
  实现（`client.js` 新增 `startTreeTools(t)`，`apply()` 里挂 effect；探针新增假树 DOM）：
  ① 锚点 `[class*="_searchSlot"]`（官方 CSS Modules 哈希会变、本地名稳定）→ 取其 `parentElement`
  即分区头 `sectionHeader`，按钮组插在 `_headerActions` 旁；rail 模式 / 扁平分组 / 搜索结果态
  没有 `_searchSlot` → 静默不画；搜索输入展开时官方把 `_headerActions` 藏了，按钮组跟着标 `data-hidden`；
  ② **收起/展开是同一个按钮**：`collectRows` 收集 `data-row-key^="workspace:"` 的分组行，
  有任一行 `aria-expanded="true"` → 文案「收起全部分组」（点所有展开行，走官方 `onToggle`）；
  全折 → 文案「展开全部分组」（点所有折叠行）。展开有**逐轮机制**：点一轮 → 等 React 重渲染
  把下一层挂出来 → 再点，`TREE_ROUND_MS=60ms` 间隔、`TREE_ROUNDS_MAX=24` 上限，防病态深树死循环；
  ③ **定位当前会话**：`querySelectorAll('[data-row-key^="session:"]')` 里找
  `aria-selected="true"` 的行 → 命中则 `scrollIntoView({block:'nearest'})` + 挂 `.dspro_treeFlash`
  class 闪烁（`TREE_FLASH_MS=1400ms`，定时器双保险撤 class）；被折叠祖先遮住时先逐轮点开
  折叠的 `_folderActive` 祖先（每轮重新收集，token 作废旧轮次）；找不到当前会话行且树为空则静默；
  ④ 常驻 30s `sync` 轮询 + `MutationObserver` 对齐 + 手动 `treeState.sync` 句柄（与 tabTitle 同款，
  假 DOM 不跑 observer/interval，探针得能主动踹一脚）；`dispose()` 撤按钮组、observer、定时器；
  ⑤ 图标手写 16×16 svg 描边（与更新箭头同款，不引官方私有图元）；文案三键
  `treeCollapseAll` / `treeExpandAll` / `treeLocateCurrent` 进 DICT **zh/en 两份**；
  ⑥ 约束纪律：不写死色值（只用 `--dsw-alias-state-business-primary` token）、不用 `innerHTML`
  （约束 20）、不新增 localStorage 键、不新增路由、不改 `control.status()` 字段。
  探针 410 → **447 项**（18 类，新增第 8c 块：纯函数、注入、收起/展开、定位可见/被遮、闪烁撤除、
  扁平/搜索态静默、卸载）。纯决策函数 `treeToggleAction` / `treeCollapsedMarkedAncestor` /
  `treeDeepestMarkedExpanded` / `treeDescendantClick` 从 probe 导出直接测。
  连带文档：README 功能表 / 界面走查 / 验证清单；AGENTS 测试策略新增第 18 类、文件索引、结构图
  加树节点、版本阶梯加 0.13.0；IMPLEMENTATION 新增一节；`package.json` 版本 0.12.0 → **0.13.0**、tag `0.13`。
  只改 `client.js` 与 `probe.mjs` → **刷新浏览器页面**即生效，Host 半边没动、不用重启 dsh。

- `2026-11-01T14:40:00+0800` · **功能：机器名顶替浏览器 tab 的 title（0.12.0）**。
  用户报：「host name 未修改 浏览器tab的title」。机器名原先只顶左上角品牌区，多机开多个 tab 时
  tab 上全是 `会话 — DeepSeek Harness`，分不出是哪台机。格式按用户指定为**顶掉产品名**：
  `会话 — DeepSeek Harness` → `会话 — 机器名`，无会话时整个标题换成机器名；没名字则**完全不碰**官方 title。
  实现要点（`client.js` 新增 `startTabTitleSource()`，`apply()` 里挂 effect）：
  ① 官方 `dsh-client-ui-layout` 的 `DocumentTitle` **按会话切换重写** `document.title`，设一次会被冲掉 ——
  所以订阅机器名 store（改名即时重贴）+ 2s 常驻轮询 + title 元素 MutationObserver，三者共用同一个 `sync`；
  ② 判「当前 title 是不是官方新写的原文」靠 `lastWritten`（上次我们自己写的整串）：与它不同才存进
  `rawTitle` 再重贴 —— 第一版省了这个比较，清空名字时把修饰过的 `会话 — 机器名` 存成了「官方原文」，
  恢复出错的标题，已修；③ 没名字时只读不写；目标串与当前串相同就不写（防止轮询空转叠名字）；
  ④ 分隔符只认最后一个「 — 」，名字里带破折号也完整保留；⑤ 卸载时把官方原文还回去。
  探针 399 → **410 项**（17 类，第 16 类写在第 8 块内部）：进页面顶替、官方重写后重贴、无会话整换、
  名字含破折号、重复 sync 不重复修饰、清空恢复、第二轮 apply 也贴、卸载恢复，外加静态钉住
  `TITLE_POLL_MS = 2000` 与 effect 标签。没新增字典键（tab 标题不走 DICT）、没新增 localStorage 键、
  没新增路由。连带文档：README 功能表 / logo 走查 / 验证清单（tab 标题一条）/ 已知边界；
  AGENTS 新增硬性约束 **29**（并同步「改哪一半看哪几条」与 README/IMPLEMENTATION 的「N 条」计数）、
  测试策略第 16 类、结构图 `TIT` 节点；IMPLEMENTATION §十一 新增「5. 浏览器 tab 的 title」。
  只改 `client.js` 与 `probe.mjs` → **刷新浏览器页面**即生效，Host 半边没动、不用重启 dsh。

- `2026-10-16T23:37:54+0800` · **init-architect 首次生成**：全仓清点 5 文件（覆盖 100%）、单模块扁平
  结构；新增本文件与 [.agents/index.json](.agents/index.json)。缺口：无 `IMPLEMENTATION.md`、无测试目录、
  无 `.gitignore`（非 git 仓库）。验证结论：`node --check` 两半与 JSON/YAML 解析通过；`dsh --profile web
  --dump-config` 在 agent 沙箱内因写 `~/.dsh/profiles/web/cordis.yml` 报 EROFS。

- `2026-10-16T23:52:19+0800` · **功能：Host 重启 / 空闲后重启（0.3.0）**。参考 `dshmarket` 的自我重启
  实现后确定：它在 systemd 下默认关闭（`KillMode=control-group` 会连 detached helper 一起回收），
  故本插件改走游离临时单元。新增 `index.js` 的四条路由、三个工具、探测与空闲闸；`client.js` 新增
  「Host 运维」三行与状态轮询；新增 `probe.mjs`（84 项，全绿）；README / AGENTS / package.json 同步到 0.3.0。
  未验证项：真实重启需用户点击触发（首次需宿主手动重启一次以加载新 Host 半边）。

- `2026-10-17T00:58:29+0800` · **修复 + 功能：按钮可点、宿主判据、最后启动时间**。用户报「空闲重启不可点」
  → 查证：journal 里 23:42 之后再无条目、`_PID=2510837` 未变，说明 **dsh 从未重启**，新 Host 半边没加载；
  且路由不存在时 SPA 兜底回的是 **`200 text/html`**（不是 404），旧客户端只认 404，`json()` 抛错被吞，
  状态永远为 `null` → 三个按钮全灰。三处修复：① 以 `content-type` 判定非 JSON 响应并标 `missing`；
  ② 「重启 DSH」「空闲后重启」不再因 `!supported/armed` 禁用，点击由 Host 返回真实原因；
  ③ **宿主判据从「父进程 comm === systemd」改为「cgroup 叶子 `.service`」** —— 本机是
  `npx -y @deepseek-ai/dsh` 拉起（父进程 npx、`_SYSTEMD_CGROUP=…/app.slice/dsh.service`），旧判据会让
  重启后依然判为不支持。新增 `describeHost()`（带 `reason`）、状态里新增 `startedAt`/`uptimeMs`/
  `parentManaged`/`reason` 与 `formatDuration()`，界面状态行显示**最后启动时间与已运行时长**；
  排程改为幂等（重复点击不重置静默窗）。探针 84 → **110 项全绿**（新增 describeHost 五例、启动时间四例、
  字典键覆盖与按钮状态静态断言）。

- `2026-10-17T01:08:59+0800` · **功能：dsh 版本显示 + 打开页面检查更新（0.4.0）**。新增
  `resolveDshVersion()`（从 `process.argv[1]` 往上找 `@deepseek-ai/dsh` 的 package.json；env 覆盖；
  找不到则记 nearest/none，绝不 import 官方包）、`parseVersion`/`compareVersions`（semver + 预发布规则，
  坏数据返回 null）、`summariseVersions`（**所有** dist-tag 取最高 —— 本机 `latest=0.2.0-rc.2` 但
  `alpha=0.2.1-alpha.5`，只看 latest 会漏；这一条与 dshmarket #867 同坑）、`createVersionChecker`
  （轻量端点 `/-/package/@deepseek-ai/dsh/dist-tags`，6h 缓存，失败保留上次成功结论）、
  新路由 `GET /setting-pro/version`（`?refresh=1` 强制重查）；`status` 新增 `dshVersion`/`dshVersionSource`，
  工具输出新增 `dsh:` 行；界面新增「DSH 版本」块（打开页面即查一次，有更新给 warn 色提示 + 「检查更新」按钮）。
  新增字典键 16 个（zh/en 同步）。探针 110 → **151 项全绿**（版本比较六例、resolveDshVersion 四例、
  summariseVersions 六例、checker 缓存/失败/抖动七例、版本路由契约三例、组件树与字典键覆盖）。
  仍未验证：真实重启与真实 registry 响应都需在宿主环境跑一次（探针两者都用假实现）。

- `2026-10-17T01:43:58+0800` · **功能：机器名字 + 显示在左上角 logo 下面（0.5.0）**。用户要「机器名字设置，
  设完显示在 dsh web 左上角 logo 下」。查证：`sidebar.brand.mark` / `sidebar.brand.name` 都是
  `kind: "single"` 且被官方 `dsh-client-ui-brand-official` 占了（**重复注册会抛错**），logo 与「新会话」
  之间也没有 list 槽 → 只能 DOM 注入。Host 侧新增 `stateFilePath`（`$DSH_HOME/setting-pro.json`）/
  `sanitizeMachineName`（剥控制字符、折叠空白、截断 64、非字符串 → null）/ `createMachineStore`
  （tmp+rename 原子写、保留同文件其它键、坏数据退回空名并记 error），新增路由
  `GET/POST /setting-pro/machine`（非字符串 name → 400，空串＝清除），`status` 新增
  `machineName`/`machineNamePath`，工具输出新增 `machine:` 行；浏览器侧新增「机器名字」行（输入 +
  保存/清除，存后广播自定义事件）与 `startMachineLabel()`（DOM 注入到品牌行之后；锚点＝
  `[data-window-drag]` 且含 svg、不含 button、有 `[aria-hidden="true"]`；MutationObserver + 30s 轮询
  重新对齐；名字只走 textContent；卸载时断开观察者并撤节点）。新增字典键 18 个（zh/en 同步）。
  探针 151 → **195 项全绿**（机器名清洗/路径/store 十二例、路由契约四例，外加**假 DOM + 假 MutationObserver**
  驱动的标签生命周期六例：插对位置、不插 topStrip、文案来自 Host、改名即时更新、清空撤节点、卸载清理）。
  仍未验证：真实浏览器里的观感（锚点是否命中、侧边栏折叠时的表现）需在页面上看。

- `2026-10-17T02:30:52+0800` · **修复 + 功能：机器名直接顶替左上角品牌区（0.6.0）**。用户先报「配了名字但没出现」
  → 查证：早先 DOM 锚点判据里写了「不含 button」，而 **logo 行里就有收起/展开按钮**，等于把目标元素自己排除，
  永远找不到锚点；改用类名后缀 `[class*="_logoRow"]` 后用户确认「现在看到了」。随后用户要「直接替换 logo」，
  并指出已装的 `@smalltailqwq/dsh-client-ui-skin-orca-link` 就是完全替换（查证：那个皮肤**不用槽位**，
  走纯 CSS `visibility:hidden` 官方品牌区 + 自绘图案，并大量依赖 `[data-slot=sidebar]` 这类稳定锚点）。
  本插件改用**官方槽位优先级**：single 槽只在**同一 priority** 重复注册才抛错、投影按 priority 升序取第一个，
  于是 `priority: -1` 即可顶掉官方 `dsh-client-ui-brand-official`（priority 0）。实现：`machineNameStore`
  （唯一名字来源：进页面读一次 + 30s 轮询 + 同页面事件）、`startBrandReplacement()`（等 `slots.inject` 声明后，
  有名字才注册 `MachineBrandMark`/`MachineBrandName`，清空则撤销、官方 logo 自动回来）、
  `startMachineNameSource()`、`useMachineName()`；DOM 那条降级为**兜底**（`mode: 'dom'` 时才画），
  并在设置页加一行「左上角现在是什么样」的说明。`.dspro_brandName` 用 16px/600 显示（原来的小字是 11-12px）。
  探针 195 → **204 项全绿**（品牌区两条路：占位/撤销/组件渲染/不重复画兜底；兜底路：锚点回归、
  不插 topStrip、改名、卸载；并给假 DOM 补上 `document.querySelector` 委派、类名与「logo 行含 button」的真实结构）。

- `2026-10-17T02:40:00+0800` · **文档：README 按「dsh 插件 README 编写经验」重写，新建 IMPLEMENTATION.md**。
  经验要求：README 只写怎么用、「为什么」归 IMPLEMENTATION.md、开篇立论 + 三行文档分工、必写三种装法与坑、
  `--profile` 必填、生效条件分两半、界面入口用官方物件定位、扩展点占用表、验证分命令行与浏览器两层、
  数字要能被命令复算。据此 README 269 → **306 行**：开篇立论 → 功能表 → 快速开始（三种装法 + 三条坑 +
  逐步用起来 + 「确认它真的在工作」）→ 界面逐块走查（ASCII 版式）→ 生效条件两半 → 结构（文件表 +
  两侧 `inject` 清单 + **扩展点占用表**）→ 线上协议（6 条路由 + 9 个本地错误码 + HTTP 状态映射 + 示例）→
  安全模型 → 与 Agent 的关系 → 排错表（11 条症状）→ 验证（命令行 5 步 + 浏览器 12 条打勾）→
  已知边界（8 条，每条带原因与代价）→ 相关文件表；取舍搬到新建的 [IMPLEMENTATION.md](IMPLEMENTATION.md)
  （151 行，七节「约束 → 为什么 → 代价」，含一次「点重启」的完整路径）。
  数字全部实测复算：探针 204、路由 6、工具 3、本地错误码 9、Host inject 4、客户端 inject 2、
  localStorage 键 2、环境变量 3、字典键 79×2、`index.js` 1161 行 / `client.js` 1307 行、版本 0.6.0；
  README 内 9 个相对链接用脚本逐个核对存在。

- `2026-10-17T02:57:47+0800` · **功能：logo 后面的「运行中」指示（0.7.0）**。用户问「哪个插件在 logo 后面有 running
  状态」，查证是已装的 `@smalltailqwq/dsh-client-ui-skin-orca-link`：它的信号 chip 挂在
  `[data-slot=sidebar] > :first-child > [class*=logoRow]` 行末，状态由 `resolveStatus()` **纯读官方 DOM** 推出
  （`[data-state='running']` / 停止按钮图标 / `[data-phase]` / `[data-*-key]` / composer phase / chat-flow 末行），
  10 个文案（working = `TASK RUNNING`），MutationObserver 只过滤 5 个属性 + transcript 防抖。
  **本插件按同一位置、不同口径实现**：读 Host `/status` 的 `busy`/`runningCount`（5s 轮询 → `busyStore`），
  有会话在跑时在 `[class*="_brandIdentity"]` 之后插 `.dspro_run`（`● 运行中 ×2`，呼吸动画、
  `prefers-reduced-motion` 下不动），空闲即撤；复用「机器名兜底行」那套锚点/观察器/卸载清理。
  为什么不用 DOM 口径：它只反映当前挂载会话，会漏子代理/其它会话，与「空闲后重启」自相矛盾
  （写进 IMPLEMENTATION.md 第六节 + 硬性约束 21）。探针 204 → **214 项全绿**
  （新增：忙时出现/挂在品牌身份之后/文案带计数/title/只走 textContent/空闲撤掉/卸载撤掉/轮询可手动触发）。
  顺手修了探针两处：假 locale 的 `bind` 没认官方 `{zh,en}` 字典形状、假 DOM 缺 `append()`。

- `2026-10-17T17:19:54+0800` · **功能：状态指示常显 + 悬停明细（0.8.0）**。用户两点反馈：
  ①「运行中 ×2 指向后提示 xx工作区 xx会话」；②「没有运行中也给个提示」。
  Host `/status` 新增 `runningSessions: [{sessionId, workspace, title}]`（`running: string[]` 原契约不动）：
  `workspace` = `basename(header.cwd)`（官方 `defaultWorkspaceTitle` 同款；dshmarket 等已装插件也在读这个公开字段），
  `title` = 可选服务 `ctx.get('sessionTitle').get(session)`，取不到留空、不猜。
  **查证成本后加缓存**：`sessionTitle.get()` 实现是 `foldSessionTitle(session.snapshotEvents())`（每次扫全量事件），
  而 `/status` 被两路轮询反复读 → 按 sessionId 缓存 `TITLE_TTL_MS = 30s` 并清理已消失的会话；
  工作区与标题**各自包 try**（标题失败不能连带丢掉已拿到的工作区）。新增纯函数 `describeRunningSession`，
  `dsh_restart_status` 的 busy 行也带明细。客户端 `busyStore` 加 `sessions` 与 `known`
  （**未知不画** —— 没读到 ≠ 空闲，否则就是假回执），chip 从「忙时才显示」改成**常驻两态**
  （`data-state=running|idle`，空闲灰色静止），悬停按会话拼多行「工作区 · 标题」（`runningHoverText`），
  `signatureOf` 让「计数没变但标题变了」也能刷新。旧 Host 没这字段时回退成纯计数悬停。
  探针 224 → **230 项全绿**（明细悬停、签名变化、空闲不撤只切态、未知不画、`describeRunningSession` 五例、
  `runningSessions` 有/无元信息两例、**TTL 内两次读只折一次标题**的缓存计数）；顺手把文档里遗留的「四条路由」纠正为**六条**（历史 changelog 里
  0.3.0 当时确实是四条，保留原文）。仍未验证：真实浏览器观感（空闲态灰度、rail 折叠、悬停多行）。

- `2026-10-17T19:26:44+0800` · **功能：输入框下方那一行加「供应商 · 模型 · 思考档位」（0.9.0）**。
  用户给出那两枚官方 pill 的实际 DOM（`21 轮 521 步 · 164 tok/s` / `211M tok · 缓存命中 98%`），要求
  「只有模型名字和思考档位，增加 供应商 模型 思考档位」。**查证挂载点**：那行是 list 槽
  `conversation.composer.dock`（官方占用 `id: stats`、`order: 0`；官方契约文档写明「a fresh id is added
  beside the shipped entries, while reusing a shipped id puts you IN THAT cell and replaces it」，
  `replaceRisk: none`）→ 用**自己的 id `model-usage` + `order: 1` 并列**，官方两条原样保留（约束 23）。
  **数据来源查证**：官方 `ModelSelect` 的 trigger 只显示 `model.name` + 档位（`conversation.input.model`
  是 single 槽，不去顶替 —— 用户要的是「多显示」不是「换一个选择器」）；供应商名在目录分组 `group.name` 里，
  且 `deepseek-account` 这一组官方也是用本地化文案替换（照抄这条判据）。于是读**可选服务**
  `ctx.get('modelDirectories')` → `directoryFor(sessionId).store`（与那个下拉同一份快照，名字天然一致），
  取不到再退会话投影 `useProjection('modelSelection')` —— 投影里只有内部 id（`{next,lastUsed}`），
  所以退路显示 `provider/model` 并在悬停里**如实说明「这里显示的是内部 id」**，不编中文名。
  档位判据与官方 trigger 逐条对齐：显式 `reasoningEffort` → 目录 `defaultEffort` →
  无 `reasoning` 元信息时用 `retainedEffort` → 都查不到就显示 id。设置页新增一块「输入框下方那一行」：
  勾选框（偏好键 `dsh.setting-pro.modelPill`，缺省开）+ **真实挂载状态行**（已挂上 / 还没挂上 / 挂不上：<原因>）。
  **两个时序坑**（写成约束 24）：① `directoryFor()` 会抛（session 未装配）→ 整段包 try；
  ② `modelDirectories` 由**另一个插件的 apply** 挂载、可能晚于我们 → 不在挂载时一次性解析，改成渲染时
  惰性解析 + 命中缓存 + 退避重试 `MODEL_RETRY_STEPS = [200,500,1000,2000,4000]`，**试完就放弃**
  （不做永久轮询别人内部服务的循环）。另外 `slots.inject` 的回调内部单独包 try：那个回调跑在槽位
  **被声明的那一刻**，`apply` 外层 try 抓不到，而官方 `notifyDeclaration`/`flush` 是**裸循环、不隔离异常**
  —— 从这里抛出去会连累同一次声明里其它插件的注册。
  新增字典键 16 个（zh/en 同步，82 → **98**）；`client.js` 1467 → **1904 行**；探针 230 → **270 项全绿**
  （第 15 类：`describeModelState` 六种输入、挂载形状验 `id`/`order`/不带 `priority`、目录可用与
  `directoryFor` 抛错两条渲染路、开关「关掉 → 落盘 `'0'` → 那一格真的不渲染」、重新物化模块时默认值
  真的读 localStorage、错误隔离断言异常没冒回通知循环）。
  **顺手修了探针一个真漏洞**：假 `window.localStorage` 引用了一个**从未声明**的 `storage`，于是所有走
  localStorage 的分支（尺寸、重启排程记号、这次的开关）都被 try/catch 静默吞掉、等于从没被测过（写进约束 9）。
  并用变异测试确认新断言真在咬：内层 `catch` 改成 `throw` → 2 项失败；复用官方 `id: stats` → 2 项失败；
  `order` 改 0 → 1 项失败；开关失效 / 落盘写死 / 忽略关闭 → 各 1–4 项失败。
  仍未验证：真实浏览器观感（窄屏会不会挤压官方两条、目录晚到时多久跟上）。

- `2026-10-17T20:56:26+0800` · **功能：重启工具是否开放给 agent 的开关（0.10.0）**。用户对着功能表里
  「模型侧工具」那一行说「这个增加个开关，是否开放给 agent」。
  **查证能否即时生效**：`ctx.tools.register()` 的返回是「the exact disposer that unregisters the tool」，
  且工具表在每次派发时现取（`dsh-tools` 里 `view.visible` 的投影），所以**注册/注销不需要重启 dsh** ——
  这决定了整个方案（否则就得走「重启后生效」那种差体验）。注销后同名可再注册（`NamedEntries` 按名增删）。
  **生命周期查证**：cordis 的服务代理在调用时把 `this.ctx` 绑到**调用方**，所以从 HTTP 处理函数里调
  `ctx.tools.register()` 时，effect 仍落在**本插件的 fiber** 上（卸载一起收掉），不会挂到短命的请求作用域；
  `Context.effect()` 的 disposer 是幂等的（`disposing` 标志 + `disposables.splice(0)`），
  所以提前手动调用再等插件卸载时二次调用是安全的（写进约束 25）。
  实现：Host 侧新增 `createToolGate(ctx, control)`（按状态文件里的 `agentTools` 决定注册还是注销，
  暴露 `view` 实时状态）+ `registerTools(ctx, control, register)`（改收注册回调）+
  `describeAgentTools(status)` 纯函数 + 第 7 条路由 `GET/POST /setting-pro/agent-tools`；
  状态文件 `$DSH_HOME/setting-pro.json` 多一个键 `agentTools`（缺省 **开**：0.3.0 起这三个工具一直注册着，
  加开关不该改变既有行为），两个键**必须共用同一套合并写**（新增内部 `patch()`），否则存名字会抹掉开关。
  `/status` 新增 **四个**字段并刻意把「开关值」与「实际注册」分开：`agentTools` / `agentToolsExposed` /
  `agentToolsNames[]` / `agentToolsError` —— 不一致就是没生效，必须显式讲（约束 25，与约束 13 同一精神）；
  `dsh_restart_status` 也多一行 `agent tools:`。浏览器侧在「Host 运维」块加一个复选框 + 一行实际状态
  （已开放 / 未开放 / **不知道**（还没读到状态，不说成「未开放」）/ ⚠ 不一致），
  数据直接取自每 2s 已在刷的 `/status`，**不再单独 GET**（一处真相）；POST 完立刻重读，
  显示 Host 报回来的实际状态而不是我们发过去的那个布尔。
  注册抛错（撞工具名）在 `apply` 里兜住：**不许把整个插件带崩**（那会连累七条路由与设置页）。
  新增字典键 8 个（zh/en 同步，98 → **106**）；`index.js` 1238 → **1453 行**、`client.js` 1904 → **1991 行**；
  探针 270 → **334 项全绿**（第 15 类：`describeAgentTools` 五种组合、一个文件两个键互不覆盖、
  假 fs + 假 ctx 的完整闭环「关掉 → 工具表真的空了 → 再开又回来 → dispose 收干净」、路由契约、
  `apply` 层面用临时 `DSH_HOME` 验「文件里是关 → 一个都不注册」与「没这个键 → 按缺省注册三个」、
  注册抛错不外抛且报不一致；外加浏览器半边卸载时**真的注销三个工具**这条回归）。
  **本轮又修了探针一处结构性问题**：组 7 末尾的「收摊」以前只是清计时器，现在会真的注销工具，
  于是第 10 组复用同一份 fake 时拿不到工具 → 改成自建一份（顺带把「卸载即注销」变成断言）。
  变异测试确认新断言在咬：合并写丢 `machineName` → 2 项失败；`enabled` 类型闸失效 → 1 项；
  状态把开关值当实际注册 → 1 项；`catch` 里把开关说成关 → 1 项；客户端把未知说成未开放 → 3 项；
  不一致当一致 / 不标错误色 / `checked` 写死 → 各 1 项。（另两类改动经核对是**等价变异**：
  `agentTools` 恒为布尔时 `=== true` 与 `!== false` 无法区分，不强求。）
  同时：仓库首次入库（`main` + `.gitignore`），tag `0.10` 与 `package.json` 的 `0.10.0` 对应。
  仍未验证：真实页面上勾选后**当前正在跑的回合**是否还带着旧工具列表（设计上是「不追溯」，见 README 已知边界）。

- `2026-10-18T10:15:14+0800` · **修复：dsh 版本读成了别的项目的版本号（更新检查因此整个废掉）**。
  起因是核对推送状态时随手看了一次 `dsh_restart_status`：那行写 `dsh: 1.7.1 (nearest)`，而
  `npm ls -g` 装的是 `0.2.0-rc.2`。**先查证再动手**：`ls -l <prefix>/bin/dsh` 是指向
  `../lib/node_modules/@deepseek-ai/dsh/lib/bin.js` 的**符号链接**，而本机 `<prefix>` =
  `~/.nvs/node/24.13.0/x64`；`resolveDshVersion` 拿 `argv[1]`（那个链接路径）**往上走**时，
  `bin/` 这一支根本碰不到 dsh 包，先撞上的是 `<prefix>/package.json` —— 属于**版本管理器 nvs 自己**，
  版本 `1.7.1`。用 `realpath` 后再走就命中 `source: 'package' / 0.2.0-rc.2`（实测两条都跑过）。
  **危害不只是显示错**：`1.7.1` 被当成当前版本送进 `summariseVersions`，比 registry 的
  `next=0.2.1-rc.2`、`alpha=0.2.1-alpha.5` 都「新」→ 永远判「已是最新」，更新检查静默失效，
  而且界面一切正常 —— 最难发现的那类 bug（0.4.0 上线起就带着，本机全局装法必现）。
  修法两条，第二条才是根本的：① 入口先 `realpath`（注入 `realpath`，探针能喂假链接；
  realpath 失败退回原路径，宁可少认一层也别整个判不出来）；② **`nearest` 不再带版本号**
  —— `version: null`，只留 `source`/`name`/`path` 当线索；将来再冒出别的路径花样也不会把
  别人的版本号冒充成 dsh 版本（与约束 15「解析不出就说不清，不装作相等」同一纪律，写成约束 26）。
  界面那句 `comparable === false` 的文案跟着改准（原来只提 semver，现在还包括「没找到它的 package.json」）。
  **另外补了约束 27 和一类新断言**：README 协议表抄了一份 `status()` 字段清单，本轮刚加过
  `agentTools*` 四个字段，正是最容易漂的时机 → 用 `topLevelFields`（按花括号深度切；清单里有
  嵌套的 `runningSessions[{…}]`，朴素的 `[^}]*` 只会匹到最内层那一段 —— 这个坑本轮踩过一次，
  第一版断言因此恒真）把它解析出来与代码实际键**双向**比对。
  探针 338 → **344 项全绿**（新增 realpath 三例 + nearest 不冒充 + 文档自洽双向两例）；
  `index.js` 1453 → **1470 行**；**未发版**（用户选「先只提交」）：`package.json` 仍是 `0.10.0`，
  tag `0.10` 指向首个提交、**不含**本修复，下次发版必须 bump `0.11`，不要 force-push 覆盖已推的 tag。
  验证边界：本修复改的是 `index.js`，**要重启 dsh 才生效**；沙箱里不能自重启（`systemctl --user`
  连不上 user bus），所以「重启后界面显示 `0.2.0-rc.2`、来源 `package`」这一条仍需用户在界面上核。
  顺带把文档里所有现场数字重算同步（探针数、行数、类数、DSH 版本清单三条、硬性约束 27 条）。

- `2026-10-18T10:35:23+0800` · **样式 + 探针缺陷：字号按用户指定放大，探针不再读真实状态文件**。两件事一起做，
  因为第二件是用户操作直接撞出来的。
  ① 用户给出左上角实际 DOM（`span.dspro_brandName`）并要求「字体 20、dspro_run 字体 16」。
  改之前先查官方那一行的盒模型（`grep -o "_brandName{[^}]*}" …/dsh-client-ui-sidebar/lib/client.js`）：
  官方 `_brandName`/`_brandIdentity` 都写死 `height:24px` + `align-items:center`，
  `_logoRow` 是 `height:60px; padding:8px 0`（净 44px）。所以**字号放大时行高必须 ≤24px**，
  否则会把官方那一行的行盒撑变形 —— 我第一版顺手写的 `line-height:28px` 就是这么错的，查证后收回
  24px（chip 用 20px + 上下 2px 内距 = 24px 总高）。圆点 5px→7px、`gap` 4→5、内距 1px 6px→2px 8px
  随字号一起放大。CSS 是注入的字符串、假 DOM 不看样式，渲染层测不到 → 用三条源码断言钉住
  （20px / 行高 24px / chip 16px+20px），变异测试四个方向全被咬（改回 16px、行高写 28、chip 回 10px、
  chip 行高写 24 各 1 项失败）。README 三处「16px 加粗」同步为 20px。
  ② 跑探针时它**崩了**（组 7 `fake.tools.get('dsh_restart_status').execute()` → TypeError）：
  用户 10:28 在界面上把「开放给 agent」关掉了，而 `apply()` 读的是**真实** `~/.dsh/setting-pro.json`
  → 一个工具都没注册 → 测试红。**「测试跑不跑得过」取决于用户界面上的勾选**，这是探针的缺陷
  （它一直号称不写真实状态文件，却会读）。修法：import 之后立刻把 `DSH_HOME` 指到仓库里的
  `.probe-env/`（先删里面那个文件，让「没有该键 → 按缺省注册」这条路径稳定），并加断言钉住
  `stateFilePath()` 落在临时目录 —— 写成约束 28。第一版我插在文件中段，位置太晚（组 7 已经跑完），
  `stateFilePath()` 是调用时读 env 而不是 import 时读，所以必须挪到 import 正后方。
  顺带确证：我自己调 `dsh_restart_status` 得到 `unknown tool` —— 那个开关**对模型侧确实即时生效**。
  探针 344 → **348 项全绿**（字号三条 + 环境隔离一条）；`client.js` 1991 → **1997 行**、
  `probe.mjs` 1768 → 1783 行；`.gitignore` 加 `.probe-env/`。本轮只动 `client.js`（字号）与探针，
  **Host 半边未改** → 字号**刷新页面**即生效，不需要重启 dsh。真实状态文件全程未被探针写过（10:28 那份原样）。

- `2026-10-19T00:50:00+0800` · **修复：四个在跑的会话悬停显示同一个标题（用户实测截图为证）**。
  现象里藏着两条线索：四个会话的**工作区各不相同**（`dsh_setting_pro` / `dsh_sidebar_terminal` / `.dsh`），
  标题却全是同一个 `/init-architect`，并且后面还跟着字面量 `（undefined）`。
  **先查证不猜**：读官方 `dsh-agent` 的 `enter()`，看到 `const id = agent.id; if (id !== agent.session.id) throw …`
  —— `ctx.agents.list()` 的条目上 id 挂在 **`agent.id`**，**没有 `agent.sessionId`**。
  而我写的是 `String(agent.sessionId)` → 每个会话都得到字符串 `"undefined"`：
  ① 标题缓存 key 全撞成同一个 → 第一个会话折出的标题被复用到全部（工作区不缓存，所以看着是对的）；
  ② `describeRunningSession` 见 id 非空就拼括号 → 那个 `（undefined）`。
  修法：新增顶层导出 `agentIdOf(agent)`（取 `agent.id`，退 `agent.session.id`，都没有返回**空串**），
  且空串时**不读也不写缓存**（宁可多折一次标题，也不能让不同会话共用一个槽）。
  **探针为什么没抓到**：假 agents 同时给了 `sessionId` 和 `session.id`，比真实更宽松 ——
  与 2026-10-17 那个 localStorage 洞同源（假实现宽容 → 断言恒真）。现在假数据只给真实字段，
  并补三类断言（三会话各拿自己的标题 / sessionId 不是 `"undefined"` / 无 id 条目不进缓存）。
  变异测试：改回 `agent.sessionId` → 9 项失败；去掉 `session.id` 兜底 → 1 项；空 id 也进缓存 → 1 项；
  用 `String()` 造 `"undefined"` → 6 项。
  ⚠️ 修复在 `index.js`，**要重启 dsh 才生效**；重启前悬停仍是同一个标题。

- `2026-10-19T01:10:00+0800` · **功能：排程重启时在状态指示后面加感叹号**（用户 2026-10-18 要求）。
  chip 文字后挂一个独立 span（只有它能单独吃 warn 色，不污染忙时绿底 / 闲时灰字），
  悬停与 `aria-label` 都补一行「已排程：等所有会话空闲后重启 DSH」（读屏拿不到悬停文本，所以 aria 里也写）。
  **空闲但已排程也标** —— 那正是「马上要重启」，不标等于告诉用户没事发生。
  踩到一个隐蔽坑：`busyStore.set()` 的短路比较原本只比 `busy/count/sessions`，
  「点了排程但会话状态没变」那一帧会被判成没变化而丢弃，感叹号要等别的字段变了才出现 ——
  现在 `armed` 一起比，探针专门用「空闲态只翻 armed 再轮询」这一帧钉住它。
  色值只用确认存在的 token（`--dsw-alias-state-warn-primary`，本机实测 11 处引用）。
  变异测试：去掉 armed 短路比较 → 6 项；get 不带 armed → 6 项；不渲染 → 4 项；取消不移除 → 1 项；
  轮询不读 armed → 6 项；悬停不说明 → 1 项。

- `2026-10-19T02:55:00+0800` · **功能：「运行中」从左上角品牌行迁到左下角 `sidebar.footer.action`**
  （用户 2026-10-19：「改为 左下角悬浮显示」）。先侦察：官方 `dsh-client-ui-sidebar` 把这个槽位声明成
  `kind:"list"` / `scope:"root"`，渲染在 `footArea > footerActions`，把 `{ wide }` 透给注册者，
  官方自己只占 `id:"cordis-panel"` 一格 —— 所以走**槽位注册**（不抢 DOM）：自己的 id `run-status`、
  `order: 10` 排在官方面板之后。品牌行里整套 chip DOM 注入（`runNode`/`removeRun`）删掉，
  那一行只剩「机器名兜底 + 更新箭头」，188px 的横向预算终于松了。
  **顺手补上一个真实测试缺口**：`busyStore` 是模块级单例，探针没法把它重置成「从没读到过」，
  于是「未知不画」这条**测不到**（第一版变异测试就漏了它，显示 MISSED）。把判据抽成纯函数
  `describeChip(state, t)` 后可以喂 `null` / `known:false`，补测后才被咬住。
  变异测试：挂回品牌槽位 → 31 项；order 写 0 → 1 项；两态塌成一个 → 2 项；不画感叹号 → 3 项；
  抢官方 id → 1 项；未知也画 → 1 项；计数写死 → 2 项；无障碍名丢内容 → 2 项。

- `2026-10-19T03:15:00+0800` · **功能：设置页分 UI / Host / Agent 三栏**（用户要求「增加 tab」）。
  按**读者是谁**分，不按存储位置分：`UI` 改的是你看到的样子（尺寸、机器名字、那一行开关；
  机器名的值虽然存 Host，但改的是左上角显示）、`Host` 是你对着这台机器做的运维动作（三个按钮 + 版本块）、
  `Agent` 管的是**模型能看到什么**（「开放给 agent」从 Host 运维块里拆出去，因为读者完全不同）。
  分区状态用 store 而不是 `useState`，两个理由：① 假 React 的 `useState` setter 是空操作，
  探针切不了 tab 就**测不到分区隔离**（而这正是唯一可能出错的地方）；② 两块都要读 `/status`，
  各自轮询就是两份 2s 请求 → 抽成 `hostStatusStore` + 引用计数的 `useHostStatusPolling`（一份定时器），
  提示语也共享，顺带修好「点了排程再切栏，提示就没了」。块归属只有一处真相 `tabOfBlock(name)`。
  偏好落 `dsh.setting-pro.tab`。**探针抓到我自己一个真 bug**：`init()` 原来写成「只有合法才赋值」，
  于是残留旧值会冒充「恢复成功」——用户把 localStorage 改成乱码时，界面停在一个他并没选过的分区上；
  改成无条件赋值（坏值 / 没存过一律落 `ui`）。
  变异测试：6 个方向全被咬（归错栏 → 5 项、不按分区过滤 → 5 项、init 条件赋值 → 2 项等）。

- `2026-10-19T03:30:00+0800` · **功能：版本检查区分 latest / next / alpha，用户可选通道；有新版本时 logo 处显示向上箭头**。
  `summariseVersions(current, tags, channel)` 加第三参：默认 `auto`＝所有 dist-tag 取最高（0.4.0 起的既有行为，
  加通道不偷偷改结论）；指定通道只跟那条线比。**通道不存在时不偷偷退回 auto**（那会把「这条线没发布」
  说成「已是最新」），额外给 `channelMissing` 且 `newer`/`upToDate` 都不置真。
  关键设计：**缓存只存 registry 返回的原始 dist-tags，结论按通道现算** → 切通道是纯本地重算，
  不打 registry、不用等 6h 过期、也不会因为缓存里存的是上一个通道的结论而互相污染。路由 `?channel=`。
  箭头判据 `updateAvailable()` 有一条硬规则：**`current` 为空时绝不标「有更新」** ——
  拿不到基准就没资格下结论（这正是 2026-10-18 版本误报 bug 的反面）。
  版本轮询从 `VersionBlock` 提到 `apply()` 里（5 分钟，`versionStore`）：那个组件只在打开设置页时挂载，
  而箭头要**常驻**在 logo 上；设置页与箭头读同一份 store，两处不会给两个结论。
  通道偏好落 `dsh.setting-pro.channel`。
  探针：415 → **427 项全绿**；字典 113 → **119 键**（zh/en 仍严格相等）；行数 `index.js` 1514 /
  `client.js` 2515 / `probe.mjs` 2125。
  变异测试：9 个方向全被咬（挂回品牌槽位 31 项、order 0 → 1 项、两态塌成 1 个 → 2 项、
  不画感叹号 → 3 项、抢 id → 1 项、未知也画 → 1 项、计数写死 → 2 项、aria 丢内容 → 2 项）。
  生效边界：箭头与通道选择在 `client.js`（刷新页面即可）；`?channel=` 与标题取 id 在 `index.js`（**要重启 dsh**）。

- `2026-10-19T05:14:00+0800` · **修复：左下角的「运行中」在真机上根本不出现**（用户实测）。
  根因：`busyStore.get()` 每次都 `return {…}` 新建对象。React 18 的 `useSyncExternalStore`
  **明确要求 getSnapshot 结果被缓存** —— 每次新建会让它每渲染一次就判定「快照又变了」，
  于是无限重渲染：开发模式抛 “The result of getSnapshot should be cached to avoid an infinite loop”，
  生产模式表现为**组件根本挂不上来**。
  **为什么探针 427 项全绿也看不见**：假 React 的 `useSyncExternalStore` 只是 `getSnapshot()` 调一次
  拿返回值，**不跑渲染循环**。这是「假实现比真实现宽松」的第三例
  （前两例：假 agents 同时给 `sessionId` 与 `id`、假 window 引用未声明的 `storage`）。
  也解释了为什么以前没这问题：旧的「运行中」是**纯 DOM 注入**，不走 React；这轮改成槽位组件才踩到 ——
  **换实现机制会引入旧机制不存在的失败模式**，这条是新增约束 29 的由来。
  修法：store 里缓存 `_snapshot`，`get()` 返回同一引用直到 `set()` 置空重建（引用变化才是 React 认的「变了」）。
  同时审计了另外四个 store 的 `get()`：`hostStatusStore` / `versionStore` / `modelPillStore` /
  `settingsTabStore` / `machineNameStore` 都返回已存字段本身（引用稳定），只有 `busyStore` 每次新建。
  验证：探针 427 → **430 项全绿**（新增三条：连续两次 get 同引用 / set 后换新引用 / 新引用立刻稳定）。
  变异测试：`get()` 改回每次新建 → 2 项失败；`set()` 不置空快照 → 13 项失败
  （第二个变异顺带把「空闲态」测红，说明状态推进本身就依赖引用变化）。
  只改 `client.js` → **刷新页面**即生效，不用重启 dsh。

- `2026-10-19T20:05:00+0800` · **「运行中」状态指示整体移除**（用户原话：「runging 部分,直接移除」）。
  背景：这个指示一共搬过三次家 —— logo 后面（0.7.0，忙时才显示）→ 常驻两态 + 悬停明细（0.8.0）→
  左下角 `sidebar.footer.action` 槽位（2026-10-19 上午）。用户看过真机截图后判定**这个功能本身不要了**，
  不是位置问题，所以是**整个删掉**，而不是再挪一次。
  删掉的东西（`client.js` 2263 → 2262 行，但删的多、净行数变化小是因为顺带补了注释）：
  `busyStore`（含 `_snapshot` 缓存与 `known` 判据）、`signatureOf`、`runningHoverText`、
  `describeChip`、`RunStatusChip`/`mountRunStatus`、`startBusySource`（5s `/status` 轮询）、
  `FOOTER_SLOT`/`RUN_ID`/`RUN_ORDER`/`runStatusState`、整套 `.dspro_run*` 样式（药丸/圆点/呼吸动画/
  空闲态/排程感叹号）、4 个字典键（`runLabel`/`runIdleLabel`/`runIdleHover`/`runArmedHover`），
  以及探针里 44 条相关断言（430 → **386 项**，17 → 16 类）。
  **保留的**：Host 侧 `/status` 的 `busy`/`runningCount`/`runningSessions` 一个字段都没动 ——
  设置页 Host 分区那行状态（「当前空闲」/「有 N 个会话在运行」）和「空闲后就重启」的判据都还在用它们。
  客户端只是不再单独为 chip 起一份 5 秒轮询，省掉一路请求。
  删断言时踩到一个坑，已记进探针注释：把「第一轮 apply 的 disposer 循环」一起删掉了，
  于是那个 30 秒对齐定时器仍在跑，把机器名节点插回下一段换上的假 DOM，
  让「兜底: 卸载后节点撤掉」变成**假失败**（看着像功能坏了，其实是测试自己没收摊）。
  连带更新：AGENTS 删掉原约束 21（状态指示）并把 22–29 重排为 21–28（共 **28 条**）、
  测试策略删掉第 14 类并重排（**16 类**）、测试环境里 `Star` 那节的类号引用同步；
  README 删掉功能表那一行、侧边栏示意图里的 chip、排错表 6 行、界面验证「状态指示五条」与已知边界一段；
  IMPLEMENTATION §六 改写为「已移除：留作记录」，保留两条仍然成立的结论
  （Host 口径 vs 只读 DOM 的取舍、React 18 快照引用那个坑），章节号不重排以免其它文档的引用失效。
  ⚠️ 仍然要**刷新页面**才看得到变化（`client.js` 改动）。

- `2026-10-19T20:26:00+0800` · **发布 `0.11.0`（tag `0.11`）**。
  把 `0.10` 那个「tag 与 package.json 名字不唯一」的歧义收掉：`0.10` 只指向首个提交
  （不含 realpath 修复、不含三栏设置页 / 通道 / 箭头、不含标题取 `agent.id` 的修复、
  也不含这次删掉的「运行中」），`package.json` 却一直写着 `0.10.0` —— 装 `#0.10` 拿到的是旧代码。
  现在 `package.json` = `0.11.0`、tag `0.11` 打在含全部改动的那个提交上，两者一致。
  `0.11` 相对 `0.10` 的用户可见变化：
  - **「运行中」状态指示整体移除**（本次）；左下角 footer 与 logo 行都不再有它；
  - 设置页分 **UI / Host / Agent** 三栏，偏好落 `localStorage`；
  - **版本通道选择**（auto / latest / next / alpha）+ logo 处**更新箭头**；
  - 修复「运行中的会话标题全都一样、带着（`undefined`）」——`agent.sessionId` 并不存在，
    真正的字段是 `agent.id`，取错导致标题缓存按同一个 `"undefined"` 键互相覆盖；
  - 修复 dsh 版本读成 `1.7.1`（版本管理器自己的版本）——`resolveDshVersion` 先 `realpath` 再往上找；
  - 修复「运行中」迁到槽位后**完全不显示**——React 18 `useSyncExternalStore` 要求快照引用稳定。
  发版三处一起动（`package.json` + tag + 文档版本行），`0.10` 保持原样不动（不 force-push 已推引用）。

- `2026-10-19T20:47:26+0800` · **logo 处补回「已排程重启」徽标（修复：排程期间没有任何常驻提示）**。
  用户报：「排程重启时，logo 处的提示没看到」。排查结论：不是坏了，是 **20:05 那次「运行中」整体移除**把
  排程提示一起删没了 —— 排程状态原先是 chip 上的感叹号，chip 一走，界面上只剩设置页里那行字；
  用户排完程关掉设置页（或刷新页面、或由 agent 调 `dsh_restart_schedule`）就再也看不到「等一下要重启」。
  这次的补法**只补排程那一小块**（不是 chip 回归，不显示忙闲）：
  ① `startStatusSource()`：`apply()` 里起一份**独立 5s `/status` 轮询**写进 `hostStatusStore`。
  为什么不复用设置页那两份 2s 轮询：它们挂在组件的 `useEffect` 里，只有设置页打开时才有定时器，
  而徽标要常驻；读失败保持上次结论（不把 `armed` 抹成 false），未知（`null`）不画。
  ② `startBrandExtras()` 增加第三个 DOM 节点 `armNode`：`armed === true` 时在品牌身份后插
  `warn` 色 `.dspro_armBadge`（文案复用 `scheduleArmed`「已排程」，`title`/`aria-label` 复用
  `opsArmedPrefix`/`opsArmedSuffix`「已静默 N 秒 / 10 秒」与 `opsArmedBusyPrefix`/`opsArmedBusySuffix`
  「仍有 N 个会话」，**没新增字典键**）；取消排程即撤掉；与更新箭头共存时顺序为「身份 → 徽标 → 箭头」。
  样式只用主题 token（`--dsw-alias-state-warn-tertiary` 底 + `--dsw-alias-state-warn-primary` 字），
  11px / 16px 行高，不撑破官方 24px 品牌行；名字仍是 `min-width:0` 省略号优先。
  ③ 探针 386 → **399 项**（新增 13 条）：常驻轮询在 `apply`（设置页一次都没渲染也发过 `/status`）、
  无排程不画、排程时位置与文案、闲/忙两种悬停、`aria-label` 与 `title` 一致、徽标在箭头之前、
  取消即撤、未知不画、warn token 与 11/16px 行高。
  连带文档：README 功能表 + logo 走查 + 验证清单各加一条；AGENTS 探针/浏览器行、结构图、测试策略第 13 类、
  界面核对计数同步；IMPLEMENTATION §六.3 加一句、§十一 新增「4. 排程徽标」。
  只改 `client.js` 与 `probe.mjs` → **刷新浏览器页面**即生效，Host 半边没动、不用重启 dsh。

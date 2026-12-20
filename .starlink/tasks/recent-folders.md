# 最近打开的文件夹

- 状态：已结束
- 当前步骤：9 交付完成（已合并到 main 并推送到 origin/main；任务记录已提交；人工验证三项用户已报告通过）
- 创建：2026-12-19　更新：2026-12-19

## 目标

用户原话："下一个任务，我想把之前打开的文件夹做一个历史，记录历史，然后支持快速打开这一个文件夹。然后打开文件夹的时候有两种方式，一种是新的窗口，另外一种是直接使用当前的，替换到当前的窗口。其实这个行为就是跟VS Code的那一个打开项目是类似的。"

负责人复述的最小改动：在 AppPreferences 里像 recentFiles 一样记一份最近工作文件夹列表（setWorkspace 时写入）；在菜单和侧栏提供"最近的文件夹"入口，每一项都能选"在当前窗口打开"（替换当前窗口的工作文件夹）或"在新窗口打开"。

## 授权

| 项 | 是否授权 | 用户原话 | 时间 |
|---|---|---|---|
| 实现 | 是（在 .claude/worktrees/recent-folders/ 新分支实现，自验后送 Codex 代码审查；审查意见带回给用户） | 选择「实现 + 送 Codex 审查（推荐）」 | 2026-12-19 |
| 范围内修复 | 否（实现授权时用户选了不含自动修的选项） | | |
| 范围内修复 | 是：第 1 轮建议修的 8 条（#1 #2 #3 #5 #7 #10 #14 #15）；之后各轮审查中符合 develop.md「自动修」标准的意见自行修复并复审 | "你先改吧，然后你根据Skill里面的规则进行自动的修复。" | 2026-12-19 |
| 范围内修复 | 是：退出确认 confirmQuit（R2-1、R3-3）和恢复读取失败文件多出欢迎页（R2-7） | "那你先处理前两个。后面这个我遇到了，我再跟你说。" | 2026-12-19 |
| 提交 | 是（提交本任务的 Starlink 记录） | "提交推送" | 2026-12-19 |
| 推送 | 是（main 推送到 origin/main） | "提交推送" | 2026-12-19 |
| 合并 | 是（recent-folders 合并到 main） | "可以合并吧" | 2026-12-19 |
| 部署 | | | |
| 启用 | | | |

## 调查记录（负责人，2026-12-19）

- 工作文件夹按窗口保存：`Workbench.workspace`（Sources/MDLite/Workspace.swift:191），`setWorkspace(_:)`（Workspace.swift:401）只换文件树和 Git 状态，不动标签页；只额外记了一个 `lastWorkspace`（新窗口默认值，AppScenes.swift:13）。
- 没有文件夹历史。文件历史在 `AppPreferences.recent`（AppPreferences.swift:32、83-100），最多 12 条，存 UserDefaults `recentFiles`。
- 打开文件夹的入口：文件菜单"打开文件夹…"⌘⇧O（AppScenes.swift:121）、侧栏打开按钮下拉"工作文件夹…"（Sidebar.swift:72）、空标签页"打开工作文件夹"链接（MDLiteApp.swift:931）、拖文件夹进窗格（Tabs.swift:79）、文件树右键"用作工作文件夹"（Sidebar.swift:639）、Finder 打开文件夹（DocumentRouter.open，Workspace.swift:517）。全部是替换当前窗口。
- 新窗口：`DocumentRouter.openWindow(DocumentTarget(workspace:))`，"新窗口"菜单已这样用（AppScenes.swift:116）。
- 会话恢复按窗口记录 workspace（Session.swift）。

## 已定决策

- 方案文档：.starlink/tasks/recent-folders.plan.md
- 2026-12-19 用户选择：替换当前窗口=「像 VS Code 整窗替换」；入口=「文件菜单子菜单、侧栏打开下拉、空标签页」；选窗口=「点击替换，⌘ 点击开新窗口」
- 2026-12-19 用户选择：无文件夹时=「保留下来，并入新文件夹」；适用入口=「所有换文件夹的入口」

## 工作位置

- 分支：recent-folders（已快进合并到 main ec594fb 并删除）
- 工作树：.claude/worktrees/recent-folders（已删除）
- 基线：9492840

## 执行记录

| 时间 | 执行者 | 模型 | 做什么 | 结果 | 回执 |
|---|---|---|---|---|---|
| 2026-12-19 | 负责人（当前会话） | claude-opus-5-5 | 实现，任务分支提交 34fc925 | swift test 81/0 失败；build-app.sh 成功 | 无 |
| 2026-12-19 | 负责人（当前会话） | claude-opus-5-5 | 修复第 1 轮 8 条，提交 5018296 | swift test 84/0 失败（新增 3 条修复前均失败）；build-app.sh 成功 | 无 |
| 2026-12-19 | 负责人（当前会话） | claude-opus-5-5 | 按用户授权修 R2-1、R3-3（退出与换文件夹共用 DocumentRouter.confirmDiscard(in:)）和 R2-7，提交 ec594fb；替换本地 app（进程 24875） | swift test 90/0 失败（R3-3、R2-7 新测试修复前失败；R2-1 需弹窗，无自动测试）；隔离副本退出后会话完整 | 无 |
| 2026-12-19 | Codex（sl review） | gpt-6.3-astra xhigh | 第 3 轮复审，简报 briefs/recent-folders-code-r3.md | 退出码 0，issues，4 条 | .starlink/runs/recent-folders/20261219-173948-code |
| 2026-12-19 | 负责人（当前会话） | claude-opus-5-5 | 自动修 R3-1，提交 40e2452；构建并替换本地运行的 app（进程 19730） | swift test 87/0 失败（新测试修复前失败）；build 成功 | 无 |
| 2026-12-19 | Codex（sl review） | gpt-6.3-astra xhigh | 第 2 轮复审，简报 briefs/recent-folders-code-r2.md | 退出码 0，issues，7 条 | .starlink/runs/recent-folders/20261219-172836-code |
| 2026-12-19 | 负责人（当前会话） | claude-opus-5-5 | 自动修第 2 轮 R2-2、R2-5（含 R2-6 的焦点处理），提交 5c1a139 | swift test 86/0 失败（新增 2 条修复前均失败）；build 成功；隔离副本实测退出时会话仍保存窗口和标签 | 无 |
| 2026-12-19 | Codex（sl review） | ~/.codex/config.toml 默认 | 代码审查第 1 轮，简报 .starlink/tasks/briefs/recent-folders-code-r1.md | 退出码 0，issues，15 条；实际模型 gpt-6.3-astra xhigh；swift test 未能在沙箱运行 | .starlink/runs/recent-folders/20261219-090941-code |

## 审查

| 轮次 | 对象 | 版本哈希 | 报告 | 结论 |
|---|---|---|---|---|
| 3 | 5c1a139 | e1666adc512b8666b96d9d346428db46f854bb133af6821306722ba71535df84（前后一致，事后核对一致） | .starlink/runs/recent-folders/20261219-173948-code/report.json | issues，4 条 |
| 用户授权修复后 | ec594fb | 76588dea82d8dcbd330f50ba435acc58efb5b8aa99cbf25654be2c0502cef640 | 无 | 未复审（审查循环已满 3 轮） |
| 3 后 | 40e2452 | 394b6745851f1f5bc00202bdab4f72375b14a9172fceda2b19092cef3b1f0e04（工作树，不含方案文档） | 无 | 未复审：已满 3 轮；R3-1 修复只改 switchFolder 两行和 README |
| 2 | 5018296 | c6dca738842e391c1a19546323de00b9e623eb216f59144009a603665dbf7311（前后一致，事后核对一致） | .starlink/runs/recent-folders/20261219-172836-code/report.json | issues，7 条 |
| 1 | 34fc925（基线 9492840）+ 方案文档 | 717bce325434b3e0205ca8413a3e72eaf41ada68f4230beadedb44a0e6baf7c7（运行前后一致，事后 sl state 核对一致） | .starlink/runs/recent-folders/20261219-090941-code/report.json | issues，15 条 |

### 第 1 轮归类（负责人核实，2026-12-19）

未授权"范围内修复"，建议修的全部交给用户决定。

- 交给用户（建议修）：#1 取消切换后被选"不保存"的草稿变干净（ReaderStore.swift:279 置 isDirty=false，switchFolder 中止时不复原）；#2 启动恢复无文件夹窗口时沿用 lastWorkspace，进而覆盖该文件夹记录（Workspace.swift init，restore 对 nil 不清除）；#3 restoreTabs 不去重，同一文件在两个窗口各有一个可写编辑器；#5 拖出标签页若交接失败，新窗口会恢复文件夹历史（detach 传 reopensFolderTabs: false 即可，不比基线差）；#7 另存为成功的标签页没进快照（快照在确认之前）；#10 每次换文件夹恢复标签页都会把这些文件推到最近文件顶部（open 内 addRecent）；#14 前面的标签失效后选中项错位（基线 restore 已有，本次更常触发）；#15 空标签页只列 5 个，README 写 10 个。
- 不改：#4 加载中的网页标签可被新笔记复用——基线 openRemote/canReuseForNewDocument 已有，启动恢复同样触发，不在本任务；#6 粘贴的临时文本切换时丢失——界面已声明临时文本不保存，基线关标签/关窗同样不保存；#8 符号链接与真实路径算两个文件夹——少见，后果只是列表重复一项，不丢数据；#9 启动 1.5 秒内 ⌘⇧N 取走待恢复会话——基线 Session.nextWindow 已有；#11 文件夹被删后原路径变成普通文件——极少见；#12 同时拖入文件夹和文件，文件落到旧窗格——少见，重拖即可，不丢数据；#13 移除/清空后 folderSessions 底层记录到下次会话保存才清理——tabs(for:) 已按列表过滤，行为正确，任一窗口变化 1.5 秒后或退出时即清理。

### 未采纳的意见

### 第 2 轮归类（负责人核实，2026-12-19）

- 自动修（必现 Bug，本任务代码，新测试修复前失败）：R2-2 关闭的窗口仍留在 DocumentRouter，"已打开就切过去"会去激活已关闭的窗口、并参与会话保存（testClosedWindowLeavesTheRouter）；R2-5 保存询问时逐个 focus，成功切换后记录的选中项变成最后保存的标签（testSavingABackgroundTabKeepsTheSelectionRemembered，第 1 轮修 #7 时引入）。R2-6 随 R2-5 处理：取消时先还原各窗格选中，再把阻止切换的标签放到前面，保存错误可见。
- 交给用户：R2-1 退出时对草稿 A 选"不保存"、对 B 取消，之后换文件夹 A 静默丢失——根因在基线 confirmQuit，同样的还原逻辑可加到 confirmQuit；R2-7 恢复读取失败的文件（>5MB、非 UTF-8）会多一个欢迎页——基线 restore 已有，改法一行。
- 不改：R2-3 通过目录符号链接打开同一文件产生两个编辑器——与第 1 轮符号链接意见同类，少见；基线 DocumentRouter.open 的去重同样不解析符号链接；R2-4 恢复时因被其他窗口占用而跳过的标签会从该文件夹记录中消失——文件仍在另一个窗口打开，不丢数据，手动再开即可。
- 负责人实测发现（交给用户）：冷启动时从 Finder 打开文件会开出两个窗口（基线 9492840 隔离副本同样如此），空窗口与有标签的窗口共用 lastWorkspace，空窗口后写入会把该文件夹的标签记录覆盖为空。

### 第 3 轮归类（负责人核实，2026-12-19）

- 自动修（没做到已定方案"打开文件夹恢复上次标签页"，必现）：R3-1 关闭文件夹后在原窗口从空标签页重开，不恢复且把记录覆盖为空（testReopeningAClosedFolderInTheSameWindowRestoresItsTabs 修复前失败）。改为：无文件夹窗口只有空白标签页时照常恢复。README 和方案同步。
- 交给用户：R3-2 冷启动时 Finder 打开文件夹与会话恢复的时序——时序问题，未在 GUI 复现，与冷启动开出两个窗口同属启动路由问题；R3-3 成功退出时 confirmQuit 逐个 focus 改变记录的选中项——根因在基线 confirmQuit，与 R2-1 可一并修。
- 不改：R3-4 关掉所有窗口后从菜单打开没有记录的最近文件夹，新窗口显示欢迎页而非空标签页——基线首个窗口显示欢迎页的规则，欢迎页同样有打开入口，少见。

## 验证

### 自动验证

| 检查 | 命令或方法 | 针对的版本 | 结果 |
|---|---|---|---|
| 单测与集成测试 | swift test | 34fc925（2068f880b3b7ccc275cd844628849cebb5bed81aea6df8384f4cf07294e17106） | 81 个，0 失败 |
| 去重测试有效 | 把 pushing 改回旧的 `$0 != url` 比较 | 34fc925 | 失败（出现重复项），恢复后通过 |
| 整窗替换集成测试有效 | 去掉 switchFolder 里的 restoreTabs | 34fc925 | 3 条断言失败，恢复后通过 |
| 构建 | MDLITE_ARCH=arm64 ./scripts/build-app.sh（工作树 dist/） | 34fc925 | 成功 |
| 退出时会话保存（R2-2 修复后的回归） | 改 bundle id 的隔离副本：open 文件→退出→读 defaults→再启动→退出 | 5c1a139 | 会话保存了窗口和标签，重启后恢复 |
| 单测与集成测试 | swift test | 40e2452 | 87 个，0 失败 |
| main 合并后测试与构建 | git merge --ff-only；swift test；build-app.sh；运行中的 app 换成 main dist 构建（进程 26607） | main ec594fb | 90 个，0 失败；构建成功 |
| 替换本地运行的 app（最终版） | 退出进程 9750，启动工作树 dist 构建 | 40e2452 | 成功，进程 19730 |
| 替换本地运行的 app | 退出主仓库 dist 的旧进程 26733，启动工作树 dist 构建（用户原话："你来做替换吧。"） | 5018296 | 成功，进程 9750 运行中 |

### 人工验证

| 检查 | 验证人 | 平台和构建 | 结果 | 时间 |
|---|---|---|---|---|
| 菜单里 ⌘ 点击最近文件夹开新窗口 | 用户 | macOS，本地构建（ec594fb 前后，用户本地运行版） | 通过（用户原话："前面那3个我都验证通过了。"） | 2026-12-19 |
| 有未命名脏笔记时换文件夹，取消后窗口和笔记保持原样 | 用户 | 同上 | 通过 | 2026-12-19 |
| × 关闭文件夹后从空标签页点回，标签页恢复 | 用户 | 同上 | 通过 | 2026-12-19 |

### 没有验证的部分

- 真实界面：终端没有 Apple Events/辅助功能权限（osascript 报 -1743），负责人无法点击 app。菜单、侧栏、空标签页三个入口，⌘ 点击（NSEvent.modifierFlags）是否能在菜单栏菜单里识别，未命名脏文档弹窗和取消，均需用户在真实 app 中验证。
- 实现与方案的偏差：方案写"不存在的文件夹在列表中置灰"，实现改为点击时弹窗提示并从列表移除，不置灰。

## 等用户决定

- 启动路由：用户决定暂不处理，"后面这个我遇到了，我再跟你说。"（2026-12-19）。原内容：冷启动从 Finder 打开文件开出两个窗口（基线已有）、R3-2 冷启动打开文件夹的时序。
- 已修（ec594fb）：退出确认 confirmQuit：R2-1 取消退出后被选"不保存"的草稿变干净；R3-3 成功退出时选中项被改。复用 switchFolder 的还原逻辑。
- 已修（ec594fb）：R2-7 恢复读取失败的文件多出欢迎页。
- 人工验证三项（见没有验证的部分）。


## 用户追加的话

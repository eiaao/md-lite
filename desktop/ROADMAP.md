# Windows 版对齐 macOS 版：路线图与交接

目标：把 macOS 版（`Sources/DocDazi`，Swift）的功能全部对齐到 `desktop/`（Tauri 2 + Svelte 5，Windows 为主，Linux 共用代码）。

- 工作分支：`windows-sync`。基线 `main` 为 bac1c9e。
- **行为以 Swift 源码为准**，README 顶部的中文说明是最快的概览。每期开始前，先从对应 Swift 文件列出行为清单，作为该期验收清单。
- 代码注释里的 `contract.md` 指本文“接口约定”一章，章节号（§1–§8）一致。

## 进度

| 期 | 内容 | 状态 |
|---|---|---|
| 0 | 每窗口文档模型、Rust 服务层、Svelte 重写、测试 | 已实现；Windows 上 T1–T8、重启、查找、裸域名渲染已通过，仓库所有者已用单 exe 验收。未测：安装程序、双击打开 |
| 1 | 多窗口、双窗格、更多文件类型 | 已实现，仓库所有者已在 Windows 上验收（1.1–1.9） |
| 2 | 本仓库对 macOS 版的改动（中文、右侧大纲、Git 等） | 已实现，仓库所有者已在 Windows 上验收（2.1–2.11） |
| 3a | 笔记与文件：3.1–3.7、3.13 | 已实现，仓库所有者已在 Windows 上验收 |
| 3b | 网页、终端、演示、数学公式、导出、更新：3.8–3.12、3.14、3.15 | 已实现，仓库所有者已在 Windows 上验收；自动更新待填入正式公钥 |
| 4 | 图片、PDF、音视频、SVG、Jupyter 笔记，GBK 和 UTF-16 编码（macOS f326ba4..d3d1ff4） | 已实现，仓库所有者已在 Windows 上验收 |

第 0 期最后两批修复（4dcfce3、7f0ff84）没有再经代码审查。

## 开工准备

需要 Node 22、Rust 1.89 或更新、Visual Studio C++ 生成工具。

```powershell
git clone -b windows-sync https://github.com/eiaao/md-lite.git
cd md-lite\desktop
npm ci
npx playwright install chromium
```

| 命令（在 `desktop` 目录） | 作用 |
|---|---|
| `npx tauri dev` | 调试运行 |
| `npm test` | 前端单元测试（vitest） |
| `npm run test:e2e` | 界面测试（Playwright，内存平台，不启动 Tauri） |
| `npm run check:contract` | 前端调用的命令是否都在 Rust 注册 |
| `cargo test`（在 `src-tauri` 目录） | Rust 测试 |
| `npx tauri build` | 安装包，输出在 `src-tauri\target\release\bundle\nsis\` |

7f0ff84 时的结果：vitest 64、Playwright 40、cargo 65 全部通过（在 macOS 上运行；cargo 是 4dcfce3 的结果，之后 Rust 未改）。Windows 上同一提交：vitest 64、Playwright 40、cargo 57 全部通过；cargo 少的 8 个只在 Unix 上编译。

第 2 期完成时（Windows）：vitest 157、Playwright 76、cargo 78 全部通过。第 3 期第一批（3a）：vitest 167、Playwright 91、cargo 87 全部通过。第二批（3b）：vitest 182、Playwright 102、cargo 98 全部通过。第 4 期：vitest 193、Playwright 109、cargo 108 全部通过。同步 51837d0 后：vitest 193、Playwright 110、cargo 107 全部通过。同步 a863e39 后：vitest 197、Playwright 112、cargo 108 全部通过。改名为 DocDazi 后：vitest 197、Playwright 112、cargo 109 全部通过。

## 工作规则

- 每期完成后在 Windows 上验收，再开始下一期。合并到 `main` 需要仓库所有者明确同意。不新增 CI 工作流。
- 先写会失败的测试，再修。不为了通过而删除或放宽测试。
- 外部数据只在入口校验一次；不吞错误；不给不可能的状态加分支；不提前抽象。
- 同一处设计连续两轮都在补漏洞时，停下来换统一模型。“冻结”模型就是这样来的。
- 新界面文案要同时有简体中文、英语、西班牙语；行为变化要更新 README。
- `.starlink/`、`.claude/` 不提交。

## 已定的决策

- **范围**：全部对齐。不做 macOS 专有的 Quick Look、Finder 标签、公证，以及设置里的 Mac 默认应用页。
- **应用身份**：`DocDazi`（简体中文界面显示“文档搭子”），`io.github.eiaao.docdazi`，程序文件 `docdazi.exe`，从 0.1.0 开始。更新来源仍是 `eiaao/md-lite`；macOS 版已改为 `eiaao/docdazi`，GitHub 仓库改名后再一起改（`updates.svelte.js`、`tauri.conf.json`、`Cargo.toml`）。
- **旧数据**：以前叫 `MD Lite CN`（`io.github.eiaao.mdlite`）。改名后第一次启动时，把旧数据目录复制到新目录，旧目录不动（`services.rs` 的 `adopt_old_data`）。旧版还在运行时提示先退出。
- **关窗口不询问**（包括最后一个窗口）：有路径的直接保存，未命名的写到 Recovered 并加入最近文件。只有 Ctrl+Q 和安装更新会逐个询问，任何一处取消就整体回滚。
- **外部修改冲突**用正文上方的横幅处理：保留我的、用磁盘的、另存为。
- **关窗格**是把标签并入另一个窗格，不是关闭文档。
- 还没有本仓库 Windows 版的存量用户，不需要兼容旧数据。

## 第 1 期：底座

| # | 功能 | 参考 |
|---|---|---|
| 1.1 | 新建窗口；标签移到新窗口，保留撤销历史和阅读位置 | `Workspace.swift`（`detach`）、`AppScenes.swift` |
| 1.2 | 双窗格：标签在窗格间移动、关闭窗格 | `Workspace.swift`（`place`、`closePane`） |
| 1.3 | 拖动标签或文件：左右半边开窗格，中间加为标签，显示落点预览 | `Workspace.swift`、`DocDaziApp.swift` |
| 1.4 | 窗口置顶 | `Workspace.swift`（`floating`） |
| 1.5 | 文件类型：代码、配置、CSV/TSV 表格、TXT、日志，各有图标 | `FileTypes.swift`、`TextDetection.swift` |
| 1.6 | 日志只读，跟随新行；大日志只读末尾 2 MB | `ReaderStore.swift`（`logTail`、`logWindow`） |
| 1.7 | 压缩成一行的 JSON 自动缩进显示，键顺序不变 | `FileTypes.swift`（`prettyJSON`） |
| 1.8 | 打开和另存为对话框、文件关联按类型处理 | `FileTypes.swift`、`tauri.conf.json` |
| 1.9 | 恢复多个窗口、窗格和各自的标签 | `Session.swift` |

### 1.5–1.8 行为清单（已完成）

- 类型由前端 `src/lib/fileTypes.js` 判断：先看扩展名和文件名，看不出再看内容。取值为 `markdown`、`text`、`csv`、`tsv`、`log`、`svg`、`notebook`、`code:<语言>`、`view:<image|pdf|media>`。保存内容不会改变类型，重新读取和另存为会重新判断。
- 非 Markdown 没有编辑模式（Ctrl+2 进源码）、格式栏和大纲；状态栏显示行数和类型，纯文本仍显示字数。
- CSV/TSV 显示为表格，最多 1000 行，超出时注明总数。代码超过 40 万字符不高亮。
- 日志只读，也不会被 Ctrl+S 写回。超过 2 MB 只读末尾，从整行开始。停在末尾时跟随新行，往上滚就停止跟随，滚回末尾恢复。
- 压缩成一行的 JSON 只在阅读时缩进，文件不变。
- 打开对话框可多选，不按类型过滤；另存为沿用原扩展名。
- 安装程序只把 `.md` 类设为默认打开，其他类型只出现在“打开方式”里（`src-tauri/open-with.nsh`，扩展名清单要与 `fileTypes.js` 的文本类一致；只能查看的图片、PDF、音视频不登记，与 macOS 相同）。

### 1.1–1.4、1.9 行为清单（已完成）

- Ctrl+Shift+N 新建窗口，沿用当前工作文件夹，位置比原窗口错开一点。
- Ctrl+Alt+N 或标签右键菜单把标签移到新窗口，未保存的文字、撤销历史、模式和阅读位置都保留。窗口里只有一个标签时不可用。
- Ctrl+Alt+←/→ 把标签移到左右窗格，没有第二个窗格时新建。最后一个标签离开后窗格关闭。
- Ctrl+Alt+W 或标签栏末尾的按钮关闭窗格，标签并入另一个窗格。
- 标签、左栏文件、从资源管理器拖入的文件：拖到正文左右 30% 在旁边打开，中间作为标签打开；拖到标签栏上插在该标签之前。已有两个窗格时不再分左右。松手前显示落点，Esc 取消。
- 标签可以拖到另一个文档搭子窗口，加入那里的窗格；拖到窗口外的其他地方不做任何事。
- 工具栏图钉让窗口置顶，不跨次保存（与 macOS 相同）。
- 关闭窗口的最后一个文档：留下空白标签页，窗口和工作文件夹保留；再关闭这个空白标签页才关闭窗口（最后一个窗口关闭后应用退出）。最后一个标签移到别的窗口时，窗口随之关闭。
- 只有一个文档时也显示标签栏；只有一个空白标签页时不显示。标签放不下时用滚轮横向移动，当前标签总在可见范围内。
- 重启后恢复所有窗口、窗格、标签、选中项和焦点。窗口大小和位置不恢复。
- 已在另一个窗口打开的文件，会切到那个窗口的那个标签。

实现要点：
- 每个窗格有自己的 `PaneView`（`pane.view`），`workbench.view` 是当前窗格的。窗格内的元素用 `p-` 开头的 class，不用 id。查找高亮名 `find` 由所有窗格共用，各自增删自己的范围。
- 编辑器状态会换到另一个窗格的编辑器里，所以文字变化按文档找窗格，不能依赖创建它的那个 `PaneView`。
- 标签拖动用指针事件（`src/lib/drag.js`），不用 HTML5 拖放，否则会和 Tauri 的原生文件拖放冲突。落点统一由 `src/lib/drop.js` 计算。
- `origin`（来源）和 `kind`（类型）是两个字段，不要合并。

## 第 2 期：本仓库对 macOS 版的改动

来自 `git log 3da0add..main`。

| # | 功能 | 参考 |
|---|---|---|
| 2.1 | 简体中文，默认跟随系统 | `SimplifiedChinese.swift`、`ReadingPreferences.swift`；前端 `src/i18n.svelte.js` |
| 2.2 | 侧栏：操作合为一行，可拖动宽度并记住，双击恢复默认 | `Sidebar.swift`、`DocDaziApp.swift` |
| 2.3 | 按文件名或相对路径搜索文件树 | `Sidebar.swift`、`Workspace.swift`；`WorkspaceFileSearchTests.swift` |
| 2.4 | 支持的文件 / 全部文件；显示隐藏文件；取消扫描上限，只渲染可见行；无扩展名文件按内容识别 | `Workspace.swift`、`TextDetection.swift`；`WorkspaceFilterTests.swift` |
| 2.5 | 去掉工具栏的 GitHub 星标按钮 | 前端 `App.svelte` 的 `star`、`Toolbar.svelte` |
| 2.6 | 文件树显示 Git 状态（M、A、U、!、忽略变灰、文件夹圆点） | `GitStatus.swift`；`GitStatusTests.swift` |
| 2.7 | 最近的文件夹，每个文件夹记住并恢复自己的标签 | `RecentFolders.swift`、`Session.swift`、`Workspace.swift`（`switchFolder`） |
| 2.8 | 退出和切换文件夹共用一套保存询问 | `Workspace.swift`（`confirmDiscard(in:)`） |
| 2.9 | Git 行级变更标记，底部栏有开关 | `GitLineChanges.swift`、`TextKitSupport.swift`；`GitLineChangesTests.swift` |
| 2.10 | 大纲常驻正文右侧，工具栏开关；源码模式不显示 | `DocDaziApp.swift`（`outlinePanelVisible`） |
| 2.11 | 分屏时源码侧可滚过文末；点大纲后高亮准确 | `DocumentView.swift`、`TextKitSupport.swift` |

中键关闭标签在第 0 期已完成。

已定的细节：
- **打开文件的三种动作**：能显示的在应用内打开；其他文档交给系统应用；可执行程序只在文件夹中定位，**绝不启动**。按内容推断出的脚本不提供“运行”。动作由 Rust 的 `folder.rs` 判断，前端照做。
- **文件树**：不限制深度和数量。链接和联接点只列出，不进入。
- **Git 行标记**：对比暂存区；停止输入约 1 秒后更新；全应用最多同时 2 个 Git 进程；行尾空格、换行符和纯空行的变化不标；阅读模式按块标，编辑模式按行标；开关全局共用，默认开。
- **Git 命令**要固定参数，不受用户配置影响，也不触发 fsmonitor、外部 diff 等其他程序。参数照搬 `GitStatus.swift`、`GitLineChanges.swift`。Windows 上还要避免弹出控制台窗口；没装 Git 时文件树保持原样。
- **大纲**：全局开关，默认开；窗格宽度小于 600 或专注模式时暂时隐藏，不改变开关。

### 2.1–2.11 行为清单（已完成）

- 界面语言默认跟随系统，取系统语言列表里第一个有翻译的；简体中文之外的中文不算。
- 侧栏顶部一行操作；拖右边缘调整宽度（最小 172，最大为窗口一半），双击恢复 262。“最近打开”默认折叠。
- 文件树筛选：“支持的文件”默认，不列生成目录和空文件夹；“全部文件”都列；“显示隐藏文件”是独立开关，以点开头或带隐藏属性的都算隐藏。顺序与资源管理器相同，名称里的数字按大小排。
- 搜索框按文件名或相对路径筛选，回车打开第一项，Esc 返回文件树。
- 文件树的 Git 状态在打开文件夹、切回应用、手动刷新和应用内保存后更新，不实时监听。
- 打开最近的文件夹：点击在当前窗口打开，Ctrl+点击在新窗口打开；已在别的窗口打开时切到那个窗口。换文件夹时，有路径的文件直接保存，未命名的逐个询问，取消则不切换；随后恢复新文件夹上次的标签。原本没有文件夹时，已开的标签保留。
- 行标记只对 Git 已跟踪的文件显示，底部栏“Git 变更”开关所有窗口共用。代码和表格在阅读模式下不标。
- 大纲在正文右侧，工具栏开关所有窗口共用；窗格窄于 600、专注模式、源码模式时不显示。
- 分屏时源码可滚过文末，点大纲后两侧对齐到同一标题。
- **与之前不同**：新标签和新窗口是空白页，列出最近 5 个文件夹；欢迎页只在第一次启动时出现。退出时取消询问，停在被询问的那个标签上。星标按钮已去掉。

实现要点：
- `src/lib/merged.js`：同类任务同时只跑一个，期间的请求合并成一次补跑。文件树扫描、Git 状态和行标记共用。
- 换文件夹在打开链里进行（`workbench.switching`），期间不接收别的窗口移来的标签。
- 关标签、退出、换文件夹共用 `#settle` / `#settleAll` 询问和保存。
- `git_lines` 不保存状态，每次重新读暂存区；`GIT` 参数照搬 Swift，加上 `CREATE_NO_WINDOW`。

## 第 3 期：上游其余功能

此表按 `CHANGELOG.md`、`README.md` 和 Swift 源码整理，开工前请再核对一遍，防止遗漏。

| # | 功能 | 参考 |
|---|---|---|
| 3.1 | 快速打开 | `QuickOpen.swift` |
| 3.2 | 在文件夹中搜索（每个文件最多 1 MB） | `FolderSearch.swift` |
| 3.3 | Wiki 链接 `[[笔记]]`，不存在时询问是否新建；侧栏反向链接 | `WikiLinks.swift` |
| 3.4 | 版本历史：每个文件最多 50 份，恢复前先保留当前文字 | `History.swift` |
| 3.5 | 所有标签列表（跨窗口，可筛选） | `AllTabs.swift` |
| 3.6 | 每个文件记住阅读位置 | `Session.swift`（`ReadingPositions`）；Rust 已有 `remember_position`、`get_position` |
| 3.7 | 选中文字粘贴网址变链接；粘贴或拖入图片存到 `assets/` | `ReaderStore.swift`（`insertImage`、`assetsFolder`） |
| 3.8 | 打开网页链接：GitHub、gist、文本；只读，可另存；RSS/Atom 按普通文本 | `WebSources.swift` |
| 3.9 | 在终端中打开；运行脚本和 Shell 代码块，每次先确认并显示命令 | `Terminal.swift` |
| 3.10 | 演示模式 | `Presentation.swift`；`SlidesTests.swift` |
| 3.11 | 离线数学公式（`$…$`、`$$…$$`、` ```math `），`$5` 仍是价格 | `MathRenderer.swift` |
| 3.12 | 副本、导出 HTML / PDF、打印 | `DocumentActions.swift` |
| 3.13 | 收藏；清空或移除最近文件；文件和标签的右键菜单；标题面包屑 | `Sidebar.swift`、`Tabs.swift` |
| 3.14 | 应用内更新日志 | `Updater.swift`、`CHANGELOG.md` |
| 3.15 | 自动更新 | `Updater.swift`、`UpdateChecker.swift` |

### 3.1–3.7、3.13 行为清单（已完成）

- **快速打开**（Ctrl+Alt+P）：按几个字母匹配最近文件、收藏和工作文件夹里的文件，名称优先于路径。上下键选择，回车打开，Ctrl+点击在新标签打开。
- **在文件夹中搜索**（Ctrl+Alt+Shift+F）：至少两个字符，不分大小写和重音，跳到对应的行。最多 400 条；跳过超过 1 MB 的文件和非文本文件。范围是文件树当前列出的文件。
- **Wiki 链接**：`[[笔记]]`、`[[笔记|文字]]`，先找当前文档旁边，再找整个文件夹；不存在时询问是否新建。编辑器里 Ctrl+点击打开。代码、`[[1]](网址)`、已定义的引用和脚注不算。
- **反向链接**：左栏列出链接到当前文档的行，默认折叠。文档不在工作文件夹里时，也看它旁边的笔记。打开文件、刷新文件树和切回应用时更新。
- **版本历史**（标签右键菜单）：保存时保留被替换的文字，每个文件至少间隔 3 分钟、最多 50 份，存在应用数据目录的 `history/`。恢复前先保留当前文字，也可以撤销。
- **所有标签**（Ctrl+Shift+\，或标签栏末尾的按钮）：列出各窗格和其他窗口的标签，可筛选、切换、关闭。
- **阅读位置**：每个文件记住停下的行，最多 500 个。日志仍从末尾打开。
- **粘贴**：选中文字后粘贴网址变成链接；图片存到文档旁的 `assets/`。拖入文档的图片，在文档所在文件夹内的直接引用，其他的复制到 `assets/`。未保存的笔记会提示先保存。
- **收藏**在左栏单独一栏，文件树里带星标。文件、文件夹、标签和最近文件都有右键菜单；最近文件可以逐个移除或清空。点标题或当前标签显示文件所在的各级文件夹。
- 导出、打印、在终端打开不在这些菜单里，随 3b 加入。Finder 标签不做。

实现要点：
- 三个列表共用 `Picker.svelte`，由 `workbench.picker` 决定显示哪个。
- 去某一行统一用 `Tab.goTo`：标签还没显示时先记下，由 `PaneView.show` 处理。
- `notes.rs` 和 `wiki.js` 各有一份 `[[ ]]` 解析规则，要保持一致。

### 3.8–3.12、3.14、3.15 行为清单

- **打开链接**（Ctrl+L，或粘贴单独一个网址）：GitHub 文件页、仓库主页和 gist 换成原始文件。只读，可看源码，Ctrl+S 另存后才能编辑；Ctrl+R 重新读取。上限 5 MB，不带 cookie。没有扩展名的按 Markdown 显示，XML、HTML 和订阅源按代码显示。
- 正文里指向 Markdown 的网页链接在应用内打开，其他网址交给浏览器。已打开的网址会切到那个标签。重启后标签还在，显示到屏幕上时才读取。读不到时显示原因，可重试。
- **运行**：Shell 和 PowerShell 代码块右上角有运行按钮，`.sh`、`.bash`、`.zsh`、`.command`、`.ps1` 文件用工具栏按钮或 Ctrl+Alt+R。每次都先显示**全部**内容和所在文件夹，焦点在“取消”上。输出显示在文档下方，可停止。
- **来自网页的内容绝不能运行**；只有内容像脚本、扩展名不是的文件也不提供运行。
- Shell 代码用 Git for Windows 的 bash（登录 shell），没装时提示；**不用** Windows 自带的 `bash.exe`，那是 WSL。PowerShell 优先用 7。输入是关闭的。停止、关标签、关窗口、换文件夹、退出都会结束脚本和它启动的程序。
- **在终端打开**（Ctrl+Alt+O，或各右键菜单）：默认 Windows Terminal，设置里可换。
- **演示**（Ctrl+Alt+Enter，有分页时工具栏有按钮）：空行后的 `---` 分页，从正在读的那页开始。方向键、空格、单击翻页，Esc 或切到别的程序结束。放不下时缩小字号，最小 14，再放不下可以滚动。
- **公式**：`$…$`、`$$…$$` 和 ` ```math `，由 MathJax 3.2.2（与 macOS 同版）离线排版，有公式的文档才加载。`$5` 仍是价格。`$$` 可以直接接在一段文字后面，这点比 macOS 宽。
- **导出和打印**（右键菜单，Ctrl+P）：HTML 是单个文件，不含脚本，图片保留原引用；PDF 和打印总是浅色，只含正文，A4（美国等地区用 Letter）。用的是未保存的最新文字。
- **更新日志**在设置里打开；更新后第一次启动自动显示。
- **自动更新**：安装版在后台下载，校验后状态栏出现“更新到 x”，点击重启安装，不点则退出时安装。单独的 exe 不能替换自己，只提供下载页。

实现要点：
- `page.js` 的 `renderDocument` 供屏幕、演示、纸张和导出共用。打印内容是 `#print`，`styles.css` 的 `@media print` 只显示它。
- 网页文档的 `doc.link` 不为空，`doc.page` 是读取状态。读取不在文档操作链里，关闭时不等网络。能不能运行只由 `workbench.canRun` 和 `scriptShellOf` 判断。
- 脚本由前端给 id，输出事件发给所有窗口，标签移到别的窗口后仍能收到。
- 代码块先写到临时文件再运行，避开命令行的长度和引号规则。脚本放进一个 Job，停止时一起结束。
- 同一张流程图会同时出现在屏幕和打印页里，每次插入都换 SVG 标识，否则箭头不显示。

### 发布自动更新

更新包用 Tauri 的更新签名校验，公钥在 `tauri.conf.json` 的 `plugins.updater.pubkey`。签名同时绑定版本号（`requireSignedVersion`），旧包不能冒充新版本。它与 Windows 代码签名无关，首次安装仍有 SmartScreen 提示。

1. 生成密钥（只做一次，私钥和密码由仓库所有者保管；丢失后，已安装的旧版本无法再自动更新）：`npx tauri signer generate -w <私钥路径>`。
2. 把公钥填入 `tauri.conf.json`。
3. 发布时设置 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，并打开 `bundle.createUpdaterArtifacts`。平时构建不需要私钥。
4. 发布页要有 `latest.json` 和带 `.sig` 签名的安装包。

## 第 4 期：更多文件类型和编码

参考 `Viewers.swift`、`Notebook.swift`、`TextDetection.swift`、`MoreFileTypesTests.swift`。

- **直接查看**：图片（PNG、JPG、GIF、WebP、AVIF、BMP、ICO、TIFF、HEIC）、PDF、音频（MP3、M4A、AAC、WAV、FLAC、OGG、Opus）、视频（MP4、M4V、MOV、WebM）。只读，不受 5 MB 限制，不参与文字搜索、版本历史、Git 行标记、导出和打印。第一次切到标签时才读取，之后保留缩放和位置。
- 图片和 PDF 用工具栏按钮、Ctrl+加号/减号/0 或 Ctrl+滚轮缩放，图片双击切换实际大小。切到别的标签时音视频暂停。显示不了时说明原因，可用默认应用打开。文件变化后重新显示，PDF 留在原来那页。
- **SVG** 阅读时是图形，**Jupyter 笔记**阅读时是文档，都在源码模式编辑。笔记里的代码不提供运行，任务框不能勾选。画不出或解析不了时按原文显示。
- **编码**：UTF-8、带 BOM 的 UTF-16、GBK、GB18030，保存时保持原样，状态栏显示。GBK 存不下的字符，保存前询问改用 UTF-8 还是 GB18030；选“取消”则不保存，继续输入后再问。
- 只读文件（包括日志）的“另存为”复制整个文件，并在新标签打开。

与 macOS 不同：
- **Office 文档**（Word、Excel、PPT、RTF、ODF）用默认应用打开。Windows 没有与“快速查看”对应的做法，应用内预览以后再定。
- PSD、ICNS、AIFF、CAF 不能查看；Pages、Numbers、Keynote 在 Windows 上没有对应应用，因此也没有 `.key` 的判断。
- 选编码时多一个“取消”。未保存的修改遇到外部改编码时，按外部修改冲突处理。
- 查看中的标签移到另一个窗格或窗口时，缩放会复位，PDF 页码保留。

实现要点：
- 被查看的文件也是 `Document`，文字为空。Rust 的 `disk.rs`（`VIEWED`）与 `fileTypes.js`（`viewers`）的扩展名清单要一致。基准的 hash 是大小加时间，不读内容。`read_document` 成功后才允许 asset 协议访问那个文件。
- PDF 用 PDF.js 显示，不用 WebView2 自带的阅读器：后者会吃掉应用的快捷键，也没有页数和缩放接口。字符映射表和标准字体放在 `dist/pdfjs`，没有内嵌字体的中文 PDF 靠它显示。CSP 不允许 WebAssembly，图片解码用脚本版。PDF 里的脚本不会运行。
- TIFF 和 HEIC 由 `picture.rs` 用 Windows 自带的解码器转成 PNG；HEIC 需要系统装有 HEIF 扩展。Linux 上不支持。
- `encoding.rs` 先按 UTF-16 BOM、UTF-8 判断，再由 chardetng 判断是不是中文，并要求重新编码后与原字节相同。文件内容与上次读写的相同时，沿用已知编码，不重新猜。

## 复制全文与按钮提示（macOS a863e39）

- **复制全文**：工具栏搜索旁的按钮（复制后显示 1.5 秒对勾）、Ctrl+Shift+C、文件和标签的右键菜单。复制整份原文，包含未保存的改动，与模式和选区无关。图片、PDF、音视频和空白标签页不提供。没有内容时不动剪贴板。
- 右键复制的文件如果在本窗口打开着，复制标签里的文字，长日志只有已加载的末尾；否则从磁盘读整份，上限 5 MB。文件在另一个窗口打开时，也从磁盘读：自动保存前（约 1 秒）或有冲突时，拿不到那边未保存的改动。macOS 会取那边的文字。
- **按钮提示**：工具栏、格式栏、标签栏、侧栏顶部、文件夹标题行和大纲标题行的按钮用 `data-tip`，由 `HoverTip.svelte` 统一显示：停留 0.4 秒出现，移到下一个按钮立即出现，点击、按键、滚动后消失。放在有 `title` 的元素里面的按钮要写 `title=""`，否则系统还会显示外层的提示。文件路径等其他提示仍用系统的 `title`。

## 快捷键：需要先定的冲突

⌘ 换成 Ctrl 后，这些不能直接照搬：

| macOS | 问题 |
|---|---|
| ⌃⌘T 在终端打开 | Ctrl+Alt+T 已是插入表格 |
| ⇧⌘R 运行 | Ctrl+Shift+R 现在被拦截，防止页面刷新（T7） |
| ⌃⌘ 与 ⌥⌘ 组合 | 两者都容易落到 Ctrl+Alt；Ctrl+Alt 在部分键盘布局上等于 AltGr，会影响输入字符 |

第 3 期第二批已定：在终端打开用 Ctrl+Alt+O，运行用 Ctrl+Alt+R，演示用 Ctrl+Alt+Enter。⌥⌘O（打开链接）因此改用 Ctrl+L，与浏览器地址栏相同。

第 3 期第一批已定：⌥⌘P、⌥⇧⌘F、⇧⌘\ 分别用 Ctrl+Alt+P、Ctrl+Alt+Shift+F、Ctrl+Shift+\。

第 1 期已定：⌃⌘←/→、⌃⌘N、⌥⌘W 分别用 Ctrl+Alt+←/→、Ctrl+Alt+N、Ctrl+Alt+W。WebView2 把 AltGr 单独上报，不算 Ctrl+Alt，所以不影响输入字符（根据 Chromium 的行为推断，没有在这类键盘布局上实测）；在这些布局上快捷键可能不起作用，可以改用标签右键菜单。

同步 a863e39 时已定：⇧⌘C（复制全文）用 Ctrl+Shift+C。

## 接口约定

### 分工

- **文档归显示它的窗口**：文字、版本号、撤销历史、操作顺序都在该窗口的 JS 里。编辑不跨进程同步。
- **Rust 负责**：文件归属、磁盘读写、恢复记录、会话、偏好、关闭与退出协调、单实例、窗口创建。

早期方案曾把文档状态放到 Rust，审查后放弃了，不要改回去。

命令失败时返回 `{ code, message }`。错误码：not-found、permission-denied、already-exists、io、invalid-argument、not-a-file、not-an-image、locked、not-a-folder、not-text、too-large、unencodable（带 `encodings`，能存下这段文字的编码）、conflict、owned、busy、stale。

`windowLabel` 是 `doc-<uuid>`，首个窗口也由 Rust 创建。`tabId`、`docId` 由前端生成，移动标签时不变。权限只开放给 `doc-*` 窗口，且只有 `core:default` 和 `dialog:default`；其余能力都走 Rust 命令。

### §1 文件归属（`registry.rs`、`pathkey.rs`）

- 一个文件在整个应用里只属于一个标签。
- `claim_open(path, windowLabel, tabId, requestId)` 返回 `claimed`（带 `key`）、`owned`（带所在窗口和标签）或 `busy`，查询和登记是一次原子操作。
- 成功后 `commit_open`，失败或过期 `cancel_open`；`requestId` 不符返回 `stale`。
- `release` 关闭时释放，归属不符则忽略。`transfer_owner` 供跨窗口移动，归属不符返回 `stale`。
- 路径键：已存在的文件用文件身份，不存在的用“规范化父目录 + 文件名”。`\\?\C:\` 与 `C:\`、`\\?\UNC\…` 与 `\\…` 视为同一路径。前端只透传 `key`。

- **跨窗口移动标签**：`move_tab(toLabel, snapshot, payload)` 把标签发给目标窗口（`toLabel` 为空则新建窗口），等目标用 `adopt_reply(id, error)` 答复后才返回。
  1. 源窗口 `hold` 文档，在该文档的操作链里发送，期间不会有保存或重载。
  2. 目标窗口收到 `adopt-tab`（新窗口在 `get_window_init` 的 `adopt` 里），先 `watch`，再 `transfer_owner`，然后显示标签并答复。
  3. 源窗口收到成功才移除标签。失败、目标正在关闭或消失时，标签原样留在源窗口。
  4. 目标窗口随后重写恢复记录，并核对一次磁盘，补上移动期间的外部修改。
- 退出流程开始后不再新建窗口（`busy`）。

### §2 读写（`disk.rs`、`watch.rs`）

- `read_document(path, known)` 返回 `{ text, lineEnding, encoding, baseline, size, tail }`；`known` 是上次读写的 `{ hash, encoding }`。写入类命令都带 `encoding`。换行统一为 `\n`；非文本返回 `not-text`；超过 5 MB 返回 `too-large`；不是普通文件返回 `not-a-file`。`.log` 超过 2 MB 时只返回末尾，`tail` 为这一段的 `{ start, end }`（字节位置，其余情况为空），不受 5 MB 限制，基准的 hash 也只算这一段。
- `write_document(path, text, lineEnding, expected)`：
  - `expected` 是基准时，只按内容 hash 判断冲突，不看时间和大小。
  - `"absent"` 表示目标必须不存在。
  - `null` 只用于用户明确选择覆盖。
- 写入：先确认可写，再写随机名临时文件，最后原子替换。保留换行符和 Unix 权限；符号链接写到它指向的文件，链接保留；只清理自己建的临时文件。同一文件的读写串行。
- 基准里的 `mtimeNs`、`fileId` 是字符串，避免 JS 丢精度。
- `read_text(path)` 只返回文字，供复制没打开的文件：长日志也给整份，超过 5 MB 返回 `too-large`。
- `watch` / `unwatch` 发送 `file-changed { path, baseline }`，跟随符号链接。100 毫秒内的变化合并成一次。日志另外每秒轮询：写入方不关闭文件时，Windows 不会及时报告追加。

### §3 恢复（`recovery.rs`）

- `write_recovery(record)` 写 `recovery/<docId>.json`，原子替换。
- `delete_recovery(docId, version)` 只删版本不高于 `version` 的记录。
- `preserve_draft` 写到 Recovered，不覆盖已有文件，并加入最近文件。
- 启动时分类：

| 情况 | 结果 |
|---|---|
| 磁盘与记录相同 | 丢弃记录 |
| 磁盘仍是当时的基准 | 恢复到原文件 |
| 磁盘已变、文件缺失，或另存为中断 | 恢复为副本，不写回原文件 |
| 没有路径 | 恢复为未命名文档 |

### §4 会话与偏好（`session.rs`、`store.rs`）

- `report_layout(windowLabel, seq, snapshot)` 提交整份快照，旧 `seq` 被拒绝；防抖 1.5 秒写 `session.json`。`seq` 只在一次运行内有序。
- `snapshot = { panes: [{ tabs, selected }], focusedPane, workspace }`，已经支持多个窗格。
- `get_window_init` 每个窗口启动时调用一次，返回快照、恢复项、待打开路径和偏好，之后才接受输入。
- `update_prefs(patch)` 合并修改，值为 `null` 表示删除；广播 `prefs-changed { rev, values }`，前端丢弃旧 `rev`。最近文件和最近文件夹同样处理，最多 12 个文件、10 个文件夹。
- `remember_folder_tabs(path, snapshot)`、`folder_tabs(path)` 按文件夹存取标签，写在 `folders.json`。文件夹路径在 Windows 上不区分大小写。
- 恢复会话时打开文件不更新最近文件。

### §5 关闭与退出（`lifecycle.rs`、`workbench.svelte.js`）

- 同一时刻只有一个关闭或退出流程。
- **关窗**：Rust 发 `close-window` → 前端冻结、等待空闲、保存或保留草稿 → 回复 `lifecycle_reply(id, { ok, snapshot, seq })`。失败则窗口保留。最后一个窗口写会话失败时发 `close-abort`。
- **退出**：`request_quit` → 依次对各窗口 `quit-prepare` → 全部同意后先写会话，再 `quit-commit`。任一取消或失败，都发 `quit-abort` 回滚。“不保存”在提交前只做标记。取消后停在被询问的那个标签上。
- 退出期间收到的打开请求先存起来：取消则交给当前窗口，提交则下次启动时打开。
- 窗口初始化前收到的关闭和退出请求，Rust 直接忽略。

### §6 启动（`app.rs`）

- 先由单实例插件判断，再取数据目录锁。约 2 秒取不到就报错退出，不启动任何写服务。
- 后续启动的参数按各自的工作目录解析，通过 `open-paths { paths }` 发给当前窗口。
- 恢复的标签全部就绪后，才处理打开请求、文件变化和关闭事件。

### §7 其他命令

- `resolve_asset(docPath, src)`：前端原样传入引用，由 Rust 去掉 `?`、`#` 并解码一次，只处理图片。
- 正文里的本地 Markdown 链接由前端解析（`src/lib/paths.js`）。
- `open_external`、`reveal_in_folder`、`open_with_system`、`set_title`、`focus_window`（同时通过 `show-tab` 选中标签）、`app_version`。
- `open_window(snapshot)`、`set_floating`、`close_window`（与标题栏的 × 相同）。
- `scan_folder(path, filter, names)`、`git_status(path)`、`git_lines(path, text, tail)`；`find_folder(path)` 返回实际路径和已打开它的窗口；`add_recent_folder`、`remove_recent_folder`、`clear_recent_folders`。
- 笔记（`notes.rs`）：`search_files(files, query)`、`find_mentions(path, files, beside)` 返回 `{ path, line, text }`，`line` 从 0 开始；`first_file(paths)`、`create_note(path, text)`（不覆盖）、`duplicate_file`、`copy_file`、`save_image(docPath, extension, data)`（base64）、`add_image(docPath, image)`。
- 版本历史（`history.rs`）：`file_versions(path)`、`version_text(path, time)`、`keep_version(path, text)`。`write_document` 和 `save_as` 自动保留被替换的文字；保留失败只写日志，不影响保存。
- `other_windows(windowLabel)` 返回其他窗口的布局；`close_tab_in(windowLabel, tabId)` 向那个窗口发 `close-tab`。`focus_window` 可带 `line`。
- `remove_recent_file`、`clear_recent_files`、`toggle_favorite`；收藏存在 `recent.json`。
- 网页（`web.rs`）：`fetch_page(url)` 返回 `{ text, source }`，`source` 是重定向后的地址；错误码 `http-status`（`message` 是状态码）、`too-large`、`not-text`。用系统的 TLS 和代理设置。
- 终端和运行（`terminal.rs`）：`list_terminals`、`open_terminal(folder, terminal)`；`run_script(id, shell, text, path, folder)`，`path` 为空时运行 `text`；之后广播 `run-output { id, text }` 和 `run-ended { id, status }`；`stop_run(id)`。没有 Git for Windows 时错误码为 `no-bash`。`folder` 为空表示用户文件夹。
- `set_fullscreen`；`print_pdf(windowLabel, path, letter)`（只在 Windows 上，其他系统用打印对话框）。
- 更新（`update.rs`）：`update_installable`、`download_update`、`ready_update`、`just_updated`（只对一个窗口返回真）；广播 `update-progress { fraction }`、`update-ready { version }`。安装走 `request_quit`，原因为 `update`。
- `window_under_pointer`：指针下的另一个文档搭子窗口和其中的坐标，同时向它发 `tab-over` 以显示落点。Windows 用 `WindowFromPoint`，会考虑遮挡。

### §8 前端文档模型（`document.svelte.js`、`workbench.svelte.js`）

- 只有正文变化才增加 `version`。`dirty` 就是 `version !== savedVersion`，保存完成时记录的是**写入时**的版本。
- 每份文档一条操作链 `queue(op)`，保存、另存为、重载、恢复记录、关闭都排队。
- 停止输入 0.9 秒后自动保存。恢复记录在首次变脏时立即写，之后停顿 1 秒或每 5 秒写一次。
- **冻结**：`frozen = windowFrozen || held`。
  - `freeze` / `unfreeze` 属于窗口（关窗、退出），`hold` / `release` 属于单个操作（关标签、重载），互不解除。
  - 冻结期间文字不能变，已排队的自动保存作废，由发起冻结的操作决定保存什么。解冻后恢复自动保存和恢复记录。
  - **新增任何能改动文字的入口，都必须遵守冻结**，跨窗口移动标签也一样。
- 所有打开方式走同一条打开链；批量打开时，单个失败只提示。
- 标签操作（关闭、重载、另存为）从询问到结束整体登记；关窗要等它们、打开链和文档链都结束。
- 延后到下一帧的操作，只作用于发起它的标签。
- 编辑和源码模式下不渲染正文，只更新大纲（`outlineOf`）；切到阅读或分屏时再渲染。

## 已知限制

需要处理或再决定：
- **本地文件访问范围**：选择或拖入文件夹后，前端可读取的范围会超出“仅图片”。这是根据代码推断的，没有实测。彻底的做法是由 Rust 读图片并返回数据。**待定**。
- **大文件**：打开、切到阅读模式、分屏里停止输入时，仍会渲染全文并卡顿。
- 编辑模式的大纲：脚注里的标题，以及与 `<h1>` 标签隔了空行的标题，可能与阅读模式不一致。

- 标题文字恰好是 DOM 属性名时（例如 `Links`、`Images`、`Part`），净化会去掉它的 id，指向它的页内链接不跳转。第 0 期就有。
- 阅读模式下，原始 HTML 块没有行号，里面的改动不显示 Git 标记。
- 所有标签列表里，其他窗口的标签不显示未保存标记（布局快照里没有这个状态）。
- 从浏览器直接拖网址进来不起作用：Tauri 的拖放只接受文件，网址在它那一层就被拒绝。用 Ctrl+L 或粘贴。
- 大写锁定打开时，在编辑器里按 Ctrl+Shift+F 会打开查找，而不是专注模式。第 0 期就有。

少见，暂不处理：
- Linux：跨窗口拖标签时不考虑窗口遮挡；Wayland 上取不到指针位置，不能跨窗口拖。
- Linux 上，代码和文本类文件没有登记到“打开方式”。
- 超过 2 MB 的 UTF-16 日志只读末尾，读不到 BOM，会显示成乱码，与 macOS 相同。
- 网络盘写入很慢时，恢复记录要排队，崩溃可能丢失超过 5 秒的编辑。
- 多层悬空符号链接、经过符号链接的 `..` 路径，可能写到别的文件（Linux、macOS）。
- 外部程序改名后又新建同名文件，或另存为到同一文件的硬链接，归属可能错位。
- 数据目录锁冲突时，启动参数不会再次转交。
- Linux：启动后最初几百毫秒内转交的文件可能丢失；WebKitGTK 是否支持查找高亮未验证。

## 验收

每期都要跑完上面全部自动测试，并在 Windows 的**正式版**上检查该期清单，以及这些基础场景：

| # | 操作 | 预期 |
|---|---|---|
| T1 | 两个窗口分别打开、保存、显示本地图片 | 都正常 |
| T2 | 点 × 关闭有未命名草稿的窗口 | 不询问；草稿在最近文件里，能打开 |
| T3 | 编辑后用 `attrib +R` 把文件设为只读，再关窗 | 窗口不关，显示错误，文字还在 |
| T4 | 两个窗口各有草稿，Ctrl+Q，第一个选“不保存”，第二个取消 | 窗口和草稿都在 |
| T5 | 输入后 `taskkill /F /IM docdazi.exe`，再启动 | 草稿和修改都在 |
| T6 | 应用运行时双击另一个 `.md` | 在原窗口打开，只有一个进程 |
| T7 | F5、Ctrl+Shift+R | 页面不刷新 |
| T8 | 约 4.8 MB 的文件，Ctrl+3 打字后停手 | 只有短暂停顿 |

T8 在 7f0ff84 的 Windows 正式版上的结果：停手后停顿约 0.9 秒，刚打开后的第一次有时 1.8 秒；打开约 9 秒，切回阅读约 8 秒。8 次运行中前 2 次异常（一次切到源码模式后超过 20 秒没响应，一次脚本超时、没有输出），之后 6 次正常，原因未查明。

第 0 期剩余项：用安装程序安装后双击 `.md`（T6）。

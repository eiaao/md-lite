# 方案：文件树显示 Git 状态

## 已定需求（用户 2026-12-18 选择）

- 样式：VS Code 式。文件名按状态着色，行尾显示字母；含变更的文件夹显示小圆点；忽略项变灰。
- 范围：只看工作文件夹**所在**的仓库（工作文件夹是仓库根或仓库的子目录都算）。工作文件夹不在仓库里就保持现状，不去找下面的子仓库。
- 忽略项：照常列出，只是变灰，不改现有筛选的语义。

## 做法（推荐 A）

**A. 调用 git 命令行**（推荐）。扫描文件树的同一个后台任务里，在工作文件夹下运行：

1. `git rev-parse --show-prefix`：退出码不为 0 表示不在仓库里，此时 `gitStatus = nil`，界面和现在一样。
2. `git status --porcelain=v1 -z --ignored -- .`：只看工作文件夹以下。

已在 /tmp 用原型验证过输出格式：路径相对于仓库根；子目录下运行时 `--show-prefix` 返回 `a/`；未跟踪目录和忽略目录只输出一条 `newdir/`、`dist/`；重命名会多带一个旧路径字段（`R  kept.md\0keep.md\0`）。

最可能在哪里失败：没装命令行工具的 Mac 上，`/usr/bin/git` 是个桩程序，每次调用都会弹出"安装开发者工具"窗口。对策：每次启动只检查一次 `xcode-select -p`（这个命令不弹窗），失败就整个功能不启用。

**B. 引入 libgit2 / SwiftGit2**：不弹窗，但要加一个 C 依赖，通用二进制会变大，构建也更麻烦。最可能在哪里失败：打包和签名。不推荐。

**C. 自己解析 `.git/index` 和忽略规则**：工作量大，`.gitignore` 的语义很容易做错。不推荐。

## 数据结构

新文件 `Sources/MDLite/GitStatus.swift`：

```swift
enum GitFileState { case modified, added, untracked, conflicted, ignored }   // 字母 M A U ! ，忽略项没有字母

struct GitStatus: Equatable {
    /// 键是相对于工作文件夹的路径；目录条目以 "/" 结尾（未跟踪目录、忽略目录）
    let entries: [String: GitFileState]
    /// 含变更（modified/added/untracked/conflicted）的目录，相对路径
    let dirtyFolders: Set<String>
    static func parse(porcelain: String, prefix: String) -> GitStatus    // 纯函数，单测覆盖
    func state(of relativePath: String, isDirectory: Bool) -> GitFileState?  // 先精确匹配，再找最近的祖先目录条目
    static func load(at workspace: URL) -> GitStatus?                     // 跑 git；不是仓库返回 nil
}
```

状态映射（XY 是 porcelain 的两列）：`??` 记为 untracked；`!!` 记为 ignored；`UU`、`AA`、`DD`、`AU`、`UA`、`DU`、`UD` 记为 conflicted；X 为 `A` 记为 added；其余含 `M`、`R`、`T` 的记为 modified。只删除不新增的 `D` 不显示，因为文件已经不在树上了。

## 要改的模块

- `Workspace.swift`：`Workbench` 新增 `@Published private(set) var gitStatus: GitStatus?`。`refreshWorkspace()` 的后台任务在 scan 之后调用 `GitStatus.load`，和 tree 一起回到主线程发布。另加 `refreshGitStatus()`，只重跑 git、不重扫目录。
- `ReaderStore.swift`：`write(to:)` 成功后调用 `workbench?.refreshGitStatus()`。在 MD Lite 里编辑保存后，`M` 马上出现，不用等切出再切回 app。
- `Sidebar.swift`：`folderButton` 和 `WorkspaceFileRow` 按状态处理文件名颜色、行尾字母或圆点，忽略项变灰；悬停提示在路径后加一行状态说明。搜索结果用的是同一个行视图，不用另做。
- 文案：Modificado / Añadido / Sin seguimiento / Conflicto / Ignorado，补齐英文和简体中文。

## 刷新时机

沿用现有时机：打开工作文件夹、切换筛选、app 重新激活、手动刷新，再加上保存后。**不做**目录实时监听：在终端里 `git commit` 之后，切回 MD Lite 才会更新。

## 明确不做

- 不显示子仓库，不显示子模块内部的状态。
- 不显示已删除的文件，不做分支名、暂存/取消暂存这类 Git 操作。
- 不加开关，非 git 目录自动保持现状。
- 不做目录实时监听。

## 验收标准

1. `swift test` 通过，新增的 `GitStatus.parse` 单测覆盖：修改、暂存新增、重命名（多出的那个字段）、未跟踪目录、忽略目录、冲突、子目录前缀裁剪、祖先目录查找、dirtyFolders 计算。
2. 在真实的 MD Lite CN.app 里：打开 md-lite 仓库，改一个文件后它显示橙色 `M`，所在文件夹出现圆点；新建一个文件显示绿色 `U`；切到「全部文件」后 `dist/` 变灰。
3. 打开一个非 git 目录（比如 /tmp 下新建的文件夹），文件树和现在完全一样。
4. 在 MD Lite 里编辑并保存一个已跟踪的文件，不切换 app，`M` 就出现。
5. 三种语言的文案齐全（已有的 `testChineseCatalogMatchesEnglishKeysAndFormatArguments` 会检查）。

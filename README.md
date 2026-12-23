# MD Lite CN

这是基于 [MD Lite 0.4.2](https://github.com/glozahn/md-lite/tree/v0.4.2) 的 macOS 分支，支持简体中文、英语和西班牙语。在「设置 → 语言」中切换，默认跟随系统。

左栏顶部一行依次是打开文档、更多打开方式、新建笔记、粘贴和设置。点击文件夹图标旁的下拉箭头可打开工作文件夹或网页。

项目名右侧的筛选按钮提供「支持的文件」和「全部文件」两种模式，另有「显示隐藏文件」开关。默认选择「支持的文件」，隐藏项默认不显示，更改后会在所有窗口生效并自动保存。切换到「全部文件」会列出空目录和构建目录，若还要查看 .git 等隐藏目录，请同时勾选「显示隐藏文件」。文件树和左栏文件名搜索不限制文件数量或目录层数。扫描会跳过符号链接指向的目录，避免循环。

没有扩展名或扩展名未知的文件会先取样判断是否为文本。打开时优先使用已知文件类型，其次根据脚本首行和内容特征推断高亮语言，最后按纯文本显示。例如 `scripts/tool` 首行为 `#!/usr/bin/env bash` 时会采用 Shell 高亮。推断出的脚本不提供运行按钮。

图片（PNG、JPG、GIF、WebP、HEIC、TIFF、BMP、ICO、PSD 等）、PDF、音频和视频（MP3、M4A、WAV、FLAC、MP4、MOV 等），以及 Word、Excel、PPT、Pages、Numbers、Keynote、RTF、ODT 文档，也直接在标签页里查看。它们只读，不会被改写，不受 5 MB 限制，也不参与文件夹内搜索。图片和 PDF 用工具栏的放大镜按钮或 ⌘+、⌘−、⌘0 缩放，图片还可以双击切换实际大小。切到别的标签页时音视频会暂停。Office 文档由系统的「快速查看」显示，排版可能与原软件有差异。工具栏的箭头按钮可用默认应用打开当前文件。SVG 在阅读模式下显示图形，Jupyter 笔记（.ipynb）在阅读模式下按排版显示，两者都可在源码模式编辑。

文本文件支持 UTF-8、UTF-16（带 BOM）、GBK 和 GB18030，保存时保持原编码，底部栏显示当前编码。在 GBK 文件里输入该编码存不下的字符（如表情符号）时，保存前会询问改用 UTF-8 还是 GB18030。

文本类文件可以一键复制全文：点工具栏搜索旁的复制按钮、按 ⇧⌘C（编辑 ▸ 复制全文），或在文件树、标签页等处右键选「复制全文」。复制的是整份原文，包含未保存的改动，Markdown 带标记；超过 2 MB 的日志在标签页里只加载末尾，打开后也只复制这部分。

其他文件使用系统默认应用打开。二进制可执行程序和没有可用应用的文件在 Finder 中定位。文本文件仍沿用 5 MB 限制，并保留大日志的末尾读取模式。

像 VS Code 打开项目一样，每个窗口有自己的工作文件夹。在当前窗口换文件夹时，当前的标签页会记在原文件夹名下并关闭（有文件的未保存改动会自动保存，未命名的会先询问，点取消则不切换），然后恢复新文件夹上次打开的标签页；关闭文件夹也会先记下标签页。窗口原本没有文件夹、但开着文档时，这些标签页保留，并归到新文件夹名下；只有空白标签页时，则恢复该文件夹上次的标签页。最近的 10 个工作文件夹列在「文件 ▸ 打开最近的文件夹」和左栏更多打开方式的「最近的文件夹」中，空白标签页列出其中最近的 5 个：点击在当前窗口打开，按住 ⌘ 点击在新窗口打开，空白标签页的行右键还可移出列表。文件夹已在别的窗口打开时，会直接切到那个窗口。

工作文件夹位于 Git 仓库内（包括仓库的子目录）时，文件树会像 VS Code 一样显示 Git 状态：已修改的文件为橙色并标 `M`，新增和未跟踪的文件为绿色并分别标 `A`、`U`，有冲突的文件为红色并标 `!`，被忽略的文件变灰，包含变更的文件夹右侧显示圆点。文件名搜索结果同样显示这些标记。状态在打开文件夹、切回应用、手动刷新和在应用内保存后更新，不会实时监听终端里的 Git 操作。不显示工作文件夹下其他独立仓库和子模块内部的状态。不在 Git 仓库内，或系统未安装命令行开发者工具时，文件树保持原样。

打开的文件已被 Git 跟踪时，会像 VS Code 一样在正文左侧标出与暂存区版本不同的地方：新增显示绿色竖条，修改显示蓝色竖条，删除的位置显示红色三角。比对由 Git 完成，行尾空格、换行符差异、文件末尾换行和纯空行的增删不算改动，缩进变化照常标出。编辑器和源码模式按行标记；阅读模式按块标记，段落、标题、列表项、代码块、表格或 front matter 里有任何改动，整块都会标出，删掉的块在下一块上沿显示三角。分栏模式两侧都有标记。纯文本和日志文件在阅读模式下按行标记，超过 2 MB 只显示末尾的日志，按显示的部分标出；代码和表格文件在阅读模式下会重新排版，不显示标记。标记不追求即时：停止输入约 1 秒后更新，暂存区在打开文件、文件在外部被改动和切回应用时重新读取（切回应用时只读取正在显示的标签页，其余标签页切过去时再读），`git add` 之后对应的标记会消失。全应用同时最多运行 2 个比对用的 Git 进程，其余排队。底部栏的「Git 变更」开关可以关闭或重新打开标记，默认打开，所有窗口共用并自动记住；关闭后不再比对。文件未被跟踪时不显示这个开关。

左栏显示文件树和收藏。打开工作文件夹后，可在文件树上方按文件名或相对路径搜索。点击结果打开文件，回车打开第一项，在搜索框按 Esc 或点击清空按钮返回文件树。底部的反向链接、最近打开默认折叠，点击标题可分别展开。拖动侧栏右边缘即可调整宽度，松手后自动记住，双击分隔线恢复默认宽度。Markdown 文档在阅读、编辑和分栏模式下，正文右侧显示文档大纲（分栏时在右半边），点击标题跳转，正文让出位置并重新居中；源码模式不显示。工具栏右侧的列表按钮是大纲的开关，默认打开，所有窗口共用并自动记住。窗格宽度不足 600pt 或进入专注模式时大纲暂不显示，开关状态不变。在标签页上按鼠标中键可关闭该标签页，与点击关闭按钮相同：已有文件的改动会自动保存，未命名文档有改动时会询问是否保存。只打开一个文件时也显示标签页；关闭最后一个文件后，窗口和工作文件夹保留，显示空白标签页，此时再按 ⌘W 才关闭窗口。网址仍可打开，RSS 和 Atom 作为普通文本读取。

以上说明以 macOS 版为准。Windows 版（[`desktop/`](desktop)）已有简体中文、文件树筛选与搜索、Git 状态和变更标记、最近的文件夹及其标签页、右侧大纲、快速打开、文件夹内搜索、Wiki 链接与反向链接、版本历史、收藏、打开网页文档、运行脚本和代码块、在终端中打开、复制全文、演示、离线数学公式、导出 HTML / PDF 与打印、应用内更新，也能查看图片、PDF 和音视频，保持 GBK 与 UTF-16 编码。Office 文档用默认应用打开；PSD、ICNS、AIFF 等少数格式不能查看。快捷键一般把 ⌘ 换成 Ctrl，例外有：打开链接 Ctrl+L、在终端中打开 Ctrl+Alt+O、运行 Ctrl+Alt+R、演示 Ctrl+Alt+Enter；在资源管理器中定位代替 Finder。运行 Shell 代码需要 [Git for Windows](https://git-scm.com/download/win)。细节见 [ROADMAP](desktop/ROADMAP.md)。

本分支生成独立的 **MD Lite CN.app**，使用单独的偏好设置、草稿和版本历史目录。更新检查指向本仓库。原版的下载链接和截图仅供参考，构建本分支请看[源码构建](#build-from-source)。

<img src="docs/brand/md-lite-mark.svg" alt="MD Lite logo" width="180">

**A little space to read, write, code.**

A lightweight, native Markdown reader and editor for macOS. Built with SwiftUI, AppKit, TextKit, and Swift Markdown. The download is about 6 MB, one app for Apple silicon and Intel. On Linux it is a native GTK 4 app written in Rust, about 2 MB to download.

[![Latest release](https://img.shields.io/github/v/release/glozahn/md-lite?style=flat-square&color=167c87&label=download)](https://github.com/glozahn/md-lite/releases/latest) [![Build status](https://img.shields.io/github/actions/workflow/status/glozahn/md-lite/swift.yml?style=flat-square&label=tests)](https://github.com/glozahn/md-lite/actions/workflows/swift.yml) [![MIT license](https://img.shields.io/github/license/glozahn/md-lite?style=flat-square&color=167c87)](LICENSE) ![macOS 14 or later](https://img.shields.io/badge/macOS-14%2B-111820?style=flat-square)

[Download upstream MD Lite](https://github.com/glozahn/md-lite/releases/latest) · [Build from source](#build-from-source) · [Shortcuts](#shortcuts) · [Contribute](#contributing)

## Four ways to look at a document

| Mode | Shortcut | What it is |
| --- | :---: | --- |
| **Reading** | ⌘1 | The finished document: typography, tables, images, diagrams. |
| **Editor** | ⌘2 | Write with the formatting in view. Markers such as `**` or `#` only appear on the line you are editing. |
| **Source** | ⌘3 | Plain Markdown with syntax colors. |
| **Split** | ⌘4 | Source on the left, the finished page on the right, scrolling together. Drag the divider to resize. |

Press **⌘E** to jump between reading and editing. Undo and redo (**⌘Z**, **⇧⌘Z**) work across every edit, including checking a task in the reading view. Files you open save themselves as you type; new notes ask where to go the first time you press **⌘S**.

## GitHub Flavored Markdown

MD Lite follows the [GFM specification](https://github.github.com/gfm/) and renders what GitHub renders:

- Headings (ATX and Setext) with GitHub-style anchors, paragraphs, line breaks, and thematic breaks
- Emphasis, strong, strikethrough, inline code, and backslash escapes
- Inline, reference, and autolinks, including extended autolinks (`www.`, `https://`, e-mail)
- Ordered, nested, and task lists — click a checkbox to check it
- Tables with column alignment, rendered as native TextKit tables
- Fenced and indented code blocks with syntax highlighting and a copy button
- Block quotes and GitHub alerts (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`)
- Raw HTML as it appears in real READMEs: `<p align="center">`, `<img width>`, `<picture>`, `<details>`, `<kbd>`, `<sub>`, `<sup>`, HTML tables, and comments. Script-like tags are filtered as GFM requires.
- [Mermaid](https://github.com/mermaid-js/mermaid) diagrams in ` ```mermaid ` blocks, drawn offline
- Math with `$…$`, `$$…$$` and ` ```math ` blocks, typeset offline with [MathJax](https://www.mathjax.org) only when a document contains it (`$5` stays a price)
- YAML front matter

## More than Markdown

MD Lite also opens the plain-text files that live next to your notes, each shown the way it reads best:

- **Code and scripts** — `.sql`, `.sh`, `.py`, `.js`, `.ts`, `.swift`, `.go`, `.rs`, `.css`, `.html`, `Dockerfile`, `Makefile`, `.diff` and more, with syntax highlighting.
- **Config and data** — `.json` (minified JSON is indented, keys stay in order), `.yaml`, `.toml`, `.ini`, `.env`, `.xml`, `.plist`.
- **Tables** — `.csv` and `.tsv` appear as a native table; edit the raw file in Source or side by side in Split.
- **Text** — `.txt` exactly as written, nothing interpreted as Markdown.
- **Logs** — `.log` files are read-only and follow new lines as they arrive, like `tail -f`; very large logs open at their last 2 MB.
- **Pictures, PDF, sound, video and Office documents** — looked at in their tab, read-only. `.svg` reads as the drawing and `.ipynb` as a document; both are edited as source.

Working folders list these files too, each with its own icon, and Finder offers MD Lite under *Open With* without taking over as their default app. To make MD Lite their app, use *Open with MD Lite* in Settings: it shows which app opens Markdown, text, logs, data and scripts today and switches any of them in one click.

## From the web, and to the terminal

- **Open Link** (**⌥⌘O**), pasting a link, or dragging one from your browser reads a document from the web: a README on GitHub, a gist, or any Markdown or text file. GitHub pages are swapped for their raw files, images and links keep working, and the sidebar shows the source site. Web documents are read-only; *Save a Copy* keeps one.
- **Open in Terminal** (**⌃⌘T**) opens the document's folder in your terminal (Terminal, iTerm, Warp, Ghostty…, chosen in Settings).
- **Run** (**⇧⌘R**) runs a `.sh` file, and shell code blocks get a ▶︎ next to *Copy*. MD Lite always asks first and shows the command; the output streams into a panel under the document. Nothing from the web can be run.

## Your folder is your brain

- **Quick Open** (**⌥⌘P**) jumps to any file in the working folder, your recent files or favorites by typing part of its name.
- **Search in Folder** (**⌥⇧⌘F**) finds text in every file of the working folder and opens the matching line.
- **Wiki links** — `[[Note]]` or `[[Note|shown text]]` opens another document by name, wherever it sits in the folder. A note that does not exist yet is offered to be created, and ⌘-click follows a link in the editor.
- **Mentioned in** — the sidebar lists the documents that link to the one in front, with the line that mentions it.
- **Version History** (*File ▸ Version History…*) keeps earlier saves of each file on this Mac, shows what changed, and restores any of them.
- **Pick up where you left off** — windows, tabs and panes come back when you reopen MD Lite, and every file opens where you stopped reading.
- **Paste** a web address over selected words to make a link; paste or drop an image and it is saved in an `assets` folder next to the document and linked.

## Present and preview

- **Present** (**⌥⌘↩**, or ▶︎ in the toolbar) shows a document as slides, one per `---` with a blank line before it, over the whole screen. Arrows, space and clicks move; Esc ends.
- **Quick Look** — press Space on a Markdown file in Finder to read it formatted, images included.

## Tabs, panes, and working folders

Each window has its own tab strip. **⌘T** opens a clean tab you can drop a file on, or open, create, or paste a document into; every tab keeps its own undo history and scroll position. Drag a tab or a file from Finder or the sidebar onto a document to see where it will land: the left or right half opens it in a side-by-side pane, the middle opens it as a tab there. **⇧⌘]** / **⇧⌘[** switch tabs, **⌃⌘←** / **⌃⌘→** move a tab between panes, and **⌥⌘W** closes a pane, moving its tabs to the other one.

Move a tab out with **⌃⌘N** (or *Move to New Window* in its menu) and it becomes its own window, keeping its undo history and reading position. *Keep on Top* in the Window menu leaves a window floating above your other apps while you read.

With many tabs open, the list button at the end of the tab strip (or **⇧⌘\\**) shows every tab in every window with its folder and path; type to filter and press Return to jump.

**⌘W** always closes the innermost thing first: a sheet or popover, then About or Settings, then the tab (and its pane when it was the last one). Closing the last document leaves an empty tab and keeps the working folder open; closing that empty tab closes the window. The app stays open. Open a whole folder with **⇧⌘O** (or drop it on the window) to browse its Markdown files as a tree in the sidebar; hidden and generated folders such as `node_modules` are skipped, and ⌘-click opens a file in a new tab. Settings open with **⌘,**.

Right-click a tab or any file in the sidebar to open it in a new tab or pane, save a copy, duplicate it, export it as HTML or PDF, print it, add it to Favorites, give it Finder tags and colors, reveal it in Finder, or copy its path. Hover a file to see its full path, or click the tab title for a breadcrumb.

## A calm navigator

The outline sits to the right of the rendered page in Reading, Editor, and Split modes; the list button in the top-right toolbar shows or hides it. Browse, fold, or filter headings there. Middle-click a tab to close it. Jump between headings with **⌥⌘↑** / **⌥⌘↓**. Hide the file sidebar with **⌃⌘S** (or **⌘\\**), or press **⇧⌘F** for focus mode, which hides everything but the text until you press it again (or Esc). Choose a narrow, normal, wide, or full text column in Reading Preferences.

## Updates

MD Lite keeps itself up to date. It checks GitHub Releases, downloads the disk image in the background, and only installs it after checking the download against its published SHA-256 and confirming that it is signed by the same developer and notarized by Apple. A discreet button in the footer restarts into the new version and reopens your documents; if you ignore it, the update lands when you quit. Turn it off in Settings, and read what changed at any time with *Help ▸ What's New*.

## Upstream screenshots

![Tabs, the outline and a document in light appearance](docs/screenshots/light.png)

![Two documents side by side in dark appearance](docs/screenshots/dark.png)

![Tables, task lists, highlighted code and a Mermaid diagram](docs/screenshots/diagrams.png)

![MD Lite for Linux reading the welcome page](docs/screenshots/linux-reading.png)

![MD Lite for Linux in split view, dark appearance](docs/screenshots/linux-editor.png)

## Download the upstream app

Requires **macOS 14 Sonoma or later**, on Apple silicon or Intel.

1. Download the latest [DMG from GitHub Releases](https://github.com/glozahn/md-lite/releases/latest).
2. Drag **MD Lite** into **Applications**.
3. Open a `.md` file from Finder or press **⌘O** inside the app.

Or with [Homebrew](https://brew.sh):

```bash
brew tap glozahn/tap
brew trust glozahn/tap
brew install --cask md-lite
```

Homebrew asks you to trust a tap before it loads casks from it.

### Linux (GTK 4)

MD Lite for Linux is a native GTK 4 and libadwaita app in [`linux/`](linux), written in Rust. It is a port of the macOS app rather than a web view: the same renderer and editor ideas, drawn with GTK text views.

- Reading, Editor, Source, and Split modes; markers hide away from the line you are typing, and **Ctrl+Z** / **Ctrl+Shift+Z** undo across every edit, including checking a task in the reading view.
- GitHub Flavored Markdown with tables, task lists, alerts, raw HTML from real READMEs, syntax highlighting, and Mermaid diagrams drawn offline in a hidden WebKit view.
- Tabs you can drag between two panes or out into a new window, working folders, favorites and recent files, an outline that follows you, and focus mode.
- Files save themselves as you type and reload when another app changes them. Remote images stay blocked until you click **Show**.
- Export to HTML and PDF, print, Spanish and English, light and dark appearance, and the system accent color.

On Fedora, install the RPM from the [0.3.6 release](https://github.com/glozahn/md-lite/releases/tag/v0.3.6) (or build it yourself, see [Build from source](#build-from-source)):

```sh
sudo dnf install ./md-lite-0.3.6-1.fc44.x86_64.rpm
```

The shortcuts are the ones below with **Ctrl** in place of **⌘**; **F9** shows or hides the sidebar and **F11** enters focus mode.

### Windows and Linux (Tauri)

Each release also ships **MD Lite for Windows** (`MD-Lite-…-windows-x64-setup.exe`, installs for the current user, no admin rights) and **MD Lite for Linux** (`.AppImage` and `.deb`). It is a separate, lightweight [Tauri](https://tauri.app) app in [`desktop/`](desktop) that uses the system WebView: the same GitHub Flavored Markdown, HTML, alerts, code highlighting, and Mermaid rendering; code, configuration, CSV and text files shown as they are, and logs that follow new lines; Reading, Editor, Source, and Split modes with undo; tabs you can drag between two panes and between windows; keep on top; working folders with file search, an all-files view, Git states, and their own tabs restored when you come back; Git change marks beside the text; autosave; the outline beside the page; quick open, search in the folder, wiki links with the documents that mention each one, version history, favorites, copying a whole file's text, and images pasted into `assets`; documents from the web, shell scripts and code blocks run after you confirm them (Git for Windows), slides, offline math, HTML and PDF export, printing, and signed in-app updates; pictures, PDF, sound and video in their tab, SVG drawings, Jupyter notebooks, and text kept in UTF-16 or GBK (Office documents open in their own application); English, Spanish, and Simplified Chinese; and `Ctrl` versions of the shortcuts. The Windows installer is not code-signed yet, so SmartScreen may ask you to confirm the first launch.

To make MD Lite open Markdown files on double-click, choose **MD Lite ▸ Use MD Lite for .md Files…** — a short guide walks you through it. **Check for Updates…** in the same menu compares your version with the latest GitHub release.

## Shortcuts

Press **⌘/** inside the app to see them all.

| Action | Shortcut |
| --- | --- |
| Reading / Editor / Source / Split | ⌘1 · ⌘2 · ⌘3 · ⌘4 |
| Toggle reading and editing | ⌘E |
| Show or hide the sidebar | ⌃⌘S · ⌘\ |
| Focus mode | ⇧⌘F |
| New tab · Close · Settings | ⌘T · ⌘W · ⌘, |
| Next / previous tab · Close pane | ⇧⌘] · ⇧⌘[ · ⌥⌘W |
| All tabs | ⇧⌘\\ |
| Move tab to the left / right pane | ⌃⌘← · ⌃⌘→ |
| New window · Move tab to new window | ⇧⌘N · ⌃⌘N |
| New note · Open · Open folder | ⌘N · ⌘O · ⇧⌘O |
| Save · Save As | ⌘S · ⇧⌘S |
| Undo · Redo | ⌘Z · ⇧⌘Z |
| Copy all text | ⇧⌘C |
| Find · Find next · Find previous | ⌘F · ⌘G · ⇧⌘G |
| Bold · Italic · Strikethrough · Inline code · Link | ⌘B · ⌘I · ⇧⌘X · ⇧⌘K · ⌘K |
| Heading 1–3 · Body text | ⌥⌘1–3 · ⌥⌘0 |
| List · Numbered list · Task list · Quote | ⇧⌘7 · ⇧⌘9 · ⇧⌘L · ⌘' |
| Code block · Table · Divider | ⇧⌘M · ⌥⌘T · ⌥⌘− |
| Continue a list · Indent · Outdent | ↩ · ⇥ · ⇧⇥ |
| Previous / next heading | ⌥⌘↑ · ⌥⌘↓ |
| Increase / reset / decrease text | ⌘+ · ⌘0 · ⌘− |
| Paste and read clipboard Markdown | ⇧⌘V |
| Reload from disk · Print | ⌘R · ⌘P |
| Open Link · Open in Terminal · Run | ⌥⌘O · ⌃⌘T · ⇧⌘R |
| Quick Open · Search in Folder | ⌥⌘P · ⌥⇧⌘F |
| Present | ⌥⌘↩ |
| Keyboard shortcuts | ⌘/ |

## Build from source

Use Xcode 26 or later. The package targets macOS 14 and uses Swift 5.9 or later.

```sh
git clone -b codex/reading-layout https://github.com/eiaao/md-lite.git
cd md-lite
swift test
./scripts/build-app.sh
open "dist.noindex/MD Lite CN.app"
```

The Windows and Linux app builds with Node 22 and Rust:

```sh
cd desktop
npm install
npm run tauri build
```

GitHub Actions builds both platforms and attaches the installers to each release (`.github/workflows/desktop.yml`).

The native Linux app builds with Rust 1.82 or later against GTK 4.14, libadwaita 1.6, WebKitGTK 6.0, and libsoup 3. On Fedora:

```sh
sudo dnf install gtk4-devel libadwaita-devel webkitgtk6.0-devel libsoup3-devel rpm-build
cd linux
cargo test
make                 # target/release/md-lite
sudo make install    # or: make rpm, which writes the package to linux/dist/
```

Create a DMG with `./scripts/build-dmg.sh`. `scripts/notarize-app.sh` signs with a Developer ID, notarizes, and staples the app; it reads your identity and App Store Connect key from environment variables or from a local, git-ignored `scripts/notarize.env` (see `scripts/notarize.env.example`). Certificates and private keys are never stored in the repository.

## Privacy and weight

Documents stay on your Mac. Preferences and recent file paths are stored locally. MD Lite has no account, analytics, or telemetry.

- **Remote images** are blocked until you click **Show** (or enable *Always load remote images*).
- **Mermaid** runs offline in a hidden WebKit view with network access blocked. The library ships xz-compressed (about 750 KB) and is only loaded when a document contains a diagram.
- **MathJax** works the same way for formulas: xz-compressed (about 540 KB), offline, and only loaded when a document contains math.
- **Update checks** make one request to the GitHub Releases API, only when you ask or when you enable automatic checks.

## Contributing

Issues and pull requests are welcome. For rendering issues, include a small Markdown example, your macOS version, and the expected result.

## Credits and license

Inspired by [Markdown Guide](https://www.markdownguide.org/basic-syntax/), [QuickMD](https://qmd.app/), and [Typora](https://typora.io/). MD Lite is an independent project and is not affiliated with them.

MD Lite is released under the [MIT License](LICENSE). Swift Markdown, cmark-gfm, and Mermaid retain their own licenses; their notices ship inside the application bundle.

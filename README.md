# 提示词工作台

在 macOS 和 Windows 桌面离线管理提示词与工作流技能，支持分类排序、收藏、复制和 Markdown 预览。可导入本机 Codex、DeepSeek Harness，macOS 另支持兼容版本的豆包工作。

## 下载与安装

### Windows

Windows 预览包有 x64 和 ARM64 两版。Intel、AMD 电脑选 x64，使用骁龙等 ARM 处理器的电脑选 ARM64。可在 Windows 的“设置 → 系统 → 系统信息 → 系统类型”查看。将整个 ZIP **全部解压**，双击里面的 **PromptDesk.exe**。运行时已经随包提供。应用窗口、任务栏和系统托盘使用工作台的蛛网图标。关闭窗口后可从托盘重新打开，也可在托盘菜单中直接复制收藏的提示词或退出。

Windows 包适配当前用户的原生 Codex 和 DeepSeek Harness。Codex 默认写入用户目录下的 .agents/skills，Harness 写入 .dsh/skills。自定义目录时可分别指定环境变量 PROMPTDESK_CODEX_SKILLS（技能目录的绝对路径）或 DSH_HOME（Harness 主目录的绝对路径），再重启工作台。管理弹窗显示工作台直接安装的副本。Harness 也可读取当前项目的 .agents/skills，其中的同名技能可能优先于 .dsh/skills。如果更新后仍加载旧内容，请检查项目是否另有同名技能。WSL 有独立的 Linux 用户目录。[Codex 技能目录](https://learn.chatgpt.com/docs/build-skills) · [Harness 技能发现](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/skill/skill-filesystem/src/index.ts)

从 Mac 迁移时，在两端的“资料与备份”菜单导出、导入提示词 JSON，保留标题、正文、分类和收藏。工作流请另外复制含 SKILL.md 的完整文件夹，在 Windows 端导入并安装。包内附有 Examples/meeting-brief。Windows 工作台数据保存在 %APPDATA%\PromptDesk。仅针对 macOS 编写的技能脚本仍需要 Windows 可用的实现和依赖。

Windows 的预览 ZIP 在 GitHub Releases 的 Assets 中与 macOS 版并列。当前 EXE 未签名，首次打开可能遇到 SmartScreen 提醒。[下载发布包](../../releases) · [Windows 版使用说明](windows/使用说明.txt)

### macOS

前往本仓库的 [Releases 下载应用测试包](../../releases)，选择名字含 `macOS-universal-PREVIEW` 的 ZIP；GitHub 自动生成的 Source code 是源码，不是可双击运行的应用。

要求 macOS 14 或更新版本。通用应用同时包含 Apple Silicon 和 Intel 架构。将 ZIP 解压，将“提示词工作台.app”拖入“应用程序”再打开。首次启动只创建示例提示词，不会自动安装任何技能，也不包含作者的个人提示词库、调用记录或账号。

**分发状态：当前 PREVIEW 包是未公证测试版。** 本机打开成功不代表网上下载后能直接打开。正式公开发行需 Developer ID 签名和 Apple 公证；项目提供 `release.sh --release`，缺少签名配置时会拒绝生成正式包。测试者请先了解 [Apple 的应用安全检查](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unidentified-developer-mh40616/mac)，本项目不附带关闭安全保护或删除隔离标记的脚本。

## 使用

- 在「工作流技能」选择单个 .md 技能文件即可导入。文件开头需有 name 和 description。技能引用的脚本和资料请随完整技能文件夹导入。
- 从「资料与备份 → 导入 Word 为提示词」选择 .docx。工作台用文件名作为提示词标题，离线转换并保存正文。转换保留常见标题、强调、列表、链接和表格，图片以文字占位。旧版 .doc 在 macOS 可直接转换，Windows 可用已安装的 LibreOffice 转换，或先另存为 .docx。

- 新增或编辑提示词；正文支持 Markdown 的标题、粗体、斜体、行内代码、无序列表、引用、链接和代码块预览。编辑与复制保留原始文本；预览不执行 HTML，不下载远程图片。
- 按住分类上下拖动，松开保存；也可右键上移、下移。
- 选中提示词，点击“导入到工具…”进入管理弹窗；已安装时显示“管理导入…”，需要更新时显示“更新技能…”。批量操作在侧栏“批量导入”。
- 保存修改后自动更新此前已导入且未在外部修改的技能。外部修改会保留，显示“检查更新…”，不会强行覆盖；可先移除并保留备份，再重新安装。
- 管理弹窗可单独移除技能并保留提示词。删除提示词前弹窗说明：同时移除本机受工作台管理的技能，移出的完整技能目录备份到 RemovedSkills；来源无法确认或移除失败则保留提示词。已经进入目标工具对话的内容不会撤回。

## 工具兼容性与边界

### 多文件工作流技能（1.6）

从侧栏打开“工作流技能”，选择包含 `SKILL.md` 的文件夹，或者选择直接包含多个技能文件夹的父目录。导入后，工作台在资料目录的 `Workflows/` 下保存独立副本。技能说明里的相对路径应指向包内实际文件，例如 `assets/brief.md`。仓库提供可直接导入的 [会议纪要示例](Examples/meeting-brief/)。

选中技能，分别安装到 Codex 或 DeepSeek Harness。以示例为例，Codex 可在技能选择器选中它，或输入 `$meeting-brief` 并补充任务。Harness 在聊天框开头输入 `/meeting-brief` 并补充任务。重新导入修改过的同名文件夹后，可更新已安装的副本。备份多文件技能时请一起复制 `Workflows/`。

点技能标题旁的「重命名」即可预览新名称。显示名支持中文，调用名使用小写英文字母、数字和短横线。例如把显示名设为「课程方案评审」、调用名设为 `course-review`，保存后即可分别用 `$course-review` 和 `/course-review` 引用。工作台会同步已安装的自管副本。

### 文本提示词

| 工具 | 默认技能目录 | 说明 |
| --- | --- | --- |
| Codex | `~/.codex/skills` | 中文技能标题；写入后新建对话，必要时重启工具 |
| 豆包工作 | 与 Codex 共用 `~/.codex/skills` | 仅适用于支持读取本地技能的豆包工作客户端；共用文件，安装、更新和移除会同时影响 Codex |
| DeepSeek Harness | `~/.dsh/skills` | 中文显示名适配本机当前 desktop 配置；其他版本或 CLI 可用稳定的 promptdesk UUID 技能名 |

“已导入”只表示自管技能文件已核验，不代表客户端已读取或运行成功。不安装目标工具也能整理和复制提示词。Claude 不在本版导入范围。

自定义 `CODEX_HOME`、`DSH_HOME` 从应用启动环境读取；Finder 启动不一定继承终端环境变量。自定义配置的用户请从配置好环境的终端启动应用程序包内的可执行文件。暂不支持远程云工作区、其他用户或任意项目目录的自动同步。Harness 中文菜单是可选插件，找不到 desktop 配置时会提示技能已写入而菜单适配未启用。

## 调用次数（可选）

核心功能不需要 Python、Node 或 Homebrew。调用统计当前需要额外安装 Python 3；读取 Harness 压缩记录还需要 zstd。缺少依赖时明确提示，编辑、预览、复制、安装不受影响，不会弹出开发工具安装请求。

Codex 和 Harness 统计可核验的本地技能加载，同一软件、同一对话轮次、同一提示词只记一次；复制和安装不计数，不表示任务成功。每 20 秒补读；应用关闭后，下次启动补读仍保留的记录。日志格式改变、无法识别的访问方式或已被清理的历史记录可能漏记。豆包调用统计尚未接入。

“全部提示词”按已记录次数降序排列。次数保存在本机，不随改名或重启清零。创建副本不继承次数。

## 数据与备份

数据在 `~/Library/Application Support/PromptDesk/`，更新应用不会重置它。

- `prompts.json`：提示词；菜单可导入、导出 JSON。
- `category-order.json`：分类顺序。
- `usage.sqlite`：调用事件及读取游标，不保存对话正文。
- `RemovedSkills/`：移除技能的完整目录备份，可能包含技能正文和用户额外文件。

JSON 导出只包含提示词。备份全部资料时退出工作台后复制整个目录。删除应用不等于卸载已导入技能：请先在工作台移除需要卸载的技能。

## 从源码构建

Windows ZIP 可在 Windows、macOS 或 Linux 上构建。构建机需要 Node.js 22.12+ 及 Python 3.9+。在仓库根目录执行以下命令，打包工具会校验官方 Electron 运行时的 SHA256、EXE 架构与图标资源，并检查 ZIP 完整性。Windows CI 为 x64 和 ARM64 分别配置了原生运行器，测试会解压 ZIP 并启动应用，然后通过真实 Codex App Server 和 Harness CLI 验证改名后的技能目录、调用及正文。验收使用本地模型测试端点，无需账号或 API Key。

~~~sh
npm ci --prefix windows/build-tools --ignore-scripts
npm ci --prefix importer --ignore-scripts
node --test importer/word.test.mjs
node --test windows/store.test.cjs windows/skills.test.cjs
python windows/build.py --arch x64
python windows/build.py --arch arm64
~~~

### macOS 源码构建

开发环境：Mac、Xcode Command Line Tools、Python 3、Node.js、zstd（后两者用于测试）。

```sh
zsh build.sh
python3 test-usage.py
node test-harness-labels.mjs
zsh release.sh --preview
```

CI 提供通用架构测试包，不自动发布 Release。正式发布：配置 `SIGN_IDENTITY` 为本机钥匙串中的 Developer ID Application 身份、`NOTARY_PROFILE` 为 notarytool 钥匙串配置，然后运行 `zsh release.sh --release`。不要将证书、密钥、账号或用户数据加入仓库。

验证包含隔离资料读写、安装更新、外部修改保护、移除与恢复、跨共享目录去重、拒绝无所有权文件、Markdown 解析、调用记录去重和重启续读。Intel 和 macOS 14 的二进制已构建，尚需对应真实机器验收；Apple 公证和真实下载隔离环境验收仍是正式发布前的必需步骤。

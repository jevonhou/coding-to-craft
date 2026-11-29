<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/hero-zh-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/hero-zh-light.svg" />
    <img alt="coding-to-craft：两套自带零依赖静态体检脚本的 Agent Skill" src="./assets/hero-zh-light.svg" width="100%" />
  </picture>
</p>

# coding-to-craft

[English](./README.md) | 简体中文

**两套自带零依赖体检脚本的 Agent Skill，把“能跑的代码”打磨成“工匠级产品”。**

用 AI 写代码，把功能写到“能跑”很快，但迭代几轮后几乎都会同时出现两类痛点：
1. **外面用着别扭**：界面拥挤、交互反直觉、切换生硬突然跳一下（`craft-ux-motion`）
2. **里面越改越乱**：新旧代码并存、重复逻辑一堆、改个小功能牵动十个文件（`craft-architecture`）

`coding-to-craft` 把**可执行的工程规范 Skill** 和 **零依赖 Node.js 静态体检脚本**打包在一起，让 AI 动手前先看真实代码体检数据，告别凭感觉瞎改。开箱兼容 **Claude Code**、**Codex CLI**、**Google Antigravity**、**DeepSeek Harness**、**Cursor** 以及所有支持标准 `SKILL.md` 的 AI 编程助手——零常驻注入、零后台进程、零外部依赖。

---

## 快速开始（10 秒装好，不用敲任何命令）

把下面这句话直接发给你的 AI 编程助手（**Antigravity / Codex / Claude Code / DeepSeek Harness / Cursor 等**均可）：

```text
请帮我安装 https://github.com/jevonhou/coding-to-craft 里的两个 Skill（craft-ux-motion 和 craft-architecture）：克隆到本地合适目录，按你自己的工具规范软链到全局 skills 目录，最后运行一次 npm test 确认自带的体检脚本正常工作。
```

### 装完怎么用？（不用记术语，像平时吐槽一样说人话就行）

- **某处界面用着别扭 / 生硬**：*“这个弹窗怎么突然跳一下，用着好生硬，帮我调顺手、弄丝滑一点。”*
- **功能写完，发版前整体打磨**：*“功能差不多做完了，帮我把整个项目的体验和动效从头到尾体检一遍，顺手打磨好。”*
- **某一块代码越改越乱**：*“这块代码太乱了，感觉新旧逻辑重复了一堆，帮我整理清爽一点。”*
- **整个项目越写越难改，想彻底大扫除**：*“这个项目现在越写越乱、改一个小功能要动一堆地方，帮我全面体检一遍，先列出问题清单，再一步步整理干净。”*

<details>
<summary>进阶用户：手动命令行安装</summary>

```bash
git clone https://github.com/jevonhou/coding-to-craft.git
cd coding-to-craft
npm test

# 推荐：跨 Agent 项目级安装（Antigravity、Codex CLI、DeepSeek Harness、Cursor 均原生识别）
mkdir -p /path/to/your-repo/.agents/skills
cp -R skills/craft-ux-motion skills/craft-architecture /path/to/your-repo/.agents/skills/

# 全局安装：Google Antigravity（官方路径 ~/.gemini/config/skills）
mkdir -p ~/.gemini/config/skills
ln -s "$(pwd)/skills/craft-ux-motion" ~/.gemini/config/skills/craft-ux-motion
ln -s "$(pwd)/skills/craft-architecture" ~/.gemini/config/skills/craft-architecture

# 全局安装：Codex CLI / DeepSeek Harness（~/.agents/skills）
mkdir -p ~/.agents/skills
ln -s "$(pwd)/skills/craft-ux-motion" ~/.agents/skills/craft-ux-motion
ln -s "$(pwd)/skills/craft-architecture" ~/.agents/skills/craft-architecture

# 其他各工具独立全局目录（按需选用）
mkdir -p ~/.codex/skills
ln -s "$(pwd)/skills/craft-ux-motion" ~/.codex/skills/craft-ux-motion
ln -s "$(pwd)/skills/craft-architecture" ~/.codex/skills/craft-architecture

mkdir -p ~/.claude/skills
ln -s "$(pwd)/skills/craft-ux-motion" ~/.claude/skills/craft-ux-motion
ln -s "$(pwd)/skills/craft-architecture" ~/.claude/skills/craft-architecture

mkdir -p ~/.dsh/skills
ln -s "$(pwd)/skills/craft-ux-motion" ~/.dsh/skills/craft-ux-motion
ln -s "$(pwd)/skills/craft-architecture" ~/.dsh/skills/craft-architecture
```

</details>

---

## 包含内容

| Skill | 解决什么问题 | 内置零依赖体检脚本 | 平时怎么说就能触发 |
| :--- | :--- | :--- | :--- |
| **[`craft-ux-motion`](./skills/craft-ux-motion/SKILL.md)** | 界面清晰度、交互心流、状态驱动动效与无障碍抛光 | [`scan-ux-motion.mjs`](./skills/craft-ux-motion/scripts/scan-ux-motion.mjs) | “突然跳一下”、“用着别扭”、“看不懂”、“老弹框”、“优化体验/动效” |
| **[`craft-architecture`](./skills/craft-architecture/SKILL.md)** | 理想结构收敛、Deep Modules、Deletion Test 与防回归检查 | [`scan-entropy.mjs`](./skills/craft-architecture/scripts/scan-entropy.mjs) | “项目越写越乱”、“重复逻辑太多”、“大扫除”、“清屎山”、“重构整理” |

### 和普通 Prompt 仓库有什么不同？

1. **先跑客观体检，再动手改代码**：两套 Skill 都内置零依赖本地扫描脚本（仅需 `Node >= 18.13`），1 秒扫出 `transition: all`、触发布局抖动的 CSS 过渡属性、缺失 `prefers-reduced-motion`、无无障碍标签的图标按钮、超大文件、静态与字面量动态循环依赖、`v2`/`legacy` 新旧并存簇与深层 `../../../` 跨层引用。
2. **大白话也能精准触发**：完全不用背专业术语，随口吐槽使用感受或维护痛点，AI 就会自动匹配对应流程。
3. **轻重分档 + 防误诊护栏**：根据你的表述自动分流为**局部精准根治**（绝不借机翻修无关页面）或**全项目系统大扫除**（支持隔离 `git worktree` 分批闭环）；内置根因护栏，防止拿转圈动画掩盖慢接口，也防止做无意义的目录搬家。
4. **零注入、跨 Agent 通用**：纯按需加载 Skill + 只读脚本，没有全局 Rules、Hooks、MCP 常驻进程，也不产生任何网络请求。

---

## 体检脚本独立运行

两个扫描器无需 `npm install`，可以直接在本地终端或 CI 中独立运行：

```bash
# 扫描前端样式与标记中的体验/动效反模式
node skills/craft-ux-motion/scripts/scan-ux-motion.mjs /path/to/your-app
node skills/craft-ux-motion/scripts/scan-ux-motion.mjs /path/to/your-app --json

# 扫描代码库中的结构复杂度与模块边界隐患
node skills/craft-architecture/scripts/scan-entropy.mjs /path/to/your-repo
node skills/craft-architecture/scripts/scan-entropy.mjs /path/to/your-repo --large-file-lines 350 --json
```

### 检测项一览

**`scan-ux-motion.mjs`**
- `transition-all`：显式或省略属性的 CSS `transition: all`（如 `transition: 200ms ease`）或 Tailwind `transition-all`
- `layout-thrashing-transition`：对 `width`、`height`、`max-height`、`top`、`left`、`right`、`bottom`、`margin`、`padding` 做 CSS 过渡动画
- `missing-reduced-motion`：存在有效过渡或动画但全仓未支持 `prefers-reduced-motion`、`motion-reduce:` 或 `useReducedMotion`
- `ad-hoc-motion-tokens`：缺乏集中动效 Token 且散落大量硬编码时长/缓动曲线
- `icon-button-missing-label`：纯图标 `<button>` 缺少非空 `aria-label`、`aria-labelledby` 或 `title`

**`scan-entropy.mjs`**
- `largeFiles`：超过行数阈值（默认 `400` 行）的大文件排行（触发展示上限时显式标注截断与总数）
- `circularDependencies`：JS/TS/Vue/Svelte 相对路径导入图中的精确循环依赖环（包含静态与字面量动态 `import`/`require`，按 TS ESM 扩展名替换规则解析并自动去重）
- `parallelSuffixClusters`：同目录下新旧并存文件簇（如 `foo` 与 `fooV2` / `foo-legacy` / `foo-old` / `foo-new` / `foo-copy`）
- `duplicateBasenames`：在 `>= 3` 个目录重复出现的通用工具文件名（`utils`、`helpers`、`constants` 等）
- `deepRelativeImports`：跨越 `>= 3` 层的 `../../../` 跨层相对导入
- `unreferencedCandidates`：静态导入图中入度为 0 的疑似孤立模块候选（需结合动态导入复核）

---

## 仓库结构

```text
coding-to-craft/
├── assets/
│   ├── hero-en-light.svg / hero-en-dark.svg
│   ├── hero-zh-light.svg / hero-zh-dark.svg
│   └── social-preview.png
├── skills/
│   ├── craft-ux-motion/
│   │   ├── SKILL.md
│   │   ├── references/verification-matrix.md
│   │   └── scripts/scan-ux-motion.mjs
│   └── craft-architecture/
│       ├── SKILL.md
│       ├── references/audit-playbook.md
│       └── scripts/scan-entropy.mjs
├── tests/scanners.test.mjs
├── package.json
└── LICENSE
```

## 开源协议

[MIT](./LICENSE)

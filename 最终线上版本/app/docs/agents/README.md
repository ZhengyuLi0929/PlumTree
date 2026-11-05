# 本地多 Agent 启动指南

这套文档用于把项目下载到本地后，让多个 agent 分别负责功能、AI、部署和测试。目标不是让 agent 数量越多越好，而是让每个 agent 都有明确边界、独立工作区和可检查的交付物。

## 文档地图

- 根目录 `AGENTS.md`：所有 agent 的总入口和最高优先级项目约束。
- `docs/ARCHITECTURE.md`：代码结构与业务不变量。
- `docs/AGENT_WORKFLOW.md`：角色边界、评审和发布原则。
- `docs/agents/FEATURE.md`：前端与功能性后端开发。
- `docs/agents/AI.md`：丘比特、需求总结、匹配辅助与推荐文案。
- `docs/agents/DEPLOY.md`：构建、staging 与受控发布。
- `docs/agents/TEST.md`：回归、复现与验收证据。
- `docs/agents/TASK_TEMPLATE.md`：每次派任务时复制的任务单。

大多数支持 AGENTS.md 的本地 agent 会自动读取根目录文件。如果所用工具采用其他指令文件名，在该工具的项目指令中写一句：“先阅读根目录 AGENTS.md，并遵守其中引用的全部项目文档。”

## 一、准备本地项目

如果是 Git 仓库：

```bash
git clone <你的仓库地址> tongzhuo
cd tongzhuo
npm install
```

如果是下载的 ZIP，建议解压后先建立本地版本控制：

```bash
cd <解压后的项目目录>
npm install
git init -b main
git status --short
```

确认暂存内容前，先检查 `.gitignore` 已排除 `.env`、真实数据、照片、构建产物、密码文件和凭据。确认没有敏感文件后再执行：

```bash
git add .
git commit -m "chore: establish local baseline"
```

每个工作区都需要自己的未跟踪 `.env`。不要把生产或 staging 的数据库连接、用户数据或照片下载到本地用于开发测试。

## 二、给每个 Agent 独立工作区

不要让多个 agent 同时修改同一个目录。推荐一个角色一个 branch + worktree：

```bash
git worktree add ../tongzhuo-feature -b agent/feature
git worktree add ../tongzhuo-ai -b agent/ai
git worktree add ../tongzhuo-test -b agent/test
git worktree add ../tongzhuo-deploy -b agent/deploy
```

在每个 worktree 中分别安装依赖并配置本地环境：

```bash
cd ../tongzhuo-feature
npm install
```

随后按项目本地开发说明，在每个 worktree 分别创建未跟踪的 `.env`，只填写该工作区自己的本地测试环境配置。

重要规则：

- 每个 worktree 使用独立的本地测试数据库，例如 `deskmate_feature`、`deskmate_ai`、`deskmate_test`，避免并行回归互相清改测试数据。
- 不连接生产数据库，也不把 staging 当本地测试数据库。
- 默认端口相同时，不要同时启动多个开发服务器；逐一验证，或由人工统一管理本地端口。
- `.env` 只存在本机，不复制进 Git，不进入交付包。

## 三、给 Agent 派任务

每次只分配一个清晰角色。启动提示可以直接这样写：

```text
请先阅读根目录 AGENTS.md、docs/ARCHITECTURE.md、
docs/AGENT_WORKFLOW.md，以及 docs/agents/FEATURE.md。

你是本任务的功能开发 agent。请严格按照我给你的任务单工作，
只修改允许范围，不执行部署，不修改真实用户数据。
完成后给出修改文件、行为差异、验证命令与结果、未解决风险。
```

把 `TASK_TEMPLATE.md` 复制到任务描述中，明确填写：

1. 目标和非目标。
2. 允许修改的文件或目录。
3. 禁止修改的文件或目录。
4. 必须保持不变的行为。
5. 需要运行的验证。
6. 是否拥有部署权限；默认始终是“没有”。

## 四、并行工作与合并

1. 每个 agent 在自己的 worktree 小步提交，不提交他人文件。
2. 功能与 AI 完成后，测试 agent 可以在独立分支合并候选提交并运行回归。
3. 合并前检查任务边界、API 兼容性、状态迁移、权限、消息副作用和敏感文件。
4. 冲突由明确的人工负责人或单独协调 agent 解决，不能让多个 agent 轮番改同一工作区。
5. 合并候选通过检查后，只有部署 agent 能按明确指令执行 staging 固定流程。
6. 人工在 staging 验收。测试 agent 的报告不能代替人工验收。
7. 未获得明确发布指令和对应验收记录时，不得执行 prod 发布。

## 五、推荐的最小使用方式

如果只有两三个 agent，不必机械地一人一个角色：

- Agent A：功能开发，只改功能任务单允许的文件。
- Agent B：AI 或测试，根据当前任务选择对应手册。
- 你本人：合并、验收和决定是否部署。

角色文件是权限边界，不要求永久维持多个 agent。小任务仍由一个 agent 完成通常更高效。

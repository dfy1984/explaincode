# ExplainCode

用你的母语在代码行旁解释整份文件、方法、关键代码行和重要变量，并说明这个文件被哪些模块使用、在整个工程中扮演什么角色。

ExplainCode 是一个 VS Code 扩展。它把当前文件和必要的依赖上下文发送给你配置的 OpenAI 兼容大模型，生成结构化解释；结果缓存在工程目录之外。再次点击时直接从缓存加载，不重复调用 LLM。代码变动后旧解释仍会显示，但会明确提示“可能已过时”，并提供一键重新生成。

> 首版仅支持 OpenAI 兼容接口（DeepSeek、Qwen、Ollama 等）。Copilot LM 通道尚未接入。

需要 VS Code 1.146 或更高版本；从源码开发需要 Node.js 22+。

## 功能

- **文件概览**：在文件顶部解释文件目的、在工程中的作用、被哪些模块/文件使用。
- **方法解释**：在每个方法/函数/类上方显示目的说明。
- **关键行解释**：在承担特定功能、业务逻辑或容易误解的代码行右侧显示说明。
- **重要变量**：在变量声明行右侧说明其职责和约束。
- **依赖初解**：随目标文件一起发送的依赖文件会得到初步说明，并在 import 行旁展示摘要。
- **完整报告**：通过命令打开只读 Markdown 报告，包含全部解释、依赖、反向引用和上下文元信息。
- **缓存优先**：点击按钮时优先从磁盘缓存加载；只有无缓存或主动“重新生成”时才调用 LLM。
- **过期检测**：文件变化后仍显示旧解释，用 ⚠ 标记；重新生成成功后自动刷新缓存。
- **只读保证**：除缓存目录外，扩展对工程文件严格只读。

## 支持语言

首批重点支持：

| 语言 | 依赖/符号解析 |
| --- | --- |
| TypeScript / JavaScript | VS Code 内置语言服务；相对路径解析降级 |
| Python | Pylance / Python 语言扩展的 LSP；无 LSP 时用导入与缩进解析降级 |
| Java | Extension Pack for Java 的 JDT LSP；无 LSP 时用 FQCN、同包类型索引降级 |

其它语言可以通过 `explaincode.languageIds` 启用，使用通用 LSP + 简单导入解析，属于尽力支持。

安装对应语言扩展后，符号、定义和引用解析会更准确；未安装时插件会自动降级，并在报告中注明。

## 快速开始

### 从源码运行

```bash
npm install
npm run compile
```

在 VS Code 中按 `F5` 启动 Extension Development Host，打开任意 TS/JS/Python/Java 文件。

1. 运行命令 **ExplainCode: 配置模型与接口**，选择 DeepSeek / Qwen / Ollama / 自定义，填写 baseURL、模型和 API Key（本地 Ollama 可留空）。
2. 打开代码文件，点击文件顶部的 CodeLens：
   - `用中文解释此文件`：收集上下文并调用 LLM。
   - `显示缓存的解释`：从磁盘缓存加载，不调用 LLM。
   - `重新生成解释`：忽略缓存，重新调用 LLM 并覆盖缓存。
   - `完整报告`：在 Markdown 预览中查看完整解释。
3. 修改文件后，旧解释继续显示并出现 ⚠ 提示；点击“重新生成解释”即可刷新。

首次生成前会弹出一次隐私确认，说明将向哪个服务发送哪些文件。

### 安装 VSIX

```bash
npm run package
code --install-extension explaincode-0.1.0.vsix
```

## 命令

| 命令 | 说明 |
| --- | --- |
| `ExplainCode: 显示或生成当前文件解释` | 有缓存则显示，无缓存则生成 |
| `ExplainCode: 显示/隐藏当前文件解释` | 切换装饰器显示 |
| `ExplainCode: 重新生成当前文件解释` | 强制调用 LLM 并刷新缓存 |
| `ExplainCode: 打开完整解释报告` | 打开只读 Markdown 报告 |
| `ExplainCode: 清除当前文件缓存` | 删除当前文件的缓存与界面显示 |
| `ExplainCode: 清除当前工作区缓存` | 删除工作区所有解释缓存 |
| `ExplainCode: 打开缓存目录` | 在文件管理器中打开缓存根目录 |
| `ExplainCode: 配置模型与接口` | 选择预设并填写 baseURL / 模型 / API Key |
| `ExplainCode: 设置 API Key` | 更新 SecretStorage 中的 API Key |
| `ExplainCode: 显示输出日志` | 查看上下文文件、token 估算、错误等元数据 |

## 配置

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `explaincode.language` | `zh-CN` | 解释输出语言，例如 `en`、`ja` |
| `explaincode.languageIds` | TS/JS/Python/Java | 启用 ExplainCode 的 VS Code languageId |
| `explaincode.llm.baseUrl` | `""` | OpenAI 兼容接口地址，如 `https://api.deepseek.com/v1` |
| `explaincode.llm.model` | `""` | 模型名称，如 `deepseek-chat` |
| `explaincode.llm.temperature` | `0.2` | LLM 温度 |
| `explaincode.llm.maxOutputTokens` | `8192` | 单次调用最大输出 token |
| `explaincode.context.maxInputTokens` | `48000` | 输入上下文预算（估算） |
| `explaincode.context.maxDependencyFiles` | `8` | 最多随目标发送内容的依赖文件数 |
| `explaincode.context.maxIndexedFiles` | `3000` | 工作区导入索引的最大扫描文件数 |
| `explaincode.context.includeReverseDependencies` | `true` | 是否分析“谁依赖当前文件” |
| `explaincode.context.sendDependencyContent` | `true` | 关闭后只发送依赖路径、导入和签名 |
| `explaincode.context.exclude` | `[]` | 追加排除 glob；默认排除 node_modules、构建产物、密钥文件等 |
| `explaincode.display.methods` | `above` | 方法解释位置：`above` / `right` / `hover-only` |
| `explaincode.display.lines` | `right` | 行解释位置 |
| `explaincode.display.variables` | `right` | 变量解释位置 |
| `explaincode.display.maxInlineChars` | `120` | 行内显示截断长度，完整内容始终可悬停查看 |
| `explaincode.display.showDependencySummaries` | `true` | 是否在 import 行旁显示依赖摘要 |
| `explaincode.generation.maxLineAnnotations` | `80` | 每个文件最多保留的行注解数 |
| `explaincode.cache.location` | `storage` | `storage` 存在扩展工作区存储（工程目录外）；`workspace` 存在 `.explaincode-cache/` |

配置修改后 CodeLens 和装饰器会自动刷新；缓存位置变更只影响后续读写，不迁移旧缓存。

## 工作原理

ExplainCode 使用**确定性的 plan-then-execute 上下文流水线**，不是 ReAct/Agent 循环：

1. **Plan（静态分析）**：识别语言 → 提取导入 → 查询工作区导入索引 → 取符号大纲 → 收集反向引用和工程元信息 → 按 token 预算裁剪 → 决定单次调用或按符号分块。
2. **Execute**：组装固定 Prompt，调用一次结构化输出 LLM（超大文件按符号块顺序调用，块数有上限）。模型不能读文件、不能调用工具。
3. **Validate**：Zod 校验、行号与符号大纲校验、生成锚点、写入缓存。只有 JSON 校验失败时做一次带错误信息的修复重试。

上下文引擎优先使用 VS Code 语言服务 API（DocumentSymbol / Definition / References），并用语言适配器补充导入解析、Java FQCN/同包索引、Python 相对导入和工作区导入图。这样做的好处是成本可预测、缓存语义清晰、可测试，且模型完全无写权限。

## 缓存与过期

- 默认缓存位置：VS Code 工作区扩展存储（工程目录之外），可在命令面板中打开缓存目录。
- 选择 `explaincode.cache.location = "workspace"` 时，只写入 `<workspace>/.explaincode-cache/`，并在该目录内创建自包含 `.gitignore`。
- 缓存只存解释、元数据和短锚点片段，不存完整源码。
- 文件内容哈希变化后，旧解释仍会渲染，但会显示警告，并逐条标记已变化的注解。
- 代码移动时，插件会按锚点哈希和符号名称重新定位解释；无法定位的注解仍显示在旧行附近并标记失效。
- 点击“显示缓存的解释”不会调用 LLM；只有首次生成或“重新生成解释”会调用。

## 只读与隐私

- **唯一写入口**是 `src/cache/cacheStore.ts`；`npm run check:readonly` 会在构建时静态检查，禁止其它模块使用 `workspace.applyEdit`、`TextDocument.save` 或文件写入 API。
- 集成测试会在生成前后比较 fixture 文件内容，确保扩展没有修改源码。
- 只发送工作区内的文本文件；默认排除 `node_modules`、`.git`、构建产物、`.env`、证书/私钥、锁文件、超大文件和二进制文件。
- API Key 只保存在 VS Code `SecretStorage`，不会写入设置文件。
- 首次生成前弹出隐私确认；输出日志只记录文件路径、token 估算、耗时和错误，不记录源码或密钥。
- 无遥测。

> 不建议在不受信任的工作区使用：扩展会在你点击生成时读取并发送代码内容。`capabilities.untrustedWorkspaces` 已声明为不支持。

## 开发

```bash
npm run typecheck      # TypeScript 检查
npm run lint           # ESLint
npm run check:readonly # 只读保证静态检查
npm run compile        # esbuild 打包扩展
npm run watch          # 监听构建
npm run test:unit      # 纯逻辑单元测试
npm run test:integration # 启动 VS Code Extension Host 集成测试
npm test               # 单元 + 集成
npm run package        # 生成 VSIX
```

集成测试覆盖：生成并缓存、磁盘缓存加载不调用 LLM、编辑后过期、重新生成、fixture 只读校验、TS/Python/Java 依赖解析，以及通过本地 HTTP mock 验证 OpenAI 兼容客户端。

## 目录结构

```
src/
  extension.ts               # 激活、事件、动态注册 CodeLens
  commands.ts                # 命令、隐私确认、配置向导
  config.ts / types.ts       # 设置与共享类型
  cache/                     # 缓存、哈希、锚点、过期计算（唯一写入口）
  context/                   # 上下文 harness、工作区索引、语言适配器
  llm/                       # Prompt、Zod schema、OpenAI 兼容客户端、生成服务
  render/                    # 装饰器、CodeLens、悬停、状态栏、Markdown 报告
  core/sessionController.ts  # 每文件状态、缓存加载、并发生成
test/
  unit/                      # 纯逻辑测试
  integration/               # VS Code Extension Host 测试
  fixtures/workspace/        # TS / Python / Java 示例工程
```

## 当前限制

- 仅支持 OpenAI 兼容接口；Copilot LM API 尚未接入。
- 仅生成“当前文件 + 项目上下文”的解释，不生成整个工程的项目级报告。
- 无 LLM 自主工具调用；上下文由插件静态选择。
- 依赖解析精度取决于已安装的语言扩展；Java/Python 在无 LSP 时使用降级解析。
- 超大文件会按符号分块，受 `context.maxInputTokens` 和最多 8 块限制；极长文件可能只解释部分内容，并在报告/日志中注明。
- 缓存不会跨机器同步。

## License

MIT

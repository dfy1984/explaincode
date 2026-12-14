import * as vscode from 'vscode';
import { API_KEY_SECRET, GenerationService } from './llm/generationService';
import { CacheStore } from './cache/cacheStore';
import { isLocalUrl, isSupportedDocument, readConfig } from './config';
import { SessionController } from './core/sessionController';
import { Logger } from './logger';
import { ConfigurationError, LlmError } from './llm/provider';
import { ReportContentProvider, showReport } from './render/report';
import type { ContextBundle } from './types';

const PRIVACY_KEY = 'explaincode.privacyAcknowledged';

let skipPrivacyForTests = false;

export function setSkipPrivacyForTests(value: boolean): void {
  skipPrivacyForTests = value;
}

interface CommandDependencies {
  context: vscode.ExtensionContext;
  session: SessionController;
  generation: GenerationService;
  cacheStore: CacheStore;
  logger: Logger;
  reportProvider: ReportContentProvider;
}

async function resolveDocument(arg?: unknown): Promise<vscode.TextDocument | undefined> {
  let uri: vscode.Uri | undefined;
  if (typeof arg === 'string') {
    uri = vscode.Uri.parse(arg);
  } else if (arg instanceof vscode.Uri) {
    uri = arg;
  }
  if (uri) {
    const existing = vscode.workspace.textDocuments.find(
      (document) => document.uri.toString() === uri?.toString()
    );
    if (existing) {
      return existing;
    }
    try {
      return await vscode.workspace.openTextDocument(uri);
    } catch {
      return undefined;
    }
  }
  return vscode.window.activeTextEditor?.document;
}

async function ensurePrivacy(
  context: vscode.ExtensionContext,
  bundle: ContextBundle,
  baseUrl: string
): Promise<void> {
  if (skipPrivacyForTests || context.globalState.get<boolean>(PRIVACY_KEY, false)) {
    return;
  }
  let host = baseUrl;
  try {
    host = new URL(baseUrl).host;
  } catch {
    // Keep the raw value.
  }
  const fileCount = 1 + bundle.dependencies.length;
  const detail =
    `将把当前文件${bundle.dependencies.length > 0 ? `、${bundle.dependencies.length} 个依赖文件` : ''}以及项目元信息（README/构建清单摘要）的文本发送到 ${host}，用于生成解释。\n\n` +
    `共 ${fileCount} 个文件。ExplainCode 对工程目录只读，不会修改任何源码。\n\n` +
    `你可以在设置中关闭依赖内容发送（explaincode.context.sendDependencyContent）。`;
  const choice = await vscode.window.showInformationMessage(
    'ExplainCode：代码内容将发送给你配置的 LLM 服务',
    { modal: true, detail },
    '继续',
    '取消'
  );
  if (choice !== '继续') {
    throw new vscode.CancellationError();
  }
  await context.globalState.update(PRIVACY_KEY, true);
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

async function handleGenerationError(logger: Logger, error: unknown): Promise<void> {
  if (error instanceof vscode.CancellationError) {
    void vscode.window.showInformationMessage('ExplainCode：已取消生成。');
    return;
  }
  if (error instanceof ConfigurationError) {
    const action = await vscode.window.showWarningMessage(`ExplainCode：${error.message}`, '配置');
    if (action === '配置') {
      await vscode.commands.executeCommand('explaincode.configure');
    }
    return;
  }
  logger.error('生成解释失败', error);
  const message = error instanceof LlmError ? error.message : `生成解释失败：${describeError(error)}`;
  const action = await vscode.window.showErrorMessage(message, '打开日志', '配置');
  if (action === '打开日志') {
    logger.show();
  } else if (action === '配置') {
    await vscode.commands.executeCommand('explaincode.configure');
  }
}

async function generateWithUi(
  deps: CommandDependencies,
  document: vscode.TextDocument
): Promise<void> {
  if (!isSupportedDocument(document)) {
    void vscode.window.showWarningMessage('ExplainCode：当前文件类型未启用。');
    return;
  }
  if (deps.session.isGenerating(document)) {
    return;
  }
  const config = readConfig();
  try {
    await deps.generation.validateConfiguration();
  } catch (error) {
    await handleGenerationError(deps.logger, error);
    return;
  }

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'ExplainCode',
      cancellable: true
    },
    async (progress, token) => {
      try {
        await deps.session.generateExclusive(document, async () => {
          const { cached } = await deps.generation.generate(document, config, token, {
            onProgress: (message) => progress.report({ message }),
            beforeLlm: (bundle) => ensurePrivacy(deps.context, bundle, config.llm.baseUrl)
          });
          deps.session.applyGenerated(document, cached);
          return cached;
        });
        void vscode.window.setStatusBarMessage(
          'ExplainCode：解释已生成并缓存（下次点击会直接读取缓存）',
          5000
        );
      } catch (error) {
        await handleGenerationError(deps.logger, error);
      }
    }
  );
}

async function showOrGenerate(deps: CommandDependencies, arg?: unknown): Promise<void> {
  const document = await resolveDocument(arg);
  if (!document) {
    return;
  }
  if (!isSupportedDocument(document)) {
    void vscode.window.showWarningMessage('ExplainCode：当前文件类型未启用。');
    return;
  }
  const state = await deps.session.ensureLoaded(document);
  if (state.cached) {
    await deps.session.showCached(document);
    return;
  }
  await generateWithUi(deps, document);
}

async function toggle(deps: CommandDependencies, arg?: unknown): Promise<void> {
  const document = await resolveDocument(arg);
  if (!document) {
    return;
  }
  if (!isSupportedDocument(document)) {
    return;
  }
  const state = await deps.session.ensureLoaded(document);
  if (!state.cached) {
    await generateWithUi(deps, document);
    return;
  }
  if (deps.session.isShown(document)) {
    deps.session.hide(document);
  } else {
    await deps.session.showCached(document);
  }
}

async function regenerate(deps: CommandDependencies, arg?: unknown): Promise<void> {
  const document = await resolveDocument(arg);
  if (!document) {
    return;
  }
  await generateWithUi(deps, document);
}

async function report(deps: CommandDependencies, arg?: unknown): Promise<void> {
  const document = await resolveDocument(arg);
  if (!document) {
    return;
  }
  const data = await deps.session.getReportData(document);
  if (!data) {
    const action = await vscode.window.showInformationMessage('ExplainCode：这个文件还没有缓存的解释。', '生成解释');
    if (action === '生成解释') {
      await generateWithUi(deps, document);
    }
    return;
  }
  await showReport(deps.reportProvider, data.cached, data.staleness);
}

async function clearFileCache(deps: CommandDependencies, arg?: unknown): Promise<void> {
  const document = await resolveDocument(arg);
  if (!document) {
    return;
  }
  await deps.cacheStore.delete(document.uri);
  deps.session.forget(document);
  void vscode.window.showInformationMessage('ExplainCode：已清除当前文件的缓存。');
}

async function clearWorkspaceCache(deps: CommandDependencies): Promise<void> {
  const choice = await vscode.window.showWarningMessage(
    'ExplainCode：确定清除当前工作区的所有解释缓存吗？',
    { modal: true },
    '清除'
  );
  if (choice !== '清除') {
    return;
  }
  await deps.cacheStore.clearAll();
  deps.session.reset();
  void vscode.window.showInformationMessage('ExplainCode：工作区缓存已清除。');
}

async function openCacheFolder(deps: CommandDependencies): Promise<void> {
  const root = await deps.cacheStore.ensurePrimaryRoot();
  try {
    await vscode.commands.executeCommand('revealFileInOS', root);
  } catch {
    void vscode.window.showInformationMessage(`ExplainCode 缓存目录：${root.fsPath}`);
  }
}

interface Preset extends vscode.QuickPickItem {
  baseUrl: string;
  model: string;
}

async function promptForApiKey(context: vscode.ExtensionContext, baseUrl: string): Promise<void> {
  const existing = await context.secrets.get(API_KEY_SECRET);
  const value = await vscode.window.showInputBox({
    password: true,
    ignoreFocusOut: true,
    prompt: '输入 OpenAI 兼容接口的 API Key（留空保留现有设置）',
    placeHolder: existing ? '已设置（留空保持不变）' : 'sk-...'
  });
  if (value === undefined) {
    return;
  }
  if (value.trim().length > 0) {
    await context.secrets.store(API_KEY_SECRET, value.trim());
    void vscode.window.showInformationMessage('ExplainCode：API Key 已保存到 VS Code SecretStorage。');
    return;
  }
  if (!existing && !isLocalUrl(baseUrl)) {
    void vscode.window.showWarningMessage('ExplainCode：尚未设置 API Key，生成解释前需要先配置。');
  }
}

async function configure(deps: CommandDependencies): Promise<void> {
  const presets: Preset[] = [
    {
      label: 'DeepSeek',
      description: 'https://api.deepseek.com/v1 · deepseek-chat',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat'
    },
    {
      label: 'Qwen（DashScope 兼容模式）',
      description: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: 'qwen-plus'
    },
    {
      label: 'Ollama（本地）',
      description: 'http://localhost:11434/v1 · 本地模型，无需 API Key',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5-coder:7b'
    },
    {
      label: '自定义 OpenAI 兼容接口',
      description: '手动输入 baseURL 和模型名称',
      baseUrl: '',
      model: ''
    }
  ];
  const preset = await vscode.window.showQuickPick(presets, {
    title: 'ExplainCode：选择模型服务',
    placeHolder: 'OpenAI 兼容接口'
  });
  if (!preset) {
    return;
  }

  const baseUrl = await vscode.window.showInputBox({
    title: 'API Base URL',
    prompt: 'OpenAI 兼容接口地址，例如 https://api.deepseek.com/v1',
    value: preset.baseUrl,
    ignoreFocusOut: true,
    validateInput: (value) => {
      try {
        const url = new URL(value);
        return url.protocol === 'http:' || url.protocol === 'https:' ? undefined : '只支持 http/https';
      } catch {
        return '请输入合法的 URL';
      }
    }
  });
  if (!baseUrl) {
    return;
  }

  const model = await vscode.window.showInputBox({
    title: '模型名称',
    prompt: '例如 deepseek-chat、qwen-plus、qwen2.5-coder:7b',
    value: preset.model,
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim().length > 0 ? undefined : '模型名称不能为空')
  });
  if (!model) {
    return;
  }

  const configuration = vscode.workspace.getConfiguration('explaincode');
  await configuration.update('llm.baseUrl', baseUrl.trim(), vscode.ConfigurationTarget.Global);
  await configuration.update('llm.model', model.trim(), vscode.ConfigurationTarget.Global);
  await promptForApiKey(deps.context, baseUrl.trim());
  deps.session.refreshAllLoaded();
  void vscode.window.showInformationMessage(
    `ExplainCode：已配置 ${model.trim()} @ ${baseUrl.trim()}。打开代码文件并点击 CodeLens 即可生成解释。`
  );
}

async function setApiKey(deps: CommandDependencies): Promise<void> {
  const config = readConfig();
  await promptForApiKey(deps.context, config.llm.baseUrl);
}

export function registerCommands(context: vscode.ExtensionContext, deps: CommandDependencies): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('explaincode.showOrGenerate', (arg?: unknown) => showOrGenerate(deps, arg)),
    vscode.commands.registerCommand('explaincode.toggle', (arg?: unknown) => toggle(deps, arg)),
    vscode.commands.registerCommand('explaincode.regenerate', (arg?: unknown) => regenerate(deps, arg)),
    vscode.commands.registerCommand('explaincode.showReport', (arg?: unknown) => report(deps, arg)),
    vscode.commands.registerCommand('explaincode.clearFileCache', (arg?: unknown) => clearFileCache(deps, arg)),
    vscode.commands.registerCommand('explaincode.clearWorkspaceCache', () => clearWorkspaceCache(deps)),
    vscode.commands.registerCommand('explaincode.openCacheFolder', () => openCacheFolder(deps)),
    vscode.commands.registerCommand('explaincode.configure', () => configure(deps)),
    vscode.commands.registerCommand('explaincode.setApiKey', () => setApiKey(deps)),
    vscode.commands.registerCommand('explaincode.showOutput', () => deps.logger.show())
  );
}

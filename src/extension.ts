import * as vscode from 'vscode';
import { CacheStore } from './cache/cacheStore';
import { registerCommands } from './commands';
import { isSupportedDocument, readConfig } from './config';
import { ContextHarness } from './context/contextHarness';
import { SUPPORTED_SOURCE_GLOB } from './context/languageAdapter';
import { WorkspaceIndexManager } from './context/workspaceIndex';
import { SessionController } from './core/sessionController';
import { GenerationService } from './llm/generationService';
import { Logger } from './logger';
import { ExplainCodeLensProvider } from './render/codeLens';
import { Renderer } from './render/renderer';
import { REPORT_SCHEME, ReportContentProvider } from './render/report';
import { StatusBar } from './render/statusBar';
import { createTestApi, type ExplainCodeTestApi } from './testApi';

export function activate(context: vscode.ExtensionContext): ExplainCodeTestApi {
  const logger = new Logger();
  const cacheStore = new CacheStore(context, logger);
  const indexManager = new WorkspaceIndexManager(logger);
  const harness = new ContextHarness(indexManager, logger);
  const generation = new GenerationService(context, harness, cacheStore, logger);
  const renderer = new Renderer();
  const session = new SessionController(cacheStore, renderer, logger);
  const reportProvider = new ReportContentProvider();
  const codeLensProvider = new ExplainCodeLensProvider(session);
  const statusBar = new StatusBar(session);

  context.subscriptions.push(
    logger,
    renderer,
    session,
    statusBar,
    codeLensProvider,
    vscode.workspace.registerTextDocumentContentProvider(REPORT_SCHEME, reportProvider)
  );

  let lensRegistration: vscode.Disposable | undefined;
  const registerLenses = () => {
    lensRegistration?.dispose();
    const languageIds = readConfig().languageIds;
    const selector =
      languageIds.length > 0
        ? languageIds.map((language) => ({ language, scheme: 'file' as const }))
        : { scheme: 'file' as const };
    lensRegistration = vscode.languages.registerCodeLensProvider(selector, codeLensProvider);
    context.subscriptions.push(lensRegistration);
  };
  registerLenses();

  registerCommands(context, {
    context,
    session,
    generation,
    cacheStore,
    logger,
    reportProvider
  });

  const updateActiveContext = () => {
    const document = vscode.window.activeTextEditor?.document;
    const supported = document ? isSupportedDocument(document) : false;
    void vscode.commands.executeCommand('setContext', 'explaincode.supportsCurrentFile', supported);
  };

  const refreshUi = () => {
    codeLensProvider.refresh();
    updateActiveContext();
    statusBar.update().catch((error) => logger.error('更新状态栏失败', error));
  };

  context.subscriptions.push(session.onDidChange(refreshUi));

  const debounceTimers = new Map<string, NodeJS.Timeout>();
  const scheduleStalenessRefresh = (document: vscode.TextDocument) => {
    const key = document.uri.toString();
    const existing = debounceTimers.get(key);
    if (existing) {
      clearTimeout(existing);
    }
    const timer = setTimeout(() => {
      debounceTimers.delete(key);
      session.refreshStaleness(document).catch((error) => logger.error('刷新过期状态失败', error));
    }, 300);
    debounceTimers.set(key, timer);
  };

  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument((event) => {
      scheduleStalenessRefresh(event.document);
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      indexManager.invalidate(document.uri);
      scheduleStalenessRefresh(document);
    }),
    vscode.window.onDidChangeActiveTextEditor(() => {
      updateActiveContext();
      session.refreshVisible();
      statusBar.update().catch((error) => logger.error('更新状态栏失败', error));
    }),
    vscode.window.onDidChangeVisibleTextEditors(() => {
      session.refreshVisible();
      statusBar.update().catch((error) => logger.error('更新状态栏失败', error));
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('explaincode')) {
        return;
      }
      indexManager.clear();
      registerLenses();
      session.refreshAllLoaded();
      refreshUi();
    })
  );

  const watcher = vscode.workspace.createFileSystemWatcher(SUPPORTED_SOURCE_GLOB);
  context.subscriptions.push(
    watcher,
    watcher.onDidChange((uri) => indexManager.invalidate(uri)),
    watcher.onDidCreate((uri) => indexManager.invalidate(uri)),
    watcher.onDidDelete((uri) => indexManager.invalidate(uri))
  );

  updateActiveContext();
  statusBar.update().catch((error) => logger.error('更新状态栏失败', error));

  const testApi = createTestApi(session, generation, cacheStore);
  logger.info('ExplainCode 已激活。');

  context.subscriptions.push({
    dispose: () => {
      for (const timer of debounceTimers.values()) {
        clearTimeout(timer);
      }
      debounceTimers.clear();
      indexManager.clear();
    }
  });

  return testApi;
}

export function deactivate(): void {
  // Disposables are registered in the extension context.
}

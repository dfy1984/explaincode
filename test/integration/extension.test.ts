import { strict as assert } from 'node:assert';
import * as http from 'node:http';
import * as vscode from 'vscode';
import { z } from 'zod';
import { OpenAiCompatibleProvider } from '../../src/llm/openaiCompatible';
import type { ExplainCodeTestApi } from '../../src/testApi';
import type { LlmProvider, LlmRequest, LlmResult } from '../../src/llm/provider';

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        resolve(address.port);
      } else {
        reject(new Error('无法获取测试端口'));
      }
    });
  });
}

interface MockPayload {
  fileOverview: string;
  roleInProject: string;
  dependencies: Array<{ path: string; summary: string; usedFor: string }>;
  usages: Array<{ path: string; symbols: string[]; note: string }>;
  methods: Array<{ name: string; startLine: number; endLine: number; explanation: string }>;
  lineAnnotations: Array<{ line: number; explanation: string }>;
  variables: Array<{ name: string; line: number; role: string }>;
}

function mockPayload(targetPath: string | undefined): MockPayload {
  if (targetPath?.startsWith('py/')) {
    return {
      fileOverview: 'Python 入口文件。',
      roleInProject: '演示 Python 依赖解析。',
      dependencies: [{ path: 'py/app/service.py', summary: '问候服务', usedFor: 'run 调用 greet' }],
      usages: [],
      methods: [{ name: 'run', startLine: 4, endLine: 6, explanation: '执行问候流程' }],
      lineAnnotations: [{ line: 5, explanation: '生成问候消息' }],
      variables: [{ name: 'message', line: 5, role: '保存问候结果' }]
    };
  }
  if (targetPath?.startsWith('java/')) {
    return {
      fileOverview: 'Java 入口文件。',
      roleInProject: '演示 Java 同包依赖解析。',
      dependencies: [
        {
          path: 'java/src/main/java/com/example/Service.java',
          summary: '问候服务',
          usedFor: 'run 调用 service.greet'
        }
      ],
      usages: [],
      methods: [{ name: 'run', startLine: 6, endLine: 8, explanation: '执行问候流程' }],
      lineAnnotations: [{ line: 7, explanation: '调用服务' }],
      variables: [{ name: 'service', line: 4, role: '保存服务实例' }]
    };
  }
  return {
    fileOverview: '这是测试文件的概览。',
    roleInProject: '它是 fixture 工程的入口。',
    dependencies: [{ path: 'ts/src/util.ts', summary: '问候工具', usedFor: 'run 调用 greet' }],
    usages: [{ path: 'ts/src/index.ts', symbols: ['run'], note: '入口调用 run' }],
    methods: [{ name: 'run', startLine: 3, endLine: 6, explanation: '执行问候流程' }],
    lineAnnotations: [{ line: 4, explanation: '生成问候消息' }],
    variables: [{ name: 'message', line: 4, role: '保存问候结果' }]
  };
}

class MockProvider implements LlmProvider {
  readonly id = 'mock';
  calls = 0;
  readonly prompts: string[] = [];

  describe(): string {
    return 'mock-model';
  }

  async generate<T>(request: LlmRequest<T>, _token: vscode.CancellationToken): Promise<LlmResult<T>> {
    this.calls += 1;
    this.prompts.push(request.prompt);
    const targetPath = /<target_file path="([^"]+)"/.exec(request.prompt)?.[1];
    const payload = mockPayload(targetPath);
    let data: unknown;
    if (request.schemaName === 'explaincode_overview') {
      data = {
        fileOverview: payload.fileOverview,
        roleInProject: payload.roleInProject,
        dependencies: payload.dependencies,
        usages: payload.usages
      };
    } else if (request.schemaName === 'explaincode_annotations') {
      data = {
        methods: payload.methods,
        lineAnnotations: payload.lineAnnotations,
        variables: payload.variables
      };
    } else {
      data = payload;
    }
    return { data: data as T, provider: this.id, model: 'mock-model' };
  }
}

describe('ExplainCode extension', () => {
  let api: ExplainCodeTestApi;
  let folder: vscode.WorkspaceFolder;
  let mock: MockProvider;

  before(async () => {
    const extension = vscode.extensions.getExtension('explaincode.explaincode');
    assert.ok(extension, 'extension should be installed in the test host');
    api = (await extension.activate()) as ExplainCodeTestApi;
    assert.ok(vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0);
    folder = vscode.workspace.workspaceFolders[0];
  });

  beforeEach(async () => {
    mock = new MockProvider();
    api.setProviderOverride(mock);
    api.setSkipPrivacy(true);
    await api.reset();
  });

  afterEach(async () => {
    api.setProviderOverride(undefined);
    await api.reset();
  });

  it('generates, caches, reloads from disk, detects edits and regenerates', async () => {
    const uri = vscode.Uri.joinPath(folder.uri, 'ts', 'src', 'main.ts');
    const document = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(document);
    const uriString = uri.toString();
    const originalText = document.getText();
    const diskBefore = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');

    await vscode.commands.executeCommand('explaincode.showOrGenerate', uriString);

    let state = api.getState(uriString);
    assert.ok(state, 'state should exist after generation');
    assert.equal(state.hasCache, true);
    assert.equal(state.shown, true);
    assert.equal(state.stale, false);
    assert.equal(state.annotationCount, 3);
    assert.equal(mock.calls, 1);

    const cacheUri = vscode.Uri.file(api.getCacheFileUri(uriString));
    const cacheStat = await vscode.workspace.fs.stat(cacheUri);
    assert.equal(cacheStat.type, vscode.FileType.File);
    const cached = await api.readCache(uriString);
    assert.ok(cached, 'cache file should parse');
    assert.ok(
      cached.dependencies.some((dependency) => dependency.relPath === 'ts/src/util.ts'),
      'TS dependency content should be collected'
    );
    assert.ok(
      cached.usages.some((usage) => usage.relPath === 'ts/src/index.ts'),
      'reverse dependency should be discovered from the workspace index'
    );
    assert.ok(
      mock.prompts.some((prompt) => prompt.includes('<dependency path="ts/src/util.ts"')),
      'the dependency file content should be part of the LLM prompt'
    );

    const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>(
      'vscode.executeCodeLensProvider',
      uri
    );
    const lensTitles = (lenses ?? []).map((lens) => lens.command?.title ?? '');
    assert.ok(
      lensTitles.some((title) => title.includes('重新生成解释')),
      'ExplainCode CodeLens should be registered for supported files'
    );

    const diskAfter = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
    assert.equal(diskAfter, diskBefore, 'extension must not modify workspace files');

    // Drop in-memory state: the next click must load from disk without calling the LLM.
    api.dropState(uriString);
    await vscode.commands.executeCommand('explaincode.showOrGenerate', uriString);
    state = api.getState(uriString);
    assert.equal(state?.shown, true);
    assert.equal(state?.hasCache, true);
    assert.equal(mock.calls, 1, 'cache load should not call the LLM');

    // Hide and show from cache.
    await vscode.commands.executeCommand('explaincode.toggle', uriString);
    assert.equal(api.getState(uriString)?.shown, false);
    await vscode.commands.executeCommand('explaincode.toggle', uriString);
    assert.equal(api.getState(uriString)?.shown, true);
    assert.equal(mock.calls, 1);

    // Edit the document (unsaved) and wait for the debounced staleness refresh.
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), '// edited\n'));
    await delay(700);
    state = api.getState(uriString);
    assert.equal(state?.hasCache, true, 'stale explanations remain available');
    assert.equal(state?.shown, true, 'stale explanations remain visible');
    assert.equal(state?.stale, true, 'edit should mark the explanation stale');

    // Regenerate while stale.
    await vscode.commands.executeCommand('explaincode.regenerate', uriString);
    state = api.getState(uriString);
    assert.equal(mock.calls, 2);
    assert.equal(state?.stale, false, 'regeneration should store a cache for the current content');
    assert.equal(state?.shown, true);

    // Restore the fixture so tests do not mutate the repository.
    await editor.edit((builder) => {
      const end = document.positionAt(document.getText().length);
      builder.replace(new vscode.Range(new vscode.Position(0, 0), end), originalText);
    });
    await document.save();
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  });

  it('resolves Python and Java dependencies from the workspace index', async () => {
    const cases = [
      { path: ['py', 'app', 'main.py'], dependency: 'py/app/service.py' },
      {
        path: ['java', 'src', 'main', 'java', 'com', 'example', 'App.java'],
        dependency: 'java/src/main/java/com/example/Service.java'
      }
    ];

    for (const item of cases) {
      mock = new MockProvider();
      api.setProviderOverride(mock);
      await api.reset();

      const uri = vscode.Uri.joinPath(folder.uri, ...item.path);
      const document = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(document);
      await vscode.commands.executeCommand('explaincode.showOrGenerate', uri.toString());

      const cached = await api.readCache(uri.toString());
      assert.ok(cached, `cache should exist for ${item.path.join('/')}`);
      assert.ok(
        cached.dependencies.some((dependency) => dependency.relPath === item.dependency),
        `dependency ${item.dependency} should be resolved for ${item.path.join('/')}`
      );
      assert.ok(
        mock.prompts.some((prompt) => prompt.includes(`<dependency path="${item.dependency}"`)),
        `dependency content should be included in the prompt for ${item.path.join('/')}`
      );
      assert.equal(mock.calls, 1);
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    }
  });

  it('calls an OpenAI-compatible endpoint through the AI SDK', async () => {
    let requestBody = '';
    const server = http.createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        requestBody = body;
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            id: 'chatcmpl-test',
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model: 'mock-model',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: JSON.stringify({ answer: 'ok' })
                },
                finish_reason: 'stop'
              }
            ],
            usage: {
              prompt_tokens: 12,
              completion_tokens: 5,
              total_tokens: 17
            }
          })
        );
      });
    });

    const port = await listen(server);
    try {
      const provider = new OpenAiCompatibleProvider({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        model: 'mock-model',
        temperature: 0,
        maxOutputTokens: 256
      });
      const cancellation = new vscode.CancellationTokenSource();
      const result = await provider.generate(
        {
          system: '只输出 JSON',
          prompt: '返回 {"answer":"ok"}',
          schema: z.object({ answer: z.string() }),
          schemaName: 'test_output'
        },
        cancellation.token
      );
      cancellation.dispose();
      assert.equal(result.data.answer, 'ok');
      assert.equal(result.model, 'mock-model');
      assert.match(requestBody, /mock-model/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

import * as vscode from 'vscode';
import type { z } from 'zod';
import type { LlmProvider, LlmRequest, LlmResult, LlmUsage } from './provider';
import { LlmError } from './provider';
import { parseJsonFromText, toJsonSchema } from './schema';

interface ProviderSettings {
  baseUrl: string;
  model: string;
  apiKey?: string;
  temperature: number;
  maxOutputTokens: number;
}

interface AiSdk {
  createOpenAICompatible: any;
  generateText: any;
  Output: any;
}

let sdkPromise: Promise<AiSdk> | undefined;

async function loadAiSdk(): Promise<AiSdk> {
  if (!sdkPromise) {
    sdkPromise = (async () => {
      const [provider, ai] = await Promise.all([import('@ai-sdk/openai-compatible'), import('ai')]);
      return {
        createOpenAICompatible: provider.createOpenAICompatible,
        generateText: ai.generateText,
        Output: ai.Output
      };
    })();
  }
  return sdkPromise;
}

function isCancellation(error: unknown): boolean {
  if (error instanceof vscode.CancellationError) {
    return true;
  }
  const name = error instanceof Error ? error.name : '';
  return name === 'AbortError' || name === 'CancellationError';
}

function isFatalProviderError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /(401|403|unauthorized|invalid api key|incorrect api key|authentication|model not found|404)/i.test(message);
}

function formatUsage(usage: { inputTokens?: number; outputTokens?: number } | undefined): LlmUsage | undefined {
  if (!usage) {
    return undefined;
  }
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens
  };
}

function schemaHint(schema: z.ZodType<unknown>): string {
  try {
    return JSON.stringify(toJsonSchema(schema));
  } catch {
    return '请遵循系统提示中要求的字段结构。';
  }
}

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly id = 'openai-compatible';
  private client: ReturnType<AiSdk['createOpenAICompatible']> | undefined;

  constructor(private readonly settings: ProviderSettings) {}

  describe(): string {
    return `${this.settings.model} @ ${this.settings.baseUrl}`;
  }

  private async getModel(sdk: AiSdk) {
    if (!this.client) {
      this.client = sdk.createOpenAICompatible({
        name: 'explaincode',
        baseURL: this.settings.baseUrl,
        apiKey: this.settings.apiKey || undefined,
        supportsStructuredOutputs: false
      });
    }
    return this.client.chatModel(this.settings.model);
  }

  async generate<T>(request: LlmRequest<T>, token: vscode.CancellationToken): Promise<LlmResult<T>> {
    if (token.isCancellationRequested) {
      throw new vscode.CancellationError();
    }
    const sdk = await loadAiSdk();
    const model = await this.getModel(sdk);
    const controller = new AbortController();
    const subscription = token.onCancellationRequested(() => controller.abort());
    let usage: LlmUsage | undefined;

    try {
      try {
        const result = await sdk.generateText({
          model,
          system: request.system,
          prompt: request.prompt,
          output: sdk.Output.object({
            schema: request.schema,
            name: request.schemaName
          }),
          temperature: this.settings.temperature,
          maxOutputTokens: this.settings.maxOutputTokens,
          maxRetries: 2,
          abortSignal: controller.signal
        });
        if (result.output === undefined) {
          throw new Error('模型没有返回结构化输出');
        }
        usage = formatUsage(result.usage);
        const data = request.schema.parse(result.output);
        return {
          data,
          provider: this.id,
          model: this.settings.model,
          usage
        };
      } catch (error) {
        if (isCancellation(error) || token.isCancellationRequested) {
          throw new vscode.CancellationError();
        }
        if (isFatalProviderError(error)) {
          throw error;
        }
      }

      const jsonPrompt = `${request.prompt}\n\n<output_schema>\n${schemaHint(request.schema)}\n</output_schema>\n只输出符合该结构的 JSON 对象，不要输出 Markdown 代码围栏或额外文字。`;
      const textResult = await sdk.generateText({
        model,
        system: request.system,
        prompt: jsonPrompt,
        temperature: this.settings.temperature,
        maxOutputTokens: this.settings.maxOutputTokens,
        maxRetries: 1,
        abortSignal: controller.signal
      });
      usage = formatUsage(textResult.usage);
      try {
        const parsed = request.schema.parse(parseJsonFromText(textResult.text));
        return {
          data: parsed,
          provider: this.id,
          model: this.settings.model,
          usage
        };
      } catch (error) {
        if (isCancellation(error) || token.isCancellationRequested) {
          throw new vscode.CancellationError();
        }
        const message = error instanceof Error ? error.message : String(error);
        const repairPrompt = `${jsonPrompt}\n\n上一次输出未通过 JSON 校验：${message}\n请重新输出完整 JSON 对象。`;
        const repairResult = await sdk.generateText({
          model,
          system: request.system,
          prompt: repairPrompt,
          temperature: this.settings.temperature,
          maxOutputTokens: this.settings.maxOutputTokens,
          maxRetries: 0,
          abortSignal: controller.signal
        });
        const repairUsage = formatUsage(repairResult.usage);
        usage = {
          inputTokens: (usage?.inputTokens ?? 0) + (repairUsage?.inputTokens ?? 0),
          outputTokens: (usage?.outputTokens ?? 0) + (repairUsage?.outputTokens ?? 0)
        };
        try {
          const parsed = request.schema.parse(parseJsonFromText(repairResult.text));
          return {
            data: parsed,
            provider: this.id,
            model: this.settings.model,
            usage
          };
        } catch (repairError) {
          throw new LlmError(
            'LLM 返回内容无法通过 JSON 校验，请检查模型是否支持 JSON 输出或更换模型。',
            repairError
          );
        }
      }
    } catch (error) {
      if (isCancellation(error) || token.isCancellationRequested) {
        throw new vscode.CancellationError();
      }
      if (error instanceof LlmError) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new LlmError(`调用 LLM 失败：${message}`, error);
    } finally {
      subscription.dispose();
    }
  }
}

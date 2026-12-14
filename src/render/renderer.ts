import * as vscode from 'vscode';
import { languageLabel } from '../config';
import type {
  CachedAnnotation,
  CachedExplanation,
  DisplayPosition,
  ExplainCodeConfig,
  StaleItem,
  StalenessReport
} from '../types';
import { buildAnnotationHover, buildDependencyHover, buildHeaderHover } from './hover';

interface GroupedAfter {
  texts: string[];
  hovers: vscode.MarkdownString[];
  stale: boolean;
}

interface GroupedAbove {
  texts: string[];
  hovers: vscode.MarkdownString[];
  stale: boolean;
}

const ALLOWED_COMMANDS = ['explaincode.regenerate', 'explaincode.showReport'];

function compact(value: string, max: number): string {
  const singleLine = value.replace(/\s+/g, ' ').trim();
  return singleLine.length > max ? `${singleLine.slice(0, Math.max(1, max - 1))}…` : singleLine;
}

function combineHovers(hovers: readonly vscode.MarkdownString[]): vscode.MarkdownString {
  const combined = new vscode.MarkdownString();
  combined.isTrusted = { enabledCommands: ALLOWED_COMMANDS };
  combined.supportThemeIcons = true;
  combined.appendMarkdown(hovers.map((hover) => hover.value).join('\n\n---\n\n'));
  return combined;
}

function indentOf(line: string): string {
  const match = /^[ \t]*/.exec(line);
  return match ? match[0] : '';
}

function positionFor(config: ExplainCodeConfig, annotation: CachedAnnotation): DisplayPosition {
  if (annotation.kind === 'method') {
    return config.display.methods;
  }
  if (annotation.kind === 'variable') {
    return config.display.variables;
  }
  return config.display.lines;
}

function labelFor(annotation: CachedAnnotation): string {
  if (annotation.kind === 'method') {
    return annotation.name ? `${annotation.name}：` : '方法：';
  }
  if (annotation.kind === 'variable') {
    return annotation.name ? `变量 ${annotation.name}：` : '变量：';
  }
  return '';
}

export class Renderer {
  private readonly headerNormal: vscode.TextEditorDecorationType;
  private readonly headerWarning: vscode.TextEditorDecorationType;
  private readonly aboveNormal: vscode.TextEditorDecorationType;
  private readonly aboveWarning: vscode.TextEditorDecorationType;
  private readonly afterNormal: vscode.TextEditorDecorationType;
  private readonly afterHint: vscode.TextEditorDecorationType;
  private readonly afterWarning: vscode.TextEditorDecorationType;

  constructor() {
    this.headerNormal = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
      before: {
        fontStyle: 'italic',
        color: new vscode.ThemeColor('editorInfo.foreground')
      }
    });
    this.headerWarning = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
      before: {
        fontStyle: 'italic',
        color: new vscode.ThemeColor('editorWarning.foreground')
      }
    });
    this.aboveNormal = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
      before: {
        fontStyle: 'italic',
        color: new vscode.ThemeColor('editorInfo.foreground')
      }
    });
    this.aboveWarning = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
      before: {
        fontStyle: 'italic',
        color: new vscode.ThemeColor('editorWarning.foreground')
      }
    });
    this.afterNormal = vscode.window.createTextEditorDecorationType({
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
      after: {
        fontStyle: 'italic',
        color: new vscode.ThemeColor('editorInfo.foreground'),
        margin: '0 0 0 1em'
      }
    });
    this.afterHint = vscode.window.createTextEditorDecorationType({
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
      after: {
        fontStyle: 'italic',
        color: new vscode.ThemeColor('descriptionForeground'),
        margin: '0 0 0 1em'
      }
    });
    this.afterWarning = vscode.window.createTextEditorDecorationType({
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
      after: {
        fontStyle: 'italic',
        color: new vscode.ThemeColor('editorWarning.foreground'),
        margin: '0 0 0 1em'
      }
    });
  }

  render(
    document: vscode.TextDocument,
    cached: CachedExplanation,
    staleness: StalenessReport,
    shown: boolean,
    config: ExplainCodeConfig
  ): void {
    if (!shown) {
      this.clearForDocument(document);
      return;
    }

    const editors = vscode.window.visibleTextEditors.filter(
      (editor) => editor.document.uri.toString() === document.uri.toString()
    );
    if (editors.length === 0) {
      return;
    }

    const lineCount = document.lineCount;
    const clamp = (line: number): number => Math.min(Math.max(Math.trunc(line), 1), Math.max(lineCount, 1));
    const staleById = new Map(staleness.items.map((item) => [item.id, item]));
    const afterGroups = new Map<number, GroupedAfter>();
    const aboveGroups = new Map<number, GroupedAbove>();
    const dependencyGroups = new Map<number, GroupedAfter>();

    const addAfter = (line: number, text: string, hover: vscode.MarkdownString, stale: boolean) => {
      const targetLine = clamp(line);
      let group = afterGroups.get(targetLine);
      if (!group) {
        group = { texts: [], hovers: [], stale: false };
        afterGroups.set(targetLine, group);
      }
      group.texts.push(text);
      group.hovers.push(hover);
      group.stale = group.stale || stale;
    };

    const addAbove = (line: number, text: string, hover: vscode.MarkdownString, stale: boolean) => {
      const targetLine = clamp(line);
      let group = aboveGroups.get(targetLine);
      if (!group) {
        group = { texts: [], hovers: [], stale: false };
        aboveGroups.set(targetLine, group);
      }
      group.texts.push(text);
      group.hovers.push(hover);
      group.stale = group.stale || stale;
    };

    for (const annotation of cached.annotations) {
      const staleItem: StaleItem | undefined = staleById.get(annotation.id);
      const start = clamp(staleItem?.startLine ?? annotation.startLine);
      const end = clamp(staleItem?.endLine ?? annotation.endLine);
      const position = positionFor(config, annotation);
      const stale = staleItem?.stale ?? false;
      const hover = buildAnnotationHover(annotation, staleItem, cached);
      const label = labelFor(annotation);
      const text = compact(`${stale ? '⚠ ' : ''}${label}${annotation.text}`, config.display.maxInlineChars);

      if (position === 'hover-only') {
        addAfter(end, stale ? ' ⚠' : ' 💡', hover, stale);
        continue;
      }
      if (position === 'above') {
        const lineIndex = Math.max(0, start - 1);
        const indent = indentOf(document.lineAt(lineIndex).text);
        addAbove(start, `${indent}💡 ${text}`, hover, stale);
      } else {
        addAfter(end, `← ${text}`, hover, stale);
      }
    }

    if (config.display.showDependencySummaries) {
      const dependencies = new Map(cached.dependencies.map((dependency) => [dependency.relPath, dependency]));
      for (const targetImport of cached.targetImports) {
        const dependency = dependencies.get(targetImport.relPath);
        if (!dependency) {
          continue;
        }
        const line = clamp(targetImport.line);
        const fileName = dependency.relPath.split('/').pop() ?? dependency.relPath;
        const text = compact(`← 依赖 ${fileName}：${dependency.summary}`, config.display.maxInlineChars);
        const group = dependencyGroups.get(line) ?? { texts: [], hovers: [], stale: false };
        group.texts.push(text);
        group.hovers.push(buildDependencyHover(dependency));
        dependencyGroups.set(line, group);
      }
    }

    const headerText = this.headerText(cached, staleness);
    const headerHover = buildHeaderHover(cached, staleness);
    const headerRange = document.lineAt(0).range;
    const headerOptions: vscode.DecorationOptions[] = [
      {
        range: headerRange,
        renderOptions: {
          before: {
            contentText: headerText
          }
        },
        hoverMessage: headerHover
      }
    ];

    const aboveNormalOptions: vscode.DecorationOptions[] = [];
    const aboveWarningOptions: vscode.DecorationOptions[] = [];
    for (const [line, group] of aboveGroups) {
      const options: vscode.DecorationOptions = {
        range: document.lineAt(line - 1).range,
        renderOptions: {
          before: {
            contentText: group.texts.join('\n')
          }
        },
        hoverMessage: combineHovers(group.hovers)
      };
      (group.stale ? aboveWarningOptions : aboveNormalOptions).push(options);
    }

    const afterNormalOptions: vscode.DecorationOptions[] = [];
    const afterWarningOptions: vscode.DecorationOptions[] = [];
    for (const [line, group] of afterGroups) {
      const lineText = document.lineAt(line - 1).text;
      const position = new vscode.Position(line - 1, lineText.length);
      const text = compact(group.texts.join('；'), config.display.maxInlineChars);
      const options: vscode.DecorationOptions = {
        range: new vscode.Range(position, position),
        renderOptions: {
          after: {
            contentText: text
          }
        },
        hoverMessage: combineHovers(group.hovers)
      };
      (group.stale ? afterWarningOptions : afterNormalOptions).push(options);
    }

    const dependencyOptions: vscode.DecorationOptions[] = [];
    for (const [line, group] of dependencyGroups) {
      const lineText = document.lineAt(line - 1).text;
      const position = new vscode.Position(line - 1, lineText.length);
      dependencyOptions.push({
        range: new vscode.Range(position, position),
        renderOptions: {
          after: {
            contentText: compact(group.texts.join('；'), config.display.maxInlineChars)
          }
        },
        hoverMessage: combineHovers(group.hovers)
      });
    }

    for (const editor of editors) {
      editor.setDecorations(this.headerNormal, staleness.anyStale ? [] : headerOptions);
      editor.setDecorations(this.headerWarning, staleness.anyStale ? headerOptions : []);
      editor.setDecorations(this.aboveNormal, aboveNormalOptions);
      editor.setDecorations(this.aboveWarning, aboveWarningOptions);
      editor.setDecorations(this.afterNormal, afterNormalOptions);
      editor.setDecorations(this.afterWarning, afterWarningOptions);
      editor.setDecorations(this.afterHint, dependencyOptions);
    }
  }

  private headerText(cached: CachedExplanation, staleness: StalenessReport): string {
    const lines: string[] = [];
    if (staleness.fileChanged || staleness.lostCount > 0) {
      lines.push(
        `⚠ 代码已变动，以下解释可能已过时${staleness.lostCount > 0 ? `（${staleness.lostCount} 处注解可能失效）` : ''}。请点击上方 CodeLens 重新生成。`
      );
    }
    lines.push(
      `📘 ExplainCode · ${languageLabel(cached.language)} · ${new Date(cached.generatedAt).toLocaleString()} · ${cached.model}`
    );
    lines.push(`目的：${compact(cached.overview, 300)}`);
    lines.push(`工程作用：${compact(cached.roleInProject, 200)}`);
    if (cached.usages.length > 0) {
      const preview = cached.usages
        .slice(0, 3)
        .map((usage) => usage.relPath.split('/').pop() ?? usage.relPath)
        .join('、');
      lines.push(`被 ${cached.usages.length} 个文件使用：${preview}${cached.usages.length > 3 ? ' 等' : ''}`);
    }
    return lines.join('\n');
  }

  clearForDocument(document: vscode.TextDocument): void {
    const editors = vscode.window.visibleTextEditors.filter(
      (editor) => editor.document.uri.toString() === document.uri.toString()
    );
    for (const editor of editors) {
      this.clearEditor(editor);
    }
  }

  clearEditor(editor: vscode.TextEditor): void {
    editor.setDecorations(this.headerNormal, []);
    editor.setDecorations(this.headerWarning, []);
    editor.setDecorations(this.aboveNormal, []);
    editor.setDecorations(this.aboveWarning, []);
    editor.setDecorations(this.afterNormal, []);
    editor.setDecorations(this.afterWarning, []);
    editor.setDecorations(this.afterHint, []);
  }

  clearAll(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      this.clearEditor(editor);
    }
  }

  dispose(): void {
    this.headerNormal.dispose();
    this.headerWarning.dispose();
    this.aboveNormal.dispose();
    this.aboveWarning.dispose();
    this.afterNormal.dispose();
    this.afterWarning.dispose();
    this.afterHint.dispose();
  }
}

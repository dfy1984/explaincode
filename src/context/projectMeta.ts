import * as vscode from 'vscode';
import type { ProjectManifest, ProjectMeta } from '../types';

const MANIFESTS = [
  'package.json',
  'tsconfig.json',
  'pyproject.toml',
  'setup.cfg',
  'requirements.txt',
  'Pipfile',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'settings.gradle.kts',
  'go.mod',
  'Cargo.toml',
  'README.md',
  'README',
  'readme.md'
];

async function fileExists(uri: vscode.Uri): Promise<boolean> {
  try {
    const stat = await vscode.workspace.fs.stat(uri);
    return stat.type === vscode.FileType.File;
  } catch {
    return false;
  }
}

async function readExcerpt(uri: vscode.Uri, maxBytes = 4000): Promise<string | undefined> {
  try {
    const stat = await vscode.workspace.fs.stat(uri);
    if (stat.type !== vscode.FileType.File || stat.size > maxBytes * 4) {
      return undefined;
    }
    const bytes = await vscode.workspace.fs.readFile(uri);
    return Buffer.from(bytes).toString('utf8').slice(0, maxBytes);
  } catch {
    return undefined;
  }
}

function parentUri(uri: vscode.Uri): vscode.Uri | undefined {
  const parent = vscode.Uri.joinPath(uri, '..');
  return parent.path === uri.path ? undefined : parent;
}

async function findNearest(documentUri: vscode.Uri, folder: vscode.WorkspaceFolder, names: readonly string[]): Promise<vscode.Uri | undefined> {
  let current = vscode.Uri.joinPath(documentUri, '..');
  const rootPath = folder.uri.path.replace(/\/$/, '');
  while (current.path.startsWith(rootPath)) {
    for (const name of names) {
      const candidate = vscode.Uri.joinPath(current, name);
      if (await fileExists(candidate)) {
        return candidate;
      }
    }
    if (current.path === rootPath) {
      break;
    }
    const parent = parentUri(current);
    if (!parent) {
      break;
    }
    current = parent;
  }
  return undefined;
}

function entryHintsFromPackageJson(text: string): string[] {
  try {
    const parsed = JSON.parse(text) as {
      main?: string;
      bin?: string | Record<string, string>;
      scripts?: Record<string, string>;
      workspaces?: unknown;
    };
    const hints: string[] = [];
    if (typeof parsed.main === 'string') {
      hints.push(`main: ${parsed.main}`);
    }
    if (typeof parsed.bin === 'string') {
      hints.push(`bin: ${parsed.bin}`);
    } else if (parsed.bin && typeof parsed.bin === 'object') {
      hints.push(`bin: ${Object.keys(parsed.bin).join(', ')}`);
    }
    if (parsed.scripts && typeof parsed.scripts === 'object') {
      const keys = Object.keys(parsed.scripts).slice(0, 8);
      if (keys.length > 0) {
        hints.push(`scripts: ${keys.join(', ')}`);
      }
    }
    if (parsed.workspaces) {
      hints.push('monorepo workspaces');
    }
    return hints;
  } catch {
    return [];
  }
}

function entryHintsFromPom(text: string): string[] {
  const artifact = /<artifactId>([^<]+)<\/artifactId>/.exec(text)?.[1];
  const packaging = /<packaging>([^<]+)<\/packaging>/.exec(text)?.[1];
  const hints: string[] = [];
  if (artifact) {
    hints.push(`artifactId: ${artifact}`);
  }
  if (packaging) {
    hints.push(`packaging: ${packaging}`);
  }
  return hints;
}

export async function collectProjectMeta(document: vscode.TextDocument): Promise<ProjectMeta> {
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  if (!folder) {
    return { type: 'Unknown', manifests: [], entryHints: [] };
  }

  const manifests: ProjectManifest[] = [];
  const entryHints: string[] = [];
  const types = new Set<string>();

  const nearest = await findNearest(document.uri, folder, MANIFESTS);
  if (nearest) {
    const excerpt = await readExcerpt(nearest);
    if (excerpt) {
      manifests.push({ path: vscode.workspace.asRelativePath(nearest, false), excerpt });
      const base = nearest.path.split('/').pop() ?? '';
      if (base === 'package.json' || base === 'tsconfig.json') {
        types.add('TypeScript/JavaScript');
      } else if (base === 'pyproject.toml' || base === 'setup.cfg' || base === 'requirements.txt' || base === 'Pipfile') {
        types.add('Python');
      } else if (base.startsWith('pom.xml') || base.includes('gradle')) {
        types.add('Java');
      } else if (base === 'go.mod') {
        types.add('Go');
      } else if (base === 'Cargo.toml') {
        types.add('Rust');
      }
      if (base === 'package.json') {
        entryHints.push(...entryHintsFromPackageJson(excerpt));
      } else if (base === 'pom.xml') {
        entryHints.push(...entryHintsFromPom(excerpt));
      }
    }
  }

  if (types.size === 0) {
    const extension = document.uri.path.split('.').pop()?.toLowerCase();
    if (extension === 'ts' || extension === 'tsx' || extension === 'js' || extension === 'jsx') {
      types.add('TypeScript/JavaScript');
    } else if (extension === 'py') {
      types.add('Python');
    } else if (extension === 'java') {
      types.add('Java');
    }
  }

  let readmeExcerpt: string | undefined;
  for (const name of ['README.md', 'README', 'readme.md']) {
    const readme = vscode.Uri.joinPath(folder.uri, name);
    readmeExcerpt = await readExcerpt(readme, 1800);
    if (readmeExcerpt) {
      break;
    }
  }

  return {
    type: types.size > 0 ? [...types].join(' / ') : 'Unknown',
    manifests,
    readmeExcerpt,
    entryHints
  };
}

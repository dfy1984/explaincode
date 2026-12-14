import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const allowedWriter = path.normalize('src/cache/cacheStore.ts');

const forbidden = [
  {
    label: 'workspace.applyEdit',
    pattern: /workspace\s*\.\s*applyEdit\b/
  },
  {
    label: 'TextDocument.save',
    pattern: /\b(?:document|doc|editor\.document)\s*\.\s*save\s*\(/
  },
  {
    label: 'workspace.fs write',
    pattern: /workspace\s*\.\s*fs\s*\.\s*(?:writeFile|delete|rename|createDirectory)\s*\(/
  },
  {
    label: 'node fs write',
    pattern: /(?:node:fs|from\s+['"]fs['"])/
  }
];

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walk(full)));
    } else if (entry.isFile() && full.endsWith('.ts')) {
      files.push(full);
    }
  }
  return files;
}

const files = await walk(path.resolve('src'));
const violations = [];

for (const file of files) {
  const relative = path.normalize(path.relative(process.cwd(), file));
  if (relative === allowedWriter) {
    continue;
  }
  const text = await readFile(file, 'utf8');
  const lines = text.split(/\r?\n/);
  for (const rule of forbidden) {
    lines.forEach((line, index) => {
      if (rule.pattern.test(line)) {
        violations.push(`${relative}:${index + 1}  ${rule.label}  -> ${line.trim()}`);
      }
    });
  }
}

if (violations.length > 0) {
  console.error('ExplainCode read-only guard failed. Only src/cache/cacheStore.ts may write files.\n');
  for (const violation of violations) {
    console.error(`  ${violation}`);
  }
  process.exitCode = 1;
} else {
  console.log(`Read-only guard passed (${files.length} files checked).`);
}

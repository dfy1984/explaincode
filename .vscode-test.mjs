import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
  files: 'out/test/integration/**/*.test.js',
  workspaceFolder: 'test/fixtures/workspace',
  extensionDevelopmentPath: '.',
  version: 'stable',
  mocha: {
    ui: 'bdd',
    timeout: 60000
  },
  launchArgs: [
    '--disable-workspace-trust',
    '--skip-welcome',
    '--skip-release-notes'
  ]
});

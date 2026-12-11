import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const windowsCandidates = [
 process.env.PROGRAMFILES && resolve(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
 process.env['PROGRAMFILES(X86)'] && resolve(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
].filter((candidate): candidate is string => Boolean(candidate));
const systemChromium = process.platform === 'win32' ? windowsCandidates.find(candidate => existsSync(candidate)) : undefined;
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
 || systemChromium
 || (process.platform !== 'win32' && existsSync('/tmp/math-chromium') ? '/tmp/math-chromium' : undefined);

export default defineConfig({
 testDir: './e2e',
 testMatch: [process.env.OFFLINE_SHELL_DEBUG ? '**/*.spec.ts' : '**/offline-shell.spec.ts'],
 outputDir: 'test-results/browser-artifacts-offline-shell',
 reporter: [['list']],
 use: { baseURL: 'http://127.0.0.1:4173', launchOptions: { executablePath, args: ['--no-sandbox', '--disable-gpu'] }, trace: 'retain-on-failure', screenshot: 'only-on-failure', colorScheme: 'dark', locale: 'en-GB' },
 webServer: { command: 'npx vite build && npx vite preview --host 127.0.0.1 --port 4173 --strictPort', url: 'http://127.0.0.1:4173', reuseExistingServer: !process.env.CI, timeout: 300_000 },
 projects: [{ name: 'offline-shell', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } }],
});

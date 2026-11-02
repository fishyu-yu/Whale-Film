// Tiny Playwright helper: uses the browsers already installed in %LOCALAPPDATA%/ms-playwright.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export async function launch() {
  const { chromium } = require('playwright-core');
  const browser = await chromium.launch({ channel: undefined });
  return browser;
}

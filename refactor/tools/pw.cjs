// Shared Playwright launcher: prefers the bundled Chromium, falls back to Edge.
const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { chromium } = require(PWC);
async function launch() {
  try { return await chromium.launch({ headless: true }); }
  catch { return chromium.launch({ headless: true, channel: 'msedge' }); }
}
module.exports = { chromium, launch };

import { chromium } from 'playwright-core';

export function launchBrowser() {
  return chromium.launch({ channel: process.env.NUTRIX_BROWSER_CHANNEL || 'chrome', headless: true });
}

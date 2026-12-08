import { chromium } from "playwright";
import { chromiumExecutable, headlessRenderArgs, signInPage } from "./scripts/harness.ts";
const browser = await chromium.launch({ executablePath: chromiumExecutable(), });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
await signInPage(page, "http://127.0.0.1:8091");
await page.waitForSelector(".topbar", { timeout: 15000 });
await page.waitForTimeout(1500);
await page.locator(".topbar .where-avatar").click();
await page.waitForSelector(".switcher", { timeout: 8000 });
await page.waitForTimeout(1500);
const info = await page.evaluate(() => ({
  news: [...document.querySelectorAll(".switcher-new")].map((el) => ({
    text: el.textContent?.trim(),
    disabled: (el as HTMLButtonElement).disabled,
  })),
  agents: [...document.querySelectorAll(".switcher-agents .switcher-card-title")].map((e) => e.textContent?.trim()),
  cards: document.querySelectorAll(".switcher-card.conversation").length,
  empty: document.querySelector(".switcher-empty")?.textContent?.trim(),
}));
console.log(JSON.stringify(info, null, 2));
await browser.close();

import { join } from "node:path";
import type { Page } from "playwright";
let directory = "";
export function setBaselineDirectory(value: string) { directory = value; }

export async function captureBaseline(page: Page, folder: string, name: string, selector: string) {
  if (!process.env.MI_INVOICE_BASELINE_ROOT) return;
  const before = await page.context().newPage();
  try {
    await before.clock.setFixedTime(new Date(await page.evaluate(() => Date.now())));
    await before.setViewportSize(page.viewportSize()!);
    await before.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await before.route("**/platform.js", route => route.fulfill({ path: join(directory,"before.js"), contentType: "text/javascript" }));
    await before.route("**/platform.css", route => route.fulfill({ path: join(directory,"before.css"), contentType: "text/css" }));
    await before.goto(page.url());
    await before.locator(selector).first().waitFor({timeout: 15000});
    if (name === "overview") await before.waitForFunction(() =>
      /\d/.test(document.querySelector(".mi-pulse-title strong")?.textContent ?? "") &&
      !!document.querySelector(".mi-trend-readout"));
    await before.evaluate(() => document.fonts.ready);
    await before.screenshot({ path: join(folder, "before-" + name + "-" + page.viewportSize()!.width + ".png"), animations: "disabled", fullPage: true });
  } finally { await before.close(); }
}

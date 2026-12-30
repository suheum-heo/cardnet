import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1360, height: 920 },
  });
  page.on("pageerror", (e) => console.error(e));
  await page.goto(process.argv[2] || "http://localhost:8080");
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click({ timeout: 5000 });
  await page.getByText("Network overview").waitFor({ timeout: 5000 });
  await page.evaluate(() => document.fonts.ready);
  for (let width of [1360, 390]) {
    await page.setViewportSize({ width, height: 920 });
    await page.screenshot({ path: "/tmp/cardnet" + width + ".png" });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  }
  await click("New transaction");
  for (let action of [
    "Authorize payment",
    "Capture",
    "Clear",
    "Settle",
    "Refund",
  ])
    await click(action);
  await page.getByText(/→ Refunded/).waitFor({ timeout: 5000 });
  console.log("Browser lifecycle passed");
} finally {
  await browser.close();
}

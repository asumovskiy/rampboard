import { expect, test } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";

test.beforeEach(async ({ page }) => {
  await page.goto("./");
  await expect(page.locator("#app")).toBeVisible();
});
test("фильтры, поиск по кириллице, масштаб и перенос", async ({ page }) => {
  await expect(page.locator(".block")).toHaveCount(21);
  await page.locator("[data-kind=in]").click();
  await expect(page.locator(".block:not(.dim)")).toHaveCount(9);
  await page.locator("[data-kind=all]").click();
  await page.keyboard.press("/");
  await page.keyboard.type("t324");
  await expect(page.locator(".block:not(.dim)")).toHaveCount(2);
  await page.locator("#search").fill("Т324МК77");
  await expect(page.locator(".block:not(.dim)")).toHaveCount(2);
  await page.locator("#search").clear();
  await page.locator("#more").click();
  await expect(page.locator("#scale")).toHaveText("125%");
  await page.locator("#less").click();
  await page
    .locator(".block")
    .first()
    .dragTo(page.locator(".track").nth(1), {
      targetPosition: { x: 18, y: 30 },
    });
  await expect(page.locator("select[name=gate]")).toHaveValue("2");
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog")).toBeHidden();
  await page.locator('[data-step="1"]').click();
  await expect(page.locator("#below")).toContainText("пока нет");
  await page.locator("#today").click();
  await expect(page.locator(".block")).toHaveCount(21);
});
test("создание, отказ на конфликте, отмена и возврат из журнала", async ({
  page,
}) => {
  await page.locator("#add").click();
  await expect(page.locator("#availability")).toContainText("Свободно");
  await page.locator("[name=carrier]").fill("Атлас <23>");
  await page.locator("[name=plate]").fill("У234МТ77");
  await page.locator("[name=gate]").selectOption("1");
  await page.locator("[name=start]").selectOption("480");
  await expect(page.locator("#availability")).toContainText(
    "Ближайшие варианты",
  );
  await page.locator("[type=submit]").click();
  await expect(page.locator("#problem")).toContainText("заняты");
  await page.locator("#choices button").first().click();
  await expect(page.locator("#availability")).toContainText("Свободно");
  await page.locator("[type=submit]").click();
  await expect(page.locator("#below")).toContainText("Атлас <23>");
  await page.locator("[data-op=edit]").click();
  await page.locator("[name=carrier]").fill("Маршрут 2");
  await page.locator("[type=submit]").click();
  await expect(page.locator(".entry")).toContainText("Маршрут 2");
  await page.locator("[data-op=cancel]").click();
  await page.locator("[type=submit]").click();
  await expect(page.locator(".block")).toHaveCount(21);
  await page.locator("[data-view=history]").click();
  await page.locator("[data-restore]").first().click();
  await page.locator("[type=submit]").click();
  await expect(page.locator(".entry")).toContainText("Маршрут 2");
  await expect(page.locator(".block")).toHaveCount(22);
  await page.locator("[data-op=cancel]").click();
  await page.locator("[type=submit]").click();
  await expect(page.locator(".block")).toHaveCount(21);
});
test("мобильная смена открывает талон и форму по касанию", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 770 });
  await page.locator("#mobile-filter").selectOption("service");
  await expect(page.locator(".agenda button")).toHaveCount(3);
  await page.locator(".agenda button").first().click();
  await page.locator("dialog [data-op=edit]").click();
  await expect(page.locator("#name-label")).toContainText("Вид работ");
  await expect(page.locator("#vehicle")).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    360,
  );
});
test("в подсказке видны номер ворот и один интервал работ", async ({
  page,
}) => {
  const work = page.locator(".block.service").first();
  const label = await work.getAttribute("aria-label");
  const gate = await work
    .locator("xpath=ancestor::div[contains(@class, 'lane')]")
    .locator(".gate strong")
    .innerText();
  const interval = await work.locator(".serial").innerText();
  expect(label).toContain(`ворота ${gate}`);
  expect(label!.split(interval)).toHaveLength(2);
  await expect(work).toHaveAttribute("title", label!);
});
test("клавиатура и доступные подписи", async ({ page }) => {
  const check = async () => {
    const result = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(result.violations.map((v) => [v.id, v.nodes[0].target])).toEqual([]);
  };
  await check();
  await page.keyboard.press("n");
  await expect(page.locator("[name=carrier]")).toBeFocused();
  await check();
});

const { chromium } = require(process.env.BOOKORBIT_PLAYWRIGHT_MODULE);
const fs = require("node:fs/promises");
const base = process.argv[2];
const out = process.argv[3];
if (!base || !out) throw new Error("Provide local base URL and output directory");
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  let saved;
  page.on("pageerror", (error) => errors.push(error.message));
  const entries = [
    { label: "合成测试书", href: "title.xhtml" },
    { label: "第一卷", href: "volume1.xhtml" },
    ...Array.from({ length: 400 }, (_, index) => ({ label: `第一卷第${index + 1}章`, href: `a${index}.xhtml` })),
    { label: "第二卷", href: "volume2.xhtml" },
    ...Array.from({ length: 1000 }, (_, index) => ({ label: `第二卷第${index + 1}章`, href: `b${index}.xhtml` })),
  ];
  const card = {
    id: 7,
    libraryId: 2,
    title: "合成测试书",
    authors: ["测试作者"],
    files: [{ id: 11, format: "epub", role: "primary" }],
    addedAt: "2026-11-30T00:00:00Z",
  };
  await context.route("**/socket.io/**", (route) => route.abort());
  await context.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let data = [];
    if (path.endsWith("/app-info")) data = { version: "3.10.0", updateAvailable: false, latestVersion: null };
    else if (path.endsWith("/jobs/summary")) data = { running: 0, waiting: 0, needsYou: 0, failed: 0, background: [] };
    else if (path.endsWith("/auth/refresh")) data = { accessToken: "synthetic-browser-only" };
    else if (path.endsWith("/auth/me"))
      data = {
        id: 901,
        username: "synthetic-toc-test",
        isSuperuser: true,
        permissions: ["library_edit_metadata"],
        settings: { locale: "zh", onboarding: { tourCompleted: true } },
      };
    else if (path.endsWith("/auth/setup-status")) data = { needsSetup: false, allowRegistration: false };
    else if (path.endsWith("/user-preferences/locale")) data = { settings: { locale: "zh" } };
    else if (path.endsWith("/libraries")) data = [{ id: 2, name: "合成书库", accessLevel: "editor" }];
    else if (path.endsWith("/books/query")) data = { items: [card], total: 1, page: 0, size: 20 };
    else if (path.endsWith("/books/7")) data = { ...card, files: [{ id: 11, format: "epub", role: "primary", filename: "fixture.epub" }] };
    else if (path.endsWith("/files/11/toc"))
      data = {
        bookId: 7,
        fileId: 11,
        sha256: "a".repeat(64),
        entries,
        suggestedGroups: [
          { index: 1, label: "第一卷" },
          { index: 402, label: "第二卷" },
        ],
        suggestionSource: "headings",
      };
    else if (path.endsWith("/files/11/toc/organize")) {
      saved = route.request().postDataJSON();
      data = { bookId: 7, fileId: 11, changed: true, groupCount: saved.groups.length };
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(data) });
  });
  try {
    await page.goto(base + "/tools/epub-toc", { waitUntil: "domcontentloaded" });
    await page.getByRole("searchbox", { name: "搜索图书", exact: true }).fill("合成");
    await page.getByRole("button", { name: /合成测试书.*测试作者/ }).click();
    await page.getByRole("button", { name: /fixture.epub/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("合成测试书", { exact: true }).check();
    const search = dialog.getByRole("searchbox");
    await search.fill("第一卷");
    await dialog.getByRole("combobox", { name: "分组层级", exact: true }).selectOption("2");
    await search.fill("第二卷");
    await dialog.getByRole("combobox", { name: "分组层级", exact: true }).selectOption("2");
    await search.fill("");
    await dialog.getByRole("button", { name: "展开 合成测试书", exact: true }).click();
    await dialog.getByRole("button", { name: "展开 第一卷", exact: true }).click();
    await dialog.getByText("第一卷第1章", { exact: true }).last().waitFor();
    if ((await dialog.locator("input[type=checkbox]").count()) > 25) throw new Error("Source rows were not virtualized");
    await fs.mkdir(out, { recursive: true });
    await page.screenshot({ path: out + "/desktop.png" });
    await page.setViewportSize({ width: 390, height: 844 });
    await dialog.getByText("第一卷第1章", { exact: true }).last().scrollIntoViewIfNeeded();
    await page.screenshot({ path: out + "/mobile.png" });
    if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw new Error("Horizontal viewport overflow");
    await dialog.getByRole("button", { name: "保存到 EPUB", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    if (!saved?.flatten || saved.groups.map((group) => group.level ?? 1).join(",") !== "1,2,2") throw new Error("Unexpected save contract");
    if (errors.length) throw new Error(errors.join("; "));
    await fs.writeFile(
      out + "/report.json",
      JSON.stringify(
        {
          synthetic: true,
          entries: entries.length,
          levels: 3,
          virtualized: true,
          saveContract: true,
          desktopAndMobile: true,
          pageErrors: errors.length,
        },
        null,
        2,
      ),
    );
    console.log("EPUB tree browser acceptance passed");
  } catch (error) {
    await fs.mkdir(out, { recursive: true });
    await page.screenshot({ path: out + "/failure.png" });
    console.error((await page.locator("body").innerText()).slice(0, 1800));
    throw error;
  } finally {
    await context.close();
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

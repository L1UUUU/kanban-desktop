// 用途：设计稿截图脚本（非产品代码）——用 Playwright 已安装的 Chromium 打开设计稿的各屏并截图，
// 供逐屏视觉核对。运行：node docs/prototypes/linear-redesign.parts/shot.cjs [route ...]
// 输出：docs/prototypes/linear-redesign.shots/<route>.png（1440x900）
const path = require("node:path");
const fs = require("node:fs");
const { chromium } = require("playwright");

const parts = __dirname;
const file = "file:///" + path.join(parts, "..", "linear-redesign.prototype.html").replace(/\\/g, "/");
const outDir = path.join(parts, "..", "linear-redesign.shots");
fs.mkdirSync(outDir, { recursive: true });

const DEFAULT_ROUTES = ["chat", "approval", "disconnected", "conflict", "draft", "blank", "kanban", "detail", "memory", "diff", "terminal", "settings", "delete", "residue", "overview"];
const routes = process.argv.slice(2).length > 0 ? process.argv.slice(2) : DEFAULT_ROUTES;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text()}`);
  });
  for (const r of routes) {
    await page.goto(`${file}#${r}`);
    await page.waitForTimeout(120);
    await page.screenshot({ path: path.join(outDir, `${r}.png`) });
    // 采集几何缺陷：溢出视口的元素与 0 尺寸的 svg use
    const defects = await page.evaluate(() => {
      const out = [];
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      document.querySelectorAll("body *").forEach((el) => {
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") return;
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) return;
        if (r.right > vw + 1 || r.bottom > vh + 1 || r.left < -1 || r.top < -1) {
          if (el.closest("#overview") && !el.closest("#overview").hidden) return; // 总览页自身滚动
          out.push(`overflow <${el.tagName.toLowerCase()} class="${el.className && el.className.baseVal === undefined ? el.className : ""}"> ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`);
        }
      });
      return out.slice(0, 12);
    });
    console.log(`[${r}] ${defects.length ? "\n  " + defects.join("\n  ") : "ok"}`);
  }
  await browser.close();
  if (errors.length) {
    console.error("页面错误：\n  " + errors.join("\n  "));
    process.exit(1);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

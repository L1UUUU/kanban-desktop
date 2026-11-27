// 用途：把 linear-redesign.parts/ 下的 CSS 与各屏标记拼装为单文件设计稿
// docs/prototypes/linear-redesign.prototype.html，并做标签配对/CSS 自检（非产品代码）。
// 运行：node docs/prototypes/linear-redesign.parts/build.cjs
const fs = require("node:fs");
const path = require("node:path");
const { balance, cssProblems } = require("./check.cjs");

const dir = __dirname;
const out = path.join(dir, "..", "linear-redesign.prototype.html");
const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");

const css = ["base.css", "shell.css", "chat.css", "kanban.css", "memory.css", "diff.css", "overlay.css", "overview.css"]
  .map((f) => `/* ===== ${f} ===== */\n${read(f)}`)
  .join("\n\n");

const views = ["shell.html", "chat.html", "kanban.html", "detail.html", "memory.html", "diff.html", "terminal.html", "overlay.html", "overview.html"]
  .map((f) => `<!-- ===== ${f} ===== -->\n${read(f)}`)
  .join("\n\n");

const script = read("app.js");

const html = `<!DOCTYPE html>
<!-- Kanban Desktop · Linear 风格 UI 设计稿（可点击走查，非产品代码；由 linear-redesign.parts/ 构建生成，勿直接改本文件）。
     覆盖：聊天/看板/记忆/Diff/终端五视图 + 设置面板/详情面板/残留条/退出条/各类卡片与弹层。
     样式契约 = design-resources/linear/DESIGN.md；token 原样取自其 theme.css。
     构建：node docs/prototypes/linear-redesign.parts/build.cjs -->
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Kanban Desktop — Linear 风格 UI 设计稿</title>
<style>
${css}
</style>
</head>
<body>
${views}
<script>
${script}
</script>
</body>
</html>
`;

const problems = [
  ...balance(html.replace(/<script>[\s\S]*?<\/script>/, "<script></script>"), "html"),
  ...cssProblems(css, "css"),
];
if (problems.length > 0) {
  console.error(`构建失败：发现 ${problems.length} 个问题`);
  for (const p of problems) console.error("  - " + p);
  process.exit(1);
}
fs.writeFileSync(out, html);
console.log(`已生成 ${path.relative(process.cwd(), out)}（${(Buffer.byteLength(html) / 1024).toFixed(1)} KB），自检通过`);

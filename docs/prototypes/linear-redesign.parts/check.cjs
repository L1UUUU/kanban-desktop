// 用途：校验 HTML 片段的标签配对与明显语法问题（设计稿构建的自检，非产品代码）
// 规则：忽略 void 元素；对 style/script/pre 内的 < > 不做标签解析（按整块跳过）。
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

function balance(html, label) {
  const stack = [];
  const problems = [];
  // 粗粒度分词：跳过注释、style、script、pre 块
  const re = /<!--[\s\S]*?-->|<(style|script|pre)\b[^>]*>[\s\S]*?<\/\1>|<!DOCTYPE[^>]*>|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)\b([^>]*)>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    if (m[1]) continue; // style/script/pre 整块
    if (m[2]) {
      const tag = m[2].toLowerCase();
      const top = stack.pop();
      if (!top) problems.push(`${label}: 多余的闭合标签 </${tag}> @${m.index}`);
      else if (top.tag !== tag) problems.push(`${label}: 期望 </${top.tag}>（开于 @${top.index}）却遇到 </${tag}> @${m.index}`);
      continue;
    }
    if (m[3]) {
      const tag = m[3].toLowerCase();
      if (VOID.has(tag)) continue;
      if (/\/\s*$/.test(m[4])) continue; // 自闭合
      stack.push({ tag, index: m.index });
    }
  }
  for (const s of stack) problems.push(`${label}: 未闭合的 <${s.tag}> @${s.index}`);
  return problems;
}

// 检测 CSS 中明显的坏声明片段：属性名或值里出现中文/异常字符、空值
function cssProblems(css, label) {
  const problems = [];
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of body.matchAll(/([{;]\s*)([-a-zA-Z]+)\s*:\s*([^;{}]*)(?=[;{}])/g)) {
    const prop = m[2];
    const val = m[3].trim();
    if (val === "") problems.push(`${label}: 空声明 ${prop}`);
    else if (/[\u4e00-\u9fff]/.test(val)) problems.push(`${label}: 值含中文 ${prop}: ${val}`);
  }
  for (const m of body.matchAll(/([{;])\s*([^;{}:a-zA-Z\n]+)\s*:/g)) {
    problems.push(`${label}: 可疑属性名 "${m[2].trim()}"`);
  }
  return problems;
}

module.exports = { balance, cssProblems };

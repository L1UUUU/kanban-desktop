// 设计稿走查路由（非产品代码）：hash 决定显示哪个屏；浮层由 data-open 开关
(function () {
  var VIEW_TITLES = {
    overview: "设计总览",
    chat: "聊天",
    approval: "聊天 · 等待审批",
    disconnected: "聊天 · 已断开",
    conflict: "聊天 · 并行冲突",
    draft: "聊天 · 新会话草稿",
    blank: "聊天 · 空态",
    kanban: "看板",
    detail: "看板 · 需求详情",
    memory: "记忆",
    diff: "Diff",
    terminal: "终端",
    settings: "设置",
    delete: "删除确认",
    residue: "残留进程",
  };
  var app = document.getElementById("app");
  var main = document.getElementById("main");
  var crumb = document.getElementById("crumb-view");
  var walkbar = document.getElementById("walkbar");
  // 设计稿专属：把各屏从 <main> 外挂进主区（构建时各屏平铺在 body 末尾）
  var screens = {};
  Array.prototype.forEach.call(document.querySelectorAll("[data-screen]"), function (el) {
    screens[el.getAttribute("data-screen")] = el;
    main.appendChild(el);
  });
  var overlays = {};
  Array.prototype.forEach.call(document.querySelectorAll("[data-overlay]"), function (el) {
    overlays[el.getAttribute("data-overlay")] = el;
  });

  function hideAll() {
    Object.keys(screens).forEach(function (k) { screens[k].classList.remove("on"); });
    Object.keys(overlays).forEach(function (k) { overlays[k].hidden = true; });
    document.getElementById("banner-shutdown").hidden = true;
    document.getElementById("banner-residue").hidden = true;
    document.getElementById("residue-table").hidden = true;
    document.getElementById("walkbar").hidden = false;
    app.style.visibility = "";
  }

  // 映射：hash → [屏, 浮层]
  var ROUTES = {
    overview: null,
    chat: ["chat", null],
    approval: ["approval", null],
    disconnected: ["disconnected", null],
    conflict: ["conflict", null],
    draft: ["draft", null],
    blank: ["blank", null],
    kanban: ["kanban", null],
    detail: ["detail", null],
    memory: ["memory", null],
    diff: ["diff", null],
    terminal: ["terminal", null],
    settings: ["chat", "settings"],
    delete: ["chat", "delete"],
    residue: ["chat", "residue"],
  };
  var VIEW_OF = { chat: "chat", approval: "chat", disconnected: "chat", conflict: "chat", draft: "chat", blank: "chat", kanban: "kanban", detail: "kanban", memory: "memory", diff: "diff", terminal: "terminal" };

  function route() {
    var hash = (location.hash || "#chat").slice(1);
    var ov = document.getElementById("overview");
    if (hash === "overview") {
      app.style.visibility = "hidden";
      Object.keys(screens).forEach(function (k) { screens[k].classList.remove("on"); });
      Object.keys(overlays).forEach(function (k) { overlays[k].hidden = true; });
      walkbar.hidden = true;
      ov.hidden = false;
      crumb.textContent = VIEW_TITLES.overview;
      return;
    }
    ov.hidden = true;
    var r = ROUTES[hash] || ROUTES.chat;
    hideAll();
    var screen = r[0];
    screens[screen].classList.add("on");
    if (r[1]) {
      overlays[r[1]].hidden = false;
      if (r[1] === "residue") {
        document.getElementById("banner-residue").hidden = false;
        document.getElementById("residue-table").hidden = false;
      }
    }
    crumb.textContent = VIEW_TITLES[hash] || VIEW_TITLES[screen];
    // 侧栏视图入口高亮
    Array.prototype.forEach.call(document.querySelectorAll(".viewlink"), function (a) {
      a.classList.toggle("on", a.getAttribute("data-view") === VIEW_OF[screen]);
    });
  }

  window.addEventListener("hashchange", route);
  route();
})();

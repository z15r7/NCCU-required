/**
 * 鏡像站的外加控制項：切換學年與系所、搜尋課名、比較學年、縮放。
 * 只在學校頁面上方加入自己的區塊（Shadow DOM），不修改、不隱藏、不重新排序學校頁面的任何內容。
 * 資料取自 data/manifest.json 與各學年資料檔（SiteDataExporter 產生）；載入失敗時頁面仍可照常閱讀。
 */
(() => {
  "use strict";
  const ROOT = new URL("../", document.currentScript.src);
  const OFFICIAL_URL = "https://moltke.nccu.edu.tw/tsreqsub_SSO/login.tsreqsub";
  const MAX_COURSES = 50;
  const ZOOM_STEPS = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2];
  const ICONS = {
    search: "M10.5 3a7.5 7.5 0 1 0 4.7 13.3l4.8 4.7 1.4-1.4-4.7-4.8A7.5 7.5 0 0 0 10.5 3Zm0 2a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11Z",
    external: "M14 3v2h3.6l-8.3 8.3 1.4 1.4L19 6.4V10h2V3h-7ZM5 5h6v2H7v10h10v-4h2v6H5V5Z",
  };

  /** 目前頁面：{ folder, year, code, group }；首頁與 404 頁為 null。 */
  const pageOf = (path) => {
    const match = /\/(years|colleges|departments)\/(\d+)-(\w+)-(\w+)\.html$/.exec(path);
    return match && { folder: match[1], year: match[2], code: match[3], group: match[4] };
  };
  const page = pageOf(location.pathname);
  const urlOf = (path) => new URL(path, ROOT).href;
  const departmentUrl = (id) => urlOf(`departments/${id}.html`);

  /** 建立元素；文字一律以 textContent 寫入，不解析 HTML。 */
  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(props)) {
      if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
      else if (value === true) node.setAttribute(name, "");
      else if (value !== false && value != null) node.setAttribute(name, value);
    }
    node.append(...children);
    return node;
  };
  const icon = (name) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", ICONS[name]);
    path.setAttribute("fill", "currentColor");
    svg.append(path);
    return svg;
  };

  const fetchJson = async (path, options) => {
    const response = await fetch(urlOf(path), options);
    if (!response.ok) throw new Error(`${path} ${response.status}`);
    return response.json();
  };
  // 索引每次都向伺服器確認；學年資料檔名帶內容雜湊，可以直接使用快取。
  let manifestRequest;
  const loadManifest = () => (manifestRequest ??= fetchJson("data/manifest.json", { cache: "no-cache" }));
  const yearRequests = new Map();
  const loadYear = (entry) => {
    if (!yearRequests.has(entry.file)) yearRequests.set(entry.file, fetchJson(`data/${entry.file}`));
    return yearRequests.get(entry.file);
  };

  const departmentsOf = (entry) => entry.colleges.flatMap((college) => college.departments);
  /** 系所在某學年的科目表編號；該學年沒有相同代碼與組別時為 undefined。 */
  const sameDepartment = (entry, code, group) =>
    departmentsOf(entry).find(({ id }) => id === `${entry.year}-${code}-${group}`)?.id;

  // ── 結果區 ──
  const status = el("p", { class: "status", role: "status" });
  const resultBody = el("div", { class: "scroll", tabindex: "0", role: "region", "aria-label": "結果" });
  const resultTitle = el("h2");
  const results = el("section", { class: "results", hidden: true },
    el("header", {}, resultTitle, el("button", { type: "button", onclick: () => { results.hidden = true; } }, "關閉結果")),
    status, resultBody);
  const showResults = (title, message, ...content) => {
    results.hidden = false;
    resultTitle.textContent = title;
    status.textContent = message;
    resultBody.replaceChildren(...content);
  };
  /** 執行需要資料的操作；失敗時說明，不影響學校頁面。後一次操作開始後，前一次的結果不再顯示。 */
  let latestRun = 0;
  const run = async (title, action) => {
    const current = ++latestRun;
    showResults(title, "載入資料中…");
    try {
      const output = await action();
      if (current === latestRun) showResults(title, ...output);
    } catch {
      if (current === latestRun) showResults(title, "資料載入失敗，請稍後再試。下方的科目表仍可正常閱讀。");
    }
  };

  // ── 搜尋 ──
  const normalize = (text) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  /** 連續的學年合併為區間：[115,114,112] → 「112、114–115」。 */
  const yearRanges = (years) => {
    const ranges = [];
    for (const year of [...new Set(years.map(Number))].sort((a, b) => a - b)) {
      const last = ranges.at(-1);
      if (last && last[1] === year - 1) last[1] = year;
      else ranges.push([year, year]);
    }
    return ranges.map(([from, to]) => (from === to ? `${from}` : `${from}–${to}`)).join("、");
  };
  const searchCourses = async (keyword) => {
    const { years } = await loadManifest();
    const tables = await Promise.all(years.map(loadYear));
    const target = normalize(keyword);
    // 課名 → 「系所＋修別」→ { label, type, years, id }；學年由新到舊，id 取最新的一張表。
    const courses = new Map();
    years.forEach((entry, index) => {
      for (const { id, name } of departmentsOf(entry)) {
        for (const [course, type] of tables[index][id].flatMap(({ rows }) => rows)) {
          if (!normalize(course).includes(target)) continue;
          if (!courses.has(course)) courses.set(course, new Map());
          const uses = courses.get(course);
          const key = `${name} ${type}`;
          if (!uses.has(key)) uses.set(key, { label: name, type, years: [], id });
          uses.get(key).years.push(entry.year);
        }
      }
    });
    const matched = [...courses].sort(([a], [b]) => a.length - b.length || a.localeCompare(b, "zh-Hant"));
    const sections = matched.slice(0, MAX_COURSES).map(([course, uses]) => el("section", {},
      el("h3", {}, course),
      el("ul", {}, ...[...uses.values()].map((use) => el("li", {},
        el("a", { href: departmentUrl(use.id) }, use.label), `｜${use.type}｜${yearRanges(use.years)} 學年度`)))));
    const message = matched.length === 0 ? "沒有符合的科目。只搜尋科目表上的科目名稱，不包含條文說明。"
      : `找到 ${matched.length} 個科目名稱${matched.length > MAX_COURSES ? `，顯示前 ${MAX_COURSES} 個，請輸入更完整的名稱` : ""}。連結為最新一個學年的科目表。`;
    return [message, ...sections];
  };

  // ── 比較 ──
  /** 同名科目可能重複出現：依出現次序編號，逐一對應。 */
  const rowsByName = (tables) => {
    const counts = new Map();
    return new Map(tables.flatMap(({ columns, rows }) => rows.map((row) => {
      const count = (counts.get(row[0]) ?? 0) + 1;
      counts.set(row[0], count);
      return [`${row[0]}#${count}`, { columns, row }];
    })));
  };
  /** 只比較兩張表都有的欄位（97、98 學年傳播學院的表格沒有雙主修欄位）。 */
  const compareTables = (older, newer) => {
    const [before, after] = [rowsByName(older), rowsByName(newer)];
    const changes = [...after].flatMap(([key, { columns, row }]) => {
      const previous = before.get(key);
      if (!previous) return [];
      const differences = columns.flatMap((column, index) => {
        const oldIndex = previous.columns.indexOf(column);
        const oldValue = previous.row[oldIndex];
        return oldIndex < 0 || oldValue === row[index] ? [] : [`${column}：${oldValue || "（空白）"} → ${row[index] || "（空白）"}`];
      });
      return differences.length ? [[row[0], differences]] : [];
    });
    return {
      added: [...after].filter(([key]) => !before.has(key)).map(([, { row }]) => row),
      removed: [...before].filter(([key]) => !after.has(key)).map(([, { row }]) => row),
      changes,
    };
  };
  const compareYears = async (otherYear) => {
    const { years } = await loadManifest();
    const [older, newer] = [otherYear, page.year].sort((a, b) => a - b)
      .map((year) => years.find((entry) => entry.year === year));
    const [oldTables, newTables] = await Promise.all([loadYear(older), loadYear(newer)]);
    const { added, removed, changes } = compareTables(
      oldTables[sameDepartment(older, page.code, page.group)], newTables[sameDepartment(newer, page.code, page.group)]);
    const listOf = (title, rows) => rows.length === 0 ? [] : [el("h3", {}, `${title}（${rows.length}）`),
      el("ul", {}, ...rows.map(([name, type, credits]) => el("li", {}, `${name}｜${type}｜${credits} 學分`)))];
    const changed = changes.length === 0 ? [] : [el("h3", {}, `內容改變（${changes.length}）`),
      el("ul", {}, ...changes.map(([name, items]) => el("li", {}, name, el("ul", {}, ...items.map((item) => el("li", {}, item))))))];
    const message = added.length + removed.length + changes.length === 0
      ? "兩個學年的科目列相同。條文說明不在比較範圍，請自行對照。"
      : `以 ${older.year} 學年度為基準。改名的科目會同時列在新增與刪除；條文說明不在比較範圍。`;
    const link = el("p", {}, el("a", { href: departmentUrl(`${otherYear}-${page.code}-${page.group}`) }, `開啟 ${otherYear} 學年度的科目表`));
    return [message, link, ...listOf(`${newer.year} 新增`, added), ...listOf(`${newer.year} 刪除`, removed), ...changed];
  };

  // ── 控制列 ──
  const yearSelect = el("select", { disabled: true });
  const departmentSelect = el("select", { disabled: true });
  const navigation = el("div", { class: "row" },
    el("label", {}, "學年度", yearSelect), el("label", {}, "系所", departmentSelect));
  const fillDepartments = (entry, selectedId) => {
    departmentSelect.replaceChildren(el("option", { value: "" }, "請選擇系所"), ...entry.colleges.map((college) =>
      el("optgroup", { label: college.name }, ...college.departments.map(({ id, name }) =>
        el("option", { value: id, selected: id === selectedId }, name)))));
  };
  const retainedNotice = el("p", { class: "retained", hidden: true });
  const setupNavigation = async () => {
    const { years, retained } = await loadManifest();
    const since = page?.folder === "departments" && retained[`${page.year}-${page.code}-${page.group}`];
    if (since) {
      retainedNotice.textContent = `學校網站目前沒有這張科目表的完整內容（${since} 發現），以下保留鏡像站先前抓取的版本。`;
      retainedNotice.hidden = false;
    }
    const entry = years.find(({ year }) => year === page?.year) ?? years[0];
    yearSelect.replaceChildren(...years.map(({ year }) => el("option", { value: year, selected: year === entry.year }, year)));
    fillDepartments(entry, page?.folder === "departments" ? `${page.year}-${page.code}-${page.group}` : "");
    yearSelect.disabled = departmentSelect.disabled = false;
    departmentSelect.addEventListener("change", () => {
      if (departmentSelect.value) location.href = departmentUrl(departmentSelect.value);
    });
    yearSelect.addEventListener("change", () => {
      const target = years.find(({ year }) => year === yearSelect.value);
      const id = page?.folder === "departments" && sameDepartment(target, page.code, page.group);
      if (id) location.href = departmentUrl(id);
      else if (page?.folder === "years") location.href = urlOf(`years/${target.year}-0-0.html`);
      else {
        fillDepartments(target);
        if (page?.folder === "departments") showResults("切換學年", `${target.year} 學年度沒有相同代碼的系所，請從系所選單選擇。`);
      }
    });
    if (page?.folder !== "departments") return;
    const others = years.filter((item) => item.year !== page.year && sameDepartment(item, page.code, page.group));
    if (others.length === 0) return;
    const compareSelect = el("select", {}, ...others.map(({ year }) =>
      el("option", { value: year, selected: Number(year) === Number(page.year) - 1 }, year)));
    navigation.append(el("label", {}, "比較學年度", compareSelect), el("button", { type: "button",
      onclick: () => run(`${page.year} 與 ${compareSelect.value} 學年度比較`, () => compareYears(compareSelect.value)) }, "比較"));
  };

  const keyword = el("input", { type: "search", required: true, enterkeyhint: "search" });
  const searchForm = el("form", { class: "row", role: "search", onsubmit: (event) => {
    event.preventDefault();
    const text = keyword.value.trim();
    if (text) run(`搜尋「${text}」`, () => searchCourses(text));
  } }, el("label", {}, "搜尋全部學年的科目名稱", keyword), el("button", { type: "submit" }, icon("search"), "搜尋"));

  const panel = el("div", { class: "panel" },
    el("p", { class: "notice" }, "鏡像備份，非學校官方網站；內容以學校公告為準。",
      el("a", { href: OFFICIAL_URL, target: "_blank", rel: "noopener" }, "前往官方網站 ", icon("external"))),
    retainedNotice, navigation, searchForm);
  const host = el("div", { id: "mirror-viewer", lang: "zh-Hant-TW" });

  /** 縮放整個頁面，再將控制列反向縮放回原尺寸；重設後頁面與學校原文的呈現相同。 */
  const zoomControl = () => {
    let step = ZOOM_STEPS.indexOf(1);
    const value = el("output", {}, "100%");
    const move = (delta) => {
      step = Math.min(Math.max(step + delta, 0), ZOOM_STEPS.length - 1);
      const scale = ZOOM_STEPS[step];
      if (scale === 1) document.body.removeAttribute("style");
      else document.body.style.zoom = scale;
      host.style.zoom = scale === 1 ? "" : 1 / scale;
      value.textContent = `${Math.round(scale * 100)}%`;
      smaller.disabled = step === 0;
      larger.disabled = step === ZOOM_STEPS.length - 1;
    };
    const smaller = el("button", { type: "button", "aria-label": "縮小科目表", onclick: () => move(-1) }, "－");
    const larger = el("button", { type: "button", "aria-label": "放大科目表", onclick: () => move(1) }, "＋");
    return el("div", { class: "zoom", role: "group", "aria-label": "縮放" }, smaller, value, larger);
  };
  if (page) searchForm.append(zoomControl());
  panel.append(results);

  const shadow = host.attachShadow({ mode: "open" });
  const style = el("link", { rel: "stylesheet", href: urlOf("assets/viewer.css") });
  shadow.append(style, panel);
  // 首頁與 404 頁自行安排位置；學校頁面一律放在最上方。
  const slot = document.querySelector("[data-mirror-viewer]");
  if (slot) slot.append(host);
  else document.body.prepend(host);

  if (!document.querySelector('link[rel="icon"]')) {
    document.head.append(el("link", { rel: "icon", type: "image/svg+xml", href: urlOf("assets/favicon.svg") }));
  }
  if (!document.querySelector('meta[name="viewport"]')) {
    // 控制列以裝置寬度顯示；學校頁面維持手機瀏覽器對未設定 viewport 的頁面所用的 980px，表格不會被壓縮，可左右捲動。
    document.head.append(el("meta", { name: "viewport", content: "width=device-width, initial-scale=1" }),
      el("style", {}, "@media (max-width: 979px) { body { min-width: 980px; } }"));
  }
  setupNavigation().catch(() => {
    navigation.replaceChildren(el("p", { class: "status" }, "學年與系所選單載入失敗，請使用頁面原有的連結。"));
  });
  // 404 頁列出同系所的其他學年。
  window.mirrorViewer = Object.freeze({ page, loadManifest, sameDepartment, departmentUrl });
})();

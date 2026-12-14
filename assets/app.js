/**
 * Frontend application for University Portal (GitHub Pages static site).
 */
(function () {
  "use strict";

  const config = window.SITE_CONFIG || {};
  const J = window.JalaliUtils;

  const TAB_KEYS = ["notes", "classes", "makeups"];

  const state = {
    activeTab: "notes",
    search: "",
    selectedCourse: "all",
    selectedNoteFolder: null,
    upcomingOnly: false,
    data: {
      updatedAt: null,
      notes: [],
      classes: [],
      makeups: []
    }
  };

  const els = {
    siteTitle: document.getElementById("site-title"),
    siteSubtitle: document.getElementById("site-subtitle"),
    semesterBadge: document.getElementById("semester-badge"),
    todayBadge: document.getElementById("today-badge"),
    telegramLink: document.getElementById("telegram-channel-link"),
    themeToggle: document.getElementById("theme-toggle"),
    refreshBtn: document.getElementById("refresh-btn"),
    searchInput: document.getElementById("search-input"),
    upcomingWrap: document.getElementById("upcoming-filter-wrap"),
    upcomingCheckbox: document.getElementById("upcoming-only"),
    courseFilters: document.getElementById("course-filters"),
    cardsContainer: document.getElementById("cards-container"),
    errorBanner: document.getElementById("error-banner"),
    lastUpdated: document.getElementById("last-updated"),
    tabButtons: Array.from(document.querySelectorAll(".tab-btn")),
    countNotes: document.getElementById("count-notes"),
    countClasses: document.getElementById("count-classes"),
    countMakeups: document.getElementById("count-makeups")
  };

  function initBranding() {
    if (config.siteTitle) {
      els.siteTitle.textContent = config.siteTitle;
      els.siteTitle.setAttribute("data-text", config.siteTitle);
      document.title = config.siteTitle;
    }
    if (config.siteSubtitle) {
      els.siteSubtitle.textContent = config.siteSubtitle;
    }
    if (config.semesterLabel) {
      els.semesterBadge.textContent = config.semesterLabel;
      els.semesterBadge.classList.remove("hidden");
    }
    if (config.telegramChannelUrl && isSafeUrl(config.telegramChannelUrl)) {
      els.telegramLink.href = config.telegramChannelUrl;
      els.telegramLink.textContent = config.telegramChannelLabel || "کانال تلگرام";
      els.telegramLink.classList.remove("hidden");
    }

    const today = J.getTodayTehranJalali();
    els.todayBadge.textContent = `امروز: ${today.weekday} ${J.toPersianDigits(today.normalized)}`;
  }

  function initTheme() {
    const saved = localStorage.getItem("portal_theme");
    const theme = saved === "light" ? "light" : "dark";
    applyTheme(theme);

    els.themeToggle.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme") || "dark";
      const next = current === "dark" ? "light" : "dark";
      applyTheme(next);
      localStorage.setItem("portal_theme", next);
    });
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    els.themeToggle.textContent = theme === "dark" ? "☀️ روشن" : "🌙 بنفش تیره";
    els.themeToggle.setAttribute(
      "aria-label",
      theme === "dark" ? "تغییر به حالت روشن" : "تغییر به حالت تیره"
    );
  }

  function isSafeUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return false;
    const trimmed = rawUrl.trim();
    if (trimmed.startsWith("./uploads/") || trimmed.startsWith("uploads/")) {
      return true;
    }
    try {
      const parsed = new URL(trimmed, window.location.href);
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      return false;
    }
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "";
    if (bytes < 1024) return `${J.toPersianDigits(bytes)} بایت`;
    if (bytes < 1024 * 1024) {
      return `${J.toPersianDigits((bytes / 1024).toFixed(0))} کیلوبایت`;
    }
    return `${J.toPersianDigits((bytes / (1024 * 1024)).toFixed(1))} مگابایت`;
  }

  function getTabFromHash() {
    const hash = window.location.hash.replace("#", "").trim();
    return TAB_KEYS.includes(hash) ? hash : "notes";
  }

  function setActiveTab(tabKey, updateHash = true) {
    if (!TAB_KEYS.includes(tabKey)) return;
    state.activeTab = tabKey;
    state.selectedCourse = "all";
    state.selectedNoteFolder = null;

    els.tabButtons.forEach((btn) => {
      const selected = btn.dataset.tab === tabKey;
      btn.setAttribute("aria-selected", selected ? "true" : "false");
    });

    if (tabKey === "makeups") {
      els.upcomingWrap.classList.remove("hidden");
    } else {
      els.upcomingWrap.classList.add("hidden");
    }

    if (updateHash) {
      history.replaceState(null, "", `#${tabKey}`);
    }

    renderCourseFilters();
    renderContent();
  }

  async function loadData() {
    els.errorBanner.classList.add("hidden");
    els.refreshBtn.disabled = true;

    try {
      const base = config.dataUrl || "./data/site-data.json";
      const sep = base.includes("?") ? "&" : "?";
      const response = await fetch(`${base}${sep}t=${Date.now()}`, {
        cache: "no-store"
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const json = await response.json();

      state.data = {
        updatedAt: json.updatedAt || null,
        notes: Array.isArray(json.notes) ? [...json.notes].sort(J.compareNotesByDateDesc) : [],
        classes: Array.isArray(json.classes) ? [...json.classes].sort(J.compareWeeklyClasses) : [],
        makeups: Array.isArray(json.makeups) ? [...json.makeups].sort(J.compareItemsByDateAsc) : []
      };

      els.countNotes.textContent = J.toPersianDigits(state.data.notes.length);
      els.countClasses.textContent = J.toPersianDigits(state.data.classes.length);
      els.countMakeups.textContent = J.toPersianDigits(state.data.makeups.length);

      els.lastUpdated.textContent = state.data.updatedAt
        ? `آخرین بروزرسانی: ${J.formatIsoToTehranJalali(state.data.updatedAt)}`
        : "آخرین بروزرسانی: ثبت نشده";

      if (
        state.selectedNoteFolder &&
        !state.data.notes.some((n) => getSubjectName(n) === state.selectedNoteFolder)
      ) {
        state.selectedNoteFolder = null;
      }

      renderCourseFilters();
      renderContent();
    } catch (err) {
      els.errorBanner.textContent =
        "خطا در دریافت اطلاعات از سرور. لطفاً اتصال اینترنت را بررسی کرده و دوباره تلاش کنید.";
      els.errorBanner.classList.remove("hidden");
    } finally {
      els.refreshBtn.disabled = false;
    }
  }

  function getSubjectName(item) {
    return (item?.course || "").trim() || "عمومی";
  }

  function renderCourseFilters() {
    els.courseFilters.replaceChildren();

    // Notes tab uses dedicated subject folders instead of filter chips
    if (state.activeTab === "notes") {
      return;
    }

    const items = state.data[state.activeTab] || [];
    const courses = Array.from(
      new Set(items.map((item) => (item.course || "").trim()).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b, "fa"));

    if (courses.length === 0) {
      return;
    }

    els.courseFilters.appendChild(createFilterChip("همه دروس", "all"));
    for (const course of courses) {
      els.courseFilters.appendChild(createFilterChip(course, course));
    }
  }

  function createFilterChip(label, value) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `filter-chip${state.selectedCourse === value ? " active" : ""}`;
    btn.textContent = label;
    btn.addEventListener("click", () => {
      state.selectedCourse = value;
      renderCourseFilters();
      renderContent();
    });
    return btn;
  }

  function createEl(tag, className, textContent) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (textContent !== undefined && textContent !== null) {
      el.textContent = textContent;
    }
    return el;
  }

  function matchesSearch(item, query) {
    if (!query) return true;
    const haystack = J.toAsciiDigits(
      [
        item.course,
        item.title,
        item.date,
        item.weekday,
        item.instructor,
        item.location,
        item.description,
        item.fileName
      ]
        .filter(Boolean)
        .join(" ")
    ).toLowerCase();
    return haystack.includes(query);
  }

  function renderEmptyBox(title, subtitle) {
    const empty = createEl("div", "state-box");
    empty.appendChild(createEl("h3", "", title));
    empty.appendChild(createEl("p", "", subtitle));
    els.cardsContainer.appendChild(empty);
  }

  function renderContent() {
    els.cardsContainer.replaceChildren();

    if (state.activeTab === "notes") {
      renderNotesTab();
      return;
    }

    if (state.activeTab === "classes") {
      renderWeeklyClassesTab();
      return;
    }

    renderMakeupsTab();
  }

  function getGroupedNotesFolders() {
    const map = new Map();
    for (const note of state.data.notes) {
      const subject = getSubjectName(note);
      if (!map.has(subject)) map.set(subject, []);
      map.get(subject).push(note);
    }

    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0], "fa"))
      .map(([subject, notes]) => ({ subject, notes }));
  }

  function createFolderCard(subject, count) {
    const card = createEl("button", "folder-card");
    card.type = "button";
    card.addEventListener("click", () => {
      state.selectedNoteFolder = subject;
      renderContent();
    });

    const iconWrap = createEl("div", "folder-icon-wrap", "📁");
    iconWrap.setAttribute("aria-hidden", "true");
    card.appendChild(iconWrap);

    const info = createEl("div", "folder-info");
    info.appendChild(createEl("h3", "folder-name", subject));
    info.appendChild(
      createEl("p", "folder-count", `${J.toPersianDigits(count)} جزوه`)
    );
    card.appendChild(info);

    const arrow = createEl("span", "folder-arrow", "←");
    arrow.setAttribute("aria-hidden", "true");
    card.appendChild(arrow);

    return card;
  }

  function renderNotesTab() {
    const folders = getGroupedNotesFolders();
    const query = J.toAsciiDigits(state.search).trim().toLowerCase();

    if (folders.length === 0) {
      renderEmptyBox(
        "هنوز جزوه‌ای ثبت نشده است",
        "موارد جدید پس از ثبت توسط ادمین در ربات تلگرام، در پوشه هر درس نمایش داده می‌شوند."
      );
      return;
    }

    // Inside a specific subject folder
    if (state.selectedNoteFolder !== null) {
      const currentFolder = folders.find((f) => f.subject === state.selectedNoteFolder);
      const notesInFolder = (currentFolder ? currentFolder.notes : []).filter((n) =>
        matchesSearch(n, query)
      );

      const header = createEl("div", "folder-header");
      const titleWrap = createEl("div", "folder-header-title");
      titleWrap.appendChild(createEl("h2", "", `📁 ${state.selectedNoteFolder}`));
      titleWrap.appendChild(
        createEl(
          "span",
          "badge badge-course",
          `${J.toPersianDigits(notesInFolder.length)} جزوه`
        )
      );
      header.appendChild(titleWrap);

      const backBtn = createEl("button", "back-btn", "🔙 بازگشت به پوشه‌ها");
      backBtn.type = "button";
      backBtn.addEventListener("click", () => {
        state.selectedNoteFolder = null;
        renderContent();
      });
      header.appendChild(backBtn);
      els.cardsContainer.appendChild(header);

      if (notesInFolder.length === 0) {
        renderEmptyBox(
          "موردی با این جستجو در این پوشه پیدا نشد",
          "عبارت جستجو را تغییر دهید یا به فهرست پوشه‌ها برگردید."
        );
        return;
      }

      const grid = createEl("div", "cards-grid");
      for (const note of notesInFolder) {
        grid.appendChild(buildNoteCard(note, false));
      }
      els.cardsContainer.appendChild(grid);
      return;
    }

    // Root folder view with optional search
    if (query) {
      const matchingFolders = folders.filter((f) =>
        J.toAsciiDigits(f.subject).toLowerCase().includes(query)
      );
      const matchingNotes = state.data.notes.filter((n) => matchesSearch(n, query));

      if (matchingFolders.length === 0 && matchingNotes.length === 0) {
        renderEmptyBox(
          "پوشه یا جزوه‌ای با این جستجو پیدا نشد",
          "عبارت جستجو را تغییر دهید."
        );
        return;
      }

      if (matchingFolders.length > 0) {
        els.cardsContainer.appendChild(createEl("h3", "section-subhead", "پوشه‌های مرتبط"));
        const folderGrid = createEl("div", "folders-grid");
        for (const f of matchingFolders) {
          folderGrid.appendChild(createFolderCard(f.subject, f.notes.length));
        }
        els.cardsContainer.appendChild(folderGrid);
      }

      if (matchingNotes.length > 0) {
        els.cardsContainer.appendChild(createEl("h3", "section-subhead", "جزوه‌های مرتبط"));
        const notesGrid = createEl("div", "cards-grid");
        for (const note of matchingNotes) {
          notesGrid.appendChild(buildNoteCard(note, true));
        }
        els.cardsContainer.appendChild(notesGrid);
      }
      return;
    }

    const folderGrid = createEl("div", "folders-grid");
    for (const f of folders) {
      folderGrid.appendChild(createFolderCard(f.subject, f.notes.length));
    }
    els.cardsContainer.appendChild(folderGrid);
  }

  function renderWeeklyClassesTab() {
    const query = J.toAsciiDigits(state.search).trim().toLowerCase();
    const todayWeekday = J.normalizeWeekday(J.getTodayTehranJalali().weekday);

    const filtered = state.data.classes.filter((item) => {
      if (state.selectedCourse !== "all" && (item.course || "").trim() !== state.selectedCourse) {
        return false;
      }
      return matchesSearch(item, query);
    });

    if (filtered.length === 0) {
      const isFiltered = Boolean(query) || state.selectedCourse !== "all";
      renderEmptyBox(
        isFiltered ? "کلاسی با این فیلتر پیدا نشد" : "هنوز ساعت کلاسی ثبت نشده است",
        isFiltered
          ? "عبارت جستجو یا فیلتر درس را تغییر دهید."
          : "برنامه هفتگی کلاس‌ها پس از ثبت توسط ادمین در ربات تلگرام، اینجا نمایش داده می‌شود."
      );
      return;
    }

    const grid = createEl("div", "cards-grid");
    for (const item of filtered) {
      grid.appendChild(buildWeeklyClassCard(item, todayWeekday));
    }
    els.cardsContainer.appendChild(grid);
  }

  function renderMakeupsTab() {
    const query = J.toAsciiDigits(state.search).trim().toLowerCase();
    const todayJdn = J.getTodayTehranJalali().jdn;

    const filtered = state.data.makeups.filter((item) => {
      if (state.selectedCourse !== "all" && (item.course || "").trim() !== state.selectedCourse) {
        return false;
      }
      if (state.upcomingOnly) {
        const parsed = J.parseJalaliDate(item.date);
        if (parsed && parsed.jdn < todayJdn) {
          return false;
        }
      }
      return matchesSearch(item, query);
    });

    if (filtered.length === 0) {
      const isFiltered = Boolean(query) || state.selectedCourse !== "all" || state.upcomingOnly;
      renderEmptyBox(
        isFiltered ? "کلاس جبرانی با این فیلتر پیدا نشد" : "هیچ کلاس جبرانی ثبت نشده است",
        isFiltered
          ? "عبارت جستجو یا فیلتر درس را تغییر دهید."
          : "کلاس‌های جبرانی جدید پس از ثبت توسط ادمین در ربات تلگرام، اینجا نمایش داده می‌شوند."
      );
      return;
    }

    const grid = createEl("div", "cards-grid");
    for (const item of filtered) {
      grid.appendChild(buildMakeupCard(item, todayJdn));
    }
    els.cardsContainer.appendChild(grid);
  }

  function buildNoteCard(item, showFolderBadge) {
    const card = createEl("article", "card");
    const header = createEl("div", "card-header");
    const badges = createEl("div", "badges-row");

    if (showFolderBadge) {
      badges.appendChild(createEl("span", "badge badge-course", `📁 ${getSubjectName(item)}`));
    }

    const kindLabel =
      item.kind === "file"
        ? `فایل${item.fileSize ? ` • ${formatBytes(item.fileSize)}` : ""}`
        : "لینک خارجی";
    badges.appendChild(createEl("span", "badge badge-file", kindLabel));
    header.appendChild(badges);
    card.appendChild(header);

    card.appendChild(createEl("h3", "card-title", item.title || "جزوه بدون عنوان"));

    if (item.fileName) {
      const meta = createEl("div", "meta-list");
      meta.appendChild(createEl("div", "meta-item", `📎 نام فایل: ${item.fileName}`));
      card.appendChild(meta);
    }

    if (item.description) {
      card.appendChild(createEl("p", "card-description", item.description));
    }

    if (item.url && isSafeUrl(item.url)) {
      const actions = createEl("div", "card-actions");
      const link = createEl(
        "a",
        "btn btn-primary",
        item.kind === "file" ? "⬇️ دانلود جزوه" : "🔗 مشاهده جزوه"
      );
      link.href = item.url;
      if (item.kind === "file" && item.fileName) {
        link.setAttribute("download", item.fileName);
      } else {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
      actions.appendChild(link);
      card.appendChild(actions);
    }

    return card;
  }

  function createLocationMeta(location) {
    const row = createEl("div", "meta-item");
    if (isSafeUrl(location) && /^https?:\/\//i.test(location.trim())) {
      row.appendChild(document.createTextNode("📍 مکان: "));
      const link = createEl("a", "meta-link", "لینک ورود به کلاس");
      link.href = location.trim();
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      row.appendChild(link);
    } else {
      row.textContent = `📍 مکان: ${location}`;
    }
    return row;
  }

  function buildWeeklyClassCard(item, todayWeekday) {
    const weekday =
      J.normalizeWeekday(item.weekday) || J.getWeekdayFromJalali(item.date) || "نامشخص";
    const isToday = Boolean(todayWeekday && weekday === todayWeekday);

    const card = createEl("article", isToday ? "card card-is-today" : "card");
    const header = createEl("div", "card-header");
    const badges = createEl("div", "badges-row");

    if (item.course) {
      badges.appendChild(createEl("span", "badge badge-course", item.course));
    }
    badges.appendChild(createEl("span", "badge badge-weekly", "🔁 برنامه هفتگی"));
    if (isToday) {
      badges.appendChild(createEl("span", "badge badge-today", "امروز"));
    }

    header.appendChild(badges);
    card.appendChild(header);

    card.appendChild(createEl("h3", "card-title", item.title || "جلسه هفتگی"));

    const dateBox = createEl("div", "date-box");
    dateBox.appendChild(createEl("span", "date-main", `📅 هر ${weekday}`));

    if (item.startTime) {
      const timeRange = item.endTime
        ? `${J.toPersianDigits(item.startTime)} تا ${J.toPersianDigits(item.endTime)}`
        : J.toPersianDigits(item.startTime);
      dateBox.appendChild(createEl("span", "time-main", `⏰ ${timeRange}`));
    }
    card.appendChild(dateBox);

    const meta = createEl("div", "meta-list");
    if (item.location) {
      meta.appendChild(createLocationMeta(item.location));
    }
    if (item.instructor) {
      meta.appendChild(createEl("div", "meta-item", `👨‍🏫 استاد: ${item.instructor}`));
    }
    if (meta.childElementCount > 0) {
      card.appendChild(meta);
    }

    if (item.description) {
      card.appendChild(createEl("p", "card-description", item.description));
    }

    return card;
  }

  function buildMakeupCard(item, todayJdn) {
    const parsed = J.parseJalaliDate(item.date);
    let statusKind = "unknown";
    if (parsed) {
      if (parsed.jdn === todayJdn) statusKind = "today";
      else if (parsed.jdn > todayJdn) statusKind = "upcoming";
      else statusKind = "past";
    }

    const cardClasses = ["card"];
    if (statusKind === "today") cardClasses.push("card-is-today");
    if (statusKind === "past") cardClasses.push("card-is-past");

    const card = createEl("article", cardClasses.join(" "));
    const header = createEl("div", "card-header");
    const badges = createEl("div", "badges-row");

    if (item.course) {
      badges.appendChild(createEl("span", "badge badge-course", item.course));
    }
    badges.appendChild(createEl("span", "badge badge-makeup", "جبرانی"));
    if (statusKind === "today") {
      badges.appendChild(createEl("span", "badge badge-today", "امروز"));
    } else if (statusKind === "upcoming") {
      badges.appendChild(createEl("span", "badge badge-upcoming", "پیش‌رو"));
    } else if (statusKind === "past") {
      badges.appendChild(createEl("span", "badge badge-past", "برگزار شده"));
    }

    header.appendChild(badges);
    card.appendChild(header);

    card.appendChild(createEl("h3", "card-title", item.title || "کلاس جبرانی"));

    const weekday = item.weekday || (parsed ? parsed.weekday : "");
    const displayDate = parsed
      ? J.toPersianDigits(parsed.normalized)
      : J.toPersianDigits(item.date || "");

    const dateBox = createEl("div", "date-box");
    dateBox.appendChild(
      createEl("span", "date-main", `📅 ${weekday ? `${weekday} ` : ""}${displayDate}`)
    );

    if (item.startTime) {
      const timeRange = item.endTime
        ? `${J.toPersianDigits(item.startTime)} تا ${J.toPersianDigits(item.endTime)}`
        : J.toPersianDigits(item.startTime);
      dateBox.appendChild(createEl("span", "time-main", `⏰ ${timeRange}`));
    }
    card.appendChild(dateBox);

    const meta = createEl("div", "meta-list");
    if (item.location) {
      meta.appendChild(createLocationMeta(item.location));
    }
    if (item.instructor) {
      meta.appendChild(createEl("div", "meta-item", `👨‍🏫 استاد: ${item.instructor}`));
    }
    if (meta.childElementCount > 0) {
      card.appendChild(meta);
    }

    if (item.description) {
      card.appendChild(createEl("p", "card-description", item.description));
    }

    return card;
  }

  function bindEvents() {
    els.tabButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        setActiveTab(btn.dataset.tab, true);
      });
    });

    window.addEventListener("hashchange", () => {
      setActiveTab(getTabFromHash(), false);
    });

    els.searchInput.addEventListener("input", (e) => {
      state.search = e.target.value;
      renderContent();
    });

    els.upcomingCheckbox.addEventListener("change", (e) => {
      state.upcomingOnly = e.target.checked;
      renderContent();
    });

    els.refreshBtn.addEventListener("click", () => {
      loadData();
    });
  }

  function init() {
    initBranding();
    initTheme();
    bindEvents();
    setActiveTab(getTabFromHash(), false);
    loadData();
  }

  document.addEventListener("DOMContentLoaded", init);
})();

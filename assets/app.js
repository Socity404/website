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
    upcomingOnly: false,
    data: {
      updatedAt: null,
      notes: [],
      classes: [],
      makeups: []
    }
  };

  // DOM references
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
    const prefersDark =
      window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const theme = saved || (prefersDark ? "dark" : "light");
    applyTheme(theme);

    els.themeToggle.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme") || "light";
      const next = current === "dark" ? "light" : "dark";
      applyTheme(next);
      localStorage.setItem("portal_theme", next);
    });
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    els.themeToggle.textContent = theme === "dark" ? "☀️ روشن" : "🌙 تیره";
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

    els.tabButtons.forEach((btn) => {
      const selected = btn.dataset.tab === tabKey;
      btn.setAttribute("aria-selected", selected ? "true" : "false");
    });

    if (tabKey === "notes") {
      els.upcomingWrap.classList.add("hidden");
    } else {
      els.upcomingWrap.classList.remove("hidden");
    }

    if (updateHash) {
      history.replaceState(null, "", `#${tabKey}`);
    }

    renderCourseFilters();
    renderCards();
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
        classes: Array.isArray(json.classes) ? [...json.classes].sort(J.compareItemsByDateAsc) : [],
        makeups: Array.isArray(json.makeups) ? [...json.makeups].sort(J.compareItemsByDateAsc) : []
      };

      els.countNotes.textContent = J.toPersianDigits(state.data.notes.length);
      els.countClasses.textContent = J.toPersianDigits(state.data.classes.length);
      els.countMakeups.textContent = J.toPersianDigits(state.data.makeups.length);

      els.lastUpdated.textContent = state.data.updatedAt
        ? `آخرین بروزرسانی: ${J.formatIsoToTehranJalali(state.data.updatedAt)}`
        : "آخرین بروزرسانی: ثبت نشده";

      renderCourseFilters();
      renderCards();
    } catch (err) {
      els.errorBanner.textContent =
        "خطا در دریافت اطلاعات از سرور. لطفاً اتصال اینترنت را بررسی کرده و دوباره تلاش کنید.";
      els.errorBanner.classList.remove("hidden");
    } finally {
      els.refreshBtn.disabled = false;
    }
  }

  function renderCourseFilters() {
    const items = state.data[state.activeTab] || [];
    const courses = Array.from(
      new Set(items.map((item) => (item.course || "").trim()).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b, "fa"));

    els.courseFilters.replaceChildren();

    if (courses.length === 0) {
      return;
    }

    const allBtn = createFilterChip("همه دروس", "all");
    els.courseFilters.appendChild(allBtn);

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
      renderCards();
    });
    return btn;
  }

  function getFilteredItems() {
    const items = state.data[state.activeTab] || [];
    const query = J.toAsciiDigits(state.search).trim().toLowerCase();
    const todayJdn = J.getTodayTehranJalali().jdn;

    return items.filter((item) => {
      if (state.selectedCourse !== "all" && (item.course || "").trim() !== state.selectedCourse) {
        return false;
      }

      if (state.activeTab !== "notes" && state.upcomingOnly) {
        const parsed = J.parseJalaliDate(item.date);
        if (parsed && parsed.jdn < todayJdn) {
          return false;
        }
      }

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
    });
  }

  function createEl(tag, className, textContent) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (textContent !== undefined && textContent !== null) {
      el.textContent = textContent;
    }
    return el;
  }

  function getDateStatus(dateStr) {
    const parsed = J.parseJalaliDate(dateStr);
    if (!parsed) return { kind: "unknown", parsed: null };
    const todayJdn = J.getTodayTehranJalali().jdn;
    if (parsed.jdn === todayJdn) return { kind: "today", parsed };
    if (parsed.jdn > todayJdn) return { kind: "upcoming", parsed };
    return { kind: "past", parsed };
  }

  function renderCards() {
    const filtered = getFilteredItems();
    els.cardsContainer.replaceChildren();

    if (filtered.length === 0) {
      const empty = createEl("div", "state-box");
      const titles = {
        notes: "هنوز جزوه‌ای ثبت نشده است",
        classes: "هنوز کلاسی در برنامه ثبت نشده است",
        makeups: "هیچ کلاس جبرانی ثبت نشده است"
      };
      const isFiltered = state.search || state.selectedCourse !== "all" || state.upcomingOnly;
      empty.appendChild(
        createEl("h3", "", isFiltered ? "موردی با این فیلتر پیدا نشد" : titles[state.activeTab])
      );
      empty.appendChild(
        createEl(
          "p",
          "",
          isFiltered
            ? "عبارت جستجو یا فیلتر درس را تغییر دهید."
            : "موارد جدید پس از ثبت توسط ادمین در ربات تلگرام، اینجا نمایش داده می‌شوند."
        )
      );
      els.cardsContainer.appendChild(empty);
      return;
    }

    const grid = createEl("div", "cards-grid");

    for (const item of filtered) {
      if (state.activeTab === "notes") {
        grid.appendChild(buildNoteCard(item));
      } else {
        grid.appendChild(buildScheduleCard(item, state.activeTab === "makeups"));
      }
    }

    els.cardsContainer.appendChild(grid);
  }

  function buildNoteCard(item) {
    const card = createEl("article", "card");
    const header = createEl("div", "card-header");
    const badges = createEl("div", "badges-row");

    if (item.course) {
      badges.appendChild(createEl("span", "badge badge-course", item.course));
    }

    const kindLabel =
      item.kind === "file"
        ? `فایل${item.fileSize ? ` • ${formatBytes(item.fileSize)}` : ""}`
        : "لینک خارجی";
    badges.appendChild(createEl("span", "badge badge-file", kindLabel));
    header.appendChild(badges);
    card.appendChild(header);

    card.appendChild(createEl("h3", "card-title", item.title || "جزوه بدون عنوان"));

    const parsed = J.parseJalaliDate(item.date);
    const weekday = item.weekday || (parsed ? parsed.weekday : "");
    const displayDate = parsed ? J.toPersianDigits(parsed.normalized) : J.toPersianDigits(item.date || "");

    const dateBox = createEl("div", "date-box");
    dateBox.appendChild(
      createEl("span", "date-main", `📅 ${weekday ? `${weekday} ` : ""}${displayDate}`)
    );
    card.appendChild(dateBox);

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

  function buildScheduleCard(item, isMakeup) {
    const status = getDateStatus(item.date);
    const cardClasses = ["card"];
    if (status.kind === "today") cardClasses.push("card-is-today");
    if (status.kind === "past") cardClasses.push("card-is-past");

    const card = createEl("article", cardClasses.join(" "));
    const header = createEl("div", "card-header");
    const badges = createEl("div", "badges-row");

    if (item.course) {
      badges.appendChild(createEl("span", "badge badge-course", item.course));
    }
    if (isMakeup) {
      badges.appendChild(createEl("span", "badge badge-makeup", "جبرانی"));
    }
    if (status.kind === "today") {
      badges.appendChild(createEl("span", "badge badge-today", "امروز"));
    } else if (status.kind === "upcoming") {
      badges.appendChild(createEl("span", "badge badge-upcoming", "پیش‌رو"));
    } else if (status.kind === "past") {
      badges.appendChild(createEl("span", "badge badge-past", "برگزار شده"));
    }

    header.appendChild(badges);
    card.appendChild(header);

    card.appendChild(
      createEl("h3", "card-title", item.title || (isMakeup ? "کلاس جبرانی" : "جلسه کلاس"))
    );

    const weekday = item.weekday || (status.parsed ? status.parsed.weekday : "");
    const displayDate = status.parsed
      ? J.toPersianDigits(status.parsed.normalized)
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
      meta.appendChild(createEl("div", "meta-item", `📍 مکان: ${item.location}`));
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
      renderCards();
    });

    els.upcomingCheckbox.addEventListener("change", (e) => {
      state.upcomingOnly = e.target.checked;
      renderCards();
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

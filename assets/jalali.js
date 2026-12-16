/**
 * Pure JavaScript Jalali (Shamsi) calendar, Iranian weekday, and sorting utilities.
 */
(function (global) {
  "use strict";

  const PERSIAN_DIGITS = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];
  const WEEKDAYS_BY_JDN_MOD7 = [
    "دوشنبه",
    "سه‌شنبه",
    "چهارشنبه",
    "پنجشنبه",
    "جمعه",
    "شنبه",
    "یکشنبه"
  ];
  const IRANIAN_WEEKDAYS = [
    "شنبه",
    "یکشنبه",
    "دوشنبه",
    "سه‌شنبه",
    "چهارشنبه",
    "پنجشنبه",
    "جمعه"
  ];
  const JALALI_MONTHS = [
    "فروردین",
    "اردیبهشت",
    "خرداد",
    "تیر",
    "مرداد",
    "شهریور",
    "مهر",
    "آبان",
    "آذر",
    "دی",
    "بهمن",
    "اسفند"
  ];

  // Standard Kazimierz Borkowski / Jalaali break years
  const BREAKS = [
    -61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097,
    2192, 2262, 2324, 2394, 2456, 3178
  ];

  function div(a, b) {
    return ~~(a / b);
  }

  function mod(a, b) {
    return a - ~~(a / b) * b;
  }

  function jalCal(jy) {
    const bl = BREAKS.length;
    const gy = jy + 621;
    let leapJ = -14;
    let jp = BREAKS[0];
    let jm;
    let jump = 0;

    if (jy < jp || jy >= BREAKS[bl - 1]) {
      throw new Error("Invalid Jalali year: " + jy);
    }

    for (let i = 1; i < bl; i += 1) {
      jm = BREAKS[i];
      jump = jm - jp;
      if (jy < jm) break;
      leapJ = leapJ + div(jump, 33) * 8 + div(mod(jump, 33), 4);
      jp = jm;
    }

    let n = jy - jp;
    leapJ = leapJ + div(n, 33) * 8 + div(mod(n, 33) + 3, 4);
    if (mod(jump, 33) === 4 && jump - n === 4) {
      leapJ += 1;
    }

    const leapG = div(gy, 4) - div((div(gy, 100) + 1) * 3, 4) - 150;
    const march = 20 + leapJ - leapG;

    if (jump - n < 6) {
      n = n - jump + div(jump + 4, 33) * 33;
    }
    let leap = mod(mod(n + 1, 33) - 1, 4);
    if (leap === -1) {
      leap = 4;
    }

    return { leap, gy, march };
  }

  function g2d(gy, gm, gd) {
    let d =
      div((gy + div(gm - 8, 6) + 100100) * 1461, 4) +
      div(153 * mod(gm + 9, 12) + 2, 5) +
      gd -
      34840408;
    d = d - div(div(gy + 100100 + div(gm - 8, 6), 100) * 3, 4) + 752;
    return d;
  }

  function d2g(jdn) {
    let j = 4 * jdn + 139361631;
    j = j + div(div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
    const i = div(mod(j, 1461), 4) * 5 + 308;
    const gd = div(mod(i, 153), 5) + 1;
    const gm = mod(div(i, 153), 12) + 1;
    const gy = div(j, 1461) - 100100 + div(8 - gm, 6);
    return { gy, gm, gd };
  }

  function j2d(jy, jm, jd) {
    const r = jalCal(jy);
    return g2d(r.gy, 3, r.march) + (jm - 1) * 31 - div(jm, 7) * (jm - 7) + jd - 1;
  }

  function d2j(jdn) {
    const gy = d2g(jdn).gy;
    let jy = gy - 621;
    const r = jalCal(jy);
    const jdn1f = g2d(gy, 3, r.march);
    let k = jdn - jdn1f;

    if (k >= 0) {
      if (k <= 185) {
        return {
          jy,
          jm: 1 + div(k, 31),
          jd: mod(k, 31) + 1
        };
      }
      k -= 186;
    } else {
      jy -= 1;
      k += 179;
      if (r.leap === 1) {
        k += 1;
      }
    }

    return {
      jy,
      jm: 7 + div(k, 30),
      jd: mod(k, 30) + 1
    };
  }

  function isLeapJalaliYear(jy) {
    return jalCal(jy).leap === 0;
  }

  function jalaliMonthLength(jy, jm) {
    if (jm <= 6) return 31;
    if (jm <= 11) return 30;
    return isLeapJalaliYear(jy) ? 30 : 29;
  }

  function isValidJalaliDate(jy, jm, jd) {
    return (
      Number.isInteger(jy) &&
      Number.isInteger(jm) &&
      Number.isInteger(jd) &&
      jy >= 1300 &&
      jy <= 1599 &&
      jm >= 1 &&
      jm <= 12 &&
      jd >= 1 &&
      jd <= jalaliMonthLength(jy, jm)
    );
  }

  function toAsciiDigits(input) {
    return String(input || "")
      .replace(/[۰-۹]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0))
      .replace(/[٠-٩]/g, (ch) => String(ch.charCodeAt(0) - 0x0660));
  }

  function toPersianDigits(input) {
    return String(input ?? "").replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)]);
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function parseJalaliDate(dateStr) {
    const ascii = toAsciiDigits(dateStr).trim().replace(/[-.]/g, "/");
    const match = ascii.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
    if (!match) return null;

    const jy = Number(match[1]);
    const jm = Number(match[2]);
    const jd = Number(match[3]);
    if (!isValidJalaliDate(jy, jm, jd)) return null;

    const jdn = j2d(jy, jm, jd);
    const weekday = WEEKDAYS_BY_JDN_MOD7[mod(jdn, 7)];
    const normalized = `${jy}/${pad2(jm)}/${pad2(jd)}`;
    return {
      jy,
      jm,
      jd,
      jdn,
      weekday,
      monthName: JALALI_MONTHS[jm - 1],
      normalized
    };
  }

  function normalizeWeekday(raw) {
    if (!raw || typeof raw !== "string") return "";
    const cleaned = raw
      .trim()
      .replace(/ي/g, "ی")
      .replace(/ك/g, "ک")
      .replace(/[\u200c\s]+/g, "");

    const map = {
      شنبه: "شنبه",
      یکشنبه: "یکشنبه",
      دوشنبه: "دوشنبه",
      سه‌شنبه: "سه‌شنبه",
      سهشنبه: "سه‌شنبه",
      چهارشنبه: "چهارشنبه",
      پنجشنبه: "پنجشنبه",
      جمعه: "جمعه"
    };
    return map[cleaned] || "";
  }

  function getWeekdayOrder(weekday) {
    const norm = normalizeWeekday(weekday);
    const idx = IRANIAN_WEEKDAYS.indexOf(norm);
    return idx === -1 ? 99 : idx;
  }

  function getWeekdayFromJalali(dateStr) {
    const parsed = parseJalaliDate(dateStr);
    return parsed ? parsed.weekday : "";
  }

  function getTodayTehranJalali() {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Tehran",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    });
    const parts = formatter.formatToParts(now);
    const gy = Number(parts.find((p) => p.type === "year").value);
    const gm = Number(parts.find((p) => p.type === "month").value);
    const gd = Number(parts.find((p) => p.type === "day").value);

    const jdn = g2d(gy, gm, gd);
    const { jy, jm, jd } = d2j(jdn);
    const weekday = WEEKDAYS_BY_JDN_MOD7[mod(jdn, 7)];
    return {
      jy,
      jm,
      jd,
      jdn,
      weekday,
      monthName: JALALI_MONTHS[jm - 1],
      normalized: `${jy}/${pad2(jm)}/${pad2(jd)}`
    };
  }

  function formatIsoToTehranJalali(isoString) {
    if (!isoString) return "";
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return "";

    const dtf = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Tehran",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    });
    const parts = dtf.formatToParts(date);
    const get = (t) => parts.find((p) => p.type === t)?.value || "00";
    const jdn = g2d(Number(get("year")), Number(get("month")), Number(get("day")));
    const { jy, jm, jd } = d2j(jdn);
    const weekday = WEEKDAYS_BY_JDN_MOD7[mod(jdn, 7)];
    return toPersianDigits(
      `${weekday} ${jy}/${pad2(jm)}/${pad2(jd)} ساعت ${get("hour")}:${get("minute")}`
    );
  }

  function timeToMinutes(timeStr) {
    const ascii = toAsciiDigits(timeStr).trim();
    const match = ascii.match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return 9999;
    return Number(match[1]) * 60 + Number(match[2]);
  }

  function compareWeeklyClasses(a, b) {
    const wa = normalizeWeekday(a?.weekday) || getWeekdayFromJalali(a?.date);
    const wb = normalizeWeekday(b?.weekday) || getWeekdayFromJalali(b?.date);
    const oa = getWeekdayOrder(wa);
    const ob = getWeekdayOrder(wb);
    if (oa !== ob) return oa - ob;

    const ta = timeToMinutes(a?.startTime);
    const tb = timeToMinutes(b?.startTime);
    if (ta !== tb) return ta - tb;

    return String(a?.course || "").localeCompare(String(b?.course || ""), "fa");
  }

  function compareItemsByDateAsc(a, b) {
    const pa = parseJalaliDate(a?.date);
    const pb = parseJalaliDate(b?.date);
    const da = pa ? pa.jdn : Number.MAX_SAFE_INTEGER;
    const db = pb ? pb.jdn : Number.MAX_SAFE_INTEGER;
    if (da !== db) return da - db;

    const ta = timeToMinutes(a?.startTime);
    const tb = timeToMinutes(b?.startTime);
    if (ta !== tb) return ta - tb;

    return String(a?.course || "").localeCompare(String(b?.course || ""), "fa");
  }

  function compareMakeupsByStatusAsc(a, b, referenceJdn) {
    const todayJdn = Number.isFinite(referenceJdn)
      ? referenceJdn
      : getTodayTehranJalali().jdn;
    const pa = parseJalaliDate(a?.date);
    const pb = parseJalaliDate(b?.date);
    const isPastA = Boolean(pa && pa.jdn < todayJdn);
    const isPastB = Boolean(pb && pb.jdn < todayJdn);

    if (isPastA !== isPastB) {
      return isPastA ? 1 : -1;
    }

    return compareItemsByDateAsc(a, b);
  }

  function compareAnnouncements(a, b) {
    const pinnedA = a?.pinned ? 1 : 0;
    const pinnedB = b?.pinned ? 1 : 0;
    if (pinnedA !== pinnedB) return pinnedB - pinnedA;

    const pa = Date.parse(a?.pinnedAt || "") || 0;
    const pb = Date.parse(b?.pinnedAt || "") || 0;
    if (pinnedA && pa !== pb) return pb - pa;

    const ca = Date.parse(a?.createdAt || "") || 0;
    const cb = Date.parse(b?.createdAt || "") || 0;
    if (ca !== cb) return cb - ca;

    return String(a?.text || a?.title || "").localeCompare(String(b?.text || b?.title || ""), "fa");
  }

  function compareNotesByDateDesc(a, b) {
    const ca = Date.parse(a?.createdAt || "") || 0;
    const cb = Date.parse(b?.createdAt || "") || 0;
    if (ca !== cb) return cb - ca;

    const pa = parseJalaliDate(a?.date);
    const pb = parseJalaliDate(b?.date);
    const da = pa ? pa.jdn : 0;
    const db = pb ? pb.jdn : 0;
    if (da !== db) return db - da;

    return String(a?.title || "").localeCompare(String(b?.title || ""), "fa");
  }

  global.JalaliUtils = {
    IRANIAN_WEEKDAYS,
    JALALI_MONTHS,
    toAsciiDigits,
    toPersianDigits,
    parseJalaliDate,
    normalizeWeekday,
    getWeekdayOrder,
    getWeekdayFromJalali,
    getTodayTehranJalali,
    formatIsoToTehranJalali,
    compareWeeklyClasses,
    compareItemsByDateAsc,
    compareMakeupsByStatusAsc,
    compareAnnouncements,
    compareNotesByDateDesc
  };
})(window);

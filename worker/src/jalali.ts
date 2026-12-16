export interface ParsedJalali {
  jy: number;
  jm: number;
  jd: number;
  jdn: number;
  weekday: string;
  normalized: string;
}

export interface ParsedTimeRange {
  startTime: string;
  endTime: string;
}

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
export const IRANIAN_WEEKDAYS = [
  "شنبه",
  "یکشنبه",
  "دوشنبه",
  "سه‌شنبه",
  "چهارشنبه",
  "پنجشنبه",
  "جمعه"
] as const;

const BREAKS = [
  -61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097,
  2192, 2262, 2324, 2394, 2456, 3178
];

function div(a: number, b: number): number {
  return ~~(a / b);
}

function mod(a: number, b: number): number {
  return a - ~~(a / b) * b;
}

function jalCal(jy: number): { leap: number; gy: number; march: number } {
  const bl = BREAKS.length;
  const gy = jy + 621;
  let leapJ = -14;
  let jp = BREAKS[0];
  let jm = 0;
  let jump = 0;

  if (jy < jp || jy >= BREAKS[bl - 1]) {
    throw new Error(`Invalid Jalali year: ${jy}`);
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

function g2d(gy: number, gm: number, gd: number): number {
  let d =
    div((gy + div(gm - 8, 6) + 100100) * 1461, 4) +
    div(153 * mod(gm + 9, 12) + 2, 5) +
    gd -
    34840408;
  d = d - div(div(gy + 100100 + div(gm - 8, 6), 100) * 3, 4) + 752;
  return d;
}

function d2g(jdn: number): { gy: number; gm: number; gd: number } {
  let j = 4 * jdn + 139361631;
  j = j + div(div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = div(mod(j, 1461), 4) * 5 + 308;
  const gd = div(mod(i, 153), 5) + 1;
  const gm = mod(div(i, 153), 12) + 1;
  const gy = div(j, 1461) - 100100 + div(8 - gm, 6);
  return { gy, gm, gd };
}

function j2d(jy: number, jm: number, jd: number): number {
  const r = jalCal(jy);
  return g2d(r.gy, 3, r.march) + (jm - 1) * 31 - div(jm, 7) * (jm - 7) + jd - 1;
}

function d2j(jdn: number): { jy: number; jm: number; jd: number } {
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

function jalaliMonthLength(jy: number, jm: number): number {
  if (jm <= 6) return 31;
  if (jm <= 11) return 30;
  return jalCal(jy).leap === 0 ? 30 : 29;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function toAsciiDigits(input: string): string {
  return input
    .replace(/[۰-۹]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (ch) => String(ch.charCodeAt(0) - 0x0660));
}

export function toPersianDigits(input: string | number): string {
  return String(input).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)]);
}

export function parseJalaliDate(input: string): ParsedJalali | null {
  const ascii = toAsciiDigits(input).trim().replace(/[-.]/g, "/");
  const match = ascii.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (!match) return null;

  const jy = Number(match[1]);
  const jm = Number(match[2]);
  const jd = Number(match[3]);

  if (jy < 1300 || jy > 1599 || jm < 1 || jm > 12) return null;
  if (jd < 1 || jd > jalaliMonthLength(jy, jm)) return null;

  const jdn = j2d(jy, jm, jd);
  const weekday = WEEKDAYS_BY_JDN_MOD7[mod(jdn, 7)];
  return {
    jy,
    jm,
    jd,
    jdn,
    weekday,
    normalized: `${jy}/${pad2(jm)}/${pad2(jd)}`
  };
}

export function normalizeWeekday(input?: string): string {
  if (!input) return "";
  const cleaned = input
    .trim()
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[\u200c\s]+/g, "");

  const map: Record<string, string> = {
    شنبه: "شنبه",
    یکشنبه: "یکشنبه",
    دوشنبه: "دوشنبه",
    سه‌شنبه: "سه‌شنبه",
    سهشنبه: "سه‌شنبه",
    چهارشنبه: "چهارشنبه",
    پنجشنبه: "پنجشنبه",
    جمعه: "جمعه"
  };

  if (map[cleaned]) return map[cleaned];

  const parsedDate = parseJalaliDate(input);
  return parsedDate ? parsedDate.weekday : "";
}

export function getWeekdayOrder(weekday?: string): number {
  const norm = normalizeWeekday(weekday);
  const idx = IRANIAN_WEEKDAYS.indexOf(norm as (typeof IRANIAN_WEEKDAYS)[number]);
  return idx === -1 ? 99 : idx;
}

export function getOffsetTehranJalali(daysOffset = 0): ParsedJalali {
  const now = new Date();
  const dtf = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  const parts = dtf.formatToParts(now);
  const gy = Number(parts.find((p) => p.type === "year")?.value || "2026");
  const gm = Number(parts.find((p) => p.type === "month")?.value || "1");
  const gd = Number(parts.find((p) => p.type === "day")?.value || "1");

  const jdn = g2d(gy, gm, gd) + daysOffset;
  const { jy, jm, jd } = d2j(jdn);
  const weekday = WEEKDAYS_BY_JDN_MOD7[mod(jdn, 7)];
  return {
    jy,
    jm,
    jd,
    jdn,
    weekday,
    normalized: `${jy}/${pad2(jm)}/${pad2(jd)}`
  };
}

function normalizeSingleTime(raw: string): string | null {
  const cleaned = raw.trim();
  const match = cleaned.match(/^(\d{1,2})(?::(\d{1,2}))?$/);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = match[2] !== undefined ? Number(match[2]) : 0;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return `${pad2(hh)}:${pad2(mm)}`;
}

export function parseTimeRange(input: string): ParsedTimeRange | null {
  const ascii = toAsciiDigits(input)
    .trim()
    .replace(/\s*(?:تا|الی|to|–|—)\s*/gi, "-");

  const parts = ascii.split("-").map((s) => s.trim()).filter(Boolean);
  if (parts.length === 1) {
    const startTime = normalizeSingleTime(parts[0]);
    if (!startTime) return null;
    return { startTime, endTime: "" };
  }
  if (parts.length === 2) {
    const startTime = normalizeSingleTime(parts[0]);
    const endTime = normalizeSingleTime(parts[1]);
    if (!startTime || !endTime) return null;
    return { startTime, endTime };
  }
  return null;
}

export function timeToMinutes(timeStr?: string): number {
  if (!timeStr) return 9999;
  const ascii = toAsciiDigits(timeStr).trim();
  const match = ascii.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return 9999;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function compareWeeklyClasses(
  a: { weekday?: string; date?: string; startTime?: string; course?: string },
  b: { weekday?: string; date?: string; startTime?: string; course?: string }
): number {
  const wa = normalizeWeekday(a.weekday) || (a.date ? parseJalaliDate(a.date)?.weekday || "" : "");
  const wb = normalizeWeekday(b.weekday) || (b.date ? parseJalaliDate(b.date)?.weekday || "" : "");
  const oa = getWeekdayOrder(wa);
  const ob = getWeekdayOrder(wb);
  if (oa !== ob) return oa - ob;

  const ta = timeToMinutes(a.startTime);
  const tb = timeToMinutes(b.startTime);
  if (ta !== tb) return ta - tb;

  return String(a.course || "").localeCompare(String(b.course || ""), "fa");
}

export function compareItemsByDateAsc(
  a: { date?: string; startTime?: string; course?: string },
  b: { date?: string; startTime?: string; course?: string }
): number {
  const pa = a.date ? parseJalaliDate(a.date) : null;
  const pb = b.date ? parseJalaliDate(b.date) : null;
  const da = pa ? pa.jdn : Number.MAX_SAFE_INTEGER;
  const db = pb ? pb.jdn : Number.MAX_SAFE_INTEGER;
  if (da !== db) return da - db;

  const ta = timeToMinutes(a.startTime);
  const tb = timeToMinutes(b.startTime);
  if (ta !== tb) return ta - tb;

  return String(a.course || "").localeCompare(String(b.course || ""), "fa");
}

export function compareNotesByDateDesc(
  a: { date?: string; createdAt?: string; title?: string },
  b: { date?: string; createdAt?: string; title?: string }
): number {
  const ca = Date.parse(a.createdAt || "") || 0;
  const cb = Date.parse(b.createdAt || "") || 0;
  if (ca !== cb) return cb - ca;

  const pa = a.date ? parseJalaliDate(a.date) : null;
  const pb = b.date ? parseJalaliDate(b.date) : null;
  const da = pa ? pa.jdn : 0;
  const db = pb ? pb.jdn : 0;
  if (da !== db) return db - da;

  return String(a.title || "").localeCompare(String(b.title || ""), "fa");
}

export function compareAnnouncements(
  a: { pinned?: boolean; pinnedAt?: string; createdAt?: string; text?: string; title?: string },
  b: { pinned?: boolean; pinnedAt?: string; createdAt?: string; text?: string; title?: string }
): number {
  const pinnedA = a.pinned ? 1 : 0;
  const pinnedB = b.pinned ? 1 : 0;
  if (pinnedA !== pinnedB) return pinnedB - pinnedA;

  const pa = Date.parse(a.pinnedAt || "") || 0;
  const pb = Date.parse(b.pinnedAt || "") || 0;
  if (pinnedA && pa !== pb) return pb - pa;

  const ca = Date.parse(a.createdAt || "") || 0;
  const cb = Date.parse(b.createdAt || "") || 0;
  if (ca !== cb) return cb - ca;

  return String(a.text || a.title || "").localeCompare(String(b.text || b.title || ""), "fa");
}

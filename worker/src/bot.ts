import {
  commitSiteChanges,
  createGitBlobFromBytes,
  deleteFileFromRepo,
  getSiteData,
  updateSiteData
} from "./github";
import {
  IRANIAN_WEEKDAYS,
  getOffsetTehranJalali,
  normalizeWeekday,
  parseJalaliDate,
  parseTimeRange,
  toPersianDigits
} from "./jalali";
import {
  fetchUrlAndCreateGitBlob,
  sanitizeFileName
} from "./remote-file";
import {
  answerCallbackQuery,
  downloadTelegramFile,
  editMessageText,
  getTelegramFileInfo,
  sendMessage
} from "./telegram";
import type {
  AnnouncementItem,
  BatchEntry,
  BatchSession,
  ClassItem,
  FlowType,
  InlineKeyboardButton,
  InlineKeyboardMarkup,
  MakeupItem,
  NoteItem,
  PendingFileBlob,
  SiteData,
  TabKey,
  TelegramMessage,
  TelegramUpdate,
  WizardState
} from "./types";

const MAX_TELEGRAM_UPLOAD_BYTES = 19 * 1024 * 1024;
const STATE_TTL_SECONDS = 3600;
const BATCH_TTL_SECONDS = 7200;
const DELETE_PAGE_SIZE = 6;

const TAB_LABELS: Record<TabKey, string> = {
  notes: "جزوه‌ها",
  classes: "ساعت کلاس‌ها",
  makeups: "کلاس‌های جبرانی",
  announcements: "اعلانات"
};

function stateKey(userId: number): string {
  return `wizard:${userId}`;
}

function batchKey(userId: number): string {
  return `batch:${userId}`;
}

function makeShortId(prefix: "n" | "c" | "m" | "a"): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

function previewAnnouncementText(text: string, maxLen = 40): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (!oneLine) return "اعلان بدون متن";
  return oneLine.length > maxLen ? `${oneLine.slice(0, maxLen - 1)}…` : oneLine;
}

function isAdminUser(env: Env, userId?: number): boolean {
  if (!userId) return false;
  const allowed = (env.ADMIN_USER_IDS || "")
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return allowed.includes(String(userId));
}

function mainMenuMarkup(): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: "➕ افزودن جزوه", callback_data: "add:note" },
        { text: "➕ افزودن کلاس هفتگی", callback_data: "add:class" }
      ],
      [
        { text: "➕ افزودن جبرانی", callback_data: "add:makeup" },
        { text: "📢 افزودن اعلان", callback_data: "add:announcement" }
      ],
      [
        { text: "📦 افزودن دسته‌ای", callback_data: "batch:open" },
        { text: "📌 پین / لغو پین اعلان", callback_data: "pin_list:0" }
      ],
      [
        { text: "🗑 حذف مورد", callback_data: "del_menu" },
        { text: "📋 مشاهده لیست", callback_data: "list:all" }
      ],
      [{ text: "❓ راهنما", callback_data: "help" }]
    ]
  };
}

function batchPanelMarkup(count: number): InlineKeyboardMarkup {
  const rows: InlineKeyboardButton[][] = [
    [
      { text: "📁 + جزوه", callback_data: "batch_add:note" },
      { text: "🗓 + کلاس هفتگی", callback_data: "batch_add:class" }
    ],
    [
      { text: "🔄 + جبرانی", callback_data: "batch_add:makeup" },
      { text: "📢 + اعلان", callback_data: "batch_add:announcement" }
    ],
    [{ text: "📋 مشاهده صف", callback_data: "batch_view" }]
  ];

  if (count > 0) {
    rows.push([
      {
        text: `✅ ثبت و انتشار همه (${toPersianDigits(count)} مورد)`,
        callback_data: "batch_commit"
      }
    ]);
    rows.push([
      { text: "↩️ حذف آخرین مورد", callback_data: "batch_undo" },
      { text: "🗑 لغو کل صف", callback_data: "batch_clear" }
    ]);
  } else {
    rows.push([{ text: "🔙 بازگشت به منوی اصلی", callback_data: "menu" }]);
  }

  return { inline_keyboard: rows };
}

function cancelMarkup(withSkip = false): InlineKeyboardMarkup {
  const row: InlineKeyboardButton[] = [];
  if (withSkip) {
    row.push({ text: "⏭ رد شدن", callback_data: "skip" });
  }
  row.push({ text: "❌ انصراف", callback_data: "cancel" });
  return { inline_keyboard: [row] };
}

function chunkButtons(buttons: InlineKeyboardButton[], perRow = 2): InlineKeyboardButton[][] {
  const rows: InlineKeyboardButton[][] = [];
  for (let i = 0; i < buttons.length; i += perRow) {
    rows.push(buttons.slice(i, i + perRow));
  }
  return rows;
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

async function loadState(env: Env, userId: number): Promise<WizardState | null> {
  return env.BOT_STATE_KV.get<WizardState>(stateKey(userId), "json");
}

async function saveState(env: Env, userId: number, state: WizardState): Promise<void> {
  await env.BOT_STATE_KV.put(stateKey(userId), JSON.stringify(state), {
    expirationTtl: STATE_TTL_SECONDS
  });
}

async function clearState(env: Env, userId: number): Promise<void> {
  await env.BOT_STATE_KV.delete(stateKey(userId));
}

async function loadBatch(env: Env, userId: number): Promise<BatchSession | null> {
  return env.BOT_STATE_KV.get<BatchSession>(batchKey(userId), "json");
}

async function saveBatch(env: Env, userId: number, batch: BatchSession): Promise<void> {
  await env.BOT_STATE_KV.put(batchKey(userId), JSON.stringify(batch), {
    expirationTtl: BATCH_TTL_SECONDS
  });
}

async function clearBatch(env: Env, userId: number): Promise<void> {
  await env.BOT_STATE_KV.delete(batchKey(userId));
}

function collectSuggestions(
  data: SiteData,
  field: "course" | "instructor",
  batch?: BatchSession | null
): string[] {
  const batchItems = (batch?.entries || [])
    .filter((e) => e.kind !== "announcement")
    .map((e) => e.item);
  const all = [...batchItems, ...data.notes, ...data.classes, ...data.makeups];
  const seen = new Set<string>();
  for (const item of all) {
    const val = (item as unknown as Record<string, string | undefined>)[field]?.trim();
    if (val) seen.add(val);
    if (seen.size >= 8) break;
  }
  return Array.from(seen);
}

function formatHelpText(): string {
  return [
    "📖 راهنمای ربات مدیریت سایت دانشگاه",
    "",
    "1️⃣ اعلانات و پین کردن:",
    "با «📢 افزودن اعلان» یا دستور /announce <متن> می‌توانید اطلاعیه متنی بگذارید.",
    "با «📌 پین / لغو پین اعلان» یا دستور /pin <شناسه> هر اعلان ثبت‌شده را می‌توانید پین یا از حالت پین خارج کنید.",
    "",
    "2️⃣ افزودن دسته‌ای (چند مورد با یک رفرش سایت):",
    "روی دکمه «📦 افزودن دسته‌ای» بزنید تا چند جزوه/کلاس/جبرانی/اعلان را پشت‌سرهم به صف اضافه کنید و در پایان با یک دکمه همه را در ۱ کامیت منتشر کنید.",
    "",
    "3️⃣ ارسال چندخطی سریع (همه در ۱ کامیت):",
    "می‌توانید چند خط را همزمان در یک پیام بفرستید:",
    "کلاس | نام درس | عنوان | شنبه | 10:00-12:00 | مکان | استاد",
    "جبرانی | نام درس | عنوان | 1405/09/26 | 14:00-16:00 | مکان | استاد",
    "جزوه | نام درس | عنوان | https://example.com/file.pdf | توضیحات",
    "اعلان | متن اعلان",
    "اعلان پین | متن اعلان مهم",
    "",
    "4️⃣ لینک جزوه‌ها (دور زدن محدودیت ۱۹ مگابایت تلگرام):",
    "اگر در بخش جزوه لینک مستقیم فایل (تا ۴۵ مگابایت) بفرستید، ربات فایل را دانلود کرده و مستقیماً در مخزن گیت‌هاب آپلود می‌کند.",
    "",
    "5️⃣ دستورات دیگر:",
    "/announce <متن> — ثبت سریع اعلان",
    "/pin <شناسه> — پین یا لغو پین اعلان",
    "/batch — باز کردن پنل افزودن دسته‌ای",
    "/commit — انتشار موارد داخل صف دسته‌ای",
    "/list — مشاهده لیست موارد",
    "/del <شناسه> — حذف با شناسه",
    "/cancel — لغو مرحله فعلی"
  ].join("\n");
}

function formatBatchSummary(batch: BatchSession): string {
  if (batch.entries.length === 0) {
    return [
      "📦 پنل افزودن دسته‌ای",
      "تعداد موارد در صف: ۰",
      "",
      "با دکمه‌های زیر مورد جدید اضافه کنید یا یک پیام چندخطی بفرستید:",
      "کلاس | درس | عنوان | شنبه | 10:00-12:00 | مکان | استاد",
      "جبرانی | درس | عنوان | 1405/09/26 | 14:00-16:00 | مکان",
      "جزوه | درس | عنوان | https://... | توضیحات",
      "اعلان | متن اطلاعیه"
    ].join("\n");
  }

  const lines = [
    `📦 صف افزودن دسته‌ای (${toPersianDigits(batch.entries.length)} مورد آماده انتشار):`,
    ""
  ];

  batch.entries.forEach((entry, i) => {
    const num = toPersianDigits(i + 1);
    if (entry.kind === "note") {
      const icon = entry.item.kind === "file" ? "📎" : "🔗";
      lines.push(`${num}. 📁 جزوه [${entry.item.course}] ${entry.item.title} (${icon})`);
    } else if (entry.kind === "class") {
      const time = entry.item.endTime
        ? `${entry.item.startTime}-${entry.item.endTime}`
        : entry.item.startTime;
      lines.push(
        `${num}. 🗓 کلاس [${entry.item.course}] ${entry.item.title} — هر ${entry.item.weekday} (${toPersianDigits(time)})`
      );
    } else if (entry.kind === "makeup") {
      const time = entry.item.endTime
        ? `${entry.item.startTime}-${entry.item.endTime}`
        : entry.item.startTime;
      lines.push(
        `${num}. 🔄 جبرانی [${entry.item.course}] ${entry.item.title} — ${entry.item.weekday} ${toPersianDigits(entry.item.date)} (${toPersianDigits(time)})`
      );
    } else {
      const pinPrefix = entry.item.pinned ? "📌 " : "";
      lines.push(`${num}. 📢 اعلان ${pinPrefix}${previewAnnouncementText(entry.item.text, 45)}`);
    }
  });

  lines.push("");
  lines.push("می‌توانید مورد دیگری اضافه کنید یا «✅ ثبت و انتشار همه» را بزنید تا با ۱ کامیت منتشر شوند.");
  return lines.join("\n");
}

function formatSummaryList(data: SiteData): string {
  const lines: string[] = [];

  lines.push(`📁 جزوه‌ها (${toPersianDigits(data.notes.length)}):`);
  if (data.notes.length === 0) {
    lines.push("  — موردی ثبت نشده");
  } else {
    for (const n of data.notes.slice(0, 10)) {
      lines.push(`  • [پوشه: ${n.course}] ${n.title} (${n.id})`);
    }
    if (data.notes.length > 10) {
      lines.push(`  ... و ${toPersianDigits(data.notes.length - 10)} مورد دیگر`);
    }
  }

  lines.push("");
  lines.push(`🗓 ساعت کلاس‌های هفتگی (${toPersianDigits(data.classes.length)}):`);
  if (data.classes.length === 0) {
    lines.push("  — موردی ثبت نشده");
  } else {
    for (const c of data.classes.slice(0, 10)) {
      const time = c.endTime ? `${c.startTime}-${c.endTime}` : c.startTime;
      const day = normalizeWeekday(c.weekday) || (c.date ? parseJalaliDate(c.date)?.weekday || "" : "");
      lines.push(
        `  • [${c.course}] ${c.title} — هر ${day} (${toPersianDigits(time)}) (${c.id})`
      );
    }
    if (data.classes.length > 10) {
      lines.push(`  ... و ${toPersianDigits(data.classes.length - 10)} مورد دیگر`);
    }
  }

  lines.push("");
  lines.push(`🔄 کلاس‌های جبرانی (${toPersianDigits(data.makeups.length)}):`);
  if (data.makeups.length === 0) {
    lines.push("  — موردی ثبت نشده");
  } else {
    for (const m of data.makeups.slice(0, 10)) {
      const time = m.endTime ? `${m.startTime}-${m.endTime}` : m.startTime;
      lines.push(
        `  • [${m.course}] ${m.title} — ${m.weekday} ${toPersianDigits(m.date)} (${toPersianDigits(time)}) (${m.id})`
      );
    }
    if (data.makeups.length > 10) {
      lines.push(`  ... و ${toPersianDigits(data.makeups.length - 10)} مورد دیگر`);
    }
  }

  lines.push("");
  lines.push(`📢 اعلانات (${toPersianDigits(data.announcements.length)}):`);
  if (data.announcements.length === 0) {
    lines.push("  — اعلانی ثبت نشده");
  } else {
    for (const a of data.announcements.slice(0, 10)) {
      const pinPrefix = a.pinned ? "📌 " : "";
      lines.push(`  • ${pinPrefix}${previewAnnouncementText(a.text, 48)} (${a.id})`);
    }
    if (data.announcements.length > 10) {
      lines.push(`  ... و ${toPersianDigits(data.announcements.length - 10)} مورد دیگر`);
    }
  }

  return lines.join("\n");
}

function buildWeekdayMarkup(): InlineKeyboardMarkup {
  const rows = chunkButtons(
    IRANIAN_WEEKDAYS.map((day, idx) => ({
      text: `📅 ${day}`,
      callback_data: `wday:${idx}`
    })),
    2
  );
  rows.push([{ text: "❌ انصراف", callback_data: "cancel" }]);
  return { inline_keyboard: rows };
}

function buildDateMarkup(): InlineKeyboardMarkup {
  const offsets = [0, 1, 2];
  const labels = ["امروز", "فردا", "پس‌فردا"];

  const rows: InlineKeyboardButton[][] = offsets.map((offset, idx) => {
    const j = getOffsetTehranJalali(offset);
    return [
      {
        text: `📅 ${labels[idx]} (${j.weekday} ${toPersianDigits(j.normalized)})`,
        callback_data: `date:${offset}`
      }
    ];
  });

  rows.push([{ text: "❌ انصراف", callback_data: "cancel" }]);
  return { inline_keyboard: rows };
}

async function promptForStep(
  env: Env,
  chatId: number,
  userId: number,
  state: WizardState,
  data?: SiteData
): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN;

  switch (state.step) {
    case "course": {
      const [siteData, batch] = await Promise.all([
        data ? Promise.resolve(data) : getSiteData(env).then((r) => r.data),
        state.batchMode ? loadBatch(env, userId) : Promise.resolve(null)
      ]);
      const suggestions = collectSuggestions(siteData, "course", batch);
      state.suggestions = suggestions;
      await saveState(env, userId, state);

      const rows = chunkButtons(
        suggestions.map((name, idx) => ({ text: name, callback_data: `pick:${idx}` })),
        2
      );
      rows.push([{ text: "❌ انصراف", callback_data: "cancel" }]);

      const prefix = state.batchMode ? "📦 [صف دسته‌ای] " : "";
      const flowTitle =
        state.flow === "note"
          ? "افزودن جزوه"
          : state.flow === "class"
            ? "افزودن کلاس هفتگی"
            : "افزودن کلاس جبرانی";
      const fieldHint =
        state.flow === "note"
          ? "نام درس (پوشه جزوه) را وارد کنید (مثلاً: ساختمان داده):"
          : "نام درس را وارد کنید (مثلاً: ساختمان داده):";
      const hint = suggestions.length > 0 ? "\nیا یکی از درس‌های قبلی را انتخاب کنید:" : "";

      await sendMessage(token, chatId, `${prefix}📝 ${flowTitle}\n\nمرحله ۱: ${fieldHint}${hint}`, {
        inline_keyboard: rows
      });
      return;
    }

    case "title": {
      await saveState(env, userId, state);
      const canSkip = state.flow !== "note";
      const prompt =
        state.flow === "note"
          ? "مرحله ۲: عنوان جزوه را وارد کنید (مثلاً: فصل سوم - درخت‌ها):"
          : "مرحله ۲: عنوان کلاس را وارد کنید (مثلاً: جلسه تئوری / حل تمرین) یا «رد شدن» را بزنید:";
      await sendMessage(token, chatId, prompt, cancelMarkup(canSkip));
      return;
    }

    case "weekday": {
      await saveState(env, userId, state);
      await sendMessage(
        token,
        chatId,
        "مرحله ۳: روز هفته برگزاری کلاس هفتگی را انتخاب کنید (یا نام روز را تایپ کنید):",
        buildWeekdayMarkup()
      );
      return;
    }

    case "date": {
      await saveState(env, userId, state);
      await sendMessage(
        token,
        chatId,
        "مرحله ۳: تاریخ شمسی کلاس جبرانی را با فرمت YYYY/MM/DD وارد کنید (مثلاً: 1405/09/26)\nیا از گزینه‌های زیر انتخاب کنید (روز هفته خودکار محاسبه می‌شود):",
        buildDateMarkup()
      );
      return;
    }

    case "time": {
      await saveState(env, userId, state);
      await sendMessage(
        token,
        chatId,
        "مرحله ۴: ساعت برگزاری را وارد کنید (مثلاً: 10:00-12:00 یا 14-16):",
        cancelMarkup(false)
      );
      return;
    }

    case "location": {
      await saveState(env, userId, state);
      await sendMessage(
        token,
        chatId,
        "مرحله ۵: مکان یا لینک کلاس را وارد کنید (مثلاً: کلاس ۲۰۴) یا «رد شدن» را بزنید:",
        cancelMarkup(true)
      );
      return;
    }

    case "instructor": {
      const [siteData, batch] = await Promise.all([
        data ? Promise.resolve(data) : getSiteData(env).then((r) => r.data),
        state.batchMode ? loadBatch(env, userId) : Promise.resolve(null)
      ]);
      const suggestions = collectSuggestions(siteData, "instructor", batch);
      state.suggestions = suggestions;
      await saveState(env, userId, state);

      const rows = chunkButtons(
        suggestions.map((name, idx) => ({ text: name, callback_data: `pick:${idx}` })),
        2
      );
      rows.push([
        { text: "⏭ رد شدن", callback_data: "skip" },
        { text: "❌ انصراف", callback_data: "cancel" }
      ]);

      await sendMessage(
        token,
        chatId,
        "مرحله ۶: نام استاد را وارد کنید (یا انتخاب کنید / رد شدن):",
        { inline_keyboard: rows }
      );
      return;
    }

    case "description": {
      await saveState(env, userId, state);
      const stepLabel = state.flow === "note" ? "مرحله ۳" : "مرحله ۷";
      await sendMessage(
        token,
        chatId,
        `${stepLabel}: توضیحات اختیاری را بنویسید یا «رد شدن» را بزنید:`,
        cancelMarkup(true)
      );
      return;
    }

    case "attachment": {
      await saveState(env, userId, state);
      await sendMessage(
        token,
        chatId,
        "مرحله ۴ (آخر): فایل جزوه را بفرستید (تا ۱۹ مگابایت از تلگرام)\nیا لینک مستقیم دانلود فایل را ارسال کنید (تا ۴۵ مگابایت؛ ربات خودکار در گیت‌هاب آپلود می‌کند):",
        cancelMarkup(false)
      );
      return;
    }

    case "announcement_text": {
      await saveState(env, userId, state);
      const prefix = state.batchMode ? "📦 [صف دسته‌ای] " : "";
      await sendMessage(
        token,
        chatId,
        `${prefix}📢 افزودن اعلان جدید\n\nمرحله ۱: متن اعلان یا اطلاعیه را ارسال کنید (می‌تواند چندخطی باشد):`,
        cancelMarkup(false)
      );
      return;
    }

    case "announcement_pin": {
      await saveState(env, userId, state);
      await sendMessage(
        token,
        chatId,
        "مرحله ۲ (آخر): آیا این اعلان در بالای بخش اعلانات پین (سنجاق) شود؟",
        {
          inline_keyboard: [
            [
              { text: "📌 بله، پین شود", callback_data: "pin_choice:1" },
              { text: "📄 خیر، عادی ثبت شود", callback_data: "pin_choice:0" }
            ],
            [{ text: "❌ انصراف", callback_data: "cancel" }]
          ]
        }
      );
      return;
    }
  }
}

async function advanceAfterCourse(
  env: Env,
  chatId: number,
  userId: number,
  state: WizardState,
  courseName: string
): Promise<void> {
  state.draft.course = courseName;
  state.suggestions = undefined;
  state.step = "title";
  await promptForStep(env, chatId, userId, state);
}

async function advanceAfterTitle(
  env: Env,
  chatId: number,
  userId: number,
  state: WizardState,
  title: string
): Promise<void> {
  state.draft.title = title;
  if (state.flow === "note") {
    state.step = "description";
  } else if (state.flow === "class") {
    state.step = "weekday";
  } else {
    state.step = "date";
  }
  await promptForStep(env, chatId, userId, state);
}

async function advanceAfterWeekday(
  env: Env,
  chatId: number,
  userId: number,
  state: WizardState,
  rawWeekday: string
): Promise<void> {
  const weekday = normalizeWeekday(rawWeekday);
  if (!weekday) {
    await sendMessage(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      "❌ روز هفته نامعتبر است. لطفاً یکی از روزهای هفته را از دکمه‌ها انتخاب کنید یا نام روز را تایپ کنید (مثلاً: سه‌شنبه):",
      buildWeekdayMarkup()
    );
    return;
  }

  state.draft.weekday = weekday;
  state.step = "time";
  await promptForStep(env, chatId, userId, state);
}

async function advanceAfterDate(
  env: Env,
  chatId: number,
  userId: number,
  state: WizardState,
  rawDate: string
): Promise<void> {
  const parsed = parseJalaliDate(rawDate);
  if (!parsed) {
    await sendMessage(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      "❌ تاریخ نامعتبر است. لطفاً تاریخ شمسی معتبر با فرمت YYYY/MM/DD وارد کنید (مثلاً 1405/09/26):",
      buildDateMarkup()
    );
    return;
  }

  state.draft.date = parsed.normalized;
  state.draft.weekday = parsed.weekday;
  state.step = "time";
  await promptForStep(env, chatId, userId, state);
}

async function commitEntriesBatch(
  env: Env,
  entries: BatchEntry[],
  commitMessage: string
): Promise<void> {
  const blobs: PendingFileBlob[] = [];
  for (const entry of entries) {
    if (entry.kind === "note" && entry.blob) {
      blobs.push(entry.blob);
    }
  }

  await commitSiteChanges(
    env,
    (data) => {
      for (const entry of entries) {
        if (entry.kind === "note") data.notes.push(entry.item);
        else if (entry.kind === "class") data.classes.push(entry.item);
        else if (entry.kind === "makeup") data.makeups.push(entry.item);
        else data.announcements.push(entry.item);
      }
    },
    blobs,
    commitMessage
  );
}

async function enqueueOrCommitEntries(
  env: Env,
  chatId: number,
  userId: number,
  entries: BatchEntry[],
  useBatchQueue: boolean,
  extraNotices: string[] = []
): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN;

  if (useBatchQueue) {
    const batch = (await loadBatch(env, userId)) || {
      active: true,
      entries: [],
      updatedAt: Date.now()
    };
    batch.active = true;
    batch.entries.push(...entries);
    batch.updatedAt = Date.now();
    await saveBatch(env, userId, batch);

    const noticeText = extraNotices.length > 0 ? `\n${extraNotices.join("\n")}` : "";
    await sendMessage(
      token,
      chatId,
      `✅ ${toPersianDigits(entries.length)} مورد به صف اضافه شد!${noticeText}\n\n${formatBatchSummary(batch)}`,
      batchPanelMarkup(batch.entries.length)
    );
    return;
  }

  const label =
    entries.length === 1
      ? entries[0].kind === "announcement"
        ? `bot: add announcement ${entries[0].item.id}`
        : `bot: add ${entries[0].kind} ${entries[0].item.course}`
      : `bot: batch add ${entries.length} items`;

  await commitEntriesBatch(env, entries, label);

  const summaryLines = entries.map((e, idx) => {
    const prefix = entries.length > 1 ? `${toPersianDigits(idx + 1)}. ` : "";
    if (e.kind === "note") {
      return `${prefix}📁 [${e.item.course}] ${e.item.title} (${e.item.id})`;
    }
    if (e.kind === "class") {
      const t = e.item.endTime ? `${e.item.startTime}-${e.item.endTime}` : e.item.startTime;
      return `${prefix}🗓 [${e.item.course}] ${e.item.title} — هر ${e.item.weekday} (${toPersianDigits(t)}) (${e.item.id})`;
    }
    if (e.kind === "makeup") {
      const t = e.item.endTime ? `${e.item.startTime}-${e.item.endTime}` : e.item.startTime;
      return `${prefix}🔄 [${e.item.course}] ${e.item.title} — ${e.item.weekday} ${toPersianDigits(e.item.date)} (${toPersianDigits(t)}) (${e.item.id})`;
    }
    const pinPrefix = e.item.pinned ? "📌 " : "";
    return `${prefix}📢 ${pinPrefix}${previewAnnouncementText(e.item.text, 50)} (${e.item.id})`;
  });

  const noticeText = extraNotices.length > 0 ? `\n${extraNotices.join("\n")}` : "";
  await sendMessage(
    token,
    chatId,
    [
      `✅ ${toPersianDigits(entries.length)} مورد در ۱ کامیت با موفقیت ثبت شد!`,
      ...summaryLines,
      noticeText,
      "",
      "⏳ تغییرات تا حدود ۳۰ تا ۶۰ ثانیه روی سایت گیت‌هاب پیجز منتشر می‌شود."
    ]
      .filter(Boolean)
      .join("\n"),
    mainMenuMarkup()
  );
}

async function finalizeScheduleItem(
  env: Env,
  chatId: number,
  userId: number,
  state: WizardState
): Promise<void> {
  const isMakeup = state.flow === "makeup";
  await clearState(env, userId);

  if (isMakeup) {
    const newItem: MakeupItem = {
      id: makeShortId("m"),
      course: state.draft.course || "عمومی",
      title: state.draft.title || "کلاس جبرانی",
      date: state.draft.date || getOffsetTehranJalali(0).normalized,
      weekday: state.draft.weekday || getOffsetTehranJalali(0).weekday,
      startTime: state.draft.startTime || "08:00",
      ...(state.draft.endTime ? { endTime: state.draft.endTime } : {}),
      ...(state.draft.location ? { location: state.draft.location } : {}),
      ...(state.draft.instructor ? { instructor: state.draft.instructor } : {}),
      ...(state.draft.description ? { description: state.draft.description } : {}),
      createdAt: new Date().toISOString()
    };

    await enqueueOrCommitEntries(
      env,
      chatId,
      userId,
      [{ kind: "makeup", item: newItem }],
      Boolean(state.batchMode)
    );
    return;
  }

  const newClass: ClassItem = {
    id: makeShortId("c"),
    course: state.draft.course || "عمومی",
    title: state.draft.title || "کلاس هفتگی",
    weekday: state.draft.weekday || "شنبه",
    startTime: state.draft.startTime || "08:00",
    ...(state.draft.endTime ? { endTime: state.draft.endTime } : {}),
    ...(state.draft.location ? { location: state.draft.location } : {}),
    ...(state.draft.instructor ? { instructor: state.draft.instructor } : {}),
    ...(state.draft.description ? { description: state.draft.description } : {}),
    createdAt: new Date().toISOString()
  };

  await enqueueOrCommitEntries(
    env,
    chatId,
    userId,
    [{ kind: "class", item: newClass }],
    Boolean(state.batchMode)
  );
}

async function finalizeAnnouncementItem(
  env: Env,
  chatId: number,
  userId: number,
  state: WizardState,
  pinned: boolean
): Promise<void> {
  await clearState(env, userId);
  const nowIso = new Date().toISOString();
  const item: AnnouncementItem = {
    id: makeShortId("a"),
    text: (state.draft.text || "").trim(),
    ...(state.draft.title ? { title: state.draft.title } : {}),
    pinned,
    ...(pinned ? { pinnedAt: nowIso } : {}),
    createdAt: nowIso
  };

  await enqueueOrCommitEntries(
    env,
    chatId,
    userId,
    [{ kind: "announcement", item }],
    Boolean(state.batchMode)
  );
}

async function buildNoteEntryFromUrl(
  env: Env,
  draft: { course: string; title: string; description?: string },
  rawUrl: string
): Promise<{ entry: BatchEntry; notice?: string }> {
  const res = await fetchUrlAndCreateGitBlob(env, rawUrl);

  if (res.uploaded) {
    const item: NoteItem = {
      id: makeShortId("n"),
      course: draft.course || "عمومی",
      title: draft.title || "جزوه",
      url: `./${res.repoPath}`,
      filePath: res.repoPath,
      fileName: res.fileName,
      fileSize: res.fileSize,
      kind: "file",
      ...(draft.description ? { description: draft.description } : {}),
      createdAt: new Date().toISOString()
    };
    return {
      entry: {
        kind: "note",
        item,
        blob: { path: res.repoPath, blobSha: res.blobSha }
      }
    };
  }

  const item: NoteItem = {
    id: makeShortId("n"),
    course: draft.course || "عمومی",
    title: draft.title || "جزوه",
    url: rawUrl.trim(),
    kind: "link",
    ...(draft.description ? { description: draft.description } : {}),
    createdAt: new Date().toISOString()
  };

  return {
    entry: { kind: "note", item },
    notice: `⚠️ دانلود مستقیم «${draft.title}» از لینک انجام نشد (${res.message})؛ به صورت لینک خارجی ذخیره شد.`
  };
}

async function handleAttachmentMessage(
  env: Env,
  chatId: number,
  userId: number,
  state: WizardState,
  message: TelegramMessage
): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN;
  const text = (message.text || "").trim();

  if (text && isValidHttpUrl(text)) {
    await sendMessage(token, chatId, "⏳ در حال دریافت فایل از لینک و آماده‌سازی برای مخزن گیت‌هاب...");
    const { entry, notice } = await buildNoteEntryFromUrl(
      env,
      {
        course: state.draft.course || "عمومی",
        title: state.draft.title || "جزوه",
        description: state.draft.description
      },
      text
    );
    await clearState(env, userId);
    await enqueueOrCommitEntries(
      env,
      chatId,
      userId,
      [entry],
      Boolean(state.batchMode),
      notice ? [notice] : []
    );
    return;
  }

  let fileId: string | undefined;
  let originalName = "handout";
  let fallbackExt = "bin";
  let declaredSize = 0;

  if (message.document) {
    fileId = message.document.file_id;
    originalName = message.document.file_name || "document.pdf";
    fallbackExt = "pdf";
    declaredSize = message.document.file_size || 0;
  } else if (message.photo && message.photo.length > 0) {
    const largest = message.photo[message.photo.length - 1];
    fileId = largest.file_id;
    originalName = `image-${Date.now()}.jpg`;
    fallbackExt = "jpg";
    declaredSize = largest.file_size || 0;
  } else if (message.audio) {
    fileId = message.audio.file_id;
    originalName = message.audio.file_name || "audio.mp3";
    fallbackExt = "mp3";
    declaredSize = message.audio.file_size || 0;
  } else if (message.video) {
    fileId = message.video.file_id;
    originalName = message.video.file_name || "video.mp4";
    fallbackExt = "mp4";
    declaredSize = message.video.file_size || 0;
  }

  if (!fileId) {
    await sendMessage(
      token,
      chatId,
      "❌ لطفاً یک فایل معتبر ارسال کنید یا لینک مستقیم فایل (شروع با https://) را بفرستید:",
      cancelMarkup(false)
    );
    return;
  }

  if (declaredSize > MAX_TELEGRAM_UPLOAD_BYTES) {
    await sendMessage(
      token,
      chatId,
      "❌ محدودیت دانلود مستقیم از تلگرام ۱۹ مگابایت است. فایل‌های تا ۴۵ مگابایت را به صورت لینک مستقیم دانلود بفرستید تا ربات خودش در گیت‌هاب آپلود کند:",
      cancelMarkup(false)
    );
    return;
  }

  await sendMessage(token, chatId, "⏳ در حال دریافت فایل از تلگرام و آماده‌سازی برای گیت‌هاب...");

  try {
    const fileInfo = await getTelegramFileInfo(token, fileId);
    if ((fileInfo.file_size || 0) > MAX_TELEGRAM_UPLOAD_BYTES) {
      await sendMessage(
        token,
        chatId,
        "❌ حجم فایل بیش از ۱۹ مگابایت است. لطفاً لینک مستقیم دانلود فایل را ارسال کنید:",
        cancelMarkup(false)
      );
      return;
    }

    const bytes = await downloadTelegramFile(token, fileInfo.file_path, MAX_TELEGRAM_UPLOAD_BYTES);
    const extMatch = fileInfo.file_path.match(/\.([a-zA-Z0-9]{1,8})$/);
    const safeName = sanitizeFileName(
      originalName.includes(".") || !extMatch ? originalName : `${originalName}.${extMatch[1]}`,
      extMatch?.[1] || fallbackExt
    );
    const repoPath = `uploads/${Date.now()}-${safeName}`;
    const blobSha = await createGitBlobFromBytes(env, bytes);

    const item: NoteItem = {
      id: makeShortId("n"),
      course: state.draft.course || "عمومی",
      title: state.draft.title || "جزوه",
      url: `./${repoPath}`,
      filePath: repoPath,
      fileName: safeName,
      fileSize: bytes.byteLength,
      kind: "file",
      ...(state.draft.description ? { description: state.draft.description } : {}),
      createdAt: new Date().toISOString()
    };

    await clearState(env, userId);
    await enqueueOrCommitEntries(
      env,
      chatId,
      userId,
      [{ kind: "note", item, blob: { path: repoPath, blobSha } }],
      Boolean(state.batchMode)
    );
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (errMsg === "FILE_TOO_LARGE") {
      await sendMessage(
        token,
        chatId,
        "❌ حجم فایل بیش از ۱۹ مگابایت است. لطفاً لینک مستقیم فایل را ارسال کنید:",
        cancelMarkup(false)
      );
      return;
    }
    throw err;
  }
}

async function handleWizardText(
  env: Env,
  chatId: number,
  userId: number,
  state: WizardState,
  message: TelegramMessage
): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN;
  const text = (message.text || "").trim();

  if (state.step === "attachment") {
    await handleAttachmentMessage(env, chatId, userId, state, message);
    return;
  }

  if (!text) {
    await sendMessage(token, chatId, "لطفاً متن معتبر وارد کنید یا از دکمه‌ها استفاده کنید.");
    return;
  }

  switch (state.step) {
    case "course": {
      await advanceAfterCourse(env, chatId, userId, state, text);
      return;
    }
    case "title": {
      await advanceAfterTitle(env, chatId, userId, state, text);
      return;
    }
    case "weekday": {
      await advanceAfterWeekday(env, chatId, userId, state, text);
      return;
    }
    case "date": {
      await advanceAfterDate(env, chatId, userId, state, text);
      return;
    }
    case "time": {
      const parsedTime = parseTimeRange(text);
      if (!parsedTime) {
        await sendMessage(
          token,
          chatId,
          "❌ فرمت ساعت نامعتبر است. مثال‌های معتبر:\n10:00-12:00\n14-16\n08:30",
          cancelMarkup(false)
        );
        return;
      }
      state.draft.startTime = parsedTime.startTime;
      state.draft.endTime = parsedTime.endTime;
      state.step = "location";
      await promptForStep(env, chatId, userId, state);
      return;
    }
    case "location": {
      state.draft.location = text;
      state.step = "instructor";
      await promptForStep(env, chatId, userId, state);
      return;
    }
    case "instructor": {
      state.draft.instructor = text;
      state.suggestions = undefined;
      state.step = "description";
      await promptForStep(env, chatId, userId, state);
      return;
    }
    case "description": {
      state.draft.description = text;
      if (state.flow === "note") {
        state.step = "attachment";
        await promptForStep(env, chatId, userId, state);
      } else {
        await finalizeScheduleItem(env, chatId, userId, state);
      }
      return;
    }
    case "announcement_text": {
      state.draft.text = text;
      state.step = "announcement_pin";
      await promptForStep(env, chatId, userId, state);
      return;
    }
    case "announcement_pin": {
      const normalized = text.replace(/\s+/g, "").toLowerCase();
      if (["بله", "پین", "آره", "yes", "1"].includes(normalized)) {
        await finalizeAnnouncementItem(env, chatId, userId, state, true);
        return;
      }
      if (["خیر", "نه", "عادی", "no", "0"].includes(normalized)) {
        await finalizeAnnouncementItem(env, chatId, userId, state, false);
        return;
      }
      await sendMessage(
        token,
        chatId,
        "لطفاً یکی از دکمه‌های «📌 بله، پین شود» یا «📄 خیر، عادی ثبت شود» را انتخاب کنید."
      );
      return;
    }
  }
}

async function handleSkipStep(
  env: Env,
  chatId: number,
  userId: number,
  state: WizardState
): Promise<void> {
  switch (state.step) {
    case "title":
      await advanceAfterTitle(
        env,
        chatId,
        userId,
        state,
        state.flow === "makeup" ? "کلاس جبرانی" : "کلاس هفتگی"
      );
      return;
    case "location":
      state.step = "instructor";
      await promptForStep(env, chatId, userId, state);
      return;
    case "instructor":
      state.suggestions = undefined;
      state.step = "description";
      await promptForStep(env, chatId, userId, state);
      return;
    case "description":
      if (state.flow === "note") {
        state.step = "attachment";
        await promptForStep(env, chatId, userId, state);
      } else {
        await finalizeScheduleItem(env, chatId, userId, state);
      }
      return;
    default:
      await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, "این مرحله قابل رد شدن نیست.");
  }
}

async function toggleAnnouncementPin(
  env: Env,
  targetId: string
): Promise<{ found: boolean; pinned?: boolean; preview?: string }> {
  let found = false;
  let nextPinned = false;
  let preview = "";

  await updateSiteData(
    env,
    (data) => {
      const target = data.announcements.find((a) => a.id === targetId);
      if (!target) return;
      found = true;
      nextPinned = !Boolean(target.pinned);
      target.pinned = nextPinned;
      if (nextPinned) {
        target.pinnedAt = new Date().toISOString();
      } else {
        delete target.pinnedAt;
      }
      preview = previewAnnouncementText(target.text, 50);
    },
    `bot: toggle pin announcement ${targetId}`
  );

  return { found, pinned: nextPinned, preview };
}

async function renderPinListPage(
  env: Env,
  chatId: number,
  messageId: number,
  page: number,
  noticeLine?: string
): Promise<void> {
  const { data } = await getSiteData(env);
  const items = data.announcements;

  if (items.length === 0) {
    await editMessageText(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      messageId,
      "📢 هنوز هیچ اعلانی برای پین کردن ثبت نشده است.",
      {
        inline_keyboard: [
          [{ text: "📢 افزودن اعلان", callback_data: "add:announcement" }],
          [{ text: "🔙 بازگشت به منو", callback_data: "menu" }]
        ]
      }
    );
    return;
  }

  const totalPages = Math.ceil(items.length / DELETE_PAGE_SIZE);
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = items.slice(safePage * DELETE_PAGE_SIZE, (safePage + 1) * DELETE_PAGE_SIZE);

  const rows: InlineKeyboardButton[][] = slice.map((item) => {
    const icon = item.pinned ? "📌 پین‌شده:" : "📄 عادی:";
    return [
      {
        text: `${icon} ${previewAnnouncementText(item.text, 44)}`.slice(0, 60),
        callback_data: `pin_tog:${item.id}`
      }
    ];
  });

  const navRow: InlineKeyboardButton[] = [];
  if (safePage > 0) {
    navRow.push({ text: "◀️ قبلی", callback_data: `pin_list:${safePage - 1}` });
  }
  if (safePage < totalPages - 1) {
    navRow.push({ text: "▶️ بعدی", callback_data: `pin_list:${safePage + 1}` });
  }
  if (navRow.length > 0) rows.push(navRow);

  rows.push([{ text: "🔙 بازگشت به منو", callback_data: "menu" }]);

  const prefix = noticeLine ? `${noticeLine}\n\n` : "";
  await editMessageText(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    messageId,
    `${prefix}📌 مدیریت پین اعلانات (صفحه ${toPersianDigits(safePage + 1)} از ${toPersianDigits(totalPages)}):\nروی هر اعلان بزنید تا پین شود یا از حالت پین خارج شود:`,
    { inline_keyboard: rows }
  );
}

async function deleteItemById(
  env: Env,
  targetId: string,
  tabHint?: TabKey
): Promise<{ deleted: boolean; summary?: string }> {
  let removedTitle = "";
  let removedFilePath: string | undefined;
  let removedTab: TabKey | undefined;

  await updateSiteData(
    env,
    (data) => {
      const tabs: TabKey[] = tabHint ? [tabHint] : ["notes", "classes", "makeups", "announcements"];
      for (const tab of tabs) {
        if (tab === "announcements") {
          const idx = data.announcements.findIndex((item) => item.id === targetId);
          if (idx !== -1) {
            const item = data.announcements[idx];
            removedTitle = previewAnnouncementText(item.text, 50);
            removedTab = "announcements";
            data.announcements.splice(idx, 1);
            break;
          }
          continue;
        }

        const list = data[tab];
        const idx = list.findIndex((item) => item.id === targetId);
        if (idx !== -1) {
          const item = list[idx];
          const extra =
            tab === "notes"
              ? ""
              : tab === "classes"
                ? ` (${item.weekday || ""})`
                : ` (${item.date || ""})`;
          removedTitle = `[${item.course}] ${item.title}${extra}`;
          if (tab === "notes") {
            removedFilePath = (item as NoteItem).filePath;
          }
          removedTab = tab;
          list.splice(idx, 1);
          break;
        }
      }
    },
    `bot: delete ${targetId}`
  );

  if (!removedTab) {
    return { deleted: false };
  }

  if (removedFilePath) {
    await deleteFileFromRepo(env, removedFilePath, `bot: delete file for ${targetId}`);
  }

  return {
    deleted: true,
    summary: `${TAB_LABELS[removedTab]}: ${removedTitle}`
  };
}

async function renderDeleteCategoryMenu(
  token: string,
  chatId: number,
  messageId?: number
): Promise<void> {
  const text = "🗑 کدام بخش را می‌خواهید مدیریت و حذف کنید؟";
  const markup: InlineKeyboardMarkup = {
    inline_keyboard: [
      [
        { text: "📁 جزوه‌ها", callback_data: "del_list:notes:0" },
        { text: "🗓 ساعت کلاس‌ها", callback_data: "del_list:classes:0" }
      ],
      [
        { text: "🔄 کلاس‌های جبرانی", callback_data: "del_list:makeups:0" },
        { text: "📢 اعلانات", callback_data: "del_list:announcements:0" }
      ],
      [{ text: "🔙 بازگشت به منو", callback_data: "menu" }]
    ]
  };
  if (messageId) {
    await editMessageText(token, chatId, messageId, text, markup);
  } else {
    await sendMessage(token, chatId, text, markup);
  }
}

async function renderDeleteListPage(
  env: Env,
  chatId: number,
  messageId: number,
  tab: TabKey,
  page: number
): Promise<void> {
  const { data } = await getSiteData(env);
  const items = data[tab];

  if (items.length === 0) {
    await editMessageText(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      messageId,
      `موردی در بخش «${TAB_LABELS[tab]}» وجود ندارد.`,
      {
        inline_keyboard: [[{ text: "🔙 بازگشت", callback_data: "del_menu" }]]
      }
    );
    return;
  }

  const totalPages = Math.ceil(items.length / DELETE_PAGE_SIZE);
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = items.slice(safePage * DELETE_PAGE_SIZE, (safePage + 1) * DELETE_PAGE_SIZE);

  const rows: InlineKeyboardButton[][] = slice.map((item) => {
    if (tab === "announcements") {
      const a = item as AnnouncementItem;
      const pinPrefix = a.pinned ? "📌 " : "";
      return [
        {
          text: `🗑 ${pinPrefix}${previewAnnouncementText(a.text, 44)}`.slice(0, 60),
          callback_data: `del_ask:${tab}:${a.id}`
        }
      ];
    }
    const regular = item as NoteItem | ClassItem | MakeupItem;
    const suffix =
      tab === "notes"
        ? ""
        : tab === "classes"
          ? ` (${regular.weekday || ""})`
          : ` (${toPersianDigits(regular.date || "")})`;
    return [
      {
        text: `🗑 ${regular.course} — ${regular.title}${suffix}`.slice(0, 60),
        callback_data: `del_ask:${tab}:${regular.id}`
      }
    ];
  });

  const navRow: InlineKeyboardButton[] = [];
  if (safePage > 0) {
    navRow.push({ text: "◀️ قبلی", callback_data: `del_list:${tab}:${safePage - 1}` });
  }
  if (safePage < totalPages - 1) {
    navRow.push({ text: "▶️ بعدی", callback_data: `del_list:${tab}:${safePage + 1}` });
  }
  if (navRow.length > 0) rows.push(navRow);

  rows.push([{ text: "🔙 بازگشت", callback_data: "del_menu" }]);

  await editMessageText(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    messageId,
    `🗑 حذف از بخش «${TAB_LABELS[tab]}» (صفحه ${toPersianDigits(safePage + 1)} از ${toPersianDigits(totalPages)}):\nروی مورد دلخواه بزنید:`,
    { inline_keyboard: rows }
  );
}

type ParsedBulkLine =
  | { kind: "class"; item: ClassItem }
  | { kind: "makeup"; item: MakeupItem }
  | { kind: "announcement"; item: AnnouncementItem }
  | { kind: "note"; draft: { course: string; title: string; url: string; description?: string } };

function parseSingleBulkLine(rawLine: string): { ok: true; value: ParsedBulkLine } | { ok: false; error: string } {
  const line = rawLine.trim();
  const parts = line.split("|").map((s) => s.trim());
  const head = parts[0] || "";

  let kind: FlowType | null = null;
  let fields: string[] = [];
  let pinAnnouncement = false;

  if (head.startsWith("/add_class")) {
    kind = "class";
    const first = head.replace(/^\/add_class\s*/, "").trim();
    fields = [first, ...parts.slice(1)];
  } else if (head.startsWith("/add_makeup")) {
    kind = "makeup";
    const first = head.replace(/^\/add_makeup\s*/, "").trim();
    fields = [first, ...parts.slice(1)];
  } else if (head.startsWith("/add_note")) {
    kind = "note";
    const first = head.replace(/^\/add_note\s*/, "").trim();
    fields = [first, ...parts.slice(1)];
  } else if (head === "کلاس" || head.toLowerCase() === "class") {
    kind = "class";
    fields = parts.slice(1);
  } else if (head === "جبرانی" || head.toLowerCase() === "makeup") {
    kind = "makeup";
    fields = parts.slice(1);
  } else if (head === "جزوه" || head.toLowerCase() === "note") {
    kind = "note";
    fields = parts.slice(1);
  } else if (
    head === "اعلان" ||
    head === "اطلاعیه" ||
    head.toLowerCase() === "announcement"
  ) {
    kind = "announcement";
    fields = parts.slice(1);
  } else if (
    head === "اعلان پین" ||
    head === "پین اعلان" ||
    head.toLowerCase() === "pinned"
  ) {
    kind = "announcement";
    pinAnnouncement = true;
    fields = parts.slice(1);
  } else {
    return {
      ok: false,
      error: "نوع خط مشخص نیست (با «کلاس |»، «جبرانی |»، «جزوه |» یا «اعلان |» شروع کنید)."
    };
  }

  if (kind === "announcement") {
    const announcementText = fields.join(" | ").trim();
    if (!announcementText) {
      return { ok: false, error: "متن اعلان خالی است (اعلان | متن اعلان)." };
    }
    const nowIso = new Date().toISOString();
    return {
      ok: true,
      value: {
        kind: "announcement",
        item: {
          id: makeShortId("a"),
          text: announcementText,
          pinned: pinAnnouncement,
          ...(pinAnnouncement ? { pinnedAt: nowIso } : {}),
          createdAt: nowIso
        }
      }
    };
  }

  if (kind === "class") {
    if (fields.length < 4) {
      return {
        ok: false,
        error: "فرمت کلاس ناقص است (درس | عنوان | روز هفته | ساعت)."
      };
    }
    const [course, title, rawDay, rawTime, location = "", instructor = "", description = ""] = fields;
    const weekday = normalizeWeekday(rawDay);
    if (!weekday) {
      return { ok: false, error: `روز هفته نامعتبر: «${rawDay}»` };
    }
    const parsedTime = parseTimeRange(rawTime);
    if (!parsedTime) {
      return { ok: false, error: `ساعت نامعتبر: «${rawTime}»` };
    }
    return {
      ok: true,
      value: {
        kind: "class",
        item: {
          id: makeShortId("c"),
          course: course || "عمومی",
          title: title || "کلاس هفتگی",
          weekday,
          startTime: parsedTime.startTime,
          ...(parsedTime.endTime ? { endTime: parsedTime.endTime } : {}),
          ...(location ? { location } : {}),
          ...(instructor ? { instructor } : {}),
          ...(description ? { description } : {}),
          createdAt: new Date().toISOString()
        }
      }
    };
  }

  if (kind === "makeup") {
    if (fields.length < 4) {
      return {
        ok: false,
        error: "فرمت جبرانی ناقص است (درس | عنوان | تاریخ شمسی | ساعت)."
      };
    }
    const [course, title, rawDate, rawTime, location = "", instructor = "", description = ""] = fields;
    const parsedDate = parseJalaliDate(rawDate);
    if (!parsedDate) {
      return { ok: false, error: `تاریخ شمسی نامعتبر: «${rawDate}»` };
    }
    const parsedTime = parseTimeRange(rawTime);
    if (!parsedTime) {
      return { ok: false, error: `ساعت نامعتبر: «${rawTime}»` };
    }
    return {
      ok: true,
      value: {
        kind: "makeup",
        item: {
          id: makeShortId("m"),
          course: course || "عمومی",
          title: title || "کلاس جبرانی",
          date: parsedDate.normalized,
          weekday: parsedDate.weekday,
          startTime: parsedTime.startTime,
          ...(parsedTime.endTime ? { endTime: parsedTime.endTime } : {}),
          ...(location ? { location } : {}),
          ...(instructor ? { instructor } : {}),
          ...(description ? { description } : {}),
          createdAt: new Date().toISOString()
        }
      }
    };
  }

  if (fields.length < 3) {
    return {
      ok: false,
      error: "فرمت جزوه ناقص است (درس | عنوان | لینک | توضیحات)."
    };
  }
  const course = fields[0];
  const title = fields[1];
  let url = fields[2];
  let description = fields[3] || "";
  if (!isValidHttpUrl(url) && fields.length >= 4 && isValidHttpUrl(fields[3])) {
    url = fields[3];
    description = fields[4] || "";
  }
  if (!isValidHttpUrl(url)) {
    return { ok: false, error: `لینک جزوه باید با http:// یا https:// شروع شود.` };
  }
  return {
    ok: true,
    value: {
      kind: "note",
      draft: {
        course: course || "عمومی",
        title: title || "جزوه",
        url,
        ...(description ? { description } : {})
      }
    }
  };
}

function looksLikeBulkCommandText(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;
  return lines.every((l) =>
    /^(?:\/add_(?:class|makeup|note)\b|(?:کلاس|جبرانی|جزوه|اعلان|اعلان\s+پین|پین\s+اعلان|اطلاعیه|class|makeup|note|announcement|pinned)\s*\|)/i.test(
      l
    )
  );
}

async function handleBulkLines(
  env: Env,
  chatId: number,
  userId: number,
  text: string,
  useBatchQueue: boolean
): Promise<boolean> {
  if (!looksLikeBulkCommandText(text)) return false;

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const parsed: ParsedBulkLine[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const res = parseSingleBulkLine(lines[i]);
    if (!res.ok) {
      await sendMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        `❌ خطا در خط ${toPersianDigits(i + 1)}: ${res.error}\nهیچ موردی ثبت نشد.`
      );
      return true;
    }
    parsed.push(res.value);
  }

  const hasNoteUrl = parsed.some((p) => p.kind === "note");
  if (hasNoteUrl) {
    await sendMessage(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      "⏳ در حال دریافت فایل‌ها از لینک‌ها و آماده‌سازی برای گیت‌هاب..."
    );
  }

  const entries: BatchEntry[] = [];
  const notices: string[] = [];

  for (const p of parsed) {
    if (p.kind === "note") {
      const res = await buildNoteEntryFromUrl(env, p.draft, p.draft.url);
      entries.push(res.entry);
      if (res.notice) notices.push(res.notice);
    } else if (p.kind === "class") {
      entries.push({ kind: "class", item: p.item });
    } else if (p.kind === "makeup") {
      entries.push({ kind: "makeup", item: p.item });
    } else {
      entries.push({ kind: "announcement", item: p.item });
    }
  }

  await enqueueOrCommitEntries(env, chatId, userId, entries, useBatchQueue, notices);
  return true;
}

async function handleQuickCommand(
  env: Env,
  chatId: number,
  userId: number,
  text: string,
  useBatchQueue: boolean
): Promise<boolean> {
  const token = env.TELEGRAM_BOT_TOKEN;

  if (looksLikeBulkCommandText(text)) {
    return handleBulkLines(env, chatId, userId, text, useBatchQueue);
  }

  if (text.startsWith("/add_class")) {
    await sendMessage(
      token,
      chatId,
      "❌ فرمت دستور ناقص است. نمونه:\n/add_class نام درس | عنوان | شنبه | 10:00-12:00 | مکان | استاد | توضیحات"
    );
    return true;
  }

  if (text.startsWith("/add_makeup")) {
    await sendMessage(
      token,
      chatId,
      "❌ فرمت دستور ناقص است. نمونه:\n/add_makeup نام درس | عنوان | 1405/09/26 | 14:00-16:00 | مکان | استاد | توضیحات"
    );
    return true;
  }

  if (text.startsWith("/add_note")) {
    await sendMessage(
      token,
      chatId,
      "❌ فرمت دستور ناقص است. نمونه:\n/add_note نام درس | عنوان جزوه | https://example.com/file.pdf | توضیحات"
    );
    return true;
  }

  if (text === "/announce" || text === "/add_announcement") {
    const state: WizardState = {
      flow: "announcement",
      step: "announcement_text",
      batchMode: useBatchQueue,
      draft: {},
      updatedAt: Date.now()
    };
    await promptForStep(env, chatId, userId, state);
    return true;
  }

  if (text.startsWith("/announce ") || text.startsWith("/announce\n") || text.startsWith("/add_announcement ")) {
    const rawBody = text.replace(/^\/(?:announce|add_announcement)\s*/i, "").trim();
    if (!rawBody) {
      await sendMessage(token, chatId, "❌ متن اعلان را بعد از /announce بنویسید.");
      return true;
    }
    const item: AnnouncementItem = {
      id: makeShortId("a"),
      text: rawBody,
      pinned: false,
      createdAt: new Date().toISOString()
    };
    await enqueueOrCommitEntries(
      env,
      chatId,
      userId,
      [{ kind: "announcement", item }],
      useBatchQueue
    );
    return true;
  }

  if (text.startsWith("/pin ")) {
    const targetId = text.slice(5).trim();
    if (!targetId) {
      await sendMessage(token, chatId, "❌ شناسه اعلان را وارد کنید: /pin <id>");
      return true;
    }
    const res = await toggleAnnouncementPin(env, targetId);
    if (!res.found) {
      await sendMessage(token, chatId, "❌ اعلانی با این شناسه پیدا نشد.", mainMenuMarkup());
      return true;
    }
    await sendMessage(
      token,
      chatId,
      res.pinned
        ? `📌 اعلان پین شد:\n${res.preview}\n\n⏳ تغییرات تا ۶۰ ثانیه روی سایت اعمال می‌شود.`
        : `📄 پین اعلان برداشته شد:\n${res.preview}\n\n⏳ تغییرات تا ۶۰ ثانیه روی سایت اعمال می‌شود.`,
      mainMenuMarkup()
    );
    return true;
  }

  if (text.startsWith("/del ")) {
    const targetId = text.slice(5).trim();
    if (!targetId) {
      await sendMessage(token, chatId, "❌ شناسه مورد را وارد کنید: /del <id>");
      return true;
    }
    const res = await deleteItemById(env, targetId);
    await sendMessage(
      token,
      chatId,
      res.deleted ? `✅ حذف شد:\n${res.summary}` : "❌ موردی با این شناسه پیدا نشد.",
      mainMenuMarkup()
    );
    return true;
  }

  return false;
}

async function commitActiveBatch(
  env: Env,
  chatId: number,
  userId: number,
  messageId?: number
): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN;
  const batch = await loadBatch(env, userId);

  if (!batch || batch.entries.length === 0) {
    const msg = "⚠️ صف افزودن دسته‌ای خالی است.";
    if (messageId) {
      await editMessageText(token, chatId, messageId, msg, batchPanelMarkup(0));
    } else {
      await sendMessage(token, chatId, msg, mainMenuMarkup());
    }
    return;
  }

  if (messageId) {
    await editMessageText(
      token,
      chatId,
      messageId,
      `⏳ در حال ثبت ${toPersianDigits(batch.entries.length)} مورد در یک کامیت گیت‌هاب...`
    );
  } else {
    await sendMessage(
      token,
      chatId,
      `⏳ در حال ثبت ${toPersianDigits(batch.entries.length)} مورد در یک کامیت گیت‌هاب...`
    );
  }

  await commitEntriesBatch(
    env,
    batch.entries,
    `bot: batch commit ${batch.entries.length} items`
  );
  await clearBatch(env, userId);
  await clearState(env, userId);

  const msg = [
    `✅ هر ${toPersianDigits(batch.entries.length)} مورد با موفقیت در ۱ کامیت منتشر شدند!`,
    "",
    "⏳ تغییرات تا حدود ۳۰ تا ۶۰ ثانیه روی سایت گیت‌هاب پیجز قابل مشاهده خواهد بود."
  ].join("\n");

  await sendMessage(token, chatId, msg, mainMenuMarkup());
}

async function handleCallbackQuery(env: Env, update: TelegramUpdate): Promise<void> {
  const cq = update.callback_query;
  if (!cq || !cq.message) return;

  const token = env.TELEGRAM_BOT_TOKEN;
  const userId = cq.from.id;
  const chatId = cq.message.chat.id;
  const messageId = cq.message.message_id;
  const data = cq.data || "";

  if (!isAdminUser(env, userId)) {
    await answerCallbackQuery(token, cq.id, "⛔ دسترسی غیرمجاز");
    return;
  }

  await answerCallbackQuery(token, cq.id);

  if (data === "menu") {
    await clearState(env, userId);
    await editMessageText(
      token,
      chatId,
      messageId,
      "🎓 پنل مدیریت سامانه دانشگاه\nیکی از گزینه‌های زیر را انتخاب کنید:",
      mainMenuMarkup()
    );
    return;
  }

  if (data === "cancel") {
    const prev = await loadState(env, userId);
    await clearState(env, userId);
    if (prev?.batchMode) {
      const batch = (await loadBatch(env, userId)) || {
        active: true,
        entries: [],
        updatedAt: Date.now()
      };
      await sendMessage(
        token,
        chatId,
        `❌ افزودن این مورد لغو شد.\n\n${formatBatchSummary(batch)}`,
        batchPanelMarkup(batch.entries.length)
      );
      return;
    }
    await sendMessage(token, chatId, "❌ عملیات لغو شد.", mainMenuMarkup());
    return;
  }

  if (data === "help") {
    await sendMessage(token, chatId, formatHelpText(), mainMenuMarkup());
    return;
  }

  if (data === "list:all") {
    const { data: siteData } = await getSiteData(env);
    await sendMessage(token, chatId, formatSummaryList(siteData), mainMenuMarkup());
    return;
  }

  if (data === "batch:open" || data === "batch_view") {
    await clearState(env, userId);
    const batch = (await loadBatch(env, userId)) || {
      active: true,
      entries: [],
      updatedAt: Date.now()
    };
    batch.active = true;
    batch.updatedAt = Date.now();
    await saveBatch(env, userId, batch);
    await editMessageText(
      token,
      chatId,
      messageId,
      formatBatchSummary(batch),
      batchPanelMarkup(batch.entries.length)
    );
    return;
  }

  if (data === "batch_undo") {
    const batch = await loadBatch(env, userId);
    if (!batch || batch.entries.length === 0) {
      await editMessageText(
        token,
        chatId,
        messageId,
        "صف خالی است.",
        batchPanelMarkup(0)
      );
      return;
    }
    batch.entries.pop();
    batch.updatedAt = Date.now();
    await saveBatch(env, userId, batch);
    await editMessageText(
      token,
      chatId,
      messageId,
      `↩️ آخرین مورد از صف حذف شد.\n\n${formatBatchSummary(batch)}`,
      batchPanelMarkup(batch.entries.length)
    );
    return;
  }

  if (data === "batch_clear") {
    await clearState(env, userId);
    await clearBatch(env, userId);
    await editMessageText(
      token,
      chatId,
      messageId,
      "🗑 صف افزودن دسته‌ای لغو و پاک شد.",
      mainMenuMarkup()
    );
    return;
  }

  if (data === "batch_commit") {
    await commitActiveBatch(env, chatId, userId, messageId);
    return;
  }

  if (data.startsWith("batch_add:")) {
    const flow = data.slice(10) as FlowType;
    const state: WizardState = {
      flow,
      step: flow === "announcement" ? "announcement_text" : "course",
      batchMode: true,
      draft: {},
      updatedAt: Date.now()
    };
    await promptForStep(env, chatId, userId, state);
    return;
  }

  if (data.startsWith("pin_list:")) {
    await clearState(env, userId);
    const page = Number(data.slice(9) || "0");
    await renderPinListPage(env, chatId, messageId, page);
    return;
  }

  if (data.startsWith("pin_tog:")) {
    const id = data.slice(8);
    const res = await toggleAnnouncementPin(env, id);
    if (!res.found) {
      await renderPinListPage(env, chatId, messageId, 0, "⚠️ اعلان موردنظر پیدا نشد.");
      return;
    }
    const notice = res.pinned
      ? `📌 اعلان پین شد: «${res.preview}»`
      : `📄 پین اعلان برداشته شد: «${res.preview}»`;
    await renderPinListPage(env, chatId, messageId, 0, notice);
    return;
  }

  if (data === "del_menu") {
    await clearState(env, userId);
    await renderDeleteCategoryMenu(token, chatId, messageId);
    return;
  }

  if (data.startsWith("del_list:")) {
    const [, tabStr, pageStr] = data.split(":");
    const tab = tabStr as TabKey;
    const page = Number(pageStr || "0");
    await renderDeleteListPage(env, chatId, messageId, tab, page);
    return;
  }

  if (data.startsWith("del_ask:")) {
    const [, tabStr, id] = data.split(":");
    await editMessageText(
      token,
      chatId,
      messageId,
      `⚠️ آیا از حذف مورد با شناسه ${id} مطمئن هستید؟`,
      {
        inline_keyboard: [
          [
            { text: "✅ بله، حذف شود", callback_data: `del_yes:${tabStr}:${id}` },
            { text: "❌ خیر", callback_data: `del_list:${tabStr}:0` }
          ]
        ]
      }
    );
    return;
  }

  if (data.startsWith("del_yes:")) {
    const [, tabStr, id] = data.split(":");
    const res = await deleteItemById(env, id, tabStr as TabKey);
    await editMessageText(
      token,
      chatId,
      messageId,
      res.deleted
        ? `✅ با موفقیت حذف شد:\n${res.summary}\n\n⏳ تغییرات تا ۶۰ ثانیه روی سایت اعمال می‌شود.`
        : "❌ مورد پیدا نشد یا قبلاً حذف شده است.",
      mainMenuMarkup()
    );
    return;
  }

  if (data.startsWith("add:")) {
    const flow = data.slice(4) as FlowType;
    const state: WizardState = {
      flow,
      step: flow === "announcement" ? "announcement_text" : "course",
      batchMode: false,
      draft: {},
      updatedAt: Date.now()
    };
    await promptForStep(env, chatId, userId, state);
    return;
  }

  const state = await loadState(env, userId);
  if (!state) {
    await sendMessage(
      token,
      chatId,
      "⚠️ نشست قبلی منقضی شده است. لطفاً دوباره از منو شروع کنید:",
      mainMenuMarkup()
    );
    return;
  }

  if (data.startsWith("pin_choice:")) {
    if (state.step !== "announcement_pin") return;
    const shouldPin = data === "pin_choice:1";
    await finalizeAnnouncementItem(env, chatId, userId, state, shouldPin);
    return;
  }

  if (data === "skip") {
    await handleSkipStep(env, chatId, userId, state);
    return;
  }

  if (data.startsWith("pick:")) {
    const idx = Number(data.slice(5));
    const chosen = state.suggestions?.[idx];
    if (!chosen) {
      await sendMessage(token, chatId, "❌ گزینه انتخابی منقضی شده؛ لطفاً متن را تایپ کنید.");
      return;
    }
    if (state.step === "course") {
      await advanceAfterCourse(env, chatId, userId, state, chosen);
    } else if (state.step === "instructor") {
      state.draft.instructor = chosen;
      state.suggestions = undefined;
      state.step = "description";
      await promptForStep(env, chatId, userId, state);
    }
    return;
  }

  if (data.startsWith("wday:")) {
    if (state.step !== "weekday") return;
    const idx = Number(data.slice(5));
    const day = IRANIAN_WEEKDAYS[idx];
    if (!day) return;
    await advanceAfterWeekday(env, chatId, userId, state, day);
    return;
  }

  if (data.startsWith("date:")) {
    if (state.step !== "date") return;
    const offset = Number(data.slice(5));
    const j = getOffsetTehranJalali(offset);
    await advanceAfterDate(env, chatId, userId, state, j.normalized);
  }
}

export async function processTelegramUpdate(
  env: Env,
  update: TelegramUpdate
): Promise<void> {
  if (update.callback_query) {
    await handleCallbackQuery(env, update);
    return;
  }

  const message = update.message;
  if (!message) return;

  const chatId = message.chat.id;
  const userId = message.from?.id;
  const token = env.TELEGRAM_BOT_TOKEN;

  if (!isAdminUser(env, userId) || !userId) {
    await sendMessage(
      token,
      chatId,
      `⛔ شما مجاز به مدیریت این ربات نیستید.\nشناسه کاربری تلگرام شما: ${userId ?? "نامشخص"}`
    );
    return;
  }

  const text = (message.text || "").trim();

  try {
    if (text === "/start" || text === "/menu") {
      await clearState(env, userId);
      await sendMessage(
        token,
        chatId,
        "🎓 سلام! به پنل مدیریت سامانه دانشگاه خوش آمدید.\nیکی از گزینه‌های زیر را انتخاب کنید:",
        mainMenuMarkup()
      );
      return;
    }

    if (text === "/cancel") {
      await clearState(env, userId);
      const batch = await loadBatch(env, userId);
      if (batch?.active) {
        await sendMessage(
          token,
          chatId,
          `❌ مرحله فعلی لغو شد.\n\n${formatBatchSummary(batch)}`,
          batchPanelMarkup(batch.entries.length)
        );
        return;
      }
      await sendMessage(token, chatId, "❌ عملیات لغو شد.", mainMenuMarkup());
      return;
    }

    if (text === "/batch") {
      await clearState(env, userId);
      const batch = (await loadBatch(env, userId)) || {
        active: true,
        entries: [],
        updatedAt: Date.now()
      };
      batch.active = true;
      batch.updatedAt = Date.now();
      await saveBatch(env, userId, batch);
      await sendMessage(
        token,
        chatId,
        formatBatchSummary(batch),
        batchPanelMarkup(batch.entries.length)
      );
      return;
    }

    if (text === "/commit" || text === "/done") {
      await commitActiveBatch(env, chatId, userId);
      return;
    }

    if (text === "/help") {
      await sendMessage(token, chatId, formatHelpText(), mainMenuMarkup());
      return;
    }

    if (text === "/list") {
      const { data } = await getSiteData(env);
      await sendMessage(token, chatId, formatSummaryList(data), mainMenuMarkup());
      return;
    }

    if (text === "/pin") {
      const { data } = await getSiteData(env);
      if (data.announcements.length === 0) {
        await sendMessage(token, chatId, "📢 هنوز هیچ اعلانی ثبت نشده است.", mainMenuMarkup());
        return;
      }
      const rows: InlineKeyboardButton[][] = data.announcements.slice(0, 6).map((a) => [
        {
          text: `${a.pinned ? "📌 پین‌شده:" : "📄 عادی:"} ${previewAnnouncementText(a.text, 44)}`.slice(0, 60),
          callback_data: `pin_tog:${a.id}`
        }
      ]);
      rows.push([{ text: "🔙 بازگشت به منو", callback_data: "menu" }]);
      await sendMessage(
        token,
        chatId,
        "📌 روی هر اعلان بزنید تا پین شود یا از حالت پین خارج شود:",
        { inline_keyboard: rows }
      );
      return;
    }

    const batch = await loadBatch(env, userId);
    const inBatch = Boolean(batch?.active);

    if (await handleQuickCommand(env, chatId, userId, text, inBatch)) {
      return;
    }

    const state = await loadState(env, userId);
    if (!state) {
      if (inBatch && batch) {
        await sendMessage(token, chatId, formatBatchSummary(batch), batchPanelMarkup(batch.entries.length));
        return;
      }
      await sendMessage(
        token,
        chatId,
        "برای شروع یکی از گزینه‌های زیر را انتخاب کنید:",
        mainMenuMarkup()
      );
      return;
    }

    await handleWizardText(env, chatId, userId, state, message);
  } catch (err) {
    console.error(
      JSON.stringify({
        message: "Failed processing Telegram update",
        updateId: update.update_id,
        error: err instanceof Error ? err.message : String(err)
      })
    );
    await sendMessage(
      token,
      chatId,
      "❌ خطایی در پردازش درخواست رخ داد. لطفاً تنظیمات گیت‌هاب/کلودفلر را بررسی کرده و دوباره تلاش کنید."
    );
  }
}

import {
  deleteFileFromRepo,
  getSiteData,
  updateSiteData,
  uploadBinaryFileToRepo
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
  answerCallbackQuery,
  downloadTelegramFile,
  editMessageText,
  getTelegramFileInfo,
  sendMessage
} from "./telegram";
import type {
  ClassItem,
  FlowType,
  InlineKeyboardButton,
  InlineKeyboardMarkup,
  MakeupItem,
  NoteItem,
  SiteData,
  TabKey,
  TelegramMessage,
  TelegramUpdate,
  WizardState
} from "./types";

const MAX_UPLOAD_BYTES = 19 * 1024 * 1024;
const STATE_TTL_SECONDS = 3600;
const DELETE_PAGE_SIZE = 6;

const TAB_LABELS: Record<TabKey, string> = {
  notes: "جزوه‌ها",
  classes: "ساعت کلاس‌ها",
  makeups: "کلاس‌های جبرانی"
};

function stateKey(userId: number): string {
  return `wizard:${userId}`;
}

function makeShortId(prefix: "n" | "c" | "m"): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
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
        { text: "🗑 حذف مورد", callback_data: "del_menu" }
      ],
      [
        { text: "📋 مشاهده لیست", callback_data: "list:all" },
        { text: "❓ راهنما", callback_data: "help" }
      ]
    ]
  };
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

function sanitizeFileName(rawName: string): string {
  const trimmed = rawName.trim().replace(/[/\\?%*:|"<>]/g, "_");
  const clean = trimmed.replace(/\s+/g, "_").replace(/[^a-zA-Z0-9._-]/g, "");
  if (!clean || clean === "." || clean === "..") {
    return "file.bin";
  }
  return clean.slice(-80);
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

function collectSuggestions(data: SiteData, field: "course" | "instructor"): string[] {
  const all = [...data.notes, ...data.classes, ...data.makeups];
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
    "می‌توانید از دکمه‌های منوی اصلی برای افزودن یا حذف مرحله‌به‌مرحله استفاده کنید، یا از دستورات سریع زیر:",
    "",
    "1️⃣ افزودن کلاس هفتگی:",
    "/add_class نام درس | عنوان | شنبه | 10:00-12:00 | مکان | استاد | توضیحات",
    "",
    "2️⃣ افزودن کلاس جبرانی (تاریخ‌دار):",
    "/add_makeup نام درس | عنوان | 1405/09/26 | 14:00-16:00 | مکان | استاد | توضیحات",
    "",
    "3️⃣ افزودن جزوه با لینک (در پوشه درس):",
    "/add_note نام درس | عنوان جزوه | https://example.com/file.pdf | توضیحات",
    "(برای آپلود مستقیم فایل تا ۱۹ مگابایت از دکمه «➕ افزودن جزوه» استفاده کنید)",
    "",
    "4️⃣ دستورات دیگر:",
    "/list — مشاهده لیست موارد",
    "/del <شناسه> — حذف با شناسه",
    "/cancel — لغو عملیات فعلی"
  ].join("\n");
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
      const siteData = data || (await getSiteData(env)).data;
      const suggestions = collectSuggestions(siteData, "course");
      state.suggestions = suggestions;
      await saveState(env, userId, state);

      const rows = chunkButtons(
        suggestions.map((name, idx) => ({ text: name, callback_data: `pick:${idx}` })),
        2
      );
      rows.push([{ text: "❌ انصراف", callback_data: "cancel" }]);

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

      await sendMessage(token, chatId, `📝 ${flowTitle}\n\nمرحله ۱: ${fieldHint}${hint}`, {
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
      const siteData = data || (await getSiteData(env)).data;
      const suggestions = collectSuggestions(siteData, "instructor");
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
        "مرحله ۴ (آخر): فایل جزوه (PDF، عکس، زیپ و... تا ۱۹ مگابایت) را ارسال کنید\nیا لینک مستقیم جزوه (https://...) را بفرستید:",
        cancelMarkup(false)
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

async function finalizeScheduleItem(
  env: Env,
  chatId: number,
  userId: number,
  state: WizardState
): Promise<void> {
  const isMakeup = state.flow === "makeup";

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

    await updateSiteData(
      env,
      (data) => {
        data.makeups.push(newItem);
      },
      `bot: add makeup ${newItem.course} (${newItem.date})`
    );

    await clearState(env, userId);

    const timeDisplay = newItem.endTime
      ? `${newItem.startTime} تا ${newItem.endTime}`
      : newItem.startTime;

    await sendMessage(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      [
        "✅ کلاس جبرانی با موفقیت ثبت شد!",
        `📚 درس: ${newItem.course}`,
        `📌 عنوان: ${newItem.title}`,
        `📅 تاریخ: ${newItem.weekday} ${toPersianDigits(newItem.date)}`,
        `⏰ ساعت: ${toPersianDigits(timeDisplay)}`,
        newItem.location ? `📍 مکان: ${newItem.location}` : "",
        newItem.instructor ? `👨‍🏫 استاد: ${newItem.instructor}` : "",
        `🆔 شناسه: ${newItem.id}`,
        "",
        "⏳ تغییرات تا حدود ۳۰ تا ۶۰ ثانیه روی سایت گیت‌هاب پیجز منتشر می‌شود."
      ]
        .filter(Boolean)
        .join("\n"),
      mainMenuMarkup()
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

  await updateSiteData(
    env,
    (data) => {
      data.classes.push(newClass);
    },
    `bot: add weekly class ${newClass.course} (${newClass.weekday})`
  );

  await clearState(env, userId);

  const timeDisplay = newClass.endTime
    ? `${newClass.startTime} تا ${newClass.endTime}`
    : newClass.startTime;

  await sendMessage(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    [
      "✅ کلاس هفتگی با موفقیت ثبت شد!",
      `📚 درس: ${newClass.course}`,
      `📌 عنوان: ${newClass.title}`,
      `🔁 روز هفته: هر ${newClass.weekday}`,
      `⏰ ساعت: ${toPersianDigits(timeDisplay)}`,
      newClass.location ? `📍 مکان: ${newClass.location}` : "",
      newClass.instructor ? `👨‍🏫 استاد: ${newClass.instructor}` : "",
      `🆔 شناسه: ${newClass.id}`,
      "",
      "⏳ تغییرات تا حدود ۳۰ تا ۶۰ ثانیه روی سایت گیت‌هاب پیجز منتشر می‌شود."
    ]
      .filter(Boolean)
      .join("\n"),
    mainMenuMarkup()
  );
}

async function finalizeNoteItem(
  env: Env,
  chatId: number,
  userId: number,
  state: WizardState,
  attachment: {
    kind: "file" | "link";
    url: string;
    filePath?: string;
    fileName?: string;
    fileSize?: number;
  }
): Promise<void> {
  const newNote: NoteItem = {
    id: makeShortId("n"),
    course: state.draft.course || "عمومی",
    title: state.draft.title || "جزوه",
    url: attachment.url,
    kind: attachment.kind,
    ...(attachment.filePath ? { filePath: attachment.filePath } : {}),
    ...(attachment.fileName ? { fileName: attachment.fileName } : {}),
    ...(attachment.fileSize ? { fileSize: attachment.fileSize } : {}),
    ...(state.draft.description ? { description: state.draft.description } : {}),
    createdAt: new Date().toISOString()
  };

  await updateSiteData(
    env,
    (data) => {
      data.notes.push(newNote);
    },
    `bot: add note ${newNote.course} - ${newNote.title}`
  );

  await clearState(env, userId);

  await sendMessage(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    [
      "✅ جزوه با موفقیت در پوشه درس ثبت شد!",
      `📁 پوشه درس: ${newNote.course}`,
      `📌 عنوان: ${newNote.title}`,
      newNote.fileName ? `📎 فایل: ${newNote.fileName}` : `🔗 لینک: ${newNote.url}`,
      `🆔 شناسه: ${newNote.id}`,
      "",
      "⏳ تغییرات تا حدود ۳۰ تا ۶۰ ثانیه روی سایت گیت‌هاب پیجز منتشر می‌شود."
    ].join("\n"),
    mainMenuMarkup()
  );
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
    await finalizeNoteItem(env, chatId, userId, state, {
      kind: "link",
      url: text
    });
    return;
  }

  let fileId: string | undefined;
  let originalName = "note-file";
  let declaredSize = 0;

  if (message.document) {
    fileId = message.document.file_id;
    originalName = message.document.file_name || "document.pdf";
    declaredSize = message.document.file_size || 0;
  } else if (message.photo && message.photo.length > 0) {
    const largest = message.photo[message.photo.length - 1];
    fileId = largest.file_id;
    originalName = `image-${Date.now()}.jpg`;
    declaredSize = largest.file_size || 0;
  } else if (message.audio) {
    fileId = message.audio.file_id;
    originalName = message.audio.file_name || "audio.mp3";
    declaredSize = message.audio.file_size || 0;
  } else if (message.video) {
    fileId = message.video.file_id;
    originalName = message.video.file_name || "video.mp4";
    declaredSize = message.video.file_size || 0;
  }

  if (!fileId) {
    await sendMessage(
      token,
      chatId,
      "❌ لطفاً یک فایل معتبر (PDF، عکس، زیپ و...) یا یک لینک معتبر (شروع با https://) ارسال کنید:",
      cancelMarkup(false)
    );
    return;
  }

  if (declaredSize > MAX_UPLOAD_BYTES) {
    await sendMessage(
      token,
      chatId,
      "❌ حجم فایل بیشتر از ۱۹ مگابایت است. به دلیل محدودیت تلگرام، فایل‌های حجیم‌تر را در گوگل درایو یا تلگرام آپلود کرده و لینک آن را ارسال کنید:",
      cancelMarkup(false)
    );
    return;
  }

  await sendMessage(token, chatId, "⏳ در حال دریافت و ذخیره فایل در گیت‌هاب...");

  try {
    const fileInfo = await getTelegramFileInfo(token, fileId);
    if ((fileInfo.file_size || 0) > MAX_UPLOAD_BYTES) {
      await sendMessage(
        token,
        chatId,
        "❌ حجم فایل بیشتر از ۱۹ مگابایت است. لطفاً لینک فایل را ارسال کنید:",
        cancelMarkup(false)
      );
      return;
    }

    const bytes = await downloadTelegramFile(token, fileInfo.file_path, MAX_UPLOAD_BYTES);
    const extMatch = fileInfo.file_path.match(/\.([a-zA-Z0-9]{1,8})$/);
    const safeName = sanitizeFileName(
      originalName.includes(".") || !extMatch ? originalName : `${originalName}.${extMatch[1]}`
    );
    const repoPath = `uploads/${Date.now()}-${safeName}`;

    await uploadBinaryFileToRepo(
      env,
      repoPath,
      bytes,
      `bot: upload note file ${safeName}`
    );

    await finalizeNoteItem(env, chatId, userId, state, {
      kind: "file",
      url: `./${repoPath}`,
      filePath: repoPath,
      fileName: safeName,
      fileSize: bytes.byteLength
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (errMsg === "FILE_TOO_LARGE") {
      await sendMessage(
        token,
        chatId,
        "❌ حجم فایل بیشتر از ۱۹ مگابایت است. لطفاً لینک فایل را ارسال کنید:",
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
      const tabs: TabKey[] = tabHint ? [tabHint] : ["notes", "classes", "makeups"];
      for (const tab of tabs) {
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
      [{ text: "🔄 کلاس‌های جبرانی", callback_data: "del_list:makeups:0" }],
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
    const suffix =
      tab === "notes"
        ? ""
        : tab === "classes"
          ? ` (${item.weekday || ""})`
          : ` (${toPersianDigits(item.date || "")})`;
    return [
      {
        text: `🗑 ${item.course} — ${item.title}${suffix}`.slice(0, 60),
        callback_data: `del_ask:${tab}:${item.id}`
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

async function handleQuickCommand(
  env: Env,
  chatId: number,
  text: string
): Promise<boolean> {
  const token = env.TELEGRAM_BOT_TOKEN;

  if (text.startsWith("/add_class")) {
    const payload = text.replace(/^\/add_class\s*/, "");
    const parts = payload.split("|").map((s) => s.trim());

    if (parts.length < 4) {
      await sendMessage(
        token,
        chatId,
        "❌ فرمت دستور ناقص است. نمونه:\n/add_class نام درس | عنوان | شنبه | 10:00-12:00 | مکان | استاد | توضیحات"
      );
      return true;
    }

    const [course, title, rawDay, rawTime, location = "", instructor = "", description = ""] = parts;
    const weekday = normalizeWeekday(rawDay);
    if (!weekday) {
      await sendMessage(
        token,
        chatId,
        "❌ روز هفته نامعتبر است (مثال: شنبه، یکشنبه، دوشنبه، سه‌شنبه، چهارشنبه، پنجشنبه، جمعه)."
      );
      return true;
    }
    const parsedTime = parseTimeRange(rawTime);
    if (!parsedTime) {
      await sendMessage(token, chatId, "❌ ساعت نامعتبر است (مثال: 10:00-12:00).");
      return true;
    }

    const item: ClassItem = {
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
    };

    await updateSiteData(
      env,
      (data) => {
        data.classes.push(item);
      },
      `bot: quick add weekly class ${item.course}`
    );

    await sendMessage(
      token,
      chatId,
      `✅ کلاس هفتگی ثبت شد!\n[${item.course}] ${item.title} — هر ${item.weekday} (${item.id})`,
      mainMenuMarkup()
    );
    return true;
  }

  if (text.startsWith("/add_makeup")) {
    const payload = text.replace(/^\/add_makeup\s*/, "");
    const parts = payload.split("|").map((s) => s.trim());

    if (parts.length < 4) {
      await sendMessage(
        token,
        chatId,
        "❌ فرمت دستور ناقص است. نمونه:\n/add_makeup نام درس | عنوان | 1405/09/26 | 14:00-16:00 | مکان | استاد | توضیحات"
      );
      return true;
    }

    const [course, title, rawDate, rawTime, location = "", instructor = "", description = ""] = parts;
    const parsedDate = parseJalaliDate(rawDate);
    if (!parsedDate) {
      await sendMessage(token, chatId, "❌ تاریخ شمسی نامعتبر است (مثال: 1405/09/26).");
      return true;
    }
    const parsedTime = parseTimeRange(rawTime);
    if (!parsedTime) {
      await sendMessage(token, chatId, "❌ ساعت نامعتبر است (مثال: 14:00-16:00).");
      return true;
    }

    const item: MakeupItem = {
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
    };

    await updateSiteData(
      env,
      (data) => {
        data.makeups.push(item);
      },
      `bot: quick add makeup ${item.course}`
    );

    await sendMessage(
      token,
      chatId,
      `✅ کلاس جبرانی ثبت شد!\n[${item.course}] ${item.title} — ${item.weekday} ${toPersianDigits(item.date)} (${item.id})`,
      mainMenuMarkup()
    );
    return true;
  }

  if (text.startsWith("/add_note")) {
    const payload = text.replace(/^\/add_note\s*/, "");
    const parts = payload.split("|").map((s) => s.trim());
    if (parts.length < 3) {
      await sendMessage(
        token,
        chatId,
        "❌ فرمت دستور ناقص است. نمونه:\n/add_note نام درس | عنوان جزوه | https://example.com/file.pdf | توضیحات"
      );
      return true;
    }

    let course = parts[0];
    let title = parts[1];
    let url = parts[2];
    let description = parts[3] || "";

    // Gracefully accept legacy 5-part format if parts[2] was a date
    if (!isValidHttpUrl(url) && parts.length >= 4 && isValidHttpUrl(parts[3])) {
      url = parts[3];
      description = parts[4] || "";
    }

    if (!isValidHttpUrl(url)) {
      await sendMessage(token, chatId, "❌ لینک باید با http:// یا https:// شروع شود.");
      return true;
    }

    const note: NoteItem = {
      id: makeShortId("n"),
      course: course || "عمومی",
      title: title || "جزوه",
      url,
      kind: "link",
      ...(description ? { description } : {}),
      createdAt: new Date().toISOString()
    };

    await updateSiteData(
      env,
      (data) => {
        data.notes.push(note);
      },
      `bot: quick add note ${note.course}`
    );

    await sendMessage(
      token,
      chatId,
      `✅ جزوه ثبت شد!\n[📁 ${note.course}] ${note.title} (${note.id})`,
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
    await clearState(env, userId);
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
      step: "course",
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
      await sendMessage(token, chatId, "❌ عملیات لغو شد.", mainMenuMarkup());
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

    if (await handleQuickCommand(env, chatId, text)) {
      return;
    }

    const state = await loadState(env, userId);
    if (!state) {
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

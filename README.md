# سامانه اطلاع‌رسانی دانشگاه (GitHub Pages + Telegram Bot via Cloudflare Workers)

یک وب‌سایت ایستا برای میزبانی روی **GitHub Pages** با سه تب:
- **جزوه ها** (آپلود مستقیم فایل از تلگرام داخل ریپو یا ثبت لینک خارجی + نام درس + تاریخ شمسی و روز هفته)
- **ساعت کلاس ها** (مرتب‌شده بر اساس تاریخ شمسی و ساعت + روز هفته)
- **کلاس های جبرانی** (مرتب‌شده بر اساس تاریخ شمسی و ساعت + روز هفته)

## معماری (چرا کاربران سایت نیازی به دسترسی به کلودفلر ندارند؟)

```
[ادمین در تلگرام] ──▶ [سرور تلگرام] ──▶ [Cloudflare Worker] ──(GitHub API)──▶ [مخزن GitHub]
                                                                                     │
[دانشجویان (مرورگر)] ◀────────────────────── [GitHub Pages (فقط گیت‌هاب)] ◀───────────┘
```

- **کلودفلر ورکر** فقط وب‌هوک ربات تلگرام را دریافت می‌کند و فایل‌ها/داده‌ها را از طریق GitHub API در `data/site-data.json` و `uploads/` ذخیره می‌کند.
- **کاربران نهایی** فقط به آدرس `github.io` متصل می‌شوند و مرورگر آن‌ها هیچ درخواستی به Cloudflare ارسال نمی‌کند.

---

## پیش‌نیازها

1. یک حساب **GitHub** (مخزن باید Public باشد تا GitHub Pages در پلن رایگان فعال شود).
2. یک حساب **Cloudflare** (پلن رایگان Workers + KV کافی است).
3. **Node.js 18+** و `npm` برای استقرار ورکر با Wrangler.
4. توکن ربات تلگرام (از `@BotFather`) و شناسه عددی اکانت ادمین (از `@userinfobot`).

---

## گام ۱: شخصی‌سازی و آپلود پروژه روی GitHub Pages

1. فایل [assets/config.js](./assets/config.js) را باز کنید و نام دانشگاه/دانشکده، نیم‌سال و (در صورت نیاز) لینک کانال تلگرام را ویرایش کنید.
2. فایل‌های پروژه را به مخزن GitHub خود Push کنید (شاخه `main`).
3. در تنظیمات مخزن GitHub:
   - وارد **Settings → Pages** شوید.
   - در بخش **Build and deployment**، گزینه **Deploy from a branch** را انتخاب کنید.
   - شاخه را روی `main` و پوشه را روی `/ (root)` بگذارید و **Save** را بزنید.
   - آدرس سایت شما به شکل `https://<GITHUB_USERNAME>.github.io/<REPO_NAME>/` خواهد بود.

---

## گام ۲: ساخت GitHub Token برای دسترسی ورکر به مخزن

1. در GitHub به **Settings → Developer settings → Personal access tokens → Fine-grained tokens** بروید.
2. روی **Generate new token** کلیک کنید:
   - **Repository access**: گزینه **Only select repositories** را انتخاب کرده و همین مخزن را برگزینید.
   - **Permissions → Repository permissions → Contents**: روی **Read and write** بگذارید.
3. توکن ساخته‌شده (`github_pat_...`) را یادداشت کنید.

---

## گام ۳: تنظیم و استقرار Cloudflare Worker

در ترمینال وارد پوشه `worker` شوید:

```bash
cd worker
npm install
```

1. یک KV Namespace برای ذخیره وضعیت مراحل مکالمه ربات بسازید:

```bash
npx wrangler kv namespace create BOT_STATE_KV
```

2. مقدار `id` چاپ‌شده را در فایل [worker/wrangler.jsonc](./worker/wrangler.jsonc) جایگزین `REPLACE_WITH_YOUR_KV_NAMESPACE_ID` کنید.
3. در همان فایل `wrangler.jsonc` مقادیر `GITHUB_OWNER` (نام کاربری گیت‌هاب)، `GITHUB_REPO` (نام مخزن) و `GITHUB_BRANCH` (معمولاً `main`) را تنظیم کنید.
4. تایپ‌های ورکر را همگام‌سازی کنید و بررسی تایپ انجام دهید:

```bash
npm run types
npm run typecheck
```

5. چهار متغیر محرمانه (Secret) را با دستورهای زیر ثبت کنید:

```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN
# توکن ربات گرفته‌شده از BotFather را وارد کنید

npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
# یک رشته رمز تصادفی (مثلاً خروجی openssl rand -hex 24) وارد کنید

npx wrangler secret put ADMIN_USER_IDS
# شناسه عددی اکانت ادمین در تلگرام (برای چند ادمین با ویرگول جدا کنید: 123456789,987654321)

npx wrangler secret put GITHUB_TOKEN
# توکن گیت‌هاب مرحله ۲ را وارد کنید
```

6. ورکر را مستقر کنید:

```bash
npx wrangler deploy
```

آدرس ورکر (مثلاً `https://university-portal-bot.<your-subdomain>.workers.dev`) در خروجی نمایش داده می‌شود.

---

## گام ۴: اتصال وب‌هوک تلگرام به ورکر

دستور زیر را در ترمینال اجرا کنید (مقادیر `<...>` را جایگزین کنید):

```bash
curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://<YOUR_WORKER_URL>/webhook",
    "secret_token": "<TELEGRAM_WEBHOOK_SECRET>"
  }'
```

در پاسخ باید `"ok":true` را ببینید. برای اطمینان از سلامت ورکر می‌توانید آدرس `https://<YOUR_WORKER_URL>/health` را نیز باز کنید.

---

## نحوه استفاده از ربات تلگرام (پنل ادمین)

دستور `/start` را به ربات بفرستید تا منوی شیشه‌ای نمایش داده شود:
- **➕ افزودن جزوه**: دریافت نام درس (پوشه)، عنوان، توضیحات و فایل (تا ۱۹ مگابایت از تلگرام) یا لینک مستقیم فایل (تا ۴۵ مگابایت؛ ربات فایل را دانلود کرده و مستقیماً در مخزن گیت‌هاب ذخیره می‌کند).
- **➕ افزودن کلاس هفتگی** / **➕ افزودن جبرانی**: افزودن کلاس‌های هفتگی (بر اساس روز هفته و ساعت) یا کلاس‌های جبرانی تاریخ‌دار.
- **📦 افزودن دسته‌ای**: اضافه کردن چند جزوه، کلاس و جبرانی پشت‌سرهم به صف و انتشار همه با **۱ کامیت** (تنها ۱ بار بازسازی GitHub Pages).
- **🗑 حذف مورد**: انتخاب بخش و حذف با دکمه شیشه‌ای (فایل آپلودشده مرتبط نیز از ریپو پاک می‌شود).
- **📋 مشاهده لیست**: مشاهده لیست خلاصه تمام موارد همراه با شناسه.

### دستورات سریع تک‌خطی و چندخطی (همه در ۱ کامیت)
می‌توانید یک یا چند خط را همزمان در یک پیام ارسال کنید:
```text
کلاس | ساختمان داده | کلاس هفتگی | شنبه | 10:00-12:00 | کلاس ۲۰۴ | دکتر رضایی
جبرانی | ریاضی مهندسی | جبرانی | 1405/09/26 | 14:00-16:00 | آمفی‌تئاتر ۱ | دکتر محمدی
جزوه | ساختمان داده | جزوه فصل سوم | https://example.com/ch3.pdf | توضیحات
```
دستورات دیگر: `/batch`، `/commit`، `/list`، `/del <id>`، `/cancel`.

> **نکته:** پس از هر تغییر در ربات، GitHub Pages معمولاً ظرف **۳۰ تا ۶۰ ثانیه** سایت را بازسازی می‌کند.

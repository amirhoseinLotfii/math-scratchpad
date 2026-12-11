# تصمیم: تک‌منبع‌شدن پیاده‌سازی PWA / آفلاین (PR #96، #97، #102)

تاریخ: ۱۲۱۱-۱۲ (بر اساس HEAD زمان بررسی: main `30a7a145`، #102 `5f8e3ad`، #96 `d930ca6`، #97 `606ae43`)

## وضعیت واقعی PRها (خوانده‌شده از GitHub)

| PR | شاخه | پایه | وضعیت merge | خلاصه |
|---|---|---|---|---|
| #96 Stage A | `fix/stage-a-review-fixes-20261115-0853` | `main` | **CONFLICTING / DIRTY** — با main خودش تداخل دارد | بازبینی و اصلاح گسترده؛ **۵۶۴ فایل** تغییر |
| #97 Stage B | `feat/stage-b-offline-first-20261115-1014` | **شاخهٔ PR #96** (روی هم سوار شده، نه main) | MERGEABLE / UNSTABLE نسبت به پایهٔ خودش | PWA کامل آفلاین‌اول |
| #102 | `vibe/offline-hard-practice-6e8142` | `main` | MERGEABLE / UNSTABLE (فقط به‌سبب وضعیت CI در زمان بررسی) | محیط تمرین آفلاین محلی |

نکتهٔ مهم: #97 روی #96 سوار است و هر دو با تاریخچهٔ main بیگانه‌اند (`git merge-base` خالی)؛ بنابراین پیش از merge هر دو باید rebase/بازسازی شوند.

## مقایسهٔ فایل‌به‌فایل هم‌پوشانی

| مفهوم | #102 (این PR) | #97 (Stage B) | کامل‌تر | تداخل merge |
|---|---|---|---|---|
| سرویس‌ورکر | `public/sw.js` استاتیک و حداقلی (app shell + precache assetها + `ignoreVary` + پاک‌سازی scoped `math-scratchpad-*`) | `src/pwa/sw.ts` + `scripts/build-sw.mjs` + `scripts/lib/precache-list.mjs` + `sw-image-cache.ts` + `sw-shell-cleanup.ts` + `sw-kill.ts` | **#97** — ساخت متمرکز، فهرست precache خودکار، کش تصاویر، kill-switch، به‌روزرسانی کنترل‌شده | بله — دو SW با نام‌های cache متفاوت روی یک scope |
| ثبت SW | `src/features/offline-practice/register-offline-shell.ts` (تازه: فقط production) | `src/pwa/register-sw.ts` (از ابتدا فقط production + escape hatch + `pwa-control.json`) | **#97** | `src/main.tsx` — هر دو در startup ثبت می‌کنند |
| manifest/نصب | ندارد | `manifest.webmanifest`، آیکن‌ها، `install-app.tsx`، `status-chip.tsx` | **#97** | `src/app/app-header.tsx` — نشان «محلی · آفلاین» #102 در برابر status-chip #97 |
| تست آفلاین مرورگر | `e2e/offline-shell.spec.ts` + `playwright.offline-shell.config.ts` | `e2e/offline/*.offline.spec.ts` (شامل offline-reload-answers، sw-update، kill-switch، installability) | **#97** — پوشش گسترده‌تر | هر دو `playwright.config.ts` و `ci.yml` را تغییر می‌دهند |
| تست‌های persistence | `e2e/persistence/offline-outbox.spec.ts` را تغییر **نمی‌دهد** (فقط با guard SW dev سازگار شد) | همین spec را تغییر می‌دهد | — | تداخل متنی محتمل |
| محیط تمرین محلی | کامل در #102 (`src/features/offline-practice/*`) | ندارد | #102 | بدون تداخل مفهومی |

## توصیه (برای تصمیم مالک؛ در این PR پیاده نمی‌شود)

**PR #97 باید تک‌منبعٔ PWA باشد** و ثبت/سرویس‌ورکر #102 حذف و به آن منتقل شود. دلایل:
1. #97 از ابتدا ثبت را فقط در production محدود کرده — همان اشکالی که CI این PR را در `sync-cross-browser` قرمز کرد (SW روی dev server، شکستن route interception در Firefox/WebKit) در #97 وجود ندارد.
2. #97 قابلیت‌های حیاتی دارد که `public/sw.js` حداقلی ندارد: manifest/نصب‌پذیری، kill-switch و کنترل از راه دور، جریان به‌روزرسانی، کش تصاویر، لیست precache خودکار از build.
3. نگه‌داشتن دو SW یعنی دو رفتار cache رقابتی روی یک scope — ریسک خراب داده در reload آفلاین.
4. سهم واقعی #102 «محیط تمرین آفلاین» است (جداسازی ذخیره‌سازی، پاک‌سازی، خروجی مدرس) که مستقل از PWA ارزش دارد؛ اگر SW #97 زودتر merge شود، #102 فقط باید `public/sw.js`، `register-offline-shell.ts`، `e2e/offline-shell.spec.ts` و config آن را حذف و مستندات را به راه‌اندازی #97 ارجاع دهد.

ترتیب پیشنهادی merge: **#96 (پس از حل تداخل با main و کاهش ریسک ۵۶۴ فایل) → #97 → سپس rebase #102**.

## پرسش‌های باز برای مالک

1. آیا #96 باید قبل از #97 merge شود؟ (زیربنای #97 است ولی با main تداخل دارد و ۵۶۴ فایل را می‌تواند بازنویسی کند.)
2. آیا تمرین آفلاین #102 باید در نسخهٔ نصب‌شدهٔ PWA (#97) هم در دسترس باشد؟ (در این صورت آیتم منو و کلیدهای ذخیره‌سازی باید با standalone.html و kill-switch #97 تست شوند.)
3. با حذف `public/sw.js` از #102، آیا تست مرورگر `e2e/offline-shell.spec.ts` باید به suite آفلاین #97 منتقل شود یا حذف شود؟
4. نشان «محلی · آفلاین» (تمرین محلی #102) با status-chip (#97) چطور ترکیب شود؟ هر دو جای یکسان هدر را می‌گیرند.
5. سیاست cache تصاویر و بانک سؤال آفلاین #97 (`offline-bank-cache.ts`) با کلیدهای مستقل تمرین #102 تعامل دارد؛ آیا پاک‌سازی تمرین باید کش‌های #97 را هم هدف بگیرد (در حال حاضر فقط کلیدهای خودش را)؟

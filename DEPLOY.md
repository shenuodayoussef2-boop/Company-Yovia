# تشغيل الموقع: فورم التواصل ولوحة الإدارة

الموقع ده فيه باك إند صغير على Vercel (مجلد `api/` + `lib/`). عشان يشتغل على الاستضافة لازم
ستة متغيرات بيئة (Environment Variables) متسجلة في إعدادات مشروع `company-yovia` على Vercel
(Settings → Environment Variables)، لكل البيئات (Production / Preview / Development):

| المتغير | إيه هو | منين تجيبه |
|---|---|---|
| `GH_TOKEN` | توكن GitHub بيسمح للسيرفر يقرأ ويكتب ملفات الموقع | GitHub → Settings → Developer settings → Personal access token، صلاحية Contents: Read and write على ريبو `Company-Yovia` بس |
| `SMTP_USER` | إيميل يوفيا اللي بيبعت منه الفورم | `yoviaaicompany3@gmail.com` |
| `SMTP_PASS` | App Password بتاع نفس الإيميل (مش باسورد الحساب) | Google Account → Security → App passwords (لازم 2-Step Verification مفعّل) |
| `MAIL_TO` | الإيميل اللي رسايل الفورم بتوصله | `yoviaaicompany3@gmail.com` |
| `ADMIN_PASSWORD` | باسورد دخول لوحة الإدارة `/admin.html` | الباسورد اللي انت اختارته، ومحفوظ في الـ Vault |
| `SESSION_SECRET` | نص عشوائي طويل بيوقّع جلسة الدخول | أي نص عشوائي 32 حرف أو أكتر |

بعد ما تضيفهم: Deployments → آخر Deploy → Redeploy (المتغيرات مش بتتقرأ غير بعد نشر جديد).

## إزاي تتأكد إنه شغال

افتح `https://company-yovia.vercel.app/api/health` — لازم كل القيم تطلع `true`:

```json
{"ok":true,"env":{"adminPassword":true,"sessionSecret":true,"smtpPass":true,"ghToken":true}}
```

لو أي واحدة `false` يبقى المتغير مش متسجل أو محتاج Redeploy.

## إزاي البيانات بتتخزن

مفيش قاعدة بيانات: السيرفر بيقرأ ويكتب ملفين في نفس الريبو عن طريق GitHub API.

- `data/content.json` — الموظفين والمشاريع اللي بتظهر على الموقع.
- `data/messages.json` — رسايل فورم التواصل (آخر 500 رسالة).

كل إضافة أو تعديل من لوحة الإدارة بيبقى Commit في الريبو، فالتاريخ كله محفوظ ويرجع لأي وقت.
الصور بتتحول لـ base64 وتتخزن جوه نفس الملفات (حد أقصى 400KB للصورة الشخصية و600KB لصورة المشروع).

## ملاحظات

- الفورم بيبعت إيميل حقيقي عن طريق Gmail SMTP (بورت 465، ومن غير أي مكتبات خارجية).
- لو الإيميل فشل، الرسالة بتبقى محفوظة في `data/messages.json` وبتظهر في تبويب "الرسائل" في لوحة الإدارة.
- حد الإرسال: 6 رسايل في الساعة من نفس الـ IP، و12 محاولة دخول كل ربع ساعة.
- الباسوردات والتوكنات **مش** موجودة في الكود ولا في الريبو، كلها في متغيرات البيئة على Vercel.

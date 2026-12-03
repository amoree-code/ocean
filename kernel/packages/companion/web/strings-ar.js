// Arabic UI text, keyed by the English string. Iraqi-leaning wording where a UI label allows it.
// Written by Claude, not yet reviewed by a native reader: flagged for the owner (T-347 S4).
// tests/i18n.test.mjs fails when a UI string has no entry here or an entry is no longer used.
(() => {
  const t = {
    General: "عام",
    Appearance: "المظهر",
    Background: "الخلفية",
    Panel: "اللوحة",
    "Raised surface": "السطح البارز",
    Text: "النص",
    "Dim text": "النص الخافت",
    "Faint lines": "الخطوط الباهتة",
    "Alert red": "أحمر التنبيه",
    Warning: "تحذير",
    Language: "اللغة",
    "The language of Settings and the setup flow. Arabic also mirrors the layout right to left.":
      "لغة الإعدادات وشاشة التهيئة. العربية تقلب الواجهة من اليمين لليسار.",
    Setup: "التهيئة",
    "Walk through the first-run choices again: look, the eye, approvals and start on login.":
      "مرّ على خيارات أول تشغيل مرة ثانية: المظهر، العين، الموافقات والتشغيل عند الدخول.",
    "Run setup again": "شغّل التهيئة من جديد",
    "Open the dashboard at launch": "افتح لوحة التحكم عند التشغيل",
    "Off keeps Ocean in the menu bar until you open it from the icon or the shortcut.":
      "الإطفاء يخلي Ocean بشريط القائمة لين تفتحه من الأيقونة أو بالاختصار.",
    Startup: "بدء التشغيل",
    "Start Ocean when you log in": "شغّل Ocean عند تسجيل الدخول",
    "Adds a login item so Ocean is in the menu bar after you sign in.":
      "يضيف عنصر تسجيل دخول حتى يكون Ocean بشريط القائمة بعد ما تسجّل الدخول.",
    "Show the Dock icon": "أظهر أيقونة الـ Dock",
    "Off makes Ocean a menu bar only app.":
      "الإطفاء يخلي Ocean تطبيق بشريط القائمة بس.",
    Theme: "السمة",
    "The base look. Colour overrides below are layered on top of it.":
      "المظهر الأساسي. تعديلات الألوان اللي تحت تنحط فوقه.",
    "Auto (follows macOS)": "تلقائي (يتبع macOS)",
    Dark: "داكن",
    Paper: "ورقي",
    "High contrast": "تباين عالي",
    "Custom colours": "ألوان مخصصة",
    "Override any colour. The meter shows the contrast ratio; below 4.5 it warns but never blocks.":
      "غيّر أي لون. المقياس يعرض نسبة التباين؛ إذا نزلت عن 4.5 يحذرك بس ما يمنعك.",
    "Text and interface size": "حجم النص والواجهة",
    "Scales the whole dashboard.": "يكبّر أو يصغّر لوحة التحكم كلها.",
    "Display font": "خط العرض",
    "A font family name. Empty keeps the shipped font; it is always the fallback.":
      "اسم عائلة الخط. إذا تركته فارغ يبقى الخط الأصلي، وهو دائماً البديل.",
    Fonts: "الخطوط",
    "shipped font": "الخط الأصلي",
    "Body font": "خط النص",
    "Monospace font": "خط ثابت العرض",
    "Arabic font": "الخط العربي",
    "Reduce motion": "قلّل الحركة",
    "Turns off the dashboard's animations.": "يطفي حركات لوحة التحكم.",
    Motion: "الحركة",
    "CSS snippets": "مقتطفات CSS",
    "Files in the snippets folder. Each one has its own switch. They change looks only: the page has no network and no token.":
      "ملفات من مجلد المقتطفات. كل واحد إله مفتاح. تغيّر الشكل بس: الصفحة ما إلها شبكة ولا رمز وصول.",
    "Custom CSS": "CSS مخصص",
    Eye: "العين",
    "Where the eye lives.": "وين تكون العين.",
    Off: "مطفي",
    On: "مفعّل",
    "Menu bar": "شريط القائمة",
    "Floating eye": "عين عايمة",
    "Floating eye with bubbles": "عين عايمة مع فقاعات",
    "Eye size": "حجم العين",
    Small: "صغير",
    Medium: "متوسط",
    Large: "كبير",
    "Screen corner": "زاوية الشاشة",
    "Top left": "أعلى اليسار",
    "Top right": "أعلى اليمين",
    "Bottom left": "أسفل اليسار",
    "Bottom right": "أسفل اليمين",
    "Hide in full-screen apps": "أخفِ العين بتطبيقات ملء الشاشة",
    "Approval card": "بطاقة الموافقة",
    "Notification banner": "شريط الإشعار",
    "Quiet hours": "ساعات الهدوء",
    "Quiet from": "الهدوء من",
    "Quiet until": "الهدوء لين",
    "Confirm before approving": "تأكيد قبل الموافقة",
    Never: "أبداً",
    "Risky ones only": "الخطيرة بس",
    Always: "دائماً",
    "The eye speaks": "العين تحجي",
    "The eye listens": "العين تسمع",
    Minimal: "أدنى",
    Balanced: "متوازن",
    Everything: "كل شي",
    "Menu bar eye only. No voice, nothing connected, no start on login.":
      "عين شريط القائمة بس. بدون صوت، بدون ربط، بدون تشغيل عند الدخول.",
    "Floating eye with text bubbles, the approval card, theme follows macOS.":
      "عين عايمة مع فقاعات نصية وبطاقة الموافقة، والسمة تتبع macOS.",
    "Floating eye, voice in and out, notifications, start on login.":
      "عين عايمة، صوت إدخال وإخراج، إشعارات، وتشغيل عند الدخول.",
    "Could not save: {0}": "تعذّر الحفظ: {0}",
    Settings: "الإعدادات",
    "Settings (⌘,)": "الإعدادات (⌘,)",
    "Differs from the default": "يختلف عن الافتراضي",
    "{0} hex": "{0} (رمز اللون)",
    reset: "إعادة",
    "{0} on {1}": "{0} على {1}",
    "fails AA": "ما يجتاز AA",
    "AA ok": "يجتاز AA",
    "No .css files in the snippets folder yet.":
      "ماكو ملفات CSS بمجلد المقتطفات لحد الآن.",
    "Open snippets folder": "افتح مجلد المقتطفات",
    "Snippets folder: {0}": "مجلد المقتطفات: {0}",
    Rescan: "إعادة الفحص",
    Dismiss: "إخفاء",
    "Nothing differs from the defaults.": "ماكو شي يختلف عن الافتراضي.",
    "No setting matches.": "ماكو إعداد يطابق.",
    "reset section": "إعادة القسم",
    Apply: "تطبيق",
    Cancel: "إلغاء",
    "Search settings": "ابحث بالإعدادات",
    "Close settings": "إغلاق الإعدادات",
    Export: "تصدير",
    "Exported to {0}": "تم التصدير إلى {0}",
    "That file is too large to be a settings export.":
      "هذا الملف أكبر من أن يكون تصدير إعدادات.",
    "Replace your settings with {0} from the file ({1} not recognised, ignored)?":
      "استبدال إعداداتك بـ {0} من الملف (تم تجاهل {1} غير معروف)؟",
    "Replace your settings with {0} from the file?":
      "استبدال إعداداتك بـ {0} من الملف؟",
    "Imported.": "تم الاستيراد.",
    Import: "استيراد",
    "Reset all": "إعادة الكل",
    "Reset every setting to its default?": "ترجّع كل الإعدادات للافتراضي؟",
    "All settings reset.": "رجعت كل الإعدادات للافتراضي.",
    "Changed only": "المتغيّرة بس",
    "Saved now. It starts working in an upcoming update.":
      "انحفظ هسه. يشتغل بتحديث جاي.",
    "Welcome to Ocean": "أهلاً بيك بـ Ocean",
    "A few quick choices, about a minute. Every step can be skipped and all of it stays editable in Settings.":
      "كم اختيار سريع، حوالي دقيقة. تكدر تتخطى أي خطوة، وكل شي يبقى تكدر تعدله من الإعدادات.",
    "Start from a preset": "ابدأ من إعداد جاهز",
    Suggested: "مقترح",
    "A preset only fills the switches. You see and change each one in the next steps.":
      "الإعداد الجاهز يعبّي المفاتيح بس. تشوف كل واحد وتغيّره بالخطوات الجاية.",
    "Ocean connection": "الاتصال بـ Ocean",
    "The dashboard reads from the Ocean service running on this Mac.":
      "لوحة التحكم تقرا من خدمة Ocean الشغّالة على هذا الماك.",
    "Checking the Ocean service…": "جاري فحص خدمة Ocean…",
    "Ocean is not set up on this Mac yet. Start the service once in a terminal, then check again.":
      "Ocean مو مهيّأ على هذا الماك لحد الآن. شغّل الخدمة مرة وحدة بالطرفية، وبعدها افحص من جديد.",
    "No Ocean API token in the keychain yet. Start the service once, then check again.":
      "ماكو رمز وصول لـ Ocean بسلسلة المفاتيح لحد الآن. شغّل الخدمة مرة وحدة، وبعدها افحص من جديد.",
    "The service is not answering on port {0}. Start it, then check again.":
      "الخدمة ما ترد على المنفذ {0}. شغّلها، وبعدها افحص من جديد.",
    "Connected to the Ocean service on port {0}.":
      "متصل بخدمة Ocean على المنفذ {0}.",
    "Start it with:": "شغّلها بهذا الأمر:",
    "Check again": "افحص من جديد",
    "You can continue without it. The dashboard keeps retrying in the background.":
      "تكدر تكمل بدونها. لوحة التحكم تظل تحاول بالخلفية.",
    Look: "المظهر",
    "Pick a theme. It applies right away.": "اختار سمة. تنطبق فوراً.",
    "Fonts, custom colours and motion are in Settings > Appearance.":
      "الخطوط والألوان المخصصة والحركة موجودة بالإعدادات > المظهر.",
    "The eye": "العين",
    "Where should the eye live?": "وين تريد العين تكون؟",
    "Saved now. The eye itself arrives in an upcoming update.":
      "انحفظ هسه. العين نفسها تجي بتحديث جاي.",
    "Checking macOS…": "جاري الفحص من macOS…",
    "macOS login item: on": "عنصر تسجيل الدخول بـ macOS: مفعّل",
    "macOS login item: off": "عنصر تسجيل الدخول بـ macOS: مطفي",
    "This does not match your choice: macOS did not accept the change.":
      "هذا ما يطابق اختيارك: macOS ما قبل التغيير.",
    "Could not change the login item: {0}": "تعذّر تغيير عنصر تسجيل الدخول: {0}",
    "Approvals and login": "الموافقات وتسجيل الدخول",
    "How Ocean asks you before an agent acts, and whether it starts with your Mac.":
      "كيف Ocean يسألك قبل ما يسوي الوكيل شي، وإذا يشتغل مع تشغيل جهازك.",
    "The approval choices are saved now and start working in an upcoming update. The login item is applied right away.":
      "خيارات الموافقة تنحفظ هسه وتشتغل بتحديث جاي. عنصر تسجيل الدخول ينطبق فوراً.",
    Change: "تغيير",
    Upcoming: "قريباً",
    "All set": "تمام، خلصنا",
    "This is what you chose. Run setup again any time from Settings > General.":
      "هاي اختياراتك. تكدر تشغّل التهيئة من جديد بأي وقت من الإعدادات > عام.",
    "Upcoming means it is saved and starts working in a later update.":
      "قريباً يعني انحفظ ويشتغل بتحديث لاحق.",
    "Skip setup": "تخطَّ التهيئة",
    "Step {0} of {1}": "الخطوة {0} من {1}",
    Back: "رجوع",
    "Skip this step": "تخطَّ هذي الخطوة",
    Finish: "إنهاء",
    Next: "التالي",
    "Open Settings": "افتح الإعدادات",
  };
  if (typeof module !== "undefined" && module.exports) module.exports = t;
  else globalThis.OceanStringsAr = t;
})();

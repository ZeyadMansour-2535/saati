/**
 * ساعاتي — السيرفر (Apps Script)
 * ---------------------------------------------------------------
 * بترجّع JSON فيه كل اللي الصفحة محتاجاه: القبض والساعات والخطة والمهام.
 *
 * التركيب:
 *  1) افتح الشيت > Extensions > Apps Script
 *  2) الصق الكود ده كله في ملف Code.gs
 *  3) Deploy > New deployment > Web app
 *       Execute as: Me
 *       Who has access: Anyone with the link
 *  4) خد رابط الـ /exec وحطه في config.js عند الصفحة
 *
 * ملاحظة: التنبيهات بالإيميل مش موجودة هنا — دي في نسخة أبلكيشن جوجل،
 * عشان مايبقاش فيه تريجرين بيبعتوا نفس الإيميل مرتين.
 */

/** آي دي الشيت — لو الكود مربوط بالشيت سيبها زي ما هي */
var SPREADSHEET_ID = '1V0cmvRECSj_b0Sn34IQAfU4HLilfophAsBUYJ-kF6Pk';

/** التوقيت اللي بيتحسب عليه اليوم */
var TZ = 'Africa/Cairo';

/** الشهر اللي التطبيق بيعرضه — غيّر السطر ده بس */
var MONTH = '12/2026';

/** هدف القبض بالجنيه */
var TARGET = 4300;

/** أقصى ساعات في اليوم العادي، وساعات اليوم الضبل */
var MAX_NORMAL = 10;
var MAX_DOUBLE = 15;

/** لو مفيش قبض في الشهر، سعر الساعة الافتراضي (3200 على 26 يوم على 8 ساعات) */
var RATE_FALLBACK = 3200 / 26 / 8;

/* اللغة المطلوبة للطلب الحالي (بتتظبط في doGet) */
var EN_ = false;

var TASKS_SHEET = 'مهامي';
var TASKS_HEADER = ['التاريخ', 'الوقت', 'المهمة', 'خلصت؟', 'تنبيه اتبعت', 'تاريخ الخلاص'];

/**
 * مكان الأرقام في كل شهر. أي شهر مش موجود هنا بيتدوّر عليه في الورقة نفسها،
 * ولو مالقيش رقم واحد واضح بيرجع "-" بدل أي رقم غلط.
 */
var MONTH_MAP = {
  '12/2026':      { total: 'D33', pay: 'D34', payNet: 'D35' },
  '12/2026 قديم': { total: 'D33', pay: 'D34', payNet: 'D35' },
  '11/2026':      { total: 'D32', pay: 'D33', payNet: 'D34' },
  '10/2026':      { total: 'E33', pay: 'E34', payNet: 'E35' },
  '9/2026':       { total: 'E32', pay: 'E33', payNet: 'E35' },
  '8/2026':       { total: 'D34', pay: 'E34', payNet: 'E36' },
  '8/2026 قديم':  { total: 'D34', pay: 'E34', payNet: 'E36' },
  '7/2026':       { total: 'D33', pay: 'E33' },
  '7/2026 قديم':  { total: 'D33', pay: 'E33' },
  '6/2026':       { sum: 'E2:E31' },
  '6/2026 قديم':  { sum: 'E2:E31' },
  '5/2026':       { total: 'E33', pay: 'F33' },
  '4/2026':       { total: 'E32' },
  '3/2026':       { total: 'E33' },
  '2/2026':       { total: 'E30' },
  '2/2026 قديم':  { total: 'E30' },
  '1/2026':       { total: 'D33' },
  '1/2026 قديم':  { total: 'D33' }
};

/* ============================ نقطة الدخول ============================ */

function doGet(e) {
  var out;
  try {
    var action = (e && e.parameter) ? String(e.parameter.action || '') : '';
    var lang = (e && e.parameter && String(e.parameter.lang || '') === 'en') ? 'en' : 'ar';
    EN_ = (lang === 'en');
    if (action === 'monthPdf') out = monthPdf_(e.parameter.month, lang);
    else out = buildPayload_(lang);
  } catch (err) {
    out = { ok: false, error: 'حصلت مشكلة في السيرفر: ' + (err && err.message ? err.message : String(err)) };
  }

  var json = JSON.stringify(out);

  /* JSONP: الصفحة على GitHub Pages origin تاني، فالمتصفح بيمنع fetch عادي.
     لو الطلب جاي بـ callback بنرجّع سكربت صغير بدل JSON خام. */
  var cb = e && e.parameter ? e.parameter.callback : '';
  if (cb && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(cb)) {
    return ContentService.createTextOutput(cb + '(' + json + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

function buildPayload_(lang) {
  var en = (lang === 'en');
  var dash = getDashboard();
  var tasks = readTasks_();
  return {
    ok: dash.ok !== false,
    error: dash.error || '',
    updated: dash.updated || '',
    data: dash.data || {},
    plan: dash.plan || {},
    lang: en ? 'en' : 'ar',
    tasks: tasks,
    archive: archiveInfo_()
  };
}

/* ===================== سجل الشهر اللي فات كـ PDF ===================== */

/** المدة اللي سجل الشهر اللي فات بيفضل فيها في الصفحة (من أول الشهر لحد يوم 5) */
var ARCHIVE_DAYS = 5;

/** اسم الشهر اللي فات "11/2026" من تاريخ */
function prevMonthName_(now) {
  var d = now || new Date();
  var y = d.getFullYear(), m = d.getMonth();   /* m من 0 لـ 11 */
  if (m === 0) return '12/' + (y - 1);
  return m + '/' + y;
}

/**
 * هل في سجل شهر فات معروض دلوقتي؟ بيرجع { month, until } أو null.
 * الشرط: النهارده بين 1 و 5، وورقة الشهر اللي فات موجودة وفيها أيام مسجلة.
 */
function archiveInfo_(now) {
  var d = now || new Date();
  if (d.getDate() > ARCHIVE_DAYS) return null;

  var name = prevMonthName_(d);
  var info = monthInfo_(name);
  if (!info) return null;

  var sh = ss_().getSheetByName(name);
  if (!sh) return null;

  var any = false;
  try {
    var vals = sh.getRange(2, 2, info.days, 2).getValues();
    for (var i = 0; i < vals.length; i++) {
      if (String(vals[i][0] == null ? '' : vals[i][0]).trim() || String(vals[i][1] == null ? '' : vals[i][1]).trim()) { any = true; break; }
    }
  } catch (e2) { return null; }
  if (!any) return null;

  var until = Utilities.formatDate(new Date(d.getFullYear(), d.getMonth(), ARCHIVE_DAYS), TZ, 'yyyy-MM-dd');
  return { month: name, until: until };
}

/**
 * بيبني PDF لسجل شهر كامل ويرجعه base64، والتطبيق بيحوّله ملف وينزّله.
 * بيتعمل وقت الطلب نفسه، مش بيتخزن في Drive، ومش بيلمس ورقة الشهر خالص.
 * مسموح بس لشهور خلصت (أي شهر قبل شهر النهارده).
 */
function monthPdf_(monthName, lang) {
  var en = (lang === 'en');
  var vacWord = en ? 'Vacation' : 'اجازة';
  var name = String(monthName || '').trim();
  if (!/^\d{1,2}\/\d{4}$/.test(name)) return { ok: false, error: 'شهر غلط' };

  var info = monthInfo_(name);
  if (!info) return { ok: false, error: 'شهر غلط' };

  var now = new Date();
  var curName = (now.getMonth() + 1) + '/' + now.getFullYear();
  /* الشهر الحالي مسموح: بيطلع الملف بأيام الشهر اللي اتسجلت لحد دلوقتي */
  var isCurrent = (name === curName);

  var sh = ss_().getSheetByName(name);
  if (!sh) return { ok: false, error: 'مفيش ورقة للشهر ده' };

  var cells = cellsForMonth_(name);
  var hoursCol = 4;
  var mCol = String(cells.total || '').match(/^([A-Z]+)\d+$/);
  if (mCol) hoursCol = columnNumber_(mCol[1]);

  var rows = '', total = 0, workedDays = 0, vacDays = 0;
  var vals;
  try {
    vals = sh.getRange(2, 1, info.days, Math.max(hoursCol, 3)).getValues();
  } catch (e) { return { ok: false, error: 'مش قادر أقرا الشهر' }; }

  for (var i = 0; i < vals.length; i++) {
    var day = i + 1;
    var b = pdfTime_(vals[i][1]);
    var c = pdfTime_(vals[i][2]);
    var h = num_(vals[i][hoursCol - 1]);
    var isVac = /اجاز/.test(b) && /اجاز/.test(c);
    var hasAny = b !== '' || c !== '';

    if (isVac) vacDays++;
    if (h !== null) { total += h; workedDays++; }
    if (!hasAny && h === null) continue;

    rows += '<tr' + (isVac ? ' class="vac"' : '') + '>' +
      '<td class="d">' + day + '</td>' +
      '<td>' + (isVac ? vacWord : escHtml_(b)) + '</td>' +
      '<td>' + (isVac ? vacWord : escHtml_(c)) + '</td>' +
      '<td class="h">' + (h === null ? '' : hours_(h)) + '</td>' +
    '</tr>';
  }

  var totalCell = null, payCell = null;
  try { if (cells.total) totalCell = num_(sh.getRange(cells.total).getValue()); } catch (e3) {}
  try { if (cells.pay) payCell = num_(sh.getRange(cells.pay).getValue()); } catch (e4) {}
  if (totalCell !== null) total = totalCell;

  var title = en
    ? ('Month log ' + info.m + '/' + info.y + (isCurrent ? ' (so far)' : ''))
    : ('سجل شهر ' + arabicNum_(info.m) + '/' + info.y + (isCurrent ? ' (لحد النهارده)' : ''));
  var html = '<html dir="' + (en ? 'ltr' : 'rtl') + '"><head><meta charset="utf-8"><style>' +
    'body{font-family:Arial,"Helvetica Neue",sans-serif;padding:18px;color:#111}' +
    'h1{font-size:19px;margin:0 0 2px}' +
    '.sub{color:#555;font-size:12px;margin-bottom:12px}' +
    'table{width:100%;border-collapse:collapse;font-size:12.5px}' +
    'th,td{border:1px solid #d8d8d8;padding:5px 7px;text-align:center}' +
    'th{background:#f1f1f1;font-size:12px}' +
    'tr.vac td{background:#f7f7f7;color:#666}' +
    'td.h{font-weight:bold}' +
    '.sum{margin-top:14px;font-size:13px}' +
    '.sum b{font-size:15px}' +
    '</style></head><body>' +
    '<h1>' + title + '</h1>' +
    '<div class="sub">' + (en
      ? ('Worked days: ' + workedDays + ' · Vacation days: ' + vacDays)
      : ('أيام الشغل: ' + workedDays + ' · أيام أجازة: ' + vacDays)) + '</div>' +
    '<table><thead><tr>' + (en
      ? '<th>Day</th><th>In</th><th>Out</th><th>Hours</th>'
      : '<th>اليوم</th><th>حضور</th><th>انصراف</th><th>ساعات</th>') + '</tr></thead>' +
    '<tbody>' + rows + '</tbody></table>' +
    '<div class="sum">' + (en ? 'Total hours: ' : 'إجمالي الساعات: ') + '<b>' + hours_(total) + '</b>' +
    (payCell !== null ? (en ? ' · Pay: ' : ' · القبض: ') + '<b>' + money_(payCell) + '</b>' : '') +
    '</div></body></html>';

  var blob;
  try {
    blob = Utilities.newBlob(html, 'text/html', 'saati.html').getAs('application/pdf');
  } catch (e5) {
    return { ok: false, error: 'مش قادر أطلع الـ PDF' };
  }
  blob.setName('saati-' + name.replace('/', '-') + '.pdf');

  return {
    ok: true,
    month: name,
    filename: (en ? 'saati-log-' : 'سجل-') + name.replace('/', '-') + '.pdf',
    bytes: blob.getBytes().length,
    b64: Utilities.base64Encode(blob.getBytes())
  };
}

/** خلية وقت في الـ PDF: 12 ساعة زي الشيت، ولو مكتوبة نص بنسيبها */
function pdfTime_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'h:mm');
  return String(v == null ? '' : v).trim();
}

/** "D" -> 4 */
function columnNumber_(letters) {
  var s = String(letters || '').toUpperCase(), n = 0;
  for (var i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
  return n;
}

function escHtml_(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ============================ إضافة مهمة ============================ */

/**
 * doPost: التطبيق بيضيف مهمة من الموبايل.
 * البيئة دي مفيهاش headers للـ CORS، فالصفحة بتبعت POST بسيط
 * (text/plain من غير preflight) وبتتأكد بعدها إن السطر نزل بالـ GET.
 */
function doPost(e) {
  var out;
  try {
    var body = {};
    if (e && e.postData && e.postData.contents) {
      try { body = JSON.parse(e.postData.contents); } catch (err) { body = {}; }
    }
    var action = String(body.action || (e && e.parameter ? e.parameter.action : '') || '');
    if (action === 'addTask') out = addTask_(body);
    else if (action === 'saveShift') out = saveShift_(body);
    else if (action === 'setVacation') out = setVacation_(body);
    else if (action === 'setTaskDone') out = setTaskDone_(body);
    else out = { ok: false, error: 'طلب مش معروف' };
  } catch (err) {
    out = { ok: false, error: 'حصلت مشكلة في السيرفر: ' + (err && err.message ? err.message : String(err)) };
  }
  return ContentService.createTextOutput(JSON.stringify(out))
    .setMimeType(ContentService.MimeType.JSON);
}

/** ورقة المهام بتتعمل لوحدها أول مرة لو مش موجودة،
 *  ولو موجودة من قبل بنكمّل بس عنوان عمود تاريخ الخلاص من غير ما نلمس أي حاجة تانية */
function ensureTasksSheet_(ss) {
  var sh = ss.getSheetByName(TASKS_SHEET);
  if (!sh) {
    sh = ss.insertSheet(TASKS_SHEET);
    sh.getRange(1, 1, 1, TASKS_HEADER.length).setValues([TASKS_HEADER]).setFontWeight('bold');
    sh.setFrozenRows(1);
    return sh;
  }
  var head = sh.getRange(1, 1, 1, TASKS_HEADER.length).getValues()[0];
  var missing = false;
  for (var i = 0; i < TASKS_HEADER.length; i++) {
    if (String(head[i] == null ? '' : head[i]).trim() === '') missing = true;
  }
  if (missing) {
    sh.getRange(1, 1, 1, TASKS_HEADER.length).setValues([TASKS_HEADER]).setFontWeight('bold');
  }
  return sh;
}

/** خلية تاريخ أو وقت -> نص زي ما بنتعامل بيه في باقي الكود */
function cellDate_(v) {
  return (v instanceof Date) ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : String(v == null ? '' : v).trim();
}
function cellTime_(v) {
  return (v instanceof Date) ? Utilities.formatDate(v, TZ, 'HH:mm') : String(v == null ? '' : v).trim();
}

/**
 * تعليم مهمة إنها خلصت أو رجوعها.
 * body: { row, task, date, time, done:true|false }
 * - بيكتب D (خلصت؟) TRUE/FALSE و F (تاريخ الخلاص) بتاريخ النهارده أو فاضي.
 * - لو رقم الصف اتغيّر (حد زوّد صف مثلاً) بيدوّر على نفس المهمة بالتاريخ والوقت.
 */
function setTaskDone_(body) {
  var b = body || {};
  var done = b.done === true || String(b.done).toLowerCase() === 'true';
  var wantRow = Number(b.row) || 0;
  var taskTxt = String(b.task == null ? '' : b.task).trim();
  var dateTxt = String(b.date == null ? '' : b.date).trim();
  var timeTxt = String(b.time == null ? '' : b.time).trim();

  if (!taskTxt) return { ok: false, error: 'مفيش مهمة' };

  var ss = ss_();
  var sh = ensureTasksSheet_(ss);
  var last = sh.getLastRow();
  if (last < 2) return { ok: false, error: 'مفيش مهام في الشيت' };

  var n = Math.min(last - 1, 300);
  var vals = sh.getRange(2, 1, n, TASKS_HEADER.length).getValues();

  var hit = 0;
  if (wantRow >= 2 && wantRow <= last) {
    var idx = wantRow - 2;
    if (idx < vals.length && String(vals[idx][2] == null ? '' : vals[idx][2]).trim() === taskTxt) hit = wantRow;
  }
  if (!hit) {
    for (var i = 0; i < vals.length; i++) {
      if (String(vals[i][2] == null ? '' : vals[i][2]).trim() !== taskTxt) continue;
      if (dateTxt && cellDate_(vals[i][0]) !== dateTxt) continue;
      if (timeTxt && cellTime_(vals[i][1]) !== timeTxt) continue;
      hit = i + 2;   /* آخر واحدة مطابقة */
    }
  }
  if (!hit) return { ok: false, error: 'مش لاقي المهمة في الشيت' };

  var today = todayKey_();
  sh.getRange(hit, 4).setValue(done);
  var cell = sh.getRange(hit, 6);
  cell.setNumberFormat('@');
  cell.setValue(done ? today : '');

  return { ok: true, row: hit, done: done, doneDate: done ? today : '', task: taskTxt };
}

function addTask_(body) {
  var task = String(body.task == null ? '' : body.task).trim();
  if (!task) return { ok: false, error: 'المهمة فاضية' };
  if (task.length > 200) task = task.slice(0, 200);

  var date = normalizeDate_(body.date);
  var time = normalizeTime_(body.time);

  var ss = ss_();
  var sh = ensureTasksSheet_(ss);

  /* لو نفس المهمة اتبعتت مرتين (الشبكة قطعت والموبايل عاد وأرسل) ما نكررهاش */
  var last = sh.getLastRow();
  if (last >= 2) {
    var n = Math.min(last - 1, 300);
    var vals = sh.getRange(2, 1, n, TASKS_HEADER.length).getValues();
    for (var i = 0; i < vals.length; i++) {
      var d = (vals[i][0] instanceof Date) ? Utilities.formatDate(vals[i][0], TZ, 'yyyy-MM-dd') : String(vals[i][0] || '').trim();
      var t = (vals[i][1] instanceof Date) ? Utilities.formatDate(vals[i][1], TZ, 'HH:mm') : String(vals[i][1] || '').trim();
      var x = String(vals[i][2] || '').trim();
      if (d === date && t === time && x === task) {
        return { ok: true, dup: true, task: { date: date, time: time, task: task } };
      }
    }
  }

  /* العمود الخامس (تنبيه اتبعت) بيفضل فاضي عشان تنبيه الإيميل
     اللي في نسخة جوجل يشتغل عليه لو كان مفعّل — التطبيق نفسه
     مابيبعتش إيميلات ومابيدّعيش إنه بعت. */
  sh.appendRow([date, time, task, false, '']);

  return { ok: true, dup: false, task: { date: date, time: time, task: task } };
}

function normalizeDate_(v) {
  var s = String(v == null ? '' : v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}

function normalizeTime_(v) {
  var s = String(v == null ? '' : v).trim();
  var m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return '';
  var h = Number(m[1]);
  if (h < 0 || h > 23) return '';
  return pad2_(h) + ':' + m[2];
}

/* ============================ الشهر الحالي ============================ */

/** الشهر اللي التطبيق شغال عليه: الشهر الحالي بتوقيت القاهرة */
function activeMonth_() {
  return Utilities.formatDate(new Date(), TZ, 'M/yyyy');
}

function monthInfo_(m) {
  var p = String(m || '').match(/^(\d{1,2})\/(\d{4})$/);
  if (!p) return null;
  var mm = Number(p[1]), yy = Number(p[2]);
  if (mm < 1 || mm > 12) return null;
  return { m: mm, y: yy, days: new Date(yy, mm, 0).getDate() };
}

/** مكان الأرقام في الشهر: من الخريطة، أو محسوب لشهر لسه متعمل */
function cellsForMonth_(m) {
  var hit = MONTH_MAP[m];
  if (hit) return hit;
  var info = monthInfo_(m);
  if (!info) return {};
  var t = info.days + 2;
  return { total: 'D' + t, pay: 'D' + (t + 1), payNet: 'D' + (t + 2) };
}

var AR_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
function arabicNum_(n) {
  var s = String(n), out = '';
  for (var i = 0; i < s.length; i++) out += AR_DIGITS[Number(s.charAt(i))] || s.charAt(i);
  return out;
}

/** معادلة الساعات من الشهر اللي قبله، وبنغيّر رقم الصف بس */
function templateHoursFormula_(ss) {
  var sheets = ss.getSheets();
  var best = null, bestKey = -1;
  for (var i = 0; i < sheets.length; i++) {
    var info = monthInfo_(sheets[i].getName());
    if (!info) continue;
    var key = info.y * 100 + info.m;
    if (key > bestKey) { bestKey = key; best = sheets[i]; }
  }
  if (!best) return '';
  var f = '';
  try { f = best.getRange('D2').getFormula(); } catch (e) { f = ''; }
  return f || '';
}

function rowFormula_(f, r) {
  return String(f).replace(/B2/g, 'B' + r).replace(/C2/g, 'C' + r);
}

/** بناء ورقة شهر جديد بنفس شكل شهوره بالظبط */
function buildMonthTab_(sh, info, hoursFormula) {
  var rows = info.days;
  var totalRow = rows + 2;

  sh.getRange('A1').setValue('شهر ' + arabicNum_(info.m));

  var dates = [];
  for (var d = 1; d <= rows; d++) dates.push([info.m + '/' + d]);
  sh.getRange(2, 1, rows, 1).setNumberFormat('@').setValues(dates);

  if (hoursFormula) {
    var fs = [];
    for (var r = 2; r <= rows + 1; r++) fs.push([rowFormula_(hoursFormula, r)]);
    sh.getRange(2, 4, rows, 1).setFormulas(fs);
  }

  sh.getRange('D' + totalRow).setFormula('=SUM(D2:D' + (rows + 1) + ')');
  sh.getRange('E' + totalRow).setValue('عدد الساعات --->');
  sh.getRange('F' + totalRow).setFormula('=300-D' + totalRow);
  sh.getRange('G' + totalRow).setValue('عدد الساعات المتبقيه --->');

  sh.getRange('D' + (totalRow + 1)).setFormula('=((3200/26)/8)*D' + totalRow);
  sh.getRange('E' + (totalRow + 1)).setValue('القبض ----->');

  sh.getRange('D' + (totalRow + 2)).setFormula('=D' + (totalRow + 1) + '+35');
  sh.getRange('E' + (totalRow + 2)).setValue('القبض + النت --->');

  sh.setColumnWidth(1, 90);
  sh.setColumnWidth(2, 90);
  sh.setColumnWidth(3, 90);
  sh.setColumnWidth(4, 90);
  sh.setFrozenRows(1);
}

/** بيفتح ورقة الشهر لو مش موجودة. مايلمسش أي شهر قديم — بيقرا منه بس */
function ensureMonthTab_(ss, m) {
  var sh = ss.getSheetByName(m);
  if (sh) return sh;
  var info = monthInfo_(m);
  if (!info) return null;
  var hoursFormula = templateHoursFormula_(ss);
  sh = ss.insertSheet(m);
  buildMonthTab_(sh, info, hoursFormula);
  return sh;
}

/* ============================ حضور وانصراف ============================ */

/** الشيفت اللي بعد نص الليل بيتحسب لليوم اللي قبله لحد الساعة 6 الصبح */
var NIGHT_CUTOFF = 6;

/** 17:05 -> "5:05" و 00:30 -> "12:30" — نفس طريقة الشيت */
function timeText_(d) {
  var h = d.getHours(), m = d.getMinutes();
  var h12 = ((h + 11) % 12) + 1;
  return h12 + ':' + pad2_(m);
}

/** رقم الصف بتاع تاريخ معين في ورقة الشهر */
function findDayRow_(sh, when) {
  var key = Utilities.formatDate(when, TZ, 'M/d');
  var vals;
  try { vals = sh.getRange('A1:A40').getValues(); } catch (e) { return 0; }
  for (var i = 0; i < vals.length; i++) {
    var v = vals[i][0];
    var s = (v instanceof Date) ? Utilities.formatDate(v, TZ, 'M/d') : String(v == null ? '' : v).trim();
    if (s === key) return i + 1;
  }
  return 0;
}

function readCell_(sh, row, col) {
  if (!row) return '';
  var v = sh.getRange(row, col).getValue();
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'HH:mm');
  return String(v == null ? '' : v).trim();
}

/**
 * حفظ الحضور والانصراف من شيت واحد في التطبيق.
 * body: { date:'yyyy-MM-dd', in:'HH:mm' أو '', out:'HH:mm' أو '', force:true }
 * - التاريخ هو يوم الشيفت (التطبيق بيبعت تاريخ امبارح لو الشيفت بتاع امبارح).
 * - بنكتب بس الحقول اللي جاية، ومش بنلمس الباقي.
 * - لو الخلية فيها وقت بالفعل ومفيش force، بنرفض ونرجّع الوقت الموجود.
 */
function saveShift_(body) {
  var b = body || {};
  var dateStr = String(b.date || '').trim();
  var inVal = String(b['in'] == null ? '' : b['in']).trim();
  var outVal = String(b.out == null ? '' : b.out).trim();
  var inP = String(b.inP == null ? '' : b.inP).trim();
  var outP = String(b.outP == null ? '' : b.outP).trim();
  var force = b.force === true;
  var clear = b.clear === true;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return { ok: false, error: 'تاريخ غلط' };
  if (!clear && !inVal && !outVal) return { ok: false, error: 'مفيش وقت' };

  var parts = dateStr.split('-');
  var y = Number(parts[0]), mo = Number(parts[1]), dd = Number(parts[2]);
  var target = new Date(y, mo - 1, dd, 12, 0, 0);

  var ss = ss_();
  var monthName = mo + '/' + y;
  var sh = ensureMonthTab_(ss, monthName);
  if (!sh) return { ok: false, error: 'مش قادر أفتح ورقة الشهر' };

  var row = findDayRow_(sh, target);
  if (!row) return { ok: false, error: 'مش لاقي صف اليوم في الشيت' };

  /* مسح تسجيل يوم كامل من السجل */
  if (clear) {
    var cIn = String(sh.getRange(row, 2).getValue() == null ? '' : sh.getRange(row, 2).getValue()).trim();
    var cOut = String(sh.getRange(row, 3).getValue() == null ? '' : sh.getRange(row, 3).getValue()).trim();
    if (/اجاز/.test(cIn) && /اجاز/.test(cOut)) {
      return { ok: false, error: 'اليوم ده مسجل اجازة — شيلها من شاشة الرئيسية' };
    }
    if (!cIn && !cOut) return { ok: true, date: dateStr, cleared: true, applied: {}, replaced: {} };
    sh.getRange(row, 2).setNumberFormat('@');
    sh.getRange(row, 3).setNumberFormat('@');
    sh.getRange(row, 2, 1, 2).setValues([['', '']]);
    return { ok: true, date: dateStr, cleared: true, applied: {}, replaced: { in: cIn, out: cOut } };
  }

  var writes = [];
  if (inVal) writes.push({ col: 2, field: 'in', raw: inVal, p: inP });
  if (outVal) writes.push({ col: 3, field: 'out', raw: outVal, p: outP });

  var replaced = {}, applied = {};

  for (var i = 0; i < writes.length; i++) {
    var w = writes[i];
    var txt = time12_(w.raw, w.p);
    if (!txt) return { ok: false, error: 'وقت غلط: ' + w.raw };
    var cell = sh.getRange(row, w.col);
    var existing = String(cell.getValue() == null ? '' : cell.getValue()).trim();
    if (existing && !force) {
      return { ok: false, conflict: true, field: w.field, current: existing, value: txt,
               date: dateStr, message: 'في ' + (w.field === 'in' ? 'حضور' : 'انصراف') + ' مسجل بالفعل: ' + existing };
    }
    cell.setNumberFormat('@');
    cell.setValue(txt);
    if (existing) replaced[w.field] = existing;
    applied[w.field] = txt;
  }

  return { ok: true, date: dateStr, applied: applied, replaced: replaced };
}

/** "17:05" أو "5:05" -> "5:05" بنفس طريقة الشيت، وبينضاف ص/م لو التطبيق بعتها */
function time12_(v, p) {
  var m = String(v || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return '';
  var h = Number(m[1]), mm = m[2];
  if (h > 23) return '';
  var h12 = ((h + 11) % 12) + 1;
  var mark = (p === 'ص' || p === 'م') ? p : '';
  return h12 + ':' + mm + mark;
}

/**
 * كل أيام الشهر اللي فاتت (قبل النهارده) وحالتها من عمودي الحضور والانصراف.
 * بترجّع: الأيام اللي مفيش فيها أي تسجيل، والأيام المسجلة "اجازه".
 */
function monthDaysState_(sh) {
  var now = new Date();
  var todayKey = Utilities.formatDate(now, TZ, 'yyyy-MM-dd');
  var monthName = activeMonth_();
  var info = monthInfo_(monthName);
  var out = { missing: [], vacation: [], worked: 0, log: [] };
  if (!info) return out;

  var rows = info.days;
  var vals, hrs;
  try {
    vals = sh.getRange(2, 1, rows, 3).getValues();
    hrs = sh.getRange(2, 4, rows, 1).getValues();
  } catch (e) { return out; }

  for (var i = 0; i < vals.length; i++) {
    var dayNum = i + 1;
    var key = info.y + '-' + pad2_(info.m) + '-' + pad2_(dayNum);
    if (key >= todayKey) continue;                 /* النهارده والأيام اللي جاية مش بتتحسب */

    var inText = String(vals[i][1] == null ? '' : vals[i][1]).trim();
    var outText = String(vals[i][2] == null ? '' : vals[i][2]).trim();
    var label = info.m + '/' + dayNum;

    var isVac = /اجاز/.test(inText) && /اجاز/.test(outText);
    var hv = num_(hrs && hrs[i] ? hrs[i][0] : null);

    if (inText !== '' || outText !== '') {
      out.log.push({
        date: key, label: label,
        in: isVac ? '' : inText, out: isVac ? '' : outText,
        hours: (hv === null ? '' : hours_(hv)),
        vac: isVac
      });
    }

    if (isVac) { out.vacation.push({ date: key, label: label }); continue; }

    if (inText === '' && outText === '') { out.missing.push({ date: key, label: label }); continue; }
    out.worked++;
  }
  return out;
}

/**
 * تسجيل يوم اجازة أو الرجوع فيه.
 * body: { date:'yyyy-MM-dd', on:true|false, force:true }
 * - بيحط "اجازه" في خليتي الحضور والانصراف، نفس عرف الشيت.
 * - بيرفض لو اليوم فيه تسجيل شغل، إلا لو جاله force صريح.
 * - الرجوع (on:false) بيمسح بس لو الخليتين "اجازه" — مابيمسحش شغل.
 */
function setVacation_(body) {
  var b = body || {};
  var dateStr = String(b.date || '').trim();
  var on = b.on !== false;
  var force = b.force === true;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return { ok: false, error: 'تاريخ غلط' };

  var p = dateStr.split('-');
  var y = Number(p[0]), mo = Number(p[1]), dd = Number(p[2]);
  var target = new Date(y, mo - 1, dd, 12, 0, 0);

  var ss = ss_();
  var sh = ensureMonthTab_(ss, mo + '/' + y);
  if (!sh) return { ok: false, error: 'مش قادر أفتح ورقة الشهر' };

  var row = findDayRow_(sh, target);
  if (!row) return { ok: false, error: 'مش لاقي صف اليوم في الشيت' };

  var inCell = sh.getRange(row, 2);
  var outCell = sh.getRange(row, 3);
  var inText = String(inCell.getValue() == null ? '' : inCell.getValue()).trim();
  var outText = String(outCell.getValue() == null ? '' : outCell.getValue()).trim();
  var inVac = /اجاز/.test(inText);
  var outVac = /اجاز/.test(outText);
  var hasWork = (inText !== '' && !inVac) || (outText !== '' && !outVac);

  if (on) {
    if (hasWork && !force) {
      return { ok: false, conflict: true, date: dateStr,
               message: 'اليوم ده فيه تسجيل شغل (' + inText + ' / ' + outText + ')' };
    }
    inCell.setNumberFormat('@');  inCell.setValue('اجازه');
    outCell.setNumberFormat('@'); outCell.setValue('اجازه');
    return { ok: true, date: dateStr, vacation: true };
  }

  if (hasWork) {
    return { ok: false, conflict: true, date: dateStr,
             message: 'اليوم ده فيه تسجيل شغل، مش هينفع أمسحه' };
  }
  inCell.setNumberFormat('@');  inCell.setValue('');
  outCell.setNumberFormat('@'); outCell.setValue('');
  return { ok: true, date: dateStr, vacation: false };
}

/** حالة الشيفت اللي التطبيق بيعرضها: النهارده + لو فيه شيفت امبارح مفتوح */
function shiftInfo_(sh) {
  var now = new Date();
  var h = now.getHours();
  var yesterday = new Date(now.getTime() - 24 * 3600 * 1000);

  var todayRow = findDayRow_(sh, now);
  var yRow = findDayRow_(sh, yesterday);

  var todayIn = readCell_(sh, todayRow, 2);
  var todayOut = readCell_(sh, todayRow, 3);
  var yIn = readCell_(sh, yRow, 2);
  var yOut = readCell_(sh, yRow, 3);

  var openYesterday = (yIn !== '' && yOut === '');
  var todayVacation = /اجاز/.test(todayIn) && /اجاز/.test(todayOut);

  return {
    today: Utilities.formatDate(now, TZ, 'yyyy-MM-dd'),
    yesterday: Utilities.formatDate(yesterday, TZ, 'yyyy-MM-dd'),
    now: Utilities.formatDate(now, TZ, 'HH:mm'),
    'in': todayIn,
    out: todayOut,
    yIn: yIn,
    yOut: yOut,
    openYesterday: openYesterday,
    vacation: todayVacation,
    nudgeIn: todayIn === '' && h >= 16,
    nudgeOut: openYesterday && h < NIGHT_CUTOFF
  };
}

function ss_() {
  try {
    var a = SpreadsheetApp.getActive();
    if (a) return a;
  } catch (e) {}
  return SpreadsheetApp.openById(SPREADSHEET_ID);
}

/* ============================ أدوات صغيرة ============================ */

function num_(v) {
  if (v === null || v === undefined) return null;
  var s = String(v).replace(/,/g, '').replace(/\s/g, '').trim();
  if (s === '' || s === '-' || s.indexOf('#') === 0) return null;
  var n = Number(s);
  return isNaN(n) ? null : n;
}

function whole_(n) {
  if (n === null || n === undefined) return '-';
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function money_(n) {
  if (n === null || n === undefined) return '-';
  var s = Math.abs(n).toFixed(2);
  var p = s.split('.');
  p[0] = p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (n < 0 ? '-' : '') + p.join('.');
}

function hours_(n) {
  if (n === null || n === undefined) return '-';
  var s = (Math.round(n * 10) / 10).toFixed(1);
  if (s.slice(-2) === '.0') s = s.slice(0, -2);
  return s;
}

function daysWord_(n) { return (n >= 3 && n <= 10) ? 'أيام' : 'يوم'; }
function pad2_(n) { return (n < 10 ? '0' : '') + n; }

function todayKey_() {
  var d = new Date();
  return Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
}

/* ============================ اللوحة ============================ */

function findInTab_(sh, want) {
  var vals;
  try { vals = sh.getRange('A1:H60').getValues(); } catch (e) { return null; }
  var found = [];
  for (var r = 0; r < vals.length; r++) {
    var row = vals[r];
    for (var c = 0; c < row.length; c++) {
      var label = String(row[c] || '').trim();
      if (!label) continue;
      var hit = false;
      if (want === 'total') hit = /الساعات/.test(label) && !/متبق|باقي|فاضل|وصلت/.test(label);
      if (want === 'pay') hit = /القبض/.test(label) && !/النت/.test(label);
      if (want === 'payNet') hit = /القبض/.test(label) && /النت/.test(label);
      if (!hit) continue;
      var nums = [];
      for (var k = 0; k < row.length; k++) {
        if (k === c) continue;
        var n = num_(row[k]);
        if (n !== null) nums.push(n);
      }
      if (nums.length === 1) found.push(nums[0]);
    }
  }
  return found.length === 1 ? found[0] : null;
}

function getDashboard() {
  var ss = ss_();
  var monthName = activeMonth_();            /* الشهر الحالي، بيتغيّر لوحده */
  var sh = ensureMonthTab_(ss, monthName);   /* وبيتعمل لو لسه مفيش */
  if (!sh) {
    return { ok: false, error: 'مفيش ورقة لشهر ' + monthName, data: {}, plan: {} };
  }

  var m = cellsForMonth_(monthName);
  var total = null, pay = null, payNet = null;

  try {
    if (m.total) total = num_(sh.getRange(m.total).getValue());
    else if (m.sum) {
      var cells = sh.getRange(m.sum).getValues();
      var acc = 0, any = false;
      for (var i = 0; i < cells.length; i++) {
        for (var j = 0; j < cells[i].length; j++) {
          var v = num_(cells[i][j]);
          if (v !== null) { acc += v; any = true; }
        }
      }
      total = any ? acc : null;
    } else total = findInTab_(sh, 'total');

    if (m.pay) pay = num_(sh.getRange(m.pay).getValue());
    else pay = findInTab_(sh, 'pay');

    if (m.payNet) payNet = num_(sh.getRange(m.payNet).getValue());
    else payNet = findInTab_(sh, 'payNet');
  } catch (e) {
    return { ok: false, error: 'مش قادر أقرا من الورقة: ' + e.message, data: {}, plan: {} };
  }

  var rate = (pay !== null && total !== null && total > 0) ? pay / total : RATE_FALLBACK;
  var pct = (total === null) ? 0 : Math.max(0, Math.min(100, (total / 300) * 100));

  /* أيام عدت من غير شغل */
  var off = null;
  try { off = offDays_(sh); } catch (e) { off = null; }

  return {
    ok: true,
    updated: Utilities.formatDate(new Date(), TZ, 'HH:mm'),
    data: {
      month: monthName,
      hours: (total === null) ? '-' : total.toFixed(2),
      rate: rate.toFixed(4),
      pay: money_(pay),
      payNet: money_(payNet),
      left300: (total === null) ? '-' : money_(300 - total),
      left208: (total === null) ? '-' : money_(208 - total),
      pay300: money_(rate * 300),
      pay208: money_(rate * 208),
      pct: Math.round(pct),
      offDays: off ? off.days : null,
      offMarked: off ? off.marked : null,
      offDates: off ? off.dates.join(',') : '',
      shift: (function () { try { return shiftInfo_(sh); } catch (e) { return {}; } })(),
      missing: (function () { try { return monthDaysState_(sh).missing; } catch (e) { return []; } })(),
      days: (function () { try { return monthDaysState_(sh).log; } catch (e) { return []; } })(),
      vacations: (function () { try { return monthDaysState_(sh).vacation; } catch (e) { return []; } })()
    },
    plan: buildPlan_(total, rate, monthName, EN_)
  };
}

/**
 * أيام عدت من غير شغل: كل يوم في الشهر فات ومفيش فيه ساعات مسجلة.
 * القواعد اللي ماشية عليها:
 *  - النهارده مش بيتحسب، لأنه لسه ما خلصش (ممكن تسجل ساعات بعدين).
 *  - الأيام اللي جاية فاضية في الشيت مش بتتحسب.
 *  - اليوم المكتوب فيه "اجازه" بيتحسب برضه، لأنه يوم عدّ من غير شغل،
 *    وبنرجّع كام يوم منهم متسجل "اجازه" عشان يبان الفرق.
 *  - لو اليوم فيه حضور وانصراف بس الساعات مش محسوبة، بيتعامل كأنه شغل.
 */
function offDays_(sh) {
  var out = { days: 0, marked: 0, dates: [] };
  var vals;
  try { vals = sh.getRange('A1:D60').getValues(); } catch (e) { return null; }

  var todayKey = todayKey_();

  for (var r = 0; r < vals.length; r++) {
    var row = vals[r];
    var key = dateKeyFromCell_(row[0]);
    if (!key || key >= todayKey) continue;   /* النهارده أو بعد كده */

    var inText = String(row[1] || '').trim();
    var outText = String(row[2] || '').trim();
    var hrs = num_(row[3]);
    var marked = /اجاز/.test(inText) || /اجاز/.test(outText);
    var worked = (hrs !== null && hrs > 0) || (!marked && (inText !== '' || outText !== ''));
    if (worked) continue;

    out.days++;
    if (marked) out.marked++;
    out.dates.push(key);
  }
  return out;
}

/** "12/1" أو خلية تاريخ → "2026-12-01" */
function dateKeyFromCell_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  var s = String(v == null ? '' : v).trim();
  var m = s.match(/^(\d{1,2})\s*\/\s*(\d{1,2})(?:\s*\/\s*(\d{2,4}))?$/);
  if (!m) return '';
  var mm = Number(m[1]), dd = Number(m[2]);
  var yy = m[3] ? Number(m[3]) : Number(String(activeMonth_()).split('/')[1] || 0);
  if (yy < 100) yy += 2000;
  if (!yy || mm < 1 || mm > 12 || dd < 1 || dd > 31) return '';
  return yy + '-' + pad2_(mm) + '-' + pad2_(dd);
}

function buildPlan_(total, rate, monthName, en) {
  var out = { target: whole_(TARGET), hoursLeft: '-', daysLeft: '-', line: '-', sub: '', mode: '' };
  if (total === null) return out;

  var parts = String(monthName || activeMonth_()).match(/^(\d{1,2})\s*\/\s*(\d{4})$/);
  var today = new Date();
  var daysLeft;
  if (parts) {
    var mm = Number(parts[1]), yy = Number(parts[2]);
    var dim = new Date(yy, mm, 0).getDate();
    var thisMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    var thatMonth = new Date(yy, mm - 1, 1);
    if (thatMonth.getTime() === thisMonth.getTime()) daysLeft = dim - today.getDate() + 1;
    else if (thatMonth > thisMonth) daysLeft = dim;
    else daysLeft = 0;
  } else {
    daysLeft = 0;
  }

  var hoursNeeded = TARGET / rate;
  var hoursLeft = hoursNeeded - total;

  out.daysLeft = String(daysLeft);
  out.hoursLeft = hours_(Math.max(0, hoursLeft));

  if (hoursLeft <= 0) {
    out.mode = 'reached';
    out.hoursLeft = '0';
    out.line = en
      ? ('Reached the ' + whole_(TARGET) + ' target|That is it')
      : ('وصلت لهدف ' + whole_(TARGET) + '|خلاص كده');
    out.sub = en
      ? ('Your pay so far is ' + money_(total * rate) + ' EGP.')
      : ('قبضك لحد دلوقتي ' + money_(total * rate) + ' جنيه.');
    return out;
  }

  if (daysLeft <= 0) {
    out.mode = 'closed';
    out.line = en
      ? ('This month is over|No days left')
      : ('الشهر ده خلص|مفيش أيام فاضلة');
    out.sub = en
      ? ('The most you reached is ' + money_(total * rate) + ' EGP.')
      : ('أقصى حاجة وصلتها ' + money_(total * rate) + ' جنيه.');
    return out;
  }

  var capacity = daysLeft * MAX_NORMAL;

  if (hoursLeft <= capacity) {
    var perDay = Math.ceil((hoursLeft / daysLeft) * 10) / 10;
    out.mode = 'normal';
    out.line = en
      ? ('Need ' + hours_(perDay) + 'h a day|no double shifts')
      : ('محتاج ' + hours_(perDay) + ' ساعة في اليوم|من غير أيام ضبل');
    out.sub = en
      ? ('That is ' + hours_(hoursLeft) + ' more hours, total ' + hours_(total + hoursLeft) +
         'h = ' + money_((total + hoursLeft) * rate) + ' EGP. Days are counted from today.')
      : ('يعني ' + hours_(hoursLeft) + ' ساعة كمان، وإجمالي ' + hours_(total + hoursLeft) +
         ' ساعة = ' + money_((total + hoursLeft) * rate) + ' جنيه. أيام الشهر محسوبة من النهارده.');
    return out;
  }

  var doubles = Math.ceil((hoursLeft - capacity) / (MAX_DOUBLE - MAX_NORMAL));

  if (doubles > daysLeft) {
    var maxHours = daysLeft * MAX_DOUBLE;
    out.mode = 'impossible';
    out.line = en
      ? (whole_(TARGET) + ' is not possible this month|even with all double days')
      : (whole_(TARGET) + ' مش ممكن الشهر ده|حتى بأيام ضبل كلها');
    out.sub = en
      ? ('The most is ' + hours_(maxHours) + ' more hours = ' + money_((total + maxHours) * rate) + ' EGP.')
      : ('أقصى حاجة ' + hours_(maxHours) + ' ساعة كمان = ' + money_((total + maxHours) * rate) + ' جنيه.');
    return out;
  }

  var normalDays = daysLeft - doubles;
  var planHours = doubles * MAX_DOUBLE + normalDays * MAX_NORMAL;
  out.mode = 'doubles';
  out.line = en
      ? ('Need ' + doubles + (doubles === 1 ? ' double day' : ' double days') + ' (15h)|+ ' +
         normalDays + (normalDays === 1 ? ' day' : ' days') + ' × 10 hours')
      : ('محتاج ' + doubles + ' ' + daysWord_(doubles) + ' ضبل (15 ساعة)|+ ' +
         normalDays + ' ' + daysWord_(normalDays) + ' × 10 ساعات');
  out.sub = en
      ? ('That is ' + hours_(planHours) + ' more hours, total ' + hours_(total + planHours) +
         'h = ' + money_((total + planHours) * rate) + ' EGP. Days are counted from today.')
      : ('يعني ' + hours_(planHours) + ' ساعة كمان، وإجمالي ' + hours_(total + planHours) +
         ' ساعة = ' + money_((total + planHours) * rate) + ' جنيه. أيام الشهر محسوبة من النهارده.');
  return out;
}

/* ============================ المهام ============================ */

function readTasks_() {
  var ss = ss_();
  var sh = ss.getSheetByName(TASKS_SHEET);
  if (!sh) return [];

  var last = sh.getLastRow();
  if (last < 2) return [];

  var n = Math.min(last - 1, 300);
  var vals = sh.getRange(2, 1, n, TASKS_HEADER.length).getValues();
  var tk = todayKey_();
  var out = [];

  for (var i = 0; i < vals.length; i++) {
    var row = vals[i];
    var task = String(row[2] || '').trim();
    if (!task) continue;

    var dateStr = cellDate_(row[0]);
    var timeStr = cellTime_(row[1]);
    var isDone = row[3] === true || String(row[3]).toUpperCase() === 'TRUE';
    var doneDate = cellDate_(row[5]);

    out.push({
      row: i + 2,
      date: dateStr,
      time: timeStr,
      task: task,
      done: isDone,
      doneDate: isDone ? doneDate : '',
      today: dateStr === tk,
      sortKey: (dateStr || tk) + ' ' + (timeStr || '99:99')
    });
  }

  out.sort(function (a, b) { return a.sortKey < b.sortKey ? -1 : (a.sortKey > b.sortKey ? 1 : 0); });

  var clean = [];
  for (var j = 0; j < out.length; j++) {
    clean.push({ row: out[j].row, date: out[j].date, time: out[j].time, task: out[j].task,
                 done: out[j].done, doneDate: out[j].doneDate, today: out[j].today });
  }
  return clean;
}

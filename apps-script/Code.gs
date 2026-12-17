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

var TASKS_SHEET = 'مهامي';
var TASKS_HEADER = ['التاريخ', 'الوقت', 'المهمة', 'خلصت؟', 'تنبيه اتبعت'];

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
    out = buildPayload_();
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

function buildPayload_() {
  var dash = getDashboard();
  var tasks = readTasks_();
  return {
    ok: dash.ok !== false,
    error: dash.error || '',
    updated: dash.updated || '',
    data: dash.data || {},
    plan: dash.plan || {},
    tasks: tasks
  };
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
    else out = { ok: false, error: 'طلب مش معروف' };
  } catch (err) {
    out = { ok: false, error: 'حصلت مشكلة في السيرفر: ' + (err && err.message ? err.message : String(err)) };
  }
  return ContentService.createTextOutput(JSON.stringify(out))
    .setMimeType(ContentService.MimeType.JSON);
}

/** ورقة المهام بتتعمل لوحدها أول مرة لو مش موجودة */
function ensureTasksSheet_(ss) {
  var sh = ss.getSheetByName(TASKS_SHEET);
  if (sh) return sh;
  sh = ss.insertSheet(TASKS_SHEET);
  sh.getRange(1, 1, 1, TASKS_HEADER.length).setValues([TASKS_HEADER]).setFontWeight('bold');
  sh.setFrozenRows(1);
  return sh;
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
  var sh = ss.getSheetByName(MONTH);
  if (!sh) {
    return { ok: false, error: 'مفيش ورقة اسمها "' + MONTH + '" في الشيت.', data: {}, plan: {} };
  }

  var m = MONTH_MAP[MONTH] || {};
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
    else if (!MONTH_MAP[MONTH]) pay = findInTab_(sh, 'pay');

    if (m.payNet) payNet = num_(sh.getRange(m.payNet).getValue());
    else if (!MONTH_MAP[MONTH]) payNet = findInTab_(sh, 'payNet');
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
      month: MONTH,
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
      offDates: off ? off.dates.join(',') : ''
    },
    plan: buildPlan_(total, rate)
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
  var yy = m[3] ? Number(m[3]) : Number(String(MONTH).split('/')[1] || 0);
  if (yy < 100) yy += 2000;
  if (!yy || mm < 1 || mm > 12 || dd < 1 || dd > 31) return '';
  return yy + '-' + pad2_(mm) + '-' + pad2_(dd);
}

function buildPlan_(total, rate) {
  var out = { target: whole_(TARGET), hoursLeft: '-', daysLeft: '-', line: '-', sub: '', mode: '' };
  if (total === null) return out;

  var parts = String(MONTH).match(/^(\d{1,2})\s*\/\s*(\d{4})$/);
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
    out.line = 'وصلت لهدف ' + whole_(TARGET) + '|خلاص كده';
    out.sub = 'قبضك لحد دلوقتي ' + money_(total * rate) + ' جنيه.';
    return out;
  }

  if (daysLeft <= 0) {
    out.mode = 'closed';
    out.line = 'الشهر ده خلص|مفيش أيام فاضلة';
    out.sub = 'أقصى حاجة وصلتها ' + money_(total * rate) + ' جنيه.';
    return out;
  }

  var capacity = daysLeft * MAX_NORMAL;

  if (hoursLeft <= capacity) {
    var perDay = Math.ceil((hoursLeft / daysLeft) * 10) / 10;
    out.mode = 'normal';
    out.line = 'محتاج ' + hours_(perDay) + ' ساعة في اليوم|من غير أيام ضبل';
    out.sub = 'يعني ' + hours_(hoursLeft) + ' ساعة كمان، وإجمالي ' + hours_(total + hoursLeft) +
              ' ساعة = ' + money_((total + hoursLeft) * rate) + ' جنيه. أيام الشهر محسوبة من النهارده.';
    return out;
  }

  var doubles = Math.ceil((hoursLeft - capacity) / (MAX_DOUBLE - MAX_NORMAL));

  if (doubles > daysLeft) {
    var maxHours = daysLeft * MAX_DOUBLE;
    out.mode = 'impossible';
    out.line = whole_(TARGET) + ' مش ممكن الشهر ده|حتى بأيام ضبل كلها';
    out.sub = 'أقصى حاجة ' + hours_(maxHours) + ' ساعة كمان = ' + money_((total + maxHours) * rate) + ' جنيه.';
    return out;
  }

  var normalDays = daysLeft - doubles;
  var planHours = doubles * MAX_DOUBLE + normalDays * MAX_NORMAL;
  out.mode = 'doubles';
  out.line = 'محتاج ' + doubles + ' ' + daysWord_(doubles) + ' ضبل (15 ساعة)|+ ' +
             normalDays + ' ' + daysWord_(normalDays) + ' × 10 ساعات';
  out.sub = 'يعني ' + hours_(planHours) + ' ساعة كمان، وإجمالي ' + hours_(total + planHours) +
            ' ساعة = ' + money_((total + planHours) * rate) + ' جنيه. أيام الشهر محسوبة من النهارده.';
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

    var dateStr = (row[0] instanceof Date)
      ? Utilities.formatDate(row[0], TZ, 'yyyy-MM-dd')
      : String(row[0] || '').trim();
    var timeStr = (row[1] instanceof Date)
      ? Utilities.formatDate(row[1], TZ, 'HH:mm')
      : String(row[1] || '').trim();

    out.push({
      date: dateStr,
      time: timeStr,
      task: task,
      done: row[3] === true || String(row[3]).toUpperCase() === 'TRUE',
      today: dateStr === tk,
      sortKey: (dateStr || tk) + ' ' + (timeStr || '99:99')
    });
  }

  out.sort(function (a, b) { return a.sortKey < b.sortKey ? -1 : (a.sortKey > b.sortKey ? 1 : 0); });

  var clean = [];
  for (var j = 0; j < out.length; j++) {
    clean.push({ date: out[j].date, time: out[j].time, task: out[j].task, done: out[j].done, today: out[j].today });
  }
  return clean;
}

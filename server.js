'use strict';
/* ============================================================
   NEXORA — نظام تأثير الهالة — server.js
   الباك-إند الذي تحتاجه الواجهة (public/index.html) لتعمل كنظام
   حقيقي متعدد المستخدمين بعد الرفع على Railway، بدل الاعتماد على
   localStorage في متصفح كل شخص لوحده.

   يطابق هذا الملف حرفيًا العقد (contract) اللي الواجهة already
   مبنية عليه في setupStorageAdapter():
     GET    /api/storage/__ping      → أي رد (حتى 404) يعني "في سيرفر"
     GET    /api/storage/:key        → 200 {key,value} أو 404 لو مش موجود
     PUT    /api/storage/:key        → body: {value:"..."} يحفظ القيمة كـ string
     DELETE /api/storage/:key        → يمسح المفتاح

   التخزين هنا عبارة عن ملف JSON واحد على القرص (data/storage.json)
   — كل قيمة محفوظة كـ string زي ما ترسلها الواجهة تمامًا (الواجهة
   هي اللي تعمل JSON.stringify/parse بنفسها قبل الإرسال وبعد الاستلام).
   ============================================================ */

const express = require('express');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
/* مهم جدًا لو نشرت على Railway: اضبط DATA_DIR على مسار Volume دائم
   (مثلاً /data) وإلا ستفقد كل بيانات العملاء عند كل إعادة نشر جديدة،
   لأن نظام الملفات في Railway بدون Volume غير دائم. راجع README.md */
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'storage.json');

const BASIC_AUTH_USER = process.env.BASIC_AUTH_USER || '';
const BASIC_AUTH_PASS = process.env.BASIC_AUTH_PASS || '';

/* ------------------------------------------------------------
   تهيئة ملف التخزين
   ------------------------------------------------------------ */
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(DATA_FILE)) fs.writeFileSync(DATA_FILE, JSON.stringify({}), 'utf8');

function readStore() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    return JSON.parse(raw || '{}');
  } catch (e) {
    console.error('[storage] فشلت قراءة ملف البيانات، سيتم البدء من تخزين فارغ:', e.message);
    return {};
  }
}

function writeStoreAtomic(store) {
  /* كتابة إلى ملف مؤقت ثم استبدال (rename) بدل الكتابة المباشرة —
     لتقليل احتمال تلف الملف لو انقطع التنفيذ أثناء الكتابة */
  const tmp = DATA_FILE + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(store), 'utf8');
  fs.renameSync(tmp, DATA_FILE);
}

/* طابور كتابة فعلي — نفس مبدأ الحماية الموجود في الواجهة لمنع تسابق
   عمليتي حفظ متزامنتين على نفس الملف (وهو أصل مشكلة "أول عميل مش
   بيتضاف" اللي تم حلها في الواجهة، ونطبّق نفس الحل هنا في السيرفر) */
let writeChain = Promise.resolve();
function queuedMutate(mutator) {
  writeChain = writeChain.then(function () {
    const store = readStore();
    mutator(store);
    writeStoreAtomic(store);
    return store;
  });
  return writeChain;
}

/* ------------------------------------------------------------
   التطبيق
   ------------------------------------------------------------ */
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '10mb' }));

/* فحص صحة السيرفر — قبل أي حماية بكلمة مرور، حتى تعمل فحوصات
   Railway الصحية (healthcheck) دون بيانات دخول */
app.get('/health', function (req, res) {
  res.status(200).json({ ok: true });
});

/* ------------------------------------------------------------
   حماية اختيارية بكلمة مرور (Basic Auth)
   اللوحة تحتوي بيانات عملاء حقيقية وأرقام إيرادات ومدفوعات — يُنصح
   بشدة بضبط BASIC_AUTH_USER و BASIC_AUTH_PASS كمتغيرات بيئة على
   Railway بما أن رابط المشروع علنى افتراضيًا.
   ------------------------------------------------------------ */
if (BASIC_AUTH_USER && BASIC_AUTH_PASS) {
  app.use(function (req, res, next) {
    const header = req.headers.authorization || '';
    const token = header.indexOf('Basic ') === 0 ? header.slice(6) : '';
    let user = '', pass = '';
    try {
      const decoded = Buffer.from(token, 'base64').toString('utf8');
      const sep = decoded.indexOf(':');
      user = decoded.slice(0, sep);
      pass = decoded.slice(sep + 1);
    } catch (e) { /* بيانات دخول غير صالحة — يعامل كفشل مصادقة */ }
    if (user === BASIC_AUTH_USER && pass === BASIC_AUTH_PASS) return next();
    res.set('WWW-Authenticate', 'Basic realm="Nexora Halo System"');
    return res.status(401).send('Authentication required.');
  });
} else {
  console.warn('[تنبيه أمان] BASIC_AUTH_USER و BASIC_AUTH_PASS غير مضبوطين — اللوحة تعمل الآن بدون كلمة مرور. راجع README.md قبل النشر الفعلي على Railway.');
}

/* ------------------------------------------------------------
   واجهة التخزين — /api/storage
   ------------------------------------------------------------ */
app.get('/api/storage/__ping', function (req, res) {
  res.status(200).json({ ok: true });
});

app.get('/api/storage/:key', function (req, res) {
  const store = readStore();
  const key = req.params.key;
  if (!Object.prototype.hasOwnProperty.call(store, key)) {
    return res.status(404).json({ error: 'not_found' });
  }
  res.status(200).json({ key: key, value: store[key] });
});

app.put('/api/storage/:key', function (req, res) {
  const key = req.params.key;
  const value = req.body && typeof req.body.value === 'string' ? req.body.value : null;
  if (value === null) {
    return res.status(400).json({ error: 'invalid_value', message: 'body must be {"value": "<string>"}' });
  }
  queuedMutate(function (store) { store[key] = value; })
    .then(function () { res.status(200).json({ key: key, value: value }); })
    .catch(function (e) {
      console.error('[storage] write failed:', e);
      res.status(500).json({ error: 'write_failed' });
    });
});

app.delete('/api/storage/:key', function (req, res) {
  const key = req.params.key;
  queuedMutate(function (store) { delete store[key]; })
    .then(function () { res.status(200).json({ key: key, deleted: true }); })
    .catch(function (e) {
      console.error('[storage] delete failed:', e);
      res.status(500).json({ error: 'delete_failed' });
    });
});

/* اختياري: سرد المفاتيح المخزّنة (غير مستخدم حاليًا من الواجهة، لكنه
   مفيد لأي أداة صيانة أو نسخ احتياطي مستقبلية) */
app.get('/api/storage', function (req, res) {
  const store = readStore();
  const prefix = req.query.prefix || '';
  const keys = Object.keys(store).filter(function (k) {
    return !prefix || k.indexOf(prefix) === 0;
  });
  res.status(200).json({ keys: keys, prefix: prefix });
});

/* ------------------------------------------------------------
   تقديم الواجهة الثابتة
   ------------------------------------------------------------ */
const PUBLIC_DIR = path.join(__dirname, 'public');
app.use(express.static(PUBLIC_DIR));

app.get('*', function (req, res) {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.listen(PORT, function () {
  console.log('NEXORA — نظام تأثير الهالة يعمل الآن على المنفذ ' + PORT);
  console.log('مجلد البيانات الحالي: ' + DATA_DIR);
  if (DATA_DIR === path.join(__dirname, 'data')) {
    console.warn('[تنبيه] تستخدم حاليًا مجلد بيانات محلي داخل المشروع — على Railway بدون Volume ستُفقد كل البيانات عند كل نشر جديد. راجع README.md.');
  }
});

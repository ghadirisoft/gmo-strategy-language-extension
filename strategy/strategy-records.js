// strategy/strategy-records.js
// ============================================================
// مدیریت رکوردهای سیگنال فرضی GMO
//
// این ماژول لایه‌ی ذخیره‌سازی CRUD برای «رکوردهای سیگنال فرضی»
// است. هر رکورد یک مجموعه‌ی کامل از مقادیر FIELD(0)..FIELD(10)
// است که کاربر می‌تواند یک‌بار وارد کند، نام‌گذاری کند و سپس
// هر بار که F5 می‌زند، به‌جای وارد کردن دوباره‌ی مقادیر، آن
// رکورد را انتخاب کند تا استراتژی بر اساس آن اجرا شود.
//
// ذخیره‌سازی:
//   - context.globalState (پیشنهاد کاربر: دامنه‌ی سراسری)
//   - کلید: gmo.signalRecords.v1
//   - ساختار: { version, records: [{id, name, createdAt, updatedAt, values: {0: 'GREEN', 1: '75', ...}}] }
//
// ملاحظات:
//   - values همیشه به‌صورت plain object با کلید عددی (به‌صورت string
//     در JSON) ذخیره می‌شود. در سطح API این ماژول، Map<number,string>
//     برمی‌گردانیم تا با سازندگان قدیمی runner هماهنگ باشد.
//   - id از نوع string و یکتا است (ترکیب timestamp + شمارشگر).
//   - در صورتی که ساختار خراب شود، listRecords لیست خالی برمی‌گرداند
//     و خروجی امن است.
// ============================================================

'use strict';

// کلید globalState.
const RECORDS_KEY = 'gmo.signalRecords.v1';

// نسخه‌ی اسکیمای ذخیره‌سازی. اگر در آینده ساختار تغییر کرد،
// این عدد بالا برود تا کد migration لازم را اضافه کنیم.
const SCHEMA_VERSION = 1;

// ============================================================
// Helper: ساخت id یکتا
// ============================================================
function generateId() {
  return 'rec_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

// ============================================================
// Helper: نرمال‌سازی مقادیر ورودی
// ============================================================

/**
 * تبدیل Map<number,string> به plain object قابل ذخیره در JSON.
 * @param {Map<number,string>|object} values
 * @returns {object}
 */
function toStorageValues(values) {
  if (!values) return {};
  if (values instanceof Map) {
    const out = {};
    for (const [k, v] of values) {
      out[String(k)] = String(v);
    }
    return out;
  }
  if (typeof values === 'object') {
    const out = {};
    for (const k of Object.keys(values)) {
      out[String(k)] = String(values[k]);
    }
    return out;
  }
  return {};
}

/**
 * تبدیل plain object ذخیره‌شده به Map<number,string>.
 * @param {object} obj
 * @returns {Map<number,string>}
 */
function fromStorageValues(obj) {
  const out = new Map();
  if (!obj || typeof obj !== 'object') return out;
  for (const k of Object.keys(obj)) {
    const n = parseInt(k, 10);
    if (Number.isFinite(n)) {
      out.set(n, String(obj[k]));
    }
  }
  return out;
}

// ============================================================
// Helper: بارگذاری ساختار کامل از globalState
// ============================================================

/**
 * ساختار کامل ذخیره‌شده را برمی‌گرداند.
 * @param {vscode.ExtensionContext} context
 * @returns {Promise<{version:number, records:Array}>}
 */
async function loadStore(context) {
  const raw = await context.globalState.get(RECORDS_KEY);
  if (!raw || typeof raw !== 'object') {
    return { version: SCHEMA_VERSION, records: [] };
  }
  if (!raw.records || !Array.isArray(raw.records)) {
    return { version: SCHEMA_VERSION, records: [] };
  }
  return raw;
}

/**
 * ذخیره‌ی ساختار کامل.
 * @param {vscode.ExtensionContext} context
 * @param {{version:number, records:Array}} store
 * @returns {Promise<void>}
 */
async function saveStore(context, store) {
  await context.globalState.update(RECORDS_KEY, store);
}

// ============================================================
// API اصلی
// ============================================================

/**
 * همه‌ی رکوردها را به‌صورت آرایه‌ای برمی‌گرداند.
 * هر رکورد: { id, name, createdAt, updatedAt, values: Map<number,string> }
 *
 * @param {vscode.ExtensionContext} context
 * @returns {Promise<Array<{id:string, name:string, createdAt:number, updatedAt:number, values:Map<number,string>}>>}
 */
async function listRecords(context) {
  const store = await loadStore(context);
  return store.records.map((r) => ({
    id: r.id,
    name: r.name || '(بدون نام)',
    createdAt: r.createdAt || 0,
    updatedAt: r.updatedAt || 0,
    values: fromStorageValues(r.values),
  }));
}

/**
 * یک رکورد را با id برمی‌گرداند یا null.
 * @param {vscode.ExtensionContext} context
 * @param {string} id
 * @returns {Promise<object|null>}
 */
async function getRecord(context, id) {
  const store = await loadStore(context);
  const r = store.records.find((x) => x.id === id);
  if (!r) return null;
  return {
    id: r.id,
    name: r.name || '(بدون نام)',
    createdAt: r.createdAt || 0,
    updatedAt: r.updatedAt || 0,
    values: fromStorageValues(r.values),
  };
}

/**
 * رکورد جدید ایجاد می‌کند.
 * @param {vscode.ExtensionContext} context
 * @param {{name:string, values:Map<number,string>|object}} data
 * @returns {Promise<{id:string, name:string, createdAt:number, updatedAt:number, values:Map<number,string>}>}
 */
async function createRecord(context, data) {
  const store = await loadStore(context);
  const now = Date.now();
  const rec = {
    id: generateId(),
    name: (data && data.name && String(data.name).trim()) || 'رکورد بدون نام',
    createdAt: now,
    updatedAt: now,
    values: toStorageValues(data && data.values),
  };
  store.records.push(rec);
  await saveStore(context, store);
  return {
    id: rec.id,
    name: rec.name,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    values: fromStorageValues(rec.values),
  };
}

/**
 * یک رکورد را به‌روزرسانی می‌کند.
 * @param {vscode.ExtensionContext} context
 * @param {string} id
 * @param {{name?:string, values?:Map<number,string>|object}} patch
 * @returns {Promise<object|null>} رکورد به‌روزرسانی‌شده، یا null اگر پیدا نشد.
 */
async function updateRecord(context, id, patch) {
  const store = await loadStore(context);
  const r = store.records.find((x) => x.id === id);
  if (!r) return null;
  if (patch && typeof patch.name === 'string' && patch.name.trim()) {
    r.name = patch.name.trim();
  }
  if (patch && (patch.values instanceof Map || typeof patch.values === 'object')) {
    r.values = toStorageValues(patch.values);
  }
  r.updatedAt = Date.now();
  await saveStore(context, store);
  return {
    id: r.id,
    name: r.name,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    values: fromStorageValues(r.values),
  };
}

/**
 * یک رکورد را حذف می‌کند.
 * @param {vscode.ExtensionContext} context
 * @param {string} id
 * @returns {Promise<boolean>} true اگر حذف شد.
 */
async function deleteRecord(context, id) {
  const store = await loadStore(context);
  const before = store.records.length;
  store.records = store.records.filter((x) => x.id !== id);
  if (store.records.length === before) return false;
  await saveStore(context, store);
  return true;
}

// ============================================================
// Helper: تبدیل Map به خلاصه‌ی متنی برای نمایش در QuickPick
// ============================================================

/**
 * یک رکورد را به‌صورت خلاصه‌ی تک‌خطی برای نمایش در QuickPick برمی‌گرداند.
 * مثال: "GREEN | اعتماد 75 | قیمت 5000000 | بازار صعودی"
 *
 * @param {object} record
 * @param {function(number): string} [fieldNameFn] تابع دریافت نام فیلد
 * @returns {string}
 */
function recordSummary(record, fieldNameFn) {
  if (!record || !record.values) return '';
  const parts = [];
  // مرتب‌سازی ایندکس‌ها
  const indices = Array.from(record.values.keys()).sort((a, b) => a - b);
  for (const idx of indices) {
    const val = record.values.get(idx);
    const name = typeof fieldNameFn === 'function' ? fieldNameFn(idx) : ('F' + idx);
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      parts.push(`${name}=${val}`);
    }
  }
  return parts.join(' | ');
}

// ============================================================
// صادرات
// ============================================================

module.exports = {
  RECORDS_KEY,
  SCHEMA_VERSION,
  listRecords,
  getRecord,
  createRecord,
  updateRecord,
  deleteRecord,
  recordSummary,
  // برای تست:
  toStorageValues,
  fromStorageValues,
};

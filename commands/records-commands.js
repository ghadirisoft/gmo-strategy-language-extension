// commands/records-commands.js
// ============================================================
// کامندهای مدیریت رکوردهای سیگنال فرضی GMO.
//
// این کامندها از Command Palette قابل دسترسی‌اند:
//
//   gmo.records.create  — GMO: ساخت رکورد سیگنال
//   gmo.records.edit    — GMO: ویرایش رکورد سیگنال
//   gmo.records.delete  — GMO: حذف رکورد سیگنال
//
// جریان «ساخت» و «ویرایش»:
//   1) نام رکورد را می‌گیرد (InputBox).
//   2) برای هر FIELD(0)..FIELD(11) یک InputBox/QuickPick نشان می‌دهد
//      (با اعتبارسنجی نوع و مقادیر پیش‌فرض).
//   3) رکورد را ذخیره می‌کند.
//
// در «ویرایش»، مقادیر موجود به‌عنوان مقدار پیش‌فرض نمایش داده می‌شوند.
//
// در «حذف»، کاربر رکورد را از لیست انتخاب می‌کند و سپس تأیید می‌کند.
// ============================================================

'use strict';

const vscode = require('vscode');
const records = require('../strategy/strategy-records');
const { FIELDS, getField, validateFieldValue } = require('../strategy/strategy-fields');

// ============================================================
// Helper: prompt نام رکورد
// ============================================================

/**
 * نام رکورد را در یک InputBox می‌گیرد.
 *
 * @param {string} [defaultValue] برای ویرایش.
 * @returns {Promise<string|undefined>}
 */
async function promptName(defaultValue) {
  return await vscode.window.showInputBox({
    prompt: 'نام رکورد سیگنال (مثلاً: سیگنال تستی صعودی قوی)',
    placeHolder: 'نام رکورد',
    value: defaultValue || '',
    ignoreFocusOut: true,
    validateInput: (v) => {
      if (!v || !v.trim()) return 'نام نمی‌تواند خالی باشد';
      if (v.length > 80) return 'نام بیش از حد طولانی است (حداکثر ۸۰ کاراکتر)';
      return null;
    },
  });
}

// ============================================================
// Helper: prompt یک FIELD
// ============================================================

/**
 * برای یک FIELD ایندکس، مقدار را از کاربر می‌گیرد.
 *
 * برای فیلدهای ENUM با مقادیر محدود، QuickPick نشان می‌دهد.
 * برای بقیه، InputBox با اعتبارسنجی.
 *
 * @param {number} idx
 * @param {string} [currentValue] مقدار فعلی (برای ویرایش).
 * @returns {Promise<string|undefined>}
 */
async function promptFieldValue(idx, currentValue) {
  const field = getField(idx);
  if (!field) {
    // فیلد ناشناخته — به‌صورت رشته آزاد بپرس
    return await vscode.window.showInputBox({
      prompt: `مقدار FIELD(${idx}) را وارد کنید`,
      placeHolder: 'مقدار',
      value: currentValue || '',
      ignoreFocusOut: true,
    });
  }

  // برای فیلدهای ENUM با مقادیر محدود، QuickPick استفاده کنیم.
  if (field.type === 'enum' && field.enum.length <= 10) {
    const items = field.enum.map((val) => {
      let label = val;
      if (idx === 7) {
        const desc = val === '1' ? 'صعودی' : val === '-1' ? 'نزولی' : 'خنثی';
        label = `${val} (${desc})`;
      } else if (idx === 6) {
        const desc = ({
          '0': 'صبر',
          '1': 'خرید',
          '2': 'فروش',
          '3': 'خرید محدود',
          '4': 'فروش محدود',
        })[val] || '';
        label = `${val} (${desc})`;
      } else if (idx === 8) {
        const desc = ({
          '0': 'تغییرات آستانه',
          '1': 'هشدار زودهنگام',
          '2': 'جهش ناگهانی قیمت',
        })[val] || '';
        label = `${val} (${desc})`;
      } else if (idx === 9) {
        const desc = ({
          '-3': 'فروشندگان - قوی',
          '-2': 'فروشندگان - متوسط',
          '-1': 'فروشندگان - محتاط',
          '0':  'خنثی',
          '1':  'خریداران - محتاط',
          '2':  'خریداران - متوسط',
          '3':  'خریداران - قوی',
        })[val] || (parseInt(val, 10) > 0 ? 'خریداران' : parseInt(val, 10) < 0 ? 'فروشندگان' : 'خنثی');
        label = `${val} (${desc})`;
      }
      return { label, value: val };
    });

    // آیتم پیش‌فرض: مقدار فعلی یا defaultValue فیلد
    let defaultItem;
    if (currentValue) {
      defaultItem = items.find((it) => it.value === String(currentValue).toUpperCase());
    }
    if (!defaultItem) {
      defaultItem = items.find((it) => it.value === field.defaultValue);
    }
    if (!defaultItem) defaultItem = items[0];

    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: `FIELD(${idx}) — ${field.name} — ${field.description}`,
      ignoreFocusOut: true,
    });
    return picked ? picked.value : undefined;
  }

  // برای بقیه فیلدها، InputBox
  return await vscode.window.showInputBox({
    prompt: `FIELD(${idx}) — ${field.name} — ${field.description}`,
    placeHolder: field.placeholder || `مقدار FIELD(${idx})`,
    value: currentValue !== undefined && currentValue !== null && currentValue !== ''
      ? String(currentValue)
      : (field.defaultValue || ''),
    ignoreFocusOut: true,
    validateInput: (val) => validateFieldValue(idx, val),
  });
}

// ============================================================
// Helper: prompt همه‌ی فیلدها (۰ تا آخرین ایندکس)
// ============================================================

/**
 * برای همه‌ی فیلدهای FIELD(0)..FIELD(MAX) مقدار می‌گیرد.
 *
 * @param {Map<number,string>} [existingValues] مقادیر موجود (برای ویرایش).
 * @returns {Promise<Map<number,string>|null>}
 */
async function promptAllFieldValues(existingValues) {
  const fieldValues = new Map();
  const maxIndex = FIELDS.reduce((m, f) => Math.max(m, f.index), 0);

  for (let idx = 0; idx <= maxIndex; idx++) {
    const field = getField(idx);
    if (!field) continue;

    const cur = existingValues ? existingValues.get(idx) : undefined;
    const v = await promptFieldValue(idx, cur);
    if (v === undefined) return null; // کاربر لغو کرد
    fieldValues.set(idx, v);
  }

  return fieldValues;
}

// ============================================================
// کامند ۱: ساخت رکورد جدید
// ============================================================

/**
 * @param {vscode.ExtensionContext} context
 */
async function recordsCreateCommand(context) {
  // ۱) نام رکورد
  const name = await promptName('');
  if (name === undefined) return; // لغو

  // ۲) مقادیر همه‌ی فیلدها
  let values;
  try {
    values = await promptAllFieldValues(undefined);
  } catch (e) {
    vscode.window.showErrorMessage('خطا در دریافت مقادیر رکورد: ' + (e && e.message));
    return;
  }
  if (values === null) return; // لغو

  // ۳) ذخیره
  try {
    const rec = await records.createRecord(context, { name, values });
    vscode.window.showInformationMessage(`✅ رکورد «${rec.name}» ذخیره شد.`);
  } catch (e) {
    vscode.window.showErrorMessage('خطا در ذخیره‌ی رکورد: ' + (e && e.message));
  }
}

// ============================================================
// کامند ۲: ویرایش رکورد موجود
// ============================================================

/**
 * @param {vscode.ExtensionContext} context
 */
async function recordsEditCommand(context) {
  const list = await records.listRecords(context);
  if (list.length === 0) {
    vscode.window.showInformationMessage('هنوز رکوردی ذخیره نشده است. ابتدا یک رکورد بسازید.');
    return;
  }

  // ۱) انتخاب رکورد
  const items = list.map((r) => ({
    label: r.name,
    description: `(${r.values.size} فیلد)`,
    detail: records.recordSummary(r, (idx) => {
      const f = getField(idx);
      return f ? f.name : ('F' + idx);
    }),
    record: r,
  }));

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: 'رکوردی که می‌خواهید ویرایش کنید را انتخاب کنید',
    ignoreFocusOut: true,
  });
  if (!picked) return;

  // ۲) نام جدید
  const newName = await promptName(picked.record.name);
  if (newName === undefined) return; // لغو

  // ۳) مقادیر جدید (با مقادیر فعلی به‌عنوان پیش‌فرض)
  let values;
  try {
    values = await promptAllFieldValues(picked.record.values);
  } catch (e) {
    vscode.window.showErrorMessage('خطا در دریافت مقادیر رکورد: ' + (e && e.message));
    return;
  }
  if (values === null) return; // لغو

  // ۴) ذخیره
  try {
    const updated = await records.updateRecord(context, picked.record.id, { name: newName, values });
    if (!updated) {
      vscode.window.showErrorMessage('رکورد پیدا نشد (شاید هم‌زمان حذف شده).');
      return;
    }
    vscode.window.showInformationMessage(`✅ رکورد «${updated.name}» به‌روزرسانی شد.`);
  } catch (e) {
    vscode.window.showErrorMessage('خطا در به‌روزرسانی رکورد: ' + (e && e.message));
  }
}

// ============================================================
// کامند ۳: حذف رکورد
// ============================================================

/**
 * @param {vscode.ExtensionContext} context
 */
async function recordsDeleteCommand(context) {
  const list = await records.listRecords(context);
  if (list.length === 0) {
    vscode.window.showInformationMessage('هنوز رکوردی ذخیره نشده است.');
    return;
  }

  // ۱) انتخاب رکورد
  const items = list.map((r) => ({
    label: r.name,
    description: `(${r.values.size} فیلد)`,
    detail: records.recordSummary(r, (idx) => {
      const f = getField(idx);
      return f ? f.name : ('F' + idx);
    }),
    record: r,
  }));

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: 'رکوردی که می‌خواهید حذف کنید را انتخاب کنید',
    ignoreFocusOut: true,
  });
  if (!picked) return;

  // ۲) تأیید حذف
  const confirm = await vscode.window.showWarningMessage(
    `آیا از حذف رکورد «${picked.record.name}» مطمئن هستید؟`,
    { modal: true },
    'حذف',
    'انصراف'
  );
  if (confirm !== 'حذف') return;

  // ۳) حذف
  try {
    const ok = await records.deleteRecord(context, picked.record.id);
    if (ok) {
      vscode.window.showInformationMessage(`🗑 رکورد «${picked.record.name}» حذف شد.`);
    } else {
      vscode.window.showErrorMessage('رکورد پیدا نشد.');
    }
  } catch (e) {
    vscode.window.showErrorMessage('خطا در حذف رکورد: ' + (e && e.message));
  }
}

// ============================================================
// صادرات
// ============================================================

module.exports = {
  recordsCreateCommand,
  recordsEditCommand,
  recordsDeleteCommand,
  // برای تست:
  promptName,
  promptFieldValue,
  promptAllFieldValues,
};

// action-args.js
// ============================================================
// کمک‌تابع مشترک برای تجزیهٔ آرگومان‌های BUY/SELL
//
// هدف:
//   - استفادهٔ مشترک بین diagnostic-provider و code-action-provider
//   - جلوگیری از کپی‌شدن تابع parseActionArgs در دو فایل
//
// ورودی: محتوای داخل پرانتز BUY(...) یا SELL(...) (بدون پرانتزها)
//   مثلاً 'GREEN:1G, BLUE:2G'
//
// خروجی: آرایه‌ای از اشیاء با ساختار زیر:
//   { raw, source, value, hasColon, colons, error }
//
//   raw       : متن خام این آرگومان (بدون فاصله‌های ابتدا/انتها)
//   source    : نام منبع (در صورت وجود «:» و عدم وجود خطای empty-source)
//               یا null اگر «:» وجود نداشته باشد یا چندتا «:» داشته باشد
//   value     : بخش مقدار (یا کل raw اگر «:» نداشته باشد)
//   hasColon  : true اگر دقیقاً یک «:» داشته باشد
//   colons    : تعداد کل «:» در raw
//   error     : null | 'multiple-colons' | 'empty-source' | 'empty-value'
// ============================================================

'use strict';

// ------------------------------------------------------------
// parseActionArgs(argsText)
// ------------------------------------------------------------
function parseActionArgs(argsText) {
  const result = [];
  if (!argsText || !argsText.trim()) return result;

  // جدا کردن با کاما در سطح بالا (نه داخل رشتهٔ تک‌کوتیشنی)
  const parts = [];
  let current = '';
  let inString = false;
  for (let i = 0; i < argsText.length; i++) {
    const ch = argsText[i];
    if (ch === "'") inString = !inString;
    if (ch === ',' && !inString) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.length > 0 || parts.length > 0) {
    parts.push(current);
  }

  for (const rawPart of parts) {
    const raw = rawPart.trim();
    if (!raw) continue;

    const colons = (raw.match(/:/g) || []).length;
    let error = null;
    let source = null;
    let value = raw;

    if (colons > 1) {
      error = 'multiple-colons';
    } else if (colons === 1) {
      const idx = raw.indexOf(':');
      source = raw.slice(0, idx).trim();
      value = raw.slice(idx + 1).trim();
      if (!source) {
        error = 'empty-source';
      } else if (!value) {
        error = 'empty-value';
      }
    }

    result.push({ raw, source, value, hasColon: colons === 1, colons, error });
  }

  return result;
}

// ------------------------------------------------------------
// mergeActionArgs(parsedArgs)
// ------------------------------------------------------------
// آرگومان‌های ورودی را بر اساس source (بزرگ/کوچک بدون حساسیت) ادغام می‌کند:
//   - اولین وقوعِ هر source در خروجی حفظ می‌شود (با همان casing اصلی).
//   - برای هر source، بخش عددیِ valueها جمع می‌شود و «G» به انتهای آن می‌چسبد.
//   - آرگومان‌های بدون source (مثلاً بدون «:» یا با چند «:») به‌صورت raw
//     در جایگاه اولین وقوع خود حفظ می‌شوند تا Quick Fixهای دیگر (مثل missing-g
//     یا invalid-action-args) بتوانند با همان فرآیند قبلی روی آن‌ها اجرا شوند.
//
// ورودی: آرایهٔ خروجی parseActionArgs
// خروجی: { parts: string[], mergedCount: number, duplicateSources: string[] }
//   parts           : آرایه‌ای از رشته‌های آماده‌-for-join با کاما
//   mergedCount     : تعداد آرگومان‌هایی که در طول ادغام جذب شدند (تکراریها)
//   duplicateSources: فهرست نام‌های source تکراری یکتا (برای پیامها)
// ------------------------------------------------------------
function mergeActionArgs(parsedArgs) {
  const seen = new Map(); // key -> { source, sum, hasNumeric, raw }
  const order = [];
  const duplicateSources = new Set();

  for (const arg of parsedArgs) {
    // آرگومان بدون source قابل ادغام نیست؛ در جایگاه خود با raw حفظ می‌شود
    if (!arg.source) {
      const key = '__raw__' + arg.raw + '__' + order.length;
      if (!seen.has(key)) {
        seen.set(key, { kind: 'raw', raw: arg.raw });
        order.push(key);
      }
      continue;
    }

    const upper = arg.source.toUpperCase();
    if (!seen.has(upper)) {
      seen.set(upper, {
        kind: 'source',
        source: arg.source,
        sum: 0,
        hasNumeric: false,
        seenCount: 1,
      });
      order.push(upper);
    } else {
      const entry = seen.get(upper);
      entry.seenCount += 1;
      duplicateSources.add(arg.source);
    }

    const entry = seen.get(upper);
    // جمع بخش عددی از value (مثلاً «1G» → 1، «0.5G» → 0.5، «G» → 0، «abc» → 0)
    const numMatch = /^(-?\d+(?:\.\d+)?)/.exec(arg.value);
    if (numMatch) {
      entry.sum += parseFloat(numMatch[1]);
      entry.hasNumeric = true;
    }
  }

  const parts = order.map((key) => {
    const e = seen.get(key);
    if (e.kind === 'raw') return e.raw;

    // قالب‌بندی عدد: اگر عدد صحیح است بدون نقطه، در غیر این صورت با همان فرمت.
    let numStr;
    if (!e.hasNumeric) {
      numStr = '0';
    } else if (Number.isInteger(e.sum)) {
      numStr = String(e.sum);
    } else {
      // حذف صفرهای غیرضروری انتهای اعشار (مثلاً 2.50 → 2.5)
      numStr = String(parseFloat(e.sum.toFixed(6)));
    }
    return e.source + ':' + numStr + 'G';
  });

  return {
    parts,
    mergedCount: Array.from(duplicateSources).length,
    duplicateSources: Array.from(duplicateSources),
  };
}

module.exports = {
  parseActionArgs,
  mergeActionArgs,
};

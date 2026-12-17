// strategy-runner.js
// ============================================================
// اجرای استراتژی GMO در اکستنشن VS Code
//
// جریان (نسخه ۲.۳.۰ به بعد):
//   1) کد استراتژی را از editor می‌گیرد.
//   2) با parser.js موجود، پارامترها و قوانین را استخراج می‌کند.
//   3) تمام FIELD(n) هایی که در PARAMETERS/RULES استفاده شده‌اند را پیدا می‌کند.
//   4) ⭐ قبل از گرفتن مقادیر، از کاربر می‌پرسد:
//        - «ورود مقادیر جدید» → همان روال قبلی: یکی یکی FIELD(n) ها را می‌گیرد.
//        - «استفاده از رکورد ذخیره‌شده» → لیست رکوردها را نمایش می‌دهد و
//          کاربر یکی را انتخاب می‌کند. مقادیر آن رکورد به‌عنوان fieldValues
//          استفاده می‌شوند.
//   5) تمام توابع آماری استفاده‌شده در قوانین را با Promise.all از APIها فراخوانی می‌کند.
//   6) strategy-evaluator را صدا می‌زند.
//   7) parser text را از Parser API می‌گیرد.
//   8) نتیجه را در webview نمایش می‌دهد.
//   9) ⭐ در صورت انتخاب «ورود مقادیر جدید»، پس از اجرای موفق از کاربر
//      می‌پرسد آیا مقادیر به‌عنوان رکورد ذخیره شوند یا خیر.
// ============================================================

'use strict';

const vscode = require('vscode');
const https = require('https');
const parser = require('../parser');
const evaluator = require('./strategy-evaluator');
const { getField, getFieldName, validateFieldValue, FIELDS } = require('./strategy-fields');
const { URLS, FUNCTION_TO_URL, SECRET_TOKEN_KEY } = require('./strategy-constants');
const records = require('./strategy-records');

// ============================================================
// Helper: درخواست HTTPS (مشابه httpsPost در extension.js)
// ============================================================
function httpsGet(url) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      return reject(new Error('URL نامعتبر: ' + url));
    }

    const options = {
      hostname: u.hostname,
      port: u.port || 443,
      path: u.pathname + u.search,
      method: 'GET',
      headers: {
        'User-Agent': 'GMO-VSCode-Extension/2.3.1',
        Accept: 'text/plain, application/json, */*',
        Connection: 'close',
      },
      timeout: 30000,
    };

    const req = https.request(options, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, text });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.end();
  });
}

function httpsPost(url, bodyStr) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      return reject(new Error('URL نامعتبر: ' + url));
    }

    const options = {
      hostname: u.hostname,
      port: u.port || 443,
      path: u.pathname + u.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Content-Length': Buffer.byteLength(bodyStr, 'utf8'),
        'User-Agent': 'GMO-VSCode-Extension/2.3.1',
        Accept: 'text/plain, application/json, */*',
        Connection: 'close',
      },
      timeout: 30000,
    };

    const req = https.request(options, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, text });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.write(bodyStr);
    req.end();
  });
}

// ============================================================
// Helper: توکن ذخیره‌شده
// ============================================================
async function getStoredToken(context) {
  return await context.secrets.get(SECRET_TOKEN_KEY);
}

// ============================================================
// بخش ۱: استخراج FIELD(n) و توابع آماری از کد استراتژی
// ============================================================

/**
 * تمام رخدادهای FIELD(n) را در متن استراتژی پیدا می‌کند.
 * @param {string} text
 * @returns {Set<number>} ایندکس‌های FIELD
 */
function extractFieldIndices(text) {
  const indices = new Set();
  const re = /\bFIELD\s*\(\s*(\d+)\s*\)/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    indices.add(parseInt(m[1], 10));
  }
  return indices;
}

/**
 * تمام رخدادهای توابع آماری (LAST_CONFIDENCE، MIN_PRICE، ...) را در متن پیدا می‌کند.
 * هر رخداد به‌صورت { name, args: [arg1Ast, ...] } برمی‌گردد — args به‌صورت string
 * (نه AST) برای سادگی. در مرحله‌ی فراخوانی API، args ارزیابی می‌شوند.
 *
 * @param {string} text
 * @returns {Array<{name:string, argsText:string, fullText:string}>}
 */
function extractStatFunctions(text) {
  const functions = [];
  const functionNames = Object.keys(FUNCTION_TO_URL);

  // الگو: NAME(args)  که args می‌تواند شامل کاما، رشته، عدد، پرانتز تودرتو باشد.
  // یک رویکرد ساده: NAME( را پیدا کن، سپس با شمارش پرانتز، args را استخراج کن.
  const re = new RegExp('\\b(' + functionNames.join('|') + ')\\s*\\(', 'g');
  let m;
  while ((m = re.exec(text)) !== null) {
    const name = m[1].toUpperCase();
    const startArgs = m.index + m[0].length; // بعد از '('
    // با شمارش پرانتز، انتهای args را پیدا کن
    let depth = 1;
    let i = startArgs;
    while (i < text.length && depth > 0) {
      const ch = text[i];
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (depth > 0) i++;
    }
    const argsText = text.slice(startArgs, i).trim();
    functions.push({
      name,
      argsText,
      fullText: text.slice(m.index, i + 1),
    });
    re.lastIndex = i + 1;
  }

  return functions;
}

/**
 * آرگومان‌های یک تابع آماری را به مقادیر نهایی ارزیابی می‌کند.
 *
 * برای LAST_CONFIDENCE/LAST_PRICE/LAST_DATETIME، source یک شناسه است (مثل GREEN).
 * برای LAST_DATETIME، آرگومان دوم یک offset زمانی است (مثل 36H یا -12H).
 * برای MIN/MAX/AVG، آرگومان دوم یک عدد است (count).
 *
 * @param {string} argsText
 * @param {Map<number, any>} fieldValues
 * @param {string} funcName
 * @returns {{source:string, countOrOffset:string|null}}
 */
function parseStatFunctionArgs(argsText, fieldValues, funcName) {
  // argsText را توکنایز کن و آرگومان‌ها را به‌صورت مقادیر جدا شده بگیر
  // ساده‌ترین راه: split با کاما (با توجه به اینکه رشته‌ها تک‌کوتیشنی هستند،
  // باید با احتیacy split کنیم).
  const parts = splitArgs(argsText);

  if (parts.length === 0) {
    throw new Error(`تابع ${funcName} حداقل یک آرگومان (source) می‌گیرد`);
  }

  const source = parts[0].trim().toUpperCase().replace(/^['"]|['"]$/g, '');

  if (parts.length === 1) {
    return { source, countOrOffset: null };
  }

  // آرگومان دوم:
  // - برای LAST_DATETIME: یک offset زمانی مثل "36H" یا "-12H"
  // - برای MIN/MAX/AVG: یک عدد count مثل "5"
  const second = parts[1].trim();
  return { source, countOrOffset: second };
}

/**
 * متن آرگومان‌ها را با کاما جدا می‌کند، با احترام به رشته‌های تک‌کوتیشنی.
 * @param {string} argsText
 * @returns {Array<string>}
 */
function splitArgs(argsText) {
  const parts = [];
  let current = '';
  let inString = false;
  let depth = 0;

  for (let i = 0; i < argsText.length; i++) {
    const ch = argsText[i];
    if (ch === "'") {
      inString = !inString;
      current += ch;
    } else if (!inString && ch === '(') {
      depth++;
      current += ch;
    } else if (!inString && ch === ')') {
      depth--;
      current += ch;
    } else if (!inString && ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }

  if (current.trim()) parts.push(current);
  return parts;
}

// ============================================================
// بخش ۲: دریافت مقادیر FIELD از کاربر
// ============================================================

/**
 * برای هر FIELD(n) یک InputBox نشان می‌دهد و مقدار می‌گیرد.
 *
 * @param {Array<number>} indices ایندکس‌های FIELDهای استفاده‌شده، مرتب‌شده.
 * @param {vscode.ExtensionContext} context
 * @returns {Promise<Map<number, string>|null>} مقادیر، یا null اگر کاربر لغو کرد.
 */
async function promptFieldValues(indices, context) {
  const fieldValues = new Map();

  for (const idx of indices) {
    const field = getField(idx);
    if (!field) {
      // فیلد ناشناخته — به‌صورت رشته آزاد بپرس
      const v = await vscode.window.showInputBox({
        prompt: `مقدار FIELD(${idx}) را وارد کنید`,
        placeHolder: 'مقدار',
        ignoreFocusOut: true,
      });
      if (v === undefined) return null;
      fieldValues.set(idx, v);
      continue;
    }

    // برای فیلدهای ENUM با مقادیر محدود، QuickPick استفاده کنیم.
    if (field.type === 'enum' && field.enum.length <= 10) {
      const items = field.enum.map((val) => {
        // برای SIGNAL، label را به نام سیگنال تبدیل کنیم.
        let label = val;
        if (idx === 0) {
          // برای SIGNAL: رنگ متمایز
          label = val;
        }
        if (idx === 7) {
          // MARKET: -1/0/1
          const desc = val === '1' ? 'صعودی' : val === '-1' ? 'نزولی' : 'خنثی';
          label = `${val} (${desc})`;
        } else if (idx === 6) {
          // GmoML
          const desc = ({
            '0': 'صبر',
            '1': 'خرید',
            '2': 'فروش',
            '3': 'خرید محدود',
            '4': 'فروش محدود',
          })[val] || '';
          label = `${val} (${desc})`;
        } else if (idx === 8) {
          // FACTOR
          const desc = ({
            '0': 'تغییرات آستانه',
            '1': 'هشدار زودهنگام',
            '2': 'جهش ناگهانی قیمت',
          })[val] || '';
          label = `${val} (${desc})`;
        } else if (idx === 9) {
          // TRADERS — تمایل معامله‌گران با نشانگر قدرت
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

      // پیدا کردن آیتم پیش‌فرض
      let defaultItem = items.find((it) => it.value === field.defaultValue);
      if (!defaultItem) defaultItem = items[0];

      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: `FIELD(${idx}) — ${field.name} — ${field.description}`,
        ignoreFocusOut: true,
      });
      if (!picked) return null;
      fieldValues.set(idx, picked.value);
      continue;
    }

    // برای بقیه فیلدها، InputBox
    const v = await vscode.window.showInputBox({
      prompt: `FIELD(${idx}) — ${field.name} — ${field.description}`,
      placeHolder: field.placeholder || `مقدار FIELD(${idx})`,
      value: field.defaultValue || '',
      ignoreFocusOut: true,
      validateInput: (val) => {
        const err = validateFieldValue(idx, val);
        return err; // null یعنی معتبر
      },
    });
    if (v === undefined) return null;
    fieldValues.set(idx, v);
  }

  return fieldValues;
}

// ============================================================
// Helper: ساخت کلید کش یکسان برای evaluator و runner
// ============================================================
//
// این تابع باید با منطق strategy-evaluator.js کاملاً هماهنگ باشد تا
// کلیدهای cacheKey در دو طرف یکسان ساخته شوند. در غیر این صورت،
// evaluator نتیجه‌ی تابع را پیدا نمی‌کند و خطای
// «مقدار تابع X موجود نیست» رخ می‌دهد.
//
// قرارداد:
//   - برای توابع 1-آرگومانی (مثل LAST_PRICE(GREEN)):
//       NAME|SOURCE|null     ← توجه: کلمه‌ی 'null' واقعی
//   - برای توابع 2-آرگومانی (مثل MIN_PRICE(BLUE, 10)):
//       NAME|SOURCE|ARG2
//   - source همیشه UPPERCASE می‌شود.
//
function buildFunctionCacheKey(name, source, countOrOffset) {
  const safeName = String(name).toUpperCase();
  const safeSource = String(source).toUpperCase();
  if (countOrOffset === null || countOrOffset === undefined || countOrOffset === '') {
    return safeName + '|' + safeSource + '|null';
  }
  return safeName + '|' + safeSource + '|' + String(countOrOffset);
}

// ============================================================
// بخش ۳: فراخوانی API توابع آماری
// ============================================================

/**
 * همه‌ی توابع آماری استفاده‌شده در استراتژی را به APIها فراخوانی می‌کند.
 *
 * @param {Array<{name:string, argsText:string}>} statFunctions
 * @param {Map<number, any>} fieldValues
 * @param {string} token
 * @returns {Promise<Map<string, string>>} نگاشت کلید → مقدار
 */
async function fetchStatFunctionValues(statFunctions, fieldValues, token) {
  const results = new Map();
  const tasks = [];

  for (const sf of statFunctions) {
    const url = FUNCTION_TO_URL[sf.name];
    if (!url) {
      // تابع آماری ناشناخته — رد شو
      continue;
    }

    // args را parse کن
    let parsedArgs;
    try {
      parsedArgs = parseStatFunctionArgs(sf.argsText, fieldValues, sf.name);
    } catch (e) {
      // اگر پارس نشد، مقدار null
      continue;
    }

    const params = new URLSearchParams();
    params.append('source', parsedArgs.source);
    if (parsedArgs.countOrOffset !== null) {
      params.append('value', parsedArgs.countOrOffset);
    }
    params.append('token', token);

    // کلید کش — باید دقیقاً با evaluator هماهنگ باشد (buildFunctionCacheKey).
    const cacheKey = buildFunctionCacheKey(sf.name, parsedArgs.source, parsedArgs.countOrOffset);

    tasks.push(
      httpsPost(url, params.toString())
        .then((res) => {
          if (res.status === 200 && res.text && res.text.trim() && res.text.trim() !== '..!') {
            const trimmed = res.text.replace(/^\uFEFF/, '').trim();
            results.set(cacheKey, trimmed);
          } else {
            // احراز هویت ناموفق یا پاسخ نامعتبر
            results.set(cacheKey, null);
          }
        })
        .catch((err) => {
          console.warn(`[GMO Strategy] fetch ${sf.name} failed:`, err.message);
          results.set(cacheKey, null);
        })
    );
  }

  await Promise.all(tasks);
  return results;
}

/**
 * نتیجه‌ی تابع آماری را برای evaluator آماده می‌کند — یعنی یک Map<string, any>
 * که کلید آن `NAME|arg1|arg2|...` است (با uppercase) و مقدار آن نتیجه است.
 *
 * @param {Array<{name:string, argsText:string}>} statFunctions
 * @param {Map<number, any>} fieldValues
 * @param {Map<string, string>} apiResults
 * @returns {Map<string, any>}
 */
function buildFunctionResultsForEvaluator(statFunctions, fieldValues, apiResults) {
  const fr = new Map();
  for (const sf of statFunctions) {
    try {
      const parsedArgs = parseStatFunctionArgs(sf.argsText, fieldValues, sf.name);
      const cacheKey = buildFunctionCacheKey(sf.name, parsedArgs.source, parsedArgs.countOrOffset);
      if (apiResults.has(cacheKey)) {
        fr.set(cacheKey, apiResults.get(cacheKey));
      }
    } catch (e) {
      // رد شو
    }
  }
  return fr;
}

// ============================================================
// بخش ۴: فراخوانی Parser API برای تفسیر کد
// ============================================================

/**
 * متن تفسیر استراتژی را از Parser API می‌گیرد.
 * @param {string} code
 * @param {string} token
 * @returns {Promise<string>}
 */
async function fetchParserInterpretation(code, token) {
  const params = new URLSearchParams();
  params.append('sc', code);
  params.append('token', token);

  const res = await httpsPost(URLS.parser, params.toString());
  if (res.status !== 200 || !res.text) return '';
  const trimmed = res.text.replace(/^\uFEFF/, '').trim();
  if (trimmed === '..!') return '';
  return trimmed;
}

// ============================================================
// بخش ۵: نقطه‌ی ورود — اجرای استراتژی
// ============================================================

/**
 * اجرای استراتژی فعال.
 *
 * جریان کامل در نسخه ۲.۳.۰:
 *   1) کد را از editor می‌گیرد و آن را parse می‌کند.
 *   2) FIELD(n) ها و توابع آماری را استخراج می‌کند.
 *   3) توکن را بررسی می‌کند (در صورت نبودن، login می‌کند).
 *   4) ⭐ از کاربر می‌پرسد: «ورود مقادیر جدید» یا «استفاده از رکورد ذخیره‌شده».
 *      - اگر رکورد ذخیره‌شده: لیست رکوردها را نشان می‌دهد، کاربر یکی را انتخاب
 *        می‌کند، و fieldValues از آن رکورد ساخته می‌شود.
 *      - اگر ورود جدید: promptFieldValues همان روال قبلی را اجرا می‌کند.
 *   5) API توابع آماری را موازی فراخوانی می‌کند.
 *   6) strategy-evaluator را صدا می‌زند.
 *   7) Parser API را فراخوانی می‌کند.
 *   8) نتیجه را در webview نمایش می‌دهد.
 *   9) ⭐ در صورت انتخاب «ورود مقادیر جدید»، پس از اجرای موفق از کاربر
 *      می‌پرسد آیا مقادیر به‌عنوان رکورد ذخیره شوند یا خیر.
 *
 * @param {vscode.ExtensionContext} context
 * @param {function} getStoredTokenFn تابع دریافت توکن (برای unit-test و reuse)
 * @param {function} loginCommandFn تابع ورود (در صورت نیاز)
 */
async function runStrategyCommand(context, getStoredTokenFn, loginCommandFn) {
  console.log('[GMO Strategy] runStrategy START');

  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showWarningMessage('هیچ فایلی باز نیست.');
    return;
  }
  if (editor.document.languageId !== 'gmo') {
    vscode.window.showWarningMessage(
      'این فایل GMO نیست. زبان: ' + editor.document.languageId
    );
    return;
  }

  const code = editor.document.getText();
  if (!code.trim()) {
    vscode.window.showWarningMessage('استراتژی خالی است.');
    return;
  }

  // ۱) پارس کد استراتژی
  const parsedDoc = parser.parseDocument(code);

  if (parsedDoc.parameters.length === 0 && parsedDoc.rules.length === 0) {
    vscode.window.showErrorMessage('هیچ پارامتر یا قانونی در استراتژی پیدا نشد.');
    return;
  }

  // ۲) استخراج FIELD(n) ها و توابع آماری
  const fieldIndicesSet = extractFieldIndices(code);
  const fieldIndices = Array.from(fieldIndicesSet).sort((a, b) => a - b);

  const statFunctions = extractStatFunctions(code);

  // ۳) توکن — اگر نیست، درخواست ورود
  let token = await getStoredTokenFn(context);
  if (!token) {
    const action = await vscode.window.showWarningMessage(
      'ابتدا وارد حساب خود شوید.',
      'ورود',
      'انصراف'
    );
    if (action !== 'ورود') return;
    try {
      await loginCommandFn(context);
    } catch (e) {
      return;
    }
    token = await getStoredTokenFn(context);
    if (!token) return;
  }

  // ۴) ⭐ انتخاب منبع مقادیر: رکورد ذخیره‌شده یا ورود جدید
  let fieldValues;
  let usedRecordId = null; // اگر از رکورد استفاده شد، برای گزارش نهایی
  let usedRecordName = null; // نام رکورد برای banner در نتیجه
  let cameFromNewInput = false; // اگر ورود جدید بود، برای prompt ذخیره پس از اجرا

  const sourcePick = await promptFieldSource(context, fieldIndices);
  if (sourcePick === null) {
    // کاربر در QuickPick اصلی انصراف زد
    return;
  }

  if (sourcePick === 'saved') {
    // استفاده از رکورد ذخیره‌شده
    const pickedRecord = await pickSavedRecord(context, fieldIndices);
    if (!pickedRecord) return; // لغو یا لیست خالی
    usedRecordId = pickedRecord.id;
    usedRecordName = pickedRecord.name;
    fieldValues = buildFieldValuesFromRecord(pickedRecord, fieldIndices);

    // ⭐ نکته‌ی فراموش‌شده: اگر رکورد همه‌ی FIELDهای استفاده‌شده در
    //   استراتژی فعلی را نداشته باشد (مثلاً استراتژی از FACTOR استفاده
    //   می‌کند ولی رکورد FACTOR ندارد)، باید مقادیر ناقص را از کاربر
    //   بگیریم و سپس به او پیشنهاد ذخیره بدهیم:
    //     - ذخیره به‌عنوان رکورد جدید (با نام جدید)
    //     - یا بروزرسانی همان رکورد انتخاب‌شده با مقادیر جدید
    const missingIndices = fieldIndices.filter(
      (idx) => !pickedRecord.values.has(idx)
    );

    if (missingIndices.length > 0) {
      // ۱) به کاربر اطلاع بده و مقادیر ناقص را بگیر
      const missingFieldNames = missingIndices
        .map((idx) => `FIELD(${idx}) (${getFieldName(idx)})`)
        .join('، ');
      vscode.window.showInformationMessage(
        `رکورد «${pickedRecord.name}» شامل این فیلدهای استفاده‌شده در استراتژی نیست: ${missingFieldNames}. ` +
        `لطفاً مقدار هر کدام را وارد کنید.`
      );

      let missingValues;
      try {
        missingValues = await promptFieldValues(missingIndices, context);
      } catch (e) {
        vscode.window.showErrorMessage('خطا در دریافت مقادیر ناقص: ' + e.message);
        return;
      }
      if (missingValues === null) {
        // کاربر لغو کرد
        return;
      }

      // ۲) ادغام مقادیر ناقص با fieldValues
      for (const [k, v] of missingValues) {
        fieldValues.set(k, v);
      }

      // ۳) از کاربر بپرس: ذخیره به‌عنوان رکورد جدید یا بروزرسانی رکورد فعلی؟
      try {
        const result = await promptPersistMissingValues(
          context,
          pickedRecord,
          missingValues
        );
        if (result && result.kind === 'new' && result.record) {
          // رکورد جدید ساخته شد → banner نتیجه را به‌روز کن
          usedRecordId = result.record.id;
          usedRecordName = result.record.name;
        }
      } catch (e) {
        console.warn('[GMO Strategy] persist missing values failed:', e && e.message);
      }
    }
  } else {
    // ورود مقادیر جدید
    try {
      fieldValues = await promptFieldValues(fieldIndices, context);
    } catch (e) {
      vscode.window.showErrorMessage('خطا در دریافت مقادیر: ' + e.message);
      return;
    }

    if (fieldValues === null) {
      // کاربر لغو کرد
      return;
    }
    cameFromNewInput = true;
  }

  // ۵) فراخوانی APIها (با progress)
  const apiResults = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'در حال اجرای استراتژی...',
      cancellable: false,
    },
    async (progress) => {
      progress.report({ message: 'دریافت داده‌های بازار...' });
      const statResults = await fetchStatFunctionValues(statFunctions, fieldValues, token);

      progress.report({ message: 'دریافت تفسیر کد...' });
      let parserText = '';
      try {
        parserText = await fetchParserInterpretation(code, token);
      } catch (e) {
        console.warn('[GMO Strategy] parser fetch failed:', e.message);
      }

      return { statResults, parserText };
    }
  );

  // اگر توکن نامعتبر بود (همه APIها '..!' برگرداندند)
  const allFailed = statFunctions.length > 0 &&
    Array.from(apiResults.statResults.values()).every((v) => v === null);
  if (allFailed && statFunctions.length > 0) {
    const action = await vscode.window.showErrorMessage(
      'احراز هویت ناموفق بود. لطفاً مجدداً وارد شوید.',
      'ورود مجدد',
      'انصراف'
    );
    if (action !== 'ورود مجدد') return;
    try {
      await loginCommandFn(context);
    } catch (e) {
      return;
    }
    // دوباره تلاش کن
    token = await getStoredTokenFn(context);
    if (!token) return;
    // در حالت ساده، فقط یک بار retry می‌کنیم.
    const retryResults = await fetchStatFunctionValues(statFunctions, fieldValues, token);
    apiResults.statResults = retryResults;
  }

  // ۶) ارزیابی استراتژی
  const functionResults = buildFunctionResultsForEvaluator(
    statFunctions,
    fieldValues,
    apiResults.statResults
  );

  const evalResult = evaluator.evaluateStrategy(parsedDoc, fieldValues, functionResults);

  // ۷) نمایش در webview
  showStrategyResultPanel({
    parameters: evalResult.parameters,
    rules: evalResult.rules,
    errors: evalResult.errors,
    parserText: apiResults.parserText,
    fieldValues,
    strategyName: parsedDoc.strategyName,
    strategyVersion: parsedDoc.strategyVersion,
    usedRecordId, // اگر از رکورد استفاده شد، در banner نمایش داده می‌شود
    usedRecordName,
  });

  // ۸) ⭐ اگر مقادیر به‌صورت دستی وارد شده‌اند (نه از رکورد)،
  //    پیشنهاد ذخیره به‌عنوان رکورد.
  if (cameFromNewInput) {
    try {
      await promptSaveAsRecord(context, fieldValues);
    } catch (e) {
      console.warn('[GMO Strategy] save-as-record prompt failed:', e && e.message);
    }
  }
}

// ============================================================
// بخش ۵ب: helperهای مربوط به رکوردهای ذخیره‌شده
// ============================================================

/**
 * از کاربر می‌پرسد که مقادیر FIELD را از کجا می‌خواهد:
 *   - «ورود مقادیر جدید»
 *   - «استفاده از رکورد ذخیره‌شده» (اگر رکوردی وجود دارد)
 *
 * @param {vscode.ExtensionContext} context
 * @param {Array<number>} fieldIndices ایندکس‌های FIELD استفاده‌شده در استراتژی.
 * @returns {Promise<'new'|'saved'|null>}
 *   - 'new'     → ورود مقادیر جدید
 *   - 'saved'   → استفاده از رکورد ذخیره‌شده
 *   - null      → کاربر انصراف زد (یا رکوردی نیست و ورود جدید انتخاب شد)
 */
async function promptFieldSource(context, fieldIndices) {
  // اگر هیچ FIELD استفاده نشده، نیازی به پرسش نیست — ورود جدید.
  if (!fieldIndices || fieldIndices.length === 0) {
    return 'new';
  }

  // تعداد رکوردها را بررسی کن
  let savedList = [];
  try {
    savedList = await records.listRecords(context);
  } catch (e) {
    console.warn('[GMO Strategy] listRecords failed:', e && e.message);
    savedList = [];
  }

  // اگر رکوردی ذخیره نشده، مستقیم ورود جدید را انجام بده.
  if (savedList.length === 0) {
    return 'new';
  }

  // QuickPick با دو گزینه
  const items = [
    {
      label: '$(edit) ورود مقادیر جدید برای پارامتر‌ها',
      description: '',
      value: 'new',
    },
    {
      label: `$(database) استفاده از رکورد ذخیره‌شده`,
      description: ` [${savedList.length} رکورد موجود]`,
      value: 'saved',
    },
  ];

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: 'منبع مقادیر FIELD را برای اجرای استراتژی انتخاب کنید',
    ignoreFocusOut: true,
  });

  if (!picked) return null;
  return picked.value;
}

/**
 * لیست رکوردهای ذخیره‌شده را در یک QuickPick نمایش می‌دهد و کاربر یکی را انتخاب می‌کند.
 * هر آیتم یک دکمه‌ی حذف ($(trash)) دارد که اگر کاربر روی آن کلیک کند،
 * پس از تأیید، رکورد حذف می‌شود و لیست دوباره نمایش داده می‌شود.
 *
 * برای پشتیبانی از دکمه‌ی حذف، از createQuickPick سطح پایین‌تر استفاده می‌کنیم
 * (showQuickPick رویداد کلیک روی دکمه را به‌صورت کامل پشتیبانی نمی‌کند).
 *
 * @param {vscode.ExtensionContext} context
 * @param {Array<number>} fieldIndices ایندکس‌های FIELD استفاده‌شده (برای نمایش خلاصه).
 * @returns {Promise<object|null>} رکورد انتخاب‌شده، یا null اگر لغو شد یا لیست خالی شد.
 */
async function pickSavedRecord(context, fieldIndices) {
  const TRASH_BTN = { iconPath: new vscode.ThemeIcon('trash'), tooltip: 'حذف این رکورد' };

  while (true) {
    const list = await records.listRecords(context);
    if (list.length === 0) {
      vscode.window.showInformationMessage(
        'هیچ رکوردی ذخیره نشده است. ابتدا از Command Palette دستور «GMO: ساخت رکورد سیگنال» را اجرا کنید.'
      );
      return null;
    }

    const items = list.map((r) => {
      const summary = records.recordSummary(r, (idx) => {
        const f = getField(idx);
        return f ? f.name : ('F' + idx);
      });
      // خلاصه‌ی فیلدهای استفاده‌شده در استراتژی فعلی را برجسته کن
      const usedFields = fieldIndices
        .filter((idx) => r.values.has(idx))
        .map((idx) => `${getFieldName(idx)}=${r.values.get(idx)}`)
        .join(' | ');
      return {
        label: r.name,
        description: ` [${r.values.size} فیلد]`,
        detail: usedFields ? ` ${usedFields}` : summary,
        record: r,
        buttons: [TRASH_BTN],
      };
    });

    // از createQuickPick استفاده می‌کنیم تا رویداد کلیک روی دکمه را بگیریم.
    const qp = vscode.window.createQuickPick();
    qp.items = items;
    qp.placeholder = 'رکورد سیگنالی که می‌خواهید استراتژی با آن اجرا شود را انتخاب کنید';
    qp.ignoreFocusOut = true;
    qp.matchOnDetail = true;

    const result = await new Promise((resolve) => {
      let resolved = false;
      const done = (val) => {
        if (resolved) return;
        resolved = true;
        try { qp.hide(); } catch (e) {}
        resolve(val);
      };

      qp.onDidAccept(() => {
        const sel = qp.activeItems && qp.activeItems[0];
        done(sel ? sel.record : null);
      });

      qp.onDidTriggerItemButton(async (e) => {
        const rec = e.item && e.item.record;
        if (!rec) return;
        // تأیید حذف
        const act = await vscode.window.showWarningMessage(
          `آیا از حذف رکورد «${rec.name}» مطمئن هستید؟`,
          { modal: true },
          'حذف',
          'انصراف'
        );
        if (act !== 'حذف') return;
        try {
          const ok = await records.deleteRecord(context, rec.id);
          if (ok) {
            vscode.window.showInformationMessage(`🗑 رکورد «${rec.name}» حذف شد.`);
            // لیست را دوباره بساز
            done('__refresh__');
          } else {
            vscode.window.showErrorMessage('رکورد پیدا نشد.');
          }
        } catch (e2) {
          vscode.window.showErrorMessage('خطا در حذف رکورد: ' + (e2 && e2.message));
        }
      });

      qp.onDidHide(() => done(null));

      qp.show();
    });

    try { qp.dispose(); } catch (e) {}

    if (result === '__refresh__') continue; // حذف انجام شد، لیست دوباره نمایش داده شود
    return result; // رکورد انتخاب‌شده یا null
  }
}

/**
 * از یک رکورد ذخیره‌شده، Map<number,string> می‌سازد که فقط ایندکس‌های
 * استفاده‌شده در استراتژی فعلی را شامل می‌شود.
 *
 * اگر فیلدی در رکورد نبود، مقدار پیش‌فرض فیلد استفاده می‌شود.
 * اگر فیلد ناشناخته بود و پیش‌فرض هم نداشت، از کاربر پرسیده نمی‌شود
 * (در evaluator به‌عنوان FIELD ناشناخته خطا می‌دهد).
 *
 * @param {object} record
 * @param {Array<number>} fieldIndices
 * @returns {Map<number,string>}
 */
function buildFieldValuesFromRecord(record, fieldIndices) {
  const out = new Map();
  if (!record || !record.values) return out;

  for (const idx of fieldIndices) {
    if (record.values.has(idx)) {
      out.set(idx, String(record.values.get(idx)));
    } else {
      const f = getField(idx);
      if (f && f.defaultValue !== undefined && f.defaultValue !== '') {
        out.set(idx, String(f.defaultValue));
      }
    }
  }

  // بقیه‌ی مقادیر رکورد را هم اضافه می‌کنیم تا در گزارش نهایی
  // همه‌ی FIELDهای رکورد قابل مشاهده باشند (نه فقط استفاده‌شده‌ها).
  for (const [k, v] of record.values) {
    if (!out.has(k)) {
      out.set(k, String(v));
    }
  }

  return out;
}

/**
 * پس از اجرای موفق با مقادیر دستی، از کاربر می‌پرسد آیا می‌خواهد
 * آن مقادیر به‌عنوان رکورد ذخیره شوند.
 *
 * @param {vscode.ExtensionContext} context
 * @param {Map<number,string>} fieldValues
 * @returns {Promise<void>}
 */
async function promptSaveAsRecord(context, fieldValues) {
  const action = await vscode.window.showInformationMessage(
    'آیا می‌خواهید این مقادیر به‌عنوان یک رکورد سیگنال ذخیره شوند تا دفعه‌بعد با یک کلیک استفاده کنید؟',
    'ذخیره به‌عنوان رکورد',
    'خیر'
  );
  if (action !== 'ذخیره به‌عنوان رکورد') return;

  const name = await vscode.window.showInputBox({
    prompt: 'نام رکورد را وارد کنید',
    placeHolder: 'مثلاً: سیگنال تستی صعودی قوی',
    ignoreFocusOut: true,
    validateInput: (v) => {
      if (!v || !v.trim()) return 'نام نمی‌تواند خالی باشد';
      if (v.length > 80) return 'نام بیش از حد طولانی است';
      return null;
    },
  });
  if (!name) return;

  try {
    const rec = await records.createRecord(context, { name, values: fieldValues });
    vscode.window.showInformationMessage(`✅ رکورد «${rec.name}» ذخیره شد.`);
  } catch (e) {
    vscode.window.showErrorMessage('خطا در ذخیره‌ی رکورد: ' + (e && e.message));
  }
}

/**
 * ⭐ پس از انتخاب یک رکورد ذخیره‌شده و گرفتن مقادیر ناقص از کاربر،
 * از او می‌پرسد که این مقادیر جدید را چگونه ذخیره کند:
 *
 *   ۱) «ذخیره به‌عنوان رکورد جدید» → یک کپی از رکورد فعلی می‌سازد
 *      (با همه‌ی مقادیر قبلی + مقادیر جدید) و یک نام جدید می‌گیرد.
 *   ۲) «بروزرسانی رکورد فعلی» → همان رکورد انتخاب‌شده را با مقادیر
 *      جدید به‌روزرسانی می‌کند.
 *   ۳) «بدون ذخیره» → فقط اجرا ادامه پیدا کند.
 *
 * @param {vscode.ExtensionContext} context
 * @param {object} originalRecord رکوردی که کاربر انتخاب کرده بود.
 * @param {Map<number,string>} missingValues مقادیر ناقصی که از کاربر گرفته شد.
 * @returns {Promise<{kind:'new'|'update'|'skip', record?:object}|null>}
 */
async function promptPersistMissingValues(context, originalRecord, missingValues) {
  if (!missingValues || missingValues.size === 0) {
    return { kind: 'skip' };
  }

  // خلاصه‌ی مقادیر ناقص برای نمایش در پیام
  const missingSummary = Array.from(missingValues.entries())
    .map(([idx, val]) => `${getFieldName(idx)}=${val}`)
    .join('، ');

  // دکمه‌ها: راست به چپ در VS Code به ترتیب نمایش داده می‌شوند.
  const action = await vscode.window.showInformationMessage(
    `مقادیر ناقص وارد شد: ${missingSummary}. ` +
    `چگونه ذخیره شوند؟`,
    'ذخیره به‌عنوان رکورد جدید',
    'بروزرسانی رکورد فعلی',
    'بدون ذخیره'
  );

  if (action === 'بدون ذخیره' || !action) {
    return { kind: 'skip' };
  }

  // مقادیر ادغام‌شده: همه‌ی مقادیر رکورد اصلی + مقادیر ناقص جدید
  const mergedValues = new Map();
  if (originalRecord && originalRecord.values) {
    for (const [k, v] of originalRecord.values) {
      mergedValues.set(k, String(v));
    }
  }
  for (const [k, v] of missingValues) {
    mergedValues.set(k, String(v));
  }

  if (action === 'بروزرسانی رکورد فعلی') {
    // بروزرسانی رکورد موجود
    try {
      const updated = await records.updateRecord(context, originalRecord.id, {
        values: mergedValues,
      });
      if (updated) {
        vscode.window.showInformationMessage(
          `✅ رکورد «${updated.name}» با مقادیر جدید به‌روزرسانی شد.`
        );
        return { kind: 'update', record: updated };
      } else {
        vscode.window.showErrorMessage('رکورد پیدا نشد (شاید هم‌زمان حذف شده).');
        return { kind: 'skip' };
      }
    } catch (e) {
      vscode.window.showErrorMessage('خطا در بروزرسانی رکورد: ' + (e && e.message));
      return { kind: 'skip' };
    }
  }

  // action === 'ذخیره به‌عنوان رکورد جدید'
  // نام پیشنهادی: نام اصلی + « (افزوده‌شده)»
  const suggestedName = (originalRecord && originalRecord.name)
    ? `${originalRecord.name} (افزوده‌شده)`
    : 'رکورد افزوده‌شده';

  const newName = await vscode.window.showInputBox({
    prompt: 'نام رکورد جدید را وارد کنید',
    placeHolder: 'مثلاً: سیگنال تستی صعودی قوی (نسخه‌ی کامل)',
    value: suggestedName,
    ignoreFocusOut: true,
    validateInput: (v) => {
      if (!v || !v.trim()) return 'نام نمی‌تواند خالی باشد';
      if (v.length > 80) return 'نام بیش از حد طولانی است';
      return null;
    },
  });
  if (!newName) {
    // کاربر لغو کرد → بدون ذخیره ادامه بده
    return { kind: 'skip' };
  }

  try {
    const rec = await records.createRecord(context, {
      name: newName,
      values: mergedValues,
    });
    vscode.window.showInformationMessage(
      `✅ رکورد جدید «${rec.name}» با مقادیر کامل ذخیره شد.`
    );
    return { kind: 'new', record: rec };
  } catch (e) {
    vscode.window.showErrorMessage('خطا در ذخیره‌ی رکورد جدید: ' + (e && e.message));
    return { kind: 'skip' };
  }
}

// ============================================================
// بخش ۶: webview نتیجه اجرا
// ============================================================

/**
 * نمایش نتیجه اجرا در webview.
 *
 * @param {{
 *   parameters: Array<{name, expr, value, display, error}>,
 *   rules: Array<{code, evaluatedCode, matched, error, signalValue}>,
 *   errors: string[],
 *   parserText: string,
 *   fieldValues: Map<number, any>,
 *   strategyName: string|null,
 *   strategyVersion: string|null,
 *   usedRecordId?: string|null,
 *   usedRecordName?: string|null,
 * }} data
 */
function showStrategyResultPanel(data) {
  const {
    parameters,
    rules,
    errors,
    parserText,
    fieldValues,
    strategyName,
    strategyVersion,
    usedRecordName,
  } = data;

  const title = strategyName
    ? `نتیجه اجرا: ${strategyName}` + (strategyVersion ? ` v${strategyVersion}` : '')
    : 'نتیجه اجرای استراتژی GMO';

  const panel = vscode.window.createWebviewPanel(
    'gmoStrategyResult',
    title,
    vscode.ViewColumn.Beside,
    { enableScripts: false }
  );

  // ----- بنر رکورد استفاده‌شده (در صورت وجود) -----
  const recordBannerHtml = usedRecordName
    ? `<div class="record-banner">🗄 اجرا با رکورد ذخیره‌شده: <strong>${escapeHtml(usedRecordName)}</strong></div>`
    : '';

  // ----- بخش ۰: خلاصه‌ی مقادیر ورودی FIELD -----
  const inputFieldsHtml = renderInputFieldValues(fieldValues);

  // ----- بخش ۱: پارامترها -----
  const parametersHtml = renderParametersTable(parameters);

  // ----- بخش ۲: قوانین -----
  const matchedRuleCount = rules.filter((r) => r.matched).length;
  const rulesHtml = renderRulesList(rules, matchedRuleCount);

  // ----- بخش ۳: خطاها (اگر هست) -----
  const errorsHtml = errors.length > 0 ? renderErrorsList(errors) : '';

  // ----- بخش ۴: تفسیر کد -----
  const parserHtml = parserText && parserText.trim()
    ? `<h2>🧠 تفسیر کد استراتژی</h2><div class="section parser-section">${parserText}</div>`
    : '';

  panel.webview.html = `<!DOCTYPE html>
<html dir="rtl" lang="fa">
<head>
<meta charset="UTF-8">

<style>
  @font-face {
    font-family: 'Yekan';
    font-style: normal;
    font-weight: 400;
    src: url('https://www.ghadirinews.ir/dl/fonts/yekan.woff') format('woff');
    font-display: swap;
  }
  @font-face {
    font-family: 'Vazir';
    font-style: normal;
    font-weight: 400;
    src: url('https://www.ghadirinews.ir/dl/fonts/vazir.woff2') format('woff2');
    font-display: swap;
  }
  * { box-sizing: border-box; }
  body {
    font-family: 'Yekan', 'Vazir', var(--vscode-font-family, 'Segoe UI'), Tahoma, sans-serif;
    font-size: var(--vscode-font-size, 14px);
    padding: 20px 24px;
    background: var(--vscode-editor-background);
    color: var(--vscode-editor-foreground);
    line-height: 1.85;
    direction: rtl;
    text-align: right;
    margin: 0;
  }
  h2 {
    font-family: 'Yekan', 'Vazir', var(--vscode-font-family, Tahoma), sans-serif;
    color: var(--vscode-textLink-foreground);
    border-bottom: 2px solid var(--vscode-focusBorder, #e8a838);
    padding-bottom: 8px;
    margin-bottom: 16px;
    margin-top: 24px;
    font-size: 18px;
  }
  h2:first-child { margin-top: 0; }
  .section {
    margin-bottom: 28px;
    padding: 16px 20px;
    background: var(--vscode-editorWidget-background, var(--vscode-editor-background));
    border-radius: 10px;
    border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #e2e8f0));
    overflow-wrap: break-word;
  }
  .section.empty {
    color: var(--vscode-descriptionForeground, #9ca3af);
    font-style: italic;
    text-align: center;
    padding: 30px 20px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 12px 0;
    font-family: 'Yekan', 'Vazir', var(--vscode-font-family, Tahoma), sans-serif;
  }
  table th, table td {
    padding: 8px 12px;
    border: 1px solid var(--vscode-panel-border, #d0d7de);
    text-align: right;
    vertical-align: top;
    word-break: break-word;
  }
  table th {
    background: var(--vscode-button-background, #0a2b5c);
    color: var(--vscode-button-foreground, #fff);
    font-weight: 700;
  }
  table tr:nth-child(even) td { background: var(--vscode-list-hoverBackground, #f6f8fa); }
  .rule-row {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 12px 16px;
    margin-bottom: 10px;
    border-radius: 8px;
    border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #e2e8f0));
    background: var(--vscode-editorWidget-background, var(--vscode-editor-background));
    direction: ltr;
    text-align: left;
  }
  .rule-row.matched {
    background: var(--vscode-diffEditor-insertedTextBackground, #dcfce7);
    border-color: var(--vscode-testing-iconPassed, #16a34a);
    border-width: 2px;
  }
  .rule-row.not-matched {
    background: var(--vscode-diffEditor-removedTextBackground, #fef2f2);
    border-color: var(--vscode-testing-iconFailed, #dc2626);
  }
  .rule-row.error {
    background: var(--vscode-inputValidation-warningBackground, #fef9c3);
    border-color: var(--vscode-inputValidation-warningBorder, #ca8a04);
  }
  .rule-icon {
    font-size: 20px;
    line-height: 1.4;
    flex-shrink: 0;
    width: 28px;
    text-align: center;
  }
  .rule-content {
    flex: 1;
    min-width: 0;
  }
  .rule-code {
    font-family: var(--vscode-editor-font-family, Consolas), 'Courier New', monospace;
    font-size: var(--vscode-editor-font-size, 13px);
    color: var(--vscode-descriptionForeground, #475569);
    margin-bottom: 6px;
    white-space: pre-wrap;
    word-break: break-all;
  }
  .rule-evaluated {
    font-family: var(--vscode-editor-font-family, Consolas), 'Courier New', monospace;
    font-size: calc(var(--vscode-editor-font-size, 13px) + 0.5px);
    color: var(--vscode-editor-foreground, #0f172a);
    font-weight: 600;
    white-space: pre-wrap;
    word-break: break-all;
  }
  .rule-bool {
    font-family: var(--vscode-editor-font-family, Consolas), 'Courier New', monospace;
    font-size: calc(var(--vscode-editor-font-size, 13px) + 0.5px);
    color: var(--vscode-descriptionForeground, #475569);
    font-weight: 600;
    margin-top: 6px;
    white-space: pre-wrap;
    word-break: break-all;
    direction: ltr;
    text-align: left;
  }
  .bool-true {
    color: var(--vscode-testing-iconPassed, #16a34a);
    font-weight: 700;
  }
  .bool-false {
    color: var(--vscode-testing-iconFailed, #dc2626);
    font-weight: 700;
  }
  .rule-error {
    color: var(--vscode-errorForeground, #b91c1c);
    font-size: 12px;
    margin-top: 6px;
  }
  .rule-badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 4px;
    font-size: 11px;
    font-weight: 600;
    margin-right: 6px;
  }
  .rule-badge.matched {
    background: var(--vscode-testing-iconPassed, #16a34a);
    color: var(--vscode-button-foreground, #fff);
  }
  .rule-badge.not-matched {
    background: var(--vscode-testing-iconFailed, #dc2626);
    color: var(--vscode-button-foreground, #fff);
  }
  .rule-badge.error {
    background: var(--vscode-inputValidation-warningBorder, #ca8a04);
    color: var(--vscode-button-foreground, #fff);
  }
  .summary-banner {
    padding: 12px 16px;
    border-radius: 8px;
    margin-bottom: 16px;
    font-weight: 600;
    text-align: center;
  }
  .summary-banner.has-match {
    background: var(--vscode-diffEditor-insertedTextBackground, #dcfce7);
    color: var(--vscode-testing-iconPassed, #14532d);
    border: 1px solid var(--vscode-testing-iconPassed, #16a34a);
  }
  .summary-banner.no-match {
    background: var(--vscode-diffEditor-removedTextBackground, #fef2f2);
    color: var(--vscode-errorForeground, #7f1d1d);
    border: 1px solid var(--vscode-testing-iconFailed, #dc2626);
  }
  .parser-section {
    white-space: pre-wrap;
    word-wrap: break-word;
    overflow-wrap: break-word;
  }
  .parser-section table { direction: rtl; }
  .parser-section strong { color: var(--vscode-textLink-foreground); }
  .parser-section code {
    background: var(--vscode-textCodeBlock-background, rgba(232, 168, 56, 0.15));
    color: var(--vscode-textPreformat-foreground, #a8832e);
    padding: 2px 6px;
    border-radius: 4px;
    font-family: var(--vscode-editor-font-family, Consolas), monospace;
    font-size: 0.9em;
  }
  .errors-section {
    background: var(--vscode-inputValidation-errorBackground, #fef2f2);
    border: 1px solid var(--vscode-inputValidation-errorBorder, #dc2626);
    border-radius: 8px;
    padding: 12px 16px;
    margin-bottom: 16px;
  }
  .errors-section h3 {
    color: var(--vscode-errorForeground, #7f1d1d);
    margin: 0 0 8px 0;
    font-size: 14px;
  }
  .errors-section ul {
    margin: 0;
    padding-right: 20px;
    color: var(--vscode-errorForeground, #991b1b);
  }
  .record-banner {
    padding: 10px 14px;
    border-radius: 8px;
    margin-bottom: 16px;
    background: var(--vscode-textBlockQuote-background, rgba(125, 125, 125, 0.12));
    border: 1px solid var(--vscode-textBlockQuote-border, #b0b0b0);
    color: var(--vscode-foreground, #333);
    font-weight: 600;
    text-align: center;
  }
  .record-banner strong { color: var(--vscode-textLink-foreground); }
  .input-fields-table th { width: 25%; }
  .input-fields-table code { background: none; color: inherit; padding: 0; }
</style>
</head>
<body>
  ${recordBannerHtml}
  ${errorsHtml}
  ${inputFieldsHtml}
  ${parametersHtml}
  ${rulesHtml}
  ${parserHtml}
</body>
</html>`;
}

function renderParametersTable(parameters) {
  if (!parameters || parameters.length === 0) {
    return `<h2>📋 پارامترها</h2><div class="section empty">پارامتری تعریف نشده است.</div>`;
  }

  const rows = parameters.map((p) => {
    const valueDisplay = p.error ? `<span style="color:#dc2626">⚠ ${escapeHtml(p.error)}</span>` : escapeHtml(String(p.value));
    return `<tr>
      <td><code>${escapeHtml(p.name)}</code></td>
      <td><code>${escapeHtml(p.expr)}</code></td>
      <td><strong>${valueDisplay}</strong></td>
    </tr>`;
  }).join('\n');

  return `<h2>📋 پارامترها با مقادیر جایگذاری‌شده</h2>
<div class="section">
  <table>
    <thead>
      <tr>
        <th>نام</th>
        <th>عبارت</th>
        <th>مقدار نهایی</th>
      </tr>
    </thead>
    <tbody>
      ${rows}
    </tbody>
  </table>
</div>`;
}

/**
 * جدول مقادیر FIELD(n) که به‌عنوان ورودی استفاده شده‌اند را رندر می‌کند.
 * این جدول به کاربر کمک می‌کند ببیند چه مقادیری (چه از رکورد، چه از ورود دستی)
 * در این اجرا استفاده شده‌اند.
 *
 * @param {Map<number,string>} fieldValues
 * @returns {string}
 */
function renderInputFieldValues(fieldValues) {
  if (!fieldValues || fieldValues.size === 0) {
    return '';
  }

  // مرتب‌سازی ایندکس‌ها
  const indices = Array.from(fieldValues.keys()).sort((a, b) => a - b);
  if (indices.length === 0) return '';

  const rows = indices.map((idx) => {
    const field = getField(idx);
    const name = field ? field.name : `FIELD(${idx})`;
    const desc = field ? field.description : '';
    const val = fieldValues.get(idx);
    return `<tr>
      <td><code>FIELD(${idx})</code></td>
      <td><strong>${escapeHtml(name)}</strong></td>
      <td>${escapeHtml(String(val))}</td>
      <td><span style="color: var(--vscode-descriptionForeground, #9ca3af); font-size: 12px;">${escapeHtml(desc)}</span></td>
    </tr>`;
  }).join('\n');

  return `<h2>📥 مقادیر ورودی FIELD</h2>
<div class="section">
  <table class="input-fields-table">
    <thead>
      <tr>
        <th>فیلد</th>
        <th>نام</th>
        <th>مقدار</th>
        <th>توضیح</th>
      </tr>
    </thead>
    <tbody>
      ${rows}
    </tbody>
  </table>
</div>`;
}

function renderRulesList(rules, matchedCount) {
  if (!rules || rules.length === 0) {
    return `<h2>⚖️ قوانین با مقادیر جایگذاری‌شده</h2><div class="section empty">قانونی تعریف نشده است.</div>`;
  }

  // بنر خلاصه
  let banner;
  if (matchedCount === 0) {
    banner = `<div class="summary-banner no-match">❌ هیچ قانونی با این مقادیر مطابقت ندارد.</div>`;
  } else if (matchedCount === 1) {
    banner = `<div class="summary-banner has-match">✅ یک قانون مطابقت دارد.</div>`;
  } else {
    banner = `<div class="summary-banner has-match">✅ ${matchedCount} قانون مطابقت دارند (اولویت با اولین).</div>`;
  }

  const items = rules.map((r, idx) => {
    const cls = r.error ? 'error' : (r.matched ? 'matched' : 'not-matched');
    const icon = r.error ? '⚠️' : (r.matched ? '✅' : '❌');
    const badge = r.error
      ? `<span class="rule-badge error">خطا</span>`
      : (r.matched
          ? `<span class="rule-badge matched">مطابقت</span>`
          : `<span class="rule-badge not-matched">عدم مطابقت</span>`);

    const errorHtml = r.error ? `<div class="rule-error">⚠ ${escapeHtml(r.error)}</div>` : '';

    // خط نمایش بولی (TRUE/FALSE) — فقط وقتی قانون ارزیابی شده و خطا ندارد.
    const boolHtml = (!r.error && r.boolDisplay)
      ? `<div class="rule-bool">${colorizeBool(escapeHtml(r.boolDisplay))}</div>`
      : '';

    return `<div class="rule-row ${cls}">
      <div class="rule-icon">${icon}</div>
      <div class="rule-content">
        ${badge}
        <div class="rule-code">#${idx + 1} — ${escapeHtml(r.code)}</div>
        <div class="rule-evaluated">${escapeHtml(r.evaluatedCode)}</div>
        ${boolHtml}
        ${errorHtml}
      </div>
    </div>`;
  }).join('\n');

  return `<h2>⚖️ قوانین با مقادیر جایگذاری‌شده</h2>
${banner}
<div class="section">
  ${items}
</div>`;
}

function renderErrorsList(errors) {
  const items = errors.map((e) => `<li>${escapeHtml(e)}</li>`).join('\n');
  return `<div class="errors-section">
    <h3>⚠ خطاها در ارزیابی</h3>
    <ul>${items}</ul>
  </div>`;
}

function escapeHtml(text) {
  if (text === null || text === undefined) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * روی متنِ escape شده، توکن‌های TRUE و FALSE را با span رنگی می‌پوشاند.
 * ورودی باید قبلاً escape شده باشد تا از injection جلوگیری شود.
 * @param {string} html
 * @returns {string}
 */
function colorizeBool(html) {
  return String(html)
    .replace(/\bTRUE\b/g, '<span class="bool-true">TRUE</span>')
    .replace(/\bFALSE\b/g, '<span class="bool-false">FALSE</span>');
}

// ============================================================
// صادرات
// ============================================================

module.exports = {
  runStrategyCommand,
  // صادرات برای تست:
  extractFieldIndices,
  extractStatFunctions,
  parseStatFunctionArgs,
  splitArgs,
  buildFunctionCacheKey,
  buildFunctionResultsForEvaluator,
  showStrategyResultPanel,
  httpsPost,
  httpsGet,
  // صادرات برای records (استفاده در extension.js و records-commands.js):
  promptFieldSource,
  pickSavedRecord,
  buildFieldValuesFromRecord,
  promptSaveAsRecord,
  promptPersistMissingValues,
  renderInputFieldValues,
};

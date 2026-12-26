#!/usr/bin/env node
/*
 * استيراد «جرد فيتاكسير» (قطع الأطراف والضبانات) إلى خدمة المستودع.
 *
 * قرارات المدير (26 كانون الأول 2026):
 *   1. مستودعٌ جديد (اسمُه يُمرَّر بـ --warehouse).
 *   2. العِدد والأثاث (رموز 41xxx/42xxx) لا تُدخَل.
 *   3. القطع المحجوزة باسم مرضى (رموز OTT…، وPROTEZ11) لا تُدخَل.
 *   4. السعر يُدخَل تكلفةً للوحدة بالدولار.
 *   5. يُدخَل الباقي الآن، وتُؤجَّل الأسطر المعيبة: رموزٌ خرّبها الإكسل،
 *      كمياتٌ بكسور، وأسطرٌ بلا وحدة.
 *   والكمية السالبة تُعامَل صفراً.
 *
 * يُشغَّل من جهاز المستخدمة (الملف عندها)، ويُنادي الواجهةَ العامة فيَسلك منطقَ
 * الخدمة نفسَه. جولةٌ جافّة افتراضاً تكتب تقريراً CSV بجانب الملف؛ و--apply للتنفيذ،
 * ويتوقّف عند أول فشل. وإعادةُ التشغيل آمنة: الأصنافُ تُطابَق بالرمز وبالاسم، والكميةُ
 * لا تُدخَل لصنفٍ صار له رصيدٌ في المستودع الجديد.
 *
 *   node scripts/import-vitaxir-inventory.cjs "<الملف>" --warehouse "مستودع الأطراف"
 *   node scripts/import-vitaxir-inventory.cjs "<الملف>" --warehouse "مستودع الأطراف" --apply
 */

const path = require('path');
const fs = require('fs');
const readline = require('readline');
const ExcelJS = require(path.join(__dirname, '..', 'node_modules', 'exceljs'));

const BASE = process.env.VITAXIR_BASE || 'https://system.vitaxirpro.com';
const FILE = process.argv[2];
const APPLY = process.argv.includes('--apply');
const whIdx = process.argv.indexOf('--warehouse');
const WAREHOUSE_NAME = whIdx > 0 ? (process.argv[whIdx + 1] || '').trim() : '';
const EXPECTED_BASE_CURRENCY = 'USD';

const norm = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');
const key = (v) => norm(v).toLowerCase();
const hasArabic = (s) => /[\u0600-\u06FF]/.test(s);

function raw(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'object') {
    if (v.richText) return v.richText.map((t) => t.text).join('');
    if (v.result !== undefined) return v.result;
    if (v.text !== undefined) return v.text;
    return null;
  }
  return v;
}

// ── القراءة والتصنيف ───────────────────────────────────────────────────────

async function readRows(file) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.worksheets[0];
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    if (n === 1) return;
    const nameRaw = raw(row.getCell(1).value);
    const unitRaw = raw(row.getCell(2).value);
    const qtyRaw = raw(row.getCell(3).value);
    const priceRaw = raw(row.getCell(4).value);
    const codeRaw = raw(row.getCell(5).value);
    if (nameRaw === null && codeRaw === null) return;
    rows.push({
      excelRow: n,
      nameRaw, codeRaw,
      name: norm(nameRaw),
      code: norm(codeRaw),
      unit: norm(unitRaw),
      qty: typeof qtyRaw === 'number' ? qtyRaw : (qtyRaw === null || norm(qtyRaw) === '' ? 0 : Number(norm(qtyRaw))),
      price: typeof priceRaw === 'number' ? priceRaw : Number(norm(priceRaw)) || 0,
    });
  });
  return rows;
}

function classify(r) {
  const codeIsNum = typeof r.codeRaw === 'number';
  // رمزٌ خرّبه الإكسل: رقمٌ علميٌّ ضخم (13E205 ← 1.3e206) أو كسرٌ أو رقمٌ بثماني خانات فأكثر
  if ((codeIsNum && (r.codeRaw >= 1e7 || !Number.isInteger(r.codeRaw))) || typeof r.nameRaw === 'number') {
    return { decision: 'POSTPONED', reason: 'رمز خرّبه الإكسل' };
  }
  if (codeIsNum && r.codeRaw >= 41000 && r.codeRaw < 43000) {
    return { decision: 'SKIP_ASSET', reason: 'عِدد وأثاث (أصل ثابت) — قرار المدير' };
  }
  if (/^OTT\d+/i.test(r.code) || /^PROTEZ\d+/i.test(r.code)) {
    return { decision: 'SKIP_PATIENT', reason: 'قطعة محجوزة باسم مريض — قرار المدير' };
  }
  if (!Number.isFinite(r.qty)) return { decision: 'POSTPONED', reason: 'كمية غير مقروءة' };
  if (!Number.isInteger(r.qty)) return { decision: 'POSTPONED', reason: 'كمية بكسور' };
  if (!r.unit || r.unit === '1') return { decision: 'POSTPONED', reason: 'بلا وحدة' };
  if (!r.name && !r.code) return { decision: 'POSTPONED', reason: 'بلا اسم ولا رمز' };
  return { decision: 'IMPORT', reason: '' };
}

// الرمزُ النصّيُّ رمزُ قطعة (partCode)؛ أما الرقمُ الصغير (75، 721…) فترقيمٌ داخليٌّ
// للضبانات لا رمزُ قطعة — يبقى في ملاحظات الحركة ولا يُحجَز به partCode الفريد.
const partCodeOf = (r) => (typeof r.codeRaw === 'number' ? null : (r.code || null));

// ── الواجهة ────────────────────────────────────────────────────────────────

let TOKEN = null;
async function api(method, pathname, body) {
  const res = await fetch(`${BASE}/api/v1${pathname}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* ليس JSON */ }
  if (!res.ok) {
    const msg = json?.message || json?.error?.message || text.slice(0, 300) || res.statusText;
    throw new Error(`${method} ${pathname} → ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
  }
  return json?.data !== undefined ? json.data : json;
}
const asList = (d) => (Array.isArray(d) ? d : Array.isArray(d?.items) ? d.items : []);

function ask(q) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.question(q, (a) => { rl.close(); resolve(a.trim()); });
  });
}
// readline يُصدِّر ما يُكتَب، فكلمةُ المرور تُقرأ خاماً بلا صدى
function askHidden(q) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) return reject(new Error('الإدخال المخفي يحتاج طرفية — استعملي VITAXIR_TOKEN'));
    process.stdout.write(q);
    let buf = '';
    const onData = (ch) => {
      const s = ch.toString('utf8');
      if (s === '\r' || s === '\n' || s === '\u0004') {
        process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.removeListener('data', onData);
        process.stdout.write('\n'); resolve(buf);
      } else if (s === '\u0003') { process.stdin.setRawMode(false); process.stdout.write('\n'); process.exit(1); }
      else if (s === '\u007f' || s === '\b') buf = buf.slice(0, -1);
      else buf += s;
    };
    process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.on('data', onData);
  });
}
async function login() {
  if (process.env.VITAXIR_TOKEN) { TOKEN = process.env.VITAXIR_TOKEN; return '(توكن من البيئة)'; }
  const username = await ask('اسم المستخدم: ');
  const password = await askHidden('كلمة المرور (لن تظهر): ');
  const data = await api('POST', '/auth/login', { username, password });
  TOKEN = data.accessToken;
  if (!TOKEN) throw new Error('الدخول نجح لكن ما رجع توكن');
  return data.user?.fullName || username;
}

// ── الخطة ──────────────────────────────────────────────────────────────────

async function buildPlan(rows) {
  const [units, warehouses, items, currencies] = await Promise.all([
    api('GET', '/warehouse/units').then(asList),
    api('GET', '/warehouse/warehouses').then(asList),
    api('GET', '/warehouse/items').then(asList),
    api('GET', '/warehouse/currencies').then(asList),
  ]);
  const base = currencies.find((c) => c.isBaseCurrency);
  const warehouse = warehouses.find((w) => key(w.name) === key(WAREHOUSE_NAME)) || null;
  const balances = warehouse
    ? asList(await api('GET', `/warehouse/stock/balances?warehouseId=${encodeURIComponent(warehouse.id)}`))
    : [];
  const balanceByItem = new Map(balances.map((b) => [b.itemId, Number(b.onHandQty)]));

  const unitsByName = new Map(units.map((u) => [key(u.name), u]));
  const byPart = new Map();
  const byName = new Map();
  for (const it of items) {
    if (it.partCode) byPart.set(key(it.partCode), it);
    for (const n of [it.name, it.nameAr]) if (n) byName.set(key(n), it);
  }

  const out = [];
  for (const r of rows) {
    const c = classify(r);
    const row = { ...r, ...c, partCode: null, importQty: 0, match: null, action: '' };
    if (c.decision === 'IMPORT') {
      row.partCode = partCodeOf(r);
      row.importQty = r.qty > 0 ? r.qty : 0;
      row.negativeToZero = r.qty < 0;
      const m = (row.partCode && byPart.get(key(row.partCode))) || byName.get(key(r.name)) || null;
      row.match = m;
      const already = m ? balanceByItem.get(m.id) : undefined;
      if (already !== undefined && already > 0) row.action = 'ALREADY_IN_WAREHOUSE';
      else if (m) row.action = row.importQty > 0 ? 'EXISTING_ITEM_ADD_QTY' : 'EXISTING_ITEM_NO_QTY';
      else row.action = row.importQty > 0 ? 'NEW_ITEM_ADD_QTY' : 'NEW_ITEM_NO_QTY';
    }
    out.push(row);
  }
  const neededUnits = [...new Set(out.filter((r) => r.decision === 'IMPORT').map((r) => r.unit))]
    .filter((u) => !unitsByName.has(key(u)));
  return { out, base, warehouse, unitsByName, neededUnits, itemsCount: items.length };
}

// ── التقرير ────────────────────────────────────────────────────────────────

const ACTION_AR = {
  NEW_ITEM_ADD_QTY: 'صنف جديد + كمية',
  NEW_ITEM_NO_QTY: 'صنف جديد بلا كمية',
  EXISTING_ITEM_ADD_QTY: 'صنف موجود + كمية بالمستودع الجديد',
  EXISTING_ITEM_NO_QTY: 'صنف موجود — لا شيء يُضاف',
  ALREADY_IN_WAREHOUSE: 'أُدخل سابقاً — يُتخطّى',
};
const DECISION_AR = { IMPORT: 'يُدخَل', SKIP_ASSET: 'لا يُدخَل', SKIP_PATIENT: 'لا يُدخَل', POSTPONED: 'مؤجَّل' };

function writeCsv(plan) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['سطر الإكسل', 'القرار', 'السبب/الإجراء', 'الاسم', 'الرمز', 'الوحدة', 'الكمية بالملف', 'الكمية المُدخلة', 'السعر $', 'صنف موجود مطابق'].map(esc).join(',')];
  for (const r of plan.out) {
    lines.push([
      r.excelRow, DECISION_AR[r.decision],
      r.decision === 'IMPORT' ? (ACTION_AR[r.action] + (r.negativeToZero ? ' (سالب ← صفر)' : '')) : r.reason,
      r.name, typeof r.codeRaw === 'number' ? String(r.codeRaw) : r.code, r.unit, r.qty,
      r.decision === 'IMPORT' ? r.importQty : '', r.price || '',
      r.match ? (r.match.partCode || r.match.name || r.match.nameAr || r.match.sku) : '',
    ].map(esc).join(','));
  }
  const file = path.join(path.dirname(FILE), `تقرير_استيراد_الجرد_${APPLY ? 'تنفيذ' : 'تجربة'}.csv`);
  fs.writeFileSync(file, '\ufeff' + lines.join('\r\n'), 'utf8');
  return file;
}

function printPlan(plan) {
  const { out, base, warehouse, neededUnits, itemsCount } = plan;
  const count = (f) => out.filter(f).length;
  const imp = out.filter((r) => r.decision === 'IMPORT');
  console.log('\n════════ النظام الآن ════════');
  console.log(`  عملة الأساس: ${base ? base.code : '(غير محدَّدة)'}`);
  console.log(`  المستودع «${WAREHOUSE_NAME}»: ${warehouse ? 'موجود' : 'سيُنشأ'}`);
  console.log(`  الأصناف المسجَّلة: ${itemsCount}`);
  console.log(`  وحدات ستُنشأ: ${neededUnits.join(' · ') || '—'}`);
  console.log('\n════════ تصنيف أسطر الملف ════════');
  console.log(`  يُدخَل                    : ${imp.length}`);
  console.log(`  لا يُدخَل — عِدد وأثاث    : ${count((r) => r.decision === 'SKIP_ASSET')}`);
  console.log(`  لا يُدخَل — باسم مرضى     : ${count((r) => r.decision === 'SKIP_PATIENT')}`);
  console.log(`  مؤجَّل                    : ${count((r) => r.decision === 'POSTPONED')}`);
  for (const r of out.filter((x) => x.decision === 'POSTPONED')) {
    console.log(`      سطر ${String(r.excelRow).padStart(3)}: ${r.reason} — ${r.name || r.codeRaw}`);
  }
  console.log('\n════════ ما سيحدث للأسطر المُدخلة ════════');
  for (const [a, label] of Object.entries(ACTION_AR)) console.log(`  ${String(count((r) => r.action === a)).padStart(4)}  ${label}`);
  const withQty = imp.filter((r) => r.importQty > 0 && r.action !== 'ALREADY_IN_WAREHOUSE');
  console.log(`\n  مجموع الكميات المُدخلة: ${withQty.reduce((s, r) => s + r.importQty, 0)} قطعة في ${withQty.length} حركة`);
  console.log(`  منها بسعر تكلفة: ${withQty.filter((r) => r.price > 0).length} · بلا سعر: ${withQty.filter((r) => !(r.price > 0)).length}`);
  console.log(`  أسطر سالبة صارت صفراً: ${count((r) => r.negativeToZero)}`);
  console.log(`  أصناف بلا كمية: سعرُها لا يُحفَظ (التكلفة تُسجَّل على الرصيد، ولا رصيد لها)`);
}

// ── التنفيذ ────────────────────────────────────────────────────────────────

async function apply(plan) {
  const { out, unitsByName, neededUnits } = plan;
  if (!plan.base || plan.base.code !== EXPECTED_BASE_CURRENCY) {
    throw new Error(`عملة الأساس ليست ${EXPECTED_BASE_CURRENCY} (هي ${plan.base?.code ?? 'غير محدَّدة'}) — الأسعار بالدولار فلن يُنفَّذ شيء`);
  }
  let warehouse = plan.warehouse;
  console.log('\n════════ التنفيذ ════════\n');
  if (!warehouse) {
    warehouse = await api('POST', '/warehouse/warehouses', { name: WAREHOUSE_NAME, type: 'OTHER' });
    console.log(`  ✓ مستودع: ${warehouse.name} (${warehouse.code})`);
  }
  for (const u of neededUnits) {
    const created = await api('POST', '/warehouse/units', { name: u });
    unitsByName.set(key(u), created);
    console.log(`  ✓ وحدة: ${u}`);
  }
  const done = { items: 0, movements: 0 };
  for (const r of out.filter((x) => x.decision === 'IMPORT' && x.action !== 'ALREADY_IN_WAREHOUSE')) {
    let item = r.match;
    if (!item) {
      const unit = unitsByName.get(key(r.unit));
      if (!unit) throw new Error(`سطر ${r.excelRow}: ما لقيت الوحدة «${r.unit}»`);
      const body = { unitId: unit.id, ...(r.partCode ? { partCode: r.partCode } : {}) };
      if (hasArabic(r.name)) body.nameAr = r.name; else body.name = r.name;
      item = await api('POST', '/warehouse/items', body);
      done.items++;
    }
    if (r.importQty > 0) {
      const codeNote = typeof r.codeRaw === 'number' ? `، الرمز ${r.codeRaw}` : '';
      await api('POST', '/warehouse/stock/adjust', {
        warehouseId: warehouse.id,
        itemId: item.id,
        direction: 'IN',
        quantity: r.importQty,
        ...(r.price > 0 ? { unitCost: r.price } : {}),
        notes: `رصيد افتتاحي — جرد فيتاكسير، سطر ${r.excelRow}${codeNote}`,
      });
      done.movements++;
      // أولُ حركةٍ بسعر: يُتأكَّد أن الخادمَ حفظ التكلفة. خادمٌ لم يُحدَّث يرمي الحقلَ
      // بصمت (whitelist) فتدخل الكمياتُ كلُّها بلا سعر — فيُوقَف هنا عند أول صنف.
      if (r.price > 0 && !apply.costVerified) {
        const bal = asList(await api('GET', `/warehouse/stock/balances?warehouseId=${encodeURIComponent(warehouse.id)}&itemId=${encodeURIComponent(item.id)}`))[0];
        if (!bal || bal.lastUnitCost === null || bal.lastUnitCost === undefined || Math.abs(Number(bal.lastUnitCost) - r.price) > 0.0001) {
          throw new Error(`سطر ${r.excelRow}: الخادم ما حفظ سعر التكلفة (lastUnitCost=${bal?.lastUnitCost}) — خدمة المستودع غير محدَّثة. توقّف بعد صنفٍ واحد`);
        }
        apply.costVerified = true;
        console.log('  ✓ تأكّدنا أن الخادم يحفظ سعر التكلفة');
      }
    }
    console.log(`  ✓ ${String(r.excelRow).padStart(3)} ${r.name} — ${r.importQty}${r.price > 0 ? ` @ ${r.price}$` : ''}`);
  }
  console.log('\n════════ الحصيلة ════════');
  console.log(`  أصناف جديدة: ${done.items} · حركات إدخال: ${done.movements}`);
}

(async () => {
  if (!FILE || !WAREHOUSE_NAME) {
    console.error('الاستعمال: node scripts/import-vitaxir-inventory.cjs "<الملف>" --warehouse "<اسم المستودع>" [--apply]');
    process.exit(1);
  }
  const rows = await readRows(FILE);
  console.log(`قُرئ من الملف: ${rows.length} سطراً`);
  const who = await login();
  console.log(`الدخول: ${who}`);
  const plan = await buildPlan(rows);
  printPlan(plan);
  if (!APPLY) {
    console.log(`\n  التقرير الكامل سطراً بسطر: ${writeCsv(plan)}`);
    console.log('\n⚪ جولة جافّة — لم يُنشَأ شيء.');
    console.log('   للتنفيذ، أعيدي الأمر نفسه وأضيفي في آخره:  --apply\n');
    return;
  }
  await apply(plan);
  console.log(`\n  التقرير: ${writeCsv(plan)}`);
  console.log('\n✅ تمّ.\n');
})().catch((e) => {
  console.error('\n❌ توقّف: ' + e.message);
  console.error('   ما سبق هذا السطر نُفِّذ فعلاً؛ وإعادةُ التشغيل تتخطّى ما أُدخل.\n');
  process.exit(1);
});

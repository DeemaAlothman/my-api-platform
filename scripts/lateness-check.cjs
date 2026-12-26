#!/usr/bin/env node
/*
 * فحصٌ للقراءة فقط: هل تطابق حاسبةُ التأخير اليومية الجديدة كشوفَ الرواتب المحفوظة؟
 * يُنادي GET /payroll/lateness-check ولا يكتب شيئاً.
 *
 *   node scripts/lateness-check.cjs 2026 12
 */
const readline = require('readline');
const BASE = process.env.VITAXIR_BASE || 'https://system.vitaxirpro.com';
const [year, month] = [process.argv[2], process.argv[3]];

function ask(q) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.question(q, (a) => { rl.close(); resolve(a.trim()); });
  });
}
// readline يُصدِّر ما يُكتَب، فكلمةُ المرور تُقرأ خاماً بلا صدى
function askHidden(q) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) return reject(new Error('الإدخال المخفي يحتاج طرفية'));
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
async function call(method, path, token, body) {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* ليس JSON */ }
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${json?.message ?? text.slice(0, 200)}`);
  return json?.data !== undefined ? json.data : json;
}

(async () => {
  if (!year || !month) { console.error('الاستعمال: node scripts/lateness-check.cjs 2026 12'); process.exit(1); }
  const username = await ask('اسم المستخدم: ');
  const password = await askHidden('كلمة المرور (لن تظهر): ');
  const login = await call('POST', '/auth/login', null, { username, password });
  const r = await call('GET', `/payroll/lateness-check?year=${year}&month=${month}`, login.accessToken);
  console.log(`\nالشهر: ${r.month}/${r.year}`);
  console.log(`  كشوف الشهر        : ${r.employees}`);
  console.log(`  فُحص (رصيد مشترك) : ${r.checked}`);
  console.log(`  مطابق للكشف       : ${r.matched}`);
  console.log(`  غير مطابق         : ${r.mismatched.length}`);
  for (const m of r.mismatched) {
    console.log(`     ${m.employeeId}  الكشف=${m.payrollOverLimitMinutes}  الحاسبة=${m.calculatorOverLimitMinutes}  وُلِّد=${m.generatedAt}`);
  }
  console.log(`  توزيع يومي غير متّسق: ${r.perDayInconsistent.length}`);
  console.log('\n⚪ قراءة فقط — لم يتغيّر شيء.\n');
})().catch((e) => { console.error('\n❌ ' + e.message + '\n'); process.exit(1); });

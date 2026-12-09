/* Runs apps-script/Code.gs in Node against an in-memory spreadsheet and checks
 * what the web app answers: the migration to the Setkani sheet, the rules for
 * sending a question, and every organiser action.
 *
 *     node tools/test-apps-script.js
 */
const vm = require('vm'), fs = require('fs'), path = require('path'), assert = require('assert');
function makeSheet(rows) {
  return {
    rows,
    getDataRange() { const self = this; return { getValues: () => self.rows.map(r => r.slice()) }; },
    appendRow(r) { this.rows.push(Array.from(r).map(v => typeof v === 'string' && v[0] === "'" ? v.slice(1) : v)); },
    getRange(r, c, nr, nc) { const self = this; return {
      setValue(v) { self.rows[r - 1][c - 1] = typeof v === 'string' && v[0] === "'" ? v.slice(1) : v; },
      setValues(vs) { vs.forEach((row, i) => row.forEach((v, j) => { self.rows[r - 1 + i][c - 1 + j] = typeof v === 'string' && v[0] === "'" ? v.slice(1) : v; })); } }; },
    deleteRow(n) { this.rows.splice(n - 1, 1); },
    setFrozenRows() {}
  };
}
function setup(config, questions) {
  const sheets = { Config: makeSheet(config), Otazky: makeSheet([['ts', 'setkani', 'jmeno', 'typ', 'otazka']].concat(questions)) };
  const book = {
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = makeSheet([])),
    getSpreadsheetTimeZone: () => 'UTC'
  };
  const fmt = (d, z, f) => { const iso = d.toISOString(); return f === 'HH:mm' ? iso.slice(11, 16) : f === 'yyyy-MM-dd' ? iso.slice(0, 10) : iso.slice(0, 10) + ' ' + iso.slice(11, 16); };
  const ctx = {
    console, sheets, Date,
    SpreadsheetApp: { getActiveSpreadsheet: () => book },
    Utilities: { formatDate: fmt, sleep() {},
      parseDate: s => { const m = /(\d+)-(\d+)-(\d+) (\d+):(\d+):(\d+)/.exec(s); return new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6])); } },
    LockService: { getScriptLock: () => ({ waitLock() { ctx.locks = (ctx.locks || 0) + 1; }, releaseLock() {} }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ setMimeType: () => JSON.parse(t) }) }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8'), ctx);
  ctx.get = () => ctx.doGet();
  ctx.post = b => ctx.doPost({ postData: { contents: JSON.stringify(b) } });
  return ctx;
}
const future = '2099-01-01 20:00';
// migration
let c = setup([['setkani', '2026-12-09'], ['tema', 'Vánoce'], ['uzaverka', future], ['stav', 'otevřeno'], ['heslo', 'pw']],
  [[new Date(), '2026-11-20', 'A', 'téma', 'Old q'], [new Date(), '2026-12-09', 'B', 'speed-dating', 'New q']]);
let d = c.get();
assert(d.ok, JSON.stringify(d));
assert.deepStrictEqual(d.meetings.map(m => [m.id, m.title, m.open, m.questions.length]), [['2026-12-09', 'Vánoce', true, 1], ['2026-11-20', '', false, 1]]);
assert.strictEqual(d.config.meeting, '2026-12-09'); assert.strictEqual(d.archive.length, 1);
assert.strictEqual(c.sheets.Setkani.rows.length, 3); console.log('PASS migration');
// second GET does not duplicate
c.get(); assert.strictEqual(c.sheets.Setkani.rows.length, 3); console.log('PASS idempotent');
// submit to open and closed
d = c.post({ meeting: '2026-12-09', name: 'C', type: 'téma', text: 'Hello' }); assert(d.ok); assert.strictEqual(d.meetings[0].questions.length, 2);
d = c.post({ meeting: '2026-11-20', name: 'C', type: 'téma', text: 'x' }); assert.strictEqual(d.error, 'closed');
d = c.post({ meeting: 'nope', name: 'C', type: 'téma', text: 'x' }); assert.strictEqual(d.error, 'meeting_changed'); console.log('PASS submit rules');
// several questions under one name
d = c.post({ meeting: '2026-12-09', name: 'Dana', questions: [
  { type: 'speed-dating', text: 'S1' }, { type: 'speed-dating', text: 'S2' }, { type: 'téma', text: 'T1' }, { type: 'návrh na debatu', text: 'D1' }] });
assert(d.ok, JSON.stringify(d)); assert.strictEqual(d.added, 4);
assert.deepStrictEqual(d.meetings[0].questions.filter(q => q.name === 'Dana').map(q => q.type + ':' + q.text),
  ['speed-dating:S1', 'speed-dating:S2', 'téma:T1', 'návrh na debatu:D1']);
const rowsBefore = c.sheets.Otazky.rows.length;
d = c.post({ meeting: '2026-12-09', name: 'Dana', questions: [{ type: 'téma', text: 'ok' }, { type: 'téma', text: '' }] });
assert.strictEqual(d.error, 'invalid_question'); assert.strictEqual(c.sheets.Otazky.rows.length, rowsBefore);
d = c.post({ meeting: '2026-12-09', name: 'Dana', questions: [{ type: 'bad', text: 'x' }] }); assert.strictEqual(d.error, 'invalid_type');
d = c.post({ meeting: '2026-12-09', name: 'Dana', questions: Array.from({ length: 21 }, () => ({ type: 'téma', text: 'x' })) });
assert.strictEqual(d.error, 'invalid_question'); assert.strictEqual(c.sheets.Otazky.rows.length, rowsBefore);
console.log('PASS batch: all or nothing, limit 20');
// admin
d = c.post({ action: 'saveMeeting', password: 'bad', original: '', meeting: '2027-01-15', title: 'Nouvel an', deadline: '', open: true }); assert.strictEqual(d.error, 'wrong_password');
d = c.post({ action: 'saveMeeting', password: 'pw', original: '', meeting: '2027-01-15', title: 'Nouvel an', deadline: '', open: true });
assert(d.ok); assert.strictEqual(d.meetings[0].id, '2027-01-15'); assert.strictEqual(d.meetings.filter(m => m.open).length, 2); console.log('PASS create tile');
d = c.post({ action: 'saveMeeting', password: 'pw', original: '', meeting: '2027-01-15', title: 'dup', open: true }); assert.strictEqual(d.error, 'meeting_exists');
d = c.post({ action: 'saveMeeting', password: 'pw', original: '2026-12-09', meeting: '2026-12-10', title: 'Vánoce 2026', deadline: '2026-12-04T00:00', open: true });
assert(d.ok, JSON.stringify(d)); const moved = d.meetings.find(m => m.id === '2026-12-10');
assert.strictEqual(moved.questions.length, 6); assert.strictEqual(moved.title, 'Vánoce 2026'); assert.strictEqual(moved.closedReason, 'deadline');
assert.strictEqual(moved.deadline, '2026-12-04T00:00:00.000Z'); console.log('PASS rename carries questions, midnight deadline kept');
d = c.post({ action: 'deleteMeeting', password: 'pw', meeting: '2026-12-10' }); assert.strictEqual(d.error, 'meeting_not_empty');
d = c.post({ action: 'deleteMeeting', password: 'pw', meeting: '2027-01-15' }); assert(d.ok); assert(!d.meetings.find(m => m.id === '2027-01-15')); console.log('PASS delete tile');
const q = d.meetings.find(m => m.id === '2026-12-10').questions[0];
d = c.post({ action: 'delete', password: 'pw', row: q.row, meeting: '2026-12-10', text: q.text }); assert(d.ok); console.log('PASS delete question');
assert(!JSON.stringify(d).includes('"pw"')); console.log('PASS password never returned');
// fresh sheet with date-cell config & no questions
c = setup([['setkani', new Date(Date.UTC(2026, 11, 9))], ['uzaverka', new Date(Date.UTC(2026, 11, 8))], ['stav', 'ano']], []);
d = c.get(); assert.strictEqual(d.meetings[0].id, '2026-12-09'); assert.strictEqual(c.sheets.Setkani.rows[1][2], '2026-12-08');
assert.strictEqual(d.meetings[0].deadline, '2026-12-08T23:59:59.000Z'); console.log('PASS date-cell migration keeps end of day');
c = setup([['heslo', 'pw']], []); d = c.get(); assert(d.ok); assert.strictEqual(d.meetings.length, 0); assert.strictEqual(d.config.closedReason, 'no-meeting'); console.log('PASS empty sheet');

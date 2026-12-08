/* =====================================================================
   DocScan: quotations (ใบเสนอราคาค่าขนส่ง)
   Rate cards by route, fuel price bands, vehicle types, revisions.
   Saved on this device (localStorage 'docscan.quote'); backup / restore as a .json file.
   PDF, pictures and printing draw the paper onto a canvas and reuse DocScan's own PDF writer and print path,
   so the result is the same on a PC and on a phone, online or not.
   Loaded before DocScan's main script; uses its helpers (toast, showBusy, buildPdf, offerShare...) only when called.
   ===================================================================== */
'use strict';
window.Quote = (() => {
  const KEY = 'docscan.quote';
  const DPI_PDF = 250, DPI_IMG = 200;
  const PAGE = { portrait: [794, 1123], landscape: [1123, 794] };   // A4 in CSS px (96 per inch)
  const PAD = 48;                                                   // paper margin at the top and bottom, CSS px

  const q = (s, r = document) => r.querySelector(s);
  const qa = (s, r = document) => [...r.querySelectorAll(s)];
  const fmtMoney = (n) => (n == null || isNaN(n) ? '' : Number(n).toLocaleString('en-US'));
  const fmt2 = (n) => (n === '' || n == null || isNaN(n) ? '' : Number(n).toFixed(2));
  const r2 = (n) => Math.round(n * 100) / 100;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const pad = (n) => String(n).padStart(2, '0');
  const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const todayISO = () => isoOf(new Date());
  const thisYear = () => new Date().getFullYear();
  const dmy = (iso) => { if (!iso) return ''; const [y, m, d] = iso.split('-'); return `${+d}/${+m}/${y}`; };
  const TH_MONTH = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
  const monthBounds = (iso) => { const [y, m] = (iso || todayISO()).split('-').map(Number); return [`${y}-${pad(m)}-01`, isoOf(new Date(y, m, 0))]; };
  const routeKey = (r) => (r.from + '|' + r.to).replace(/\s+/g, '').toLowerCase();
  const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const C = (base, step = 0) => ({ base, step, ovr: {} });
  const R = (from, to, trips, ...cells) => ({ from, to, trips, cells, x: {} });
  const N = (text, on = true) => ({ on, text });
  const say = (msg, ms) => (typeof toast === 'function' ? toast(msg, ms) : console.log(msg));

  /* ------------------------------ data ------------------------------ */
  const blank = () => ({ v: 1, company: { nameTh: '', nameEn: '', sign: '', lines: [], logo: '' }, customers: [], cur: -1, docs: [] });
  function normalize(s) {
    const b = blank();
    if (!s || typeof s !== 'object') return b;
    s.company = Object.assign(b.company, s.company || {});
    if (!Array.isArray(s.company.lines)) s.company.lines = [];
    s.customers = Array.isArray(s.customers) ? s.customers : [];
    s.customers.forEach((c) => { c.lastSeq = c.lastSeq || {}; c.fuelRef = c.fuelRef || ''; c.prefix = c.prefix || ''; c.name = c.name || ''; });
    s.docs = (Array.isArray(s.docs) ? s.docs : []).filter((d) => d && s.customers.some((c) => c.id === d.customerId));
    s.docs.forEach((d) => {
      d.cols = d.cols || []; d.notes = d.notes || []; d.vehicles = d.vehicles && d.vehicles.length ? d.vehicles : [''];
      d.orient = d.orient === 'landscape' ? 'landscape' : 'portrait';
      d.fuel = Object.assign({ mode: 'bands', openFirst: true, firstLo: 30, bands: [35, 38, 41, 44], cap: 40 }, d.fuel || {});
      d.rows = d.rows || [];
      for (const r of [...d.rows, ...(d.prev || [])]) {
        r.x = r.x || {}; r.cells = r.cells || [];
        r.cells.forEach((c) => { c.ovr = c.ovr || {}; });
        while (r.cells.length < d.vehicles.length) r.cells.push(C(0, 0));
      }
    });
    if (!(s.cur >= 0 && s.cur < s.docs.length)) s.cur = s.docs.length ? s.docs.length - 1 : -1;
    s.v = 1;
    return s;
  }
  let S;
  try { S = normalize(JSON.parse(localStorage.getItem(KEY))); } catch (e) { S = blank(); }
  let saveWarned = false;
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(S)); saveWarned = false; }
    catch (e) {
      if (!saveWarned) { saveWarned = true; say('บันทึกข้อมูลในเครื่องไม่ได้ (พื้นที่เต็ม หรือโหมดส่วนตัว) · กด ⋯ แล้วเลือกสำรองข้อมูลเก็บไว้', 6000); }
    }
  }
  const D = () => S.docs[S.cur] || null;
  const custOf = (d) => S.customers.find((c) => c.id === d.customerId) || { name: '', prefix: '', fuelRef: '', lastSeq: {} };
  const cust = () => custOf(D());

  /* ------------------------------ pricing model ------------------------------ */
  const hasBands = (d) => d.fuel.mode === 'bands';
  const nBands = (d) => (hasBands(d) ? d.fuel.bands.length : 1);
  const autoPrice = (c, i) => (+c.base || 0) + (+c.step || 0) * i;
  const price = (c, i, d) => (!hasBands(d) ? +c.base || 0 : c.ovr[i] != null ? c.ovr[i] : autoPrice(c, i));
  const lowOf = (d, i) => (i === 0 ? (d.fuel.openFirst ? null : +d.fuel.firstLo) : r2(d.fuel.bands[i - 1] + 0.01));
  function bandLabel(d, i) { const lo = lowOf(d, i), hi = d.fuel.bands[i]; return lo == null ? `< ${fmt2(hi)}` : `${fmt2(lo)} - ${fmt2(hi)}`; }
  function bandProblems(d) {
    const b = d.fuel.bands;
    if (!d.fuel.openFirst && !(b[0] > d.fuel.firstLo)) return `ขอบบนของช่วงแรก (${fmt2(b[0])}) ต้องมากกว่าขอบล่าง (${fmt2(d.fuel.firstLo)})`;
    for (let i = 1; i < b.length; i++) if (!(b[i] > b[i - 1])) return `ช่วงที่ ${i + 1} (${fmt2(b[i])}) ต้องมากกว่าช่วงก่อนหน้า (${fmt2(b[i - 1])})`;
    return '';
  }
  // which band a fuel price falls in: index, or 'low' / 'high' when it is outside what was quoted
  function fuelStatus(d, p) {
    if (p === '' || p == null || isNaN(p)) return null;
    p = +p;
    if (d.fuel.mode === 'cap') return p <= d.fuel.cap ? 0 : 'high';
    if (d.fuel.mode !== 'bands') return null;
    const b = d.fuel.bands;
    if (!d.fuel.openFirst && p < d.fuel.firstLo) return 'low';
    for (let i = 0; i < b.length; i++) if (p <= b[i] + 0.004) return i;
    return 'high';
  }
  function rowStatus(r, d) {
    if (!d.prev) return '';
    const p = d.prev.find((x) => routeKey(x) === routeKey(r));
    if (!p) return 'new';
    for (let v = 0; v < d.vehicles.length; v++) for (let i = 0; i < nBands(d); i++) {
      if (!p.cells[v] || !r.cells[v] || price(p.cells[v], i, d) !== price(r.cells[v], i, d)) return 'chg';
    }
    return '';
  }
  function spanText(d) { const b = d.fuel.bands, lo = lowOf(d, 0); return lo == null ? `ไม่เกิน ${fmt2(b[b.length - 1])}` : `${fmt2(lo)} - ${fmt2(b[b.length - 1])}`; }
  function autoNote(d, kind) {
    if (kind === 'ref') return custOf(d).fuelRef;
    if (d.fuel.mode === 'cap') return `ใบเสนอราคานี้สำหรับราคาน้ำมันไม่เกิน ${fmt2(d.fuel.cap)} บาทต่อลิตร หากเกินกว่านี้ถือว่าอยู่นอกเหนือราคาที่ตกลงกันไว้`;
    if (d.fuel.mode === 'bands') return `ค่าขนส่งเป็นไปตามช่วงราคาน้ำมันในตาราง (${spanText(d)} บาท/ลิตร) หากราคาน้ำมันอยู่นอกช่วงนี้ ถือว่าอยู่นอกเหนือราคาที่ตกลงกันไว้`;
    return '';
  }
  const noteText = (d, n) => (n.auto ? autoNote(d, n.auto) : n.text);
  const seq3 = (d) => String(d.seq).padStart(3, '0');
  const docNo = (d) => `${custOf(d).prefix} ${d.year}/${seq3(d)}`.trim();
  const colsAt = (d, pos) => d.cols.filter((c) => c.pos === pos);
  const isAddr = (c) => /ที่อยู่|address/i.test(c.name);
  const routeText = (d, r) => [r.from, r.to].filter(Boolean).join('  -  ');
  const fuelDayISO = (d) => (d.effOn && d.effFrom ? d.effFrom : monthBounds(d.date)[0]);
  const fileBase = (d) => `ใบเสนอราคา ${custOf(d).prefix} ${d.year}-${seq3(d)}${d.rev ? ' Rev' + d.rev : ''}`.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim();
  const docOrder = (a, b) => b.year - a.year || b.seq - a.seq || b.rev - a.rev;
  const latestOf = (cid) => S.docs.filter((x) => x.customerId === cid).sort(docOrder)[0] || null;

  function blankDoc() {
    return {
      customerId: '', year: thisYear(), seq: 1, rev: 0, date: todayISO(), attn: '', cc: '', job: '', showJob: false, showNew: false,
      effOn: false, effFrom: '', effTo: '', routeMode: 'split', showTrips: false, orient: 'portrait',
      vehicles: [''], fuel: { mode: 'bands', openFirst: true, firstLo: 30, bands: [35, 38, 41, 44], cap: 40 },
      fuelNow: '', fuelLine: false, cols: [], rows: [R('', '', '', C(0, 200))], prev: null,
      notes: [{ on: true, auto: 'ref' }, { on: true, auto: 'range' }, N('ราคานี้ยังไม่รวมภาษีมูลค่าเพิ่ม 7%', false)],
    };
  }
  // a new quotation number for a customer: the layout of their latest quotation, the next number of this year
  function newDocFor(c, copyRows) {
    const year = thisYear(), seq = (+c.lastSeq[year] || 0) + 1;
    const tpl = latestOf(c.id) || D();
    const d = tpl ? clone(tpl) : blankDoc();
    c.lastSeq[year] = seq;
    Object.assign(d, { customerId: c.id, year, seq, rev: 0, date: todayISO(), prev: null, fuelNow: '', showNew: false });
    if (!copyRows || !tpl) d.rows = [R('', '', d.rows && d.rows[0] ? d.rows[0].trips : '', ...d.vehicles.map((_, v) => C(0, tpl && tpl.rows[0] && tpl.rows[0].cells[v] ? tpl.rows[0].cells[v].step : 200)))];
    if (!latestOf(c.id)) { d.attn = ''; d.cc = ''; d.job = ''; d.showJob = false; }
    if (d.effOn) [d.effFrom, d.effTo] = monthBounds(d.date);
    S.docs.push(d); S.cur = S.docs.length - 1;
  }

  /* ------------------------------ view skeleton ------------------------------ */
  let root = null, built = false;
  const $id = (id) => root.querySelector('#' + id);
  const SKELETON = `
<div class="q-bar">
  <select id="qDocPick" title="เลือกใบเสนอราคา" aria-label="เลือกใบเสนอราคา"></select>
  <span class="sp"></span>
  <button id="qNew">＋ ใบใหม่</button>
  <button id="qRev" title="ออกฉบับแก้ไข (REVISED) จากใบนี้: เลขที่เดิม Rev +1">↻ ฉบับแก้ไข</button>
  <button id="qMore" title="เพิ่มเติม">⋯ เพิ่มเติม</button>
  <div class="view-seg" id="qViewSeg"><button data-qv="edit">✎ แก้ไข</button><button data-qv="paper">📄 ดูกระดาษ</button></div>
</div>
<div class="q-empty" id="qEmpty" hidden>
  <h2>ใบเสนอราคาค่าขนส่ง</h2>
  <p>ตารางราคาตามเส้นทาง ช่วงราคาน้ำมัน ประเภทรถ และฉบับแก้ไข (REVISED)<br>เลขที่รันแยกตามลูกค้า บันทึกเป็น PDF รูปภาพ หรือสั่งพิมพ์ได้เลย</p>
  <div class="q-steps">
    <button class="primary" id="qFirstCust">＋ เพิ่มลูกค้ารายแรก</button>
    <button id="qFirstImport">นำเข้าไฟล์สำรอง (.json)</button>
  </div>
  <p class="q-muted" style="margin-top:16px">ข้อมูลเก็บไว้ในเครื่องนี้เท่านั้น ควรกด ⋯ → สำรองข้อมูล เก็บไว้เป็นระยะ</p>
</div>
<div class="q-main" id="qMain" hidden>
  <section class="q-editor">
    <details class="q-card" id="qCoCard">
      <summary><span>ข้อมูลบริษัท (ผู้เสนอราคา) <small id="qCoSum"></small></span></summary>
      <div class="q-logo-row">
        <div class="q-logo-box" id="qLogoBox">ไม่มีโลโก้</div>
        <button id="qLogoPick">เลือกรูปโลโก้…</button>
        <button id="qLogoDel" class="ghost">ลบโลโก้</button>
        <input type="file" id="qLogoFile" accept="image/*" hidden>
      </div>
      <div class="q-grid">
        <label class="q-f">ชื่อบริษัท (ไทย)<input id="qCoTh"></label>
        <label class="q-f">ชื่อบริษัท (อังกฤษ)<input id="qCoEn"></label>
        <label class="q-f">ชื่อใต้ลายเซ็น Prepared By<input id="qCoSign"></label>
      </div>
      <div class="q-sub">บรรทัดรายละเอียด <span>· ที่อยู่สาขา โทร อีเมล เลขทะเบียน · เรียงตามลำดับที่จะพิมพ์</span></div>
      <div class="q-list" id="qCoLines"></div>
      <div class="q-inline" style="margin-top:8px"><button id="qCoAdd">＋ เพิ่มบรรทัด</button><span class="q-muted">ใช้กับทุกใบเสนอราคา</span></div>
    </details>

    <div class="q-card">
      <div class="q-inline q-between" style="margin-bottom:10px">
        <div class="q-docno" id="qDocNo"></div>
        <div class="q-inline"><button id="qRevDown" class="ghost" title="ลดเลข Revised">−</button><span id="qRevLabel" class="q-muted"></span><button id="qRevUp" class="ghost" title="เพิ่มเลข Revised">＋</button></div>
      </div>
      <div class="q-grid">
        <div class="q-f">ลูกค้า<div class="q-ro" id="qCustName"></div></div>
        <label class="q-f"><span>ลำดับเลขที่ · ปี <span id="qYearLbl"></span></span><input type="number" id="qSeq" min="1" step="1" inputmode="numeric"></label>
        <label class="q-f">วันที่ออก<input type="date" id="qDate"></label>
        <label class="q-f">ATTN<input id="qAttn"></label>
        <label class="q-f">CC<input id="qCc"></label>
        <label class="q-f">ประเภทงาน (ไม่บังคับ)<input id="qJob" list="qJobList" placeholder="เช่น RF, AC"></label>
      </div>
      <div class="q-inline" style="margin-top:8px">
        <button id="qCustEdit">แก้ข้อมูลลูกค้า…</button>
        <label class="q-check"><input type="checkbox" id="qShowJob"> แสดงประเภทงานในเอกสาร</label>
        <label class="q-check"><input type="checkbox" id="qShowNew"> ไฮไลต์เส้นทางใหม่ในเอกสาร</label>
      </div>
      <div class="q-sub">ระยะเวลามีผล (ไม่บังคับ)</div>
      <div class="q-inline">
        <label class="q-check"><input type="checkbox" id="qEffOn"> ระบุ Effective</label>
        <input type="date" id="qEffFrom" aria-label="มีผลตั้งแต่"><span class="q-muted">ถึง</span><input type="date" id="qEffTo" aria-label="มีผลถึง">
      </div>
      <datalist id="qJobList"><option value="RF">ตู้เย็น</option><option value="AC">แอร์</option><option value="WM">เครื่องซักผ้า</option><option value="TV">ทีวี</option><option value="PARTS">อะไหล่</option></datalist>
    </div>

    <div class="q-card">
      <h2>รูปแบบตาราง <small>เลือกแบบสำเร็จ หรือปรับทีละส่วนด้านล่าง</small></h2>
      <div class="q-seg" id="qPresets">
        <button data-preset="bands">ช่วงราคาน้ำมัน</button>
        <button data-preset="vehicles">ประเภทรถ (ไม่มีช่วง)</button>
        <button data-preset="both">ประเภทรถ × ช่วงน้ำมัน</button>
      </div>
      <div class="q-sub">ประเภทรถ / หัวคอลัมน์ราคา</div>
      <div class="q-chips" id="qVehicles"></div>
      <div class="q-inline" style="margin-top:6px"><button id="qVehAdd">＋ เพิ่มประเภทรถ</button><span class="q-muted">ถ้ามีประเภทเดียว เว้นชื่อว่างได้</span></div>
      <div class="q-sub">คอลัมน์ข้อความเพิ่มเติม <span>· เช่น โซน จังหวัด ที่อยู่ · กรอกข้อมูลในตารางเส้นทาง</span></div>
      <div class="q-list" id="qXcols"></div>
      <div class="q-inline" style="margin-top:6px">
        <span class="q-muted">＋ เพิ่ม:</span>
        <div class="q-seg" id="qXcolAdd">
          <button data-xadd="โซน / ภาค">โซน / ภาค</button>
          <button data-xadd="จังหวัด">จังหวัด</button>
          <button data-xadd="ที่อยู่">ที่อยู่</button>
          <button data-xadd="ระยะทาง (กม.)">ระยะทาง (กม.)</button>
          <button data-xadd="">ตั้งชื่อเอง…</button>
        </div>
      </div>
      <label class="q-check" style="margin-top:10px"><input type="checkbox" id="qShowTrips"> ช่องหมายเหตุท้ายแถว (เช่น เที่ยว/วัน)</label>
    </div>

    <div class="q-card">
      <h2>ราคาน้ำมัน</h2>
      <div class="q-seg" id="qFuelMode">
        <button data-fm="bands">แบ่งช่วงราคา</button>
        <button data-fm="cap">ราคาเดียว มีเพดานน้ำมัน</button>
        <button data-fm="none">ไม่ผูกกับน้ำมัน</button>
      </div>
      <div id="qBandsBox">
        <div class="q-sub">ช่วงราคาน้ำมัน <span>· กรอกขอบบน ขอบล่างของช่วงถัดไปเติมให้เอง (+0.01)</span></div>
        <label class="q-check" style="margin-bottom:6px"><input type="checkbox" id="qOpenFirst"> ช่วงแรกเป็น "น้อยกว่า" (ไม่มีขอบล่าง)</label>
        <div class="q-chips" id="qBands"></div>
        <div class="q-inline" style="margin-top:8px"><button id="qBandAdd">＋ เพิ่มช่วง</button><button id="qBandDel">− ลบช่วงสุดท้าย</button></div>
        <div id="qBandMsg"></div>
      </div>
      <div id="qCapBox" hidden>
        <div class="q-sub">เพดานราคาน้ำมัน</div>
        <div class="q-inline"><span>ใช้ได้เมื่อน้ำมันไม่เกิน</span><input type="number" step="0.01" id="qCap" style="width:110px" inputmode="decimal"><span>บาท/ลิตร</span></div>
      </div>
      <div id="qNowBox">
        <div class="q-sub">ราคาน้ำมันเดือนนี้</div>
        <div class="q-inline">
          <input type="number" step="0.01" id="qFuelNow" placeholder="เช่น 40.92" style="width:120px" inputmode="decimal" aria-label="ราคาน้ำมันเดือนนี้"><span>บาท/ลิตร</span>
          <label class="q-check"><input type="checkbox" id="qFuelLine"> พิมพ์บรรทัด "ราคาน้ำมัน ณ วันที่ 1…" ลงเอกสาร</label>
        </div>
        <div id="qFuelMsg"></div>
      </div>
    </div>

    <div class="q-card">
      <h2>เส้นทางและราคา <small id="qTblHint"></small></h2>
      <div class="q-inline" style="margin-bottom:10px">
        <span class="q-muted">หัวคอลัมน์เส้นทาง</span>
        <div class="q-seg" id="qRouteMode">
          <button data-rm="split">FROM | TO <small style="font-weight:400">(แยก 2 ช่อง)</small></button>
          <button data-rm="single">Routing <small style="font-weight:400">(ช่องเดียว)</small></button>
        </div>
      </div>
      <div class="q-tblwrap"><table class="q-ed" id="qEdTable"></table></div>
      <div class="q-inline" style="margin-top:8px"><button id="qRowAdd">＋ เพิ่มเส้นทาง</button></div>
      <div class="q-legend">
        <span><span class="q-tag new">ใหม่</span> ไม่มีในฉบับก่อน</span>
        <span><span class="q-tag chg">แก้</span> ราคาเปลี่ยนจากฉบับก่อน</span>
        <span id="qOvrLegend"><span class="sw"></span> ช่องที่พิมพ์ทับเอง (ลบให้ว่างเพื่อกลับไปคำนวณ)</span>
      </div>
    </div>

    <div class="q-card">
      <h2>หมายเหตุ</h2>
      <label class="q-f" style="margin-bottom:8px">อ้างอิงราคาน้ำมัน (ของลูกค้านี้)<input id="qFuelRef" placeholder="เช่น ราคาน้ำมันดีเซล B7 อ้างอิงปั๊ม... ในทุกๆ วันที่ 1 ของเดือน"></label>
      <div class="q-list" id="qNotes"></div>
      <div class="q-inline" style="margin-top:8px"><button id="qNoteAdd">＋ เพิ่มหมายเหตุ</button></div>
    </div>
  </section>

  <section class="q-preview">
    <div class="q-pvhead">
      <b id="qPvTitle">ตัวอย่างเอกสาร (A4)</b>
      <div class="q-seg" id="qOrient" aria-label="แนวกระดาษ">
        <button data-or="portrait">▯ A4 แนวตั้ง</button>
        <button data-or="landscape">▭ A4 แนวนอน</button>
      </div>
      <span class="q-muted" id="qNowHint" style="flex-basis:100%"></span>
    </div>
    <div id="qPvMsg"></div>
    <div id="qStage"><div class="q-sheet" id="qSheet"></div></div>
  </section>
</div>
<input type="file" id="qImportFile" accept=".json,application/json" hidden>`;

  /* ------------------------------ editor render ------------------------------ */
  function renderDocPick() {
    const sel = $id('qDocPick');
    sel.innerHTML = S.customers.map((c) => {
      const docs = S.docs.map((d, i) => [d, i]).filter(([d]) => d.customerId === c.id).sort((a, b) => docOrder(a[0], b[0]));
      if (!docs.length) return '';
      return `<optgroup label="${esc(c.name || c.prefix)}">${docs.map(([d, i]) => `<option value="${i}">${esc(docNo(d))} · ${d.rev ? 'Rev ' + d.rev : 'ฉบับแรก'} · ${dmy(d.date)}</option>`).join('')}</optgroup>`;
    }).join('');
    sel.value = S.cur;
  }
  function renderHeader() {
    const d = D(), c = cust();
    $id('qCustName').textContent = c.name || '(ไม่มีชื่อ)';
    $id('qSeq').value = d.seq; $id('qYearLbl').textContent = d.year;
    $id('qDate').value = d.date; $id('qAttn').value = d.attn; $id('qCc').value = d.cc; $id('qJob').value = d.job;
    $id('qShowJob').checked = d.showJob; $id('qShowNew').checked = d.showNew;
    $id('qEffOn').checked = d.effOn; $id('qEffFrom').value = d.effFrom; $id('qEffTo').value = d.effTo;
    $id('qEffFrom').disabled = $id('qEffTo').disabled = !d.effOn;
    $id('qFuelRef').value = c.fuelRef;
    renderDocNo();
    qa('#qRouteMode button', root).forEach((x) => x.classList.toggle('on', x.dataset.rm === d.routeMode));
    $id('qShowTrips').checked = d.showTrips;
  }
  function renderDocNo() {
    const d = D();
    $id('qDocNo').innerHTML = `${esc(docNo(d))}<span class="rev">${d.rev ? 'REVISED ' + d.rev : 'ฉบับแรก'}</span>`;
    $id('qRevLabel').textContent = 'Rev ' + d.rev;
  }
  function renderLayout() {
    const d = D(), multi = d.vehicles.length > 1, b = hasBands(d);
    const cur = b && !multi ? 'bands' : !b && multi ? 'vehicles' : b && multi ? 'both' : '';
    qa('#qPresets button', root).forEach((x) => x.classList.toggle('on', x.dataset.preset === cur));
    $id('qVehicles').innerHTML = d.vehicles.map((v, i) => `<span class="q-chip"><input class="name" data-veh="${i}" value="${esc(v)}" placeholder="${d.vehicles.length === 1 ? '(ไม่ระบุ)' : 'ชื่อประเภทรถ'}"><button class="ghost" data-vdel="${i}" ${d.vehicles.length === 1 ? 'disabled' : ''} title="ลบประเภทรถนี้">✕</button></span>`).join('');
  }
  function renderXcols() {
    $id('qXcols').innerHTML = D().cols.map((c, i) => `<div class="q-xc"><input data-xname="${i}" value="${esc(c.name)}" placeholder="ชื่อหัวคอลัมน์">
      <select data-xpos="${i}" aria-label="ตำแหน่งคอลัมน์"><option value="route" ${c.pos === 'route' ? 'selected' : ''}>ต่อจากเส้นทาง</option><option value="end" ${c.pos === 'end' ? 'selected' : ''}>ท้ายตาราง (หลังราคา)</option></select>
      <button class="ghost" data-xdel="${i}" title="ลบคอลัมน์นี้">✕</button></div>`).join('');
  }
  function renderFuel() {
    const d = D(), f = d.fuel;
    qa('#qFuelMode button', root).forEach((x) => x.classList.toggle('on', x.dataset.fm === f.mode));
    $id('qBandsBox').hidden = f.mode !== 'bands'; $id('qCapBox').hidden = f.mode !== 'cap'; $id('qNowBox').hidden = f.mode === 'none';
    $id('qOpenFirst').checked = f.openFirst; $id('qCap').value = fmt2(f.cap);
    const first = f.openFirst ? '<span class="lo">&lt;</span>' : `<input type="number" step="0.01" inputmode="decimal" data-firstlo value="${fmt2(f.firstLo)}" title="ขอบล่างของช่วงแรก"><span class="lo">–</span>`;
    $id('qBands').innerHTML = f.bands.map((v, i) => `<span class="q-chip">${i === 0 ? first : `<span class="lo">${fmt2(lowOf(d, i))} –</span>`}<input type="number" step="0.01" inputmode="decimal" data-band="${i}" value="${fmt2(v)}"></span>`).join('');
    $id('qFuelNow').value = d.fuelNow; $id('qFuelLine').checked = d.fuelLine;
    renderBandMsg(); renderFuelMsg();
  }
  function renderBandMsg() { const d = D(), p = hasBands(d) ? bandProblems(d) : ''; $id('qBandMsg').innerHTML = p ? `<div class="q-msg warn">⚠ ${esc(p)}</div>` : ''; }
  function renderFuelMsg() {
    const d = D(), st = fuelStatus(d, d.fuelNow);
    let h = '';
    if (st === 'high' || st === 'low') {
      const range = d.fuel.mode === 'cap' ? `ไม่เกิน ${fmt2(d.fuel.cap)}` : spanText(d);
      h = `<div class="q-msg warn">⚠ ${fmt2(d.fuelNow)} บาท อยู่นอกกรอบที่เสนอ (${range}) · ถือว่านอกเหนือราคาที่ตกลงไว้ ต้องเจรจาราคาใหม่</div>`;
    } else if (st != null) {
      h = d.fuel.mode === 'cap' ? `<div class="q-msg ok">อยู่ในเพดาน ${fmt2(d.fuel.cap)} บาท ใช้ราคาตามตารางได้</div>`
        : `<div class="q-msg ok">เดือนนี้ใช้ราคาช่อง <b>${bandLabel(d, st)}</b> (ช่องที่ ${st + 1})</div>`;
    }
    $id('qFuelMsg').innerHTML = h;
  }
  const rowTagHtml = (ri, st) => (ri + 1) + (st === 'new' ? ' <span class="q-tag new">ใหม่</span>' : st === 'chg' ? ' <span class="q-tag chg">แก้</span>' : '');
  function renderTable() {
    const d = D(), nb = nBands(d), b = hasBands(d), single = d.routeMode === 'single';
    $id('qTblHint').textContent = b ? 'กรอกราคาฐานและขั้นบวก · ช่องถัดไปคำนวณให้ · พิมพ์ทับได้' : 'หนึ่งราคาต่อประเภทรถ';
    $id('qOvrLegend').hidden = !b;
    let h = `<thead><tr><th rowspan="2">#</th>${single ? '<th rowspan="2">Routing <span style="font-weight:400">(ต้นทาง - ปลายทาง)</span></th>' : '<th rowspan="2">ต้นทาง (FROM)</th><th rowspan="2">ปลายทาง (TO)</th>'}`;
    const xth = (pos) => colsAt(d, pos).map((c) => `<th rowspan="2" class="xh">${esc(c.name || '(ไม่มีชื่อ)')}</th>`).join('');
    h += xth('route');
    d.vehicles.forEach((v) => { h += `<th class="vh" colspan="${b ? nb + 1 : 1}">${esc(v || 'ราคา')}</th>`; });
    h += xth('end');
    if (d.showTrips) h += '<th rowspan="2">หมายเหตุ</th>';
    h += '<th rowspan="2"></th></tr><tr>';
    d.vehicles.forEach(() => {
      if (b) { h += '<th class="r">+ขั้น</th>'; for (let i = 0; i < nb; i++) h += `<th class="r">${i === 0 ? 'ฐาน ' : ''}${bandLabel(d, i)}</th>`; }
      else h += '<th class="r">บาท / เที่ยว</th>';
    });
    h += '</tr></thead><tbody>';
    d.rows.forEach((r, ri) => {
      const st = rowStatus(r, d);
      h += `<tr class="${st ? 'is-' + st : ''}" data-row="${ri}"><td class="idx">${rowTagHtml(ri, st)}</td>`;
      h += single ? `<td><input class="txt wide" data-route value="${esc([r.from, r.to].filter(Boolean).join(' - '))}" placeholder="เช่น SR - HITACHI"></td>`
        : `<td><input class="txt" data-f="from" value="${esc(r.from)}"></td><td><input class="txt" data-f="to" value="${esc(r.to)}"></td>`;
      const xtd = (pos) => colsAt(d, pos).map((c) => `<td><input class="txt ${isAddr(c) ? 'wide' : ''}" data-x="${c.id}" value="${esc(r.x[c.id] || '')}"></td>`).join('');
      h += xtd('route');
      r.cells.forEach((c, v) => {
        if (b) {
          h += `<td class="gap"><input class="num" type="number" step="50" inputmode="numeric" data-v="${v}" data-k="step" value="${c.step}" title="บวกเพิ่มต่อช่วง"></td>`;
          for (let i = 0; i < nb; i++) {
            if (i === 0) h += `<td><input class="num" type="number" step="50" inputmode="numeric" data-v="${v}" data-k="base" value="${c.base}"></td>`;
            else { const o = c.ovr[i] != null; h += `<td><input class="num ${o ? 'ovr' : 'calc'}" type="number" step="50" inputmode="numeric" data-v="${v}" data-k="cell" data-i="${i}" value="${price(c, i, d)}"></td>`; }
          }
        } else h += `<td class="gap"><input class="num" type="number" step="50" inputmode="numeric" data-v="${v}" data-k="base" value="${c.base}"></td>`;
      });
      h += xtd('end');
      if (d.showTrips) h += `<td><input class="txt" data-f="trips" value="${esc(r.trips)}"></td>`;
      h += `<td><button class="ghost" data-del="${ri}" title="ลบเส้นทาง">✕</button></td></tr>`;
    });
    $id('qEdTable').innerHTML = h + '</tbody>';
  }
  function renderNotes() {
    const d = D();
    $id('qNotes').innerHTML = d.notes.map((n, i) => {
      if (n.auto === 'range' && d.fuel.mode === 'none') return '';
      const t = noteText(d, n);
      return `<div class="n"><input type="checkbox" data-non="${i}" ${n.on ? 'checked' : ''} aria-label="แสดงหมายเหตุนี้">${n.auto
        ? `<input type="text" value="${esc(t || (n.auto === 'ref' ? '(ยังไม่ได้กรอกอ้างอิงราคาน้ำมันด้านบน)' : ''))}" disabled title="${n.auto === 'ref' ? 'แก้ได้ที่ช่องอ้างอิงราคาน้ำมันด้านบน' : 'สร้างจากการตั้งค่าราคาน้ำมัน'}">`
        : `<input type="text" data-ntext="${i}" value="${esc(t)}">`}<button class="ghost" data-ndel="${i}" title="ลบ">✕</button></div>`;
    }).join('');
  }
  function renderCompany() {
    const co = S.company;
    $id('qCoTh').value = co.nameTh; $id('qCoEn').value = co.nameEn; $id('qCoSign').value = co.sign;
    $id('qCoSum').textContent = co.nameTh || co.nameEn ? '· ' + (co.nameTh || co.nameEn) : '· ยังไม่ได้กรอก';
    $id('qLogoBox').innerHTML = co.logo ? `<img src="${co.logo}" alt="โลโก้">` : 'ไม่มีโลโก้';
    $id('qLogoDel').hidden = !co.logo;
    $id('qCoLines').innerHTML = co.lines.map((l, i) => `<div class="n"><input data-coline="${i}" value="${esc(l)}" aria-label="บรรทัดที่ ${i + 1}"><button class="ghost" data-coup="${i}" ${i ? '' : 'disabled'} title="เลื่อนขึ้น">▲</button><button class="ghost" data-codel="${i}" title="ลบบรรทัด">✕</button></div>`).join('');
  }

  /* ------------------------------ the paper ------------------------------ */
  // HTML of the sheet. forExport: without the on-screen yellow "this month" column.
  function sheetHtml(d, forExport) {
    const c = custOf(d), b = hasBands(d), nb = nBands(d), multi = d.vehicles.length > 1;
    const st = fuelStatus(d, d.fuelNow), now = !forExport && b && typeof st === 'number' ? st : -1;
    const job = d.showJob && d.job ? d.job : '', single = d.routeMode === 'single', co = S.company;
    let h = `<div class="s-top">${co.logo ? `<img class="q-logo" src="${co.logo}" alt="">` : ''}<div class="co">${co.nameTh ? `<div class="th">${esc(co.nameTh)}</div>` : ''}${co.nameEn ? `<div class="en">${esc(co.nameEn)}</div>` : ''}${co.lines.filter((l) => l.trim()).map((l) => `<div>${esc(l)}</div>`).join('')}</div></div>`;
    h += `<h3>QUOTATION</h3><div class="revmark">${d.rev ? 'REVISED : ' + d.rev : ''}</div>`;
    h += `<div class="meta"><div>CUSTOMER : ${esc(c.name)}</div><div class="r">Quo. No. : ${esc(docNo(d))}</div>`;
    h += `<div>ATTN : ${esc(d.attn)}</div><div class="r">ISSUE DATE : ${dmy(d.date)}</div>`;
    h += `<div>CC : ${esc(d.cc)}</div><div class="r">${d.effOn && d.effFrom ? `Effective : ${dmy(d.effFrom)} - ${dmy(d.effTo)}` : ''}</div>`;
    if (job && (multi || !b)) h += `<div>JOB : ${esc(job)}</div><div></div>`;
    h += '</div>';
    // header: one row of vehicle names and/or one row of fuel bands
    const vRow = multi || (b && (d.vehicles[0] || job)), bRow = b, rs = vRow && bRow ? 2 : 1;
    h += `<table><thead><tr><th rowspan="${rs}" style="width:30px">No.</th>${single ? `<th rowspan="${rs}">Routing</th>` : `<th rowspan="${rs}">FROM</th><th rowspan="${rs}">TO</th>`}`;
    const xth = (pos) => colsAt(d, pos).map((x) => `<th rowspan="${rs}">${esc(x.name)}</th>`).join('');
    h += xth('route');
    if (vRow) d.vehicles.forEach((v) => { const label = v + (!multi && job ? ` (${job})` : ''); h += `<th colspan="${nb}" class="unit">${esc(label)}</th>`; });
    else if (!bRow) h += `<th>${esc(d.vehicles[0] || 'ราคา (บาท)')}</th>`;
    else for (let i = 0; i < nb; i++) h += `<th class="${i === now ? 'q-now' : ''}">${bandLabel(d, i)}</th>`;
    h += xth('end');
    if (d.showTrips) h += `<th rowspan="${rs}">หมายเหตุ</th>`;
    h += '</tr>';
    if (vRow && bRow) { h += '<tr>'; d.vehicles.forEach(() => { for (let i = 0; i < nb; i++) h += `<th class="${i === now ? 'q-now' : ''}">${bandLabel(d, i)}</th>`; }); h += '</tr>'; }
    h += '</thead><tbody>';
    d.rows.forEach((r, ri) => {
      const isNew = d.showNew && rowStatus(r, d) === 'new', mark = isNew ? ' <span class="newmark">NEW</span>' : '';
      h += `<tr class="${isNew ? 'hl-new' : ''}"><td class="c">${ri + 1}</td>`;
      h += single ? `<td>${esc(routeText(d, r))}${mark}</td>` : `<td>${esc(r.from)}${mark}</td><td>${esc(r.to)}</td>`;
      const xtd = (pos) => colsAt(d, pos).map((x) => `<td class="${isAddr(x) ? 'addr' : 'c'}">${esc(r.x[x.id] || '')}</td>`).join('');
      h += xtd('route');
      r.cells.forEach((cell) => { for (let i = 0; i < nb; i++) h += `<td class="n ${i === now ? 'q-now' : ''}">${fmtMoney(price(cell, i, d))}</td>`; });
      h += xtd('end');
      if (d.showTrips) h += `<td class="c nw">${esc(r.trips)}</td>`;
      h += '</tr>';
    });
    h += '</tbody></table>';
    if (d.fuelLine && d.fuelNow !== '' && d.fuel.mode !== 'none') {
      const [y, m] = fuelDayISO(d).split('-').map(Number);
      h += `<div class="fuelline">*** ราคาน้ำมัน ณ วันที่ 1 ${TH_MONTH[m - 1]} ${y} = ${fmt2(d.fuelNow)} THB/Ltr.</div>`;
    }
    const notes = d.notes.filter((n) => n.on && !(n.auto === 'range' && d.fuel.mode === 'none')).map((n) => noteText(d, n)).filter((t) => t && t.trim());
    if (notes.length) h += `<div class="rem"><b>Remarks</b>${notes.map((t) => `<div>- ${esc(t)}</div>`).join('')}</div>`;
    h += `<div class="q-sign"><div>Prepared By<div class="line"></div>${esc(S.company.sign)}<br>${dmy(d.date)}</div><div>Accepted By<div class="line"></div>${esc(c.name)}<br>&nbsp;</div></div>`;
    return h;
  }
  const sheetClass = (d) => 'q-sheet' + (d.orient === 'landscape' ? ' land' : '') + (d.vehicles.length * nBands(d) > 6 ? ' dense' : '');

  function renderSheet() {
    const d = D(), land = d.orient === 'landscape', sheet = $id('qSheet');
    sheet.className = sheetClass(d);
    sheet.innerHTML = sheetHtml(d, false);
    $id('qPvTitle').textContent = `ตัวอย่างเอกสาร (A4 ${land ? 'แนวนอน' : 'แนวตั้ง'})`;
    qa('#qOrient button', root).forEach((x) => x.classList.toggle('on', x.dataset.or === d.orient));
    $id('qNowHint').textContent = hasBands(d) && typeof fuelStatus(d, d.fuelNow) === 'number' ? 'ช่องสีเหลือง = ช่วงน้ำมันเดือนนี้ (ไม่พิมพ์ออกไป)' : '';
    // portrait is kept unless the table no longer fits across the page: then suggest turning the paper
    // (only measurable while the paper is on screen: on a phone it is hidden behind the editing view)
    const shown = sheet.clientWidth > 0, tbl = sheet.querySelector('table'), room = sheet.clientWidth - 92;
    const tooWide = shown && tbl && tbl.offsetWidth > room + 1, crowded = d.vehicles.length * nBands(d) + d.cols.length > 8;
    let msg = '';
    if (!land && (tooWide || crowded)) msg += `<div class="q-msg warn" style="margin:0 0 8px;display:flex;flex-wrap:wrap;gap:8px;align-items:center">${tooWide ? '⚠ ตารางกว้างเกินกระดาษแนวตั้ง' : 'คอลัมน์ค่อนข้างเยอะ ตัวเลขอาจแน่น'} <button class="primary" data-or="landscape">เปลี่ยนเป็นแนวนอน</button></div>`;
    if (sheet.offsetHeight > PAGE[d.orient][1] + 1) msg += '<div class="q-msg info" style="margin:0 0 8px">เนื้อหายาวเกิน 1 หน้า ตอนบันทึกและพิมพ์จะแบ่งเป็นหลายหน้า และพิมพ์หัวตารางซ้ำให้ทุกหน้า</div>';
    $id('qPvMsg').innerHTML = msg;
    fitSheet();
  }
  function fitSheet() {
    if (!built || root.hidden) return;
    const stage = $id('qStage'), sheet = $id('qSheet'), d = D();
    if (!d || !stage.clientWidth) return;
    const k = Math.min(1, stage.clientWidth / PAGE[d.orient][0]);
    sheet.style.transform = `scale(${k})`;
    stage.style.height = sheet.offsetHeight * k + 'px';
  }

  function renderAll() {
    if (!built) return;
    const has = !!D();
    $id('qEmpty').hidden = has; $id('qMain').hidden = !has;
    qa('#qNew, #qRev, #qMore, #qDocPick, #qViewSeg', root).forEach((el) => { el.hidden = !has && el.id !== 'qMore'; });
    if (has) { renderCompany(); renderDocPick(); renderHeader(); renderLayout(); renderXcols(); renderFuel(); renderTable(); renderNotes(); renderSheet(); }
    save();
    if (typeof appMode !== 'undefined' && appMode === 'quote' && typeof applyModeUI === 'function') applyModeUI();
  }
  const refresh = () => { renderSheet(); save(); };

  /* ------------------------------ structure changes ------------------------------ */
  function setVehicles(names) {
    const d = D();
    d.rows.forEach((r) => {
      while (r.cells.length < names.length) { const last = r.cells[r.cells.length - 1]; r.cells.push(C(0, last ? last.step : 200)); }
      r.cells.length = names.length;
    });
    if (d.prev) d.prev.forEach((r) => { while (r.cells.length < names.length) r.cells.push(C(0, 0)); r.cells.length = names.length; });
    d.vehicles = names;
  }
  function applyPreset(p) {
    const d = D();
    if (p === 'bands') { setVehicles([d.vehicles[0] || '']); d.fuel.mode = 'bands'; }
    if (p === 'vehicles') { if (d.vehicles.length < 2) setVehicles([d.vehicles[0] || '6 ล้อ', 'ปิ๊คอัพ']); if (d.fuel.mode === 'bands') d.fuel.mode = 'cap'; }
    if (p === 'both') { if (d.vehicles.length < 2) setVehicles([d.vehicles[0] || '6 ล้อ', 'ปิ๊คอัพ']); d.fuel.mode = 'bands'; }
    renderAll();
  }

  /* ------------------------------ dialogs ------------------------------ */
  // A small dialog in DocScan's look. buttons: [[value, label, primary?]]; resolves with the value (null = closed).
  function dialog(title, bodyHtml, buttons, onOpen) {
    return new Promise((res) => {
      const w = document.createElement('div');
      w.className = 'dlg q-dlg';
      w.innerHTML = `<div class="dlg-card" role="dialog" aria-modal="true"><div class="dlg-title"></div><div class="q-body">${bodyHtml || ''}</div><div class="q-err" hidden></div><div class="q-btns"></div></div>`;
      w.querySelector('.dlg-title').textContent = title;
      const box = w.querySelector('.q-btns');
      for (const [val, label, primary] of buttons) {
        const bt = document.createElement('button');
        bt.textContent = label; bt.dataset.v = val; if (primary) bt.className = 'primary';
        box.appendChild(bt);
      }
      const done = (v) => { w.remove(); document.removeEventListener('keydown', onKey, true); res(v); };
      const err = (m) => { const e = w.querySelector('.q-err'); e.textContent = m; e.hidden = !m; };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); done(null); }
        if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') { e.preventDefault(); const p = box.querySelector('.primary'); if (p) p.click(); }
      };
      w.addEventListener('click', async (e) => {
        if (e.target === w) return done(null);
        const bt = e.target.closest('[data-v]'); if (!bt || !box.contains(bt)) return;
        const v = bt.dataset.v;
        if (w.check && v !== 'cancel') { const m = w.check(v); if (m) return err(m); }
        done(v === 'cancel' ? null : v);
      });
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(w);
      if (onOpen) onOpen(w, err);
      const f = w.querySelector('input:not([type=checkbox]), select') || box.querySelector('.primary');
      if (f && !(typeof isMobile === 'function' && isMobile())) f.focus();
    });
  }
  const ask = (title, body, okLabel, cancelLabel = 'ยกเลิก') => dialog(title, esc(body), [['cancel', cancelLabel], ['ok', okLabel, true]]).then((v) => v === 'ok');

  // Customer: new (c = null) or edit. Resolves with the customer, or null.
  async function customerDialog(c) {
    const y = thisYear(), isNew = !c;
    const body = `<div style="display:flex;flex-direction:column;gap:10px;margin-top:4px">
      <label class="q-f">ชื่อลูกค้า (พิมพ์ในเอกสาร)<input id="qdName" value="${esc(c ? c.name : '')}" placeholder="เช่น HAIER ELECTRICAL (THAILAND) PCL."></label>
      <label class="q-f">รหัสเลขที่ (ขึ้นต้นเลขที่ใบเสนอราคา)<input id="qdPrefix" value="${esc(c ? c.prefix : '')}" placeholder="เช่น HTC" autocapitalize="characters"></label>
      <label class="q-f">เลขที่ล่าสุดที่ใช้ไปแล้วในปี ${y} (ใบใหม่จะเป็นเลขถัดไป)<input id="qdSeq" type="number" min="0" step="1" inputmode="numeric" value="${c ? +c.lastSeq[y] || 0 : 0}"></label>
      <label class="q-f">อ้างอิงราคาน้ำมัน (ไม่บังคับ · พิมพ์ในหมายเหตุ)<input id="qdRef" value="${esc(c ? c.fuelRef : '')}" placeholder="เช่น ราคาน้ำมันดีเซล B7 อ้างอิงปั๊ม ปตท. ... ในทุกๆ วันที่ 1 ของเดือน"></label>
      <div class="q-muted" id="qdEx"></div></div>`;
    let vals = null;
    const v = await dialog(isNew ? 'ลูกค้าใหม่' : 'แก้ข้อมูลลูกค้า', body, [['cancel', 'ยกเลิก'], ['ok', isNew ? 'เพิ่มลูกค้า' : 'บันทึก', true]], (w) => {
      const ex = () => { const p = q('#qdPrefix', w).value.trim() || '???', s = (+q('#qdSeq', w).value || 0) + 1; q('#qdEx', w).textContent = `ใบใหม่ถัดไปจะเป็นเลขที่ ${p} ${y}/${String(s).padStart(3, '0')}`; };
      w.addEventListener('input', ex); ex();
      w.check = () => {
        const name = q('#qdName', w).value.trim(), prefix = q('#qdPrefix', w).value.trim(), seq = q('#qdSeq', w).value;
        if (!name) return 'กรอกชื่อลูกค้า';
        if (!prefix) return 'กรอกรหัสเลขที่ เช่น HTC';
        if (S.customers.some((x) => x !== c && x.prefix.toLowerCase() === prefix.toLowerCase())) return `รหัส "${prefix}" มีลูกค้าอื่นใช้แล้ว`;
        if (!(+seq >= 0) || +seq % 1) return 'เลขที่ล่าสุดต้องเป็นเลขจำนวนเต็ม (ยังไม่เคยออก = 0)';
        vals = { name, prefix, seq: +seq, fuelRef: q('#qdRef', w).value.trim() };
        return '';
      };
    });
    if (v !== 'ok' || !vals) return null;
    if (!c) { c = { id: uid('c'), name: '', prefix: '', fuelRef: '', lastSeq: {} }; S.customers.push(c); }
    Object.assign(c, { name: vals.name, prefix: vals.prefix, fuelRef: vals.fuelRef });
    c.lastSeq[y] = vals.seq;
    save();
    return c;
  }

  async function newDocDialog() {
    const cur = D() ? cust() : null;
    const opts = S.customers.map((c) => `<option value="${c.id}" ${cur && c.id === cur.id ? 'selected' : ''}>${esc(c.name)} (${esc(c.prefix)})</option>`).join('');
    const body = `<div style="display:flex;flex-direction:column;gap:10px;margin-top:4px">
      <label class="q-f">ลูกค้า<select id="qdCust">${opts}<option value="+">＋ ลูกค้าใหม่…</option></select></label>
      <label class="q-check"><input type="checkbox" id="qdCopy" checked> คัดลอกเส้นทางและราคาจากใบล่าสุดของลูกค้านี้</label>
      <div class="q-muted" id="qdInfo"></div></div>`;
    let pick = null;
    const v = await dialog('ใบเสนอราคาใหม่', body, [['cancel', 'ยกเลิก'], ['ok', 'สร้างใบใหม่', true]], (w) => {
      const sync = () => {
        const id = q('#qdCust', w).value, c = S.customers.find((x) => x.id === id), y = thisYear();
        const has = c && latestOf(c.id);
        q('#qdCopy', w).disabled = !has; if (!has) q('#qdCopy', w).checked = false;
        q('#qdInfo', w).textContent = !c ? 'จะเปิดหน้าเพิ่มลูกค้าใหม่ก่อน'
          : `เลขที่ ${c.prefix} ${y}/${String((+c.lastSeq[y] || 0) + 1).padStart(3, '0')} (รันแยกตามลูกค้า)${has ? ' · ใช้รูปแบบตารางจากใบล่าสุดของลูกค้านี้' : ''}`;
      };
      q('#qdCust', w).addEventListener('change', sync); sync();
      w.check = () => { pick = { id: q('#qdCust', w).value, copy: q('#qdCopy', w).checked }; return ''; };
    });
    if (v !== 'ok' || !pick) return;
    let c = S.customers.find((x) => x.id === pick.id);
    if (!c) { c = await customerDialog(null); if (!c) return; pick.copy = false; }
    newDocFor(c, pick.copy);
    setView('edit'); renderAll();
    say(`สร้าง ${docNo(D())} แล้ว`);
  }

  function revise() {
    const src = D(); if (!src) return;
    const d = clone(src);
    const maxRev = Math.max(...S.docs.filter((x) => x.customerId === d.customerId && x.year === d.year && x.seq === d.seq).map((x) => x.rev));
    d.prev = clone(src.rows); d.rev = maxRev + 1; d.date = todayISO(); d.fuelNow = '';
    if (d.effOn) [d.effFrom, d.effTo] = monthBounds(d.date);
    S.docs.push(d); S.cur = S.docs.length - 1;
    setView('edit'); renderAll();
    say(`ออก REVISED ${d.rev} แล้ว${d.effOn ? ' · Effective ปรับเป็นเดือนนี้' : ''}${d.fuel.mode !== 'none' ? ' · กรอกราคาน้ำมันเดือนนี้' : ''}`, 4000);
  }

  async function deleteDoc() {
    const d = D(); if (!d) return;
    if (!(await ask(`ลบ ${docNo(d)}${d.rev ? ' Rev ' + d.rev : ''}?`, 'ลบใบนี้ออกจากโปรแกรม (ไฟล์ PDF ที่บันทึกไว้แล้วยังอยู่) ลบแล้วเรียกคืนไม่ได้', 'ลบใบนี้'))) return;
    const c = custOf(d), i = S.cur;
    S.docs.splice(i, 1);
    // the newest number was given back: the next new quotation reuses it
    if (!S.docs.some((x) => x.customerId === d.customerId && x.year === d.year && x.seq === d.seq) && +c.lastSeq[d.year] === d.seq) c.lastSeq[d.year] = d.seq - 1;
    const same = S.docs.map((x, k) => [x, k]).filter(([x]) => x.customerId === d.customerId).sort((a, b) => docOrder(a[0], b[0]));
    S.cur = same.length ? same[0][1] : Math.min(i, S.docs.length - 1);
    renderAll();
    say('ลบแล้ว');
  }

  /* ------------------------------ logo ------------------------------ */
  async function setLogo(file) {
    if (!file) return;
    try {
      const url = URL.createObjectURL(file), img = new Image();
      img.src = url; await img.decode(); URL.revokeObjectURL(url);
      const k = Math.min(1, 600 / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const g = cv.getContext('2d'); g.drawImage(img, 0, 0, w, h);
      let data = cv.toDataURL('image/png');
      if (data.length > 350000) { g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); data = cv.toDataURL('image/jpeg', 0.9); }
      S.company.logo = data;
      renderCompany(); refresh();
    } catch (e) { console.error(e); say('เปิดรูปโลโก้ไม่ได้ ลองใช้ไฟล์ PNG หรือ JPG', 4000); }
  }

  /* ------------------------------ backup / restore ------------------------------ */
  async function exportJson() {
    const name = `ใบเสนอราคา_สำรอง_${typeof stamp === 'function' ? stamp() : todayISO()}.json`;
    const blob = new Blob([JSON.stringify({ app: 'docscan-quote', version: 1, saved: new Date().toISOString(), data: S }, null, 1)], { type: 'application/json' });
    const handle = await pickSaveHandle(name, 'application/json', '.json', 'ไฟล์สำรองข้อมูล');
    if (handle === 'cancel') return;
    if (handle) return writeOut(handle, blob, name);
    downloadBlob(blob, name);   // phones: a plain download (share sheets often refuse .json)
  }
  async function importJson(file) {
    if (!file) return;
    let data;
    try {
      const j = JSON.parse(await file.text());
      data = j && j.app === 'docscan-quote' ? j.data : j;
      if (!data || !Array.isArray(data.customers) || !Array.isArray(data.docs)) throw new Error('not a backup');
      data = normalize(clone(data));
    } catch (e) { return say('ไฟล์นี้ไม่ใช่ไฟล์สำรองใบเสนอราคา', 4000); }
    const summary = `ลูกค้า ${data.customers.length} ราย · ใบเสนอราคา ${data.docs.length} ใบ`;
    if (S.docs.length || S.customers.length) {
      const v = await dialog('นำเข้าข้อมูล', esc(`ในไฟล์มี ${summary}`) + '<br><br><b>รวมเข้าด้วยกัน</b>: เก็บของเดิมไว้ เพิ่มใบที่ยังไม่มี<br><b>แทนที่ทั้งหมด</b>: ใช้ข้อมูลในไฟล์แทนของเดิม',
        [['cancel', 'ยกเลิก'], ['replace', 'แทนที่ทั้งหมด'], ['merge', 'รวมเข้าด้วยกัน', true]]);
      if (!v) return;
      if (v === 'replace') S = data;
      else mergeIn(data);
    } else S = data;
    if (!(S.cur >= 0)) S.cur = S.docs.length - 1;
    renderAll();
    say(`นำเข้าแล้ว: ${summary}`, 4000);
  }
  function mergeIn(data) {
    const idMap = {};
    for (const c of data.customers) {
      const mine = S.customers.find((x) => x.id === c.id) || S.customers.find((x) => x.prefix.toLowerCase() === c.prefix.toLowerCase());
      if (mine) {
        idMap[c.id] = mine.id;
        for (const [y, n] of Object.entries(c.lastSeq || {})) mine.lastSeq[y] = Math.max(+mine.lastSeq[y] || 0, +n || 0);
        if (!mine.fuelRef) mine.fuelRef = c.fuelRef;
      } else { idMap[c.id] = c.id; S.customers.push(c); }
    }
    for (const d of data.docs) {
      d.customerId = idMap[d.customerId] || d.customerId;
      if (!S.docs.some((x) => x.customerId === d.customerId && x.year === d.year && x.seq === d.seq && x.rev === d.rev)) S.docs.push(d);
    }
    const co = S.company;
    if (!co.nameTh && !co.nameEn && !co.lines.length) S.company = data.company;
    else if (!co.logo && data.company.logo) co.logo = data.company.logo;
  }

  function moreMenu() {
    const opts = [];
    const d = D();
    opts.push(['👤', 'ลูกค้าใหม่', 'เพิ่มลูกค้า ตั้งรหัสเลขที่ของลูกค้านั้น', async () => { const c = await customerDialog(null); if (c) { renderAll(); if (await ask('เริ่มใบเสนอราคาแรก?', `สร้างใบเสนอราคาให้ ${c.name} เลย`, 'สร้างใบใหม่', 'ไว้ทีหลัง')) { newDocFor(c, false); setView('edit'); renderAll(); } } }]);
    if (d) opts.push(['✏️', 'แก้ข้อมูลลูกค้า', `${cust().name} · รหัส ${cust().prefix}`, editCustomer]);
    opts.push(['💾', 'สำรองข้อมูล (.json)', 'เก็บข้อมูลทั้งหมดเป็นไฟล์ ไว้ย้ายเครื่องหรือกันข้อมูลหาย', exportJson]);
    opts.push(['📥', 'นำเข้าข้อมูล (.json)', 'เปิดไฟล์สำรองที่เคยบันทึกไว้', () => $id('qImportFile').click()]);
    if (d) opts.push(['🗑️', 'ลบใบนี้', `${docNo(d)}${d.rev ? ' Rev ' + d.rev : ''}`, deleteDoc]);
    openChoices('ใบเสนอราคา', opts);
  }
  async function editCustomer() {
    const c = cust(); if (!c || !c.id) return;
    if (await customerDialog(c)) renderAll();
  }

  /* ------------------------------ phone: edit or paper ------------------------------ */
  let view = 'edit';
  function setView(v) {
    view = v === 'paper' ? 'paper' : 'edit';
    if (!built) return;
    root.dataset.qv = view;
    qa('#qViewSeg button', root).forEach((b) => b.classList.toggle('active', b.dataset.qv === view));
    if (view === 'paper' && D()) renderSheet();
  }

  /* ------------------------------ events ------------------------------ */
  function bind() {
    const on = (id, ev, fn) => $id(id).addEventListener(ev, fn);
    const bindText = (id, key, after) => on(id, 'input', (e) => { D()[key] = e.target.value; (after || refresh)(); });
    bindText('qAttn', 'attn'); bindText('qCc', 'cc'); bindText('qJob', 'job');
    bindText('qDate', 'date', () => { renderDocPick(); refresh(); });
    bindText('qEffFrom', 'effFrom'); bindText('qEffTo', 'effTo');
    on('qSeq', 'change', (e) => {
      const d = D(), c = cust(), n = Math.round(+e.target.value);
      if (!(n >= 1)) { e.target.value = d.seq; return; }
      d.seq = n; if (n > (+c.lastSeq[d.year] || 0)) c.lastSeq[d.year] = n;
      renderDocNo(); renderDocPick(); refresh();
    });
    on('qEffOn', 'change', (e) => {
      const d = D(); d.effOn = e.target.checked;
      if (d.effOn && !d.effFrom) [d.effFrom, d.effTo] = monthBounds(d.date);
      renderHeader(); refresh();
    });
    on('qShowJob', 'change', (e) => { D().showJob = e.target.checked; refresh(); });
    on('qShowNew', 'change', (e) => { D().showNew = e.target.checked; refresh(); });
    on('qShowTrips', 'change', (e) => { D().showTrips = e.target.checked; renderTable(); refresh(); });
    on('qRouteMode', 'click', (e) => { const b = e.target.closest('[data-rm]'); if (!b) return; D().routeMode = b.dataset.rm; renderHeader(); renderTable(); refresh(); });
    on('qCustEdit', 'click', editCustomer);
    on('qFuelRef', 'input', (e) => { cust().fuelRef = e.target.value; renderNotes(); refresh(); });
    on('qFuelNow', 'input', (e) => { D().fuelNow = e.target.value; renderFuelMsg(); refresh(); });
    on('qFuelLine', 'change', (e) => { D().fuelLine = e.target.checked; refresh(); });
    on('qCap', 'input', (e) => { const v = parseFloat(e.target.value); if (!isNaN(v)) { D().fuel.cap = v; renderFuelMsg(); renderNotes(); refresh(); } });
    on('qOpenFirst', 'change', (e) => {
      const f = D().fuel; f.openFirst = e.target.checked;
      if (!f.openFirst && !(f.firstLo < f.bands[0])) f.firstLo = r2(f.bands[0] - 5);
      renderFuel(); renderTable(); renderNotes(); refresh();
    });
    on('qFuelMode', 'click', (e) => { const b = e.target.closest('[data-fm]'); if (!b) return; D().fuel.mode = b.dataset.fm; renderAll(); });
    on('qPresets', 'click', (e) => { const b = e.target.closest('[data-preset]'); if (b) applyPreset(b.dataset.preset); });
    const setOrient = (e) => { const b = e.target.closest('[data-or]'); if (!b) return; D().orient = b.dataset.or; refresh(); };
    on('qOrient', 'click', setOrient); on('qPvMsg', 'click', setOrient);
    on('qDocPick', 'change', (e) => { S.cur = +e.target.value; renderAll(); });

    on('qBands', 'input', (e) => {
      const d = D(), f = d.fuel, v = parseFloat(e.target.value); if (isNaN(v)) return;
      if (e.target.dataset.firstlo != null) f.firstLo = v;
      else if (e.target.dataset.band != null) f.bands[+e.target.dataset.band] = v;
      else return;
      qa('#qBands .q-chip', root).forEach((el, k) => { if (k) el.querySelector('.lo').textContent = fmt2(lowOf(d, k)) + ' –'; });
      renderBandMsg(); renderFuelMsg(); renderTable(); renderNotes(); refresh();
    });
    on('qBandAdd', 'click', () => { const b = D().fuel.bands; const step = b.length > 1 ? r2(b[b.length - 1] - b[b.length - 2]) : 3; b.push(r2(b[b.length - 1] + step)); renderAll(); });
    on('qBandDel', 'click', () => {
      const b = D().fuel.bands; if (b.length <= 1) return;
      b.pop(); D().rows.forEach((r) => r.cells.forEach((c) => { delete c.ovr[b.length]; })); renderAll();
    });

    on('qVehicles', 'input', (e) => { const i = e.target.dataset.veh; if (i == null) return; D().vehicles[+i] = e.target.value; renderTable(); refresh(); });
    on('qVehicles', 'click', async (e) => {
      const i = e.target.dataset.vdel; if (i == null) return;
      const d = D(), name = d.vehicles[+i] || 'ประเภทนี้';
      if (!(await ask(`ลบคอลัมน์ "${name}"?`, 'ราคาของประเภทรถนี้ในทุกเส้นทางจะถูกลบด้วย', 'ลบ'))) return;
      d.rows.forEach((r) => r.cells.splice(+i, 1)); if (d.prev) d.prev.forEach((r) => r.cells.splice(+i, 1));
      d.vehicles.splice(+i, 1); renderAll();
    });
    on('qVehAdd', 'click', () => { setVehicles([...D().vehicles, '']); renderAll(); const a = qa('#qVehicles input', root); a[a.length - 1].focus(); });

    on('qEdTable', 'input', (e) => {
      const tr = e.target.closest('tr[data-row]'); if (!tr) return;
      const d = D(), r = d.rows[+tr.dataset.row], t = e.target.dataset;
      if (t.f) r[t.f] = e.target.value;
      if (t.x) r.x[t.x] = e.target.value;
      if (t.route != null) { const m = e.target.value.split(/\s+-\s+/); r.from = m.shift().trim(); r.to = m.join(' - ').trim(); }
      if (t.v != null) {
        const c = r.cells[+t.v], val = e.target.value;
        if (t.k === 'base' || t.k === 'step') {
          c[t.k] = val === '' ? 0 : +val;
          qa(`input[data-v="${t.v}"][data-k="cell"]`, tr).forEach((inp) => { const i = +inp.dataset.i; if (c.ovr[i] == null) inp.value = price(c, i, d); });
        }
        if (t.k === 'cell') {
          const i = +t.i;
          if (val === '' || +val === autoPrice(c, i)) delete c.ovr[i]; else c.ovr[i] = +val;
          e.target.classList.toggle('ovr', c.ovr[i] != null); e.target.classList.toggle('calc', c.ovr[i] == null);
        }
      }
      const st = rowStatus(r, d); tr.className = st ? 'is-' + st : ''; tr.firstElementChild.innerHTML = rowTagHtml(+tr.dataset.row, st);
      refresh();
    });
    on('qEdTable', 'change', (e) => { if (e.target.dataset.k === 'cell' && e.target.value === '') renderTable(); });
    on('qEdTable', 'click', async (e) => {
      const b = e.target.closest('[data-del]'); if (!b) return;
      const r = D().rows[+b.dataset.del];
      const label = `${r.from || '(ว่าง)'} → ${r.to || '(ว่าง)'}`;
      if (r.from || r.to || r.cells.some((c) => +c.base)) { if (!(await ask('ลบเส้นทางนี้?', label, 'ลบ'))) return; }
      D().rows.splice(+b.dataset.del, 1); renderAll();
    });
    on('qXcolAdd', 'click', (e) => {
      const b = e.target.closest('[data-xadd]'); if (!b) return;
      const d = D(), name = b.dataset.xadd, isEnd = /ที่อยู่/.test(name);
      d.cols.push({ id: uid('x'), name, pos: isEnd ? 'end' : 'route' });
      renderXcols(); renderTable(); refresh();
      if (!name) { const a = qa('#qXcols input', root); a[a.length - 1].focus(); }
    });
    on('qXcols', 'input', (e) => { const i = e.target.dataset.xname; if (i == null) return; D().cols[+i].name = e.target.value; renderTable(); refresh(); });
    on('qXcols', 'change', (e) => { const i = e.target.dataset.xpos; if (i == null) return; D().cols[+i].pos = e.target.value; renderTable(); refresh(); });
    on('qXcols', 'click', async (e) => {
      const b = e.target.closest('[data-xdel]'); if (!b) return;
      const d = D(), c = d.cols[+b.dataset.xdel], used = d.rows.some((r) => r.x[c.id]);
      if (used && !(await ask(`ลบคอลัมน์ "${c.name || '(ไม่มีชื่อ)'}"?`, 'ข้อความในคอลัมน์นี้ของทุกเส้นทางจะถูกลบด้วย', 'ลบ'))) return;
      d.cols.splice(+b.dataset.xdel, 1); d.rows.forEach((r) => { delete r.x[c.id]; }); renderXcols(); renderTable(); refresh();
    });
    on('qRowAdd', 'click', () => {
      const d = D(), last = d.rows[d.rows.length - 1];
      d.rows.push(R('', '', last ? last.trips : '', ...d.vehicles.map((_, v) => C(0, last && last.cells[v] ? last.cells[v].step : 200))));
      renderAll();
      const a = qa('#qEdTable tbody tr:last-child input', root); if (a[0]) a[0].focus();
    });

    on('qNotes', 'input', (e) => { const t = e.target.dataset.ntext; if (t != null) { D().notes[+t].text = e.target.value; refresh(); } });
    on('qNotes', 'change', (e) => { const t = e.target.dataset.non; if (t != null) { D().notes[+t].on = e.target.checked; refresh(); } });
    on('qNotes', 'click', (e) => { const b = e.target.closest('[data-ndel]'); if (b) { D().notes.splice(+b.dataset.ndel, 1); renderNotes(); refresh(); } });
    on('qNoteAdd', 'click', () => { D().notes.push(N('')); renderNotes(); const a = qa('#qNotes input[type=text]:not([disabled])', root); a[a.length - 1].focus(); });

    const coField = (id, k) => on(id, 'input', (e) => { S.company[k] = e.target.value; $id('qCoSum').textContent = '· ' + (S.company.nameTh || S.company.nameEn); refresh(); });
    coField('qCoTh', 'nameTh'); coField('qCoEn', 'nameEn'); coField('qCoSign', 'sign');
    on('qCoLines', 'input', (e) => { const i = e.target.dataset.coline; if (i != null) { S.company.lines[+i] = e.target.value; refresh(); } });
    on('qCoLines', 'click', (e) => {
      const L = S.company.lines, b = e.target.closest('button'); if (!b) return;
      const up = b.dataset.coup, del = b.dataset.codel;
      if (up != null && +up > 0) [L[+up - 1], L[+up]] = [L[+up], L[+up - 1]];
      else if (del != null) L.splice(+del, 1); else return;
      renderCompany(); refresh();
    });
    on('qCoAdd', 'click', () => { S.company.lines.push(''); renderCompany(); const a = qa('#qCoLines input', root); a[a.length - 1].focus(); });
    on('qLogoPick', 'click', () => $id('qLogoFile').click());
    on('qLogoFile', 'change', (e) => { const f = e.target.files[0]; e.target.value = ''; setLogo(f); });
    on('qLogoDel', 'click', () => { S.company.logo = ''; renderCompany(); refresh(); });
    on('qRevUp', 'click', () => { D().rev += 1; renderDocNo(); renderDocPick(); refresh(); });
    on('qRevDown', 'click', () => { if (D().rev > 0) { D().rev -= 1; renderDocNo(); renderDocPick(); refresh(); } });

    on('qNew', 'click', newDocDialog);
    on('qRev', 'click', revise);
    on('qMore', 'click', moreMenu);
    on('qFirstCust', 'click', async () => {
      const c = await customerDialog(null); if (!c) return;
      newDocFor(c, false); setView('edit'); renderAll();
      const co = $id('qCoCard'); if (!S.company.nameTh && !S.company.nameEn) { co.open = true; say('กรอกข้อมูลบริษัทของคุณ แล้วกรอกเส้นทางและราคา', 4000); }
    });
    on('qFirstImport', 'click', () => $id('qImportFile').click());
    on('qImportFile', 'change', (e) => { const f = e.target.files[0]; e.target.value = ''; importJson(f); });
    on('qViewSeg', 'click', (e) => { const b = e.target.closest('[data-qv]'); if (b) setView(b.dataset.qv); });
    if (window.ResizeObserver) new ResizeObserver(() => fitSheet()).observe($id('qStage'));
    addEventListener('resize', fitSheet);
    if (document.fonts) document.fonts.ready.then(fitSheet);
  }

  function build() {
    if (built) return;
    root = document.getElementById('quoteView');
    root.innerHTML = SKELETON;
    built = true;
    bind();
    setView(view);
  }

  /* ------------------------------ paper → canvas ------------------------------ */
  // The sheet is laid out by the browser (off-screen), then redrawn on a canvas from what the layout says:
  // backgrounds, borders, the logo, and every character at the spot the browser put it.
  async function ensureFonts() {
    if (!document.fonts || !document.fonts.load) return;
    try { await Promise.all(['400', '600', '700'].map((w) => document.fonts.load(`${w} 16px Sarabun`, 'กขคิ่ ABC 123'))); } catch (e) { /* fall back to whatever font the page shows */ }
  }
  const SEG = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('th', { granularity: 'grapheme' }) : null;
  const graphemes = (s) => (SEG ? [...SEG.segment(s)].map((x) => x.segment) : s.match(/[\s\S][ัิ-ฺ็-๎̀-ͯ‌‍]*/g) || []);
  const isClear = (c) => !c || c === 'transparent' || /rgba\(.*,\s*0\)$/.test(c);

  function displayList(sheet) {
    const base = sheet.getBoundingClientRect(), ox = base.left, oy = base.top, ops = [];
    const head = sheet.querySelector('thead'), sign = sheet.querySelector('.q-sign');
    const grp = (el) => (head && head.contains(el) ? 'head' : sign && sign.contains(el) ? 'sign' : 'body');
    for (const el of sheet.querySelectorAll('*')) {
      if (!el.getClientRects().length) continue;
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      const x = r.left - ox, y = r.top - oy, w = r.width, h = r.height, g = grp(el);
      if (!isClear(cs.backgroundColor) && !el.classList.contains('q-now')) ops.push({ t: 'bg', g, x, y, w, h, c: cs.backgroundColor, cy: y + h / 2 });
      if (el.tagName === 'IMG') { if (el.complete && el.naturalWidth) ops.push({ t: 'img', g, el, x, y, w, h, cy: y + h / 2 }); continue; }
      const cell = cs.display === 'table-cell';   // collapsed table borders sit on the cell edge, others inside the box
      for (const side of ['top', 'right', 'bottom', 'left']) {
        const bw = parseFloat(cs.getPropertyValue(`border-${side}-width`)), bs = cs.getPropertyValue(`border-${side}-style`);
        if (!(bw > 0) || bs === 'none' || bs === 'hidden') continue;
        const ins = cell ? 0 : bw / 2;
        const L = side === 'top' ? [x, y + ins, x + w, y + ins] : side === 'bottom' ? [x, y + h - ins, x + w, y + h - ins]
          : side === 'left' ? [x + ins, y, x + ins, y + h] : [x + w - ins, y, x + w - ins, y + h];
        ops.push({ t: 'line', g, L, lw: bw, c: cs.getPropertyValue(`border-${side}-color`), dash: bs, cy: (L[1] + L[3]) / 2, horiz: L[1] === L[3] });
      }
    }
    const walker = document.createTreeWalker(sheet, NodeFilter.SHOW_TEXT), range = document.createRange();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const s = n.data; if (!s.trim()) continue;
      const pel = n.parentElement, cs = getComputedStyle(pel), g = grp(pel);
      const font = [cs.fontStyle, cs.fontWeight, parseFloat(cs.fontSize), cs.fontFamily];
      let i = 0;
      for (const gr of graphemes(s)) {
        const j = i + gr.length;
        if (gr.trim()) {
          range.setStart(n, i); range.setEnd(n, j);
          const rr = range.getClientRects()[0];
          if (rr) ops.push({ t: 'txt', g, s: gr, x: rr.left - ox, y: rr.top - oy, h: rr.height, font, c: cs.color, cy: rr.top - oy + rr.height / 2 });
        }
        i = j;
      }
    }
    return ops;
  }

  // where each page starts and ends on the laid-out sheet (CSS px), cutting only between rows and blocks
  function paginate(sheet, orient) {
    const PH = PAGE[orient][1], top = sheet.getBoundingClientRect().top;
    const rel = (el) => el.getBoundingClientRect().top - top, bot = (el) => el.getBoundingClientRect().bottom - top;
    const total = sheet.offsetHeight;
    if (total <= PH + 1) return { pages: [{ y0: 0, y1: PH, dy: 0, repeat: false }] };
    const head = sheet.querySelector('thead'), tbl = sheet.querySelector('table'), sign = sheet.querySelector('.q-sign');
    const headTop = head ? rel(head) : 0, headH = head ? bot(head) - headTop : 0, tblBot = tbl ? bot(tbl) : 0;
    const end = sign ? bot(sign) : total - PAD;
    const cuts = [...new Set([...sheet.querySelectorAll('tbody tr, .fuelline, .rem, .rem > div + div, .q-sign')].map(rel).concat(end).map((v) => Math.round(v * 100) / 100))].sort((a, b) => a - b);
    const pages = [];
    let y0 = 0;
    while (y0 < end - 1 && pages.length < 50) {
      const repeat = pages.length > 0 && !!head && y0 > headTop && y0 < tblBot - 1;
      const start = pages.length ? PAD + (repeat ? headH : 0) : 0, room = PH - PAD - start;
      let c = cuts.filter((v) => v > y0 + 1 && v - y0 <= room).pop();
      if (c == null) c = Math.min(end, y0 + room);   // one block taller than a page: cut through it
      pages.push({ y0, y1: c, dy: start - y0, repeat });
      y0 = c;
    }
    return { pages, headTop, signBot: sign ? bot(sign) : null, signTop: sign ? rel(sign) : null };
  }

  function drawPage(ops, pg, layout, PW, PH, k) {
    const cv = typeof makeCanvas === 'function' ? makeCanvas(Math.round(PW * k), Math.round(PH * k)) : Object.assign(document.createElement('canvas'), { width: Math.round(PW * k), height: Math.round(PH * k) });
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
    // the signatures go to the foot of the last page, as on a one-page quotation
    let signDy = pg.dy;
    if (layout.signTop != null && layout.signTop >= pg.y0 - 1 && layout.signTop < pg.y1) signDy = Math.max(pg.dy, PH - PAD - layout.signBot);
    const inPage = (op, incl) => (incl ? op.cy >= pg.y0 - 0.6 && op.cy <= pg.y1 + 0.6 : op.cy >= pg.y0 && op.cy < pg.y1);
    const offsets = (op) => {
      const out = [];
      if (inPage(op, op.t === 'line' && op.horiz)) out.push(op.g === 'sign' ? signDy : pg.dy);
      if (pg.repeat && op.g === 'head') out.push(PAD - layout.headTop);
      return out;
    };
    const metrics = new Map();
    for (const pass of ['bg', 'img', 'line', 'txt']) {
      for (const op of ops) {
        if (op.t !== pass) continue;
        for (const dy of offsets(op)) {
          if (pass === 'bg') { g.fillStyle = op.c; g.fillRect(op.x * k, (op.y + dy) * k, op.w * k, op.h * k); }
          else if (pass === 'img') g.drawImage(op.el, op.x * k, (op.y + dy) * k, op.w * k, op.h * k);
          else if (pass === 'line') {
            const lw = op.lw * k;
            g.strokeStyle = op.c; g.lineWidth = lw; g.lineCap = op.dash === 'dotted' ? 'round' : 'butt';
            g.setLineDash(op.dash === 'dotted' ? [0.01, lw * 2.2] : op.dash === 'dashed' ? [lw * 3, lw * 2] : []);
            g.beginPath(); g.moveTo(op.L[0] * k, (op.L[1] + dy) * k); g.lineTo(op.L[2] * k, (op.L[3] + dy) * k); g.stroke();
          } else {
            const [st, wt, size, fam] = op.font, f = `${st} ${wt} ${size * k}px ${fam}`;
            g.font = f; g.fillStyle = op.c; g.textBaseline = 'alphabetic';
            let m = metrics.get(f);
            if (!m) {
              const t = g.measureText('กขA');
              m = t.fontBoundingBoxAscent ? [t.fontBoundingBoxAscent, t.fontBoundingBoxDescent] : [size * k * 1.068, size * k * 0.232];
              metrics.set(f, m);
            }
            const boxH = op.h * k, baseY = (op.y + dy) * k + (boxH - (m[0] + m[1])) / 2 + m[0];
            g.fillText(op.s, op.x * k, baseY);
          }
        }
      }
    }
    g.setLineDash([]);
    return cv;
  }

  // the current quotation as page canvases at the given resolution
  async function renderPages(dpi) {
    const d = D();
    await ensureFonts();
    const host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:fixed;left:-40000px;top:0;pointer-events:none;contain:layout;';
    host.innerHTML = `<div class="${sheetClass(d)}">${sheetHtml(d, true)}</div>`;
    document.body.appendChild(host);
    try {
      const sheet = host.firstElementChild;
      await Promise.all([...sheet.querySelectorAll('img')].map((im) => (im.decode ? im.decode().catch(() => {}) : null)));
      const [PW, PH] = PAGE[d.orient], k = dpi / 96;
      const layout = paginate(sheet, d.orient), ops = displayList(sheet);
      return layout.pages.map((pg) => drawPage(ops, pg, layout, PW, PH, k));
    } finally { host.remove(); }
  }

  /* ------------------------------ output ------------------------------ */
  async function pdf(forPrint = false) {
    const d = D(); if (!d) return say('ยังไม่มีใบเสนอราคา');
    const name = fileBase(d) + '.pdf';
    const handle = forPrint ? null : await pickSaveHandle(name, 'application/pdf', '.pdf', 'ไฟล์ PDF');
    if (handle === 'cancel') return;
    try {
      showBusy('กำลังสร้าง PDF...'); await nextPaint();
      const pages = await renderPages(DPI_PDF), ims = [];
      for (const cv of pages) { const im = await encodeForPdf(cv, false, 0.92); im.fullPage = true; ims.push(im); freeCanvas(cv); }
      const blob = buildPdf(ims, { paper: 'a4', marginMm: 0, dpi: DPI_PDF });
      if (forPrint) offerShare([new File([blob], name, { type: 'application/pdf' })], { note: PRINT_NOTE });
      else await writeOut(handle, blob, name);
    } catch (e) { console.error(e); say('สร้าง PDF ไม่สำเร็จ: ' + e.message, 5000); }
    finally { hideBusy(); }
  }

  async function print() {
    const d = D(); if (!d) return say('ยังไม่มีใบเสนอราคา');
    if (PRINT_VIA_PDF) return pdf(true);
    const land = d.orient === 'landscape', [wmm, hmm] = land ? [297, 210] : [210, 297], hPrint = hmm - 1;   // 1 mm shorter: no blank extra page
    const job = ++printJob;
    clearPrintArea();
    try {
      showBusy('กำลังเตรียมพิมพ์...'); await nextPaint();
      const pages = await renderPages(DPI_PDF);
      for (const cv of pages) {
        const url = URL.createObjectURL(await canvasBlob(cv, 'image/jpeg', 0.92));
        freeCanvas(cv); printUrls.push(url);
        const div = document.createElement('div'); div.className = 'print-page';
        const img = new Image(); img.src = url;
        img.style.cssText = `width:${wmm}mm;height:${hPrint}mm;max-width:none;max-height:none`;
        div.appendChild(img); els.printArea.appendChild(div);
        await img.decode();
      }
      els.printStyle.textContent = `@media print { @page { size: A4 ${land ? 'landscape' : 'portrait'}; margin: 0; }
        .print-page { width: ${wmm}mm; height: ${hPrint}mm; padding: 0; align-items: flex-start; justify-content: flex-start; } }`;
      hideBusy(); await nextPaint();
      window.print();
    } catch (e) { console.error(e); say('เตรียมพิมพ์ไม่สำเร็จ: ' + e.message); }
    finally { hideBusy(); releasePrintArea(job); }
  }

  // pictures (JPG) of the pages: what goes into LINE
  async function saveImages() {
    const d = D(); if (!d) return say('ยังไม่มีใบเสนอราคา');
    const multi = built && $id('qSheet').offsetHeight > PAGE[d.orient][1] + 1, base = fileBase(d);
    const target = multi ? await pickDirHandle() : await pickSaveHandle(base + '.jpg', 'image/jpeg', '.jpg', 'รูปภาพ');
    if (target === 'cancel') return;
    const files = [];
    try {
      showBusy('กำลังสร้างรูป...'); await nextPaint();
      const pages = await renderPages(DPI_IMG);
      for (let i = 0; i < pages.length; i++) {
        const blob = await canvasBlob(pages[i], 'image/jpeg', 0.92);
        freeCanvas(pages[i]);
        files.push(new File([blob], `${base}${pages.length > 1 ? `_หน้า${i + 1}` : ''}.jpg`, { type: 'image/jpeg' }));
      }
    } catch (e) { console.error(e); say('สร้างรูปไม่สำเร็จ: ' + e.message, 5000); return; }
    finally { hideBusy(); }
    if (target && target.kind === 'file') { await writeOut(target, files[0], files[0].name); if (files.length > 1) downloadAll(files.slice(1)); return; }
    if (target && target.kind === 'directory' && (await writeToDir(target, files))) return;
    if (navigator.canShare && navigator.canShare({ files })) offerShare(files, { images: true });
    else downloadAll(files);
  }

  return {
    enter() { build(); renderAll(); requestAnimationFrame(fitSheet); },
    hasDoc: () => !!D(),
    pdf: () => pdf(false),
    print,
    saveImages,
    renderPages,          // for testing
    get data() { return S; },
  };
})();

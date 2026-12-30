/**
 * תרתי משמע – פותר תשבצים
 * Google Apps Script web app: downloads crossword images from the public
 * Google Group "tartey_mashma", keeps them in your Google Drive, and serves
 * a page where you solve them by typing straight onto the grid.
 */
var GROUP = 'tartey_mashma';
var FOLDER_NAME = 'תרתי משמע – תשבצים';
var FIRST_RUN_DAYS = 14;

var AUTHORS = ['דקל בנו', 'יורם הרועה', 'אלון לזובסקי', 'יוסי קאופמן', 'אהרן כהן', 'איציק בלול',
  'עודד רוזן', 'שי בירמן', 'גיל לוי', 'אבישי ברג', 'ליאור ליאני', 'אורי הרשקוביץ', 'יוסי אילן',
  'אורי בן-דור וירון רחמים', 'ירון רחמים ואורי בן-דור', 'אורי בן דור וירון רחמים', 'ירון רחמים ואורי בן דור'];

function doGet() {
  return HtmlService.createTemplateFromFile('Index').evaluate()
    .setTitle('תרתי משמע – פותר')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/* ---------- storage: one JSON file + image files in a Drive folder ---------- */
function folder_() {
  var it = DriveApp.getFoldersByName(FOLDER_NAME);
  return it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER_NAME);
}
function dataFile_() {
  var f = folder_(), it = f.getFilesByName('data.json');
  return it.hasNext() ? it.next() : f.createFile('data.json', JSON.stringify({ puzzles: {}, seen: [], deleted: [], progress: {}, tpl: {}, lastSync: null }), 'application/json');
}
function load_() {
  var txt = dataFile_().getBlob().getDataAsString('UTF-8'), d = {};
  try { d = txt ? JSON.parse(txt) : {}; } catch (e) { d = {}; }
  d.lastSync = d.lastSync || null;
  d.puzzles = d.puzzles || {}; d.seen = d.seen || []; d.deleted = d.deleted || []; d.progress = d.progress || {}; d.tpl = d.tpl || {};
  return d;
}
function save_(d) { dataFile_().setContent(JSON.stringify(d)); }
function withLock_(fn) {
  var lock = LockService.getScriptLock(); lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ---------- API used by the page ---------- */
function getState() {
  var d = load_();
  var list = Object.keys(d.puzzles).map(function (k) {
    var p = JSON.parse(JSON.stringify(d.puzzles[k])); p.hasImage = !!p.fileId; delete p.fileId; return p;
  });
  return { puzzles: list, progress: d.progress, tpl: d.tpl, lastSync: d.lastSync };
}

function getImage(id) {
  // which Drive file holds the picture is kept for 6 hours in the script's quick cache: a library coming in picture
  // after picture then reads the big shared file once, not once for every picture
  var cache = CacheService.getScriptCache(), fid = cache.get('f:' + id);
  if (fid) { try { return imageData_(fid); } catch (e) { } }
  var d = load_(), p = d.puzzles[id];
  if (!p || !p.fileId) return null;
  var all = {}, n = 0;
  Object.keys(d.puzzles).forEach(function (k) {
    var q = d.puzzles[k]; if (!q || !q.fileId) return;
    all['f:' + k] = q.fileId;
    if (++n % 200 === 0) { try { cache.putAll(all, 21600); } catch (e) { } all = {}; }
  });
  try { cache.putAll(all, 21600); } catch (e) { }
  return imageData_(p.fileId);
}
function imageData_(fid) {
  var b = DriveApp.getFileById(fid).getBlob();
  return 'data:' + b.getContentType() + ';base64,' + Utilities.base64Encode(b.getBytes());
}

/** Small previews for the library cards: {id: dataUrl|''} */
function getThumbs(ids) {
  var d = load_(), out = {};
  (ids || []).forEach(function (id) {
    var p = d.puzzles[id]; out[id] = '';
    if (!p || !p.fileId) return;
    try {
      var t = DriveApp.getFileById(p.fileId).getThumbnail();
      if (t) out[id] = 'data:' + (t.getContentType() || 'image/png') + ';base64,' + Utilities.base64Encode(t.getBytes());
    } catch (e) {}
  });
  return out;
}

/* handwriting: one small JSON file per puzzle, so data.json stays small */
function inkFile_(id, create) {
  var f = folder_(), it = f.getFilesByName('ink-' + id + '.json');
  if (it.hasNext()) return it.next();
  return create ? f.createFile('ink-' + id + '.json', '{"s":[]}', 'application/json') : null;
}
function getInk(id) { var f = inkFile_(id, false); return f ? f.getBlob().getDataAsString('UTF-8') : ''; }
function saveInk(id, json) { inkFile_(id, true).setContent(json); return true; }

function saveProgress(id, state) {
  return withLock_(function () { var d = load_(); d.progress[id] = state; save_(d); return true; });
}
function saveTemplate(key, t) {
  return withLock_(function () { var d = load_(); d.tpl[key] = t; save_(d); return true; });
}

function deletePuzzle(id) {
  return withLock_(function () {
    var d = load_(), p = d.puzzles[id];
    if (p && p.fileId) { try { DriveApp.getFileById(p.fileId).setTrashed(true); } catch (e) {} }
    try { var inf = inkFile_(id, false); if (inf) inf.setTrashed(true); } catch (e) {}
    delete d.puzzles[id]; delete d.progress[id];
    if (d.deleted.indexOf(id) < 0) d.deleted.push(id);
    save_(d); return true;
  });
}

/** Image chosen on the device (data URL) – for a puzzle without an image, or a new one. */
function uploadImage(id, name, dataUrl) {
  return withLock_(function () {
    var d = load_(), m = dataUrl.match(/^data:([^;]+);base64,(.*)$/);
    if (!m) throw new Error('bad image');
    var blob = Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], name || (id + '.jpg'));
    var p = id && d.puzzles[id];
    if (!p) {
      id = 'u-' + new Date().getTime().toString(36);
      p = parseSubject_(String(name || '').replace(/\.[a-z]+$/i, '').replace(/[-_]/g, ' '));
      p.id = id; p.images = []; p.thread = ''; p.added = new Date().toISOString();
      d.puzzles[id] = p;
    }
    p.fileId = folder_().createFile(blob).getId();
    save_(d); return id;
  });
}

/** Download everything posted since the last sync. Returns {added, failed, errors}. */
function sync() {
  var d = load_(), base = 'https://groups.google.com';
  var html = fetchText_(base + '/g/' + GROUP);
  var ids = [], re = new RegExp('/g/' + GROUP + '/c/([A-Za-z0-9_-]{6,})', 'g'), m;
  while ((m = re.exec(html))) if (ids.indexOf(m[1]) < 0) ids.push(m[1]);
  if (!ids.length) throw new Error('לא נמצאו שרשורים בעמוד הקבוצה');
  var first = !d.lastSync, cutoff = new Date(Date.now() - FIRST_RUN_DAYS * 864e5).toISOString().slice(0, 10);
  var added = 0, failed = 0, errors = [], start = Date.now();
  for (var i = 0; i < ids.length; i++) {
    var id = ids[i];
    if (d.seen.indexOf(id) >= 0 || d.deleted.indexOf(id) >= 0 || d.puzzles[id]) continue;
    if (Date.now() - start > 4.5 * 60 * 1000) { errors.push('הזמן נגמר – לחצו שוב כדי להמשיך'); break; }
    try {
      var t = fetchText_(base + '/g/' + GROUP + '/c/' + id);
      var subject = subjectOf_(t);
      var p = parseSubject_(subject);
      if (first && p.date && p.date < cutoff) { d.seen.push(id); continue; }
      var imgs = attachments_(t, /\.(jpe?g|png)$/i), pdfs = attachments_(t, /\.pdf$/i);
      p.id = id; p.subject = subject; p.thread = base + '/g/' + GROUP + '/c/' + id;
      p.images = imgs.reverse(); // a later reply (better quality) first
      p.pdf = pdfs[0] || '';
      p.added = new Date().toISOString();
      for (var k = 0; k < p.images.length && !p.fileId; k++) {
        try {
          var r = UrlFetchApp.fetch(p.images[k], { muteHttpExceptions: true, followRedirects: true });
          var ct = String(r.getHeaders()['Content-Type'] || r.getHeaders()['content-type'] || '');
          if (r.getResponseCode() === 200 && /image\//.test(ct)) {
            p.fileId = folder_().createFile(r.getBlob().setName(id + '.jpg')).getId();
          }
        } catch (e) { errors.push(String(e)); }
      }
      if (!p.fileId) failed++;
      d.puzzles[id] = p; d.seen.push(id); added++;
    } catch (e) { errors.push(id + ': ' + e); }
  }
  d.lastSync = new Date().toISOString();
  withLock_(function () { var cur = load_(); cur.puzzles = Object.assign(cur.puzzles, d.puzzles); cur.seen = d.seen; cur.lastSync = d.lastSync; save_(cur); });
  return { added: added, failed: failed, errors: errors.slice(0, 5) };
}

/* ---------- helpers ---------- */
function fetchText_(url) {
  var r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, headers: { 'Accept-Language': 'he,en;q=0.8' } });
  if (r.getResponseCode() !== 200) throw new Error('HTTP ' + r.getResponseCode() + ' ' + url);
  return r.getContentText('UTF-8');
}
function decode_(s) {
  return s.replace(/\\u0026/g, '&').replace(/\\u003d/g, '=').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}
function subjectOf_(html) {
  var m = html.match(/<meta property="og:title" content="([^"]*)"/) || html.match(/<title>([^<]*)<\/title>/);
  var s = m ? decode_(m[1]) : '';
  return s.replace(/\s*[-–]\s*Google (Groups|קבוצות)\s*$/i, '').replace(/\s*-\s*קבוצות Google\s*$/, '').trim();
}
function attachments_(html, ext) {
  var re = new RegExp('(?:https://groups\\.google\\.com)?/group/' + GROUP + '/attach/[0-9a-f]+/[^"\'<>\\s\\\\]+', 'gi'), m, out = [];
  var txt = decode_(html);
  while ((m = re.exec(txt))) {
    var u = m[0]; if (u.charAt(0) === '/') u = 'https://groups.google.com' + u;
    if (!ext.test(u.split('?')[0])) continue;
    if (!/\?part=/.test(u)) continue;
    var key = u.replace(/&view=1$/, '');
    if (!out.some(function (x) { return x.replace(/&view=1$/, '') === key; })) out.push(u);
  }
  return out;
}
var MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
function parseSubject_(subject) {
  var s = String(subject || '').replace(/\s+/g, ' ').trim(), p = { kind: 'היגיון', author: '', pub: '', title: s, date: '', dateLabel: '' };
  var dm = s.match(/(\d{1,2})[\/.\- ](\d{1,2})[\/.\- ](\d{2,4})/), head = s;
  if (dm) {
    var y = dm[3].length === 2 ? '20' + dm[3] : dm[3];
    p.date = y + '-' + ('0' + dm[2]).slice(-2) + '-' + ('0' + dm[1]).slice(-2);
    head = s.slice(0, dm.index);
  } else {
    var mm = s.match(new RegExp('(' + MONTHS.join('|') + ')\\S*\\s+(\\d{2})'));
    if (mm) { p.dateLabel = mm[0].replace(/\./g, ''); head = s.slice(0, mm.index); }
    p.date = new Date().toISOString().slice(0, 10);
  }
  head = head.replace(/^(תשבץ\s+)?היגיון\s*/, '').replace(/\s+מאת\s+/, ' ').trim();
  for (var i = 0; i < AUTHORS.length; i++) {
    var ai = head.indexOf(AUTHORS[i]); if (ai >= 0) { p.author = AUTHORS[i]; head = (ai > 0 ? head.slice(0, ai) : head.replace(AUTHORS[i], '')).trim(); break; }
  }
  if (!p.author) { var w = head.split(' '); if (w.length >= 3) { p.author = w.slice(-2).join(' '); head = w.slice(0, -2).join(' '); } }
  if (/ירון רחמים/.test(p.author)) p.author = 'אורי בן-דור וירון רחמים';
  p.author = authorOf_(p, s);
  p.title = head || (p.dateLabel ? 'תשבץ היגיון – ' + p.dateLabel : 'תשבץ היגיון');
  p.pub = head.replace(/\s*\d+$/, '').trim() || (p.dateLabel ? 'חודשי' : '');
  return p;
}

/** Run this once from the editor to check the group can be read (see Logs). */
function testSync() { Logger.log(JSON.stringify(sync())); }

/* ======================= answers from 14across.co.il ======================= */
var SITE = 'https://www.14across.co.il/';

function absUrl_(u, base) {
  u = decode_(u.trim());
  if (/^https?:\/\//i.test(u)) return u;
  if (u.charAt(0) === '/') return SITE.replace(/\/$/, '') + u;
  if (u.charAt(0) === '?') return (base || SITE).replace(/[?#].*$/, '') + u;   // "?crossword=61&date=…" stays on the same page
  var b = (base || SITE).replace(/[?#].*$/, ''); b = b.slice(0, b.lastIndexOf('/') + 1);
  return b + u;
}
function jarFetch_(jar, url, opt) {
  opt = opt || {};
  for (var hop = 0; hop < 6; hop++) {
    var o = { muteHttpExceptions: true, followRedirects: false, method: opt.method || 'get', headers: { 'Accept-Language': 'he', 'User-Agent': 'Mozilla/5.0' } };
    if (opt.payload) o.payload = opt.payload;
    var ck = Object.keys(jar).map(function (k) { return k + '=' + jar[k]; }).join('; ');
    if (ck) o.headers.Cookie = ck;
    var r = UrlFetchApp.fetch(url, o), h = r.getAllHeaders(), sc = h['Set-Cookie'] || h['set-cookie'];
    if (sc) [].concat(sc).forEach(function (c) { var m = String(c).match(/^([^=;]+)=([^;]*)/); if (m) jar[m[1].trim()] = m[2]; });
    var code = r.getResponseCode();
    if (code >= 300 && code < 400 && (h.Location || h.location)) { url = absUrl_(String(h.Location || h.location), url); opt = {}; continue; }
    return { url: url, code: code, html: r.getContentText('UTF-8') };
  }
  throw new Error('too many redirects');
}
function attr_(s, name) { var m = s.match(new RegExp('\\b' + name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i')); return m ? decode_(m[2] || m[3] || m[4] || '') : ''; }
function text_(h) { return decode_(h.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')).replace(/&nbsp;/g, ' ').replace(/[ \t]+/g, ' '); }
// letters without matres lectionis, final forms folded – for fuzzy name matching
function fold_(s) { return String(s || '').replace(/[ךםןףץ]/g, function (c) { return 'כמנפצ'['ךםןףץ'.indexOf(c)]; }).replace(/[יו"'״׳]/g, '').replace(/[\-,.()\/]/g, ' ').replace(/\s+/g, ' ').trim(); }

function forms_(html, base) {
  var out = [], re = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi, m;
  while ((m = re.exec(html))) {
    var f = { action: absUrl_(attr_(m[1], 'action') || base, base), method: (attr_(m[1], 'method') || 'get').toLowerCase(), fields: {}, selects: [] }, im, sm;
    var ir = /<input\b([^>]*)>/gi; while ((im = ir.exec(m[2]))) { var t = attr_(im[1], 'type').toLowerCase(), n = attr_(im[1], 'name'); if (n && t !== 'submit' && t !== 'button') f.fields[n] = attr_(im[1], 'value'); }
    var sr = /<select\b([^>]*)>([\s\S]*?)<\/select>/gi;
    while ((sm = sr.exec(m[2]))) {
      var sel = { name: attr_(sm[1], 'name'), options: [] }, om, or = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
      while ((om = or.exec(sm[2]))) { var txt = text_(om[2]).trim(), v = /\bvalue\s*=/i.test(om[1]) ? attr_(om[1], 'value') : txt; sel.options.push({ value: v, text: txt }); }
      f.selects.push(sel);
    }
    out.push(f);
  }
  return out;
}
function submit_(jar, f, extra) {
  var data = {}; Object.keys(f.fields).forEach(function (k) { data[k] = f.fields[k]; }); Object.keys(extra).forEach(function (k) { data[k] = extra[k]; });
  if (f.method === 'post') return jarFetch_(jar, f.action, { method: 'post', payload: data });
  var q = Object.keys(data).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(data[k]); }).join('&');
  return jarFetch_(jar, f.action + (f.action.indexOf('?') >= 0 ? '&' : '?') + q);
}
var WEEKDAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
// setters whose puzzle has its own name on 14across, e.g. אורי בן־דור וירון רחמים → "גלריה"
var ALIASES_ = [
  { re: /בן[\s\-־]*דור|ירון\s+רחמים/, name: 'גלריה' }
];
function scoreOption_(opt, p) {
  var STOP = ['הגנ', 'תשבצ', 'תשבצ', 'מאת', 'ענק'];
  var tk = function (x) { return fold_(x).split(' ').filter(function (t) { return t.length > 1 && STOP.indexOf(t) < 0; }); };
  var raw = [p.title, p.pub, p.author, p.subject].join(' ');
  ALIASES_.forEach(function (al) { if (al.re.test(raw)) raw += ' ' + al.name; });   // puzzles the site lists under another name
  var o = tk(opt.text.replace(/\(.*?\)/g, ' ').replace(/יום\s+\S+/g, ' ')), hay = tk(raw), au = tk(p.author);
  if (!o.length) return -1;
  // the option's own name (everything that is not our setter's name) must share a word with our puzzle
  var own = o.filter(function (t) { return au.indexOf(t) < 0; });
  if (own.length && !own.some(function (t) { return t.length > 2 && hay.indexOf(t) >= 0; })) return 0;
  var s = 0; o.forEach(function (t) { if (hay.indexOf(t) >= 0) s += t.length; });
  if (/יום\s/.test(opt.text) && p.date) {           // e.g. "ידיעות יום רביעי"
    var wd = WEEKDAYS[new Date(p.date + 'T12:00:00').getDay()];
    s += opt.text.indexOf('יום ' + wd) >= 0 ? 6 : -20;
  }
  var dm = opt.text.match(/\((מ|עד)-?\s*(\d{1,2})\/(\d{1,2})\/(\d{2,4})\)/);   // "(מ-8/10/26)" / "(עד 1/10/26)"
  if (dm && p.date) {
    var y = dm[4].length === 2 ? '20' + dm[4] : dm[4], d = y + '-' + ('0' + dm[3]).slice(-2) + '-' + ('0' + dm[2]).slice(-2);
    s += (dm[1] === 'מ' ? p.date >= d : p.date <= d) ? 3 : -20;
  }
  return s;
}
function gotoDate_(jar, page, dd) {
  var lm = page.html.match(new RegExp('<a\\b([^>]*)>\\s*' + dd.replace(/\//g, '\\/') + '\\s*</a>'));
  if (lm) return jarFetch_(jar, absUrl_(attr_(lm[1], 'href'), page.url));
  var df = forms_(page.html, page.url).filter(function (x) { return x.selects.some(function (s) { return s.options.some(function (o) { return o.text.indexOf(dd) >= 0; }); }); })[0];
  if (!df) return null;
  var ds = df.selects.filter(function (s) { return s.options.some(function (o) { return o.text.indexOf(dd) >= 0; }); })[0], dop = ds.options.filter(function (o) { return o.text.indexOf(dd) >= 0; })[0], ex = {};
  if (/^https?:|\.php/.test(dop.value)) return jarFetch_(jar, absUrl_(dop.value, page.url));
  ex[ds.name] = dop.value; return submit_(jar, df, ex);
}
// the site's issue of the same week as `want`, only when the dates it lists for this puzzle are a week apart
function weeklyNear_(html, want) {
  var t = text_(html), re = /(\d{1,2})\/(\d{1,2})\/(\d{4})/g, m, ds = {};
  while ((m = re.exec(t))) ds[m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2)] = 1;
  var day = function (x) { return Date.parse(x + 'T12:00:00Z') / 864e5; }, list = Object.keys(ds).sort();
  if (list.length < 3) return '';
  var gaps = []; for (var i = 1; i < list.length; i++) gaps.push(day(list[i]) - day(list[i - 1]));
  gaps.sort(function (a, b) { return a - b; }); if (gaps[gaps.length >> 1] < 6) return '';
  // the first issue on the site after the puzzle's date, up to 3 days later (the next week's issue is another puzzle);
  // failing that, the day before (the group sometimes posts a puzzle a day after the paper's date)
  var w = day(want), best = '', bd = 99;
  list.forEach(function (x) { var d = day(x) - w, r = d >= 0 && d <= 3 ? d : d === -1 ? 4 : 99; if (r < bd) { bd = r; best = x; } });
  return best;
}
function ddmmyyyy_(iso) { var a = iso.split('-'); return a[2] + '/' + a[1] + '/' + a[0]; }
function headingDate_(html) {
  var t = text_(html), m = t.match(/פתרונות לתשבץ[^\n]{0,160}?(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2) : '';
}
/** The first explanation the site holds for one answer ("ההסבר/ים שהתקבלו עד כה: • נשמע: עב אדון") – '' when none. */
function explain_(seg) {
  var m = seg.match(/<div[^>]*help-text[^>]*>([\s\S]*)$/i), part = m ? m[1] : seg;
  var li = part.match(/<li\b[^>]*>([\s\S]*?)<\/li>/i), t = '';
  if (li) t = text_(li[1]);
  else {
    var all = text_(part), k = all.indexOf('שהתקבלו עד כה');
    if (k < 0) return '';
    t = all.slice(k + 'שהתקבלו עד כה'.length).replace(/^\s*:/, '').split('\n').map(function (x) { return x.trim(); }).filter(function (x) { return x && !/שגוי|לחצו|הוספ/.test(x); })[0] || '';
  }
  t = t.replace(/^[\s•·\-*]+/, '').replace(/\s+/g, ' ').trim();
  return /[א-ת]/.test(t) ? t.slice(0, 400) : '';
}
function parseAnswers_(html) {
  var out = { h: {}, v: {}, x: { h: {}, v: {} } }, re = /(\d{1,3})(?:\s|&nbsp;|&#160;|<[^>]{0,80}>)*(מאוזן|מאונך)(?:\s|&nbsp;|&#160;|<[^>]{0,80}>)*:/g, hits = [], m, t = html.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  while ((m = re.exec(t))) hits.push({ n: m[1], d: m[2] === 'מאוזן' ? 'h' : 'v', i: m.index, e: re.lastIndex });
  hits.forEach(function (h, k) {
    var seg = t.slice(h.e, k + 1 < hits.length ? hits[k + 1].i : h.e + 600);
    var ex = explain_(seg); if (ex) out.x[h.d][h.n] = ex;
    // 14across keeps each answer in <span class='actual-answer' data-content='…'>
    var dc = seg.match(/class\s*=\s*['"]actual-answer['"][^>]*data-content\s*=\s*(['"])([^'"]*)\1/) || seg.match(/data-content\s*=\s*(['"])([^'"]*)\1/) || seg.match(/\boriginal\s*=\s*(['"])([^'"]*)\1/);
    if (dc && /[א-ת]/.test(dc[2])) { out[h.d][h.n] = decode_(dc[2]).trim(); return; }
    seg = seg.replace(/<div[^>]*help-text[\s\S]*$/i, '');
    var cut = seg.search(/נשמח אם|<\/(td|li|p|div)>\s*<(td|li|p|div)[^>]*>\s*\d{1,3}\s*(מאוזן|מאונך)/); if (cut > 0) seg = seg.slice(0, cut);
    var txt = text_(seg).replace(/לחצו לפתרון|הפתרון שגוי\?|הסבר|תיקון|מחיקה|\|/g, ' ').split('\n').map(function (x) { return x.trim(); }).filter(Boolean)[0] || '';
    txt = txt.replace(/\s+/g, ' ').trim();
    if (txt && /[א-ת]/.test(txt) && txt.length < 60) out[h.d][h.n] = txt;
  });
  return out;
}

/** Answers for one of our puzzles: {ok, h:{num:answer}, v:{...}, date, title, url, msg} – cached for 3 hours. */
function getAnswers(id, force, wantX) {
  var d = load_(), p = d.puzzles[id];
  if (!p) return { ok: false, msg: 'התשבץ לא נמצא' };
  var c = p.answers;
  // a published solution does not change: once found it is kept for good (v2: older saved answers may be from another date)
  // (explanations are added on the site over time: asked for, they are read again when 6 hours old)
  if (!force && c && c.ok && c.ver === 2 && (!wantX || (c.x && Date.now() - (c.xAt || 0) < 6 * 3600e3))) return c;
  var res;
  try { res = fetchAnswers_(p); } catch (e) { res = { ok: false, msg: 'שגיאה בפנייה לאתר: ' + e }; }
  res.at = Date.now(); res.ver = 2;
  // a fresh look that finds nothing keeps the answers already saved – and when explanations were asked for, they are
  // read straight from the page those answers came from (the site's list may no longer reach it, or failed just now)
  if (!res.ok && c && c.ok && c.ver === 2) {
    if (wantX && c.url) try {
      var px = parseAnswers_(jarFetch_({}, c.url).html);
      if (px && px.x) { c.x = px.x; c.xAt = Date.now(); withLock_(function () { var cur = load_(); if (cur.puzzles[id]) { cur.puzzles[id].answers = c; save_(cur); } }); }
    } catch (e) { }
    if (!c.x) c.x = { h: {}, v: {} };
    return c;
  }
  withLock_(function () { var cur = load_(); if (cur.puzzles[id]) { cur.puzzles[id].answers = res; save_(cur); } });
  return res;
}
function fetchAnswers_(p) {
  var jar = {}, start = jarFetch_(jar, SITE + 'answers.php');
  var fs = forms_(start.html, start.url).filter(function (f) { return f.selects.some(function (s) { return s.options.length > 5; }); });
  if (!fs.length) return { ok: false, msg: 'לא נמצאה רשימת התשבצים באתר' };
  var f = fs[0], sel = f.selects.filter(function (s) { return s.options.length > 5; })[0];
  var best = null, bs = 0;
  sel.options.forEach(function (o) { var s = scoreOption_(o, p); if (s > bs) { bs = s; best = o; } });
  if (!best || bs < 3) return { ok: false, msg: 'התשבץ הזה לא נמצא ברשימה של האתר' };
  var extra = {}; extra[sel.name] = best.value;
  var page = submit_(jar, f, extra), want = p.date || '';
  var hd = headingDate_(page.html);
  if (want && hd && hd !== want && !p.dateLabel) {
    // follow the link (or the date list) for the puzzle's own date
    var dd = ddmmyyyy_(want), pg = gotoDate_(jar, page, dd), hd2 = pg ? headingDate_(pg.html) : '';
    if (pg && (!hd2 || hd2 === want)) { page = pg; hd = hd2 || want; }
    else {
      // a weekly puzzle the site lists under a later day of the same week: if the site lists this puzzle once a
      // week, its next issue (up to 3 days later) is the same puzzle
      var near = weeklyNear_(page.html, want);
      if (!near) return { ok: false, msg: 'באתר אין עדיין פתרונות לתאריך ' + dd, title: best.text };
      if (near !== hd) { pg = gotoDate_(jar, page, ddmmyyyy_(near)); if (!pg) return { ok: false, msg: 'באתר אין עדיין פתרונות לתאריך ' + dd, title: best.text }; page = pg; }
      hd = near;
    }
  }
  // "להצגת כל הפתרונות לחצו כאן"
  var all = page.html.match(/להצגת כל הפתרונות[\s\S]{0,300}?<a\b([^>]*)>/);
  var first = parseAnswers_(page.html);   // keep what this page already shows, in case the full list misses a direction
  var ans = { h: {}, v: {} }, xs = { h: {}, v: {} }, add = function (x) { ['h', 'v'].forEach(function (d) { Object.keys(x[d]).forEach(function (n) { if (!ans[d][n]) ans[d][n] = x[d][n]; }); Object.keys((x.x || {})[d] || {}).forEach(function (n) { if (!xs[d][n]) xs[d][n] = x.x[d][n]; }); }); };
  if (all) {
    var href = attr_(all[1], 'href');
    if (href && !/^javascript:|^#/i.test(href)) {
      // "?crossword=…" links: the full list (both directions) has always come from the site's main address,
      // so read that first and the same address under answers.php as well
      var urls = [absUrl_(href, page.url)];
      if (href.trim().charAt(0) === '?') urls.unshift(SITE.replace(/\/$/, '') + '/' + href.trim());
      urls.forEach(function (u, k) { try { var pg = jarFetch_(jar, u); add(parseAnswers_(pg.html)); if (!k) page = pg; } catch (e) { } });
    }
  }
  add(first);
  var n = Object.keys(ans.h).length + Object.keys(ans.v).length;
  return { ok: n > 0, h: ans.h, v: ans.v, x: xs, xAt: Date.now(), date: hd, title: best.text, url: page.url, msg: n ? '' : 'עדיין אין פתרונות באתר לתשבץ הזה' };
}

/** Run from the editor: answers for every puzzle by בן־דור/רחמים (change the word to check another setter). */
function testFind() {
  var word = 'רחמים', d = load_();
  Object.keys(d.puzzles).forEach(function (id) { var p = d.puzzles[id]; if ([p.title, p.pub, p.author].join(' ').indexOf(word) < 0) return;
    var r = getAnswers(id, true); Logger.log(p.date + ' | ' + p.title + ' → ' + JSON.stringify({ ok: r.ok, msg: r.msg, date: r.date, across: Object.keys(r.h || {}).length, down: Object.keys(r.v || {}).length, url: r.url })); });
}
/** Run from the editor: shows what the site sends for the Galeria page – where "מאונך" appears and what follows it. */
function debugDown() {
  var jar = {}, start = jarFetch_(jar, SITE + 'answers.php');
  var f = forms_(start.html, start.url).filter(function (f) { return f.selects.some(function (s) { return s.options.length > 5; }); })[0];
  var sel = f.selects.filter(function (s) { return s.options.length > 5; })[0], o = sel.options.filter(function (o) { return o.text.indexOf('גלריה') >= 0; })[0], ex = {};
  ex[sel.name] = o.value; var page = submit_(jar, f, ex);
  var show = function (label, pg) {
    var h = pg.html, i = h.indexOf('מאונך');
    Logger.log(label + ' ' + pg.url + ' | אורך ' + h.length + ' | מאוזן×' + (h.split('מאוזן').length - 1) + ' מאונך×' + (h.split('מאונך').length - 1));
    if (i >= 0) Logger.log(h.slice(Math.max(0, i - 300), i + 500));
  };
  show('עמוד', page);
  var all = page.html.match(/להצגת כל הפתרונות[\s\S]{0,300}?<a\b([^>]*)>/);
  if (all) { var href = attr_(all[1], 'href'); Logger.log('קישור כל הפתרונות: ' + href);
    show('ראשי', jarFetch_(jar, SITE.replace(/\/$/, '') + '/' + href.replace(/^\//, '')));
    show('יחסי', jarFetch_(jar, absUrl_(href, page.url))); }
  var r = parseAnswers_(page.html); Logger.log('בעמוד: מאוזן ' + Object.keys(r.h).length + ', מאונך ' + Object.keys(r.v).length);
}
/** Run from the editor: a table of the newest puzzles – the puzzle's date against the date of the answers found on the
 *  site, and which have none. Writes a new Google Sheet (its link is in the log). Change HOW_MANY to check more. */
function answersReport() {
  var HOW_MANY = 40, d = load_(), t0 = Date.now();
  var ids = Object.keys(d.puzzles).sort(function (a, b) { return (d.puzzles[b].date || '').localeCompare(d.puzzles[a].date || ''); }).slice(0, HOW_MANY);
  var rows = [['תאריך התשבץ', 'כותרת', 'כותב', 'עיתון', 'תאריך הפתרון באתר', 'יש פתרון?', 'הפרש בימים', 'מאוזן', 'מאונך', 'השם באתר', 'הודעה']];
  var day = function (x) { return x ? Date.parse(x + 'T12:00:00Z') / 864e5 : NaN; };
  ids.forEach(function (id) {
    var p = d.puzzles[id], r;
    if (Date.now() - t0 > 300e3) { rows.push([p.date || '', p.title || '', p.author || '', p.pub || '', '', '', '', '', '', '', 'לא נבדק – נגמר הזמן']); return; }
    try { r = getAnswers(id, false); } catch (e) { r = { ok: false, msg: String(e) }; }
    var df = r.date && p.date ? day(r.date) - day(p.date) : '';
    rows.push([p.date || '', p.title || '', p.author || '', p.pub || '', r.date || '', r.ok ? 'כן' : 'לא', df === '' || isNaN(df) ? '' : df,
      Object.keys(r.h || {}).length, Object.keys(r.v || {}).length, r.title || '', r.msg || '']);
  });
  var ss = SpreadsheetApp.create('תרתי משמע – דוח פתרונות ' + Utilities.formatDate(new Date(), 'Asia/Jerusalem', 'dd/MM/yyyy HH:mm'));
  var sh = ss.getSheets()[0]; sh.setRightToLeft(true);
  sh.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  sh.getRange(1, 1, 1, rows[0].length).setFontWeight('bold'); sh.setFrozenRows(1);
  for (var i = 2; i <= rows.length; i++) if (rows[i - 1][5] === 'לא') sh.getRange(i, 1, 1, rows[0].length).setBackground('#fde2e2');
  sh.autoResizeColumns(1, rows[0].length);
  Logger.log('הדוח: ' + ss.getUrl());
}
/** Run from the editor: the explanations found for the newest puzzles (see the log). */
function explainReport() {
  var d = load_(), ids = Object.keys(d.puzzles).sort(function (a, b) { return String(d.puzzles[b].date).localeCompare(String(d.puzzles[a].date)); });
  ids.slice(0, 3).forEach(function (id) { var r = getAnswers(id, true, true); Logger.log(d.puzzles[id].title + ' → ' + JSON.stringify(r.x || {}).slice(0, 800)); });
}
/** Run from the editor to check the answers for the newest puzzle (see the log). */
function testAnswers() {
  var d = load_(), ids = Object.keys(d.puzzles).sort(function (a, b) { return (d.puzzles[b].date || '').localeCompare(d.puzzles[a].date || ''); });
  ids.slice(0, 3).forEach(function (id) { var r = getAnswers(id, true); Logger.log(d.puzzles[id].title + ' | ' + d.puzzles[id].author + ' → ' + JSON.stringify(r).slice(0, 600)); });
}

/* =====================================================================
   API for the app on GitHub Pages (deploy as: execute as me, access: anyone)
   Each user is identified by a private code made on their device and keeps
   their own library: what they downloaded, deleted, solved and wrote.
   Images that were already downloaded once are reused from a shared cache.
   ===================================================================== */
function doPost(e) {
  var out;
  try {
    var q = JSON.parse(e.postData.contents || '{}'), fn = API_[q.action];
    if (!fn) throw new Error('unknown action');
    if (q.action !== 'ping' && !/^[a-z0-9]{8,32}$/.test(q.code || '')) throw new Error('bad code');
    if (q.action !== 'ping' && q.action !== 'register') auth_(q);
    out = { ok: true, data: fn(q) };
  } catch (err) { out = { ok: false, error: String(err && err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function usersFolder_() {
  var f = folder_(), it = f.getFoldersByName('users');
  return it.hasNext() ? it.next() : f.createFolder('users');
}
function userFile_(code) {
  var f = usersFolder_(), it = f.getFilesByName(code + '.json');
  return it.hasNext() ? it.next() : f.createFile(code + '.json', JSON.stringify({ name: '', lib: {}, seen: [], deleted: [], progress: {}, tpl: {}, lastSync: null }), 'application/json');
}
function loadUser_(code) {
  var t = userFile_(code).getBlob().getDataAsString('UTF-8'), u = {};
  try { u = JSON.parse(t || '{}'); } catch (e) { u = {}; }
  u.lib = u.lib || {}; u.seen = u.seen || []; u.deleted = u.deleted || []; u.progress = u.progress || {}; u.tpl = u.tpl || {};
  return u;
}
function saveUser_(code, u) { userFile_(code).setContent(JSON.stringify(u)); }
/** run once from the script editor (pick "fixDate2028", Run): the puzzle posted as "17/12/28" gets 17/12/26.
    Only the shared pool changes – every library takes its dates from there */
function fixDate2028() {
  var d = load_(), n = 0;
  Object.keys(d.puzzles).forEach(function (id) { if (d.puzzles[id] && d.puzzles[id].date === '2028-12-17') { d.puzzles[id].date = '2026-12-17'; n++; } });
  if (n) save_(d);
  Logger.log('תוקנו ' + n);
}
/** run from the script editor (pick "purgeOld", Run): puzzles older than PURGE_WEEKS leave the server – the image goes
    to the Drive trash (30 days to restore) and the puzzle leaves the shared pool, so it is no longer offered to anyone.
    Devices that already have a puzzle keep it with its solution. Stops after 4 minutes: if the log says so, Run again */
var PURGE_WEEKS = 8;
function purgeOld() {
  var cut = new Date(Date.now() - PURGE_WEEKS * 7 * 864e5).toISOString().slice(0, 10), d = load_(), gone = [], left = 0, start = Date.now();
  Object.keys(d.puzzles).forEach(function (id) {
    var p = d.puzzles[id], day = p && (p.date || String(p.added || '').slice(0, 10));
    if (!p || !day || day >= cut) return;
    if (Date.now() - start > 4 * 60 * 1000) { left++; return; }
    if (p.fileId) { try { DriveApp.getFileById(p.fileId).setTrashed(true); } catch (e) { } }
    gone.push(id);
  });
  if (gone.length) withLock_(function () {
    var cur = load_();
    gone.forEach(function (id) { delete cur.puzzles[id]; if (cur.seen.indexOf(id) < 0) cur.seen.push(id); });
    save_(cur);
  });
  Logger.log('נמחקו ' + gone.length + ' תשבצים מלפני ' + cut + (left ? ' · נשארו עוד ' + left + ' – להריץ שוב' : ''));
}
/** run once from the script editor (pick "removeNoImage", Run): posts that were taken as puzzles but have no picture
    at all (a question, a plain message) leave the shared pool and every user's library – the devices drop them at
    their next refresh. Puzzles whose picture exists are not touched */
function removeNoImage() {
  var d = load_(), bad = {}, nu = 0, n = 0;
  Object.keys(d.puzzles).forEach(function (id) { var p = d.puzzles[id]; if (p && !p.fileId && Array.isArray(p.images) && !p.images.length) bad[id] = 1; });
  var it = usersFolder_().getFiles();
  while (it.hasNext()) {
    var file = it.next(), m = file.getName().match(/^(?!ink-|notes-)(.+)\.json$/); if (!m) continue;   // (ink and notes files sit there too)
    try { if (!/"lib"/.test(file.getBlob().getDataAsString('UTF-8'))) continue; } catch (e) { continue; }
    withLock_(function () {
      var u = loadUser_(m[1]), ch = 0;
      Object.keys(u.lib).forEach(function (id) {
        var p = u.lib[id];
        if (bad[id] || (!d.puzzles[id] && p && Array.isArray(p.images) && !p.images.length)) { bad[id] = 1; delete u.lib[id]; delete u.progress[id]; if (u.seen.indexOf(id) < 0) u.seen.push(id); ch++; }
      });
      if (ch) { saveUser_(m[1], u); nu++; n += ch; }
    });
  }
  var ids = Object.keys(bad);
  if (ids.length) withLock_(function () { var cur = load_(); ids.forEach(function (id) { delete cur.puzzles[id]; if (cur.seen.indexOf(id) < 0) cur.seen.push(id); }); save_(cur); });
  Logger.log('הוסרו ' + ids.length + ' פוסטים בלי תמונה · מ-' + nu + ' משתמשים (' + n + ' רשומות)');
}
/** run from the script editor (pick "undoLastDelete" and press Run): the puzzle the owner removed last counts as
    never downloaded, so the next "הורד" brings it again. Only the owner's own library is touched */
function undoLastDelete() {
  var code = 'u350066db79557ce59fb7b9c', u = loadUser_(code), id = u.deleted.pop();
  if (!id) { Logger.log('אין תשבץ שהוסר'); return; }
  u.seen = u.seen.filter(function (x) { return x !== id; }); delete u.lib[id]; saveUser_(code, u);
  var p = load_().puzzles[id]; Logger.log('יורד שוב בהורדה הבאה: ' + (p ? (p.title || p.subject || id) : id));
}
function withUser_(code, fn) { return withLock_(function () { var u = loadUser_(code), r = fn(u); saveUser_(code, u); return r; }); }
/** גלריה is always אורי בן־דור וירון רחמים: a subject line naming גלריה without them (e.g. "גלריה שישי") still gets them. */
function authorOf_(p, subject) { return !/בן[\s\-־]*דור|רחמים/.test(p.author || '') && /גלריה/.test(String(subject || '')) ? 'אורי בן-דור וירון רחמים' : p.author; }
function meta_(p, d) { var m = JSON.parse(JSON.stringify(p)); m.author = authorOf_(m, [m.subject, m.title, m.pub].join(' ')); m.hasImage = !!(d.puzzles[p.id] && d.puzzles[p.id].fileId); delete m.fileId; delete m.answers; return m; }

var API_ = {
  ping: function () { return 'pong'; },

  user: function (q) {
    var u = loadUser_(q.code);
    return { name: u.name || '', join: u.join || '', progress: u.progress, tpl: u.tpl, deleted: u.deleted, lastSync: u.lastSync };
  },

  /** sign a device in to a user name. The first device is free; every further device needs the join code
      shown in the settings of a device that is already signed in. */
  register: function (q) {
    if (!/^[A-Za-z0-9]{16,64}$/.test(q.dev || '')) throw new Error('bad device');
    var r = withUser_(q.code, function (u) {
      var now = new Date().toISOString(); u.devices = u.devices || [];
      if (u.devices.some(function (d) { return d.id === q.dev; })) return { ok: true };
      if (u.devices.length && String(q.join || '').trim() !== u.join) return { need: true, bad: !!q.join };
      if (!u.join) u.join = String(100000 + Math.floor(Math.random() * 900000));
      u.name = u.name || String(q.name || '').slice(0, 40); u.created = u.created || now;
      u.devices.push({ id: q.dev, added: now, last: now, ua: String(q.ua || '').slice(0, 120), kind: String(q.kind || '').slice(0, 20) });
      return { ok: true };
    });
    if (r.ok) track_(q.code);
    return r;
  },
  /** the user removes themself: their library, progress, ink and devices go; their row leaves the users sheet. Notes they
      sent stay with the owner */
  deleteUser: function (q) {
    var code = String(q.code), f = usersFolder_(), it = f.getFiles(), pre = 'ink-' + code + '-';
    while (it.hasNext()) { var x = it.next(), n = x.getName(); if (n === code + '.json' || n.indexOf(pre) === 0) x.setTrashed(true); }
    try { var sh = sheet_(), codes = sh.getRange(1, 9, Math.max(1, sh.getLastRow()), 1).getValues().map(function (r) { return r[0]; }), at = codes.indexOf(code); if (at > 0) sh.deleteRow(at + 1); } catch (e) {}
    return true;
  },
  setName: function (q) { return withUser_(q.code, function (u) { u.name = String(q.name || '').slice(0, 40); return true; }); },

  list: function (q) {
    var u = loadUser_(q.code), d = load_();
    return { puzzles: Object.keys(u.lib).map(function (id) { return meta_(d.puzzles[id] || u.lib[id], d); }), lastSync: u.lastSync };
  },

  /** download into this user's library everything posted since their last download */
  sync: function (q) {
    var u = loadUser_(q.code), first = !u.lastSync, never = first, base = 'https://groups.google.com';
    // "הורדה מחדש": the library starts over as for a new user. Done here in memory and saved only together with
    // the result at the end, so a download that fails leaves the old library as it was. Solutions stay (u.progress).
    if (q.reset) { u.lib = {}; u.seen = []; u.deleted = []; first = true; }
    var html = fetchText_(base + '/g/' + GROUP), ids = [], re = new RegExp('/g/' + GROUP + '/c/([A-Za-z0-9_-]{6,})', 'g'), m;
    while ((m = re.exec(html))) if (ids.indexOf(m[1]) < 0) ids.push(m[1]);
    if (!ids.length) throw new Error('לא נמצאו שרשורים בעמוד הקבוצה');
    // q.weeks: how far back the user chose to download (0 = everything on the group page); without it, the first
    // download goes FIRST_RUN_DAYS back and later ones take everything new
    var wk = q.weeks == null ? null : Math.min(4, Number(q.weeks) || 4);   // at most 4 weeks back: more takes too long
    if (wk !== null) first = wk > 0;
    var cutoff = new Date(Date.now() - (wk ? wk * 7 : FIRST_RUN_DAYS) * 864e5).toISOString().slice(0, 10), added = 0, failed = 0, errors = [], start = Date.now();
    // nothing new on the group page: answer right away, without reading or rewriting the big shared file
    if (!q.reset && !ids.some(function (id) { return u.seen.indexOf(id) < 0 && u.deleted.indexOf(id) < 0 && !u.lib[id]; })) {
      withUser_(q.code, function (uu) { uu.lastSync = new Date().toISOString(); return true; });
      return { added: 0, failed: 0, errors: [] };
    }
    var d = load_(), newCache = {};
    ids.forEach(function (id) {
      if (u.seen.indexOf(id) >= 0 || u.deleted.indexOf(id) >= 0 || u.lib[id]) return;
      if (Date.now() - start > 4.5 * 60 * 1000) { if (errors.indexOf('timeout') < 0) errors.push('timeout'); return; }
      try {
        var p = d.puzzles[id];
        if (!p || !p.fileId) {          // not in the shared cache yet: read the thread and download the image
          var t = fetchText_(base + '/g/' + GROUP + '/c/' + id), subject = subjectOf_(t);
          p = parseSubject_(subject);
          p.id = id; p.subject = subject; p.thread = base + '/g/' + GROUP + '/c/' + id;
          p.images = attachments_(t, /\.(jpe?g|png)$/i).reverse(); p.pdf = attachments_(t, /\.pdf$/i)[0] || ''; p.added = new Date().toISOString();
          if (!(first && p.date && p.date < cutoff)) {
            for (var k = 0; k < p.images.length && !p.fileId; k++) {
              try {
                var r = UrlFetchApp.fetch(p.images[k], { muteHttpExceptions: true, followRedirects: true }), ct = String(r.getHeaders()['Content-Type'] || r.getHeaders()['content-type'] || '');
                if (r.getResponseCode() === 200 && /image\//.test(ct)) p.fileId = folder_().createFile(r.getBlob().setName(id + '.jpg')).getId();
              } catch (e) { errors.push(String(e)); }
            }
          }
          newCache[id] = p;
        }
        if (first && p.date && p.date < cutoff) { u.seen.push(id); return; }
        // no image: a post with no picture at all (only a PDF, or a plain message) is passed over for good; a picture
        // that didn't come down this time stays out of the library and is tried again at the next "הורד"
        if (!p.fileId) { if (!(p.images || []).length) u.seen.push(id); else failed++; return; }
        u.lib[id] = { id: id, title: p.title, pub: p.pub, author: p.author, date: p.date, dateLabel: p.dateLabel || '', kind: p.kind, thread: p.thread, images: p.images, pdf: p.pdf || '' };
        u.seen.push(id); added++; if (!p.fileId) failed++;
      } catch (e) { errors.push(id + ': ' + e); }
    });
    // the group page lists only its latest threads (a few days' worth): for a new library ("הורדה מחדש", or a user's
    // first download) the weeks asked for come from the shared pool too – every puzzle anyone has downloaded
    if (q.reset || never) {
      var poolCut = wk ? cutoff : new Date(Date.now() - 28 * 864e5).toISOString().slice(0, 10);
      Object.keys(d.puzzles).forEach(function (id) {
        var p = d.puzzles[id];
        if (!p || !p.fileId || !p.date || p.date < poolCut || u.lib[id] || u.deleted.indexOf(id) >= 0) return;
        u.lib[id] = { id: id, title: p.title, pub: p.pub, author: p.author, date: p.date, dateLabel: p.dateLabel || '', kind: p.kind, thread: p.thread, images: p.images, pdf: p.pdf || '' };
        if (u.seen.indexOf(id) < 0) u.seen.push(id);
        added++;
      });
    }
    withLock_(function () {
      var cur = load_(); Object.keys(newCache).forEach(function (k) { if (!cur.puzzles[k] || !cur.puzzles[k].fileId) cur.puzzles[k] = newCache[k]; }); save_(cur);
      var uu = loadUser_(q.code); Object.keys(u.lib).forEach(function (k) { uu.lib[k] = u.lib[k]; });
      if (q.reset) { uu.lib = u.lib; uu.deleted = []; }
      uu.seen = u.seen; uu.lastSync = new Date().toISOString(); saveUser_(q.code, uu);
    });
    return { added: added, failed: failed, errors: errors.slice(0, 5) };
  },

  /** how many threads on the group page this user has not had yet (read only: nothing is downloaded) */
  checkNew: function (q) {
    var u = loadUser_(q.code), html = fetchText_('https://groups.google.com/g/' + GROUP), re = new RegExp('/g/' + GROUP + '/c/([A-Za-z0-9_-]{6,})', 'g'), m, ids = [];
    while ((m = re.exec(html))) if (ids.indexOf(m[1]) < 0) ids.push(m[1]);
    return { n: ids.filter(function (id) { return u.seen.indexOf(id) < 0 && u.deleted.indexOf(id) < 0 && !u.lib[id]; }).length };
  },
  /** a puzzle that is in the shared cache but not in this user's library (solving together: the partner's puzzle) */
  addLib: function (q) {
    var d = load_(), p = d.puzzles[q.id];
    if (!p) throw new Error('not found');
    return withUser_(q.code, function (u) {
      u.lib[q.id] = { id: q.id, title: p.title, pub: p.pub, author: p.author, date: p.date, dateLabel: p.dateLabel || '', kind: p.kind, thread: p.thread, images: p.images, pdf: p.pdf || '' };
      u.deleted = u.deleted.filter(function (x) { return x !== q.id; });
      if (u.seen.indexOf(q.id) < 0) u.seen.push(q.id);
      return true;
    });
  },

  image: function (q) { return getImage(q.id); },
  answers: function (q) { return getAnswers(q.id, !!q.force, !!q.x); },

  progress: function (q) {
    return withUser_(q.code, function (u) { var o = u.progress[q.id]; if (!o || (q.state.updated || 0) >= (o.updated || 0)) u.progress[q.id] = q.state; return true; });
  },
  tpl: function (q) { return withUser_(q.code, function (u) { u.tpl[q.key] = q.t; return true; }); },
  /** several puzzles out of this user's library at once (cleaning the library: puzzles older than some weeks) */
  delMany: function (q) {
    return withUser_(q.code, function (u) {
      (q.ids || []).forEach(function (id) {
        delete u.lib[id]; delete u.progress[id]; if (u.deleted.indexOf(id) < 0) u.deleted.push(id);
        try { var f = inkFileU_(q.code, id, false); if (f) f.setTrashed(true); } catch (e) { }
      });
      return true;
    });
  },
  del: function (q) {
    return withUser_(q.code, function (u) {
      delete u.lib[q.id]; delete u.progress[q.id]; if (u.deleted.indexOf(q.id) < 0) u.deleted.push(q.id);
      var f = inkFileU_(q.code, q.id, false); if (f) f.setTrashed(true); return true;
    });
  },
  /** the user's private notepad: one text file in the owner's Drive (folder "users"), read only through this user's code */
  getNotes: function (q) { var f = notesFile_(q.code, false); return f ? { t: f.getBlob().getDataAsString('UTF-8'), url: f.getUrl() } : { t: '', url: '' }; },
  addNote: function (q) {
    var t = String(q.t || '').trim().slice(0, 20000); if (!t) return true;
    var f = notesFile_(q.code, true), old = f.getBlob().getDataAsString('UTF-8');
    var when = Utilities.formatDate(q.at ? new Date(q.at) : new Date(), 'Asia/Jerusalem', 'dd/MM/yyyy HH:mm');
    f.setContent((old ? old.replace(/\s+$/, '') + '\n\n' : '') + '[' + when + ']\n' + t + '\n'); return true;
  },
  saveNotes: function (q) { var f = notesFile_(q.code, true); f.setContent(String(q.t || '').slice(0, 200000)); return { url: f.getUrl() }; },
  /** the message board: everyone reads, only the owner (ADMIN_) writes and removes. Who read what is kept per user */
  msgs: function (q) { var u = loadUser_(q.code); return { list: msgsLoad_(), read: u.msgRead || [], admin: isAdmin_(q.code) }; },
  msgAdd: function (q) {
    if (!isAdmin_(q.code)) throw new Error('not allowed'); var t = String(q.t || '').trim().slice(0, 3000); if (!t) return msgsLoad_();
    return withLock_(function () { msgsLoad_(); msgPut_({ id: new Date().getTime().toString(36), t: t, at: new Date().toISOString() }); return msgsLoad_(); });
  },
  msgDel: function (q) {
    if (!isAdmin_(q.code)) throw new Error('not allowed');
    return withLock_(function () { msgsLoad_(); msgDrop_(String(q.id)); return msgsLoad_(); });
  },
  msgRead: function (q) {
    return withUser_(q.code, function (u) { var ids = msgsLoad_().map(function (x) { return x.id; }), r = (u.msgRead || []).concat(q.ids || []);
      u.msgRead = r.filter(function (x, i) { return ids.indexOf(x) >= 0 && r.indexOf(x) === i; }); return u.msgRead; });
  },
  getInk: function (q) { var f = inkFileU_(q.code, q.id, false); return f ? f.getBlob().getDataAsString('UTF-8') : ''; },
  saveInk: function (q) { inkFileU_(q.code, q.id, true).setContent(q.json); return true; },

  /** an image picked on the device: for a puzzle of the user's library without one, or a new puzzle */
  upload: function (q) {
    var m = String(q.dataUrl || '').match(/^data:([^;]+);base64,(.*)$/); if (!m) throw new Error('bad image');
    var blob = Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], q.name || 'image.jpg'), fileId = folder_().createFile(blob).getId(), id = q.id;
    withLock_(function () {
      var d = load_(), p = id && d.puzzles[id];
      if (!p) {
        id = 'u-' + new Date().getTime().toString(36);
        p = parseSubject_(String(q.name || '').replace(/\.[a-z]+$/i, '').replace(/[-_]/g, ' ')); p.id = id; p.images = []; p.thread = ''; p.owner = q.code;
      }
      p.fileId = fileId; d.puzzles[id] = p; save_(d);
      var u = loadUser_(q.code); u.lib[id] = { id: id, title: p.title, pub: p.pub, author: p.author, date: p.date, dateLabel: p.dateLabel || '', kind: p.kind, thread: p.thread || '', images: p.images || [] }; saveUser_(q.code, u);
    });
    return id;
  },

  /** copy the owner's data from the old Google version into this user's library */
  importLegacy: function (q) {
    // the data of the old version belongs to one person: only the first user name that imports it gets it
    var props = PropertiesService.getScriptProperties(), taken = props.getProperty('LEGACY_TO');
    if (taken && taken !== q.code) throw new Error('הנתונים מהגרסה הקודמת כבר יובאו לשם משתמש אחר');
    props.setProperty('LEGACY_TO', q.code);
    var d = load_();
    var n = withUser_(q.code, function (u) {
      Object.keys(d.puzzles).forEach(function (id) {
        var p = d.puzzles[id]; if (p.owner && p.owner !== q.code) return;
        u.lib[id] = { id: id, title: p.title, pub: p.pub, author: p.author, date: p.date, dateLabel: p.dateLabel || '', kind: p.kind, thread: p.thread || '', images: p.images || [], pdf: p.pdf || '' };
        if (u.seen.indexOf(id) < 0) u.seen.push(id);
      });
      d.seen.forEach(function (id) { if (u.seen.indexOf(id) < 0) u.seen.push(id); });
      d.deleted.forEach(function (id) { if (u.deleted.indexOf(id) < 0) u.deleted.push(id); delete u.lib[id]; });
      Object.keys(d.progress).forEach(function (id) { if (!u.progress[id]) u.progress[id] = d.progress[id]; });
      Object.keys(d.tpl).forEach(function (k) { if (!u.tpl[k]) u.tpl[k] = d.tpl[k]; });
      if (!u.lastSync) u.lastSync = d.lastSync;
      return Object.keys(u.lib).length;
    });
    Object.keys(d.puzzles).forEach(function (id) { var old = inkFile_(id, false); if (old && !inkFileU_(q.code, id, false)) inkFileU_(q.code, id, true).setContent(old.getBlob().getDataAsString('UTF-8')); });
    return n;
  }
};
var ADMIN_ = 'u350066db79557ce59fb7b9c';   // the owner's user code ("גיל בטר"); the script property ADMIN may add more
function isAdmin_(code) { var p = PropertiesService.getScriptProperties().getProperty('ADMIN') || ''; return code === ADMIN_ || p.split(/[\s,]+/).indexOf(code) >= 0; }
// messages live in the script properties, one per message (a Drive file read right after it was written can still
// show its old content, so a removed message came back). The old messages.json is taken over once
function msgsLoad_() {
  var P = PropertiesService.getScriptProperties(), all = P.getProperties(), out = [];
  if (!all.MSGS_MOVED) {
    var it = folder_().getFilesByName('messages.json');
    if (it.hasNext()) { try { JSON.parse(it.next().getBlob().getDataAsString('UTF-8') || '[]').forEach(function (m) { P.setProperty('msg_' + m.id, JSON.stringify(m)); all['msg_' + m.id] = JSON.stringify(m); }); } catch (e) {} }
    P.setProperty('MSGS_MOVED', '1');
  }
  Object.keys(all).forEach(function (k) { if (k.indexOf('msg_') === 0) try { out.push(JSON.parse(all[k])); } catch (e) {} });
  return out.sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; });
}
function msgPut_(m) { PropertiesService.getScriptProperties().setProperty('msg_' + m.id, JSON.stringify(m)); }
function msgDrop_(id) { PropertiesService.getScriptProperties().deleteProperty('msg_' + id); }
function notesFile_(code, create) {
  var f = usersFolder_(), name = 'notes-' + code + '.txt', it = f.getFilesByName(name);
  if (it.hasNext()) return it.next();
  return create ? f.createFile(name, '', 'text/plain') : null;
}
function inkFileU_(code, id, create) {
  var f = usersFolder_(), name = 'ink-' + code + '-' + id + '.json', it = f.getFilesByName(name);
  if (it.hasNext()) return it.next();
  return create ? f.createFile(name, '{"s":[]}', 'application/json') : null;
}

/** move/merge one user's library into another (used when a user picks a user name: the library moves to it) */
API_.merge = function (q) {
  if (!/^[a-z0-9]{8,32}$/.test(q.from || '') || q.from === q.code) return 0;
  var n = withLock_(function () {
    var a = loadUser_(q.from), b = loadUser_(q.code);
    Object.keys(a.lib).forEach(function (id) { if (!b.lib[id] && b.deleted.indexOf(id) < 0) b.lib[id] = a.lib[id]; });
    a.seen.forEach(function (id) { if (b.seen.indexOf(id) < 0) b.seen.push(id); });
    a.deleted.forEach(function (id) { if (b.deleted.indexOf(id) < 0) b.deleted.push(id); delete b.lib[id]; });
    Object.keys(a.progress).forEach(function (id) { var x = a.progress[id], y = b.progress[id]; if (!y || (x.updated || 0) > (y.updated || 0)) b.progress[id] = x; });
    Object.keys(a.tpl).forEach(function (k) { if (!b.tpl[k]) b.tpl[k] = a.tpl[k]; });
    b.name = b.name || a.name; if (!b.lastSync || (a.lastSync && a.lastSync > b.lastSync)) b.lastSync = a.lastSync;
    saveUser_(q.code, b); return Object.keys(b.lib).length;
  });
  var f = usersFolder_(), it = f.searchFiles("title contains 'ink-" + q.from + "-'");
  while (it.hasNext()) { var x = it.next(), id = x.getName().replace('ink-' + q.from + '-', '').replace(/\.json$/, ''); if (!inkFileU_(q.code, id, false)) x.setName('ink-' + q.code + '-' + id + '.json'); }
  return n;
};

/* ---------- device check + tracking sheet ---------- */
function auth_(q) {
  var u = loadUser_(q.code), devs = u.devices || [], d = null;
  for (var i = 0; i < devs.length; i++) if (devs[i].id === q.dev) d = devs[i];
  if (!d) throw new Error(devs.length ? 'not signed in' : 'register first');
  var kind = String(q.kind || '').slice(0, 20);
  if (Date.now() - new Date(d.last).getTime() > 15 * 60e3 || q.action === 'sync' || (kind && d.kind !== kind)) {
    withUser_(q.code, function (x) { (x.devices || []).forEach(function (y) { if (y.id === q.dev) { y.last = new Date().toISOString(); if (kind) y.kind = kind; } }); });
    track_(q.code);
  }
}
function sheet_() {
  var props = PropertiesService.getScriptProperties(), id = props.getProperty('TRACK_SHEET'), ss = null;
  if (id) { try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; } }
  if (!ss) {
    ss = SpreadsheetApp.create('משתמשי תרתי משמע');
    var file = DriveApp.getFileById(ss.getId()); folder_().addFile(file); DriveApp.getRootFolder().removeFile(file);
    var sh = ss.getSheets()[0]; sh.setName('משתמשים'); sh.setRightToLeft(true);
    sh.appendRow(['שם משתמש', 'נרשם', 'פעילות אחרונה', 'מכשירים', 'תשבצים בספרייה', 'נפתרו', 'בתהליך', 'הורדה אחרונה', 'מזהה']);
    sh.setFrozenRows(1); sh.getRange(1, 1, 1, 9).setFontWeight('bold');
    props.setProperty('TRACK_SHEET', ss.getId());
  }
  return ss.getSheets()[0];
}
function track_(code) {
  try {
    var u = loadUser_(code), sh = sheet_(), devs = u.devices || [], last = devs.reduce(function (m, d) { return d.last > m ? d.last : m; }, '');
    var solved = 0, prog = 0; Object.keys(u.progress).forEach(function (id) { var p = u.progress[id]; if (p.done) solved++; else if ((p.letters || []).some(String) || p.inked) prog++; });
    var fmt = function (t) { return t ? Utilities.formatDate(new Date(t), Session.getScriptTimeZone(), 'dd/MM/yy HH:mm') : ''; };
    var row = [u.name || '', fmt(u.created), fmt(last), devs.length, Object.keys(u.lib).length, solved, prog, fmt(u.lastSync), code, devs.map(devKind_).join(', ')];
    if (!sh.getRange(1, 10).getValue()) sh.getRange(1, 10).setValue('סוגי מכשירים').setFontWeight('bold');
    var codes = sh.getRange(1, 9, Math.max(1, sh.getLastRow()), 1).getValues().map(function (r) { return r[0]; }), at = codes.indexOf(code);
    if (at > 0) sh.getRange(at + 1, 1, 1, row.length).setValues([row]); else sh.appendRow(row);
  } catch (e) { console.warn('track: ' + e); }
}
/** what kind of device: what the app itself reported, otherwise guessed from the browser line saved at sign-in
    (an iPad asks for the desktop site, so from that line alone it looks like a Mac) */
function devKind_(d) {
  if (d.kind) return d.kind;
  var ua = String(d.ua || '');
  if (/iPhone|iPod/.test(ua)) return 'אייפון';
  if (/iPad/.test(ua)) return 'אייפד';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'אנדרואיד' : 'טאבלט אנדרואיד';
  if (/Macintosh/.test(ua)) return 'אייפד/מק';
  if (/Windows/.test(ua)) return 'מחשב Windows';
  return ua ? 'אחר' : 'לא ידוע';
}
/** run once from the editor: approves the sheet permission and prints the link to the tracking sheet */
function setupTracking() { var sh = sheet_(); Logger.log(sh.getParent().getUrl()); }

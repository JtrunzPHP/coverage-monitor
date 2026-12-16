/*
 * Coverage monitor, step 1: SEC EDGAR alerts
 *
 * What one run does
 *   1. Looks up each coverage ticker's SEC ID from the SEC's own ticker list.
 *   2. Pulls each company's recent filing list from the SEC's filing feed.
 *   3. Compares it with what earlier runs already saw.
 *   4. Emails new priority filings (8-Ks, 10-Qs, 10-Ks, offerings, 13Ds and so on) right away.
 *   5. Holds routine filings (insider Form 4s, 144s, 13Gs and so on) for one morning digest.
 *   6. Saves what it saw into the data/edgar folder so the next run only reports what is new.
 *   7. Writes the files the dashboard page reads: data/coverage.json and the daily files in data/edgar/feed.
 *
 * One time only, it also loads the last 45 days of filings as history so the dashboard is not empty.
 * History is never emailed.
 *
 * The very first run only records a baseline and sends a short "monitor is live" email,
 * so you are not sent every old filing.
 *
 * Settings come from repository secrets:
 *   SEC_USER_AGENT  your name and email, which the SEC requires on automated requests
 *   RESEND_API_KEY  your Resend key
 *   ALERT_TO        the address the emails go to
 *   ALERT_FROM      optional sender, defaults to Resend's onboarding address
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { COVERAGE, CIK_OVERRIDES } = require('./tickers.js');

const UA = (process.env.SEC_USER_AGENT || '').trim();
const RESEND_API_KEY = (process.env.RESEND_API_KEY || '').trim();
const ALERT_TO = (process.env.ALERT_TO || '').trim();
const ALERT_FROM = (process.env.ALERT_FROM || 'Coverage Monitor <onboarding@resend.dev>').trim();
const DRY_RUN = String(process.env.DRY_RUN || '').toLowerCase() === 'true';

// The morning digest goes out on the first weekday run at or after this time (UTC).
const DIGEST_HOUR_UTC = 11;
const DIGEST_MIN_UTC = 30;

// How many of each company's most recent filings to compare on every run,
// and how many filing IDs to remember per company.
const LOOK_AT = 200;
const REMEMBER = 400;

const DATA_DIR = path.join(__dirname, 'data', 'edgar');
const COMPANY_DIR = path.join(DATA_DIR, 'state');
const FEED_DIR = path.join(DATA_DIR, 'feed');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const REPORT_FILE = path.join(DATA_DIR, 'report.json');
const LATEST_FILE = path.join(DATA_DIR, 'latest.json');
const CIKMAP_FILE = path.join(DATA_DIR, 'cik-map.json');
const FEED_INDEX_FILE = path.join(FEED_DIR, 'index.json');
const COVERAGE_FILE = path.join(__dirname, 'data', 'coverage.json');

// How many days of past filings to load once as history for the dashboard.
const HISTORY_DAYS = 45;

// ---------------------------------------------------------------------------
// Which filings alert right away and which wait for the digest
// ---------------------------------------------------------------------------

const PRIORITY_FORMS = [
  '8-K', '10-Q', '10-K', '10-KT', '10-QT', '6-K', '20-F', '40-F',
  'NT 10-Q', 'NT 10-K',
  'S-1', 'S-3', 'S-3ASR', 'S-4', 'S-11', 'F-1', 'F-3', 'F-4',
  '424B1', '424B2', '424B3', '424B4', '424B5', '424B7', '424B8',
  'SC 13D', 'SCHEDULE 13D', 'SC TO-T', 'SC TO-I', 'SC TO-C', 'SC 14D9', 'SC 13E3',
  'DEF 14A', 'DEFM14A', 'PREM14A', 'DEFC14A', 'PREC14A', 'DFAN14A',
  '25', '25-NSE', '15-12B', '15-12G',
];

const FORM_LABELS = {
  '8-K': 'Current report',
  '10-Q': 'Quarterly report',
  '10-K': 'Annual report',
  '6-K': 'Foreign issuer current report',
  '20-F': 'Foreign issuer annual report',
  'NT 10-Q': 'Notice of late quarterly report',
  'NT 10-K': 'Notice of late annual report',
  'S-1': 'Registration statement',
  'S-3': 'Shelf registration',
  'S-3ASR': 'Automatic shelf registration',
  'S-4': 'Registration for a merger or exchange',
  'S-11': 'Real estate registration statement',
  '424B1': 'Prospectus', '424B2': 'Prospectus', '424B3': 'Prospectus', '424B4': 'Prospectus',
  '424B5': 'Prospectus supplement', '424B7': 'Prospectus supplement', '424B8': 'Prospectus',
  'SC 13D': 'Activist or 5% holder filing (13D)',
  'SCHEDULE 13D': 'Activist or 5% holder filing (13D)',
  'SC 13G': 'Passive 5% holder filing (13G)',
  'SCHEDULE 13G': 'Passive 5% holder filing (13G)',
  'SC TO-T': 'Third-party tender offer', 'SC TO-I': 'Issuer tender offer', 'SC TO-C': 'Tender offer communication',
  'SC 14D9': 'Response to a tender offer', 'SC 13E3': 'Going-private transaction',
  'DEF 14A': 'Proxy statement', 'DEFM14A': 'Merger proxy statement', 'PREM14A': 'Preliminary merger proxy',
  'DEFC14A': 'Contested proxy statement', 'PREC14A': 'Preliminary contested proxy', 'DFAN14A': 'Proxy material from a non-management holder',
  'DEFA14A': 'Additional proxy material',
  '25': 'Delisting notice', '25-NSE': 'Delisting notice from the exchange', '15-12B': 'Deregistration notice', '15-12G': 'Deregistration notice',
  '3': 'Insider initial ownership', '4': 'Insider transaction', '5': 'Insider annual ownership',
  '144': 'Notice of proposed insider sale',
  'S-8': 'Employee plan registration', '11-K': 'Employee plan annual report', 'SD': 'Specialized disclosure',
  'CORRESP': 'Company letter to the SEC', 'UPLOAD': 'SEC letter to the company', 'EFFECT': 'Notice of effectiveness',
  'ARS': 'Annual report to shareholders', 'FWP': 'Free writing prospectus',
};

// Official 8-K item numbers, shortened.
const ITEMS_8K = {
  '1.01': 'Material agreement signed',
  '1.02': 'Material agreement terminated',
  '1.03': 'Bankruptcy or receivership',
  '1.05': 'Material cybersecurity incident',
  '2.01': 'Acquisition or disposition completed',
  '2.02': 'Results of operations',
  '2.03': 'New direct financial obligation',
  '2.04': 'Event accelerating a financial obligation',
  '2.05': 'Exit or disposal costs',
  '2.06': 'Material impairment',
  '3.01': 'Delisting or listing rule notice',
  '3.02': 'Unregistered sale of equity',
  '3.03': 'Change to security holder rights',
  '4.01': 'Change of auditor',
  '4.02': 'Non-reliance on prior financial statements',
  '5.01': 'Change in control',
  '5.02': 'Director or officer change',
  '5.03': 'Charter or bylaw amendment, or fiscal year change',
  '5.07': 'Shareholder vote results',
  '5.08': 'Shareholder director nominations',
  '7.01': 'Regulation FD disclosure',
  '8.01': 'Other events',
  '9.01': 'Financial statements and exhibits',
};

function baseForm(form) {
  return String(form || '').replace(/\/A$/, '');
}

function isPriority(form) {
  return PRIORITY_FORMS.includes(baseForm(form));
}

function describe(form, items) {
  const base = baseForm(form);
  const amended = /\/A$/.test(String(form || '')) ? ' (amendment)' : '';
  if (base === '8-K' && items) {
    const parts = String(items).split(',').map((s) => s.trim()).filter(Boolean)
      .filter((code) => code !== '9.01')
      .map((code) => ITEMS_8K[code] || ('Item ' + code));
    if (parts.length) return parts.join('; ') + amended;
  }
  return (FORM_LABELS[base] || 'Filing') + amended;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 1) + '\n');
}

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function secGet(url) {
  let lastStatus = 0;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } });
    lastStatus = res.status;
    if (res.status === 200) return res.json();
    if (res.status === 404) return null;
    if (res.status === 429 || res.status >= 500) { await sleep(1500 * attempt); continue; }
    throw new Error('SEC returned HTTP ' + res.status + ' for ' + url);
  }
  throw new Error('SEC kept returning HTTP ' + lastStatus + ' for ' + url);
}

// ---------------------------------------------------------------------------
// Ticker to SEC ID
// ---------------------------------------------------------------------------

async function loadCikMap() {
  const cached = readJson(CIKMAP_FILE, null);
  const oneDay = 24 * 60 * 60 * 1000;
  if (cached && cached.fetchedAt && (Date.now() - Date.parse(cached.fetchedAt)) < oneDay && cached.map) {
    return cached.map;
  }
  const raw = await secGet('https://www.sec.gov/files/company_tickers.json');
  if (!raw) throw new Error('The SEC ticker list came back empty');
  const wanted = new Set(COVERAGE.filter((c) => c.sec !== null).map((c) => (c.sec || c.t).toUpperCase()));
  const map = {};
  Object.values(raw).forEach((row) => {
    const tk = String(row.ticker || '').toUpperCase();
    if (wanted.has(tk) && !map[tk]) {
      map[tk] = { cik: String(row.cik_str).padStart(10, '0'), title: row.title };
    }
  });
  writeJson(CIKMAP_FILE, { fetchedAt: new Date().toISOString(), map });
  return map;
}

// ---------------------------------------------------------------------------
// Time handling
//
// The SEC feed stamps each filing with an acceptance time. EDGAR only accepts
// filings from 6:00 a.m. to 10:00 p.m. Eastern, so the stamps themselves show
// whether the clock is Eastern or UTC: Eastern stamps never fall overnight,
// while UTC stamps for evening filings do. The first run measures this and
// records the answer in state.json, and the emails show Eastern time either way.
// ---------------------------------------------------------------------------

function clockHour(stamp) {
  const m = /T(\d\d):(\d\d)/.exec(String(stamp || ''));
  return m ? Number(m[1]) : null;
}

function detectZone(stamps) {
  let n = 0, overnight = 0;
  stamps.forEach((s) => {
    const h = clockHour(s);
    if (h === null) return;
    n++;
    if (h < 6 || h >= 22) overnight++;
  });
  if (n < 200) return { zone: null, n, overnight };
  return { zone: (overnight / n) > 0.02 ? 'UTC' : 'ET', n, overnight };
}

function easternTime(stamp, zone) {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(String(stamp || ''));
  if (!m) return '';
  let month = Number(m[2]), day = Number(m[3]), year = Number(m[1]), hour = Number(m[4]), minute = Number(m[5]);
  if (zone === 'UTC') {
    const d = new Date(Date.UTC(year, month - 1, day, hour, minute));
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: false }).formatToParts(d);
    const get = (type) => Number(parts.find((p) => p.type === type).value);
    year = get('year'); month = get('month'); day = get('day'); hour = get('hour') % 24; minute = get('minute');
  }
  const ampm = hour >= 12 ? 'p.m.' : 'a.m.';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const label = month + '/' + day + '/' + String(year).slice(2) + ' ' + h12 + ':' + String(minute).padStart(2, '0') + ' ' + ampm + ' ET';
  return zone ? label : label.replace(' ET', ' (zone not yet confirmed)');
}

// ---------------------------------------------------------------------------
// Feed items and the files the dashboard reads
// ---------------------------------------------------------------------------

function buildItem(c, company, cik, r, i) {
  const acc = r.accessionNumber[i];
  const form = r.form[i];
  const items = r.items ? r.items[i] : '';
  const cikNum = String(Number(cik));
  const accPlain = acc.replace(/-/g, '');
  const doc = r.primaryDocument ? r.primaryDocument[i] : '';
  const indexUrl = 'https://www.sec.gov/Archives/edgar/data/' + cikNum + '/' + accPlain + '/' + acc + '-index.htm';
  return {
    t: c.t, group: c.group, company, cik, form,
    what: describe(form, items), items: items || '',
    priority: isPriority(form),
    filingDate: r.filingDate[i], accepted: r.acceptanceDateTime[i],
    accession: acc,
    url: doc ? 'https://www.sec.gov/Archives/edgar/data/' + cikNum + '/' + accPlain + '/' + doc : indexUrl,
    indexUrl,
  };
}

// Adds items to the daily feed files, skipping any filing already stored.
function addToFeed(itemsByDay) {
  const days = Object.keys(itemsByDay);
  if (!days.length) return;
  fs.mkdirSync(FEED_DIR, { recursive: true });
  days.forEach((day) => {
    const file = path.join(FEED_DIR, day + '.json');
    const existing = readJson(file, []);
    const have = new Set(existing.map((x) => x.accession));
    const add = itemsByDay[day].filter((x) => !have.has(x.accession));
    if (add.length) writeJson(file, existing.concat(add));
  });
  const all = fs.readdirSync(FEED_DIR).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).map((f) => f.slice(0, 10)).sort();
  const index = readJson(FEED_INDEX_FILE, { days: [] });
  if (JSON.stringify(index.days) !== JSON.stringify(all)) writeJson(FEED_INDEX_FILE, { days: all });
}

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

function itemRow(it, zone) {
  return '<tr>' +
    '<td style="padding:6px 10px;border-bottom:1px solid #C8DCCB;font-weight:bold;white-space:nowrap">' + esc(it.t) + '</td>' +
    '<td style="padding:6px 10px;border-bottom:1px solid #C8DCCB;white-space:nowrap">' + esc(it.form) + '</td>' +
    '<td style="padding:6px 10px;border-bottom:1px solid #C8DCCB">' + esc(it.what) + '<br><span style="color:#7C7C7C;font-size:12px">' + esc(it.company) + '</span></td>' +
    '<td style="padding:6px 10px;border-bottom:1px solid #C8DCCB;white-space:nowrap">' + esc(easternTime(it.accepted, zone)) + '</td>' +
    '<td style="padding:6px 10px;border-bottom:1px solid #C8DCCB;white-space:nowrap"><a href="' + esc(it.url) + '" style="color:#14532D">Open</a> | <a href="' + esc(it.indexUrl) + '" style="color:#14532D">All files</a></td>' +
    '</tr>';
}

function table(items, zone) {
  return '<table style="border-collapse:collapse;width:100%;font-family:Calibri,Arial,sans-serif;font-size:14px">' +
    '<tr style="background:#14532D;color:#FFFFFF;text-align:left">' +
    '<th style="padding:6px 10px">Ticker</th><th style="padding:6px 10px">Form</th><th style="padding:6px 10px">What it is</th><th style="padding:6px 10px">SEC accepted</th><th style="padding:6px 10px">Link</th></tr>' +
    items.map((it) => itemRow(it, zone)).join('') + '</table>';
}

function shell(title, inner) {
  return '<div style="font-family:Calibri,Arial,sans-serif;font-size:14px;color:#1F1F1F;max-width:900px">' +
    '<div style="font-size:20px;font-weight:bold;color:#14532D;margin-bottom:10px">' + esc(title) + '</div>' + inner +
    '<div style="color:#7C7C7C;font-size:12px;margin-top:14px">Source is SEC EDGAR. Links open the filing on sec.gov. Times are when the SEC accepted the filing.</div></div>';
}

function byGroupOrder(a, b) {
  const order = COVERAGE.map((c) => c.t);
  return (order.indexOf(a.t) - order.indexOf(b.t)) || String(b.accepted).localeCompare(String(a.accepted));
}

async function sendEmail(subject, html) {
  if (DRY_RUN) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(DATA_DIR, 'dry-run-email.html'), '<!-- ' + subject.replace(/--/g, '') + ' -->\n' + html);
    console.log('DRY RUN, email not sent. Subject: ' + subject);
    return true;
  }
  if (!RESEND_API_KEY || !ALERT_TO) {
    console.log('Email skipped because RESEND_API_KEY or ALERT_TO is not set. Subject would have been: ' + subject);
    return false;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: ALERT_FROM, to: ALERT_TO.split(',').map((s) => s.trim()).filter(Boolean), subject, html }),
  });
  if (res.status >= 200 && res.status < 300) { console.log('Email sent: ' + subject); return true; }
  let body = '';
  try { body = await res.text(); } catch (e) { body = ''; }
  console.log('Resend returned HTTP ' + res.status + ' ' + body.slice(0, 300));
  return false;
}

function alertSubject(items) {
  const bits = items.slice(0, 3).map((it) => it.t + ' ' + it.form + (it.form.indexOf('8-K') === 0 ? ' (' + it.what.split(';')[0] + ')' : ''));
  const more = items.length > 3 ? ' and ' + (items.length - 3) + ' more' : '';
  return ('Coverage alert: ' + bits.join(', ') + more).slice(0, 180);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  if (!UA || UA.indexOf('@') === -1) {
    throw new Error('SEC_USER_AGENT is missing. Add a repository secret named SEC_USER_AGENT with your name and email, for example: Jane Doe jane@example.com');
  }

  const now = new Date();
  const state = readJson(STATE_FILE, null) || { version: 1, baselineAt: null, zone: null, pendingAlerts: [], digestQueue: [], lastDigest: null };
  const firstRun = !state.baselineAt;
  const report = { ranAt: now.toISOString(), firstRun, resolved: 0, unresolved: [], notOnEdgar: [], baselined: [], newPriority: 0, newRoutine: 0, alertEmail: null, digestEmail: null, zone: state.zone, zoneEvidence: null, errors: [] };

  const cikMap = await loadCikMap();
  const stampsForZone = [];
  const newItems = [];
  const historyItems = [];
  const coverageRows = [];
  const needHistory = !state.historyLoadedAt;
  const historyCutoff = new Date(now.getTime() - HISTORY_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  for (const c of COVERAGE) {
    if (c.sec === null) {
      report.notOnEdgar.push({ t: c.t, name: c.name || '', note: c.note || '' });
      coverageRows.push({ t: c.t, group: c.group, company: c.name || c.t, cik: null, onEdgar: false, note: c.note || '' });
      continue;
    }
    const lookup = (c.sec || c.t).toUpperCase();
    const cik = CIK_OVERRIDES[c.t] || CIK_OVERRIDES[lookup] || (cikMap[lookup] && cikMap[lookup].cik);
    if (!cik) {
      report.unresolved.push(c.t);
      coverageRows.push({ t: c.t, group: c.group, company: c.t, cik: null, onEdgar: false, note: 'Not matched on the SEC ticker list yet' });
      continue;
    }

    try {
      const sub = await secGet('https://data.sec.gov/submissions/CIK' + cik + '.json');
      await sleep(130); // stays well under the SEC limit of 10 requests a second
      const company = (sub && sub.name) || (cikMap[lookup] && cikMap[lookup].title) || c.t;
      coverageRows.push({ t: c.t, group: c.group, company, cik, onEdgar: true, note: c.note || '' });
      if (!sub || !sub.filings || !sub.filings.recent) { report.errors.push(c.t + ': no filing list returned'); continue; }
      report.resolved++;

      const r = sub.filings.recent;
      const total = (r.accessionNumber || []).length;
      const file = path.join(COMPANY_DIR, c.t + '.json');
      const prior = readJson(file, null);
      const seen = new Set(prior ? prior.seen : []);
      const isBaseline = !prior;

      const fresh = [];
      for (let i = 0; i < Math.min(total, LOOK_AT); i++) {
        const acc = r.accessionNumber[i];
        if (stampsForZone.length < 20000) stampsForZone.push(r.acceptanceDateTime[i]);
        const known = seen.has(acc) || isBaseline;
        if (known) {
          // Already-seen filings are only used once, to load recent history for the dashboard.
          if ((needHistory || isBaseline) && r.filingDate[i] >= historyCutoff) {
            const h = buildItem(c, company, cik, r, i);
            h.history = true;
            historyItems.push(h);
          }
          continue;
        }
        const item = buildItem(c, company, cik, r, i);
        item.detectedAt = now.toISOString();
        fresh.push(item);
      }

      if (isBaseline) report.baselined.push(c.t);
      newItems.push(...fresh);

      // Remember the newest filing IDs so the next run only reports what is new.
      const current = (r.accessionNumber || []).slice(0, REMEMBER);
      const merged = current.concat((prior ? prior.seen : []).filter((a) => current.indexOf(a) === -1)).slice(0, REMEMBER);
      if (isBaseline || fresh.length || prior.cik !== cik || prior.name !== company) {
        writeJson(file, { t: c.t, cik, name: company, updated: now.toISOString(), seen: merged });
      }
    } catch (e) {
      report.errors.push(c.t + ': ' + e.message);
    }
  }

  // Work out once whether the SEC's acceptance stamps are Eastern or UTC.
  if (!state.zone) {
    const z = detectZone(stampsForZone);
    report.zoneEvidence = z;
    if (z.zone) state.zone = z.zone;
  }
  report.zone = state.zone;

  // File the new items.
  const priority = newItems.filter((it) => it.priority);
  const routine = newItems.filter((it) => !it.priority);
  report.newPriority = priority.length;
  report.newRoutine = routine.length;
  state.pendingAlerts = (state.pendingAlerts || []).concat(priority);
  state.digestQueue = (state.digestQueue || []).concat(routine);

  // Each item carries its acceptance time already converted to Eastern, so the dashboard does not have to.
  newItems.forEach((it) => { it.acceptedEt = easternTime(it.accepted, state.zone); });
  historyItems.forEach((it) => { it.acceptedEt = easternTime(it.accepted, state.zone); });

  if (newItems.length) {
    const day = now.toISOString().slice(0, 10);
    addToFeed({ [day]: newItems });
    const latest = newItems.concat(readJson(LATEST_FILE, [])).slice(0, 100);
    writeJson(LATEST_FILE, latest);
  }

  // History for the dashboard: loaded once for the whole list, and again for any name added later.
  // It waits until the time zone is known so the Eastern times on it are right.
  if (historyItems.length && state.zone) {
    const byDay = {};
    historyItems.forEach((it) => { (byDay[it.filingDate] = byDay[it.filingDate] || []).push(it); });
    addToFeed(byDay);
    report.historyLoaded = historyItems.length;
  }
  if (needHistory && state.zone && report.resolved > 0) state.historyLoadedAt = now.toISOString();

  // The coverage list for the dashboard, rewritten only when something in it changes.
  const priorCoverage = readJson(COVERAGE_FILE, null);
  const liveSince = state.baselineAt || now.toISOString();
  const coverageBody = { liveSince, zone: state.zone, names: coverageRows };
  const sameAsBefore = priorCoverage && JSON.stringify({ liveSince: priorCoverage.liveSince, zone: priorCoverage.zone, names: priorCoverage.names }) === JSON.stringify(coverageBody);
  if (!sameAsBefore && coverageRows.length === COVERAGE.length) {
    writeJson(COVERAGE_FILE, Object.assign({ updatedAt: now.toISOString() }, coverageBody));
  }

  // First run: baseline only.
  if (firstRun) {
    state.baselineAt = now.toISOString();
    const lines = [];
    lines.push('<p>The coverage monitor is live. It recorded a baseline for ' + report.resolved + ' of the ' + COVERAGE.filter((c) => c.sec !== null).length + ' names that file with the SEC. From the next run on, new priority filings are emailed as they are found and routine filings arrive in one morning digest.</p>');
    if (report.unresolved.length) lines.push('<p><b>Not matched on the SEC ticker list:</b> ' + esc(report.unresolved.join(', ')) + '. These are not being watched yet.</p>');
    if (report.notOnEdgar.length) lines.push('<p><b>No SEC filings:</b> ' + esc(report.notOnEdgar.map((x) => x.t).join(', ')) + '. These come in with step 2.</p>');
    if (report.errors.length) lines.push('<p><b>Errors:</b> ' + esc(report.errors.join(' | ')) + '</p>');
    lines.push('<p>Acceptance time zone read from the data: ' + esc(state.zone || 'not enough data yet') + '.</p>');
    report.alertEmail = await sendEmail('Coverage monitor is live (' + report.resolved + ' names on EDGAR)', shell('Coverage monitor is live', lines.join('')));
  }

  // Priority alerts. Anything that fails to send stays queued for the next run.
  if (!firstRun && state.pendingAlerts.length) {
    const items = state.pendingAlerts.slice().sort(byGroupOrder);
    const ok = await sendEmail(alertSubject(items), shell('New filings on your coverage', table(items, state.zone)));
    report.alertEmail = ok;
    if (ok) state.pendingAlerts = [];
  }

  // Morning digest of routine filings, once per weekday.
  const today = now.toISOString().slice(0, 10);
  const weekday = now.getUTCDay() >= 1 && now.getUTCDay() <= 5;
  const afterDigestTime = (now.getUTCHours() * 60 + now.getUTCMinutes()) >= (DIGEST_HOUR_UTC * 60 + DIGEST_MIN_UTC);
  if (!firstRun && weekday && afterDigestTime && state.lastDigest !== today && state.digestQueue.length) {
    const items = state.digestQueue.slice().sort(byGroupOrder);
    const counts = {};
    items.forEach((it) => { counts[it.t] = (counts[it.t] || 0) + 1; });
    const summary = Object.keys(counts).map((t) => t + ' (' + counts[t] + ')').join(', ');
    const ok = await sendEmail('Coverage digest: ' + items.length + ' routine filings', shell('Routine filings since the last digest', '<p>' + esc(summary) + '</p>' + table(items, state.zone)));
    report.digestEmail = ok;
    if (ok) { state.digestQueue = []; state.lastDigest = today; }
  }

  writeJson(STATE_FILE, state);
  writeJson(REPORT_FILE, report);

  console.log('Resolved ' + report.resolved + ', unresolved ' + report.unresolved.length + ', new priority ' + report.newPriority + ', new routine ' + report.newRoutine + ', errors ' + report.errors.length);
  if (report.unresolved.length) console.log('Unresolved tickers: ' + report.unresolved.join(', '));
  if (report.errors.length) console.log('Errors: ' + report.errors.join(' | '));

  // A failed send or a run where nothing could be read shows as a red run in the Actions tab.
  if (report.alertEmail === false || report.digestEmail === false) process.exitCode = 1;
  if (report.resolved === 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error('Run failed: ' + e.message);
  try { writeJson(REPORT_FILE, { ranAt: new Date().toISOString(), fatal: e.message }); } catch (e2) { /* nothing more to do */ }
  process.exitCode = 1;
});

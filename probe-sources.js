/*
 * Coverage monitor, step 2 groundwork: which news and IR sources can GitHub's servers actually reach?
 *
 * This does not send email and does not change the monitor. It tries each candidate source once for
 * every name and writes what happened to data/probe/sources.json and data/probe/summary.json, so the
 * step 2 collector can be built on sources that are known to work rather than on guesses.
 *
 * Run it by hand from the Actions tab (workflow "Probe sources"). It takes a few minutes.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { COVERAGE, CIK_OVERRIDES } = require('./tickers.js');

const SEC_UA = (process.env.SEC_USER_AGENT || '').trim();
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const OUT_DIR = path.join(__dirname, 'data', 'probe');
const CIKMAP_FILE = path.join(__dirname, 'data', 'edgar', 'cik-map.json');

// Search phrase for each name. These are the SEC's registered names with the corporate suffix dropped.
const NEWS_NAME = {
  ARDT: 'Ardent Health', NUTX: 'Nutex Health', OSCR: 'Oscar Health', CLOV: 'Clover Health', ALHC: 'Alignment Healthcare',
  EVH: 'Evolent Health', AGL: 'agilon health', ASTH: 'Astrana Health', PRVA: 'Privia Health', INNV: 'InnovAge', STLN: 'Starling Oncology',
  GRDN: 'Guardian Pharmacy Services', BTSG: 'BrightSpring Health', CYRX: 'Cryoport', MDLN: 'Medline', AHCO: 'AdaptHealth',
  ACHC: 'Acadia Healthcare', LFST: 'LifeStance Health', DVA: 'DaVita', FME: 'Fresenius Medical Care',
  AMN: 'AMN Healthcare', USPH: 'U.S. Physical Therapy', LMRI: 'Lumexa Imaging', CON: 'Concentra', RDNT: 'RadNet', GMRS: 'GMR Solutions',
  PACS: 'PACS Group', EHC: 'Encompass Health', ENSG: 'Ensign Group', PNTG: 'Pennant Group', AVAH: 'Aveanna Healthcare',
  CHE: 'Chemed', ADUS: 'Addus HomeCare',
  TDOC: 'Teladoc Health', HNGE: 'Hinge Health', AMWL: 'American Well', OMDA: 'Omada Health', OPRX: 'OptimizeRx', HCAT: 'Health Catalyst',
  HQY: 'HealthEquity', OMCL: 'Omnicell', VEEV: 'Veeva Systems', WAY: 'Waystar', PHR: 'Phreesia', DOCS: 'Doximity', HIMS: 'Hims & Hers',
  CCSI: 'Consensus Cloud Solutions', CTEV: 'Claritev', DH: 'Definitive Healthcare', GDRX: 'GoodRx', PME: 'Pro Medicus', SECTB: 'Sectra',
  CERT: 'Certara', FTRE: 'Fortrea',
  WELL: 'Welltower', VTR: 'Ventas', AHR: 'American Healthcare REIT', SNDA: 'Sonida Senior Living', BKD: 'Brookdale Senior Living',
  JAN: 'Janus Living', MPT: 'Medical Properties Trust', NHI: 'National Health Investors', CTRE: 'CareTrust REIT', DOC: 'Healthpeak Properties',
  HR: 'Healthcare Realty', ARE: 'Alexandria Real Estate',
  ELAN: 'Elanco', ZTS: 'Zoetis', IDXX: 'IDEXX Laboratories',
};
// Ticker to use on US quote sites, where it differs from the coverage ticker.
const QUOTE_SYMBOL = { FME: 'FMS', PME: 'PME.AX', SECTB: 'SECT-B.ST' };

const IR_PATHS = ['/rss/news-releases.xml', '/rss/pressrelease.aspx', '/rss/events.xml', '/news/rss', '/feed/', '/rss.xml'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n || 140);

async function get(url, headers, ms) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms || 10000);
  const started = Date.now();
  try {
    const res = await fetch(url, { headers, redirect: 'follow', signal: ctl.signal });
    const text = await res.text();
    return { ok: res.status >= 200 && res.status < 300, status: res.status, type: res.headers.get('content-type') || '', text, ms: Date.now() - started, finalUrl: res.url || url };
  } catch (e) {
    return { ok: false, status: 0, type: '', text: '', ms: Date.now() - started, error: e.name === 'AbortError' ? 'timed out' : clip(e.message, 80), finalUrl: url };
  } finally {
    clearTimeout(timer);
  }
}

function untag(s) {
  return clip(String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>'), 140);
}

// Reads just enough of an RSS or Atom feed to say whether it is a feed and what its newest items are.
function readFeed(text) {
  const blocks = String(text || '').match(/<(item|entry)[\s>][\s\S]*?<\/\1>/g) || [];
  const items = blocks.slice(0, 3).map((b) => {
    const title = (/<title[^>]*>([\s\S]*?)<\/title>/.exec(b) || [])[1];
    const date = (/<(pubDate|updated|published|dc:date)[^>]*>([\s\S]*?)<\/\1>/.exec(b) || [])[2];
    const source = (/<source[^>]*>([\s\S]*?)<\/source>/.exec(b) || [])[1];
    return { title: untag(title), date: clip(date, 40), source: untag(source) };
  });
  return { isFeed: /<(rss|feed|rdf:RDF)[\s>]/.test(String(text || '').slice(0, 2000)) || blocks.length > 0, count: blocks.length, items };
}

function feedResult(r) {
  const f = r.ok ? readFeed(r.text) : { isFeed: false, count: 0, items: [] };
  return { status: r.status, error: r.error || undefined, ms: r.ms, isFeed: f.isFeed, count: f.count, items: f.items };
}

async function pool(list, size, worker) {
  let next = 0;
  const runners = [];
  for (let k = 0; k < size; k++) {
    runners.push((async () => {
      while (next < list.length) {
        const i = next++;
        try { await worker(list[i], i); } catch (e) { /* one name failing must not stop the rest */ }
      }
    })());
  }
  await Promise.all(runners);
}

function absolute(href, base) {
  try { return new URL(href, base).toString(); } catch (e) { return null; }
}

async function probeIr(base) {
  const out = { base, home: null, discovered: [], tried: [] };
  if (!base) return out;
  const root = /^https?:\/\//i.test(base) ? base : 'https://' + base;
  const home = await get(root, { 'User-Agent': BROWSER_UA, 'Accept': 'text/html,*/*' }, 9000);
  out.home = { status: home.status, error: home.error || undefined, finalUrl: home.finalUrl };
  const found = new Set();
  if (home.ok) {
    const re = /href\s*=\s*["']([^"']+)["']/gi;
    let m;
    while ((m = re.exec(home.text)) && found.size < 12) {
      if (/rss|\/feed|atom\.xml/i.test(m[1]) && !/\.(css|js|png|jpg|svg|ico)(\?|$)/i.test(m[1])) {
        const u = absolute(m[1], home.finalUrl || root);
        if (u) found.add(u);
      }
    }
  }
  out.discovered = Array.from(found);
  const origin = (() => { try { return new URL(home.finalUrl || root).origin; } catch (e) { return null; } })();
  const candidates = out.discovered.slice(0, 4);
  if (origin) IR_PATHS.forEach((p) => { const u = origin + p; if (candidates.indexOf(u) === -1) candidates.push(u); });
  for (const u of candidates.slice(0, 9)) {
    const r = await get(u, { 'User-Agent': BROWSER_UA, 'Accept': 'application/rss+xml, application/xml, text/xml, */*' }, 8000);
    out.tried.push(Object.assign({ url: u }, feedResult(r)));
  }
  return out;
}

async function main() {
  if (!SEC_UA || SEC_UA.indexOf('@') === -1) throw new Error('SEC_USER_AGENT is missing');
  const cikMap = (JSON.parse(fs.readFileSync(CIKMAP_FILE, 'utf8')).map) || {};
  const results = {};
  const started = Date.now();

  // 1. SEC profile fields, one name at a time to respect the SEC's rate limit.
  for (const c of COVERAGE) {
    results[c.t] = { t: c.t, group: c.group, newsName: NEWS_NAME[c.t] || c.t, quoteSymbol: QUOTE_SYMBOL[c.t] || c.t };
    if (c.sec === null) continue;
    const lookup = (c.sec || c.t).toUpperCase();
    const cik = CIK_OVERRIDES[c.t] || CIK_OVERRIDES[lookup] || (cikMap[lookup] && cikMap[lookup].cik);
    if (!cik) { results[c.t].sec = { error: 'no SEC ID' }; continue; }
    const r = await get('https://data.sec.gov/submissions/CIK' + cik + '.json', { 'User-Agent': SEC_UA, 'Accept': 'application/json' }, 15000);
    await sleep(130);
    if (!r.ok) { results[c.t].sec = { status: r.status, error: r.error }; continue; }
    try {
      const j = JSON.parse(r.text);
      results[c.t].sec = { name: j.name, website: j.website || '', investorWebsite: j.investorWebsite || '', fiscalYearEnd: j.fiscalYearEnd || '', exchanges: j.exchanges || [], tickers: j.tickers || [], sicDescription: j.sicDescription || '' };
    } catch (e) { results[c.t].sec = { error: 'could not read the SEC profile' }; }
  }
  console.log('SEC profiles read in ' + Math.round((Date.now() - started) / 1000) + 's');

  // 2. Per-name news and quote-site sources, a few names at a time.
  await pool(COVERAGE, 4, async (c) => {
    const row = results[c.t];
    const sym = row.quoteSymbol;
    const q = encodeURIComponent('"' + row.newsName + '"');
    const browser = { 'User-Agent': BROWSER_UA, 'Accept': 'application/rss+xml, application/xml, text/xml, */*' };
    row.yahooRss = feedResult(await get('https://feeds.finance.yahoo.com/rss/2.0/headline?s=' + encodeURIComponent(sym) + '&region=US&lang=en-US', browser, 10000));
    row.googleNews = feedResult(await get('https://news.google.com/rss/search?q=' + q + '+when:7d&hl=en-US&gl=US&ceid=US:en', browser, 10000));
    const nasdaqHeaders = { 'User-Agent': BROWSER_UA, 'Accept': 'application/json, text/plain, */*', 'Origin': 'https://www.nasdaq.com', 'Referer': 'https://www.nasdaq.com/' };
    if (!/\./.test(sym)) {
      const pr = await get('https://api.nasdaq.com/api/news/topic/press_release?q=symbol:' + sym.toLowerCase() + '%7Cassetclass:stocks&limit=5&offset=0', nasdaqHeaders, 10000);
      let rows = [];
      try { rows = ((JSON.parse(pr.text).data || {}).rows) || []; } catch (e) { rows = []; }
      row.nasdaqPressReleases = { status: pr.status, error: pr.error || undefined, ms: pr.ms, count: rows.length, items: rows.slice(0, 3).map((x) => ({ title: clip(x.title, 140), date: clip(x.created || x.ago, 40), source: clip(x.publisher, 40) })) };
      const ed = await get('https://api.nasdaq.com/api/analyst/' + sym.toLowerCase() + '/earnings-date', nasdaqHeaders, 10000);
      let text = '';
      try { const d = JSON.parse(ed.text).data || {}; text = clip((d.announcement || '') + ' ' + (d.reportText || ''), 200); } catch (e) { text = ''; }
      row.nasdaqEarningsDate = { status: ed.status, error: ed.error || undefined, ms: ed.ms, text };
    }
    await sleep(250);
  });
  console.log('News and quote-site sources tried, ' + Math.round((Date.now() - started) / 1000) + 's elapsed');

  // 3. Company IR sites: look for an RSS feed, using the web addresses the company gave the SEC.
  await pool(COVERAGE, 6, async (c) => {
    const row = results[c.t];
    const base = (row.sec && (row.sec.investorWebsite || row.sec.website)) || '';
    row.ir = await probeIr(base);
  });
  console.log('IR sites tried, ' + Math.round((Date.now() - started) / 1000) + 's elapsed');

  // 4. The two names that do not file with the SEC, and a few wire-wide feeds.
  const browser = { 'User-Agent': BROWSER_UA, 'Accept': '*/*' };
  const special = [];
  for (const [label, url] of [
    ['PME ASX announcements (asx.com.au)', 'https://www.asx.com.au/asx/1/company/PME/announcements?count=5&market_sensitive=false'],
    ['PME ASX announcements (markitdigital)', 'https://asx.api.markitdigital.com/asx-research/1.0/companies/PME/announcements?count=5'],
    ['SECTB Cision feed', 'https://news.cision.com/sectra/ListItems?format=rss'],
    ['PR Newswire all releases', 'https://www.prnewswire.com/rss/news-releases-list.rss'],
    ['PR Newswire health', 'https://www.prnewswire.com/rss/health-latest-news/health-latest-news-list.rss'],
    ['GlobeNewswire public companies', 'https://www.globenewswire.com/RssFeed/orgclass/1/feedTitle/GlobeNewswire%20-%20News%20about%20Public%20Companies'],
    ['Business Wire home feed', 'https://feed.businesswire.com/rss/home/?rss=G1QFDERJXkJeEFpRWQ=='],
  ]) {
    const r = await get(url, browser, 12000);
    const f = feedResult(r);
    special.push({ label, url, status: r.status, error: r.error || undefined, type: clip(r.type, 60), isFeed: f.isFeed, count: f.count, items: f.items, firstChars: f.isFeed ? undefined : clip(r.text, 200) });
  }

  // Summary: for each source, how many names it worked for and which it missed.
  const names = COVERAGE.map((c) => c.t);
  const tally = (test) => { const good = names.filter((t) => test(results[t])); return { worked: good.length, of: names.length, missed: names.filter((t) => good.indexOf(t) === -1) }; };
  const summary = {
    ranAt: new Date().toISOString(),
    seconds: Math.round((Date.now() - started) / 1000),
    secHasInvestorWebsite: tally((r) => r.sec && r.sec.investorWebsite),
    secHasAnyWebsite: tally((r) => r.sec && (r.sec.investorWebsite || r.sec.website)),
    yahooRss: tally((r) => r.yahooRss && r.yahooRss.count > 0),
    googleNews: tally((r) => r.googleNews && r.googleNews.count > 0),
    nasdaqPressReleases: tally((r) => r.nasdaqPressReleases && r.nasdaqPressReleases.count > 0),
    nasdaqEarningsDate: tally((r) => r.nasdaqEarningsDate && r.nasdaqEarningsDate.text),
    irHomeReachable: tally((r) => r.ir && r.ir.home && r.ir.home.status >= 200 && r.ir.home.status < 300),
    irFeedFound: tally((r) => r.ir && r.ir.tried.some((x) => x.isFeed && x.count > 0)),
    fiscalYearEnds: names.reduce((acc, t) => { const f = results[t].sec && results[t].sec.fiscalYearEnd; if (f) (acc[f] = acc[f] || []).push(t); return acc; }, {}),
    special: special.map((s) => ({ label: s.label, status: s.status, error: s.error, isFeed: s.isFeed, count: s.count })),
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'sources.json'), JSON.stringify({ ranAt: summary.ranAt, names: results, special }, null, 1) + '\n');
  fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');
  console.log(JSON.stringify(summary, null, 1));
}

main().catch((e) => { console.error('Probe failed: ' + e.message); process.exitCode = 1; });

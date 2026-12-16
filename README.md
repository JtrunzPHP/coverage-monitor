# coverage-monitor# Coverage monitor

Watches a coverage list at the source and emails when something new is filed.

## What is built so far

**Step 1, SEC EDGAR alerts.** Every 15 minutes on weekdays the monitor checks the SEC's filing feed for each name on the list.

- Priority filings are emailed as soon as they are found. These are 8-Ks, 10-Qs, 10-Ks, 6-Ks, offering documents, 13Ds, tender offers, proxy statements, late-filing notices and delisting notices.
- Routine filings wait for one morning digest. These are insider Forms 3, 4 and 5, Form 144s, 13Gs and similar.
- Each 8-K is labeled with what it covers, such as results, a material agreement or an officer change, using the SEC's item numbers.
- The first run only records a baseline and sends a short email saying the monitor is live.

## Files

| File | What it does |
|---|---|
| `tickers.js` | The coverage list: ticker and group. Names and SEC IDs are looked up from the SEC at run time. |
| `edgar-alerts.js` | Checks EDGAR, works out what is new, sends the emails and saves what it saw. |
| `.github/workflows/edgar-alerts.yml` | The schedule. |
| `data/edgar/report.json` | Summary of the latest run, including any ticker that could not be matched. |
| `data/edgar/latest.json` | The 100 most recent new filings found. |
| `data/edgar/feed/` | One file per day of new filings found. |
| `data/edgar/state/` | One small file per company with the filings already seen. |

## Setup

Three repository secrets are needed, under Settings, Secrets and variables, Actions:

| Secret | Value |
|---|---|
| `SEC_USER_AGENT` | Your name and email, for example `Jane Doe jane@example.com`. The SEC requires this on automated requests. |
| `RESEND_API_KEY` | Your Resend API key. |
| `ALERT_TO` | The address the emails go to. |

`ALERT_FROM` is optional and defaults to Resend's onboarding sender.

## Changing the list

Edit `tickers.js`. A new name is baselined on its first run, so you are not sent its old filings. If a ticker cannot be matched to the SEC's list, the run report shows it as unresolved and the fix is one line in `CIK_OVERRIDES` at the bottom of `tickers.js`.

## Source

All data comes from SEC EDGAR (`data.sec.gov`). Links in the emails open the filing on sec.gov.

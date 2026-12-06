# Bitcoin & BTC Treasury Analyzer — Power law × CEBE

**Live: [bitcoinpowerlaw.live](https://bitcoinpowerlaw.live)**

All models are wrong, some are useful. This site puts several useful ones side by side: Bitcoin's power law, weekly technicals, 4-year-cycle seasonality and on-chain whale activity, plus amplification playbooks and CEBE analytics for five bitcoin treasury companies, **Strategy (MSTR)**, **Strive (ASST)**, **Metaplanet (3350)**, **The Smarter Web Company (SWC)** and **Capital B (ALCPB)**. Every treasury number is rebuilt from the company's own disclosures (SEC filings, UK RNS, TSE / Euronext PDF releases) and checked against [CEBE Tracker](https://cebetracker.io).

It is a single Node server with no framework and one npm dependency; the front end is plain JavaScript with D3.

## Pages

### Bitcoin (`/`, `/bitcoin`)

A live price header (power-law σ, distance from the 200-week SMA, weekly RSI, cycle phase, whale volume), then four sections:

| Section | What it shows |
|---|---|
| 01 Power law | BTC's whole price history (Aug 2010 →, or 4Y / 2Y / → 2032) coloured by σ from power-law fair value, using the published fit of Santostasi & Perrenod (2026): log₁₀ P = −16.509 + 5.690 · log₁₀ t, σ = 0.302 dex. With the ±1σ / ±2σ corridor, the −3σ floor (the paper's falsification line F1) and the 200-week SMA |
| 02 Technical Analysis | Weekly candles with 50W & 200W SMA, Bollinger Bands (20, 2), volume, Wilder RSI(14) and DSS Bressert (10, 9, 5). 2Y / 4Y / 8Y / All, log or linear, each layer switchable; a divergence guide sits beside the chart |
| 03 4-Year Cycle Seasonality | This year's path (indexed to 0% on 1 Jan) against the same phase of past 4-year cycles, with the cohort mean and ±1σ / ±2σ bands, plus a 12-month heatmap of cohort median returns and win rates |
| 04 Whale Activity | On-chain transfer volume normalised by market cap (or in USD / BTC), daily or weekly, with its rolling average, spikes (≥ +1.5σ) and the change in supply held by ≥ 1,000 BTC addresses |

### BTC Treasury | CEBE (`/mstr`, `/asst`, `/3350`, `/swc`, `/alcpb`)

Aliases such as `/strategy`, `/metaplanet`, `/mtplf`, `/capitalb` work too. A treasury card (holdings, cost basis, CEBE, senior claims, mNAV, amplification) heads four sections. Sections 02–04 share one x-scale (Treasury era / 2Y / 1Y / All / → 2032), so a date lines up across them and one crosshair reads them all.

| Section | What it shows |
|---|---|
| 01 Price projection | Implied share price against today's actual price at a chosen BTC price (default: today's price); the timing is when the power law reaches that price. Default funding model is each company's **proportional amplification playbook** against the 200-week SMA: target amplification (net claims ÷ BTC NAV) is L₀ at or below the SMA and L₀ × SMA ÷ price above it, so claims stay sized to the SMA value of the bitcoin (ASST L₀ = 60%, MSTR L₀ = today's balance sheet re-marked to the SMA). Metaplanet, Smarter Web and Capital B, still building up their preferred / credit programmes, use a **build-up playbook** instead: amplification rises in a straight line from today's level to 30% over one year, then holds at 30%, and is not cut back as BTC rises. Credit is issued to hold the target and never retired, at most 50% of BTC NAV a year (so a price reached with no time elapsed issues none); each instrument's coupons and dividends are paid every year (and grow with new credit) by selling common above 1× mNAV, otherwise from cash; convertible notes convert, are put back or mature on their real dates and terms; planned buying beyond the credit is funded with common only above 1× mNAV. CEBE mNAV grows from today's as a constant power of BTC's move, mNAV = today's × (P ÷ P₀)^k with k = ln(ceiling ÷ today's) ÷ ln($200K ÷ P₀), so it reaches its ceiling when BTC gets to about $200K (editable) and holds there; default ceilings 2.0× (MSTR) / 4.0× (SWC) / 3.0× (ASST, 3350, ALCPB). Everything is editable under *Edit playbook* and *Advanced* **Bear / Base / Bull** presets set price, mNAV and funding in one click (Bear: 30% below today or the 200W SMA, at 1× mNAV; Base / Bull: power-law fair value in 2 / 4 years), and **Copy link** saves the scenario in the URL (`?btc=…&mnavMode=…&mnavCap=…&mnavCapAt=…&mnav=…&claimsMode=…`) |
| 02 Bitcoin per share and CEBE | Gross BPS against CEBE sats/share, marked daily, with the senior-claims gap shaded and quarter-end filing snapshots |
| 03 Common stock | Share price against **CEBE NAV per share**; hover for premium and CEBE mNAV |
| 04 Obligations | One stacked layer per note, loan and preferred series (from 10-Q/10-K XBRL plus 8-Ks), cash and STRC netted below zero, and a lane of ▲ added / ▼ retired events. "All instruments" by default; the dropdown (or a click on a layer) isolates one instrument. Click an event to open the filing |

### Sharing

Every section has a **Share** button. It renders the section to a PNG and stores it on the server (`POST /api/share`, the latest 200 are kept), and gives a link (`/?share=<id>&section=…#…`) whose link preview on X, iMessage, Slack, etc. is that image with the section's title. Links to a section (`?section=row-ta`) get that section's title too. The site-wide preview is `public/og.png`.

Link previews are cached by the platforms (X for about a week, with no manual refresh). To get a fresh preview, share the URL with any extra query, e.g. `https://bitcoinpowerlaw.live/?v=3`: the page reports that exact URL as its `og:url`, so it is fetched anew. When `og.png` changes, bump its `?v=` in `index.html` and `server.js`.

### Data status

The footer shows how old each feed is (CEBE, BTC daily, weekly candles, on-chain), warns when a refresh failed and a cached copy is being served or a feed is overdue, and shows each company's latest filing and any drift of 2% or more between the rebuilt figures and the CEBE snapshot. The same data is at `GET /api/status`.

## Run locally

```bash
cp .env.example .env    # optional: SEC_USER_AGENT="Your Name you@email.com", CEBE_API_KEY=…
npm install             # one dependency: unpdf (PDF text for Metaplanet / Capital B)
npm start               # → http://localhost:5173  (npm run dev restarts on file changes)
npm test                # unit + API tests, offline
npm run test:live       # also audits the live SEC / CEBE / price data (network, ~1 min)
```

Requires Node 18+ (22 recommended). D3 is vendored in `public/vendor/`.

| Variable | Use |
|---|---|
| `SEC_USER_AGENT` | Name and email sent to SEC EDGAR, as the SEC asks of automated tools |
| `CEBE_API_KEY` | Optional. Enables CEBE Tracker's licensed history / deals / instruments feeds |
| `PORT` | Default 5173 (80 in Docker) |
| `BTA_CACHE_DIR` | Cache folder (default `.cache/`, `/data` in Docker) |
| `CEBE_BASE` | CEBE Tracker API base URL (default `https://cebetracker.io/api/v1`) |

## Run with Docker (port 2100 → container 80)

```bash
docker compose up -d --build          # uses docker-compose.yml: "2100:80", cache volume, restart policy
# or, without compose:
docker build -t btc-treasury-analyzer .
docker run -d --name btc-treasury-analyzer -p 2100:80 -v bta-cache:/data \
  -e SEC_USER_AGENT="Your Name you@email.com" --restart unless-stopped btc-treasury-analyzer
```

Then open `http://<your-server>:2100`.

- The container listens on port 80 as the unprivileged `node` user.
- It caches filings, prices and share images in the `/data` volume, so the first pull of each company's filings (a minute for SEC filings, a few minutes for a few hundred PDFs) happens only once.
- `docker-compose.yml` reads `CEBE_API_KEY` and `SEC_USER_AGENT` from a `.env` file next to it.
- A health check calls `/api/status`.

## Where the numbers come from

1. **SEC EDGAR (auto-pull every 30 min).** Several filing types feed the history:
   - **Weekly 8-Ks:** BTC purchases and holdings with aggregate cost; ATM sales of common and each preferred series; preferred buybacks; Strategy's USD Reserve; Strive's weekly balance-sheet table.
   - **10-Q/10-K:** cover-page share counts, plus each preferred series' liquidation preference from the balance sheet.
   - **XBRL company facts:** quarterly debt, cash, Strive's SATA share count and BTC units.

   Some Strive facts are not in the weekly parser's reach: the Semler merger shares and BTC, the notes exchange, the 2025 totals, and the Q1-2026 equity statement. These are seeded in `edgar.js` with their filing citations.
2. **UK RNS for Smarter Web (auto-pull every 30 min).** SWC is a London-listed company with no SEC filings. Its regulatory announcements are read from [Investegate](https://www.investegate.co.uk/company/SWC) (`rns.js`; each announcement is fetched once and cached, and the AI summary Investegate shows above some announcements is ignored):
   - **Bitcoin Purchase tables:** BTC bought, average price (GBP, and USD when stated), total holdings. Gaps between reported totals become derived trades; the 28 Apr 2025 first disclosure is priced at its stated average.
   - **Shares in issue:** admission, total-voting-rights and "following admission" statements. Like CEBE Tracker, shares issued into subscription/ATM agreements count from issue.
   - **Coinbase credit facility:** drawings after each update (a USD loan quoted in sterling, held fixed in USD between updates).
   - **Smarter Convert:** a bitcoin-denominated note (177.89 ₿, Aug 2025 → repaid by selling that bitcoin on 23 Jul 2026), counted as a BTC-indexed claim.
   - **MORE preferred:** IPO shares on admission (14 Oct 2026), ATM sales and buybacks, at the £100 reference amount; Tennyson's unsold ATM inventory is excluded.
   - **Cash:** "net cash available to deploy" figures, period-end balances from the accounts, and CEBE Tracker's latest snapshot.

   Sterling is converted at the GBP/USD daily close (Yahoo `GBPUSD=X`). CEBE Tracker lists SWC under its US OTC ticker TSWCF. Share prices: Frankfurt `3M8.F` (EUR) until the LSE Main Market listing on 3 Feb 2026, then `SWC.L` (pence), both converted to USD.
3. **PDF disclosures for Metaplanet and Capital B (auto-pull every 30 min).** Neither files with the SEC or RNS; both publish PDFs. `docs.js` lists them (Metaplanet's English TDnet disclosures from metaplanet.jp; Capital B's English press releases from its WordPress media library), extracts the text once with [unpdf](https://github.com/unjs/unpdf) (pdf.js) and caches it:
   - **Capital B:** every release carries the full acquisition table since 5 Nov 2024 (€ cost of each purchase), KPI tables with issued common shares on each reported date (pre-split releases ÷ 10 for the 1-for-10 reverse split of 8 Sep 2026) and, since Aug 2026, the table of bitcoin-denominated convertible bonds (OCA). Earlier OCA history is a seeded ledger from the issuance and conversion releases (nominal €1 per bond ÷ the € price of the bitcoin received). Like CEBE Tracker, 95% of the bitcoin owed counts as a claim. Fiat debt and cash come from CEBE's snapshot.
   - **Metaplanet:** bitcoin purchase notices (yen price, total holdings, quarterly net-purchase statements), share counts from KPI tables and monthly exercise reports (issued less treasury shares; × 10 before the Apr 2025 split), buybacks, credit-facility totals. The EVO FUND bridge bonds (series 2–20), the 2024 loan, BitBonds, the ¥52B Euro-Yen CB, the credit facility's quarter-end balances and the Class B (MERCURY) preferred at ¥1,000 per share are a seeded ledger from the issuance and redemption notices (redemptions announced only in Japanese are taken from the TDnet titles).

   Currencies convert at the daily close (Yahoo `EURUSD=X`, `JPYUSD=X`). New purchases, share counts and facility totals are picked up automatically; a new kind of bond or preferred series needs a ledger entry in `docs.js`.
4. **CEBE Tracker.** The open `companies.json` feed and the MCP server (`get_company`) are used without a key. The licensed `history`, `deals` and `instruments` feeds are used when `CEBE_API_KEY` is set, and they take priority over EDGAR.
5. **Prices.** BTC daily prices come from Blockchain.com, topped up with Coinbase candles and CEBE's live price; the page then follows Coinbase's live price. Stock prices are Yahoo Finance daily closes, split-adjusted. Share counts are put on the same split basis.
6. **Weekly candles (Technical Analysis).** Binance or Bybit BTCUSDT perpetual weekly candles when reachable; otherwise Coinbase (then Kraken) daily candles grouped into Monday–Sunday UTC weeks, with Blockchain.com last. Weeks before the exchange feed starts come from the daily price history. The running week's candle follows the live price. Refreshed hourly.
7. **On-chain activity (Whale Activity).** [Coin Metrics Community API](https://docs.coinmetrics.io/api/v4/): adjusted transfer volume, transfer counts, market cap, supply, exchange flows and addresses holding ≥ 1,000 BTC, with Blockchain.com charts as the fallback. Refreshed every 2 hours.

How the history is reconciled:

- **Purchases add up to reported holdings.** Between every two holdings figures, Σ purchases equals the change in holdings. A residual is priced from the change in the issuer's reported aggregate cost, from an issuer-stated period total, or else at the BTC price on that day, and it is labelled as derived.
- **Quarter-end totals win over rolled-forward ones.** When a quarter-end debt or preferred figure disagrees with the running total (conversions, redemptions or an unparsed offering), the gap appears as a *reconciled* event.
- **Weekly ATM periods that straddle a cover-page date are pro-rated by days**, so shares the cover already counts are not added twice.

## The math (`public/calc.js`, shared by browser, server and tests)

The formulas follow [cebetracker.io/methodology](https://cebetracker.io/methodology/), [/glossary](https://cebetracker.io/glossary/), [/valuation](https://cebetracker.io/valuation/) and [/attribution/spec](https://cebetracker.io/attribution/spec/):

```
K  = debt + preferred (accrued liquidation preference) − cash − STRC held     (or the issuer's filed net figure)
Claims_BTC = max(0, K / BTC price + BTC-indexed claims)         floor on the netted total
Senior Claims % = Claims_BTC / BTC holdings, capped to [0, 100]
CEBE sats/share = (BTC − min(BTC, Claims_BTC)) / basic shares × 1e8
CEBE mNAV = market cap / ((BTC − Claims_BTC) × BTC price)      market cap = price × basic shares
Sats per $100 = CEBE sats / share price × 100
Amplification = (1 − indexed %) / (1 − Senior Claims %)
Attribution: 1+r_Compression = f(A0,B1)/f(A0,B0);  1+r_Engine = f(A1,B1)/f(A0,B1);
             1+r_stock = (1+r_BTC)(1+r_Compression)(1+r_Engine)(1+r_Re-rate); undefined where CEBE ≤ 0
Live basis: claims held in other currencies are re-marked at today's exchange rate (SWC MORE and cash in GBP; 3350 CB, BitBonds, MERCURY and cash in JPY;
           ALCPB debt and cash in EUR; MSTR STRE in EUR), as CEBE Tracker does; Smarter Web's Coinbase facility is a USD loan and is not re-marked.
           Exchange rates: each date uses that day's Yahoo close (never the next day's).
Share counts between 10-Q / 10-K covers roll forward with every weekly ATM sale, including Strategy's 2023 – early 2025 8-Ks that report them in prose ("during the period between … sold an aggregate of N Shares").
Share price: the primary listing's last close (Metaplanet: Tokyo, converted at today's JPY/USD), even where CEBE Tracker quotes a secondary line (Metaplanet's US OTC symbol); CEBE Tracker's own mNAV is shown beside ours with the price it used.
Power law (default, Santostasi & Perrenod 2026, Eq. 4): log10 P = −16.509 + 5.690·log10 t, t = days since 2009-01-03; σ = 0.302 dex (published)
           bands: ±1σ = ×2.00, ±2σ = ×4.02, −3σ floor = ÷8.05; other models (live OLS, classic): σ = RMS residual on the daily closes
Risk regime: claims % re-marked at the stress price max(√(P·SMA), P/2) when P > SMA (else P); Minimal <15 · Healthy <40 · Elevated <65 · Critical ≥65
200W SMA = mean of the last 1,400 daily closes; RSI = Wilder RSI(14) on weekly (Mon–Sun) closes
Technical Analysis (weekly): SMA 50 / 200 of weekly closes; Bollinger (20, 2) with %B and bandwidth; DSS Bressert (10, 9, 5)
           (stochastic of the EMA-smoothed stochastic; rising / falling colouring, 80 / 20 zones)
Cycle seasonality: each year indexed to 0% on 1 Jan (29 Feb dropped); the cohort is the same 4-year-cycle phase (halving year,
           post-halving, midterm, pre-halving); bands = geometric mean ± 1σ / 2σ of the cohort's log returns by day of year;
           monthly heatmap = cohort median of month-end ÷ previous month-end, % of positive years, current year's month (MTD if running)
Whale activity: adjusted on-chain transfer volume ÷ market cap (% MCap), its rolling average, spikes ≥ +1.5σ, and the change in
           supply held by addresses with ≥ 1,000 BTC
Playbook: target(P) = L₀ at or below the SMA, L₀ × SMA ÷ P above it, clamped [0, 95%]
Build-up: target(t) = from + (goal − from)·min(1, t ÷ ramp years), t = years from today (3350, SWC, ALCPB: goal 30%, ramp 1y)
          ledger: each senior instrument with its own balance and coupon / dividend rate (MSTR converts per strategy.com/debt, STRC 12%,
          STRK convertible at $1,000; ASST SATA 13.25%, SATS 15%; 3350 ¥52bn 0% CB due 2031 (conversion ¥339, put 2029), MERCURY 4.9%
          convertible at ¥1,000, credit facility 6% assumed; SWC MORE 12%, Coinbase 6.25%; ALCPB fiat debt 8% assumed), plus new credit
          at the company's new-issuance rate (MSTR 12%, ASST 13.25%, SWC 12%, 3350 6%, ALCPB 8%)
          path step (length dt): coupons Σ balance·rate·dt (common at mNAV × NAV/share if mNAV > 1, else from cash: K rises)
          → conversions (after the call date at ≥ 130% of the conversion price, 160% for 3350's CB), holder puts (if the share price
            is below the conversion price) and maturities (converted if in the money, else repaid: refinanced up to the target,
            then common above NAV, then bitcoin sold); share price = NAV/share × path mNAV
          → issue credit ΔK = min(max(0, (L·H·P − X·P − K)/(1 − L)), cap·H·P·dt) to buy BTC (X = bitcoin-denominated claims; cap 50% of BTC NAV a year)
          → fund remaining planned buys with common at mNAV × NAV/share if mNAV > 1; NAV/share = (H − K/P − X)·P/S
```

## HTTP API

| Route | Returns |
|---|---|
| `GET /api/companies` | CEBE Tracker's open feed for the five companies, plus the live BTC price |
| `GET /api/btc` | BTC daily closes (Blockchain.com + Coinbase) |
| `GET /api/btc-weekly` | Weekly OHLCV candles for Technical Analysis, with their source |
| `GET /api/whales` | Daily on-chain activity (Coin Metrics, Blockchain.com fallback) |
| `GET /api/treasury/:ticker` | The rebuilt company history: snapshots, purchases, instruments, sources, reconciliation with CEBE |
| `GET /api/stock/:ticker` | Daily share prices in USD, splits |
| `GET /api/edgar/:ticker` | Filing sync progress and coverage |
| `GET /api/status` | Feed freshness, sync state and filings ↔ CEBE reconciliation |
| `POST /api/edgar-refresh` | Starts a filing sync now (otherwise every 30 min) |
| `POST /api/share` | Stores a section's preview PNG and returns its share link |
| `POST /mcp` | MCP endpoint (below) |

## Tests (`npm test`)

All offline: every network call is mocked.

- **`calc.test.js`**
  - Recomputes CEBE for all 13 companies in a saved CEBE Tracker feed, on both the snapshot and live basis. It matches cebe_sats ±1, Senior Claims % ±0.006, mNAV ±0.0006, market cap and sats per $100.
  - Reproduces the research PDF's ten-row Strategy scenario table and the glossary's worked examples.
  - Covers the floor and cap rules, attribution identities, power-law fitting on exact synthetic data, cost basis, split normalisation, the daily series, the projector and its playbook ledger, the 200-week SMA, RSI, claims risk, cycle seasonality, whale aggregation and number formatting.
- **`edgar.test.js`**
  - Runs the 8-K, 10-Q and cover-page parsers on real filings in `test/fixtures`: Strategy 2024 prose, 2025 table, 2026 table and notes, and the Strive weekly table.
  - Tests the builder: reconciliation, sales, splits, ATM pro-rating, XBRL rounding, reconciled events and the Strive seeds.
- **`rns.test.js`** parses Smarter Web's RNS announcements (purchases, shares, MORE preferred, credit facility, exchange rates) and the sync with a mocked network.
- **`docs.test.js`** parses Capital B's press releases and Metaplanet's disclosures (acquisition and KPI tables, OCA, bonds, credit facility, splits) and the PDF sync.
- **`server.test.js`**
  - Hits every HTTP route and MCP method with all upstream services mocked: source priority (licensed > filings > curated > snapshot), the licensed-key and rejected-key paths, weekly-candle fallbacks, share images and link-preview tags, `/api/status`, 404s and the path-traversal guard.
- **`live.test.js`** (`npm run test:live`) audits the real data:
  - Purchases reconcile with holdings at every filing.
  - The latest row agrees with CEBE Tracker.
  - All daily and snapshot values are finite and within range.
  - Strategy's average cost equals its 8-K aggregate.
  - Strive's figures equal the 10-K and 10-Q.

## MCP endpoint

`POST /mcp` speaks stateless JSON-RPC with two tools:

- `power_law_now` returns today's power-law position: fair value, σ deviation, ±2σ corridor and −3σ floor.
- `treasury_summary {ticker}` returns CEBE recomputed and compared with CEBE Tracker, the average cost basis, and power-law context.

```bash
claude mcp add --transport http btc-treasury https://bitcoinpowerlaw.live/mcp     # or http://localhost:5173/mcp
```

## Attribution

- Data via **CEBE Tracker, cebetracker.io**. The CEBE™ framework is by Bobby Tierney, Tierney Analytics LLC. Each CEBE figure in the app shows its basis and as-of date.
- Bitcoin power law: Giovanni Santostasi & Stephen Perrenod (2026). A mechanistic derivation of the Bitcoin price power law: network adoption dynamics and generalised Metcalfe scaling. Nonlinear Science 8, 100172. https://doi.org/10.1016/j.nls.2026.100172
- Filings: U.S. SEC EDGAR, UK RNS via Investegate, Metaplanet and Capital B disclosures. Market data: Blockchain.com, Coinbase, Binance, Bybit, Kraken, Coin Metrics Community API, Yahoo Finance.

This is an analytical tool, not investment advice.

## License

[MIT](LICENSE). The code is free to use, change and share. Data from CEBE Tracker, exchanges and other providers stays under their own terms.

# LedgerTrading

A professional paper trading terminal for iPad: real market prices, pretend money. Built to be used with a keyboard and mouse or trackpad, and installed on the home screen like an app.

- **Stocks** on US exchanges (NYSE, Nasdaq), the Toronto Stock Exchange, the London Stock Exchange, Xetra and Euronext (Paris, Amsterdam)
- **Currency pairs** (USD/CAD, EUR/USD, GBP/CAD …) and **cash in several currencies**, with the account valued in **CAD**
- **Crypto** (BTC, ETH, SOL …) with Coinbase's live bid and ask
- Market, limit, stop, stop-limit and trailing-stop orders; take-profit and stop-loss brackets; one-cancels-the-other; day and good-till-cancelled; US pre-market and after-hours
- Margin accounts with buying power, margin interest, short selling with borrow fees, margin calls and forced liquidation; or a cash account
- Realistic fees: per-trade commissions, currency conversion fees, UK stamp duty, French transaction tax, US regulatory fees on sales, crypto trading fees
- Dividends: paid on the payment date if you held the stock going into the ex-dividend date, minus foreign withholding tax; charged on short positions; optional reinvestment
- 14 themes (8 dark, 6 light), synthesised trading-desk sounds, a command bar, and keyboard shortcuts for nearly everything
- Your account is saved as readable files in a GitHub repository you own

Nothing in LedgerTrading places real trades.

---

## Install on your iPad

1. **Make this repository public** (GitHub Pages needs that on a free account): repository **Settings → General → Danger Zone → Change visibility → Make public**.
2. **Turn on GitHub Pages**: **Settings → Pages**, under *Build and deployment* choose **Deploy from a branch**, branch **main**, folder **/ (root)**, then **Save**. After a minute the page shows your address, for example `https://<your-username>.github.io/LedgerTrading/`.
3. On the iPad, open that address in **Safari**, tap **Share → Add to Home Screen**, then **Add**.
4. Open LedgerTrading from the home screen. It runs full screen and keeps working offline.

When you push a new version, the app picks it up the next time it opens with a connection.

## First run

The app asks for:

1. **Starting cash in CAD** and **account type** (Margin or Cash). You can start a new account later in **Settings → Account**.
2. **Market data keys** (optional, free; you can add them later in **Settings → Market data**):
   - **Finnhub** (finnhub.io): live US stock trades and currency pairs, plus quotes for other exchanges.
   - **Twelve Data** (twelvedata.com): charts for stocks and currencies, and backup quotes.
   - **Alpha Vantage** (alphavantage.co): dividends.
   Crypto works without any key. Keys stay on the iPad and are never written to GitHub.
3. **GitHub**: link your data repository (see below), or skip and link later.

## Your data repository

Create a repository for your account, for example **LedgerTrading-data**. Public or private is your choice. A public one lets anyone see your trades and balances, but never your keys.

Make an access key on github.com:

1. **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. **Repository access**: *Only select repositories* → your data repository.
3. **Repository permissions → Contents**: *Read and write*.
4. Copy the key (it starts with `github_pat_`) and paste it in **Settings → GitHub** in the app, with the repository as `owner/name`.

Every change becomes one commit containing:

| File | What it holds |
|---|---|
| `account.json` | The whole account: cash by currency, positions, orders, trades, activity, alerts |
| `settings.json` | Theme, sounds, fees, watchlists and preferences (no keys) |
| `fills.csv` | Every trade, ready for a spreadsheet |
| `dividends.csv` | Every dividend: dates, amounts, withholding, net |
| `README.md` | A summary of the account and positions |

The app keeps a working copy on the iPad, so it opens instantly and keeps saving offline; it syncs when you're back online. If the repository was changed from somewhere else, the app asks which copy to keep.

## Market data on free plans

| Market | Live price | Chart |
|---|---|---|
| Crypto | Coinbase (live bid and ask) | Coinbase |
| US stocks | Finnhub (live trades) | Twelve Data |
| TSX, LSE, Xetra, Euronext | Finnhub or Twelve Data, **delayed about 15 minutes** and marked “Delayed” | Twelve Data, if your plan includes the exchange |
| Currency pairs | Finnhub (OANDA) | Twelve Data |
| Dividends | Alpha Vantage | — |

- Free plans don't include bid and ask for stocks or currencies, so the spread is estimated from the last trade price and marked “est.”. Crypto uses Coinbase's real best bid and ask.
- Twelve Data's free plan allows 8 requests a minute and 800 a day. The app gives priority to the symbol on screen and to symbols with orders or positions, and shows the day's usage in the status bar.
- Free data for non-US exchanges is limited, and some free plans don't include them at all. If a symbol shows no price, a paid plan from either provider would add it.
- Until a live currency rate arrives, balances are valued with the European Central Bank's daily reference rate. Orders never fill on reference rates.

## How orders execute

- Buys fill at the ask, sells at the bid.
- Orders execute only while their exchange is open, following each exchange's hours and holidays (built in for 2026–2027). US limit orders can opt in to pre-market (from 04:00) and after-hours (until 20:00).
- Day orders expire at the close; GTC orders stay until cancelled.
- A market order placed while the market is closed waits for the first price of the next session.
- **When the app reopens**, orders that would have triggered while it was closed are filled from price history at the price they would have received, and marked “Catch-up”.
- Margin: 50% initial and 30% maintenance on stocks above $5. Stocks under $5 and crypto aren't marginable, and crypto can't be shorted. Negative cash balances pay margin interest daily. If equity falls below the maintenance requirement you get a margin call; positions are sold automatically if equity drops below 80% of the requirement or the call lasts 24 hours.

## Dividends

- You get a dividend if you held the stock at the start of its **ex-dividend date** (that is, you owned it at the previous close). Buying on the ex-date doesn't qualify; selling on the ex-date still does.
- On the ex-date it appears as **Pending** in the Dividends tab; on the **payment date** the cash arrives in the stock's currency.
- **Withholding tax** is taken at the rate a Canadian resident pays at source: US 15%, Canada 0%, UK 0%, Netherlands 15%, Germany 26.375%, France 25%. Change them in **Settings → Fees**.
- **Short positions** are charged the full dividend on the payment date.
- **Reinvestment** (off by default, **Settings → Trading**) buys whole shares with each net payment at the ask, with no commission. Any remainder stays as cash.
- Dividend data comes from Alpha Vantage (25 requests a day). Each stock you hold, or traded in the last 90 days, is checked every three days. Coverage is best for US stocks. London amounts are assumed to be in pence, like London prices.
- If the app was closed over an ex-date, the dividend is still recorded the next time it opens, based on what you held at the time.

## Default fees

All of these can be changed in **Settings → Fees**.

| Fee | Default |
|---|---|
| Stock commission | 9.95 per trade, in the trade's currency |
| Crypto | 0.5% of the trade |
| Currency pairs | 0.002% of the trade, minimum C$2 |
| Currency conversion | 1.5% |
| Margin interest | 9% a year on negative balances |
| Short borrow fee | 0.5% a year (overrides per symbol) |
| Dividend withholding | US 15%, TSX 0%, LSE 0%, Xetra 26.375%, Paris 25%, Amsterdam 15% |
| UK stamp duty | 0.5% on LSE share purchases (ETFs exempt) |
| French transaction tax | 0.4% on Paris share purchases (ETFs exempt) |
| US regulatory fees on sales | FINRA TAF 0.000166/share (max $8.30); SEC fee rate is configurable |

## Keyboard

Press **⌘/** in the app for the full list.

| Keys | Action |
|---|---|
| **⌘K** or **/** | Command bar (or just start typing) |
| **⌥B / ⌥S** | Buy / Sell |
| **⌥M ⌥L ⌥T ⌥R** | Market, limit, stop, trailing stop |
| **⌘↩** | Submit order |
| **⌥F** | Close position · **⌥C** cancel orders in this symbol |
| **⌥W** | Add to watchlist · **⌥A** price alert · **⌥X** convert currency |
| **⌥1–⌥5** | Chart interval |
| **⌘1–⌘7** | Positions, Orders, Trades, Balances, Dividends, Activity, Alerts |
| **↑ ↓** | Move through the watchlist; step prices and sizes in fields (⇧ for ×10) |

Command bar examples:

```
AAPL                         load a symbol (SHOP.TO, VOD.L, SAP.DE, MC.PA, ASML.AS, BTC-USD, EUR/USD)
B 100 AAPL                   market buy
S 50 @ 212.40                limit sell 50 of the current symbol
B 10 TSLA @ 240 TP 260 SL 230   bracket order
S 100 TRAIL 3%               trailing stop
B 100 AAPL @ 199 EXT GTC     extended hours, good till cancelled
CLOSE · CXL ALL · CXL 1042   close position, cancel orders
CONV 5000 CAD USD            convert currency
ALERT AAPL > 220             price alert
THEME paper                  switch theme
```

## Not included

Options, stock splits and other corporate actions, partial fills, and order book depth.

## Development

Plain HTML, CSS and JavaScript modules; no build step. To run locally:

```
python3 -m http.server 8000     # then open http://localhost:8000
node tests/engine.test.mjs      # order engine tests
```

| File | Purpose |
|---|---|
| `js/engine.js` | Account, orders, fills, fees, margin, interest, dividends, catch-up |
| `js/markets.js` | Exchanges, sessions, holidays, symbols |
| `js/data.js` | Market data feeds, request budgets, price history, exchange rates |
| `js/github.js` | Saving to the data repository |
| `js/ui.js`, `js/ticket.js`, `js/dialogs.js`, `js/command.js` | Interface |
| `js/chart.js` | Price chart |
| `js/themes.js`, `js/sound.js` | Themes and sounds |

# Walkthrough: investments (design, M6)

This designs investments before they're built (#342). It covers:
- holdings and performance, for one account and across accounts;
- allocation and diversification;
- equity compensation: grants, vesting, and what's coming;
- manual assets: property, vehicles, crypto;
- a phone, and the empty, loading and error states.

Its decisions are **I1–I16**, collected [at the end](#decisions). Monarch is the reference: what to
keep, and what Fiscus should do better. When the features ship, this is updated to match the built
screens and becomes their user guide.

**Status: designed.** The decisions were settled with the draft (#558). The screens are static HTML
prototypes in [`investments/prototypes/`](investments/prototypes/), styled with the app's tokens,
as for [goals](goals/prototypes/). Each is labeled as a prototype; they show what Fiscus should do,
not the built app, and are replaced by screenshots as the features ship.

The household is the Riveras again, Alex and Sam, **Hybrid**, seen by Alex in early 2027:

| Account | Whose | Value |
|---|---|---|
| Brokerage (Plaid) | Ours (joint) | $31,500.00 |
| Alex's 401(k) (Plaid) | Alex's own | $84,200.00 |
| Sam's Roth IRA (manual) | Sam's own, view-only to Alex | $22,900.00 |
| Alex's RSUs at Northwind | Alex's own | 400 unvested, 120 vested |
| House | Ours | $480,000.00 (estimate) |
| Coinbase | Sam's own, private | $6,100.00 (Alex sees only this balance) |

---

## 1. Holdings and performance

**Investments** in the sidebar opens one page for every investment account you can see, with each
account's own page one click away.

![Investments](investments/01-investments.png)

The top of the page:
- **Value now** and its change over the range (the range control as elsewhere, ADR 0011), split
  into **what you put in** (contributions less withdrawals) and **what the market did** (I3).
- **Return** for the range, time-weighted (I2), beside a benchmark if one is chosen (§2).
- A **value chart**, value and net contributions as two lines, so a fall that's a withdrawal
  doesn't read as a loss.

**Holdings**: one row per security across the accounts in view, merged by security (I1):

| Column | What |
|---|---|
| Security | Ticker and name, its type (stock, ETF, fund, bond, cash, crypto, other) |
| Quantity, price | Price as of its date, which shows when it's not today |
| Value, weight | Its share of what's in view |
| Cost basis, gain | Unrealized gain, in money and percent; "—" when the basis isn't known (I4) |
| Day change | Only when prices are under a day old |

Opening a row shows **where it's held** (each account's lots: date, quantity, basis), its price
history, and its transactions: buys, sells, dividends, splits, fees.

![A holding](investments/02-holding.png)

**One account up close** is the same page scoped to it, plus its cash, its contributions this
year against the limit when the account is tax-advantaged (M8 owns the limits, ADR 0010, and tracks
them through the year, #563), and
its activity.

![One account](investments/03-account.png)

**I1. Holdings merge by security across accounts, and show where each is held.** Owning VTI in
three accounts is one row of $X, with its three accounts inside. Monarch lists per account, which
hides how much you really have in one thing.

**I2. Return is time-weighted, with money-weighted beside it.** Time-weighted return (TWR) is what
the investments did, whatever you added or took out, and is what a benchmark compares with.
Money-weighted (the IRR of your own cash flows) is what *you* earned, timing included. Both are
shown on the account and the whole, with a one-line explanation; the headline is time-weighted.

**I3. A change in value is split into what you put in and what the market did.** The same idea as
goals' G12: a withdrawal is never a loss, and a deposit is never a gain.

**I4. Cost basis comes from the bank when it has it, from lots when Fiscus has them, else it's
unknown, never guessed.** Plaid gives a basis per holding for most brokerages. For a manual account,
Fiscus keeps lots from the buys entered or imported (first in, first out by default, I5). An unknown
basis shows "—" and leaves that holding out of gains, saying so, rather than counting its whole
value as gain.

**I5. Lots are first in, first out unless you choose another method per account.** FIFO, or
specific lots when a sale is entered by hand. Average cost for mutual funds. Only for tax reporting
later (M8); gains on screen follow the account's method.

---

## 2. Allocation and diversification

**Allocation** is a tab: what you own by **asset class** (US stocks, international stocks, bonds,
cash, real estate, crypto, other), and switchable to **sector**, **account**, **tax treatment**
(taxable, tax-deferred, tax-free; ADR 0010's account tax treatment) and **owner** (yours, Sam's,
Ours; I9). A treemap on desktop, bars on a phone.

![Allocation](investments/04-allocation.png)

**I6. A fund counts by what's in it, when that's known.** A total-market fund is mostly US stocks;
a target-date fund is a mix that changes. Look-through uses free fund data where it exists (the
roadmap's P2 "fund details from free sources"; no Morningstar). Without it, a fund counts as its
own category's class, and the screen says which funds aren't looked through.

**I7. You can override a security's class or sector, for the household.** The override is the
household's (everyone who sees the security sees the same split) and shows as changed. A target
mix is set the same way: per asset class, with the gap to it shown.

**Diversification**, below the allocation, says what stands out, in words, without advice:
- **Single-stock weight**: "Northwind is 31% of what you hold" past a threshold (default 10%).
- **Concentration**: the top 5 holdings' share.
- **Overlap**: funds that hold much the same thing ("VTI and VOO overlap 82%"), from look-through.
- **Cash drag**: cash above a threshold in investment accounts.

**I8. Insights describe; they don't advise.** "Northwind is 31% of what you hold", never "sell
Northwind". Each can be dismissed, and doesn't come back until it changes.

**Benchmark** (P2): compare the time-weighted return with an index fund chosen once (default VT,
the whole world) or a 60/40 mix, on the value chart and in the return.

---

## 3. Shared and private

**I9. Investments follow account visibility, and the lens (ADR 0006).** An account you see in full
and one shared view-only (Sam's Roth IRA) show their holdings; one you see as a balance only
(Sam's private Coinbase) adds only its value to the totals and nothing of what's in it. The lens
(Ours / Mine / everyone's) filters by account owner, as net worth does. Allocation **by owner** only
appears where there's a choice.

---

## 4. Equity compensation

**Equity** is a section of Investments (and an account type for the grant holder): **grants**,
each with its type (RSU, ISO, NSO, RSA, ESPP), the company and ticker, the number of shares, the
grant date and price, and the **vesting schedule** (a cliff, then monthly or quarterly; or custom
dates and amounts).

![Equity](investments/05-equity.png)

What it shows:
- **Vested and unvested**, in shares and today's value. Options show their **spread** (price less
  strike) and are worth nothing below water.
- **Upcoming vests**, the next twelve months, as a list and on the calendar beside bills (bills
  walkthrough §5), with each one's value at today's price.
- **What vests isn't income until it does**: a vest adds the shares to the holder's holdings (in
  the brokerage account it lands in, when they say which) and is noted as income in the month,
  for reports and M8's taxes, never as cash in a budget.

**I10. Equity is entered by hand; nothing to sync.** Plaid doesn't carry grants. Entering a grant
takes the grant letter's numbers; a CSV of vests can be imported. Vested shares that land in a
synced brokerage are matched to it from then on.

**I11. Unvested equity isn't net worth.** It shows beside net worth ("plus $48,000 unvested"),
never in it. It can be forfeited.

**I12. A vest tells its holder a week ahead** (a notification rule, off by default), with the
shares and their value.

---

## 5. Manual assets: property, vehicles, crypto

**Add account → Something else you own**: a home, a car, crypto, collectibles, or other. Each has
a value you set, with a date, and optionally a **trend**:

![Something else you own](investments/06-add-asset.png)

| Kind | Trend | Notes |
|---|---|---|
| Home, land | appreciation, % a year (default none) | A mortgage can be linked, so equity shows |
| Vehicle | depreciation, % a year (default 15%) | A car loan can be linked |
| Crypto | by price, from coins held: quantity per coin | Read-only exchange keys or public addresses are P2 |
| Collectible, other | none | |

**I13. A manual value is yours to set; a trend only moves it between your updates.** Each update
is a balance snapshot (the same history as any account, ADR 0011), and the trend carries it
forward daily until the next. The value always says when it was last set, and asks again after a
year.

![A home](investments/07-house.png)

**I14. Crypto counts as holdings, by coin and quantity, priced like securities.** So it's in
allocation and performance as any holding, not a single opaque number.

**I15. Valuation providers are pluggable, off by default** (ADR 0004): a home estimate or a
vehicle value from a provider the server's admin sets up, shown as a suggestion you accept, never
applied silently.

*As built (#152):* a home, car or other asset valued by hand has a **yearly change** on its page
(**Value**): a percentage it grows or shrinks by between the values you set, compounded daily and
written as `computed` balances, so net worth moves with it. A new car starts at -15%; a home at
none. Each value you set is the new starting point. **Server → Home values** sets the provider:
**RentCast** first (a free key covers 50 estimates a month), its key encrypted with the instance
key and never shown; none by default. A home's **address** is encrypted with the household key and
seen by its owners only. With a provider, the worker asks for an estimate soon after an address is
set, then about once a month, sending the address and nothing else; a provider that's down or over
its limit is asked the next day. The estimate shows with its range and date, with **Use this
value** (today's value, set by hand like any other) and **Check again** (at most once a day). Only
US-dollar homes are estimated. Vehicle valuation from a provider isn't built. A home with an address links to
**See it on Zillow** (#152): Zillow's page for the address, opened in the person's own browser
with no referrer, to check its Zestimate and set the value by hand. The server asks Zillow nothing.

---

## 6. Prices

**I16. Prices come from the server's price provider, daily, for what's held, and a manual price
always wins.** The worker fetches closing prices once a day for every security any household holds
(not who holds it: the provider sees tickers, never households). A price older than a trading day
says so. A security the provider doesn't know asks for a price, and a manually set price is kept
until replaced. Synced accounts' prices come with their holdings and are used when newer.

*As built (#143):* Server → Prices sets the provider: **Finnhub** first (a free key covers daily US
closes), its key encrypted with the instance key and never shown. None is set by default, so
households set prices by hand until an admin chooses one (the open question, settled as proposed).
The worker asks once a day for each ticker held (`fiscus_held_tickers`: tickers only), checking
hourly, so a ticker first held later in the day is priced within the hour, and one the provider
doesn't know is asked again the next day. It records the closes in `prices`, which belongs to no
household; a provider that's down leaves the last
prices, each with its date. A holding is valued at the price set by hand, else the newest of the
server's close and the bank's or the last trade's, and says which (**Set a price** on each
holding).

*As built (#142):* an investment account entered by hand is **valued from its holdings**, so net
worth follows the market. From its first trade on, its balance each day is what it held that day
at that day's price (the price set by hand from its day on; before that the newer of the server's
close and the last trade's), written as `balance_snapshots(source = holdings)`. Balances entered
before the first trade stay; those after it are replaced, and **Update balance** gives way to a
link to its trades. Only securities are counted, not uninvested cash, and a security with no price
yet, or in another currency than the account's, is left out. A trade or a price set by hand
revalues it at once; the worker revalues every household's after each price check, writing only
what changed. Deleting its last trade gives it back the balances entered before. Balances can still
be entered or imported for days before its first trade, never on or after it; in `transactions`
mode its cash transactions compute nothing from that day on (#581–#583). A closed one is valued
through the day it closed. Linking it to a bank keeps the days valued so far as entered balances
(D5), and one that has synced is never valued from its holdings again, also once disconnected
(#587). A close quoted in another currency than the security's isn't used: Finnhub's are recorded
as USD (#586).

*As built (#142):* **Update holdings** saves copying every trade: pick an account entered by hand
and a day (today by default), and type what it holds, as the brokerage's positions page shows it,
plus its **cash**. Each difference from what Fiscus has is recorded that day as a transfer in or
out ("Holdings updated"), so the value follows daily prices from then on; history before it is
what the trades said. A security added this way has no known cost (I4). A fund no provider prices,
like a 401(k)'s collective trust with no ticker, takes its **unit price** from the statement (a
price set by hand). Cash is a holding in the account's currency, always worth its face value and
never sent to a price provider. Next: importing Fidelity's and Vanguard's positions and activity
files into it.

*As built (#142, step 1 of the import):* Fiscus reads a brokerage's files, in the browser, into
one statement: an **OFX or QFX investment statement** (the "download for Quicken" most
brokerages offer: positions, cash, buys, sells, dividends, reinvestments, transfers, splits,
fees, deposits), **Fidelity's Positions and Activity CSVs**, and **Vanguard's CSV** (holdings and
transactions). Columns are found by name. A money market fund that's the account's cash
(Fidelity's core "SPAXX**", Vanguard's settlement fund) is cash: sweeps to and from it are left
out, and its dividends are interest. A reinvested dividend is the income in, then a buy with
it. A row with no id of its own (CSV) gets one from its contents, so the same row imported twice
is skipped. A split in a CSV is left to the positions, which say what's held. Built from the
OFX 2.1.1 spec and the brokerages' download layouts, with made-up files in each layout as tests.

*As built (#142, step 2):* **Update holdings → From a file** imports a statement into an
account entered by hand. Drop the files (Fidelity's two CSVs together), pick the account in them
when there are several, and a preview says what it would do before anything changes:
- **Activity** comes in with what it did to the account's **cash**: a buy takes cash out, a sell
  or a deposit puts it in. A dividend, interest or a fee paid into or out of the cash is the
  market's in performance, not money put in. Activity already in is skipped, by its id.
- Over the days the activity covers it says what happened, so **"Holdings updated" entries
  there are replaced**. What was held the day before is **worked back from the positions**
  (what they hold now, less what the activity added), and recorded as held then: shares there
  before the file's history don't count as bought in it.
- The positions on their day are then matched as Update holdings would: nothing changes when
  the activity explains them, and what doesn't add up is said.
- A security with no ticker (a 401(k)'s trust) takes the statement's price, as typed in; one
  the file doesn't type is typed by the symbol directory.

*As built (#142):* the **Ticker** box suggests as you type, in Update holdings and Add a trade:
the household's own securities first, then **US-listed symbols** from Nasdaq's public symbol
directory (every exchange-listed stock and ETF with its name, downloaded weekly by the worker,
nothing sent; `SYMBOL_DIRECTORY=off` for a server that mustn't reach out), then, when those are
thin, **Finnhub's symbol search** with the server's price key, for mutual funds and the rest.
Finnhub sees only what's typed; what it finds is kept in the directory, so it's local next time.
Picking a suggestion fills the name. The SEC's ticker files were left out: they need a contact
email in every request, and their fund tickers come without names.

---

## 7. On a phone

![Investments on a phone](investments/08-phone-investments.png)

- Investments opens on value, return and the chart; holdings are a list below, one line each
  (name, value, gain), opening to the same detail.
- Allocation is bars, not a treemap.
- Equity's upcoming vests are a list.

---

## 8. Empty, loading, and error states

![No investments yet, and its other states](investments/09-empty.png)

| Where | State | What shows |
|---|---|---|
| Investments | No investment accounts | Connect a brokerage, add one by hand, or add equity or something else you own |
| Investments | Connected, holdings not read yet | "Reading your holdings from <bank>…", then the page |
| A holding | No cost basis | "—" for gain, and "Add a cost basis" |
| A holding | Price stale | The price's date, and "Set a price" |
| Allocation | Funds not looked through | Which funds, and that they count as their own class |
| Equity | No grants | "Add a grant", with what it needs from the grant letter |
| Manual asset | Value a year old | "Still about $480,000?" with Update |
| Prices | Provider unreachable | Last prices kept, each with its date; nothing breaks |

---

## 9. What ships first

| Step | What | Issues |
|---|---|---|
| 1 | Securities, holdings, lots and investment transactions, from Plaid and by hand (by hand built, valued daily into net worth; Plaid later) | #87, #142 |
| 2 | Daily prices and the price provider (built) | #143 |
| 3 | Performance: value split, TWR and money-weighted, gains (on Investments, each account's page and realized gains built; the MCP next) | #144 |
| 4 | Allocation, overrides, diversification insights (allocation, overrides and tax treatment built; target mix and insights next) | #145, #148 |
| 5 | Manual assets and crypto (homes in allocation, coins as holdings, values with a trend built; wallets and ZIP trends next) | #146, #151, #152 |
| 6 | Equity compensation (grants, vesting and values built; vests into holdings next) | #149 |
| 7 | Benchmarks, fund look-through (benchmarks built) | #147, #150 |

---

## 10. Compared with Monarch

**Keep:** holdings and performance from synced brokerages, allocation by class with overrides,
manual assets, a benchmark.

**Do better:**
- **One row per thing you own**, across accounts (I1).
- **Return that isn't fooled by deposits**: the value split (I3) and time-weighted return (I2).
- **Unknown basis is unknown**, never shown as all gain (I4).
- **Equity compensation**, with vesting and upcoming vests (I10–I12). Monarch has none.
- **Shared and private** investments in one household, each seen only as far as its visibility
  allows (I9).
- **Crypto as holdings**, not a balance (I14).

---

## Decisions

| # | Decision | Shapes |
|---|---|---|
| I1 | Holdings merge by security across accounts, showing where each is held | #142, #144 |
| I2 | Return is time-weighted (headline) with money-weighted beside it | #144 |
| I3 | A change in value splits into what you put in and what the market did | #144 |
| I4 | Cost basis from the bank, else from lots, else unknown; never guessed | #142, #144 |
| I5 | Lots are first in, first out unless chosen otherwise per account | #142 |
| I6 | Funds count by what's in them when free data says; else as their own class | #145, #150 |
| I7 | Class and sector overrides are the household's; a target mix per class | #148 |
| I8 | Diversification insights describe, never advise; dismissable | #148 |
| I9 | Investments follow account visibility and the lens | #142, ADR 0006 |
| I10 | Equity is entered by hand or imported; vests land in a brokerage when told which | #149 |
| I11 | Unvested equity shows beside net worth, never in it | #149 |
| I12 | A vest can notify its holder a week ahead (off by default) | #149 |
| I13 | Manual values are yours; a trend only moves them between updates | #146, #152 |
| I14 | Crypto is holdings by coin and quantity, priced like securities | #151 |
| I15 | Valuation providers are pluggable, off by default, and only suggest | #152, ADR 0004 |
| I16 | Daily prices from the server's provider, for what's held; a manual price wins | #143 |

## Open questions

- **Zillow for home values (#152, follow-up).** The Zestimate itself can't be read by the server:
  Zillow's public API closed in 2021, Bridge is for MLS members and brokers, and its terms forbid
  scraping (the paid "Zillow API" services are scrapers). Zillow's ZIP-level home value index
  (ZHVI) is free for public use with attribution. Proposal: **Follow the local market**, a home's
  value moved monthly by its ZIP's ZHVI from the last value set (the server downloads the whole
  file, so it reveals no one's ZIP; only a ZIP needed, not the address); and **See it on Zillow**,
  a link that opens Zillow's page for the address in the person's own browser, to check the
  Zestimate and set it by hand. RentCast stays optional. Check Zillow's and FHFA's terms first;
  FHFA's ZIP index is yearly and experimental, so Zillow's monthly one fits better.

- **Plaid investments billing.** Investments is consented at Link already (PLAID_PLAN), billed on
  first `/investments/holdings/get`. Read it for every investment account, or only once someone
  opens Investments? Proposal: on first visit, then with each sync.
- **Which price provider by default (settled with #143):** manual only until an admin sets one up,
  with Server → Prices beside Server → Email; Finnhub is the first provider.
- **Goals' growth rate (#140) from history.** Once performance exists, a goal on an investment
  account could suggest its account's long-run return instead of 5%. Proposal: later, as a
  suggestion only.

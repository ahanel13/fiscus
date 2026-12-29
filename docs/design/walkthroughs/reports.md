# Walkthrough: reports and the dashboard (design, M7)

This designs reports and the dashboard before they're built (#343). It covers:
- the dashboard at a glance;
- cash flow and spending, down to the transactions behind a number;
- comparing periods;
- net worth over time;
- exporting a report;
- a phone, and the empty, loading and error states.

It also settles, more briefly, what comes later in the milestone: other currencies (#43), saved
reports (#163), arranging the dashboard (#161), scheduled emails (#164) and the departure
statement (#259).

Monarch is the reference: what to keep, and what Fiscus should do better. When the features ship,
this is updated to match the built screens and becomes their user guide.

**Status: designed.** Decisions are numbered **R1**, **R2**, … and collected
[at the end](#decisions), with the issues they shape. Settled in review: **R3** (what counts as
income, which changes numbers already on the dashboard), **R4** (contributions), **R11** (no chart
library, in place of ECharts) and **R12** (PDF by printing). The [open questions](#open-questions)
each have a proposal.

**About the screens.** They're static HTML prototypes in
[`reports/prototypes/`](reports/prototypes/), styled with the app's tokens. Each is labeled as a
prototype, and shows what Fiscus should do, not what it does yet. The household is the Riveras
again, Alex and Sam, **Hybrid**, seen by Alex on October 26, 2026. October's shared spending is
the [budgeting walkthrough](budgeting.md)'s, category by category: $4,043.93 in both. Everything
is invented; the arithmetic between screens agrees.

**What's there already.** Reports isn't starting from nothing:

| Built | Where |
|---|---|
| Money in, out and net per period, with comparison and averages | `CashFlowService.get`, the dashboard's cash flow card |
| Totals by category or merchant name | `CashFlowService.breakdown`, only the MCP's `GetSpendingByCategory` uses it |
| Net worth by day, week, month…, under a lens | `AccountsService.netWorth`, the dashboard and Accounts |
| Daily balances for every account | `balance_snapshots` |
| Ranges, granularity, comparison, "so far" | `resolveRange()` and the header's controls (ADR 0011) |

So most of the milestone is screens over these, and making them count the same way (R3, R4).

---

## 1. The dashboard

![The dashboard](reports/01-dashboard.png)

It answers, in order: is there anything to do, where do we stand, are we on budget, is more coming
in than going out, what's coming, what just happened. Each card opens the page it summarizes.

| Card | Period | Whose |
|---|---|---|
| To review; a bank that needs attention; getting set up; the weekly recap | now | yours to act on |
| Net worth | the page's range | the lens |
| Budget | this budget month | Ours, or yours under **Mine** |
| Goals | now | the lens |
| Cash flow | the page's range | the lens |
| Coming up | the next 14 days | the lens |
| Recent transactions | the last 5 | the lens |

**R1. The page's range moves net worth and cash flow; every other card says its own period.** A
budget is a month and bills are the days ahead, whatever range is chosen. A card says which period
it's showing, so two numbers side by side are never mistaken for the same one.

*As built (#154):* in that order, with the recap first. Coming up is what Bills & recurring shows,
whatever the lens, as that page has none; it leads with anything late. Under someone else's lens
there's no budget and no goals: theirs are theirs alone (budgeting D3).

A card shows only when the household uses what's behind it: no budget, no Budget card. In its
place is nothing, not an advertisement. Net worth and cash flow are always there.

---

## 2. Reports

**Reports** in the sidebar has four reports as tabs, **Cash flow, Spending, Income, Net worth**,
and **Saved** once it's built (§8).

**R2. A chart is a way to look at a report, not a report.** The flow (Sankey) is a view of Cash
flow; the treemap is a view of Spending and Income. Switching between bars and treemap keeps the
range, lens, filters and comparison, and the total above doesn't move. All of it is in the URL
(ADR 0011 §5), and the report reopens as you left it.

### Cash flow

![Cash flow](reports/02-cash-flow.png)

Money in, money out and net for each period, as bars with a line for net, then a table with the
same numbers. Choosing a period, in the chart or the table, shows what made it up beside it.
October is hatched and says "so far", and averages leave it out (ADR 0011 §3).

*As built (#157):* `/reports/cash-flow`, linked from the dashboard's card with its range and lens.
The totals, the bars with net, the table, and the chosen period's categories (`GET
cash-flow/breakdown`), each opening Transactions. The chart is one tab stop: the arrow keys move
between periods. Reports remember their own range. The tabs come with the second report.
The big numbers are the open period's: the latest week, month or quarter, or the one chosen, each
with the average per period. The whole range's are below them, and are what a comparison compares.
The range and its slices sit side by side and read as one: "This year, by week". The totals below
are headed by the range's name ("This year so far").
A period the range cuts into says "part of it", not "so far". Nothing here is red: a refund, or a
week with no paycheck, is below zero and nothing's wrong.

**R3. Every report counts as budgets do: a refund lowers its category, it isn't income.** Today
cash flow goes by the sign: any deposit that isn't a transfer is money in. So an $89 refund from a
shoe shop adds $89 to income and leaves $89 too much in Shopping, while the budget (budgeting D1)
shows Shopping $89 lower. Instead:
- **Money in** is what's in an income category, less anything taken back from one.
- **Money out** is everything else, less refunds. A category refunded more than was spent in it
  shows as money back, below zero.
- **Uncategorized** goes by its sign, until someone categorizes it: a deposit is money in.
- **Never counted**, as now: transfers, settle-ups, excluded transactions, and a split's parent
  (its parts count).
- **Paid from a goal** counts: the money went out this month. Budgets leave it out (goals G6),
  so the Spending report says "includes $1,200.00 paid from goals" when it does.

Net doesn't change. Money in and money out both get smaller by the refunds. Cash flow, the weekly
recap and the MCP's `GetCashFlow` and `GetSpendingByCategory` change together, with one function
behind them, and the release notes say why the numbers moved.

**R4. Contributions show under Ours and Mine, on their own line.** Many couples are paid into
their own accounts and move money to joint ones. Those are transfers, so today **Ours** has
spending and nearly no money in, and looks as if it loses thousands every month; **Mine** looks
better than it is.
- **Ours**: "From Alex" and "From Sam", beside shared income.
- **Mine**: "To Ours", between money out and net.
- **All**: neither, since the money never left the household.

They're the figure budgets already use (budgeting D2), so the two pages agree. In a household where
one member can't see another's own account, the joint side still shows who it came from, as a
member and never an account (ADR 0006 F1).

### The flow

![The flow of October's shared money](reports/05-flow.png)

**R5. The flow goes from where money came from to where it went, and always balances.** Income
categories (and contributions) on the left; spending by group on the right, opening to categories.
What wasn't spent is **Left over**. When more went out than came in, the difference is on the left
as **From savings**, so both sides are always equal. Groups under 1% are gathered into **Smaller
groups**. It has no comparison: two flows can't be read on top of each other.

*As built (#159):* **Flow** beside Bars, for the open period, with arrows to the one before and
after. Its names open their transactions. A group that got back more than was spent is on the left,
as **Back from** it. It uses the categories already loaded, so there's nothing new in the api.

### Spending, and Income

![Spending](reports/03-spending.png)

Spending by group, opening to categories, with a panel for the one chosen: its total, its change,
its merchants, and a link to its transactions. **Income** is the same report for income categories.

- **By** category, merchant, tag, or who it's for (Ours, yours, Sam's; only under **All**).
- **Bars**, **Treemap**, or **Over time**: the same rows stacked by period, the seven largest and
  the rest as one.
- **Filters**: accounts, categories, merchants, tags, and an amount. They're the
  Transactions page's, in the same panel; filtering by merchant is new there too, since links
  from a report need it (R6).

![The same report as a treemap](reports/04-treemap.png)

Choosing a group in the treemap zooms into its categories, then a category's merchants, with the
way back above it. A block too small for its name shows it on hover or focus. Every one is in the
table below.

*As built (#160):* **Treemap** beside Bars, for the open period. It starts with every category,
each group's together in its color. By merchant or by who it's for it has one level. How far in
you are is in the URL. Blocks are tinted rather than filled, so names read in light and dark.

*As built (#158):* `/reports/spending` and `/reports/income`, one page for both, by category,
merchant, tag or who it's for, from `GET cash-flow/report`. As in cash flow, the big number is the
open period's, with the average and the range's total below. The bars stack the seven largest
lines and the rest, so **Over time** isn't a separate view. Each line has the open period, the
average and the range; a group opens to its categories in place, instead of a side panel, and
Income lists its categories without a group. Filters are accounts, categories and tags; by
merchant and by amount aren't built, nor a category's merchants. By tag, the bars are one color,
since tags can overlap.

**R6. Every number opens the transactions behind it, and they add up to it.** Any bar, block,
band, row or total leads to Transactions with the same range, lens and filters, plus what was
chosen. That page shows the total of what's listed, and a test for each report checks that it's
the same to the cent. It's what makes a report believable.

*As built (#157):* Transactions takes `flow` (`in`, `out` or `any`): only what cash flow counts,
with how many there are and what they come to. Contributions don't open anything yet: they're
transfers, which the list can't filter to.

**R7. By tag, the rows can add up to more than the total, and the report says so.** A purchase
tagged *Vacation* and *Kids* counts in full under each. The total counts it once, with "$310.00
has more than one tag" below. Untagged is a row. No treemap or flow by tag, since both need parts
that make a whole.

---

## 3. Comparing periods

**R8. An unfinished period compares with the same days before.** October 1–26 against September
1–26, not all of September. `comparisonRange()` does this already; the screen says both ranges
by their dates. Compare with the period before, or the same one last year.

- A row shows the change in money. Percentages are only on the total: "Coffee +100%" for
  $2 is noise.
- **new** when there was nothing before, **same** when nothing changed.
- More spending isn't red, nor less green. Whether $168.48 more on food is bad isn't Fiscus's to
  say (style guide §6).
- When the earlier period starts before your first transaction, there's no comparison, and the
  report says why. Half a month of data would make everything look like it doubled.

---

## 4. Net worth over time

![Net worth](reports/06-net-worth.png)

The line over the range, with the chips every balance chart has. Below it, **by type** (cash,
investments, credit cards, loans, homes and other things you own) at both ends of the range,
opening to accounts; and **by owner**.

*As built (#156, #155):* `/reports/net-worth`, from `GET net-worth/report`, which gives each account
you see at the end of every period. The big number is the end of the open period, with its change
and the range's. By type and by owner add up to it, and a line opens to its accounts. An account
that starts inside the range is listed under the chart rather than marked on it. The ranges are
the reports' shared ones, not chips, and there's no comparison.

**R9. By owner shows each member's, and what's Ours, once each.** "Yours alone", "Sam's alone" and
"Ours" add up to **Together**. **Mine** in the lens is a different question, what's yours counting
your share of joint accounts, so the card says how one becomes the other. Hidden where the lens is
(on your own, or Combined).

**R10. "Visible to you" is on every total, and nothing hints at what isn't.** A member with
accounts you can't see doesn't have a row reading "private", and no total says it's incomplete
because of someone. The words are the same for everyone, always (accounts-and-visibility).

An account counts from its first balance, so adding one makes a step up. The chart marks the day:
"Brokerage added". Otherwise the biggest rise in net worth is usually paperwork. Investments keep
their own split between what you put in and what the market did (investments I3).

---

## 5. How charts are drawn

**R11. Charts are the app's own SVG, with no chart library.** The plan was ECharts. Since
then, every chart built (balances, goals, payoff, performance, allocation) is a small React
component drawing SVG. Carrying on that way:
- **They follow the theme** through the CSS variables, dark mode included, with no second theme to
  keep in step.
- **They can be used without a mouse or sight**: real elements that take focus and have names. A
  canvas is one opaque picture.
- **They print** sharply, which R12 needs.
- **The content security policy stays strict.** ECharts' ordinary tooltips are HTML with inline
  styles, which `style-src 'self'` blocks; it would need its canvas-drawn ones.
- **The page stays small.** Only the layouts are hard, and `d3-sankey` and `d3-hierarchy` do just
  those, as plain functions, loaded with the Reports page. *As built:* both turned out small enough
  to write and test here (`squarify.ts`, `money-flow.ts`), so there's no library at all.

The cost is drawing axes and hover ourselves, which `BalanceChart` and `PerformanceChart` already
do; the shared parts move into one module first. Every chart has a table of the same numbers on
the page, and colors never carry meaning alone.

---

## 6. Exporting

![Export](reports/07-export.png)

**R12. An export is what's on screen: the same range, lens, filters and comparison.** Its first
lines say so, with whose view it is and when it was made.

| Format | What's in it |
|---|---|
| **XLSX** | The report on one sheet, its transactions on another. Amounts are numbers, dates are dates |
| **CSV** | The report's table, or its transactions |
| **PDF** | The report laid out for paper, through the browser's **Print or save as PDF** |

- **Transactions** gets the same Export, for the list as filtered.
- **PDF is the print view**, not a second renderer on the server: a server one would mean shipping
  a browser in the api's image, to draw what the browser in front of you already can.
- An export has only what the caller can see (permissions HH-13), made by the api in their own
  context. It isn't kept on the server.
- Text cells that start like a formula are written so a spreadsheet won't run them: a merchant's
  name is someone else's text.
- Private notes are left out unless asked for: files get forwarded.

*As built (#162):* **Export** on every report and on Transactions. The files are made in the
browser, from the report on screen and `GET transactions/export`: the list's own query, every
page, up to 50,000 rows. A report's file has every period, not only the open one; its groups are a
column, so adding up the rows gives the total. Text cells are only ever text in the spreadsheet,
and in CSV one that would run gets an apostrophe. Cash flow's transactions are what it counts, so
contributions, which are transfers, are in its table but not among them. Printing is in light
colors whatever the theme, and only for reports: Transactions loads its list as you scroll.

---

## 7. Other currencies

**R13. Amounts convert when they're read, at the day's rate, and say when they are.** As the data
model settled (§3.4): a transaction at its date's rate, a balance at that day's, the last rate
before it on weekends. The European Central Bank's daily reference rates are the first
`FxRateProvider`: free, no key, about 30 currencies. The worker downloads the whole daily table, so
it tells no one which currencies a household uses, and only once some account on the server isn't
in its household's currency. An admin can turn it off.

- A converted total is marked "≈", and hovering shows the original amount and the rate.
- A currency without a rate stays out of totals and is listed, as now ("3 transactions in EUR
  aren't included"). Cash flow names only one such currency today; it should name each.
- Budgets, the recap and net worth convert through the same helper, or they'd stop agreeing with
  reports.

---

## 8. Later in the milestone

**R14. A saved report keeps the question, not the answer.** Its name, report, view, range as
intent ("last 3 months"), filters and lens. It's yours, or shared with the household; a shared one
shows each person their own numbers, from what they can see. Its lens is relative too: **Mine** is
whoever's looking.

**R15. Each person arranges their own dashboard.** **Arrange** turns cards on and off and moves
them, as arranging Accounts does. The order in §1 is the default, by finance style. A saved report
can be a card. The banners at the top (review, a broken bank) can't be turned off: they're only
there when something needs doing.

**R16. Scheduled emails send a saved report, weekly or monthly, to yourself.** Built in your own
context as the recap is (SYS-02), through the server's one mail server, following the detail level
in your notification settings (bills D17). There are no attachments, and no sending to other
addresses: a link in the email opens the report, signed in.

**R17. The departure statement is its own page, made from these parts.** Net worth by owner (R9)
on the departure date, each joint account's balance and contributions (R4), and the final
settle-up, laid out for print (R12) and labeled "for information, not legal or financial advice".
Reached from moving out, and by each side for what they can see.

**Business tracking** (#49) becomes a filter, business or not, on Spending, Income and Cash flow,
rather than a fifth report. **Sync range across pages** (#70) is a switch in Preferences: one
remembered range instead of one per page.

---

## 9. On a phone

![The dashboard on a phone](reports/08-phone-dashboard.png)
![Spending on a phone](reports/09-phone-spending.png)

- The dashboard is the same cards in one column.
- Reports is under **More**: a list of the four, each a page of its own.
- A row's amount and change are on its line, with the bar below. Choosing it opens the panel as a
  sheet.
- **The flow isn't drawn on a phone**: its labels can't fit. The same numbers are shown as two
  lists, in and out. The treemap is, one level at a time.

---

## 10. Empty, loading, and error states

![Empty states](reports/10-empty.png)

| Where | State | What shows |
|---|---|---|
| Any report | No transactions at all | "Nothing to report yet", with Add an account and Import a file |
| Any report | None in this range, or with these filters | When your transactions start, with Show all time; or Clear filters |
| Any report | Loading | The page's shape in gray. Changing the range keeps the old chart, dimmed, until the new one is there |
| Any report | Couldn't load | "Couldn't load this report", with Try again. Never $0.00 |
| Dashboard | One card fails | That card says so; the others load |
| Cash flow | Periods before your first transaction | Left out, never zero |
| Comparison | Nothing before | "Your transactions start on March 2, so there's nothing to compare with" |
| Net worth | One day of balances | The number, and "The line starts tomorrow" |

---

## 11. What ships first

One PR each, in this order. **R3 goes first**: every later screen shows its numbers.

| Step | What | Issues |
|---|---|---|
| 1 (built, #618) | One way to count: refunds and uncategorized (R3), contributions (R4), for the api, the recap and the MCP | #157, #155 |
| 2 (built) | The Reports page and Cash flow: bars, table, a period up close, links to transactions (R2, R6), with the shared chart parts (R11) | #157 |
| 3 (built) | Spending and Income by category, merchant, tag and person, filters, comparison (R7, R8) | #158 |
| 4 (built) | Net worth by type and by owner (R9, R10) | #156, #155 |
| 5 (built) | The dashboard's new cards (R1) | #154 |
| 6 (built) | Export: CSV and XLSX, then print (R12) | #162 |
| 7 (built) | Treemap, then the flow (R5) | #160, #159 |
| 8 | Exchange rates and conversion (R13) | #43 |
| 9 | Later (P2): arranging the dashboard, saved reports, scheduled emails, the departure statement, sync range | #161, #163, #164, #259, #70 |

Reports are computed when asked for, with no cache. If one is slow on a real ledger, the cache keys
on what the reader can see (accounts-and-visibility, EDGE-08).

---

## 12. Compared with Monarch

**Keep:** the Sankey, drill-down from any chart, bars by period, the category, group and merchant
switch, filters on every report, a dashboard you can arrange.

**Do better:**
- **Whose money it is** in every report (the lens), with contributions between own and joint
  accounts where they belong (R4).
- **Fair comparisons**: the same days, and both ranges named (R8).
- **Numbers that agree** between reports, budgets and the list of transactions, tested (R3, R6).
- **Usable by keyboard and screen reader**, with the numbers as a table under every chart (R11).

---

## Decisions

| # | Decision | Shapes |
|---|---|---|
| R1 | The page's range moves net worth and cash flow; other cards say their own period | #154 |
| R2 | Four reports; the flow and treemap are views of them | #157, #158, #159, #160 |
| R3 | Reports count as budgets do: refunds lower their category, income is income categories | #157, #158, #128 |
| R4 | Contributions are their own line under Ours and Mine, and nothing under All | #155, #157 |
| R5 | The flow always balances, with Left over or From savings | #159 |
| R6 | Every number opens the transactions that add up to it | #157, #158 |
| R7 | By tag, rows can overlap; the total counts once and says so | #158 |
| R8 | An unfinished period compares with the same days before; no good or bad colors | #158 |
| R9 | Net worth by owner: yours alone, theirs alone, Ours, each once | #155, #156 |
| R10 | "Visible to you" always; nothing hints at what isn't | #155, #156 |
| R11 | Charts are the app's own SVG, with d3's layouts for the flow and treemap; no ECharts | #157, #159, #160 |
| R12 | An export is what's on screen: XLSX, CSV, and PDF by printing | #162 |
| R13 | Conversion on read at the day's ECB rate, marked; no rate, not counted | #43 |
| R14 | A saved report keeps the question; shared ones show each person their own numbers | #163 |
| R15 | Each person arranges their own dashboard | #161 |
| R16 | Scheduled reports go to yourself, with a link and no attachment | #164 |
| R17 | The departure statement is built from by-owner net worth, contributions and settle-up | #259 |

## Open questions

- **Uncategorized deposits in budgets.** Budgets take an uncategorized deposit off Uncategorized
  spending; R3 counts it as money in. Until it's categorized, the two would differ by it.
  Proposal: change budgets to match, since an unknown deposit is more often income than a refund.
- **Savings categories.** A transaction in the Savings group (Savings transfers, Investments)
  that isn't linked as a transfer counts as money out today, in cash flow and in budgets. Proposal:
  keep it so, since it did leave the accounts you can see, but show Savings as its own group in the
  flow and leave it out of the Spending report.
- **Icons (#423)** are in this milestone too, but aren't part of a report. Proposal: finish
  what's left of them on their own.

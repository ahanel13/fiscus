# Walkthrough: budgets and shared costs (design, M3)

This designs budgeting and shared costs before they're built (#339). It covers:
- which budgets a household gets, from how it handles money;
- setting up a first budget, in one step;
- a month in each of the four strategies;
- switching strategies;
- shared and personal budgets in one household;
- shared costs: split rules, who owes whom, and settling up.

Monarch is the reference: what to keep, and what Fiscus should do better.

When the features ship, this is updated to match the built screens and becomes their user guide,
as the [core ledger walkthrough](core-ledger.md) did.

**About the screens.** They're static HTML prototypes in
[`budgeting/prototypes/`](budgeting/prototypes/), styled with the app's tokens. Each one:
- is labeled as a prototype, and shows what Fiscus should do, not what it does yet;
- uses the same invented household as the earlier walkthroughs: the Riveras, Alex and Sam, a
  **Hybrid** household (ADR 0006 §8) seen by Alex;
- is set on October 26, 2026, with 5 days of the month to go.

The numbers agree from screen to screen: the October budget, the shared-costs statement, a
category's history and the annual view all come from the same transactions. To regenerate the
images after editing a prototype, see
[`budgeting/prototypes/README.md`](budgeting/prototypes/README.md).

Decisions are numbered (**D1**, **D2**, …) and collected [at the end](#decisions), with the
issues they shape.

**Simple by default.** Fiscus can do a lot here: four strategies, shared and personal budgets,
allowances, split rules. Very little of it is asked up front. A person on their own, or a couple
budgeting together, gets one budget in one click, as a list of categories with limits. The rest
is there when someone goes looking for it (D21–D24).

---

## 1. What a budget is, and what it counts

A **budget** belongs to a **scope** and runs a **strategy**:
- **Scope.** Either **Ours**, the household's shared budget, or **Mine**, one member's own. A
  household can have one Ours budget, and one Mine budget per member.
- **Strategy.** One of four (§3). Each budget picks its own, so the Riveras can run a shared
  zero-based budget beside Alex's own 50/30/20 (ADR 0006 §6).
- **Amounts.** Each month has an amount per category: what's budgeted or assigned. They're kept
  the same way whatever the strategy, which is what makes switching safe (§5).

**D1. A budget counts by attribution, as ADR 0006's spending views do.**
- **Ours** counts transactions attributed to two or more members, at their full amount.
- **Mine** counts transactions attributed to you alone.
- Attribution, not the account, decides which: groceries on Alex's own card, attributed to both
  of them, count in Ours. A split's parts count separately, so a Costco trip can be partly Ours
  and partly Alex's.
- **Never counted:** transfers, settle-ups (§9), and transactions marked excluded.
- **A refund** lowers its category's spending; it isn't income. An **uncategorized deposit** is
  money in until someone says what it is. Cash flow and the weekly recap count the same way, from
  the same code (`packages/ledger/src/counting.ts`).
- An attributed transaction is shared with everyone it's attributed to (ADR 0006 F1). So in a
  two-person household, both see the same Ours budget.

**D2. Contributions connect the budgets.** Many couples are paid into their own accounts and
move money to joint ones.
- Ours counts as **money in**: its shared income, plus transfers from members' own accounts into
  joint accounts. These are **contributions**: "Contribution from Alex, $2,600".
- Mine counts your own income, and shows your contributions as money going **to Ours**. A
  contribution is neither income nor spending, so nothing is counted twice.
- Contributions are also what joint-account funding targets (#113) track. Budget and Shared
  costs read the same figure.

**D3. Your own budget is yours alone.** No one else in the household sees a Mine budget, or that
it exists. Your spending can come from private accounts (ADR 0006 §4), and a budget would reveal
it. The one exception is an allowance (§7): the household budget shows how much each member gets.

**D4. Who can change what.**
- Ours: owners and members change it, and viewers read it. Each change goes into the household's
  activity ("Alex moved $41.30 from Groceries to Restaurants").
- Mine: only you.
- Two people editing the same amount at once: the first save wins, and the second is told
  (API conventions §8).

### Which budgets a household gets

**D21. The finance style decides, so setup asks nothing about whose budget it is.** Creating a
household already asks whether it's just you, and if not, how you handle money together (ADR
0006 §8). Budgets follow the answer:

| Household | Budgets | What you see |
|---|---|---|
| **Just me** | One, yours | **Budget**. No Ours · Mine, no Shared costs |
| **Combined** ("it's all ours") | One shared budget | **Budget**, covering everything. No switch, no settle-up |
| **Hybrid** (yours / mine / ours) | The shared one first; each person can add their own | Ours · Mine, once someone adds their own |
| **Separate** | Each person's own | Your budget, and Shared costs for what you split |
| **Roommates** | Each person's own | Your budget, with shared bills in Shared costs |

- **On your own, your budget is a personal one** (`member_id` set), even though it's the only one.
  Ours counts what's attributed to two or more people, which is nothing in a household of one.
  When someone joins, your budget stays yours and stays private, and a shared one can be added
  for what you share (§7a).
- **One budget shows no scope at all.** The page is just **Budget**: no switch, no "Ours" or
  "Mine" label. The words appear only when there are two budgets to tell apart.
- The style is shown on setup in one line, with **Change**, so a couple who set up as Hybrid
  aren't surprised by a shared budget.

---

## 2. Setting up a budget

| One step | Then check the amounts |
|---|---|
| ![Start a budget](budgeting/01-set-up.png) | ![Starting amounts](budgeting/02-starting-amounts.png) |

With no budget yet, the Budget page offers to start one in a single step:
- **Start from the last 3 months**, the main button, or **Start from zero**.
- One line says whose budget this is, from the finance style (D21), with **Change**.
- **Start from the last 3 months** opens the amounts to check before anything is saved.

**D5. Start from your history, as category limits, with no questions.**
- Most people arrive with months of imported or synced history, so the first budget shouldn't
  start at zero. Amounts are prefilled from the budget's **3-month average**: the last three full
  months, skipping empty ones as Fiscus's averages do, rounded to the nearest $5. Last month's
  figures, or zero, are a click away.
- Categories with no spending in those months are left out, and can be added any time.
- Nothing is saved until **Start budgeting**. Without enough history, setup starts from zero and
  says why.
- **The strategy isn't asked.** Every budget starts as **category limits**, the model most
  budgeting apps use and most people expect. The others are under **Change how you budget**
  once there's a budget, with the preview that shows what changes (§5). Asking someone to choose
  between four strategies before they've seen one is the fastest way to lose them.

---

## 3. A month in the budget

Every strategy has the same frame:
- **Header:** the period stepper (`‹ October 2026 ›`), the **Ours · Mine** switch, the strategy,
  and **Annual view**.
- **Summary strip:** four numbers that answer "how are we doing". Category limits shows it as
  Monarch does: **Left to budget** (income expected, less every limit and goal plan), then
  income, expenses, saving up and paying down, each planned against what's come in, gone out or
  moved, with a bar. What's left is green while there's some, grey at nothing, and red once
  spending is over. On a phone it folds away.
- **Income first:** each income category's expected amount beside what came in, and a total.
  Expected income isn't a limit, and isn't in "Budgeted".
- **Rows by category group:** the group with its totals, then each category: its amount, what's
  been spent, and what's left, with a bar.
- **Amounts are typed in place:** the amount in a row is a field, saved on Enter or on leaving it.
  An amount of zero is no budget.
- **Categories without a budget are hidden** until you turn on **Show unbudgeted categories**,
  which shows every category, ready for an amount. Your browser remembers the choice.

The bar has a thin mark for how far through the month you are. A category at 80% on the 26th is
on pace, and one at 80% on the 10th isn't. Selecting a category's name opens its drawer (§4).

**D32. Budget months can start on any day (#71).**
- The household's **Budget months start on** setting picks the day, for a mid-month payday.
  It's the 1st by default: calendar months. It belongs to the household, not to each budget, so
  the Ours and Mine budgets and their goal lines always share months (ADR 0011 §4). Allowances
  (D15), filling a month (D29) and a newer member's first month (#256) follow it too. Reports,
  shared costs' statements and funding targets (D28) keep calendar months.
- A month is named for the month it starts in. With the 15th, November runs from Nov 15 to Dec
  14, and the stepper shows the dates under the name. A day a month doesn't have (29–31) is its
  last day.
- **Changing it moves every month's edges, past months too.** Amounts, moves and strategies
  stay with their month, so November keeps its $600 for groceries. What each month spent is
  counted again from the new dates, and rollover follows, since a month is worked out when it's
  read (D13). Nothing is copied or lost, and changing it back gives the old months back.
  Settings says so before it's saved.
- Spending from before a budget's first month, once the edges move, is outside the budget, as
  it is for any month before it starts.

**D6. Nothing spent goes missing.**
- While categories without a budget are hidden, what they spent shows as one line, "$84.00 spent
  in 3 categories without a budget", with **Show them**.
- Uncategorized spending shows with a count, and a link to Review.
- The summary's "Spent" includes both, so the budget always adds up to what actually left the
  household.

**D7. Card spending counts when you spend, not when you pay the card.** A purchase on a credit
card counts in its category on the day you make it. The card payment is a transfer, and isn't
counted. This is how Monarch and Fiscus's reports already work. Envelope tools that budget card
payments separately suit people who budget before they spend, and that's what zero-based is for.

### 3.1 Category limits

![Category limits](budgeting/03-category-limits.png)

A limit per category, and what's left of it. The simplest strategy, and the default.

- **Rollover** is per category, off by default. When it's on, what's left at the end of the month
  is added to next month's limit: Groceries shows "+$35.20 rolled over from Sep". Overspending
  is carried too, as a smaller limit.
- **Expenses** in the summary is the limits against what's spent, so overspent rows count
  against what's remaining.
- **Money in** is shown for context. Category limits doesn't plan it.

### 3.2 Zero-based

![Zero-based](budgeting/04-zero-based.png)

Every dollar that comes in gets a job. **Ready to assign** is what's come in, plus last month's
unassigned money, less what's been assigned. The goal is to bring it to $0.00.

**D8. Assign what has arrived.** Ready to assign counts money that has come in: income and
contributions this month (D2), plus what's carried. It doesn't include paychecks expected later.
Assigning money you don't have yet is how zero-based budgets go wrong. If you assign more than
you have, the banner turns red and says by how much.

**D9. Overspending is covered, or it comes out of next month.**
- An overspent category shows its negative balance, with **Cover**. Cover moves money from
  another category, suggesting the one with the most left.
- **Move money** works the same between any two categories, from either row's menu. A goal's
  line is one too: what it still has to move can go to a category, or come from one (goals and
  budgets §7), but never the money already in the goal.
- Overspending still uncovered at the end of the month is taken from next month's Ready to
  assign, and the category starts the new month at $0.00. An envelope never carries debt
  silently, and the banner says this before it happens.
- In zero-based, every category keeps what's left: **all envelopes roll over**.

**D27. A zero-based month assigns afresh.** Amounts don't repeat into a new month, as limits do:
a repeated plan would assign money that hasn't arrived yet, and turn the banner red on the 1st
(D8). A month with nothing assigned offers **Assign like October ($4,472.00)**, which copies the
last month's amounts in one click. Switching to zero-based keeps the month it starts in as it was,
with its limits as what's assigned (D14). Each move is kept, so the household's activity says who
moved what; merging a category carries its moves to the other one.

### 3.3 50/30/20 (percentage buckets)

![50/30/20](budgeting/05-percentage.png)

Income is split into **buckets** by percentage. 50/30/20 is the preset, and any split works,
with any number of buckets. Here it's Alex's own budget.

**D10. Buckets follow category groups' kinds, and can be changed.**
- **Needs:** groups of kind `fixed`, such as Home and Financial.
- **Wants:** groups of kind `flexible` and `non_monthly`.
- **Savings:** the `savings` group, plus transfers into savings and investment accounts in the
  budget's scope.
- Any category can be moved to another bucket from its menu.
- There are no per-category limits: a bucket shows its biggest categories, and that's all.

**D11. The base is income after contributions, by default.**
- A Mine budget takes contributions to Ours (D2) off your income first: "Split by 50/30/20:
  $3,100.00, income after contributions". What you send to Ours is budgeted there, and would
  otherwise count twice.
- The base can instead be the whole income, with contributions counted as Needs.
- It can be **actual** income this month, the default, or an **expected** monthly figure you
  enter. Expected is for people paid irregularly, whose month can't wait for the money to arrive.

A bucket over its share turns red. Savings is the exception: there, over is good.

### 3.4 Flex

![Flex](budgeting/06-flex.png)

Monarch's model:
- **Fixed** costs are budgeted one by one, and usually match the bills.
- **Non-monthly** costs are saved for monthly.
- Everything else shares **one flexible number**.

**D12. Non-monthly categories save up.**
- A non-monthly category has a yearly figure, and sets aside a twelfth of it each month: Travel
  is "$3,600.00 a year · $300.00 a month".
- What's set aside accumulates, and spending draws on it, so a $1,200 flight in July doesn't
  break July.
- The **Saved** column is that running balance. It's the same in every strategy that uses the
  category (§5).

The flexible card says whether you're on pace ("84% of the month, 94% of the budget") and lists
what's been spent in each flexible category, without limits.

### 3.5 Filling a month

**Fill amounts**, beside **Change how you budget** (in the menu on a phone), sets a month's
amounts in one go (#105):
- **Copy September**: the month before, as it was budgeted.
- **Use 3-month average**: what was spent in the last three full months, as setup's start is
  (D5). For a month still to come, that's the three before this one.
- **Use a template**: amounts saved from a month under a name ("Holiday month"), with **Save as
  a template**.

**D29. Filling a month shows what changes, then replaces the amounts the source has.**
- A preview lists each category that would change, from what it is to what it becomes. Nothing
  changes until **Fill October**.
- Each category the source has an amount for takes it, replacing what was set. Categories it
  doesn't mention keep theirs. "Only fill empty ones" doesn't fit: a month without its own
  amounts repeats the last one (D13), so every category already has one.
- Later months without amounts of their own follow the filled month, as they follow any change.
  Months with their own keep them.
- **The average counts only spending you can see.** It reads the budget's scope (D1) the way the
  month does, so a purchase shared by Sam and Jo isn't in Alex's average of Ours. Months with no
  spending are left out, and amounts are rounded to $5. Expected income is averaged too, for
  category limits. For someone who joined later, Ours starts at their history window (#256), so
  nothing from before it is copied or averaged.
- **An allowance's category keeps its amount.** Its amount is the allowance (D15), set in the
  shared budget, so a fill leaves it alone and the preview says so. A template saved from a month
  with an allowance leaves its category out.
- **In each strategy.** Category limits fills limits and expected income. Zero-based fills
  what's assigned (D27 is the one-click version). Flex fills its fixed costs, and sets the
  flexible number to what the flexible categories add up to, or to the flexible number copied or
  saved. 50/30/20 doesn't use the amounts; they're kept for switching back (D14), and the preview
  says so.
- **Templates belong to their budget.** Ours' templates are the household's, seen by everyone
  who sees Ours and changed by owners and members (D4). Yours are yours alone (D3). A template
  keeps each category's amount, leaving out zeros, and flex's flexible number when saved from a
  flex month. A category deleted since is skipped; one merged into another adds its amount into
  the other's, as the budget's amounts do.
- Each fill, and each template saved or deleted, goes into the household's activity for Ours.

---

## 4. A category up close

![A category's drawer](budgeting/07-category-drawer.png)

Selecting a row opens a drawer, as transactions do. It shows:
- the month's numbers, and the rollover switch with what it does;
- the last six months, budgeted against spent, with **Use as budget** for the average;
- this month's transactions, with why they're counted here ("attributed to both of you") and a
  link to the same list in Transactions.

**D13. Budgets are computed when you look, not stored.**
- Spent, left, rollover and Ready to assign are worked out from the amounts and the
  transactions each time, as reports are (data model §3, effective dates).
- Recategorizing a transaction, moving its date, or changing its attribution changes every month
  it touches, at once. There's no month-end close for budgets: past months can be edited, and
  rollovers after them follow.
- Ours edits to past months go into the household's activity like any other.

![A transaction says which budget it counts in](budgeting/15-counts-in.png)

**D22. Every transaction says which budget it counts in.** Attribution decides where spending
counts (D1), which is right but invisible. So the transaction's drawer says it plainly:
- **Counts in:** the budget and category, with how that category stands this month.
- **Why:** "It's for both of you, so it counts in your shared budget, not your own, wherever it
  was paid from." And what it does in Shared costs, when it does something there.
- **One click to change it:** "Make it yours alone" sets the attribution, which moves it.

With only one budget there's nothing to choose between, and the line just names the category's
budget.

---

## 5. Switching strategies

![Switch strategy](budgeting/08-switch-strategy.png)

**D14. Switching keeps every number, and never rewrites the past.**
- A budget's strategy has a start month. Switching sets a new one, **next month by default** or
  this month, and earlier months keep the strategy they had.
- Amounts per category are kept whatever the strategy. Each strategy reads the ones it uses:
  - Flex ignores flexible categories' own amounts, and they come back if you switch away.
  - 50/30/20 ignores them all.
- Switching back finds everything where it was.

**The preview** shows, before anything changes:
- what each part of the budget becomes;
- this month's numbers under the new strategy: Ready to assign, buckets or the flexible number;
- how rollovers carry over. Balances that rolled over become the new strategy's starting
  balances, and categories that didn't roll over start at $0.00.

Switching an Ours budget appears in the household's activity, so the other members aren't
surprised.

---

## 6. The year at a glance

![Annual view](budgeting/09-annual.png)

**Annual view** (#106) shows each category by month:
- past months show what was spent, in red when over that month's budget;
- future months show what's budgeted;
- the totals compare the year so far with the year's budget.

Years follow the household's fiscal year (ADR 0011), in budget months (D32): with the 15th, a
January year runs from Jan 15 to the next Jan 14. It's the place to see that Utilities runs
high every winter, and to plan for it.

---

## 7. Shared and personal budgets together

The Riveras run both:
- an **Ours** budget for the household: rent, groceries, the car and the pets, funded by
  contributions;
- and each their own **Mine** budget.

Alex sees Ours and Alex's own Mine. Sam sees Ours and Sam's own Mine. Neither sees the other's
(D3).

**D15. Allowances are a line in Ours that funds a Mine.**
- An allowance, or fun money (#114), is a category in the Ours budget with one line per member:
  "Fun money · Alex, $150.00". **Allowances**, under the Ours month, lists them, with **Add an
  allowance** and **Change** for owners and members. Viewers see the amounts.
- Setting one up picks who it's for, the amount each month, its category (**Fun money**,
  created the first time if the household doesn't have it), and whether it starts this month or
  next. A change applies from that month on, and earlier months keep what they had. **Stop it**
  ends it from the month chosen.
- In Ours, the category's amount is the allowances in it, and all of it counts as spent each
  month: the money has been handed over. Others see the amount, and never how it was spent (ADR
  0006 §7.4).
- In the member's own budget, it arrives as money in, and the same category's limit is the
  allowance. What they spend in it, for them alone, counts against it. Whether what's left rolls
  over is theirs to choose, with the category's rollover switch, since only they see it.
- In either budget, the category's amount isn't typed in: it shows **Allowance**, and changes
  under Allowances.
- **Setting one up says plainly what it can't hide.** Spending from a joint account stays
  visible to its co-owners, wherever the money came from (F5). For real privacy, pay the
  allowance into your own account, which can be a funding target (#113), and spend it from
  there.

**D16. One budget page, two scopes, and the switch only when there are two.**
- With two budgets, Budget has the **Ours · Mine** switch rather than following the global lens:
  a budget is either scope, never "all".
- The lens still applies elsewhere, and choosing **Ours** or **Mine** in the lens opens the
  matching budget.
- With one budget, whichever it is, there's no switch and no scope label (D21).

**D36. A shared goal's contributions are its claims growing with new money (#133).**
- Ours goals draw on everyone's accounts (goals and budgets G7), so the goal shows **Who's put
  in**: each member's contributions, this month and in all.
- A contribution is a claim growing with new money. In a month, a fixed claim's growth counts up
  to what moved into its account that month: transfers in, and not from another of the goal's own
  accounts (G4). A percentage claim counts its share of what moved in. Earmarking money already
  there isn't anyone's contribution (G11), and the market isn't either (G12).
- On a private account, it's its owner's. On a joint account, it's split by ownership shares on
  the day (ADR 0006 §2).
- The others see what each person put in, never the account's balance or its transactions, as
  they see the claim and not the account (G7).
- A newer member sees the months from their history window on, and their own before it (#256).
- Money that moves into an account without its claim growing isn't the goal's yet, so it isn't a
  contribution. That's why a goal's contributions can be less than its budget line's moved figure,
  which counts every transfer in (G4).

---

## 7a. When the household changes

Most households don't start in their final shape. Someone budgets on their own for a while, then
a partner joins; a couple who kept money separate starts sharing it; someone moves out. Budgets
follow, and nothing is ever deleted along the way.

**D23. Budgets adjust when the household does, and nothing is deleted.**
- Households of one skip the "how do you handle money together?" question, so it's asked when
  the first person joins: of the owner when they invite, and confirmed by both once they're in.
- Budgets a style doesn't use are **hidden, not deleted**, and come back as they were if the
  style changes back.
- A member's own budget is deleted only when they leave without their data (BUD-05). Moving out
  with their history (ADR 0012, #253) takes it with them.

**From just me:**

| Becoming | Your budget | The shared one |
|---|---|---|
| **Combined** | **Share my budget** turns it into the household's, with its strategy, amounts and history, once your accounts are joint | It's yours, shared |
| **Hybrid** | Stays yours, and private | Starts from the month you start sharing, usually when a joint account appears. From zero, or with your categories as suggestions, never with your history |
| **Separate**, **Roommates** | Stays yours | None unless asked for. Shared costs appears for what you mark as shared |

The new person is offered their own budget in Hybrid, Separate and Roommates households.

**Between styles later:**

| From → to | What happens |
|---|---|
| Hybrid → Combined | **Combine budgets**: the shared one becomes the only one. A preview shows each personal budget's amounts added in, by category, from next month. Personal budgets are hidden |
| Combined → Hybrid | Nothing moves. Each person can add their own, and accounts stay joint until someone changes them |
| Either → Separate | A shared budget with amounts stays, but no longer first. Shared costs comes forward |
| Back to one person | The one remaining is offered **Make it mine**: a shared budget turns into their own, since "shared" counts nothing in a household of one |

**D25. A budget can change scope, keeping its history.** **Share my budget** (yours → the
household's) and **Make it mine** (the household's → yours) change the scope of the same budget:
its strategy, amounts and past months stay. Both open the preview from §5 first.
- Only your own budget can be shared, and only by you: its amounts become visible to everyone.
- **Make it mine** is offered only once the household has a single member.
- **Combine budgets** is the one that merges several into one, from a month you choose, and
  leaves the earlier months as they were.

**D26. Ownership changes count from the day they're made, unless you say otherwise (#447).** A
transaction with no attribution of its own counts for whoever owned its account **on its date**.
Without that, making your checking account joint would move every transaction it ever had from
your budget into the shared one. So making an account joint, or changing its owners, asks:
- **From today:** your history stays yours. The default in Hybrid, Separate and Roommates
  households.
- **Including its history:** right when "it's all ours" includes the past. The default in
  Combined households.

Who can **see** the account still follows its current owners, as now: a new co-owner sees the
whole account. What changes is only which budget, and which side of Shared costs, its past
spending counts on.

**D35. A member can claim ownership once no owner has used Fiscus for 30 days (#267).** A
household whose owners have gone quiet (they moved out and stopped signing in, or can't be
reached) shouldn't be stuck without anyone who can change its settings or invite people (ADR 0012
§Departures item 7). But an owner on holiday mustn't come back to find someone else in charge.
- **When:** only once **no owner has used Fiscus for 30 days**: not signed in, and not used a
  session. Household settings → Members then offers a member (not a viewer) **Claim ownership**,
  after their password if they signed in a while ago. Nobody else learns that the owners are away.
- **Notice:** every owner is told at once, a week before the 30 days are up, and the day before,
  in Fiscus and by email, whatever their notification settings. While it's open, owners see a
  banner on every page with **Reject claim**, one click. Everyone in the household sees the claim
  on Members.
- **Ends:** an owner rejects it, or uses Fiscus at all (they're back, so they're reachable), or
  the claimant withdraws it, leaves, or stops being a member. Then nothing changes.
- **Otherwise,** after 30 days the claimant becomes an owner **too**. Nobody is demoted. As an
  owner, they can then remove an absent owner, whose departure package protects them.
- So the shortest takeover is 60 days of every owner's silence, with three notices. One claim is
  open at a time. Each step, notices included, is in the household's activity, and the database
  checks who may take each one.

**D37. Moving out takes what's yours, with its history, into a household of your own (#253).**
Someone leaving on good terms (an adult child, a roommate, a partner after a breakup) shouldn't
have to re-enter years of history (ADR 0012 step 3).
- **Where:** Household settings → Members → **Move out**, for anyone with a login in a household
  of two or more, whatever their role. Nobody can stop it.
- **Preview first:** what **goes with you** (the accounts you own alone, with every transaction,
  note, tag and balance; your bank connections made with the server's keys; your own budget,
  goals and rules), what **stays** (joint accounts, with your share passed to the other owners in
  proportion; purchases on other people's accounts that were for you; shared budgets and goals;
  the activity), what's **copied** (the categories and tags your data uses), and your
  **settle-up** with each member as it stands.
- **You can't yet** if you're the only owner (make someone else an owner first), the only member,
  or a dependent's profile without its own login (it's claimed first, #252, so the person leaving
  always agrees themselves).
- **Starting it** asks for your password, makes the new household with this one's settings, and
  records the settle-up with the move. The worker moves your things within a minute or so; the
  new household's Members page shows how far it's got, and the settle-up.
- **Then** you've left. The owners are told, whatever their notification settings, and both
  households' activity says so. Nothing in the household you left says where you went.
- **Along the way:** a purchase on your accounts that was for someone else becomes yours there
  (settle-up already counted it); their private notes on it go. A transfer between something that
  moves and something that stays is one-sided on both sides. A settle-up paid with a transfer
  that moves stays, as paid another way. A goal's claim between what moves and what stays ends,
  as a claim does when its account closes. A bank connection made with the household's own Plaid
  keys can't change keys (ADR 0008), so it ends here and you link the bank again there; your
  accounts keep their history. A joint account whose bank login was yours loses it, and the other
  owners link it with theirs.

*As built (#253, first part):* transferring a joint account, which needs the other owners'
agreement (a consent request, D34; built, D41), and the read-only copy of shared history that goes with
every departure (#257) come next; so does removing a member with the same plan (#266, built: see
D39).

**D38 (#257). Leaving takes a read-only copy of what you could already see.** Moving out (D37)
takes what's yours. Everything else you saw stays with the household, but you shouldn't lose the
record of it: years of a joint account, what you were paid back, what the shared budget said. ADR
0012 §Departures item 2 says the leaver gets a **read-only snapshot of everything they could already
see**, as of the day they leave, and nobody can stop it.

- **What's in it, as of the day you leave**, and only what you could see that day (permissions §4):
  - **Joint accounts** you co-owned, and accounts shared with you in full or view-only: their
    transactions up to that day, with categories, tags and notes (the shared note and yours, never
    others' private ones), and their balances. An account you saw only as a balance gives its
    balances.
  - **Purchases attributed to you** on accounts you couldn't see: the purchase, never the account
    (F1).
  - **The household's budget**: each month's amounts and what was spent, by category, as its year
    view showed them, from the month your history in the household starts (HH-14).
  - **Shared goals**: their progress and who put in (G7: a claim on an account you couldn't see
    stays only a claim).
  - **Your settle-up ledger**: every settle-up between you and another member, and the final
    balances the move recorded (D37).
  - **The household's activity-chain head** (its position and fingerprint, as household settings
    shows them), so what's kept outside the server is a witness to what its history said then
    (#264).
- **Not in it:** anything you couldn't see then, others' private notes, who each purchase on a
  joint account was for (those people aren't in your new household), transfers' links, the
  household's activity history itself (it stays tamper-evident where it is, ADR 0013), and nothing
  that happens after you leave.
- **Where it shows, in your new household.** The accounts come as **closed, read-only accounts** in
  an account group named after the household you left ("From The Riveras"), with new ids, so
  search, the transaction list and their balance charts work on them as on any account. They don't
  count in net worth, budgets, cash flow or Shared costs (their transactions are excluded), and
  transfer detection and rules leave them alone. The rest is a **statement** under Household
  settings → **From households you left**, linked from the move-in card and from each copied
  account.
- **Read-only means the database refuses changes**: no editing, categorizing, tagging, notes,
  splitting, linking as a transfer, rules, goals' claims or bills on them, for anyone, owners
  included (a trigger on accounts and everything under them, for the api and the worker; the api
  answers `409 history_copy_read_only`). Merging a category into another moves them with it, so
  they never point at one that's gone. You can delete the whole copy (and only the whole copy),
  after a recent sign-in; nobody else sees it.
- **It's made with the move.** The api builds the statement as you when you start (through the same
  services your screens use, so it shows what you saw, never more), and the move job copies the
  accounts in the same job, before you leave. Removing someone (#266, D39) builds it the same way.
  If you move out again, the copies go with you.
- **The export** (HH-13) of your new household will include it, so "a full export" in ADR 0012
  needs nothing of its own.

*Settled with the design:* copied accounts for transactions, a statement for budgets, goals and
settle-up; balance-only accounts give their balances.

**D39 (#266). Removing someone gives them what moving out would, and they need do nothing.** An
owner can remove a member who's gone quiet, or who isn't welcome any more, without stranding them
(ADR 0012 §Departures items 0, 1 and 6).
- **Where:** Household settings → Members → **Remove**, on each other member's row, for owners.
- **Preview first,** as you see it: what goes with them (accounts they own alone that you can see,
  their goals and rules you can see, and a line saying anything private to them goes too, unnamed),
  which joint accounts stay with whom, which bank connections were their login and need yours, and
  your settle-up with them. It's their move-out plan (D37), read as you.
- **Removing them** asks for your password, and records "started removing" in the household's
  activity at once. It makes them a household of their own ("Sam's household") as if they'd moved
  out: the read-only copy (D38) and their settle-up with everyone are built **as them**, since it's
  what they had, and the worker moves their things. When it's done, the household's activity
  records it as your removal, the other owners are told, and so are they, in their new household.
- **A profile without a login** (a dependent's) has nowhere to move to, so it's removed as before
  (and not while it owns accounts).
- **Not twice:** while someone's on their way out, Remove says so and offers nothing more.
  The household learns only that they're leaving, never where.


**D40 (#258). During a contested departure, any adult can freeze the household's shared history.**
After a breakup or a falling-out, nobody should be able to quietly delete or rewrite what the
household shared before it (ADR 0012 §Departures item 3).
- **Where:** Household settings → Members → **Departure protection**, for owners and members (not
  viewers). Choose the day (today or earlier) and who's leaving.
- **What it freezes, before that day:** deleting a joint account; deleting, splitting or unsplitting
  a purchase on a joint account or one that was for someone; changing who a purchase was for; and
  recording or changing settle-up. Removing other co-owners is refused anyway (ACC-08). The
  database refuses these from the app, for everyone, owners included; new activity carries on, and
  so do bank sync and the move job of someone leaving.
- **Everyone sees it,** on Members, with who turned it on, who's leaving, and who it still waits on.
  Turning it on, each agreement and its end are in the household's activity.
- **It ends** when everyone leaving has left, when every adult has agreed (each with **Agree to end
  it**), or after 90 days. One at a time.
- *Not built:* extending it past 90 days with every adult's agreement.

**D41 (#265). A joint account can go with you, if every other owner agrees.** Moving out leaves
joint accounts behind (D37), which is right when they stay in use. When it's really yours (say the
other owner only co-signed), it should be able to come with you, but only with their agreement
(ADR 0012 step 3).
- **Asking:** on the move-out preview, each joint account under **Stays here** has **Ask to take it
  with you**, which asks every other owner (a consent request each, D34) and shows each one's
  answer.
- **Answering:** the owner asked sees it under Household settings → Members → **Asked of you**,
  and is told in Fiscus, with **Agree** or **Decline**. Agreeing means the account, with its history,
  goes to the household of the person moving, and they no longer own or see it. They have 14 days;
  no answer is no.
- **Then** the preview lists it under **Goes with you**, and the move takes it as if they owned it
  alone. An agreement counts only while the owners are the same: someone who became an owner since
  hasn't agreed.
- **No agreement** changes nothing: it stays, with their share passed on, and they keep the
  read-only copy (D38), as before.

---

## 8. Shared costs: who owes whom

![Shared costs](budgeting/10-shared-costs.png)

**Shared costs** (`/h/:id/shared`) answers one question first: **where do we stand?**
- **The balance:** "Sam owes you $142.10", worded from your side, with where it came from:
  $138.96 from September and $3.14 from October.
- **This month:** shared spending, and how much of it came from joint accounts, which evens out.
- **What changed the balance:** each shared expense one of you paid on your own account, what it
  cost, and its effect.

**D17. What each shared expense does to the balance.** For each transaction attributed to two or
more members:
- **What each person owes** comes from the split rule for its category (§9) and its attribution.
- **What each person paid** comes from the account's owners: who paid, not who it was for (ADR
  0006 §7.2).
- The difference goes into the running balance between each pair of members.

So spending from a joint account the Riveras own 50/50, split equally, **evens out**. It's
listed as one line, "Everything else", rather than dozens. What moves the balance is shared
spending on someone's own card, and splits that don't match ownership.

**D18. Disputed changes wait outside the balance.**
- When a change that moves money between you is **flagged** (ADR 0006 F6, #60), it's listed
  separately and left out of the balance until the person who made it sorts it out.
- Settling up never includes an amount one of you contests.
- The banner links to the change in the activity.

**Statements and late changes.**
- Each month is a statement. A month's statement **closes** when you settle up after it ends.
- A change afterward to a transaction in a closed month doesn't reopen it. It shows in the
  current statement as an **adjustment**: "October, adjusted: Costco recategorized, −$12.40".
- This settles an open question in the data model (§3, effective dates): what was settled stays
  settled, and the running balance is always exact.

**More than two members.**
- With three or more, the card shows a balance with each person.
- Roommates households get Shared costs first in the navigation (information architecture §5).
- With three or more, settling can take fewer transfers (§10, D31).

---

## 9. Split rules, and consent for a split by income

![Split rules](budgeting/11-split-rules.png)

**Household settings → Shared costs** has the household's **default** split and **rules for
categories** (#109). The methods are equal, by income, fixed percentages and fixed amounts. Each
rule starts from a date, and a rule never changes a month that's been settled.

**D19. A split by income waits for everyone's agreement (F4, #110).**
- A split by income reveals roughly how incomes compare, so each person whose share depends on
  it must agree.
- Each chooses the income it uses: what comes in (their paychecks over the last 3 months), or a
  figure they enter.
- The request says exactly what the others will see: the split, such as 57% / 43%, never the
  income.
- Until everyone agrees, the rule shows **Waiting for Sam**, and the category is split by the
  household default.
- Anyone can withdraw later, and the split goes back to the default from that day.
- Requests expire after 14 days (#265).

*As built (#110):* each person agrees for themselves under **Household settings → Shared costs**
(**Your income, for splits by income**), from that day on. A split by income counts for an
expense once everyone it's for has agreed, so a third member who isn't part of the rent doesn't
hold it up. The rule shows **Waiting for …** or today's split. The others see who has agreed and
the split, never an income or which income someone chose.

**D33. Rent is split by days for someone who joins or leaves mid-month (#261).** A category's
rule can **Prorate by days for someone who joins or leaves** (ADR 0012 §Joining). It's for costs
that cover the month, such as rent, utilities and subscriptions.
- Someone the expense is for who joined or left the household during its month pays for their
  days in the household that month. Jo joins on the 16th of a 30-day September: Jo's share of
  September's rent is 15 days' worth, and Alex and Sam cover the rest in their own proportions.
- It weights whatever the rule is: equal shares by days, percentages and splits by income by
  share × days, and a fixed monthly amount ("Jo $400 a month") is cut to Jo's days.
- The day someone joins counts; the day they leave doesn't. A room handed over on the 15th is paid
  for once.
- Everyone who joined in the month the household was set up counts from the start: their join
  date is when the household came to Fiscus, not when they moved in.
- Months are calendar months, as statements are (D32). A month everyone was there for all of is
  split as before.
- Proration doesn't add anyone: the expense must be for Jo (its attribution) to count for Jo, so
  rent paid on the 1st, before Jo joined, includes Jo only if someone adds them.
- Shares set by hand on a transaction win, as they do over any rule. The household default
  never prorates, since it also covers one-off expenses: a dinner the week Jo joined is Jo's in
  full.
- Each prorated expense says so on Shared costs: "Prorated: Jo 15 of 30 days". Balances, settle-up
  reminders, the monthly summary and the fewer-transfers plan (D31) all count it, since they're
  built from the same Shared costs.

**D34. Asking someone to agree, with 14 days to answer (#265, ADR 0012 §Departures item 5).**
- Under **Who has agreed**, each person a split by income is waiting for has **Ask**. Owners and
  members ask; viewers neither ask nor are asked.
- The person asked sees it under **Your income, for splits by income**: "Alex asked you to agree
  to a split by income. The request ends on December 5. Until you agree, nothing changes." with
  **Review and agree**, **Not now** and **Decline**. They're also told in the bell, and by email
  by default (one notification kind, **Someone asks you to agree**).
- A request waits **14 days**. Agreeing answers it; declining changes nothing; whoever asked can
  withdraw it. After 14 days without an answer it expires, whoever asked is told, and they can
  ask again. One open request per person at a time.
- Asking changes nothing by itself: until they agree, the household default applies.
- Everyone in the household sees who asked whom and how it ended (**Asked on November 21. It ends
  on December 5.**, **Declined on November 22.**, **Didn’t answer by December 5.**), and each step
  is in the household's activity: asked, agreed, declined, withdrawn, expired.

*As built (#265):* these are ADR 0012's consent requests, with a split by income as the first
thing asked. Deleting or transferring a joint account will ask the same way once those actions
exist (#253, and permanent deletion of an account isn't built yet); their fallback after 14 days
is archiving (closing) the account, which needs nobody's agreement.

---

## 10. Settling up

![Settle up](budgeting/12-settle-up.png)

**Settle up** records that the balance has been paid.

**D20. A settle-up is usually a transfer already in Fiscus.**
- The dialog suggests transfers from the person who owes into an account of the person owed,
  closest to the amount first. One for exactly the balance is marked **Same amount**.
- Choosing one marks it a **settle-up** (`is_settlement`, category Settlement). It stops counting
  as a transfer or as income, and both of you see it in the statement.
- **Paid another way** records cash, a payment app, or an account Fiscus doesn't have, as an
  amount and a date.
- **Add an adjustment** records anything else, with a note: "Sam paid for the concert in cash".

**Auto-detect** (#112): a new transfer from one member's account to another's, close to the
balance, is suggested in Review → Transfers as "A settle-up with Sam?", one click to confirm.

As everywhere, the other side shows as the **person**, never their account (ADR 0006 F1):
"Transfer from Sam", into **your** Everyday checking.

**D30. Reminders and a monthly summary go to the two of you, each from your own side (#116).**
- **You're not square with someone**: once a week, on your day, while your balance with someone
  is at least your amount ($20 by default). "You owe Sam $42.10" to you, "Alex owes you $42.10"
  to Sam.
- **Monthly shared costs summary**: early each month, for the month before. "October with Sam:
  Sam owes you $53.20", with the shared expenses that moved money between you, and what was
  settled up.
- Each is built from your own Shared costs, so it never says more than that page shows you. A
  third person gets nothing about the two of you.
- Each person chooses where they go, and the reminder's day and amount, in Settings →
  Notifications. Combined households, and households of one, don't get them.
- Details are in [Notifications](../notifications.md) §4.4.

### Fewer transfers, with three or more

With three or more people, paying each balance can take more payments than it needs. If Ada
owes Sam $40 and Sam owes Jo $40, Ada can pay Jo $40, and everyone is square in one payment
instead of two (#262).

**D31. Fewer transfers only between people who all agree, and you see only your part.**
- A plan needs everyone's balances with each other, and no one can see them all. Today you see
  only your own balances (SHR-03).
- Your part of a plan says something about the others. If you're asked to pay Jo, you learn
  someone owes Jo. So it isn't on by default, even for Roommates (ADR 0006 §8); each person turns
  it on for themselves on Shared costs. The card says what the others may learn.
- A plan is worked out only between the people who've agreed, once there are at least three of
  them, from their balances with each other. Balances with anyone who hasn't agreed never reach
  it, so the plan says nothing about them. They settle pair by pair, as before.
- You see only the payments you make or receive: "You pay Jo $40", or "Kim pays you $12". Never
  the whole plan, other people's payments, or the balances behind it.
- Everyone sees who has agreed, so they can see who it's waiting for. Anyone can stop agreeing,
  and the plan leaves them out from then on (or ends, with fewer than three left). Both are in
  the household's activity.
- The plan is shown alongside each balance, not instead of it. **Settle up** on a payment in the
  plan records a settle-up between the two people who paid, as usual. Your balances with each
  person can then look uneven (you owe Sam, Jo owes you) while you're square overall: the plan
  says "You're square with everyone in the plan".
- The plan is the fewest payments possible. It's worked out when read, like the balances, so it
  changes as soon as a shared expense does.
- With Roommates, the card comes first on Shared costs.

---

## 10a. Funding joint accounts

The Riveras agreed that Alex moves $2,600 a month into Joint checking and Sam $1,800. Shared
costs has a **Funding joint accounts** section with a card for each joint account: each owner's
target, this period's money in, and whether they're **on track**, **behind** or **ahead**.

**D28. A funding target is a fixed amount a week, every two weeks or a month, tracked from the
contributions (D2).**
- Any owner of the account sets a target for any of its owners: "Sam · $1,800.00 a month".
- What counts is the same as the budget's contributions: transfers into the joint account from an
  account that owner has alone. A move from another joint account counts for no one. Settle-ups
  don't count.
- Targets count from when they start. Months are calendar months, even when budget months start
  on another day (D32): a target is what owners agreed to pay in, not a budget. Weeks and
  fortnights run from the day the target starts. Changing a target starts counting again from this period.
- **Behind** is less than was due by the end of the last period that's over: "Behind $300.00".
  **Ahead** is more than this period needs. Otherwise it's **on track**, so the money can arrive
  any day in the period. A short month is made up by the next.
- Whoever sees the account's transactions sees its targets, since they see the transfers anyway.
  The money shows as the person, never their account (F1). Only the account's owners change them,
  and each change is in the activity.
- **A share of income** ("10% of what I earn") isn't offered yet. It would show the others that
  member's income, so it would need their split-by-income consent first (D19, F4).

---

## 11. On a phone

| Budget | Shared costs |
|---|---|
| <img src="budgeting/13-phone-budget.png" width="280" alt="Budget on a phone"> | <img src="budgeting/14-phone-shared-costs.png" width="280" alt="Shared costs on a phone"> |

- **Budget:** one row per category, with what's left and a bar. Columns become a single "left"
  figure, and tapping a row opens its detail full-screen.
- **Shared costs:** the balance and **Settle up** first, then the month. It's under **More**,
  except for Roommates households, where it takes Accounts' tab (information architecture §9).

---

## 12. Empty, loading, and error states

| Where | State | What it says or does |
|---|---|---|
| Budget | No budget yet | The one-step start (§2): **Start from the last 3 months**, or **Start from zero** |
| Budget | No history to start from | Setup starts from zero: "There's no spending in this budget's scope yet to start from" |
| Budget | A month before the budget started | "This budget starts in August 2026." Spending is still shown, with no amounts |
| Zero-based | Nothing has come in yet | "$0.00 ready to assign. Money that comes in this month appears here." Last month's leftovers are still there to assign |
| 50/30/20 | No income this month, using actual income | The buckets show spending with no targets, and offer **Use an expected figure** |
| Budget, Shared costs | Loading | Rows keep their place, with grey bars, so nothing jumps when the numbers arrive |
| Budget | Couldn't load | "Couldn't load the budget." **Try again**. Amounts are never shown as $0.00 when they failed to load |
| Budget | Someone else changed the same amount | "Sam changed Groceries to $650.00 just now." Theirs is shown, with yours to apply again (API conventions §8) |
| Shared costs | Single-member household | Not shown (information architecture §5) |
| Shared costs | Nothing shared this month | "Nothing shared yet in October. Transactions attributed to both of you appear here" |
| Shared costs | All square | "You and Sam are square." No **Settle up** button |
| Split rules | Waiting for agreement | The rule shows **Waiting for Sam**, and the category uses the default split |
| Who has agreed | Sam was asked | "You asked on November 21. It ends on December 5." with **Withdraw** |
| Who has agreed | Sam didn't answer | "Didn’t answer by December 5." with **Ask again** |

---

## 12a. What ships first

**D24. M3 ships in two parts: the simple path first, then the rest.** The model and engine take
everything in this walkthrough from the start (#98), so nothing is rebuilt later. What waits is
the screens.

| | First | Later |
|---|---|---|
| Budgets | Category limits (#99), the month view (#103), annual view (#106), budgets by finance style (#107), **Change how you budget** with the preview (#104), flex (#102) | Zero-based (#100), 50/30/20 (#101), templates (#105), budget month start day (#71, D32) |
| Shared costs | Who owes whom (#111), settling up (#112), equal and fixed splits with rules per category (#109), the Shared costs page (#115), flagged changes (#60), fixed funding targets (#113) | Split by income and its consent (#110, #265), allowances (#114), funding targets by share of income (#113), reminders (#116) |

Flex comes first among the other strategies because it's Monarch's, and the one people switching
from Monarch will look for. Zero-based and 50/30/20 follow once the first two have been used for
real.

---

## 13. Compared with Monarch

**Keep:**
- A calm monthly list of categories with bars, and rollover per category.
- Flex budgeting's one flexible number.
- Monthly and annual views.

**Do better:**
- **Simpler to start:** one click from your history, and the household's own answer about how it
  handles money, instead of a setup form (D5, D21).
- **Four strategies, chosen per budget**, instead of two, for those who look. Switching keeps
  everything (D14).
- **Shared and personal budgets side by side**, each with its own strategy, kept private where
  they should be (D1–D3).
- **Starting from history**, not zero (D5).
- **Every number explains itself.** The drawer shows the transactions behind a figure and why
  they count. Nothing spent goes missing (D6).
- **Shared costs built in:** split rules, consent for income-based splits, who owes whom and
  settling up (D17–D20). Monarch has none of these.

---

## Decisions

| # | Decision | Shapes |
|---|---|---|
| D1 | Ours counts what's attributed to two or more members; Mine what's attributed to you alone | #98, #107 |
| D2 | Contributions are Ours' money in and Mine's money out, never income or spending | #98, #107, #113 |
| D3 | A Mine budget is visible only to its member | #107 |
| D4 | Ours is changed by owners and members, with each change in the activity; Mine only by you | #98, #103 |
| D5 | Setup is one step: category limits, prefilled from the 3-month average; the strategy isn't asked | #103, #105 |
| D6 | Unbudgeted and uncategorized spending always shows | #103 |
| D7 | Card spending counts when it happens; card payments are transfers | #98 |
| D8 | Zero-based assigns only money that has arrived | #100 |
| D9 | Overspending is covered by moving money, or comes out of next month | #100 |
| D10 | 50/30/20 buckets follow group kinds, and categories can be moved | #101 |
| D11 | 50/30/20's base is income after contributions, actual or expected | #101 |
| D12 | Non-monthly categories set aside a twelfth a year and accumulate | #102 |
| D13 | Budgets are computed when read; past months can change | #98 |
| D14 | Switching keeps every amount and applies from a start month | #104 |
| D15 | Allowances are an Ours line funding a Mine, with F5's notice | #114 |
| D16 | With two budgets, an Ours · Mine switch; with one, no scope shown | #103, #107 |
| D17 | Shared expenses: owed by split rule and attribution, paid by ownership | #111 |
| D18 | Flagged changes wait outside the balance; closed statements take adjustments | #60, #111 |
| D19 | A split by income waits for everyone's agreement, and shows only the ratio | #109, #110, #265 |
| D20 | Settle-ups are matched transfers, payments made elsewhere, or adjustments | #112 |
| D21 | The finance style decides which budgets a household gets; one person's budget is a personal one | #107 |
| D22 | Every transaction says which budget it counts in, and why | #103 |
| D23 | Budgets adjust when the household changes; budgets a style doesn't use are hidden, not deleted | #107, #234 |
| D24 | M3 ships the simple path first: category limits, flex, and shared costs with equal and fixed splits | #97, #108 |
| D25 | Share my budget, Make it mine and Combine budgets change scope and keep history | #107 |
| D26 | Ownership changes count from the day they're made, unless you include the history | #447 |
| D27 | A zero-based month assigns afresh; Assign like last month copies the last one's amounts | #100 |
| D28 | Funding targets are fixed amounts per period, tracked from contributions; a share of income waits for consent | #113 |
| D29 | Filling a month (last month, 3-month average, a template) previews, then replaces the amounts the source has; the average counts only what you can see | #105 |
| D30 | Settle-up reminders and a monthly summary go to the two people in a pair, each from their own side | #116 |
| D31 | Fewer transfers only between people who all agree, and each sees only their part | #262 |
| D32 | Budget months start on the household's day; changing it moves every month's edges and keeps the amounts | #71 |
| D33 | A category's rule can prorate by days for people who join or leave that month; the default never does | #261 |
| D34 | Anyone can ask someone a split by income waits for; they have 14 days to answer, and asking changes nothing by itself | #265 |
| D35 | A member can claim ownership once no owner has used Fiscus for 30 days; owners have 30 days' notice, and rejecting or using Fiscus ends it | #267 |
| D36 | A shared goal's contributions are its claims growing with new money moved into each member's accounts, by ownership on joint ones; earmarks aren't anyone's | #133 |
| D38 | Leaving takes a read-only copy of what you could see that day: joint and shared accounts as closed, read-only accounts, the household budget, shared goals and your settle-up as a statement | #257 |
| D39 | Removing someone previews it as the owner sees it, then gives them the departure package moving out would, built as them | #266 |
| D40 | Any adult can freeze shared history before a day during a contested departure; the database refuses changes to it; it ends when they've left, everyone agrees, or after 90 days | #258 |
| D41 | A joint account goes with someone moving out only if every other owner accepts a request; otherwise it stays | #265 |

## Open questions

- **Ours with three or more members (D1).** "Attributed to two or more" means a purchase Alex
  and Sam share, but Jo doesn't, counts in the household budget, which Jo may not be able to
  see. Totals would then differ by viewer, labeled as ADR 0006 F3 requires. Alternatives: count
  only what's attributed to everyone, or let a household have more than one shared budget.
  Decide with #107, with a Roommates household to test against.
- **Over-budget alerts** belong to notifications in M4 (#127), not here.
- **Goals as budget lines** (M5). Settled in [Goals and budgets](../goals-and-budgets.md): a
  goal's monthly contribution is its own kind of line in every strategy (G4, G5), and purchases
  paid from a goal show but don't count (G6). M3 builds the line kind before goals exist.
- **Rounding a split's cents.** An equal split of $0.01 can't be even. The proposal is to give
  the odd cent to the payer, so totals always match: decide with #111.

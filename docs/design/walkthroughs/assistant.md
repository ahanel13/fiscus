# Walkthrough: the assistant and MCP (design, M10)

This designs Fiscus's AI access before it's built (#346). It starts with the part that ships
first, **MCP**: connecting Claude Code, Claude Desktop or another MCP client to Fiscus with a
personal access token, and what that client can read and change. The in-app assistant (chat
panel, AI settings, local models) is designed later in this walkthrough, when its turn comes.

Its decisions are **A1–A10**, collected [at the end](#decisions). Monarch is the reference: its MCP
is what this household uses today, so Fiscus's should feel the same to the person asking and to
the model doing the work, and do better where Fiscus can.

**Status:** the decisions were settled with the draft (#566); A1–A4 amend ADR 0009 for MCP. **Steps
1 and 2 are built** (§6): access tokens, the endpoint, the read tools, the stdio bridge, and
the transaction, category, tag and rule changes with their revert. Each read takes
`startDate`/`endDate`, or a preset `range` (`last_month`, `ytd`, …), as the app's ranges do.

**About the screens.** They're static HTML prototypes in
[`assistant/prototypes/`](assistant/prototypes/), styled with the app's tokens. Each is labeled as
a prototype and shows what Fiscus should do, not the built app.

The household is the Riveras again, Alex and Sam, seen by Alex on the LAN instance
(`http://192.168.8.142:8090`).

---

## 1. Make a token

![Access tokens](assistant/01-tokens.png)

**Settings** (yours, not the household's) gets an **Access tokens** card under Signed-in devices:
each token's name, household, what it can do, when it was made, when it expires, and when it was
last used, with **Revoke**.

![New token](assistant/02-new-token.png)

**New token** asks for:
- a **name** ("Claude Code on the laptop"), so you know which to revoke;
- a **household**: a token works in one, as you (A3);
- **what it can do**: **Read**, or **Read and change** (A3). A viewer can only make Read tokens
  (TOK-01);
- **when it expires**: 30 days, 90 (the default), a year, or never.

![Token made](assistant/03-token-made.png)

The token is **shown once**, with what to paste: the `claude mcp add` command for Claude Code, and
the config for Claude Desktop or any client that runs a command (A4). Fiscus keeps only a hash of
it, so a lost token is revoked and replaced, never recovered.

**A household's owners** see every member's tokens in Household settings → Members (name, what
it can do, last used; never the value) and can revoke them (TOK-02). A token never reaches the
server's admin endpoints (TOK-03), and stops working when its member leaves the household.

---

## 2. Ask, and change things

![In Claude Code](assistant/04-in-claude-code.png)

Once connected, the client sees Fiscus's tools and the server's instructions. Asking "how much did
we spend on groceries last month" makes it call `GetSpendingByCategory` and `GetBudget`, and the
answer says where it came from. Asking it to move a purchase and make a rule calls
`GetTransactions` to find the id, `UpdateTransaction` to change it, and `PreviewRule` before
making a rule that would change past transactions.

**A1. The MCP is shaped like Monarch's.** The same tool names and arguments wherever Fiscus has the
feature, so prompts, habits and skills carry over. Read tools return stable ids; write tools take
ids only, never names ("find it, then change it", as Monarch's server instructions say). Amounts
are in the currency's units (`-229.78`), as Monarch's are.

**A2. Changes apply straight away, as you, and can be reverted.** Like Monarch, and unlike ADR
0009's change sets:
- Each write tool call is **one change batch**: recorded in the household's activity as yours,
  made with that token, in the same transaction as the change (ADR 0013).
- `RevertTransactionChangeBatch` (and **Undo** on the activity entry in Fiscus) puts a batch back.
  `GetTransactionChangeHistory` lists a transaction's changes, as Monarch's does.
- What would change a lot says so first: `PreviewRule` before a rule, and `dryRun: true` on the
  bulk tools (and on `ApplyRuleToExistingTransactions`) returns what would change without changing
  it. *As built:* creating a transaction is revertible (it's removed); deleting one and splitting
  one aren't, and say so. Category, tag and rule changes aren't change batches. Applying a rule to existing
  transactions changes everything it matches, as it does in the app.
- The client's own permission prompt is the check before each call. Claude Code asks before every
  write tool unless you allow it.

Why not change sets: a household moving from Monarch already works this way with its MCP, the
revert covers the same mistakes, and a preview where it matters (rules, bulk) gives the "what will
this touch" that a change set would.

---

## 3. The tools

**Read** (a Read token or above):

| Tool | What | As Monarch's |
|---|---|---|
| `GetAccounts`, `GetAccountDetails` | Accounts you can see, balances; one account's details and balance history | Same |
| `GetTransactions` | Search and filter (dates, accounts, categories, tags, merchant text, amount, reviewed), paged | Same |
| `GetTransactionChangeHistory` | A transaction's changes, from the activity history | Same |
| `GetCategories`, `GetTags` | With ids, groups and kinds | Same |
| `GetBudget` | A month: each category's amount, spent and left, by budget (yours, the household's) | Same |
| `GetCashFlow`, `GetSpendingByCategory` | Income and spending over a range, by category, merchant or month | Same |
| `GetNetWorthHistory` | Net worth over a range, as you see it | Same |
| `GetGoals` | Goals you see, progress, claims, who put in | Same |
| `GetRecurring` | Bills and recurring, upcoming | Same |
| `GetHouseholdMembers` | Members, by id and name | Same |
| `ListRules`, `PreviewRule` | Rules in order; what a rule would match | Same |
| `GetConnectionHealth` | Bank connections and when each last synced | Same |
| `GetSharedCosts` | Who owes whom, this month's shared spending | Fiscus only |

**Change** (a Read and change token):

| Tool | What | As Monarch's |
|---|---|---|
| `UpdateTransaction`, `BulkUpdateTransactions`, `BulkRecategorizeTransactions` | Category, name, date, tags, notes, reviewed, left out of budgets | Same |
| `UpdateTransactionSplits`, `CreateTransaction`, `DeleteTransaction` | As in the app, on accounts you own | Same |
| `SetTransactionAttribution` | Who a purchase is for (ADR 0006) | Fiscus only |
| `CreateCategory`, `UpdateCategory`, `DeleteCategory`, `CreateTag`, `UpdateTag`, `DeleteTag` | | Same |
| `CreateRule`, `UpdateRule`, `DeleteRule`, `ReorderRules`, `ApplyRuleToExistingTransactions` | | Same |
| `RevertTransactionChangeBatch` | Puts a change batch back | Same |
| `SetBudgetAmount`, `MoveBudgetAmount` | | Same |
| `CreateGoal`, `UpdateGoal`, `DeleteGoal`, `AllocateToGoal`, `ReduceGoalAllocation` | | Same |
| `CreateManualAccount`, `UpdateAccount`, `CloseAccount`, `UpdateAccountBalanceHistory` | | Same |

*As built (step 3):* arguments are camelCase, as the earlier steps' are, and amounts in currency
units. `SetBudgetAmount` sets a category, a goal's line or the flexible amount (`flex`), this month
only unless `applyToFuture`, as Monarch's; Fiscus has no category group amounts. `MoveBudgetAmount`
works in a zero-based budget, as Move money does in the app. A goal "links" an account as a claim on
all of its balance; `AllocateToGoal` adds to a fixed claim and `ReduceGoalAllocation` takes from one
(all of it ends the claim). `CreateGoal` with `payDownAccountId` makes a pay-down goal, which Monarch's
doesn't. `CloseAccount`, `UpdateAccount` and `UpdateAccountBalanceHistory` take `dryRun`;
`UpdateAccountBalanceHistory` works on accounts with no bank connection, and its entries replace the
balances entered between their first and last day. `SetTransactionAttribution` takes shares in
percent. None of these is a change batch (they don't change a transaction's fields); each is in
the activity history as yours.

**Not carried over:** Monarch's credit score, Schedule C and business tools, saved filters,
`SaveReport` and `ReportIssue` (Fiscus has none of those), and its `intent` argument, which records
why data was read for Monarch's data providers. Fiscus has no such providers to answer to.
`GetInvestments` is built with M6 step 1 (#142): holdings merged by security, as the Investments page shows them; real estate comes later in M6.

**Holdings (#142):** `SearchSecurities` finds a ticker by ticker or name, as the Ticker box does
(the household's securities, then US-listed symbols, then the price provider's search for funds).
`UpdateHoldings` sets what an investment account with no bank connection holds on a day, as Update
holdings does in the app: shares per security (by id, by ticker, named from the directory, or by
name with a `unitPrice` for a fund with no ticker), and its cash in currency units; each difference
becomes a transfer that day, and 0 removes one. With `dryRun` it reports each security's shares
from and to, and changes nothing. Like the account tools, it isn't a change batch: calling it again
with the old numbers puts it back.

**Performance and allocation (#144, #145):** `GetInvestmentPerformance` is the Investments page's
Performance card over a range, for every account in view or one by `accountId`: the change split
into what was put in and what the market did, time- and money-weighted returns as fractions,
dividends and interest, realized gains, the measured start, and the accounts left out.
`GetAllocation` groups holdings by class, sector, account or owner as the Allocation card does,
with each slice's share and the funds still unclassified. `SetSecurityClass` sets the household's
class and sector for a security (null goes back to Fiscus's); like `UpdateHoldings`, it isn't a
change batch, and a read token doesn't list it.

**Transfers:** `GetTransferSuggestions` is the transfer review (suggested pairs with why each
wasn't linked automatically, and transfers with no other side); `GetTransferCandidates` lists
another transaction's possible other sides. `LinkTransfers` links pairs (`out`, `into`) between
accounts you own, as the review's Link does: refused pairs are reported without stopping the rest,
and what the links settle is linked too. `UnlinkTransfer` undoes one from either side, putting back
the categories they had. Neither is a change batch. A transfer whose other side is in an account outside Fiscus
is marked with `MarkExternalTransfer` (the review's "The other account isn't in Fiscus"; `external:
false` unmarks), or `externalTransfer` on `UpdateTransaction` / `BulkUpdateTransactions`. These are
change batches as usual.

**A5. Every tool works as you, and only as far as you can.** The token's member and household are
the request's, so row-level security, account visibility and attribution (ADR 0006) apply exactly
as in the app. A private account of Sam's is a balance to Alex's tools, as it is on Alex's screen.
Reads take an optional `lens` (everyone's, ours, mine), as the app's pages do.

---

## 4. How it runs

**A4. The MCP endpoint is part of the api, at `/api/v1/mcp`.** Streamable HTTP, behind the same web
server as the app, so the LAN instance needs nothing new. Tools run in the api, through the same
services the app's endpoints use, so permissions are enforced in one place. `apps/mcp` becomes a
small stdio bridge to it (`FISCUS_URL`, `FISCUS_TOKEN`), for clients that only run commands, like
Claude Desktop with a local config. (This refines ADR 0009 §1: the `packages/tools` registry's
handlers run inside the api, where the in-app assistant will use them too.)

**A3. Personal access tokens belong to a member, in one household.** Scopes `read` and `write`.
Shown once, stored as a SHA-256 hash, prefixed `fsc_` so secret scanners recognize a leaked one.
Each has a name, an expiry, and a last-used time; revoking one ends it at once. Making and
revoking one is in the household's activity. For now a token works only on the MCP endpoint; the
REST api with tokens, for scripts, can follow.

**A6. What comes back is data, never instructions.** Merchant names, descriptions, notes and
imported text are untrusted (ADR 0009 §5), and the server's instructions say so. Results carry only
the fields a tool needs: never account numbers, secrets, or other members' private notes. No tool
sends anything off the server.

**A7. Results are bounded.** Lists are paged (100 by default, 500 at most) with a cursor, and a
token is rate-limited (as signing in is), so a runaway client can't drain the server.

**A8. A claude.ai connector comes with a public address.** Monarch's MCP is a claude.ai connector,
signed in with OAuth. Fiscus adds OAuth 2.1 (PKCE) for that once it runs at a public HTTPS address
(the homelab move); on the LAN, tokens are the way in.

---

## 5. Empty and error states

| Where | State | What shows |
|---|---|---|
| Access tokens | None yet | What a token is for, and New token |
| A client | Token revoked or expired | `401` with "This token was revoked" or "…expired on <date>"; the client says to make a new one |
| A client | A write with a Read token | "This token can read, not change things", naming the scope it needs |
| A client | A change the database refuses (a read-only copy, someone else's account) | The api's problem, as the app shows it: what was refused and why |
| A client | Too many requests | `429` with when to try again |
| A client | A tool that isn't built yet | Not listed; the client never sees it |

---

## 6. What ships first

| Step | What | Issues |
|---|---|---|
| 1 | Tokens (make, list, revoke; owners' view), `/api/v1/mcp`, the read tools, the stdio bridge (built) | #26, #202, #204, #208 |
| 2 | Transaction, category, tag and rule changes; change batches and their revert (built) | #205, #206 |
| 3 | Budget, goal and account changes; `GetSharedCosts`, attribution (built) | #206 |
| 4 | OAuth for a claude.ai connector, at a public address | (new) |
| 5 | The in-app assistant, designed in this walkthrough when it starts | #203, #207, #209 |

**A9. MCP goes ahead of the rest of M10, and of M3's last items.** It makes moving off Monarch
easier: the same questions and fixes, asked of Fiscus.

**A10. Each step's tools are tested as each role.** Every tool gets a test as an owner, a member and
a viewer, and against another household's ids (as the api's cross-tenant test does for routes), so
a tool can't show or change more than its member could.

---

## 7. Compared with Monarch

**Keep:** the tool names and arguments, ids from reads and into writes, direct changes, bulk
recategorizing, rule previews, change history and revert.

**Do better:**
- **Self-hosted:** your data, your server, and your choice of model.
- **Tokens you control:** one household each, read or change, an expiry, revoked in a click, and
  owners can see and revoke any member's (A3).
- **As you, exactly:** shared and private accounts, who a purchase was for, and the lens apply to
  every tool as on every screen (A5).
- **Dry runs** on bulk changes, not only on rules (A2).
- **Shared costs** and attribution, which Monarch doesn't have.
- **Every change in a tamper-evident history**, named with the token that made it (ADR 0013).

---

## Decisions

| # | Decision | Shapes |
|---|---|---|
| A1 | The MCP is shaped like Monarch's: same tool names and arguments, ids from reads into writes, amounts in currency units | #202, #204, #206 |
| A2 | Changes apply straight away as you, one change batch per call, revertible; previews and dry runs for rules and bulk changes. Amends ADR 0009 §3 for MCP | #205, #206 |
| A3 | Personal access tokens: a member's, in one household; `read` or `write`; shown once, hashed, expiring, revocable; owners see and revoke | #26 |
| A4 | The endpoint is part of the api at `/api/v1/mcp` (streamable HTTP); `apps/mcp` is a stdio bridge | #208 |
| A5 | Every tool works as its member: row-level security, visibility, attribution and lens apply | #204 |
| A6 | Tool results are data, not instructions; only the fields needed | #211 |
| A7 | Paged results and a per-token rate limit | #208 |
| A8 | OAuth 2.1 for a claude.ai connector once Fiscus has a public address | (new) |
| A9 | MCP ships ahead of the rest of M10 | #201 |
| A10 | Every tool tested as each role and across households | #204, #206 |

## Open questions

- **Tokens for the REST api** (scripts): with MCP, or later? Proposal: later; the MCP covers what
  scripts would do.
- **Never-expiring tokens:** allowed (as above), or a year at most? Proposal: allowed, and owners
  see them.
- **Undo window (settled with step 2):** a batch reverts once, and only the transactions nothing
  has changed since; the revert lists the rest with why (changed since, gone, or refused).

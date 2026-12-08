# Permissions matrix

- Status: Proposed
- Issue: #3
- Builds on: [data model](data-model.md), [ADR 0012](../adr/0012-member-lifecycle.md), [ADR 0005](../adr/0005-tenancy-and-trust-model.md), [ADR 0006](../adr/0006-shared-finances-yours-mine-ours.md), [ADR 0009](../adr/0009-ai-assistant-and-mcp.md)

This is the security specification for M0–M1. It defines who can see and do what. Every row has
an ID, and **each (row, actor) cell is a test case**, named `<row-id>/<actor>`, e.g.
`TXN-04/VIEW`. These tests form the cross-tenant and cross-member leakage suites.

## 1. How a permission is decided

```
allowed = role permits the action
        ∧ the row is visible to the member         (RLS, data model §4)
        ∧ the token's scope permits it              (session = full; PAT read/write)
        ∧ the feature is enabled                    (instance + household settings)
        ∧ the action-specific rule holds            (§4, e.g. only owners of the paying account set attribution)
```

- **Deny by default.** Anything not granted here is forbidden.
- **Not visible ⇒ 404, not 403.** A member asking for a resource they can't see gets `404 Not Found`, so the API never confirms that something exists.
- **Visible but not allowed ⇒ 403** with a stable error code (see API conventions, #4).

## 2. Actors

| ID | Actor | Notes |
|---|---|---|
| ANON | Unauthenticated | Signup (if enabled), login, invite acceptance, health checks |
| IADM | Instance admin, in **admin context** (`/api/v1/admin/*`) | Session only, never PAT. Recent re-authentication required for destructive actions. **No household data access from this role** |
| OWN | Household member with role `owner` | Manages the household. **Cannot override other members' visibility** |
| MEM | Household member with role `member` | |
| VIEW | Household member with role `viewer` | Read-only. **Cannot own accounts** |
| PAT-R / PAT-W | Personal access token, scope `read` / `write` | Acts as the issuing member. **Never exceeds** that member's role; a viewer's PAT is read-only regardless of scope |
| SYS | Worker in system context (`app.system = on`, honored only for the `fiscus_worker` login, #376) | Household-scoped. Anything it surfaces to people is filtered for the recipient |
| AI | Assistant acting as a member | Same as that member. Writes only via change sets, and only if the household allows AI write tools (ADR 0009) |

An instance admin who is also a household member has **two separate identities**: the admin
context (metadata only) and their membership (normal member rules). Audit events record which one acted.

**Column legend** used in the tables:
- ✅ allowed
- ❌ denied
- **own**: only rows the actor owns or authored
- **vis**: only rows visible to the actor (RLS)
- **acct-own**: only if the actor owns the related account
- **acct-full**: the actor owns the account or has `full` visibility of it

Unless noted, PAT-R = the member's read rights only, PAT-W = the member's rights, and AI = the member's rights (writes via change set).

## 3. Visibility levels (recap and exact effect)

The access level (`fiscus_account_access()`) for (member, account):

| Data | `owner` | `full` | `view_only` | `balance_only` | none (private, not owner) |
|---|---|---|---|---|---|
| Account exists / name / type / institution | ✅ | ✅ | ✅ | ✅ | ❌ (404) |
| Balance and balance history | ✅ | ✅ | ✅ | ✅ | ❌ |
| Counted in "net worth (visible to you)" | ✅ | ✅ | ✅ | ✅ | ❌ |
| Transactions on the account | ✅ | ✅ | ✅ | ❌ | ❌ |
| Categorize / review those transactions (TXN-04) | ✅ | ✅ | ❌ | ❌ | ❌ |
| …except transactions **attributed to me** (F1) | ✅ | ✅ | ✅ | ✅ (shown without account) | ✅ (shown without account) |
| Read shared notes on visible transactions | ✅ | ✅ | ✅ | only attributed ones | only attributed ones |
| Account notes | ✅ | ✅ | ✅ | ❌ | ❌ |
| Card and loan details (`account_liabilities`: APR, payments, statement; #86) | ✅ | ✅ | ❌ | ❌ | ❌ |
| Account number (`account_number_enc`) | ✅ | ❌ | ❌ | ❌ | ❌ |
| Receipts (M9) | follow their transaction | | | | |

**F1 serialization rule:** when a transaction is visible only because it is attributed to the
caller, the API omits `account_id`, account name, mask, and institution, and returns
`paid_by_member_id` instead. The same applies to the counterpart of a transfer into an account the
caller can't see ("Transfer to Anthony").

## 4. Matrix: household context

### 4.1 Household and membership
| ID | Action | OWN | MEM | VIEW | Notes |
|---|---|---|---|---|---|
| HH-01 | Read household settings (name, currency, timezone, …) | ✅ | ✅ | ✅ | |
| HH-02 | Update household settings | ✅ | ❌ | ❌ | |
| HH-03 | List members (name, color, role) | ✅ | ✅ | ✅ | Emails visible to OWN only |
| HH-04 | Invite member / change role / remove member | ✅ | ❌ | ❌ | Can't remove or demote the **last owner**. Removing a member who owns or co-owns accounts, or is part of shared records, triggers their **departure package** (ADR 0012) instead of simply cutting access. *As built (#266):* Members → Remove shows the preview as the owner sees it (what's private to them moves too, unnamed), then, after a recent sign-in, makes them a household of their own with what moving out would give them; a profile without a login is removed as it is |
| HH-05 | Leave household | ✅ | ✅ | ✅ | Last owner must transfer ownership or delete the household first |
| HH-06 | Demote a member who owns accounts to viewer | ❌ | ❌ | ❌ | Their accounts must be transferred first (viewers can't own accounts) |
| HH-07 | Delete household | ✅ | ❌ | ❌ | Re-authentication required. Other members are notified. **7-day grace** before crypto-shred, cancellable by any owner |
| HH-08 | Configure household Plaid keys | ✅ | ❌ | ❌ | Secret is write-only. Read returns `client_id` (masked: last 4) + environment + created date only. Changing or removing them needs recent re-authentication (#83) |
| HH-09 | Configure household AI settings (provider, on/off, write tools) | ✅ | ❌ | ❌ | Members can always opt themselves out (HH-10) |
| HH-10 | Own preferences (range defaults, AI opt-out, notifications) | own | own | own | |
| HH-11 | Read household audit log (household-visible events) | ✅ | ❌ | ❌ | Includes instance-admin actions affecting the household (ADR 0005) |
| HH-12 | Read activity feed (attribution and other shared changes, F6) | vis | vis | vis | Only events whose target the caller can see |
| HH-13 | Export data | vis | vis | vis | An export contains only what the caller can see. The owner gets no special export |
| HH-14 | See household-shared records dated before you joined | extend | own | own | Only records from your `history_from` date (default: the day you joined) unless you're part of them: the household budget's months, household goals' claim history, and the activity feed. Accounts shared with you show their whole history, and so does anything attributed to you. Owners can **extend** anyone's window, their own included, to an earlier date or to all of it; never narrow it (ADR 0012, #256). Enforced in row-level security (transactions §6) |
| HH-15 | Turn on departure protection | ✅ | ✅ | ❌ | Any adult member. Freezes shared history before the chosen date. Ends when the departing members leave or all affected adults agree. *As built (#258, D40):* everyone sees it; the database refuses the frozen changes from the api for everyone; it ends after 90 days at most |
| HH-16 | Take a departure package (own accounts, read-only snapshot, final settle-up, export) | ✅ | ✅ | ✅ | Needs no approval. Live joint-account transfers still need co-owner approval. Moving out (HH-20) takes the read-only snapshot of what you could see (#257, D38): only you see it, nobody can change it (the database refuses), and you can delete it whole after a recent sign-in. Removal (HH-04, #266) gives the same package, built as the person removed. The export comes with HH-13 (#254) |
| HH-17 | Claim ownership when owners are unresponsive | ✅ (n/a) | ✅ | ❌ | Only once no owner has used Fiscus for 30 days, with a recent sign-in, one claim at a time. All owners are notified (in Fiscus and by email, whatever their settings) when it starts, a week before it ends and the day before. Any owner rejects it in one click, and any owner using Fiscus ends it, within 30 days; then the claimant becomes an additional owner, and nobody is demoted. The claimant can withdraw it. Everyone sees an open claim; each step is in the household's activity (ADR 0012, #267, D35) |
| HH-18 | Change your own name and color in the household | own | own | own | Colors come from the member palette; two current members can't share one |
| HH-19 | Check the activity history (verify, proof), and report a failed check | ✅ | ✅ | ✅ | A proof shows how many events there are, hidden ones included, never what they were (accounts-and-visibility §6). A report is a household-visible event, labelled as a device's claim; a few an hour per member (#264) |
| HH-20 | Move out into a household of your own, with your history | ✅ | ✅ | ✅ | Needs no approval and a recent sign-in. Not the last owner (another owner first), not alone, not a dependent without a login (#252). Owners are told; both households' activity records it, and nothing in the old one says where they went (ADR 0012 step 3, #253, D37) |

### 4.2 Connections and accounts
| ID | Action | OWN | MEM | VIEW | Notes |
|---|---|---|---|---|---|
| ACC-01 | Link a bank (create connection) | ✅ | ✅ | ❌ | The linking member becomes the connection owner and the default account owner |
| ACC-02 | Read connection status | vis | vis | vis | Visible if the caller can see ≥1 of its accounts |
| ACC-03 | Re-auth / refresh / unlink connection, move it to new keys, or move its accounts to another of your connections | own | own | ❌ | Connection owner only. If the owner has left, any household OWN may unlink. Moving an account also needs you to own it (ACC-01); the connection it leaves ends once it syncs nothing |
| ACC-04 | Create manual account | ✅ | ✅ | ❌ | Creator becomes the sole owner |
| ACC-05 | Read account (§3) | vis | vis | vis | |
| ACC-06 | Rename / edit account settings, account notes | acct-own | acct-own | ❌ | |
| ACC-07 | Change visibility | acct-own | acct-own | ❌ | Any owner of a joint account may change it, and the change is posted to the activity feed. `private` on a joint account in a 2-member household is rejected (F2) |
| ACC-08 | Add owners, change shares | acct-own | acct-own | ❌ | New owners must be OWN/MEM. Shares must sum to 10 000. **Removing an owner: only yourself**, never another co-owner (ADR 0012), and at least one owner must remain |
| ACC-09 | Close / archive / delete account | acct-own | acct-own | ❌ | **Close or archive** (history kept) needs one owner and notifies the others. **Permanent delete** of a joint account needs every co-owner's approval; requests expire after 14 days, leaving archive as the fallback (ADR 0012). Delete requires re-authentication. Blocked under departure protection |
| ACC-10 | Read account number | acct-own | acct-own | ❌ | |
| ACC-11 | Mark account as business | acct-own | acct-own | ❌ | |
| ACC-12 | Arrange your own accounts list (groups, order) | own | own | own | Private to you, like preferences (HH-10). Only accounts you can see; an arrangement never changes anyone's access (#48) |
| ACC-13 | Choose who reviews an account's transactions | acct-own | acct-own | ❌ | The reviewer must be able to categorize them: not a viewer, and an owner unless it's shared in full. Their review queue, badge and reminders have it; everyone else's don't, though Everyone's on Review still shows it (#45) |

### 4.3 Transactions
| ID | Action | OWN | MEM | VIEW | Notes |
|---|---|---|---|---|---|
| TXN-01 | Read transactions | vis | vis | vis | §3 including F1 |
| TXN-02 | Create / delete manual transaction | acct-own | acct-own | ❌ | |
| TXN-03 | Edit amount / date / description of a manual transaction | acct-own | acct-own | ❌ | Provider transactions' amounts and dates are read-only |
| TXN-04 | **Categorize**: category, merchant rename, tags, review status | acct-full | acct-full | ❌ | Lets a partner review and categorize on `full` accounts |
| TXN-05 | Exclude from reports / mark business | acct-own | acct-own | ❌ | Affects totals, so owners only |
| TXN-06 | Split / unsplit | acct-own | acct-own | ❌ | Splits change amounts per category and attribution per child |
| TXN-07 | Assign reviewer | acct-full | acct-full | ❌ | The reviewer must be able to see the transaction (else 422) |
| TXN-08 | Link / unlink transfer, mark settlement | acct-own (both legs visible) | acct-own (both legs visible) | ❌ | If the other leg is invisible, the member can only *suggest* the link. The other leg's owner confirms |
| TXN-09 | Import file into account | acct-own | acct-own | ❌ | |
| TXN-10 | Revert an import batch | own | own | ❌ | The member who imported it, or any owner of the account |
| TXN-11 | Read edit history of a transaction | vis | vis | vis | Entries never reveal data the caller can't otherwise see |
| TXN-12 | Move a transaction to another account | acct-own | acct-own | ❌ | Needs ownership of **both** accounts. A split moves with all its parts; same currency only |
| TXN-13 | See and decide possible duplicates from sync (same / different) | acct-own | acct-own | ❌ | "Different" adds a transaction and rebuilds balances, so owners only, as for imports. Others never learn a hold exists (#80, bank connections walkthrough D7) |

### 4.4 Attribution (ADR 0006 §3, F1, F6)
| ID | Action | OWN | MEM | VIEW | Notes |
|---|---|---|---|---|---|
| ATT-01 | Set / change attribution | acct-own | acct-own | ❌ | Owners of the **paying** account only. `full` visibility is not enough |
| ATT-02 | Attribute to a member who can't see the account | acct-own | acct-own | ❌ | Allowed. That member gains visibility of **this transaction only** (F1) |
| ATT-03 | Flag an attribution change | involved | involved | ❌ | "Involved" = attributed before or after the change, or an owner of the paying account; not whoever made it. The expense waits outside the balance until it's resolved (D18) |
| ATT-04 | Resolve a flag | acct-own | acct-own | ❌ | Whoever flagged it may also withdraw it. A resolved flag stays on record |
| ATT-05 | Remove *my own* attribution from a transaction I don't own | ❌ | ❌ | ❌ | Use a flag instead. This prevents silently dodging a shared cost |

### 4.5 Notes
| ID | Action | OWN | MEM | VIEW | Notes |
|---|---|---|---|---|---|
| NOTE-01 | Read shared note | vis | vis | vis | Visible iff the transaction is visible (incl. via attribution) |
| NOTE-02 | Write shared note | acct-full or attributed | acct-full or attributed | ❌ | Owner or `full` on the paying account, or the transaction is attributed to the writer. `view_only` and `balance_only` can't write shared notes. `updated_by_member_id` is recorded |
| NOTE-03 | Read / write private note | own | own | own | Viewers may keep private notes |
| NOTE-04 | Read another member's private note | ❌ | ❌ | ❌ | Including OWN, SYS output, and AI acting as a different member |

### 4.6 Categories, tags, merchants
| ID | Action | OWN | MEM | VIEW | Notes |
|---|---|---|---|---|---|
| CAT-01 | Read categories, groups, tags, merchants | ✅ | ✅ | ✅ | Household-wide taxonomy |
| CAT-02 | Create / edit / reorder | ✅ | ✅ | ❌ | |
| CAT-03 | Delete or archive a category in use | ✅ | ✅ | ❌ | Requires a replacement category, and merges into it: transactions, rules and budget amounts, including ones the deleting member **can't see**, but reveals nothing (only the count of affected *visible* rows is shown) |
| CAT-04 | Delete system categories (`uncategorized`, `transfer`, `settlement`) | ❌ | ❌ | ❌ | |

### 4.7 Rules
| ID | Action | OWN | MEM | VIEW | Notes |
|---|---|---|---|---|---|
| RULE-01 | Read household-wide rules | ✅ | ✅ | ✅ | |
| RULE-02 | Read member-scoped rules | own | own | own | Only their member, and system context (bank sync). They run on the accounts their member owns, after household-wide rules; on a joint account every owner's run ([imports §3](imports.md)) |
| RULE-03 | Create / edit / delete household-wide rule | ✅ | ✅ | ❌ | See RULE-05 for its reach |
| RULE-04 | Create / edit / delete member-scoped rule | own | own | ❌ | |
| RULE-05 | **Reach of a rule's actions** | — | — | — | Categorize/rename/tag actions apply only to accounts where the **rule's creator** is `owner` or `full`. Attribution, exclude, split, and business actions apply only to accounts the creator **owns**. This is re-evaluated at run time, so a rule can never reach further than its creator could by hand |
| RULE-06 | Dry-run / "apply to existing" preview | vis | vis | ❌ | The preview lists only rows the caller can see |
| RULE-07 | Rules of a member who left | — | — | — | Member-scoped rules are deleted. Household-wide rules they created are **disabled** and flagged for an owner to adopt or delete |

### 4.8 Budgets (budgeting walkthrough §1)
| ID | Action | OWN | MEM | VIEW | Notes |
|---|---|---|---|---|---|
| BUD-01 | Read the household's budget (Ours) | ✅ | ✅ | ✅ | What it counts follows attribution and visibility, so totals are "visible to you" (F3) |
| BUD-02 | Read a member's own budget (Mine) | own | own | own | Only their member, and system context. Nobody else sees it, or that it exists (D3) |
| BUD-03 | Set up or change the household's budget: strategy, amounts, category settings, goal lines, templates | ✅ | ✅ | ❌ | Each change goes into the household's activity (D4). A goal line is the goal's plan (G16), so changing it changes the goal, as GOAL-03 allows the same people |
| BUD-04 | Set up or change your own budget | own | own | ❌ | Viewers own no accounts, so have no budget of their own |
| BUD-05 | A member's own budget when they leave | — | — | — | Deleted, with everything under it, as their rules are (RULE-07). Moving out with their history (ADR 0012, #253) takes it with them first |
| BUD-06 | Change a budget's scope: **Share my budget**, **Make it mine** | own | own | ❌ | Your own budget, shared by you once there are two or more of you; the household's becomes yours only when you're its one member. The same budget, its history kept (D25) |
| BUD-07 | Read the household's allowances | ✅ | ✅ | ✅ | Each member's amount only, as the shared budget shows it. Never how it was spent: that's only in the member's own budget (D15, ADR 0006 §7.4) |
| BUD-08 | Set, change or stop a member's allowance | ✅ | ✅ | ❌ | A line in the shared budget, so the same people as BUD-03, from this month on. Each change goes into the household's activity |

### 4.9 Shared costs (ADR 0006 §7)
| ID | Action | OWN | MEM | VIEW | Notes |
|---|---|---|---|---|---|
| SHR-01 | Read the household's split rules | ✅ | ✅ | ✅ | |
| SHR-02 | Change the default split or a category's rule, or cancel one not yet started | ✅ | ✅ | ❌ | From this month on, never earlier: a month that has started keeps its rule. Each change is in the household's activity. A split by income can be set any time, and counts for an expense only once everyone it's for has agreed (SHR-05) |
| SHR-03 | Read your balance with each person, and the month's shared expenses | own | own | own | Only balances that involve you, from shared expenses you're for or paid. Someone else's payment shows as them, never their account (F1) |
| SHR-04 | Record or remove a settle-up between you and someone else | own | own | ❌ | Only the two people it's between see or remove it. A transfer that paid it must be in an account you own; it's then marked a settle-up |
| SHR-05 | Agree to a split by income, change the income it uses, or withdraw (F4, #110) | own | own | ❌ | For yourself only, from today: nothing before moves. Your income (a figure you enter, or your income over the last 3 months) is yours alone, not even owners or system jobs read it. Agreeing and withdrawing are in the household's activity, without any figure |
| SHR-06 | Read where a split by income stands | ✅ | ✅ | ✅ | Who has agreed, and today's split between them in percentages. Never anyone's income, or which income they chose; your own choice shows only to you |
| SHR-07 | Read the funding targets of joint accounts, and how each is going | ✅ | ✅ | ✅ | Only on joint accounts whose transactions you see (owner, full or view-only access): what each owner moved in from their own accounts shows as them, never the account (F1) |
| SHR-08 | Set, change or remove a funding target for an owner of a joint account | acct-own | acct-own | ❌ | Only the account's owners, for any of its owners. A fixed amount a week, every two weeks or a month; a share of income isn't offered yet, as it would need that member's consent (SHR-05, F4). Each change is in the activity of those who see the account |
| SHR-09 | Agree, or stop agreeing, to settle with the fewest transfers, and see your payments in the plan | own | own | ❌ | Everyone sees who has agreed. A plan is worked out only between people who have all agreed, three or more, from their balances with each other; balances with anyone else never reach it. You see only the payments you make or receive. Each change is in the household's activity (#262, D31) |
| SHR-10 | Ask someone to agree to a split by income, decline a request to you, or withdraw yours (#265, D34) | ✅ | ✅ | ❌ | Owners and members ask another current member who signs in, isn't a viewer and hasn't agreed; one open request per person. Only the person asked answers it (by agreeing, SHR-05, or declining), and only whoever asked withdraws it. A request expires after 14 days without an answer. Asking changes nothing by itself. Everyone in the household sees who asked whom and how it ended, and each step is in the household's activity |

### 4.10 Bills and recurring (bills walkthrough §1–§3, §6)
| ID | Action | OWN | MEM | VIEW | Notes |
|---|---|---|---|---|---|
| REC-01 | Read the recurring series on accounts whose transactions you see | ✅ | ✅ | ✅ | With its payments and estimate, from the transactions you can see (D10). Card statements from the bank (#122, D9) show to those who see the card's statement details: owner and full access |
| REC-02 | Make, change, end or delete a series; mark a date paid or skipped | ✅ | ✅ | ❌ | Needs owner or full access to its account: the same as changing its transactions. Each change is in the activity of those who see the account |
| REC-03 | A series on an account you can't see | — | — | — | Not listed, not readable, and not changeable: it doesn't exist for you (404), as the account doesn't |
| REC-04 | Hand a bill to someone else to look after (#121, D13) | ✅ | ✅ | ❌ | Anyone who sees the series can, view-only access included: it changes who gets its reminders, nothing else. Only to a current member who sees its account too (422 otherwise). Income has "for" instead, from its payments' attribution. When someone leaves or is removed, their bills pass to the account's other owner, else the household's first owner who sees it |

### 4.10a Goals (goals walkthrough, goals and budgets G1–G22)
| ID | Action | OWN | MEM | VIEW | Notes |
|---|---|---|---|---|---|
| GOAL-01 | Read the household's goals (Ours), with each claim and what it's worth, and each goal's history, pace and projection | ✅ | ✅ | ✅ | A claim on an account you can't see shows only the claim and whose account it is, never its name or balance (G7). Its history starts at a newer member's window (#256) |
| GOAL-02 | Read a member's own goal (Mine) | own | own | own | Only their member, and system context. Nobody else sees it, or that it exists (G15). Its claims still count against an account's unclaimed money, as a total |
| GOAL-03 | Create, change, reorder or delete the household's goals | ✅ | ✅ | ❌ | Name, target, date, monthly plan, priority, its icon, color or photo, and putting it away (archiving ends its claims, so it's refused while one is on an account that isn't yours, G7). Each change goes into the household's activity |
| GOAL-04 | Create, change or delete your own goal | own | own | ❌ | Viewers own no accounts, so have no goals of their own |
| GOAL-05 | Claim an account for a goal, change a claim, or take it off | ✅ | ✅ | ❌ | Only the account's owners, on a goal they see (G7): the database refuses anyone else. Never beyond the balance less every other goal's claims (G3). On a joint account, the other owners are told in their activity: a goal of your own only as "a goal of their own" (G7, G15) |
| GOAL-06 | Choose which goal gives way when an account falls short | ✅ | ✅ | ❌ | The account's owners, from its fixed claims on goals they see (G3, G19) |
| GOAL-07 | A member's own goals when they leave | — | — | — | Deleted, with their claims and history, as their budget is (BUD-05) |
| GOAL-08 | Pay down a loan or card: a goal on it, and its rate, minimum and due day | ✅ | ✅ | ❌ | An open loan or card whose balance you see, one goal each among those you see. Everyone sees the household's goals, and the debt's balance with them, so a goal on a private account is your own (G9, G15). A rate or minimum entered goes before the bank's; a due day, only when the bank gives no due date, makes the minimum a bill (G23) |
| GOAL-09 | Read who's put in to a goal: each member's contributions | ✅ | ✅ | ✅ | Whoever sees the goal (GOAL-01/02). What each member put in, never the balance or transactions of an account you can't see (G7, D36). A newer member sees the months from their history window on, and their own (HH-14) |
| GOAL-10 | Put unclaimed money toward goals, as priority suggests | ✅ | ✅ | ❌ | Worked out from your own accounts and the goals you see, and nothing is earmarked until you confirm (G25). Confirming adds to fixed claims, so the rules are GOAL-05's: the account's owners only, never beyond what's free, all or none |

### 4.11 Tokens and sessions
| ID | Action | OWN | MEM | VIEW | Notes |
|---|---|---|---|---|---|
| TOK-01 | Create / list / revoke own PATs | ✅ | ✅ | ✅ (read scope only) | The token value is shown once; only its SHA-256 is kept. One household each, `read` or `write`, expiring in 30, 90 or 365 days or never. Settings → Access tokens (#26, assistant walkthrough A3) |
| TOK-02 | List / revoke other members' PATs | ✅ (metadata + revoke) | ❌ | ❌ | Security control. The owner never sees token values |
| TOK-03 | Use a PAT for admin endpoints | ❌ | ❌ | ❌ | A token works only on the MCP endpoint (`/api/v1/mcp`), as its member: never the rest of the api, never admin endpoints |
| TOK-04 | List / revoke own sessions | ✅ | ✅ | ✅ | |

### 4.12 Matrix by actor type (non-role actors)
| ID | Rule | Test focus |
|---|---|---|
| PAT-01 | PAT-R can call every read endpoint its member can, and no write endpoint (403 `token_scope`) | All write routes × PAT-R |
| PAT-02 | PAT-W = member's rights. A viewer's PAT-W behaves as PAT-R | |
| PAT-03 | A PAT stops working immediately when the member leaves, is removed, or the household is disabled (membership is checked on every request, not just at issue time) | |
| SYS-01 | SYS writes are limited to its job's household (`app.household_id` is always set). Cross-household access only via `fiscus_maintenance` allow-listed jobs | |
| SYS-02 | Notifications, digests, and insights are rendered **per recipient** with the recipient's visibility. A digest never includes another member's private-account data | |
| AI-01 | The assistant's tools run with the member's RLS context. It can't read what the member can't | |
| AI-02 | AI writes produce change sets. Applying one requires the member's own permission for every contained operation (re-checked at apply time) | |
| AI-03 | If the household has AI disabled, or the member opted out, all assistant and MCP endpoints return 403 `ai_disabled` | |
| AI-04 | MCP `apply_change_set` requires PAT-W | |

## 5. Matrix: instance-admin context

The instance admin sees **metadata only**. These are the complete lists of what the admin API may return.

| ID | Resource | Admin may see / do | Admin may **never** see |
|---|---|---|---|
| ADM-01 | Users | Email, created, last login, MFA enabled (y/n), OIDC linked (y/n), disabled flag, household memberships (household name + role) | Password hashes, TOTP secrets, sessions' tokens |
| ADM-02 | Users: actions | Disable/enable, force logout, reset MFA, send password reset. Each is audit-logged and visible to affected households | Impersonation ("log in as") **does not exist, with or without consent** (decided in #3 review) |
| ADM-03 | Households | Name, created, status, member count, member emails + roles, account **count**, connections with **institution name**, status (`ok`/`login_required`/`error`), Plaid item ID and error code, storage bytes, last activity date | Account names, balances, transactions, categories, notes, rules, receipts, goals, budgets, plans, AI conversations |
| ADM-04 | Households: actions | Create (with first owner invite), disable, schedule deletion (same 7-day grace and notification as HH-07), disable Plaid or AI for a household, **grant ownership** (only if the instance setting *admin ownership recovery* is on, default off; reason required, all members notified). *Built (#268):* the households list (name, status, created, members' names, emails and roles) and granting ownership; the rest of ADM-03/04 isn't yet | Editing any household data |
| ADM-05 | Instance settings | Signup mode, providers (Plaid instance keys, LLM providers, FX/price providers, SMTP), webhook URL + health, polling intervals, usage caps | Household Plaid secrets |
| ADM-06 | Audit | Instance-level events and admin actions | Household-internal events (those belong to HH-11) |
| ADM-07 | Usage | AI token usage and Plaid item counts per household. Bank connections across the instance, as counts: households and connections on the server's Plaid keys, on households' own keys, and on SimpleFIN; connections by status; connections synced in the last 24 hours, connections whose latest sync failed, and when the latest sync was (#400) | Prompt or response content. Which household, institution or account any bank count is about |
| ADM-08 | Server invites | Email, inviter, created and expiry dates, whether used or cancelled. Creating one gives a single-use link for that email, valid 7 days, that makes an account even when signup is invite-only (not when closed); the new person then creates their own household | The token (only its hash is stored) |

## 6. Edge cases

| ID | Situation | Required behaviour |
|---|---|---|
| EDGE-01 | Member leaves | Sessions and PATs for that household are revoked immediately. They lose all account access (it's computed from active membership). Their private notes on household transactions are **included in their personal export, then deleted**. Attribution rows stay for history. Settlement balances are finalized (M3) |
| EDGE-02 | Joint account where one owner left | The leaver's ownership share passes to the remaining co-owners **at departure** (ADR 0012), and the leaver keeps a read-only snapshot in their own household. If the leaver had linked the bank connection, it goes with them, and the remaining owners re-link to keep syncing. No consent from the leaver is needed after they've left |
| EDGE-03 | Solely owned account of a leaver | Moves **at departure** to the leaver's personal household (created if needed), with its bank connection. Nothing is orphaned in the old household |
| EDGE-04 | PAT of a removed member | 401 on next use (PAT-03) |
| EDGE-05 | Viewer and private accounts | Same as any non-owner: invisible. Viewers can never be owners |
| EDGE-06 | Last owner leaves or is demoted | Rejected with 409 `last_owner` |
| EDGE-07 | Instance admin is also a member | Household actions are checked as the member. Admin endpoints are checked as admin. Neither grants the other |
| EDGE-08 | Visibility tightened while a partner has it open | The next request returns 404. Caches keyed per member are invalidated by the access-table trigger |
| EDGE-09 | Attribution to a member who has left | Attribution history is kept in the old household. The final settle-up is recorded in both households at departure |
| EDGE-10 | Rule created by someone who later lost access to an account | RULE-05 is evaluated at run time, so the rule stops affecting that account |
| EDGE-11 | Two-member household tries to make a joint account private | 422 `private_joint_disallowed` (F2) |
| EDGE-13 | A member is absent or unresponsive | Owners can remove them (HH-04); their departure package is delivered automatically. Consent requests to them expire after 14 days, and departure protection mode lasts at most 90 days |
| EDGE-12 | Member without login (future, #223) | Can be an owner or be attributed. Can't authenticate, so no sessions or PATs. Their accounts are managed by **designated guardians** (`member_guardians`): one or more login members chosen explicitly. Guardians act with owner rights on the dependent's accounts. Other members, including household OWN, get no override. Guardian changes are audit-logged and visible to the household |

## 7. Test plan mapping

- **Matrix tests** (`apps/api/src/permissions.test.ts`): one test per built (row, actor) cell, named
  `[ROW/ACTOR]`, checking both the allowed and the refused side.
- **Coverage check** (`apps/api/src/permissions-coverage.test.ts`): reads this document and fails
  if a built rule has an actor without a tagged test. Rules not built yet are listed there with
  where they land, and listing a rule that's already tested fails too.

- **Cross-tenant suite** (ADR 0005): every household-scoped endpoint is called with a valid
  session for household A against resource IDs from household B, and must return 404. This is
  generated from the route table, so new routes are covered automatically.
- **Cross-member suite** (ADR 0006): a seeded fixture household with members A (owner), B
  (member), V (viewer) and accounts in every (owner × visibility) combination, including a joint
  account and an attribution-only transaction. Each `<row-id>/<actor>` cell above becomes a test
  asserting the expected status code **and** that the response body contains no forbidden fields
  (`account_id` under F1, private notes, account numbers).
- **Admin suite**: the ADM rows are asserted by schema. Admin response schemas are allow-lists, and a test fails if a new field appears without being added to §5.
- **Aggregate leakage**: totals, net worth, search counts, and exports compared against a
  brute-force computation over only the rows the actor can see.

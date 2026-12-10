# Core data model (M0–M1)

- Status: Proposed
- Issue: #2
- Implements: [ADR 0002](../adr/0002-postgres-drizzle.md), [ADR 0005](../adr/0005-tenancy-and-trust-model.md), [ADR 0006](../adr/0006-shared-finances-yours-mine-ours.md), [ADR 0008](../adr/0008-plaid-credentials-and-webhooks.md), [ADR 0011](../adr/0011-time-ranges-and-periods.md)

This document defines the tables that M0 (identity, tenancy, security) and M1 (ledger, shared
finances, import) build on. Later milestones (budgets, bills, goals, investments, planning,
receipts, AI) add tables that reference these; they are out of scope here except where a
forward reference shapes a decision.

## 1. Conventions

| Concern | Rule |
|---|---|
| Primary keys | `uuid`, **UUIDv7** generated in the app, which gives time ordering and good index locality. `audit_events` uses `bigint identity` |
| Timestamps | `timestamptz`, stored in UTC. `created_at`/`updated_at` on every mutable table |
| Calendar dates | `date` for transaction dates and balance snapshots (no time component; resolved in household timezone per ADR 0011) |
| Money | `bigint` **minor units** + `char(3)` ISO-4217 currency. Exponent comes from a currency table (USD 2, JPY 0, BHD 3). Never floats |
| Amount sign | **Positive = money in, negative = money out**, from the account holder's view. Provider adapters normalize; Plaid uses the opposite sign |
| Shares | `share_bps int` (basis points, 1–10 000). Sets of shares sum to exactly 10 000, enforced by deferred constraint triggers |
| Quantities/prices | `numeric(28,10)`. Investment tables are M6, so this is listed here for consistency only |
| Enums | Postgres enums for closed sets (account type, role, visibility). `text` + check constraint where values may grow by provider |
| Encrypted columns | Suffix `_enc`, type `bytea`, AES-256-GCM with the household data key (ADR 0005). The key version is embedded in the ciphertext header ([encryption](../security/encryption.md)), so no separate `key_version` column is needed |
| Optimistic concurrency | `version int` + `field_versions jsonb` (`{field: version last changed}`) on user-edited rows (transactions, accounts, rules, budgets). Enables field-level conflict detection: first save wins, and only same-field overlaps conflict ([API conventions §8](api-conventions.md)) |
| Naming | `snake_case`, plural table names, `<table>_id` foreign keys |

## 2. Entity-relationship diagram

```mermaid
erDiagram
    users ||--o{ user_identities : "OIDC logins"
    users ||--o{ sessions : has
    users ||--o{ household_members : "is member via"
    households ||--o{ household_members : has
    households ||--o{ household_keys : "wrapped DEKs"
    households ||--o{ invites : issues
    household_members ||--o{ personal_access_tokens : owns
    household_members ||--o{ member_preferences : has
    household_members ||--o{ account_groups : arranges
    household_members ||--o{ account_placements : arranges
    households ||--o{ audit_events : "scoped to"
    audit_events ||--o{ activity_transactions : "touched"

    households ||--o{ aggregation_credentials : "own Plaid keys"
    households ||--o{ connections : has
    household_members ||--o{ connections : "linked by"
    institutions ||--o{ connections : "at"
    aggregation_credentials |o--o{ connections : "created with"

    households ||--o{ accounts : has
    connections |o--o{ accounts : provides
    accounts ||--|{ account_owners : "owned by"
    household_members ||--o{ account_owners : owns
    accounts ||--o{ balance_snapshots : history

    accounts ||--o{ transactions : contains
    transactions |o--o{ transactions : "split children"
    transactions ||--o{ transaction_attributions : "attributed to"
    household_members ||--o{ transaction_attributions : "for"
    merchants |o--o{ transactions : "at"
    categories |o--o{ transactions : categorized
    category_groups ||--o{ categories : groups
    transactions ||--o{ transaction_notes : "shared + private notes"
    household_members |o--o{ transaction_notes : "private author"
    transactions ||--o{ transaction_tags : tagged
    tags ||--o{ transaction_tags : on
    import_batches |o--o{ transactions : imported
    import_profiles |o--o{ import_batches : "mapped by"
    rules }o--|| households : "belong to"
    household_members |o--o{ rules : "member-scoped"
```

## 3. Tables

### 3.1 Identity and tenancy

**`users`**: a login identity; it exists independently of households.

| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| email | text UNIQUE | Stored normalized (trimmed, lowercase), so no `citext` extension is needed |
| email_verified_at | timestamptz null | |
| password_hash | text null | argon2id. Null for OIDC-only users |
| totp_secret_enc | bytea null | Encrypted with the **instance** KEK (users aren't household-scoped) |
| is_instance_admin | bool default false | ADR 0005 §2. Grants no household data access |
| disabled_at | timestamptz null | |
| last_active_at | timestamptz default now() | When they last used Fiscus: signing in, or a request on a session (touched at most once a minute). Kept when sessions end. Never shown to anyone; it decides only whether every owner is away for an ownership claim (#267, migration `0115`, which counts existing users as here on the day it runs) |

**`user_identities`**: OIDC links. `(provider, subject)` UNIQUE, `user_id` FK.

**`sessions`**: `token_hash` (SHA-256; the raw token is only in the cookie), `user_id`, `active_household_id` null, `expires_at` (absolute, 30 days), `last_seen_at` (idle timeout 7 days), `reauthenticated_at` (10-minute window for destructive actions), `ip inet`, `user_agent`.

**`password_reset_tokens`**: `user_id`, `token_hash` (unique), `created_by_user_id` (the instance admin), `expires_at` (24 h), `used_at` (single use). Using a token revokes all of the user's sessions.

**`instance_setup`**: a single row holding the hash of the one-time first-run setup token. Deleted when the first account is created.

**`instance_settings`** (#400): `key` (text PK), `value` (jsonb), `updated_at`, `updated_by_user_id` (FK users, null on delete). One row per setting an instance admin has changed; the registry in `@fiscus/shared` (`INSTANCE_SETTINGS`) defines each setting, its schema and its default, and a missing or no-longer-valid row reads as the default. `fiscus_app` (and so the worker) may only read it: an admin's change goes through `fiscus_set_instance_setting()` (§4.3c), and is on the instance activity chain with its old and new values. Settings never hold secrets.

**`households`**

| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| name | text | |
| base_currency | char(3) | |
| timezone | text | IANA tz, e.g. `America/Chicago` (ADR 0011) |
| week_start | smallint | 0 = Sunday, 1 = Monday |
| fiscal_year_start_month | smallint | 1–12 |
| budget_month_start_day | smallint | 1–31, default 1. Budget views only (#71, ADR 0011 §4) |
| date_basis | enum `posted`/`authorized` | |
| finance_style | enum `combined`/`hybrid`/`separate` | ADR 0006 §8. Drives defaults and which shared-cost screens show. Never rewrites data |
| status | enum `active`/`disabled`/`deleting` | `deleting` = crypto-shred in progress |

**`household_members`**: the actor for all financial permissions (not `users`).

| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| household_id | uuid FK | |
| user_id | uuid FK **null** | Null = a member without a login (e.g. a child tracked for planning). **The schema allows it now, but the API rejects it until that feature ships**, so no migration is needed later. Such members can own accounts and be attributed spending, but can't hold sessions or PATs |
| role | enum `owner`/`member`/`viewer` | Must be `member` when `user_id` is null |
| display_name, color, avatar_url | | Viewer-relative labels use these (ADR 0006 naming) |
| joined_at, left_at | timestamptz | `left_at` set by the separation flow. Rows are kept for history |
| history_from | date **null** | Earliest date of household-shared records this member can see ([ADR 0012](../adr/0012-member-lifecycle.md), #256). Set to the join date, in the household's time zone, when they join. Null means all of it: the household's first member, members from before #256, or an owner widened it that far. Owners can move it earlier, never later; a trigger enforces both rules |

UNIQUE `(household_id, user_id) WHERE left_at IS NULL AND user_id IS NOT NULL`.

**`member_guardians`** (ships with #223): `(member_id, guardian_member_id)` PK, `household_id`, `created_at`. Required for every member without a login (≥1 guardian). Guardians get `owner`-level access to the dependent's accounts (`fiscus_account_access()` will include them). Guardians must be login members.

**`invites`**: `household_id`, `email` (only an account with this email can accept), `role`, `token_hash`, `invited_by_member_id`, `expires_at` (7 days), `accepted_at`, `accepted_by_user_id`, `revoked_at`. The token is only sent in URL fragments and request bodies, never in paths, so it stays out of logs.

**`ownership_claims`** (#267, migrations `0115`, `0116`; ADR 0012 §Departures item 7, budgeting walkthrough D35, HH-17): a member asking to become an owner too, when no owner has used Fiscus for 30 days. `household_id`, `claimant_member_id`, `status` enum `open`/`rejected`/`withdrawn`/`cancelled`/`granted`, `created_at`, `ends_at` (30 days on), `closed_at` (set exactly when it isn't open), `closed_by_member_id` (the owner who rejected it or the claimant who withdrew it; null when the worker ended it), `cancel_reason` (`owner_returned`/`claimant_ineligible`, set exactly when cancelled). Composite FKs to members (cascade). A partial unique index keeps one open claim per household. Everyone in the household reads them. A trigger (`fiscus_ownership_claim_steps`) sets `created_at` and `ends_at` itself, lets only a current member who isn't an owner or a viewer claim, as themselves, and only while every current owner's `users.last_active_at` is over 30 days old; lets any current owner reject and only the claimant withdraw, while it's open; and only the worker cancel it, or grant it once `ends_at` has passed. One that has ended never changes, and nothing deletes one. The worker finds households to look at with `fiscus_ownership_claim_households(since)` (ids only, for `fiscus_worker`), cancels a claim when an owner has been active since it started or the claimant left or isn't a member any more, grants it by making the claimant an owner, and writes the `ownership_claim` notices (notifications §4.6). Each step is in the household's activity, recorded as the system's when the worker took it.

**`departure_protections`** (#258, migration `0133`; ADR 0012 §Departures item 3, budgeting walkthrough D40, HH-15): a household's shared history frozen before `frozen_before` during a contested departure. `started_by_member_id`, `departing_member_ids` and `agreed_member_ids` (uuid arrays), `created_at`, `ends_at` (90 days on, set by the database), `closed_at`, `close_reason` (`departed`/`agreed`/`expired`). One open per household. Everyone in the household sees it. A steps trigger checks each step for every role: an adult starts it as themselves for today or earlier and current departing members; each adult adds only themselves to the agreements; it closes only for a reason that holds; nothing deletes one. `fiscus_frozen_before(household)` (definer) is the day while it still protects, so it stops on its own; the api closes it when it next looks. Triggers on `transactions`, `transaction_attributions`, `settlements` and `accounts` (`fiscus_refuse_frozen_change`) refuse, from `fiscus_app` only, the changes D40 lists; the error is constraint `departure_protection`, which the api answers with `409`.

**`ownership_grants`** (#268, migration `0135`; ADR 0012 §Departures item 7, ADM-04): the instance admin making a member an owner. `household_id`, `member_id` (composite FK), `granted_by_user_id`, `reason` (10–500 characters), `created_at`, `applied_at`, `outcome` (`granted`, `not_member`, `already_owner` or `recovery_off`; set with `applied_at`). One waiting per household. Members read their household's; nothing else writes it but two definers: `fiscus_admin_grant_ownership(household, member, reason)` (steward) records one for an instance admin in no household's context, only with the `admin.ownershipRecovery` setting on, for a current member with a login who isn't an owner; the worker applies it in system context (`fiscus_pending_ownership_grants()`, ids only), recording `member.ownership_granted` as the instance admin. `fiscus_admin_households()` (steward, admins only) is ADM-03's list: households with their members' names, emails and roles, and a grant waiting.

**`member_moves`** (#253, migrations `0120`–`0122`; ADR 0012 step 3, budgeting walkthrough D37, HH-20): a member moving out into a household of their own. Kept in the **new** household (`household_id`), where they're the owner, so nothing in the household they leave shows it (ADR 0012 §Departures item 10). `member_id` (them, in the new household; composite FK), `from_household_id` and `from_member_id` (who they were, with no foreign key: the only reference across households, and the worker checks it), `removed_by_member_id` (`0132`, #266: the owner who removed them, as a member of the household left; null when they moved out themselves; the insert policy checks it's a current owner there, `fiscus_can_remove_member()`), `status` enum `pending`/`moving`/`done`/`failed`, `step` (the last of the move's 6 steps done), `plan` (jsonb: what moves, as ids, worked out when it starts), `final_balances` (jsonb: the settle-up with each member when it started, from their own Shared costs), `error_code`, `attempts`, `lease_until`, `created_at`, `updated_at`, `finished_at`. One open move per membership (partial unique index). The api inserts it as the new household's owner, in the transaction that makes the household, for a current membership of the same login in another active household (`fiscus_can_move_out()`, definer); nobody else writes it but the worker, as `fiscus_maintenance`. The household being left can ask only whether *you* are moving, and where to (`fiscus_open_member_move(member)`, definer). The worker claims due moves with `fiscus_claim_member_moves(limit, lease)` (steward; ids only, for `fiscus_worker`). What the move does with each household table and encrypted column is listed in `MEMBER_MOVE_TABLES` and `MEMBER_MOVE_ENCRYPTED` (`@fiscus/db`), and a test fails on any that isn't. Every composite foreign key on `household_id` is `DEFERRABLE INITIALLY IMMEDIATE` (`0122`) so the move can change an account and everything under it in one transaction; a test fails on a new one that isn't.

**`access_tokens`** (#26, migrations `0128`–`0129`; permissions TOK-01–03, assistant walkthrough A3): personal access tokens for MCP clients. `member_id` and `user_id` (whose; composite FK), `name`, `scope` enum `read`/`write`, `token_hash` (SHA-256 of the token, unique; the token itself is shown once and never stored), `prefix` (its first characters, to tell tokens apart), `expires_at` (null: never), `last_used_at` (to the minute), `revoked_at` and `revoked_by_member_id`, `created_at`. A member sees their own, owners everyone's; a viewer makes `read` tokens only; revoking is the only change (column grant). A request's token is found by `fiscus_resolve_access_token(hash)` (definer), live only while unrevoked, unexpired, its member still in an active household with the same login.

**`change_batches`** and **`change_batch_items`** (#205, #206, migrations `0130`–`0131`; assistant walkthrough A2): what an MCP call changed, so it can be reverted. A batch: `member_id` (who), `access_token_id` (the token, no FK), `tool`, `created_at`, `reverted_at`. Its items: `transaction_id` (no FK), `kind` (`updated`/`created`), `before` (jsonb: the editable fields as they were; null for one it created), `version_after`. Reverting puts back only transactions still at `version_after`, through the transactions service (so permissions and activity apply), and lists the rest. Only the member who made a batch sees it. A batch is written in the same database transaction as the change it records, and a revert is one transaction too (#205): the api's `HouseholdScope.atomic` runs the service calls inside it as savepoints, each with its own activity gate.

**`history_copies`** (#257, migrations `0126`–`0127`; ADR 0012 §Departures item 2, budgeting walkthrough D38): the read-only copy a departure takes, in the **new** household. `member_id` (whose it is; composite FK), `move_id` (the move that made it; no FK), `from_household_name`, `as_of` (the day they left, in that household's time zone), `statement` (jsonb `DepartureStatement`: the household budget month by month, shared goals with who put in, their settle-ups and final balances, purchases attributed to them on accounts they couldn't see, and the household's activity-chain head), `created_at`. Only its member sees or deletes it; the api inserts it with the move, for the member's own pending move. **`accounts.history_copy_id`** (composite FK, `ON DELETE CASCADE`, deferrable) marks the accounts the move job copies into it: what they could see that day, with new ids, closed, `private`, owned by them alone, outside net worth, their transactions `excluded` and reviewed. A trigger on `accounts` and every table under an account or a transaction (`fiscus_refuse_history_copy_change()`) refuses any insert, update or delete on a copy from `fiscus_app` and `fiscus_worker`, so nobody changes it, its person included; the move job writes it as `fiscus_maintenance`, deleting the copy cascades as the tables' owner, and `fiscus_reassign_category()` (definer) keeps its transactions on a category that exists. A copy moves on with its person if they move out again.

**`household_keys`**: ADR 0005 envelope encryption.

| Column | Type | Notes |
|---|---|---|
| household_id | uuid | PK part |
| version | int | PK part. The newest active version encrypts, any version decrypts |
| wrapped_key | bytea | Data key encrypted by a subkey of the master key |
| master_key_version | int | Which master key wrapped it (master key rotation = re-wrap) |
| retired_at | timestamptz null | |

Deleting all rows for a household is the **crypto-shred**.

**`personal_access_tokens`**: `member_id`, `household_id`, `name`, `token_prefix` (shown in UI), `token_hash`, `scopes text[]` (`read`, `write`), `last_used_at`, `expires_at`, `revoked_at`. Bound to a *member* (ADR 0009).

**`member_preferences`**: `(member_id, key)` PK, `value jsonb`. Holds per-page range defaults (ADR 0011) and UI prefs.

**`audit_events`**: append-only.

| Column | Type | Notes |
|---|---|---|
| id | bigint identity PK | |
| occurred_at | timestamptz | |
| actor_kind | enum `user`/`instance_admin`/`system`/`assistant`/`pat` | |
| actor_user_id, actor_member_id | uuid null | |
| household_id | uuid null | Null for instance-level events |
| action | text | e.g. `transaction.attribution.changed` |
| target_type, target_id | text, uuid | |
| visible_to_household | bool | Drives the owner "activity affecting your household" view and the F6 activity feed |
| metadata | jsonb | **No financial plaintext.** IDs, field names, old/new *category ids*, never notes or amounts of hidden rows |
| ip | inet null | |

Each household's events also carry `seq` and `entry_hash` (a SHA-256 chain), plus `changes_enc` (encrypted before/after values) per [ADR 0013](../adr/0013-tamper-evident-activity-history.md). The app DB role has `INSERT` + `SELECT` only. `UPDATE`/`DELETE` are revoked. `hash_version` (smallint, default 1) says how `entry_hash` was computed, and version 2 entries also store their `leaf`, SHA-256 of the canonical entry, which history proofs are made of (#264). A check constraint ties the two: version 1 has no leaf, version 2 has a 32-byte one.

**`activity_transactions`**: append-only, which transactions each household event touched (#46, migrations `0044`, `0045`): `household_id`, `seq` (the event's position in the household's chain), `transaction_id`, PK `(household_id, transaction_id, seq)`. Each transaction's history (TXN-11) is the events linked to it. The links are needed because bulk edits, rules, imports, and sync batches name their transactions only inside the encrypted `changes`, one event per account. `HouseholdActivity.record({ transactionIds })` writes them in the same transaction as the event, and every change to a transaction passes its ids. No foreign keys: links outlive purged transactions, as events do. A link is visible to whoever can see its transaction, and can only name a transaction its writer can see. The event is still filtered by its own policy, so a transaction seen only through attribution (F1) shows nothing about the account it was paid from. The app role has `INSERT` + `SELECT` only.

### 3.2 Aggregation

The provider interface these tables serve, and the conformance suite every adapter passes, are in [aggregation](aggregation.md). Built in #78 (migrations `0036`, `0037`).

**`institutions`**: global reference data (**not** household-scoped, no RLS): `provider`, `provider_institution_id` (UNIQUE with `provider`), `name`, `url`, `logo_png` bytea null (a PNG of at most 64 KB, checked by its signature), `color` null (`#rrggbb`), `display_checked_at` (#423). Name, logo and color come from Plaid's `/institutions/get_by_id` with optional metadata when a bank is connected, and the worker asks again at most monthly after a sync, so banks connected earlier get theirs and rebrands show. The logo is served from Fiscus's own origin (`GET /api/v1/institutions/:id/logo`), so the Content-Security-Policy stays `img-src 'self'` and the provider never sees who looks. SimpleFIN has none.

**`merchant_logos`** (#423, migration `0096`): global reference data like `institutions` (no household, no RLS): `provider`, `provider_key` (UNIQUE with `provider`: Plaid's `merchant_entity_id`, else the logo's address), `source_url` (the provider's CDN), `image` bytea null and `content_type` (PNG, JPEG or WebP by their first bytes, at most 64 KB, by a check constraint), `fetched_at`, `failures` and `failed_at`. Sync makes a row the first time a merchant is seen and points the transaction at it (`transactions.merchant_logo_id`); after each sync the worker fetches up to 25 not fetched yet, only from `https://plaid-*.plaid.com` with no redirects, giving up after 3 failures. The api offers a transaction's logo only once fetched, and serves it from Fiscus's own origin (`GET /api/v1/merchant-logos/:id`), so browsers never ask the provider's CDN. A row says nothing about who bought there; only a transaction you can see leads to it.

**`aggregation_credentials`**: household-supplied Plaid keys (ADR 0008, #83): `household_id`, `provider` (`plaid` only), `client_id`, `secret_enc` (encrypted with the household key, bound to the row; emptied once no connection needs it), `env`, `created_by_member_id`, `revoked_at`. At most one active set (`revoked_at` null) per household, kept by the api under an advisory lock: replacing keys revokes the old set, which still serves the connections made with it. Rows stay for the connections that name them. Readable in the household (members connecting a bank use the household's keys; the api never returns the secret, HH-08), changed by household owners or the worker. See [aggregation](aggregation.md) §6a.

**`connections`**: one per Plaid Item or SimpleFIN access URL. File imports and manual accounts don't need one.

| Column | Type | Notes |
|---|---|---|
| id | uuid PK | `(household_id, id)` UNIQUE, the target of composite foreign keys |
| household_id | uuid FK | |
| owner_member_id | uuid FK | The member who linked it (ADR 0006 §2); `(household_id, owner_member_id)` references `household_members` |
| provider | text + check `plaid`/`simplefin` | |
| institution_id | uuid FK null | |
| credential_set_id | uuid FK null | **Null = the server's keys.** `(household_id, credential_set_id)` references `aggregation_credentials`. Immutable after creation; switching means re-linking (ADR 0008) |
| provider_item_id | text | UNIQUE `(provider, provider_item_id)` |
| provider_env, provider_client_id | text null | The Plaid environment and client id the Item was made with (#82) |
| status | text + check `setup`/`ok`/`login_required`/`error`/`disconnected` | `setup` until owners and visibility are confirmed: visible only to its owner, never synced (D4) |
| last_error_code | text null | The provider's code, never its message (untrusted text) |
| first_failed_at | timestamptz null | Start of the current run of failures (the 3-day rule, D10) |
| last_synced_at, next_sync_at | timestamptz null | `next_sync_at` is when the worker next syncs it; null = never |
| lease_until | timestamptz null | Held by a worker until then (`fiscus_claim_due_connections`) |
| historical_complete | bool | The provider says all older history has arrived |
| webhook_enabled | bool | Plaid confirmed the Item sends webhooks to this server's current URL: set at the exchange when Plaid shows it, or by `WEBHOOK_UPDATE_ACKNOWLEDGED`; cleared when the Item is moved (#84). Polling relaxes for it while webhooks are healthy |
| webhook_url | text null | The webhook URL Plaid has for the Item, as far as Fiscus knows; null = none. The worker moves Items whose URL isn't the current one (#84) |
| webhook_move_failed_at | timestamptz null | Moving it to another webhook URL last failed then: retried an hour later |
| sync_requested_at, check_requested_at | timestamptz null | A verified webhook asked for a sync, or a check (`/item/get`, then a sync), which the runner claims at once (#84) |
| new_accounts_available | bool | A sync saw an account the bank offers that isn't tracked and isn't in known_account_ids: its owner is asked to choose (bank-sync D19) |
| known_account_ids | text[] | The provider's ids of every account its owner chose about, tracked or not; set by confirming |
| account_errors | jsonb | Accounts the provider couldn't update on the last sync (SimpleFIN's `errlist`): provider account id → `{code, since}`; cleared once they update (aggregation §7) |
| disconnect_requested | bool | Disconnected, and the worker still has to end it at the provider and delete its secret (D14) |
| sync_cursor | text null | Plaid `/transactions/sync` cursor |
| replaces_connection_id | uuid null | The connection this one moves to other Plaid keys (#83, D15): confirming it takes over that one's accounts and ends it. Same household (composite foreign key) |

**`connection_secrets`**: `connection_id` PK, `household_id` (composite FK to `connections`, cascading), `secret_enc`: the access token or access URL, encrypted with the household key, with associated data binding it to `connection_secrets.secret_enc` and the connection id. Kept apart from `connections` so that RLS can let only the connection's owner and the worker read it: other members, household owners included, can't read even the ciphertext. Never returned, logged, or in activity metadata.

`accounts.sync_from` (date) is the first day sync asks for (D6). `accounts.connection_id` has a foreign key to `connections` by `(household_id, connection_id)` (migration `0093`, #409), so an account's connection is in its own household; deleting a connection sets only `connection_id` to null.

**`sync_holds`** (#80, migrations `0049`, `0050`): synced transactions held as possible duplicates (bank connections walkthrough D7). One looks like a transaction already in its account without matching it exactly: the same amount and currency within 3 days, in one that isn't the provider's, where the exact one-to-one match didn't apply. It waits here, outside the ledger, so totals don't count it twice. Columns: `household_id`, `connection_id` and `account_id` (composite FKs, cascading), `provider_transaction_id` (UNIQUE with `account_id`), `provider_pending_id`, and the bank's transaction as sync would insert it (`amount_minor`, `currency`, `posted_date`, `authorized_date`, `original_description`, `display_name`, `foreign_amount_minor`, `foreign_currency`), plus `candidate_ids uuid[]` (the closest few when it was held; checked again when shown and decided). Later syncs keep it as the bank last said it and drop it when the bank removes it. Only the account's owners see or change it (TXN-13): "different" adds the transaction and rebuilds the account's balances, which only owners may do.

**Who sees and changes them (RLS, migration `0037`).**
- A connection is visible to its owner, and to anyone who sees at least one of its accounts through `fiscus_account_access()` (ACC-02), except in `setup`, when only its owner sees it. Only its owner, or the worker in system context, inserts, changes, or deletes it.
- `connection_secrets`: the connection's owner and the worker only, for reads and writes.
- **Disconnecting** (D14, ACC-03) goes through `fiscus_disconnect_connection(id)` (steward): its owner may, or a household owner once its owner has left. It sets `disconnected` and `disconnect_requested`, and clears `connection_id` on its accounts, including ones the caller doesn't own, which keep their history and `provider_account_id` for relinking. The worker then calls the provider's `remove` and deletes the secret.
- **Scheduling** is in Postgres: the worker claims due connections with `fiscus_claim_due_connections(limit, lease)` (§4.3c).
- **Webhooks** (#84) come with no session, so the api has no household context for them: it finds the Item with `fiscus_find_plaid_item(item_id)` (ids only), reads a household-key Item's set with `fiscus_plaid_webhook_key_set(item_id)` (the secret still encrypted), and queues work with `fiscus_queue_plaid_webhook(connection, action, url)`, which sets only `sync_requested_at`, `check_requested_at` or `webhook_enabled`. The worker lists Items to move with `fiscus_plaid_webhook_moves(url, limit)` and brings relaxed connections back with `fiscus_unrelax_connections(interval)` (both the worker's only).

**`plaid_webhook_stats`** (#84): instance-level counts of what reached the webhook receiver, by `hour`, `credential_set_id` (null = the server's keys, or no Item found) and `outcome` (`verified`, `unknown_item`, or a refusal's reason: `missing`, `malformed`, `algorithm`, `stale`, `body_hash`, `unknown_key`, `signature`), with `count` and `last_at`. Never a body or an item id. Written only through `fiscus_record_plaid_webhook(set, outcome)`; the app may only read it. Buckets older than 8 days go. Webhook health (polling relaxes while it's good) and the admin's health panel (#85) read it.

### 3.3 Accounts and ownership

**`accounts`**

| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| household_id | uuid FK | |
| connection_id | uuid FK null | Null = manual or import-only. Cleared on disconnecting (D14) |
| provider_account_id | text null | UNIQUE `(connection_id, provider_account_id)`. Kept on disconnecting, for relinking |
| sync_from | date null | The first day sync asks the provider for (D6) |
| name, official_name | text | |
| type | enum `depository`/`credit`/`loan`/`investment`/`property`/`vehicle`/`crypto`/`other` | |
| subtype | text | Provider-specific (checking, 401k, …) |
| currency | char(3) | |
| mask_last4 | char(4) null | Plaintext; shown in UI |
| account_number_enc | bytea null | Full number if ever provided. Never returned by the AI tools |
| visibility | enum `full`/`view_only`/`balance_only`/`private` | ADR 0006 §4. `private` on a joint account in a two-member household is rejected by the API (F2) |
| balance_mode | enum `transactions`/`value` | Bank-style accounts follow transactions; assets (house, car) are valued by hand ([accounts and visibility §5](accounts-and-visibility.md#5-balances)) |
| include_in_net_worth | bool | |
| is_business | bool default false | Default business flag for the account's transactions |
| sort_order | int | The household's default order. Each member's own order is in `account_placements` (#48) |
| reviewer_member_id | uuid null → household_members | Who reviews its transactions (#45); null = everyone who can categorize them. Not a viewer, and an owner unless it's shared in full (trigger, migration 0083); cleared when that stops being true or they leave |
| notes_enc | bytea null | |
| address_enc | bytea null | A home's address (#152), owners only: what the server's home value provider is asked about, and nothing else |
| value_trend_bps | int null | How a value set by hand moves between updates, a year: +300 appreciates 3%, -1500 depreciates 15% (a new car's default). Carried forward daily as `computed` snapshots (#152, I13) |
| estimate_minor, estimate_low_minor, estimate_high_minor | bigint null | The home value provider's last estimate and range: a suggestion, never applied on its own (I15) |
| estimate_provider, estimate_at, estimate_status, estimate_due_at | text, timestamptz, text, timestamptz null | Who estimated it and when; `ok` or `not_found`; when the worker asks next (about monthly; a day later when the provider is down) |
| closed_at | timestamptz null | |
| version | int | |

**`account_groups`** and **`account_placements`**: how a member arranges their accounts list (#48). Private to that member under RLS, like `member_preferences`, so an arrangement never changes anyone's access.
- `account_groups`: `id`, `household_id`, `member_id`, `name` (1–60 characters), `sort_order`.
- `account_placements`: `(member_id, account_id)` PK, `household_id`, `group_id` null, `sort_order`. With no group, the account stays in its type's section, in the member's order. Deleting a group clears only `group_id` (`ON DELETE SET NULL (group_id)`), so its accounts go back to their sections.
- A placement is kept while the account is hidden from its member, so the account comes back where they put it.
- The accounts list orders by the member's groups, then their placements, then `accounts.sort_order`, then name.

**`account_owners`**: `(account_id, member_id)` PK, `household_id`, `share_bps`. Deferred triggers enforce **≥1 owner** and **Σ share_bps = 10 000** per account at commit. Owners must be active, non-viewer members, and a member who owns accounts can't become a viewer or leave until they're handed over.

**Access** (who sees which account, at what level) is computed per statement by the read-only
function `fiscus_account_access()`, not stored. It replaced the planned trigger-maintained
`member_account_access` table ([accounts and visibility §3](accounts-and-visibility.md#3-enforcing-visibility-in-the-database)).
Levels, lowest first: `balance_only` < `view_only` < `full` < `owner`. Private accounts a member
doesn't own are absent.

Children of `accounts` (`account_owners`, `balance_snapshots`) use **composite foreign keys**
`(household_id, account_id)`, and owners reference `(household_id, member_id)`, so no row can
point across households.

**`account_owner_periods`** (#447, migrations `0055`, `0056`): who owned an account before its current owners. `(account_id, valid_until, member_id)` PK, `household_id`, `share_bps`, `valid_from` date null (null: from the account's beginning), `valid_until` date (the first day the next owners count from). A transaction with no attribution of its own is for whoever owned its account on its effective date: `fiscus_owners_on(account, date)` returns the period covering the date, else today's `account_owners`. Changing owners "from today" (the default except in Combined households) closes the current owners into a period ending today; "including its history" deletes the account's periods. Visible with the account, written by whoever may change its owners, like `account_owners`. Who can **see** an account still follows today's owners alone; only spending views (attribution, "Paid by", "Transfer to") read the history.

**`balance_snapshots`**: `(account_id, as_of)` PK, `household_id`, `balance_minor`, `available_minor` null, `credit_limit_minor` null, `source` enum `provider`/`computed`/`manual`/`holdings`. One row per account per day (end of day). Net-worth history and range charts read only this table (ADR 0011).

Which source a day has (#86, `@fiscus/ledger`):
- **`provider`**: what the bank reported, written by each sync (`writeProviderBalances`), with the available balance and credit limit. Dated by the provider's balance date in the household's time zone, never after today there; a later sync that day replaces it, as it does an entered or computed balance for that day.
- **`manual`**: entered by hand or imported (Monarch balances). Anchors: never overwritten by a computed balance.
- **`computed`**: rebuilt from transactions and anchors for accounts in `transactions` mode ([transactions §2](transactions.md)). For a bank-connected account, only **before its first `provider` snapshot**, from its own (imported or manual) transactions and entered balances, so linking an account keeps the history it had (D5); synced transactions never compute a balance. From the first provider snapshot on, the bank's balances win and carry forward between syncs. Once disconnected (D14), its balance follows its transactions again from the last provider snapshot.
- **`holdings`**: an investment account with no bank connection, valued from its trades' holdings at each day's price, from its first trade on (#142, investments walkthrough I16). Entered balances before the first trade stay; a balance can't be entered or imported on or after it, and `computed` ones aren't written from then on (#581–#583). They aren't anchors for computed days before it. Closed accounts are valued through the day they closed. Linking it to a bank turns these rows into `manual` ones, and an account with any `provider` balance isn't valued from holdings, also once disconnected (#587). The api's `holdingsValuedFrom` on an account is that first day.

An account's current balance (`balance` in the api) is its latest snapshot; for a connected account, its latest `provider` snapshot, so a broken connection shows the date the bank last reported (D12).

**`account_liabilities`** (#86, migrations `0038`, `0039`): a card's or loan's details from the provider (Plaid's `/liabilities/get`; SimpleFIN has none). `account_id` PK, `household_id` (composite FK to `accounts`, cascading), `apr_bps` int null, `minimum_payment_minor` bigint null (positive), `next_due_date` date null, `last_statement_balance_minor` bigint null (Fiscus's sign: owed is negative), `last_statement_date` date null, `updated_at`. Written by each sync for tracked `credit` and `loan` accounts (`writeProviderLiabilities`), replacing the last sync's. Visible at `owner` and `full` access only (RLS through `fiscus_account_access()`); written by owners or the worker. The api returns it as `liabilities` on the account itself, and leaves the field out below `full` access. Bills & recurring shows a card's statement as due on `next_due_date` (#122; bills walkthrough D9), marked from the bank and counted in its own total, not in bills: paid once payments into the card after `last_statement_date` reach the statement balance, minimum paid or partly paid with less (`cardStatements` in `@fiscus/ledger`; `cardStatementsDue` for notifications). Cards with no row (SimpleFIN, manual) show none.

### 3.4 Currency

**`currencies`**: global reference data: `code char(3)` PK, `exponent smallint`, `symbol`, `name`.

**`fx_rates`**: global, no RLS: `(rate_date, base, quote)` PK, `rate numeric(28,12)`, `source`. Filled daily by a worker job from a pluggable `FxRateProvider` (ADR 0004 pattern; e.g. ECB reference rates, which are free).

**Strategy: store original, convert when reading.**
- Every amount is stored only in its own currency (account currency, plus the optional `foreign_*` original).
- Reports, budgets, and net worth convert to the household `base_currency` at query time by joining `fx_rates` on the row's date (balances use the snapshot date, transactions the effective date). Missing dates fall back to the most recent prior rate.
- Changing `households.base_currency` is instant, with no rewrite.
- There is **no** stored base-currency column. If profiling ever shows conversion as a bottleneck, a per-household materialized rollup can be added without changing the source of truth.
- The API returns both the native amount and the converted amount (with the rate date used), so the UI can show "€42.00 (≈ $45.80)".

### 3.5 Transactions

**`transactions`**

| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| household_id | uuid FK | |
| account_id | uuid FK | Who **paid** (ADR 0006 §3) |
| parent_id | uuid FK null | Set on split children |
| has_splits | bool | True on a split parent. **Aggregates only count rows with `has_splits = false`** |
| amount_minor | bigint | Signed (see §1) |
| currency | char(3) | |
| posted_date | date null | Null while pending. As the bank or file reports it; sync may update it |
| authorized_date | date | As reported; sync may update it |
| date_override | date null | **The date a member set** ("move to another day"). Null = use the reported date. Sync and imports never write it (#281) |
| pending | bool | |
| original_description | text | Raw from provider/import. Untrusted (prompt-injection surface, ADR 0009) |
| display_name | text | After merchant cleanup and rename rules |
| merchant_id | uuid FK null | Planned |
| merchant_logo_id | uuid FK null | The merchant's logo from the provider (#423), in `merchant_logos`; set by sync, never by a person; set null if the logo row goes |
| category_id | uuid FK null | Null = uncategorized |
| review_status | enum `needs_review`/`reviewed` | |
| reviewer_member_id | uuid FK null | Assigned reviewer |
| excluded | bool | Hidden from reports and budgets |
| transfer_group_id | uuid null | Links both legs of a transfer |
| is_settlement | bool | Marks settle-up transfers (M3 forward reference) |
| is_business | bool null | Null = inherit from the account. Explicit true/false overrides it. Business reports filter on the effective value |
| foreign_amount_minor | bigint null | Original amount when the provider converted a foreign purchase (e.g. €42.00 on a USD card) |
| foreign_currency | char(3) null | |
| source | enum `provider`/`import`/`manual` | |
| provider_transaction_id | text null | |
| provider_pending_id | text null | On a posted transaction that was pending: the pending one's provider id (§5) |
| provider_removed_at | timestamptz null | Set with `deleted_at` when the bank removed it (sync), so a removed pending row can still become its posted one; a row a person deleted never comes back (§5) |
| import_batch_id | uuid FK null | |
| dedupe_key | text null | For imports (§5) |
| deleted_at | timestamptz null | Tombstone (§6) |
| version | int | |

The effective date for ranges, budgets, and reports is `date_override` if set, else `posted_date` or `authorized_date` per `households.date_basis` (a pending row falls back to `authorized_date`). It's materialized as a generated column `effective_date` so it can be indexed.

**Changing a transaction's date** (#281) sets `date_override` and never touches the reported dates:
- **Sync can't undo it.** Providers keep updating `posted_date`/`authorized_date`; the override wins.
- **The UI says so:** the date shows as edited with the bank's date beside it ("Bank date: Sep 30"), and **Reset to bank date** clears the override.
- **Manual transactions** use the same column, so every source behaves alike.
- It's an ordinary user edit: recorded in activity history with before/after values, covered by `field_versions` (first save wins), and carried from pending to posted (§5).
- Budgets and reports are computed at read time, so moving a transaction across a month boundary moves it between months immediately. What happens when it moves into an **already-settled** settle-up period is decided in M3; the proposal is that closed statements stay fixed and the change shows as an adjustment in the next one.

**`transaction_notes`**: two kinds of note (decided in #2 review).

| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| household_id | uuid FK | |
| transaction_id | uuid FK | |
| author_member_id | uuid FK null | **Null = the shared note.** Otherwise a private note owned by that member |
| body_enc | bytea | |
| updated_by_member_id | uuid FK | Shown on shared notes ("edited by Alex") |

- **Shared note:** one per transaction (partial UNIQUE `(transaction_id) WHERE author_member_id IS NULL`). Visible to **everyone who can see the transaction**, including via attribution (F1).
- **Private note:** one per member per transaction (partial UNIQUE `(transaction_id, author_member_id) WHERE author_member_id IS NOT NULL`). Visible only to its author.
- The AI assistant, acting as a member, sees the shared note and that member's private notes.
- Account notes (`accounts.notes_enc`) stay single and shared, following the account's visibility.

**`transaction_attributions`**: `(transaction_id, member_id)` PK, `share_bps`. **No rows = inherit** from `account_owners`. Split children carry their own rows. Σ = 10 000 is enforced like `account_owners`.

**`merchants`** (planned): `household_id`, `name`, `normalized_key` (UNIQUE per household). Logos aren't kept here: they're global, in `merchant_logos`.

**`category_groups`**: `household_id`, `name`, `kind` enum `income`/`fixed`/`flexible`/`non_monthly`/`savings`/`transfer`, `sort_order`.

**`categories`**: `household_id`, `group_id`, `name`, `icon` null (one emoji, shown before the name as Monarch does, #423; the defaults come with one, from `fiscus_default_category_icon(name)`, which also knows Monarch's category names, migration `0094`), `system_key` text null (`uncategorized`, `transfer`, `settlement`; these can't be deleted), `one_sided` bool (a transfer category whose transactions never have another side, like a brokerage's Buy and Sell: detection and the transfer review leave it alone, [transfers §2](transfers.md)), `archived_at`, `sort_order`.

**`tags`** (`household_id`, `name`, `color`) + **`transaction_tags`** (`transaction_id`, `tag_id`) PK.

**`rules`**

| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| household_id | uuid FK | |
| member_id | uuid FK null | Null = the household's. Otherwise that member's own (#58): only they see it, and it runs only on accounts they own, after the household's rules ([imports §3](imports.md)). Composite FK to `household_members` (cascade); deleted when they leave (RULE-07, a trigger, since leaving sets `left_at`) |
| name | text | |
| position | int | Lower runs first, within the household's rules or within one member's |
| conditions | jsonb | Validated by a zod schema in `packages/shared` (merchant/description/amount/account/category matchers) |
| actions | jsonb | Rename, recategorize, tag, set attribution, mark reviewed, exclude, split, … |
| enabled | bool | |
| author_member_id | uuid | Whose access it acts with (RULE-05): its creator, or whoever last edited it. A member's own rule is always theirs (`member_id = author_member_id`) |
| version | int | |

**`import_profiles`** (`household_id`, `name`, `format`, `mapping jsonb`) and **`import_batches`** (`household_id`, `account_id`, `member_id`, `format` enum `csv`/`ofx`/`qfx`/`monarch`, `filename`, `row_count`, `profile_id`, `reverted_at`). Reverting a batch soft-deletes its transactions.

### 3.6 Budgets

Budgets (#98, migrations `0053`, `0054`; [budgeting walkthrough](walkthroughs/budgeting.md) §1). Months are stored as `date`s on the first of the month, which a check enforces. What a month shows (spent, left, rollover, ready to assign) is computed from these tables and the transactions when it's read, never stored (walkthrough D13). The engine and the strategy interface are in `@fiscus/domain` (`budget.ts`).

**`budgets`**: `household_id`, `member_id` null (null for the household's budget, Ours; otherwise the member whose own it is, Mine), `starts_month`, plus `version`/`field_versions`. UNIQUE NULLS NOT DISTINCT `(household_id, member_id)`: one Ours per household, one Mine per member. A member's own is visible only to them and the worker (BUD-02), and is deleted when they leave (BUD-05, a trigger, since leaving sets `left_at`).

**`budget_strategies`**: `(budget_id, from_month)` PK, `household_id`, `strategy` enum `category`/`zero_based`/`percentage`/`flex`, `settings jsonb` (the strategy's own, read by its `settings()`). A month runs under the last row starting on or before it, so switching adds a row and earlier months keep their strategy (D14).

**`budget_amounts`**: `(budget_id, month, category_id)` PK, `household_id`, `amount_minor` (≥ 0, household currency), `version`, `updated_at`. One amount per category per month, whatever the strategy: a limit, an assignment, a fixed cost. A month with no rows repeats the last month that has some (`amountsFor`); changing an amount in such a month copies that month's amounts first. A change applies to all future months by default: later months with their own rows take the new amount too. "This month only" (`applyTo: month`) instead gives the next month its own rows, copied from before the change, so it keeps what it showed.

**`budget_categories`**: `(budget_id, category_id)` PK, `household_id`, `rollover` bool, `bucket` text null (50/30/20, D10), `yearly_minor` null (non-monthly, D12), `excluded` bool ("Don't budget": left out of the budget's rows, totals, and spending without a limit; still in reports). How the budget treats a category in every month.

**`budget_moves`** (#100, migrations `0085`, `0086`, `0095`; D9): **Move money** and **Cover** in zero-based months. `household_id`, `budget_id`, `month`, one source (`from_category_id` or `from_goal_id`) and one destination (`to_category_id` or `to_goal_id`), never the same line, and `amount_minor` (> 0). A goal side moves its line's to-move money, never its claims; a goal you can't see can't be named (restrictive policy `budget_moves_goal`). Each move is kept; a line's moves add up to its net for the month.

**`budget_templates`** (#105, migrations `0107`, `0108`; D29): amounts saved from a month under a name, to fill a month with later. `id`, `household_id`, `budget_id`, `name` (1–60, unique per budget ignoring case), `amounts jsonb` (category id to amount, zeros left out), `flexible_minor` null (flex's flexible number, when saved from a flex month). Visible exactly when its budget is. Amounts are keyed by category id without a foreign key, so a category deleted since is skipped when the template is used. Merging a category (`fiscus_reassign_category`) adds its template amounts into the other's, as it does `budget_amounts`.

All three tables under `budgets` have composite FKs to it and to `categories`, cascading, and are visible exactly when their budget is.

**`allowances`** (#114, migrations `0105`, `0106`; budgeting walkthrough D15, ADR 0006 §7.4): fun money, a line in the household's budget that funds one member's own. `household_id`, `member_id` (cascade with the member), `month` (the first of a month), `category_id` (cascade; a merged category's allowances follow it), `amount_minor` (≥ 0, household currency; 0 stops it), `updated_at`; primary key `(household_id, member_id, month)`. A month without a row has the last one before it, as budget amounts do, so a change from a month never rewrites the months before, and none runs after the month its member left in. It isn't tied to a budget row: the household's budget reads every member's, and a member's own budget reads theirs (`budgetAllowances` in `@fiscus/ledger`). In both, its category's amount is the allowance. The household's budget counts it as spent in full each month; the member's own counts it as money in, and their spending in the category against it. How it was spent is never stored or shown outside their own budget. Visible to everyone in the household (BUD-07); owners and members set it (BUD-08, the api checks).

### 3.7 Shared costs

**`split_policies`** (#109, migrations `0058`, `0059`; ADR 0006 §7, [budgeting walkthrough](walkthroughs/budgeting.md) §9): how a shared expense is split. `household_id`, `category_id` null (null: the household's default), `effective_from` (the first of a month, which a check enforces), `method` enum `equal`/`income_proportional`/`fixed_percent`/`fixed_amount` (null only for a category going back to the default), `params jsonb` (the method's own: `shares` or `amounts`, schemas in `@fiscus/shared`), `created_by_member_id`, `created_at`. UNIQUE NULLS NOT DISTINCT `(household_id, category_id, effective_from)`. What applies in a month is the category's latest row starting on or before it, else the default's, else an equal split (`splitRuleFor` in `@fiscus/domain`). A change starts from this month or later and never reaches back; one in the same month replaces it. A split by income (`income_proportional`, no params) counts for an expense only when everyone it's for had agreed by its date (`income_split_consents`); until then it's as if it weren't there, so a category's goes to the default and the default's to an equal split. A category's rule can also carry `prorate: true` in `params` (#261, D33, no migration): people it's for who joined or left the household that calendar month pay for their days in it, from `household_members.joined_at` and `left_at` as dates in the household's time zone (a join in the month the household was created counts from the start) (`prorationFor` in `@fiscus/domain`). The default can't. Readable by everyone in the household; owners and members change it (SHR-01/02).

**`income_split_consents`** (#110, migrations `0099`, `0100`; ADR 0006 F4, budgeting walkthrough D19): each member's agreement to a split by income, from a day on. `household_id`, `member_id`, `effective_from` (any day: consent counts from the day it's given), `basis` enum `declared`/`actual` (null: withdrawn from that day), `declared_monthly_minor` (set exactly when `declared`, ≥ 0, in the household's currency), `created_at`. UNIQUE `(household_id, member_id, effective_from)`: a change the same day replaces that day's. What holds on a day is the member's latest row on or before it, so nothing earlier moves. `actual` is the income attributed to them (its attribution, else the account's owners on its date) over the 3 months before the expense's month, a month on average. Row-level security shows a member their own rows only; not owners, not system jobs. Everyone else learns only what two read-only definer functions give: `fiscus_income_split_status(day)` (whether each current member who isn't a viewer has agreed) and `fiscus_income_split_shares(days[])` (each day's split between those who had agreed, in basis points). Neither returns an income or which basis someone chose. The figure isn't encrypted: as ADR 0006 §4 says, privacy between members is enforced by permissions. Agreeing and withdrawing are in the household's activity without any figure; a changed figure is recorded for its owner only (SHR-05/06). Asking someone to agree is a consent request (`consent_requests`, #265), answered by agreeing here.

**`recurring_series`** (#118, migrations `0067`, `0068`; [bills walkthrough](walkthroughs/bills.md) §1–§3): a payment that comes at a steady pace. `household_id`, `account_id` (cascade with the account), `name`, `kind` enum `bill`/`subscription`/`income`/`transfer`, `match jsonb` (money in or out, and optionally a name condition and an amount range: `recurringMatchSchema` in `@fiscus/shared`), `schedule jsonb` (weeks, months with one or two days, or days, with an anchor date and a weekend rule: `recurringScheduleSchema`), `window_days` (0–15, default 3), `ended_on` null, `created_by_member_id`, versioning, timestamps. Its payments aren't stored: they're the account's transactions that match it, nearest each date it was due within its window, worked out when it's read (`payOccurrences`); what it expects next is an estimate from the last three. Visible to whoever sees the account's transactions (owner, full, view_only); made and changed with owner or full access, by owners and members (REC-01–03). `responsible_member_id` null (#121, migrations `0076`, `0077`; D13): who looks after a bill and gets its reminders, a current member who sees the account (a trigger checks, whoever sets it). Set when the series is made: whoever was chosen, else the account's only owner, else whoever confirmed it; null for income, which is "for" whoever its latest payment is attributed to. Null, or someone who no longer sees the account, falls back to those defaults when read (`whoLooksAfter` in `@fiscus/shared`; `reminderRecipients` in `@fiscus/ledger` for notifications). Anyone who sees the series can hand it over (`fiscus_hand_over_series()`, REC-04); when a member leaves or is removed, `fiscus_pass_member_series()` passes their bills to the account's other owner, else the household's first owner who sees it.

**`recurring_marks`** (#120, migrations `0069`, `0070`; bills walkthrough D12): what someone said about one date a series was due. `household_id`, `series_id` (cascade with the series), `due` date, `mark` enum `paid`/`skipped`, `transaction_id` null (the payment that paid it, cascade with it; null with `paid` means paid another way), `created_by_member_id`, `created_at`. Primary key `(series_id, due)`; a transaction pays one date of a series at most. Without a mark, a date's payment is worked out from the transactions: the nearest within its window, else a later one before the next date's window (paid late). Late is two days after its date with nothing paying it. Visible with its series; made and removed with owner or full access to its account.

**`settlements`** (#112, migrations `0060`, `0061`; walkthrough §10, D20): money one member paid another to square up. `household_id`, `from_member_id`, `to_member_id` (different; composite FKs to members), `amount_minor` (> 0), `date`, `kind` (`transfer`, `paid` another way, or `adjustment`), `transaction_id` null (the transfer that paid it, required exactly when `kind` is `transfer`, UNIQUE; set null if the transaction is purged), `note` (≤ 500), `created_by_member_id`, `created_at`. Each lowers what `from` owes `to` (`settlementEffect`). Recording a transfer marks it `is_settlement` and moves it to the Settlement category; removing the settle-up puts it back as a transfer. Visible to, and recorded or removed by, only the two members it's between (SHR-04).

**`funding_targets`** (#113, migrations `0103`, `0104`; ADR 0006 §7.3, [budgeting walkthrough](walkthroughs/budgeting.md) D2): what a member has agreed to move into a joint account each period. `household_id`, `account_id` (cascade with the account), `member_id` (an owner of the account, which the api checks), `method` enum `fixed`/`percent_of_income`, `amount_minor` (> 0, for `fixed`) or `percent_bps` (1–10000, for `percent_of_income`; a check keeps exactly one), `cadence` enum `weekly`/`every_two_weeks`/`monthly`, `starts_on` (the first of a month for `monthly`, which a check enforces), `created_by_member_id` (whoever last set it), timestamps. UNIQUE `(account_id, member_id)`. What they've moved isn't stored: it's the transfers into the account whose other side is an account they own alone (`memberContributions` in `@fiscus/ledger`, the same contributions the household's budget counts), worked out when read. Periods run from `starts_on`: weeks and fortnights from that day, months by the calendar. Behind is less than was due by the end of the last period that's over; ahead is more than is due by the end of this one; on track otherwise (`fundingProgress` in `@fiscus/domain`). Setting it again starts counting from the start of the current period. Visible to whoever sees the account's transactions (owner, full, view_only), and set, changed or removed only by its owners (SHR-07/08). A share of income isn't accepted yet: it would need that member's split-by-income consent (#110, SHR-05).

**`settle_up_simplify_consents`** (#262, migrations `0110`, `0111`; walkthrough §10, D31): who has agreed to settle with the fewest transfers. `household_id`, `member_id` (composite FK to members, cascade), `created_at`; the key is (`household_id`, `member_id`). Everyone in the household reads it; each member adds or removes only their own row (SHR-09). The plan itself is computed when read, never stored.

**`consent_requests`** (#265, migrations `0113`, `0114`; ADR 0012 §Departures item 5, budgeting walkthrough D34): one member asking another to agree. `household_id`, `kind` enum `income_split` (answered by agreeing, in `income_split_consents`) or `joint_account_transfer` (`0134`, #265, D41: taking a joint account along when moving out, answered by accepting), `account_id` (the transfer's joint account, null for other kinds; composite FK, cascade; an insert trigger, `fiscus_consent_request_starts`, checks both people own it), `requested_by_member_id`, `member_id` (who's asked, never the asker), `status` enum `pending`/`accepted`/`declined`/`withdrawn`/`expired`, `created_at`, `expires_at` (14 days on), `closed_at` (set exactly when it isn't pending). Composite FKs to members (cascade). A partial unique index keeps one pending request per (`household_id`, `kind`, `member_id`, account). Everyone in the household reads them; only you ask, as yourself. A trigger (`fiscus_consent_request_ends`) lets only the person asked accept or decline, only whoever asked withdraw, both only while it's open, and only the worker expire one, once its 14 days are over. One that has ended never changes, and nothing deletes one. The api shows a lapsed one as expired until the worker gets to it. The worker finds households to look at with `fiscus_consent_request_households(since)` (ids only, for `fiscus_worker`), expires what's due, recorded as the system, and writes the `consent_request` notifications (notifications §4.5). Each step is in the household's activity (SHR-10).

### 3.7a Goals

**`goals`** (#132, migrations `0087`, `0088`; [goals walkthrough](walkthroughs/goals.md), [goals and budgets](goals-and-budgets.md)): something to save up for. `household_id`, `member_id` null (null: the household's, Ours; else that member's own, which nobody else sees: G15), `kind` enum `save`/`pay_down`, `name` (1–80), `target_minor` (> 0), `target_date` null, `plan_minor` null (the monthly plan this month, G16: its history is `goal_plans`), `position` (priority, G19: lower first; positions are per viewer, so the list's order breaks ties by `created_at`), `icon` null (a lucide name from `GOAL_ICONS`) and `color` null (`#rrggbb`), `image` null (bytea, at most 200 KB, a JPEG, PNG or WebP checked by its first bytes) with `image_type` and `image_updated_at` (migration `0089`), `archived_at` null and `archived_progress_minor` null (archiving ends its claims and keeps what they were worth), `account_id` null (a pay-down goal's loan or card, G9, #134: set exactly when `kind` is `pay_down`; cascades with the account), `apr_bps` null (0–10000) and `minimum_minor` null (a rate and minimum entered on the goal, used before `account_liabilities`' own; migration `0091`), `due_day` null (1–31, pay-down goals only: the day of the month its minimum is due, for a debt the bank gives no due date for, which makes the minimum a bill from the goal, G23; migration `0118`), versioning, timestamps. A pay-down goal's `target_minor` is what was owed when it began, and its progress is that less what's owed now, read from the latest balance the viewer sees; it has no claims. A member's own goals are deleted when they leave (`fiscus_delete_member_goals()`, GOAL-07). Visible with the same rule as budgets; owners and members change the household's, you change yours (the api checks, GOAL-03/04).

**`goal_claims`**: part of an account's balance earmarked for a goal (G2). `household_id`, `goal_id`, `account_id` (both cascade), exactly one of `amount_minor` (> 0) or `percent_bps` (1–10000), timestamps; UNIQUE `(goal_id, account_id)`. Progress is the claims added up, worked out when read: never stored. Fixed amounts are filled first and percentages share what's left (G3); an account below its fixed claims is **short** by the difference, and nothing changes until its owners choose which goal gives way. Visible with its goal; set, changed and taken off only by the account's owners (a restrictive policy, GOAL-05). What a claim is worth needs a balance that someone else's private account hides, so `fiscus_goal_claim_values()` (definer) gives each visible claim's value, its account's shortfall, its name only to those who see the account, and its owners; `fiscus_account_claimed()` gives an account's owners every goal's claims on it, hidden goals' included, so nobody claims more than is free.

**`goal_plans`** (#132, migration `0092`; goals and budgets G4, G16): a goal's monthly plan from a month on, which is also its line in its budget (Ours for the household's goals, Mine for yours). `household_id`, `goal_id` (cascade), `month` (the first of a month), `amount_minor` (≥ 0), `updated_at`; primary key `(goal_id, month)`. A month without a row has the last one before it, as budget amounts do, so changing the plan from a month never rewrites the months before; `goals.plan_minor` follows this month's. Changed from the goal or from its budget line, whichever: both write here. Visible and changed with its goal. A line's **moved** figure isn't stored: it's what reached the goal's accounts in the month (transfers in, split by claims' worth when an account backs more than one goal, G13), or, for a pay-down goal, what was paid on its debt over the minimum (G9), worked out when the budget is read (`goalMoved` in `@fiscus/ledger`).

**`goal_claim_events`**: every change to a claim, with its reason (G17): `earmarked`, `changed`, `released`, `gave_way`, `ended`. `household_id`, `goal_id` (cascade), `account_id` (kept after the account goes), `member_id` null, the amount and percentage before and after, `at`. Added to, never changed. Progress over time, contributions and pace (#133, #135, #137) read it: `fiscus_goal_claim_history(goal, days)` (definer, migration `0119`) gives a savings goal's claims as each day ended, with what each was worth then (fixed claims first, percentages sharing what's left, from the latest balance on or before the day, G3), to whoever sees the goal and only for the days in their history window (#256). It gives only what `fiscus_goal_claim_values()` would have on that day: never a balance, another goal's claims, or an account's name (G7). Contributions (#133, migration `0117`, budgeting D36): `fiscus_goal_contributions(goal)` (definer) gives each member's per budget month, from a savings goal's claim history and the transfers into its accounts, split by ownership on the day (`fiscus_owners_on()`). It answers only what each member put in, never a balance or a transaction, and follows the caller's history window (0102) except for their own. `fiscus_budget_month_of(day, start_day)` is the budget month a day is in, as `budgetMonthOf()` works it out.

### 3.8 Notifications

Notifications (#125, #126, #130, migrations `0078`, `0079`; [bills walkthrough](walkthroughs/bills.md) §7, D15–D20; [notifications](notifications.md)). All four tables are one member's own: only they read or change theirs, household owners included, and the worker reads them in system context to deliver (HH-10). Each has a composite FK to `household_members`, cascading.

**`notification_channels`**: where a member's notifications go outside Fiscus. `household_id`, `member_id`, `kind` (`email`, `ntfy`, `gotify`, `webhook`; UNIQUE per member), `detail` (`full`, `summary`, `minimal`, D17), `settings jsonb` (what Settings shows: a server's address, a hint such as `topic rivera-alex-…`, whether a webhook is signed), `secret_enc` (the topic and token, the Gotify token, the webhook's address and signing secret, as JSON encrypted with the household key and bound to the row). Email needs no row until its detail changes: it goes to the member's sign-in address.

**`notification_preferences`**: `(member_id, kind)` PK, `household_id`, `channels text[]` null (the channels ticked; null for D18's defaults, with any push channel set up), `settings jsonb` (the rule's timing: days before, an amount, the recap's day and hour; schemas in `@fiscus/shared`). No row: D18's defaults.

**`notifications`**: the outbox, and the bell's list. `household_id`, `member_id` (the recipient), `kind`, `dedupe_key` (UNIQUE per member: once per occurrence and rule, D20), `title`, `body` (full detail), `summary` (summary detail: no amounts or names), `link` (an app path), `email jsonb` null (its own email at each detail level, in place of one made from the title and body: the weekly recap's, migration `0082`), `test_channel` (only for a channel's test), `in_app` (shown in the bell), `routed_at` (set when the worker has routed it to channels), `read_at`, `created_at`.

**`notification_deliveries`**: one notification through one channel. `household_id`, `notification_id` (cascade), `channel`, `status` (`pending`, `sent`, `failed`), `attempts`, `next_attempt_at`, `lease_until`, `last_error_code` (a code, never a message), `sent_at`. UNIQUE `(notification_id, channel)`. Written only by the worker; the recipient reads theirs (a test's result).

## 4. Row-level security

### 4.1 Database roles
| Role | RLS | Used by |
|---|---|---|
| `fiscus_owner` | Bypass (owns the tables) | Migrations only |
| `fiscus_app` | **Enforced** | The API, for all its work. `app.system` is ignored for it (#376) |
| `fiscus_worker` | **Enforced** | The worker. A member of `fiscus_app`, so the same privileges, but the only login that system context works for |
| `fiscus_maintenance` | `BYPASSRLS` | A short allow-list of jobs: crypto-shred, KEK re-wrap, backups, moving out. Every use is audit-logged. The worker's login may `SET ROLE` to it (granted `WITH INHERIT FALSE, SET TRUE`, migration `0122`), only through `startMaintenance()`, for moving out (#253); the api's may not, and an architecture test keeps its code from trying |
| `fiscus_definer` | `BYPASSRLS`, NOLOGIN, **read-only** | Owns the SECURITY DEFINER functions that read (`fiscus_context_valid`, `fiscus_find_invite`, `fiscus_household_chain`, …), so a bug in one can never write data |
| `fiscus_steward` | `BYPASSRLS`, NOLOGIN, column-level writes | Owns the few definer functions that write (`fiscus_create_household`, `fiscus_join_household`, `fiscus_reassign_category`), each checking the context it's called in (§4.3c) |

### 4.2 Session context
Every transaction opened by `fiscus_app` or `fiscus_worker` sets:
```sql
SET LOCAL app.household_id = '<uuid>';
SET LOCAL app.member_id    = '<uuid>';   -- or '' for system context
SET LOCAL app.system       = 'off';      -- 'on' only in worker jobs acting for the whole household;
                                         -- honored only for a session logged in as fiscus_worker
```
`SET LOCAL` scopes to the transaction, which keeps it safe with connection pooling. If the
settings are missing, policies evaluate to false and the query returns **nothing**. It fails closed.

### 4.3 Policies
1. **Household isolation** (every household-scoped table):
   `USING (household_id = current_setting('app.household_id', true)::uuid)`.
2. **Account visibility** (`accounts`, `account_owners`, `balance_snapshots`; `account_liabilities` at `owner` and `full` only; `sync_holds` at `owner` only; `connections` as in §3.2):
   ```sql
   account_id IN (SELECT account_id FROM fiscus_account_access())
   ```
   `balance_only` passes this check, because balances are visible at that level. Writes require `level = 'owner'`.
3. **Transaction visibility** (`transactions`, `transaction_attributions`, `transaction_tags`):
   ```sql
   t.account_id IN (SELECT account_id FROM fiscus_account_access()
                    WHERE level IN ('owner','full','view_only'))
   OR EXISTS (SELECT 1 FROM transaction_attributions ta          -- F1: attribution shares it
              WHERE ta.transaction_id = t.id AND ta.member_id = :me)
   ```
   A transaction visible only through attribution has an `account_id` that the caller can't
   resolve, because the `accounts` row is filtered. The API **must not serialize `account_id` in that case**
   and shows the paying member instead (F1). The permissions matrix (#3) specifies this.
4. **Notes** (`transaction_notes`): shared note → visible if the transaction is visible (policy 3). Private note → `author_member_id = :me` only.
5. **Rules**: household-wide rules are visible to all members. Member-scoped rules are visible only to their member, and to system context (bank sync); a restrictive policy (migration 0039) adds this to the household one.
6. **Writes** use the same predicates in `WITH CHECK`. Write *authorization*, such as who may edit
   attribution (F6), is enforced in the domain layer and specified in #3. RLS guarantees only that
   you can't touch what you can't see.

### 4.3a As built (#19)
- Context accessors `fiscus_household()`, `fiscus_member()`, `fiscus_user()` read the settings (empty → NULL, so a missing context matches nothing).
- **`fiscus_context_valid()`** (SECURITY DEFINER, owned by **`fiscus_definer`**, a BYPASSRLS role that can only **read** `households`, `household_members`, and `invites`) checks that the context's member is an **active member of the context's household belonging to the context's user**, or that it's a system job. Every household policy requires it, evaluated once per statement as `(SELECT fiscus_context_valid())`. An application bug that sets the wrong household therefore still sees nothing.
- `households` and `household_members` also allow a **user branch** (`user_id = fiscus_user()`), so a user can list their own memberships across households without a household context.
- **`fiscus_find_invite(token_hash)`** (SECURITY DEFINER) is the single sanctioned cross-household read: at most one live invite for a token.
- `audit_events`: instance-level rows (no household) plus the context household's rows.
- `runMaintenanceJob()` is the only way to use `fiscus_maintenance`. It accepts only allow-listed jobs and records each run in the audit log first.
- A test lists every table with a `household_id` column and fails if any lacks ENABLE + FORCE RLS and a policy.

### 4.3c System context is the worker's (#271, #376)
RLS guards against application bugs that set the wrong context. Against SQL that reaches the
database some other way (an injection bug), it holds only if that SQL can't claim to be a system
job. So `fiscus_is_system()` is true only when `app.system = 'on'` **and** the session logged in as
`fiscus_worker` (`session_user`, which neither `SET ROLE` nor SECURITY DEFINER changes), and the
API never sets it (an architecture test checks). What the API used it for is a definer function
each, which checks its context (below).

This came in two steps (expand, then contract: [upgrades](upgrades.md) §1.3). 0.3.0 (#271, migration
`0028`) added the worker's login and the definer functions, and moved the API onto them; the next
release (#376, `0029`) stopped honoring system context for anyone else, once no supported API
relied on it. Rolling back past 0.3.0 after that means restoring the pre-upgrade backup.


| Function | Owner | For | Checks |
|---|---|---|---|
| `fiscus_create_household(...)` | steward | Creating a household and its owner | A new household id and a user in context; an existing id fails on the key |
| `fiscus_join_household(token_hash, colors)` | steward | Accepting an invite | The token, live, for the context's household, and the user's email is the invited one |
| `fiscus_category_in_use(category)`, `fiscus_reassign_category(from, to)` | definer, steward | Deleting a category whose transactions, rules or budget amounts the caller can't all see: in use by any of them, and merging all of them into the replacement | A valid member context; to move, an owner or member, between the household's own categories |
| `fiscus_household_chain()` | definer | Verifying the activity history (ADR 0013) | A valid member context; the API reports only intact or not |
| `fiscus_household_chain_leaves(after, until, limit)` | definer | History proofs (ADR 0013, #264): `(seq, entry_hash, leaf, hash_version)` only, hidden events included | A valid member context; the API returns only leaves and the head (accounts-and-visibility §6) |
| `fiscus_household_key(household, version)` | definer | FieldCrypto's key reads | None: keys are wrapped with the master key, which is never in the database |
| `fiscus_set_instance_setting(key, value)` | steward | An instance admin changing an instance setting (#400); returns the old value for the audit entry | The context's user is an enabled instance admin, outside any household, and the session isn't the worker's |
| `fiscus_admin_bank_stats()` | definer | Server → Bank connections (#400): connections across the instance as counts only (by provider and whose Plaid keys, by status, and the last 24 hours' syncs), never naming a household, institution or connection (D16) | The context's user is an enabled instance admin, outside any household, and the session isn't the worker's |
| `fiscus_admin_plaid_webhook_counts(url)` | definer | Server → Bank connections' webhook health (#85): live Plaid connections, and those without a webhook on `url` (or not yet acknowledged), as two counts (D16) | As `fiscus_admin_bank_stats()` |
| `fiscus_claim_due_connections(limit, lease)` | steward | The worker's sync queue (#78): due connections (`ok`, `error` backing off through `next_sync_at`, and disconnected ones still to end at the provider; never `setup` or `login_required`) in active households, `FOR UPDATE SKIP LOCKED`, leased; `(connection_id, household_id)` only | The session logged in as `fiscus_worker`; anyone else gets nothing |
| `fiscus_can_move_out(household, member)`, `fiscus_open_member_move(member)` | definer | Moving out (#253): may this membership move out, and is it already | The membership is the context user's, current, in an active household other than the context's |
| `fiscus_frozen_before(household)`, `fiscus_household_adults(household)`, `fiscus_is_shared_transaction(transaction)`, `fiscus_transaction_day(transaction)`, `fiscus_account_owner_count(account)` | definer | Departure protection (#258): the frozen day, who must agree, and what's shared, for its triggers | The household's own triggers and api |
| `fiscus_can_remove_member(household, member, by)`, `fiscus_member_leaving(member)` | definer | Removing a member (#266): is `by` a current owner there (not them); is a member of the context's household on their way out (yes or no, never where) | The insert policy on `member_moves`; any current member of the household |
| `fiscus_claim_member_moves(limit, lease)` | steward | The worker's queue of moves (#253): due ones, leased, `FOR UPDATE SKIP LOCKED`; `(move_id, household_id)` only | The session logged in as `fiscus_worker`; anyone else gets nothing |
| `fiscus_resolve_access_token(hash)` | definer | The MCP endpoint's token (#26): its member, household, role, scope and currency, when it's live; notes when it was used | Anyone with the token's hash; nothing for a dead one |
| `fiscus_is_household_owner()` | definer | Whether the context's member owns the household, for token policies (#26) | The context's own membership |
| `fiscus_is_history_copy(account)`, `fiscus_is_history_copy_transaction(transaction)` | definer | Whether an account, or a transaction's account, is a read-only copy (#257), for the trigger that refuses changes to it | Anyone; a boolean only |
| `fiscus_disconnect_connection(connection)` | steward | Disconnecting (D14, ACC-03), which lets go of accounts the caller may not own | The connection's owner, or a household owner once its owner has left, in a valid member context; or the worker |

Creating and joining make the membership, then the transaction sets `app.member_id` to it and does
the rest as that member. Parameterized queries remain the defense against injection itself.

### 4.3b As built (M1 Phase 1)
- **`fiscus_account_access()`** (SECURITY DEFINER, owned by the read-only `fiscus_definer`) returns `(account_id, level)` for the context member, or every account at `owner` for system context (the worker's, §4.3c).
- Policies use it in an uncorrelated `IN (SELECT …)`, which Postgres runs **once per statement** as a hashed subplan. A test checks the plan.
- `fiscus_can_manage_owners(account)` lets owners, system jobs, or the creator of a not-yet-owned account change `account_owners`.
- `audit_events` rows with an `account_id` are visible only to members who can see that account.

### 4.4 Why access is computed, not stored
The original plan was a `member_account_access` table maintained by triggers. Computing access per
statement leaves nothing to drift out of sync, and it keeps the definer role read-only. A
household has tens of accounts, so the per-statement query is cheap. If profiling ever shows
otherwise, the function can be backed by a table without changing any policy.

## 5. Identity and dedupe for incoming transactions

| Source | Identity | Rule |
|---|---|---|
| Plaid / SimpleFIN | `provider_transaction_id` | UNIQUE `(account_id, provider_transaction_id) WHERE provider_transaction_id IS NOT NULL`. Upserts on sync |
| Pending → posted | `provider_pending_id` | **Promoted in place** (#88): when a posted row arrives naming a pending id (Plaid's `pending_transaction_id`), the pending row becomes the posted one: `provider_transaction_id` is set to the posted id, `provider_pending_id` to the old pending id, `pending = false`, and the bank's amount, dates and text. Every edit (category, name, tags, notes, attribution, review state, **date override**), transfer link and history entry stays attached, with nothing copied. This holds whether the removal of the pending id comes before, with, or after the posted row, in one sync or across two; a pending row the bank removed comes back as its posted one, a row a person deleted takes the posted id and stays deleted. Fallback, when a separate posted row already exists: its edits fill in what the pending row lacks (tags add up), its shared note and history move over, and the copy is tombstoned. Without a link (SimpleFIN): a pending row gone from the synced window is promoted to the one new posted row on the same account with the same amount within 5 days; anything ambiguous, or a changed amount (a tip), leaves the pending row tombstoned with its edits and the posted one new. Rules don't re-run on promotion; transfer detection does. Pending rows can't be split |
| File import | `dedupe_key` = hash(account_id, **reported** date, amount_minor, normalized description, **occurrence index**) | The occurrence index distinguishes two identical coffees on the same day. UNIQUE per account where `source = 'import'`. The dedupe preview shows collisions before commit |
| Import vs provider overlap | Fuzzy match (same account, amount, reported date ±3 days) | Flagged in the import preview, never silently dropped |

## 6. Deletion policy

| Entity | Policy | Why |
|---|---|---|
| Provider-sourced transaction deleted by the user | **Soft delete** (`deleted_at`) | The tombstone keeps `provider_transaction_id`, so the next sync won't resurrect it |
| Manual transaction | Soft delete, then purged after 30 days | Undo window |
| Imported batch | Revert = soft delete of all its rows | |
| Account | `closed_at` (keeps history). Hard delete only via explicit "delete account and history", which cascades | |
| Member leaves | `left_at` set. Ownership and attribution rows retained for history; separation flow reassigns (ADR 0006 §9) | |
| Household | `status = deleting` → **crypto-shred** (delete `household_keys`) → async hard delete of all rows | Old backups become unreadable for encrypted fields (ADR 0005) |
| Audit events | Retained. Metadata contains no financial plaintext. Events for a deleted household are purged after 90 days | |

## 7. Indexes (primary query paths)

| Table | Index | Serves |
|---|---|---|
| transactions | `(household_id, effective_date DESC, id DESC) WHERE deleted_at IS NULL AND has_splits = false` | Main list and range reports |
| transactions | `(account_id, effective_date DESC)` | Account register |
| transactions | `(household_id, category_id, effective_date)` | Category reports, budgets |
| transactions | `(household_id, merchant_id, effective_date)` | Merchant reports, recurring detection |
| transactions | `(household_id) WHERE review_status = 'needs_review'` | Review queue |
| transactions | `(parent_id)` | Splits |
| transactions | GIN `pg_trgm` on `display_name`, `original_description` | Search |
| transactions | UNIQUE `(account_id, provider_transaction_id)` partial | Sync upsert |
| transaction_attributions | `(member_id, transaction_id)` | RLS F1 branch, "Mine"/"Ours" spending lens |
| account_owners | `(member_id)` | Access computation ("which accounts do I own?") |
| balance_snapshots | PK `(account_id, as_of)` | Net worth and balance charts |
| transaction_notes | `(transaction_id)` | Load notes with a transaction |
| fx_rates | PK `(rate_date, base, quote)` | Conversion join |
| audit_events | `(household_id, occurred_at DESC)`, `(target_type, target_id)` | Activity feed |
| activity_transactions | PK `(household_id, transaction_id, seq)` | Transaction history |

## 8. Encrypted columns summary

`users.totp_secret_enc` (instance KEK) · `aggregation_credentials.secret_enc` ·
`connection_secrets.secret_enc` · `accounts.account_number_enc` · `accounts.notes_enc` · `accounts.address_enc` ·
`transaction_notes.body_enc` · `notification_channels.secret_enc` · the mail server's password in `instance_settings` (`mail.smtp`, instance key), and the price and home value providers' keys (`prices.provider`, `valuations.provider`, instance key). Receipt files and conversation history are encrypted the same way when
they arrive in M9/M10.

**Consequence:** notes are **not searchable in SQL**. Search covers names and descriptions. Note
search, if wanted, decrypts within an already-filtered result set.

## 9. Forward references (not designed here)
- **M3:** `funding_targets` (§3.7). Who owes whom (#111) is computed when read from the transactions, their attribution, the owners on each date and `split_policies` (`expenseEffects`, `pairBalances` in `@fiscus/domain`), as budgets are, so there is no `settlement_entries` table. They reference `household_members`, `categories`, `transactions` (`is_settlement`). Budgets are in §3.6, split rules in §3.7.
- **M4:** `recurring_series` (§3.7) and the notification tables (§3.8) are built; what decides when to notify (#127) adds no table of its own beyond them.
- **M5:** goals are in §3.7a. Payoff goals (#134) use `goals.kind = 'pay_down'` and a loan or card (`goals.account_id`); goal lines in budgets (G4) key `budget_amounts` by goal as well as category.
- **M6:** `symbol_directory` (#142, migration `0142`): US-listed symbols to suggest while a ticker is typed: `symbol` (upper case, primary key), `name`, `kind` (`stock`/`etf`/`fund`/`other`), `source` (`nasdaq`/`finnhub`), `updated_at`. It belongs to no household, like `prices`: everyone reads it; the worker loads Nasdaq's directory weekly through `fiscus_record_symbols(symbols)` (steward; what left the directory goes), and the api keeps Finnhub's finds through `fiscus_remember_symbols(symbols)` (steward; never over Nasdaq's).
- **M6:** `prices` (#143, migration `0137`): daily closes by upper-case `symbol` and `as_of`, `close` `numeric(28,10)`, `currency` (the one it's quoted in; Finnhub's are USD, migration `0144`, #586; a close in another currency than a security's isn't its price), `provider`, `fetched_at`. It belongs to no household: everyone reads it; only the worker writes it, through `fiscus_record_prices(prices, provider)` (steward), after reading what to fetch from `fiscus_held_tickers()` (steward; tickers only, for `fiscus_worker`). The provider and its encrypted key are the instance setting `prices.provider`, like the mail server's. `securities` gains `manual_price` and `manual_price_as_of`, set by the household, which win (I16). Built with step 1 (#142, migration `0136`; investments walkthrough I1, I4, I5, I9):
  - **`securities`**: the household's: `ticker` (unique per household among those entered by hand, case-insensitive), `name`, `type` enum (`stock`/`etf`/`mutual_fund`/`bond`/`cash`/`crypto`/`option`/`other`), `currency`, `provider_security_id` (Plaid's, unique per household). Prices are fetched by ticker, so the provider never learns households. Everyone in the household reads them.
  - **`holdings`**: one per account and security: `quantity` and `price` `numeric(28,10)`, `price_as_of`, `cost_basis_minor` (null when unknown, never guessed), `source` (`provider`/`manual`). A manual account's are worked out from its trades.
  - **`investment_transactions`**: `date`, `type` enum (`buy`, `sell`, `dividend`, `interest`, `split`, `fee`, `transfer_in`, `transfer_out`, `cash`, `other`), `quantity` (signed; a split's ratio), `price`, `amount_minor` (signed cash effect), `fees_minor`, `description`, `source`, `provider_transaction_id`, `created_by_member_id`.
  - **`lots`**: from a manual account's buys and transfers in, `remaining` after sells, first in, first out (`replayLots` in `@fiscus/domain`), `cost_minor` null when unknown.

  All four reference `accounts` through composite keys (deferrable, 0122). The three under an account follow it as transactions do: read at view-only access or more, so a balance-only account shows only its balance; written by its owners. A read-only copy refuses changes (0127). Moving out copies the securities used and moves the rest with the account.
- **M10:** `change_sets` will reference `audit_events`, and undo replays the inverse operations.

## 10. Decisions from review (#2)
1. **Members without logins:** a later feature. `household_members.user_id` is nullable now so it needs no migration, and the API rejects it until the feature ships.
2. **Notes:** two kinds. A shared note is visible to anyone who can see the transaction, including via attribution. A private note is visible only to its author (`transaction_notes`).
3. **Business flag:** included now (`accounts.is_business`, `transactions.is_business` override).
4. **Multi-currency:** required. Store the original amount and convert at read time via `fx_rates`. No stored base-currency amounts. The multi-currency ticket moves to P1.
5. **Manual transaction purge window:** 30 days.

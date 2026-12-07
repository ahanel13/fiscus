// SPDX-License-Identifier: AGPL-3.0-or-later

// The read-only copy a departure takes (#257, ADR 0012 §Departures item 2, budgeting walkthrough
// D38): what you could see in the household you left, on the day you left. The accounts come as
// closed, read-only accounts; the rest is this statement, as the household showed it that day.

/** A month of the shared budget: each category's amount and what was spent. */
export interface StatementBudgetMonth {
  month: string;
  lines: {
    category: string;
    group: string;
    /** Null before the budget began, or where its strategy had no amount for the category. */
    budgetedMinor: number | null;
    spentMinor: number;
  }[];
}

export interface StatementGoal {
  name: string;
  kind: 'save' | 'pay_down';
  targetMinor: number;
  targetDate: string | null;
  /** Saved, or paid down, that day. */
  progressMinor: number;
  done: boolean;
  archived: boolean;
  /** Who put in what, by name, most first (G7: a claim on an account you couldn't see stays a claim). */
  contributions: { name: string; amountMinor: number }[];
}

export interface StatementSettlement {
  date: string;
  /** Who paid whom, by name as they were. */
  from: string;
  to: string;
  amountMinor: number;
  /** `paid` (another way) or `transfer` (a transfer between accounts). */
  kind: string;
}

/** A purchase attributed to you on an account you couldn't see: the purchase, never the account. */
export interface StatementPurchase {
  date: string;
  name: string;
  amountMinor: number;
  category: string | null;
}

export interface DepartureStatement {
  /** The household's currency; every amount is in it. */
  currency: string;
  /**
   * The household's activity history when the copy was made: its position and head, as household
   * settings shows them. Kept outside that household, it witnesses what its history said then.
   */
  activityHead: { seq: number; hash: string };
  /** The household's own budget, when there was one, month by month from its first. */
  budget: { name: string; months: StatementBudgetMonth[] } | null;
  /** The household's shared goals you could see. */
  goals: StatementGoal[];
  /** Your settle-up ledger: every settle-up between you and another member, and the last balances. */
  settleUp: {
    settlements: StatementSettlement[];
    finalBalances: {
      memberId: string;
      displayName: string;
      amountMinor: number;
      currency: string;
    }[];
  };
  purchases: StatementPurchase[];
}

/** GET /households/:id/history-copies: the copies you took, newest first. */
export interface HistoryCopy {
  id: string;
  fromHouseholdName: string;
  /** The day you left: nothing after it is in it. */
  asOf: string;
  createdAt: string;
  /** Its read-only accounts, by id, name and type. */
  accounts: { id: string; name: string; type: string; transactionCount: number }[];
  statement: DepartureStatement;
}

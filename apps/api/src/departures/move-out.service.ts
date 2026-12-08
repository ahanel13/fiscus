// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type Executor,
  householdMembers,
  HouseholdKeyStore,
  historyCopies,
  households,
  type MemberMoveBalance,
  memberMoves,
} from '@fiscus/db';
import type { MoveOutPlan } from '@fiscus/domain';
import { buildSharedCosts, planMemberMoveOut } from '@fiscus/ledger';
import {
  type CurrentUser,
  MEMBER_COLORS,
  MEMBER_MOVE_STEPS,
  type MemberMove,
  type MoveOutPreview,
  type RemovalPreview,
  type StartMoveOut,
  todayIn,
} from '@fiscus/shared';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { violatedConstraint } from '../common/db-errors.js';
import { Problem, problems } from '../common/problem.js';
import type { HouseholdContext } from '../households/household-context.js';
import { HouseholdScope } from '../households/household-scope.js';
import { DepartureStatements } from './departure-statement.js';

// Moving out (#253, ADR 0012 step 3, permissions HH-20, budgeting walkthrough D37). The preview
// and the move share one plan (@fiscus/domain planMoveOut). Starting it makes the new household,
// with the person moving as its owner, and the move in it, in one transaction; the worker then
// moves their data across, in its maintenance role. Nobody can stop it, and nobody but the person
// moving sees where they went (ADR 0012 §Departures item 10).

const blocked = (plan: MoveOutPlan) =>
  new Problem(
    409,
    'move_out_blocked',
    'You can’t move out yet',
    undefined,
    undefined,
    {},
    { blockers: plan.blockers },
  );
const alreadyMoving = () => new Problem(409, 'already_moving', 'You’re already moving out');
const alreadyLeaving = () =>
  new Problem(409, 'already_moving', 'They’re already on their way to a household of their own');
const useMoveOut = () => new Problem(409, 'use_move_out', 'To leave yourself, move out instead');

/** This month, `YYYY-MM`, in a time zone. */
const monthIn = (timeZone: string, now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' })
    .format(now)
    .slice(0, 7);

/** What moves, stays and is copied, as the preview shows it: the same for moving out and removal. */
function sections(plan: MoveOutPlan, names: Map<string, string>) {
  return {
    moves: {
      accounts: plan.accounts,
      connections: plan.connections.map((c) => ({
        id: c.id,
        institutionName: c.institutionName,
        outcome: c.outcome,
        accountCount: c.accountIds.length,
      })),
      budget: plan.budgetId !== null,
      goals: plan.goals,
      rules: plan.rules,
      forOthers: plan.forOthers,
    },
    stays: {
      jointAccounts: plan.jointAccounts.map((a) => ({
        id: a.id,
        name: a.name,
        relink: a.relink,
        owners: a.owners.map((o) => ({ ...o, displayName: names.get(o.memberId) ?? '' })),
      })),
      attributedElsewhere: plan.attributedElsewhere,
      goalsLeft: plan.goalsLeft,
      rulesLeft: plan.rulesLeft,
      claimsEnding: plan.claimsEnding.length,
    },
    copied: {
      categories: plan.categories.map((c) => ({
        id: c.id,
        name: c.name,
        groupName: c.groupName,
      })),
      tags: plan.tags.map((t) => ({ id: t.id, name: t.name })),
    },
  };
}

@Injectable()
export class MoveOutService {
  constructor(
    private readonly scope: HouseholdScope,
    private readonly keys: HouseholdKeyStore,
    private readonly statements: DepartureStatements,
  ) {}

  /** HH-20: what would move, stay and be copied. Only ever about you. */
  async preview(ctx: HouseholdContext): Promise<MoveOutPreview> {
    return this.scope.run(ctx, async (tx) => {
      const { plan, input } = await planMemberMoveOut(tx, ctx.householdId, ctx.memberId);
      const [h] = await tx.select().from(households).where(eq(households.id, ctx.householdId));
      if (!h) throw problems.notFound();
      const names = new Map(input.members.map((m) => [m.id, m.displayName]));
      return {
        blockers: plan.blockers,
        moving: await this.#moving(tx, ctx.memberId),
        ...sections(plan, names),
        settleUp: plan.blockers.includes('dependent')
          ? []
          : await this.#settleUp(tx, ctx, h.timezone, names),
        household: { name: h.name, baseCurrency: h.baseCurrency, timezone: h.timezone },
      };
    });
  }

  /**
   * HH-20: starts moving out. Settle-up is worked out first and kept with the move; then the new
   * household is made, its settings copied from this one, and the worker takes it from there.
   */
  async start(
    ctx: HouseholdContext,
    user: CurrentUser,
    input: StartMoveOut,
  ): Promise<{ householdId: string; moveId: string }> {
    const before = await this.scope.run(ctx, async (tx) => {
      const { plan, input: read } = await planMemberMoveOut(tx, ctx.householdId, ctx.memberId);
      if (plan.blockers.length > 0) throw blocked(plan);
      if (await this.#moving(tx, ctx.memberId)) throw alreadyMoving();
      const [h] = await tx.select().from(households).where(eq(households.id, ctx.householdId));
      const [me] = await tx
        .select({ displayName: householdMembers.displayName })
        .from(householdMembers)
        .where(eq(householdMembers.id, ctx.memberId));
      const names = new Map(read.members.map((m) => [m.id, m.displayName]));
      return {
        household: h!,
        displayName: me!.displayName,
        balances: await this.#settleUp(tx, ctx, h!.timezone, names),
      };
    });
    const h = before.household;
    // What you could see of the household's budget, goals and settle-up, as you (#257, D38). The
    // worker copies the accounts you could see into the same copy.
    const statement = await this.statements.build(ctx, before.balances);
    return this.#spinOff({
      from: ctx,
      userId: user.id,
      name: input.name,
      displayName: before.displayName,
      household: h,
      balances: before.balances,
      statement,
      removedBy: null,
    });
  }

  /**
   * HH-04 with ADR 0012 §Departures item 6 (#266): what removing someone would do, as you, the
   * owner removing them, see it. It's their move-out plan, read as you, so nothing private to them
   * shows; the settle-up is yours with them.
   */
  async removalPreview(ctx: HouseholdContext, memberId: string): Promise<RemovalPreview> {
    if (memberId === ctx.memberId) throw useMoveOut();
    return this.scope.run(ctx, async (tx) => {
      const [m] = await tx
        .select()
        .from(householdMembers)
        .where(and(eq(householdMembers.id, memberId), isNull(householdMembers.leftAt)));
      if (!m) throw problems.notFound();
      const { plan, input } = await planMemberMoveOut(tx, ctx.householdId, memberId);
      const [h] = await tx.select().from(households).where(eq(households.id, ctx.householdId));
      const names = new Map(input.members.map((x) => [x.id, x.displayName]));
      const mine = await this.#settleUp(tx, ctx, h!.timezone, names);
      return {
        member: { id: m.id, displayName: m.displayName, hasLogin: m.userId !== null },
        moving: await this.#leaving(tx, memberId),
        ...sections(plan, names),
        // Yours with them, from their side: what they owe you is negative for them.
        settleUp: mine
          .filter((b) => b.memberId === memberId)
          .map((b) => ({ ...b, amountMinor: -b.amountMinor })),
      };
    });
  }

  /**
   * HH-04 (#266): an owner removes someone, who gets the departure package they'd get moving out
   * (ADR 0012 §Departures items 0, 1 and 6): a household of their own with what's theirs, the
   * read-only copy of what they could see, and the settle-up, both built as them, since it's what
   * they had. They need do nothing; the worker moves it and they leave, and they're told.
   */
  async remove(ctx: HouseholdContext, memberId: string): Promise<{ moveId: string }> {
    if (memberId === ctx.memberId) throw useMoveOut();
    const before = await this.scope.run(ctx, async (tx, activity) => {
      const [m] = await tx
        .select()
        .from(householdMembers)
        .where(and(eq(householdMembers.id, memberId), isNull(householdMembers.leftAt)));
      if (!m) throw problems.notFound();
      if (m.userId === null) {
        throw new Problem(
          409,
          'no_login',
          'They don’t have a login of their own',
          'A profile without a login has no household to move to: remove it from its row instead.',
        );
      }
      if (m.role === 'owner') {
        const [{ n }] = (
          await tx.execute<{ n: number }>(
            sql`SELECT count(*)::int AS n FROM household_members
              WHERE household_id = ${ctx.householdId} AND role = 'owner' AND left_at IS NULL`,
          )
        ).rows as [{ n: number }];
        if (n <= 1) throw problems.forbidden('The household needs an owner.');
      }
      if (await this.#leaving(tx, memberId)) throw alreadyLeaving();
      const [h] = await tx.select().from(households).where(eq(households.id, ctx.householdId));
      // In the household's activity at once, as yours; the worker records when they've left.
      await activity.record({
        action: 'member.removal_started',
        targetType: 'household_member',
        targetId: memberId,
      });
      return { member: m, household: h! };
    });
    const m = before.member;
    const them: HouseholdContext = {
      householdId: ctx.householdId,
      memberId,
      userId: m.userId!,
      role: m.role,
    };
    const balances = await this.scope.run(them, async (tx) => {
      const members = await tx
        .select({ id: householdMembers.id, displayName: householdMembers.displayName })
        .from(householdMembers);
      return this.#settleUp(
        tx,
        them,
        before.household.timezone,
        new Map(members.map((x) => [x.id, x.displayName])),
      );
    });
    const statement = await this.statements.build(them, balances);
    const { moveId } = await this.#spinOff({
      from: them,
      userId: m.userId!,
      name: `${m.displayName}’s household`,
      displayName: m.displayName,
      household: before.household,
      balances,
      statement,
      removedBy: ctx.memberId,
    });
    return { moveId };
  }

  /**
   * Makes the household someone moves into, as them, with the move and their read-only copy in it;
   * the worker does the rest. Its settings start as copies of the household being left.
   */
  async #spinOff(s: {
    from: HouseholdContext;
    userId: string;
    name: string;
    displayName: string;
    household: typeof households.$inferSelect;
    balances: MemberMoveBalance[];
    statement: unknown;
    removedBy: string | null;
  }): Promise<{ householdId: string; moveId: string }> {
    const h = s.household;
    const ctx = s.from;
    const asOf = todayIn(h.timezone);
    const id = uuidv7();
    const moveId = uuidv7();
    await this.scope
      .join(
        id,
        s.userId,
        async (tx) => {
          const { rows } = await tx.execute<{ member_id: string }>(
            sql`SELECT fiscus_create_household(${s.name}, ${h.baseCurrency}, ${h.timezone},
                  ${s.displayName}, ${MEMBER_COLORS[0]!}) AS member_id`,
          );
          return { userId: s.userId, memberId: rows[0]!.member_id };
        },
        async (tx, activity, { memberId }) => {
          // Its settings start as copies of the household being left (ADR 0012 step 3.3).
          await tx
            .update(households)
            .set({
              weekStart: h.weekStart,
              fiscalYearStartMonth: h.fiscalYearStartMonth,
              budgetMonthStartDay: h.budgetMonthStartDay,
              dateBasis: h.dateBasis,
              financeStyle: h.financeStyle,
              categorizeMarksReviewed: h.categorizeMarksReviewed,
              reviewScope: h.reviewScope,
              cleanMerchantNames: h.cleanMerchantNames,
            })
            .where(eq(households.id, id));
          await this.keys.createForHousehold(id, tx);
          await tx.execute(sql`SELECT fiscus_seed_default_categories(${id})`);
          await activity.record({
            action: 'household.created',
            targetType: 'household',
            targetId: id,
          });
          await tx.insert(memberMoves).values({
            id: moveId,
            householdId: id,
            memberId,
            fromHouseholdId: ctx.householdId,
            fromMemberId: ctx.memberId,
            finalBalances: s.balances,
            removedByMemberId: s.removedBy,
          });
          await tx.insert(historyCopies).values({
            id: uuidv7(),
            householdId: id,
            memberId,
            moveId,
            fromHouseholdName: h.name,
            asOf,
            statement: s.statement as unknown as Record<string, unknown>,
          });
          await activity.record({
            action: 'member_move.started',
            targetType: 'member_move',
            targetId: moveId,
            ...(s.removedBy ? { metadata: { removed: true } } : {}),
          });
        },
      )
      .catch((err: unknown) => {
        if (violatedConstraint(err) === 'member_moves_open') {
          throw s.removedBy ? alreadyLeaving() : alreadyMoving();
        }
        throw err;
      });
    return { householdId: id, moveId };
  }

  /** In the new household: how the move into it is going. */
  async moveIn(ctx: HouseholdContext): Promise<MemberMove> {
    return this.scope.run(ctx, async (tx) => {
      const [row] = await tx
        .select()
        .from(memberMoves)
        .where(eq(memberMoves.householdId, ctx.householdId))
        .orderBy(desc(memberMoves.createdAt))
        .limit(1);
      if (!row) throw problems.notFound();
      return {
        id: row.id,
        status: row.status,
        step: row.step,
        steps: MEMBER_MOVE_STEPS,
        errorCode: row.errorCode,
        createdAt: row.createdAt.toISOString(),
        finishedAt: row.finishedAt?.toISOString() ?? null,
        finalBalances: row.finalBalances,
      };
    });
  }

  /** Someone else in the household on their way out: yes or no, never where (#266). */
  async #leaving(tx: Executor, memberId: string): Promise<boolean> {
    const { rows } = await tx.execute<{ leaving: boolean }>(
      sql`SELECT fiscus_member_leaving(${memberId}) AS leaving`,
    );
    return rows[0]?.leaving ?? false;
  }

  async #moving(tx: Executor, memberId: string): Promise<{ householdId: string } | null> {
    const { rows } = await tx.execute<{ household_id: string | null }>(
      sql`SELECT fiscus_open_member_move(${memberId}) AS household_id`,
    );
    const householdId = rows[0]?.household_id ?? null;
    return householdId ? { householdId } : null;
  }

  /** Your balance with each member now, from your own Shared costs (SHR-04): nobody else's. */
  async #settleUp(
    tx: Executor,
    ctx: HouseholdContext,
    timeZone: string,
    names: Map<string, string>,
  ): Promise<MemberMoveBalance[]> {
    const costs = await buildSharedCosts(tx, {
      memberId: ctx.memberId,
      month: monthIn(timeZone),
    });
    return costs.balances
      .filter((b) => b.amountMinor !== 0)
      .map((b) => ({
        memberId: b.memberId,
        displayName: names.get(b.memberId) ?? '',
        amountMinor: b.amountMinor,
        currency: costs.currency,
      }));
  }
}

// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  accountLiabilities,
  accountOwners,
  accounts,
  balanceSnapshots,
  connections,
  type Executor,
  goalClaimEvents,
  goalClaims,
  goals,
  householdMembers,
  households,
  institutions,
} from '@fiscus/db';
import { householdRanges } from '@fiscus/ledger';
import {
  type createGoalSchema,
  type createPayDownSchema,
  type DebtAccount,
  debtPace,
  DEFAULT_GROWTH_BPS,
  estimatedMinimum,
  formatMoney,
  type Goal,
  type GoalAccount,
  type GoalClaim,
  type GoalContributions,
  type GoalDebt,
  type GoalShortfall,
  type GoalsOverview,
  type goalImageSchema,
  goalPace,
  type InstitutionSummary,
  goalHistory,
  goalProgress,
  type GoalProgress,
  monthIndex,
  monthOf,
  planToMake,
  takeFromLowest,
  type updateGoalSchema,
} from '@fiscus/shared';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, getTableColumns, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import type { z } from 'zod';
import { Problem, problems } from '../common/problem.js';
import type { HouseholdContext } from '../households/household-context.js';
import type { HouseholdActivity } from '../households/household-scope.js';
import { HouseholdScope } from '../households/household-scope.js';
import { setGoalPlan } from './goal-plans.js';
import {
  claimsOn,
  firstMonths,
  monthEnd,
  monthFraction,
  movedIn,
  movedOf,
  type PaceExtra,
  paces,
  startOf,
  windowMonth,
} from './goal-progress.js';

// Everything but the photo, which only its own route reads.
const { image: _image, ...goalColumns } = getTableColumns(goals);
type GoalRow = Omit<typeof goals.$inferSelect, 'image'>;
type ClaimRow = typeof goalClaims.$inferSelect;
type ClaimInput = { amountMinor?: number | undefined; percentBps?: number | undefined };

/** A loan or card as the caller sees it (row-level security): pay-down goals read these (G9). */
interface Debt {
  accountId: string;
  name: string;
  type: 'credit' | 'loan';
  private: boolean;
  /** You're its only owner. */
  yoursAlone: boolean;
  closed: boolean;
  owedMinor: number;
  institution: InstitutionSummary | null;
  bank: GoalDebt['bank'];
}

/** A claim's worth, from fiscus_goal_claim_values() (0088): balances stay in the database. */
interface ClaimValue {
  claim_id: string;
  goal_id: string;
  account_id: string;
  value_minor: string;
  short_minor: string;
  account_name: string | null;
  owner_ids: string[] | null;
}

/**
 * Goals (GOAL-01–07; goals walkthrough): savings goals that draw on accounts by claims (G2). The
 * household's are everyone's, your own are yours alone (row-level security, 0088); claims are set
 * by the account's owners (G7), never beyond what's free (G3). Each claim change is kept (G17).
 */
@Injectable()
export class GoalsService {
  constructor(private readonly scope: HouseholdScope) {}

  /** Every goal you see, the accounts you can claim, and any shortfall (walkthrough §1, §5). */
  async overview(ctx: HouseholdContext): Promise<GoalsOverview> {
    return this.scope.run(ctx, async (tx) => {
      const ranges = await householdRanges(tx, ctx.householdId);
      const { budgetMonth } = ranges;
      const rows = await tx
        .select(goalColumns)
        .from(goals)
        .where(isNull(goals.archivedAt))
        .orderBy(asc(goals.position), asc(goals.createdAt));
      const archived = await tx
        .select(goalColumns)
        .from(goals)
        .where(isNotNull(goals.archivedAt))
        .orderBy(desc(goals.archivedAt));
      const claims = rows.length
        ? await tx
            .select()
            .from(goalClaims)
            .where(
              inArray(
                goalClaims.goalId,
                rows.map((g) => g.id),
              ),
            )
        : [];
      const values = await claimValues(tx);
      const mine = await ownedAccounts(tx, ctx);
      const owned = new Set(mine.map((a) => a.accountId));
      const banks = await banksOf(tx, claims);
      const debts = await debtsOf(tx);
      // A goal's months are its budget's (G10, #71).
      const month = budgetMonth;
      const at = { claims, values, owned, banks, debts, month };
      // Status from what moved in, not the plan (G18).
      const paced = await paces(tx, ctx, ranges, rows);
      const goalList = rows.map((g) => present(ctx, g, at, paced.get(g.id)));
      const saving = goalList.filter((g) => g.kind === 'save');
      return {
        goals: goalList,
        archived: archived.map((g) => present(ctx, g, { ...at, claims: [], values: [] })),
        accounts: mine,
        debts: [...debts.values()]
          .filter((d) => !d.closed)
          .map((d): DebtAccount => ({
            accountId: d.accountId,
            name: d.name,
            type: d.type,
            institution: d.institution,
            owedMinor: d.owedMinor,
            aprBps: d.bank?.aprBps ?? null,
            minimumMinor: d.bank?.minimumMinor ?? null,
            private: d.private,
            yoursAlone: d.yoursAlone,
            goalId: rows.find((g) => g.accountId === d.accountId)?.id ?? null,
          })),
        shortfalls: shortfalls(rows, claims, values, owned),
        totals: {
          savedMinor: saving.reduce((s, g) => s + g.progressMinor, 0),
          plannedMinor: saving.reduce((s, g) => s + (g.planMinor ?? 0), 0),
          owedMinor: goalList.reduce((s, g) => s + (g.debt?.owedMinor ?? 0), 0),
          unclaimedMinor: mine.reduce((s, a) => s + a.unclaimedMinor, 0),
        },
        canCreate: ctx.role !== 'viewer',
      };
    });
  }

  /** New goal (walkthrough §2): last in priority, with its claims (G2, G3). */
  async create(ctx: HouseholdContext, input: z.infer<typeof createGoalSchema>): Promise<Goal> {
    return this.scope.run(ctx, async (tx, activity) => {
      if (ctx.role === 'viewer') {
        throw problems.forbidden(
          'Viewers don’t have goals of their own, or change the household’s.',
        );
      }
      const scope =
        input.scope ?? ((await activeMembers(tx, ctx.householdId)) > 1 ? 'household' : 'mine');
      const [last] = await tx
        .select({ n: sql<number>`coalesce(max(${goals.position}) + 1, 0)::int` })
        .from(goals);
      const [row] = await tx
        .insert(goals)
        .values({
          householdId: ctx.householdId,
          memberId: scope === 'mine' ? ctx.memberId : null,
          name: input.name,
          targetMinor: input.targetMinor,
          targetDate: input.targetDate ?? null,
          planMinor: input.planMinor ?? null,
          growthBps: input.growthBps ?? DEFAULT_GROWTH_BPS,
          icon: input.icon ?? null,
          color: input.color ?? null,
          position: last?.n ?? 0,
        })
        .returning(goalColumns);
      await startPlan(tx, row!);
      for (const c of input.claims) {
        await setClaim(tx, ctx, row!, c.accountId, c);
        await tellCoOwners(tx, activity, row!, c.accountId, 'goal.joint_claim_set', c);
      }
      await record(activity, row!, 'goal.created', {
        name: row!.name,
        targetMinor: row!.targetMinor,
        accounts: input.claims.length,
      });
      return this.#one(tx, ctx, row!.id);
    });
  }

  /**
   * Pay down a loan or card (G9, GOAL-08): one you see the balance of, with no goal of yours on it
   * yet. Everyone sees the household's goals, so one on a private account must be your own. Its
   * target is what's owed now, unless you say.
   */
  async createPayDown(
    ctx: HouseholdContext,
    input: z.infer<typeof createPayDownSchema>,
  ): Promise<Goal> {
    return this.scope.run(ctx, async (tx, activity) => {
      if (ctx.role === 'viewer') {
        throw problems.forbidden(
          'Viewers don’t have goals of their own, or change the household’s.',
        );
      }
      const debt = (await debtsOf(tx, [input.accountId])).get(input.accountId);
      if (!debt || debt.closed) {
        throw new Problem(422, 'not_a_debt', 'A pay-down goal is on an open loan or card you see');
      }
      // Yours when you're its only owner (private or shared with the household), else the
      // household's, with two or more of you (G30).
      const scope =
        input.scope ??
        (!debt.private && !debt.yoursAlone && (await activeMembers(tx, ctx.householdId)) > 1
          ? 'household'
          : 'mine');
      if (scope === 'household' && debt.private) {
        throw new Problem(
          422,
          'private_debt',
          'This account is private',
          'Everyone sees the household’s goals, and its balance with them. Make the goal yours, or share the account first.',
        );
      }
      const [taken] = await tx
        .select({ id: goals.id })
        .from(goals)
        .where(and(eq(goals.accountId, input.accountId), isNull(goals.archivedAt)));
      if (taken) {
        throw new Problem(409, 'debt_has_goal', 'There’s a goal on this debt already');
      }
      const target = input.targetMinor ?? debt.owedMinor;
      if (target <= 0) {
        throw new Problem(422, 'nothing_owed', `Nothing’s owed on ${debt.name}`);
      }
      const [last] = await tx
        .select({ n: sql<number>`coalesce(max(${goals.position}) + 1, 0)::int` })
        .from(goals);
      const [row] = await tx
        .insert(goals)
        .values({
          householdId: ctx.householdId,
          memberId: scope === 'mine' ? ctx.memberId : null,
          kind: 'pay_down',
          accountId: input.accountId,
          name: input.name ?? debt.name,
          targetMinor: target,
          targetDate: input.targetDate ?? null,
          planMinor: input.planMinor ?? null,
          aprBps: input.aprBps ?? null,
          minimumMinor: input.minimumMinor ?? null,
          dueDay: input.dueDay ?? null,
          icon: input.icon ?? null,
          color: input.color ?? null,
          position: last?.n ?? 0,
        })
        .returning(goalColumns);
      await startPlan(tx, row!);
      await record(activity, row!, 'goal.created', {
        name: row!.name,
        targetMinor: row!.targetMinor,
        kind: 'pay_down',
      });
      return this.#one(tx, ctx, row!.id);
    });
  }

  /** Name, target, date and plan (GOAL-03/04): first save wins. */
  async update(
    ctx: HouseholdContext,
    goalId: string,
    patch: z.infer<typeof updateGoalSchema>,
    baseVersion: number,
  ): Promise<Goal> {
    return this.scope.run(ctx, async (tx, activity) => {
      const row = await findGoal(tx, goalId);
      checkCanEdit(ctx, row);
      if (row.kind === 'pay_down' && patch.growthBps !== undefined) {
        throw new Problem(422, 'not_saving', 'Only a savings goal has a growth rate');
      }
      if (
        row.kind !== 'pay_down' &&
        (patch.aprBps !== undefined ||
          patch.minimumMinor !== undefined ||
          patch.dueDay !== undefined)
      ) {
        throw new Problem(
          422,
          'not_a_debt',
          'Only a pay-down goal has a rate, a minimum and a due day',
        );
      }
      if (row.version !== baseVersion) {
        throw new Problem(
          409,
          'edit_conflict',
          'Someone else changed this goal first',
          'Look again, then make your change.',
        );
      }
      const [updated] = await tx
        .update(goals)
        .set({ ...patch, version: sql`${goals.version} + 1` })
        .where(eq(goals.id, goalId))
        .returning(goalColumns);
      // The plan is its budget line too (G16): from this month on, the months before unchanged.
      if (patch.planMinor !== undefined && patch.planMinor !== row.planMinor) {
        const { budgetMonth } = await householdRanges(tx, ctx.householdId);
        // A goal's months are its budget's (G10, #71).
        const month = budgetMonth;
        await setGoalPlan(tx, updated!, month, patch.planMinor ?? 0, 'future', month, false);
      }
      await record(activity, updated!, 'goal.changed', { name: updated!.name, ...patch });
      return this.#one(tx, ctx, goalId);
    });
  }

  /** Deletes a goal, its claims and history; the money stays where it is. */
  async remove(ctx: HouseholdContext, goalId: string): Promise<void> {
    await this.scope.run(ctx, async (tx, activity) => {
      const row = await findGoal(tx, goalId);
      checkCanEdit(ctx, row);
      await tx.delete(goals).where(eq(goals.id, goalId));
      await record(activity, row, 'goal.deleted', { name: row.name });
    });
  }

  /** Its photo, for whoever sees the goal; the type it was stored with. */
  async image(ctx: HouseholdContext, goalId: string): Promise<{ type: string; data: Buffer }> {
    return this.scope.run(ctx, async (tx) => {
      const [row] = await tx
        .select({ image: goals.image, type: goals.imageType })
        .from(goals)
        .where(eq(goals.id, goalId));
      if (!row?.image || !row.type) throw problems.notFound();
      return { type: row.type, data: row.image };
    });
  }

  /**
   * Sets its photo, or takes it off (GOAL-03/04). The browser shrinks it to a small square first;
   * here it must be the image it says it is, and small.
   */
  async setImage(
    ctx: HouseholdContext,
    goalId: string,
    image: z.infer<typeof goalImageSchema> | null,
  ): Promise<Goal> {
    return this.scope.run(ctx, async (tx, activity) => {
      const row = await findGoal(tx, goalId);
      checkCanEdit(ctx, row);
      let data: Buffer | null = null;
      if (image) {
        data = Buffer.from(image.dataBase64, 'base64');
        if (data.length > GOAL_IMAGE_BYTES || !looksLike(data, image.type)) {
          throw new Problem(
            422,
            'not_an_image',
            'That isn’t a photo Fiscus can keep',
            'Choose a JPEG, PNG or WebP picture.',
          );
        }
      }
      await tx
        .update(goals)
        .set({
          image: data,
          imageType: image ? image.type : null,
          imageUpdatedAt: image ? new Date() : null,
          version: sql`${goals.version} + 1`,
        })
        .where(eq(goals.id, goalId));
      await record(activity, row, image ? 'goal.image_set' : 'goal.image_removed', {
        name: row.name,
      });
      return this.#one(tx, ctx, goalId);
    });
  }

  /**
   * Changes whose a goal is (G15, G30): the household's becomes yours, or yours the household's.
   * Yours, only you see it, so it may take only what's yours: claims on accounts you own, a debt you
   * own, and purchases that were yours alone. Its line moves to that scope's budget (G4), and
   * zero-based money moved to or from it in the other budget goes, as its line isn't there any more.
   */
  async setScope(
    ctx: HouseholdContext,
    goalId: string,
    scope: 'household' | 'mine',
  ): Promise<Goal> {
    return this.scope.run(ctx, async (tx, activity) => {
      const row = await findGoal(tx, goalId);
      checkCanEdit(ctx, row);
      const was = row.memberId === null ? 'household' : 'mine';
      if (was === scope) return this.#one(tx, ctx, goalId);
      if (scope === 'mine') {
        const notYours = new Problem(
          422,
          'not_all_yours',
          'Only a goal on what’s yours can be yours',
          'It draws on, or pays down, an account you don’t own. Its owners take that claim off first.',
        );
        const claims = await tx
          .select({ accountId: goalClaims.accountId })
          .from(goalClaims)
          .where(eq(goalClaims.goalId, goalId));
        for (const a of [
          ...claims.map((c) => c.accountId),
          ...(row.accountId ? [row.accountId] : []),
        ]) {
          if ((await accountClaimed(tx, a)).length === 0) throw notYours;
        }
        // A goal of your own pays only for what's yours alone (G15, #139).
        const { rows } = await tx.execute<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM goal_spends s
          LEFT JOIN transactions t ON t.id = s.transaction_id
          WHERE s.goal_id = ${goalId}::uuid AND (t.id IS NULL OR coalesce(
            (SELECT array_agg(a.member_id) FROM transaction_attributions a
             WHERE a.transaction_id = t.id),
            (SELECT array_agg(o.member_id) FROM fiscus_owners_on(t.account_id, t.effective_date) o))
            IS DISTINCT FROM ARRAY[${ctx.memberId}::uuid])`);
        if ((rows[0]?.n ?? 0) > 0) {
          throw new Problem(
            422,
            'shared_spending',
            'It paid for something that wasn’t yours alone',
            'Take those purchases off the goal first.',
          );
        }
      } else if (row.accountId) {
        const [debt] = (await debtsOf(tx, [row.accountId])).values();
        if (debt?.private) {
          throw new Problem(
            422,
            'private_debt',
            'This account is private',
            'Everyone sees the household’s goals, and its balance with them. Share the account first.',
          );
        }
      }
      // Its line leaves the other budget: money moved to or from it there goes with it.
      await tx.execute(sql`
        DELETE FROM budget_moves m USING budgets b
        WHERE b.id = m.budget_id AND (m.from_goal_id = ${goalId}::uuid OR m.to_goal_id = ${goalId}::uuid)
          AND ${scope === 'mine' ? sql`b.member_id IS NULL` : sql`b.member_id IS NOT NULL`}`);
      const [updated] = await tx
        .update(goals)
        .set({
          memberId: scope === 'mine' ? ctx.memberId : null,
          version: sql`${goals.version} + 1`,
        })
        .where(eq(goals.id, goalId))
        .returning(goalColumns);
      // Everyone saw it go, or sees it arrive; nothing more of a goal of your own (G15).
      await activity.record({
        action: scope === 'mine' ? 'goal.made_yours' : 'goal.shared',
        targetType: 'goal',
        targetId: goalId,
        metadata: { name: updated!.name },
        visibleToHousehold: true,
      });
      return this.#one(tx, ctx, goalId);
    });
  }

  /**
   * Puts a goal away, or brings it back (GOAL-03/04). Away, its claims end (the money stays,
   * unclaimed) and what they were worth is kept to show; back, it starts with no accounts and goes
   * last in priority.
   */
  async archive(ctx: HouseholdContext, goalId: string, archived: boolean): Promise<Goal> {
    return this.scope.run(ctx, async (tx, activity) => {
      const row = await findGoal(tx, goalId);
      checkCanEdit(ctx, row);
      if ((row.archivedAt !== null) === archived) return this.#one(tx, ctx, goalId);
      if (archived) {
        const progress = (await this.#one(tx, ctx, goalId)).progressMinor;
        const gone = await tx.delete(goalClaims).where(eq(goalClaims.goalId, goalId)).returning();
        // Claims on someone else's account aren't yours to end (G7): they stay, so it doesn't go.
        if ((await claimCount(tx, goalId)) > 0) {
          throw new Problem(
            409,
            'claims_not_yours',
            'It draws on someone else’s account',
            'Its owners take that claim off first, then you can put the goal away.',
          );
        }
        for (const c of gone) await event(tx, ctx, c, 'released', null);
        await tx
          .update(goals)
          .set({
            archivedAt: new Date(),
            archivedProgressMinor: progress,
            version: sql`${goals.version} + 1`,
          })
          .where(eq(goals.id, goalId));
      } else {
        if (row.accountId) {
          const [taken] = await tx
            .select({ id: goals.id })
            .from(goals)
            .where(and(eq(goals.accountId, row.accountId), isNull(goals.archivedAt)));
          if (taken) {
            throw new Problem(409, 'debt_has_goal', 'There’s a goal on this debt already');
          }
        }
        const [last] = await tx
          .select({ n: sql<number>`coalesce(max(${goals.position}) + 1, 0)::int` })
          .from(goals)
          .where(isNull(goals.archivedAt));
        await tx
          .update(goals)
          .set({
            archivedAt: null,
            archivedProgressMinor: null,
            position: last?.n ?? 0,
            version: sql`${goals.version} + 1`,
          })
          .where(eq(goals.id, goalId));
      }
      await record(activity, row, archived ? 'goal.archived' : 'goal.unarchived', {
        name: row.name,
      });
      return this.#one(tx, ctx, goalId);
    });
  }

  /** Claims an account, or changes a claim (GOAL-05): the account's owners, within what's free. */
  async claim(
    ctx: HouseholdContext,
    goalId: string,
    accountId: string,
    claim: ClaimInput,
  ): Promise<Goal> {
    return this.scope.run(ctx, async (tx, activity) => {
      const row = await findGoal(tx, goalId);
      if (ctx.role === 'viewer') throw problems.forbidden('Viewers don’t claim accounts.');
      if (row.archivedAt) {
        throw new Problem(409, 'goal_archived', 'This goal is put away', 'Bring it back first.');
      }
      if (row.kind === 'pay_down') {
        throw new Problem(422, 'pay_down_no_claims', 'A pay-down goal is its debt, not claims');
      }
      await setClaim(tx, ctx, row, accountId, claim);
      await record(activity, row, 'goal.claim_set', { name: row.name, ...claim });
      await tellCoOwners(tx, activity, row, accountId, 'goal.joint_claim_set', claim);
      return this.#one(tx, ctx, goalId);
    });
  }

  /** Takes a claim off (GOAL-05): the money stays in the account, unclaimed. */
  async release(ctx: HouseholdContext, goalId: string, accountId: string): Promise<Goal> {
    return this.scope.run(ctx, async (tx, activity) => {
      const row = await findGoal(tx, goalId);
      const [there] = await tx
        .select({ id: goalClaims.id })
        .from(goalClaims)
        .where(and(eq(goalClaims.goalId, goalId), eq(goalClaims.accountId, accountId)));
      if (!there) throw problems.notFound();
      const [gone] = await tx
        .delete(goalClaims)
        .where(and(eq(goalClaims.goalId, goalId), eq(goalClaims.accountId, accountId)))
        .returning();
      if (!gone) {
        throw problems.forbidden('Only the account’s owners take its claims off.');
      }
      await event(tx, ctx, gone, 'released', null);
      await record(activity, row, 'goal.claim_released', { name: row.name });
      await tellCoOwners(tx, activity, row, accountId, 'goal.joint_claim_released', {});
      return this.#one(tx, ctx, goalId);
    });
  }

  /** Priority (G19): every goal you see, highest first. */
  async order(ctx: HouseholdContext, ids: string[]): Promise<void> {
    await this.scope.run(ctx, async (tx, activity) => {
      if (ctx.role === 'viewer') throw problems.forbidden('Viewers can’t change goals.');
      const seen = await tx.select({ id: goals.id }).from(goals).where(isNull(goals.archivedAt));
      if (seen.length !== ids.length || seen.some((g) => !ids.includes(g.id))) {
        throw new Problem(422, 'every_goal', 'List every goal once, in the order you want');
      }
      for (const [position, id] of ids.entries()) {
        await tx.update(goals).set({ position }).where(eq(goals.id, id));
      }
      await activity.record({
        action: 'goal.reordered',
        targetType: 'goal',
        metadata: { goals: ids.length },
        visibleToHousehold: true,
      });
    });
  }

  /**
   * A shortfall's choice (G3, G19): the account's owners take it off fixed claims on goals they
   * see, by as much as it's short and no more.
   */
  async giveWay(
    ctx: HouseholdContext,
    accountId: string,
    take: { goalId: string; amountMinor: number }[],
  ): Promise<void> {
    await this.scope.run(ctx, async (tx, activity) => {
      const [own] = await accountClaimed(tx, accountId);
      if (!own) throw problems.forbidden('Only the account’s owners choose which goal gives way.');
      const short = Math.max(
        0,
        ...(await claimValues(tx))
          .filter((v) => v.account_id === accountId)
          .map((v) => Number(v.short_minor)),
      );
      const total = take.reduce((s, t) => s + t.amountMinor, 0);
      if (short === 0 || total > short) {
        throw new Problem(
          422,
          'more_than_short',
          short === 0 ? 'Nothing’s short on this account' : 'That’s more than it’s short',
        );
      }
      for (const t of take) {
        const [c] = await tx
          .select()
          .from(goalClaims)
          .where(and(eq(goalClaims.goalId, t.goalId), eq(goalClaims.accountId, accountId)));
        if (!c || c.amountMinor === null || c.amountMinor < t.amountMinor) {
          throw new Problem(
            422,
            'not_that_much',
            'A goal gives way from its fixed claim, and no more than it has',
          );
        }
        const left = c.amountMinor - t.amountMinor;
        const [after] =
          left === 0
            ? await tx.delete(goalClaims).where(eq(goalClaims.id, c.id)).returning()
            : await tx
                .update(goalClaims)
                .set({ amountMinor: left })
                .where(eq(goalClaims.id, c.id))
                .returning();
        await event(tx, ctx, c, 'gave_way', left === 0 ? null : after!);
        const goal = await findGoal(tx, t.goalId);
        await record(activity, goal, 'goal.gave_way', {
          name: goal.name,
          amountMinor: t.amountMinor,
        });
      }
    });
  }

  /**
   * Who's put in (#133, G7, G11, D36): each member's contributions to a savings goal you see, from
   * fiscus_goal_contributions() (0117), which gives only what each put in and never the balances
   * or transactions of accounts you can't see. A newer member sees the months from their history
   * window on, and their own (#256).
   */
  async contributions(ctx: HouseholdContext, goalId: string): Promise<GoalContributions> {
    return this.scope.run(ctx, async (tx) => {
      const row = await findGoal(tx, goalId);
      const { budgetMonth } = await householdRanges(tx, ctx.householdId);
      const { rows } =
        row.kind === 'save'
          ? await tx.execute<{ month: string; member_id: string; amount_minor: string }>(
              sql`SELECT * FROM fiscus_goal_contributions(${goalId}::uuid)`,
            )
          : { rows: [] };
      const months = rows.map((r) => ({
        month: r.month,
        memberId: r.member_id,
        amountMinor: Number(r.amount_minor),
      }));
      const byMember = new Map<string, { totalMinor: number; thisMonthMinor: number }>();
      for (const m of months) {
        const t = byMember.get(m.memberId) ?? { totalMinor: 0, thisMonthMinor: 0 };
        t.totalMinor += m.amountMinor;
        if (m.month === budgetMonth) t.thisMonthMinor += m.amountMinor;
        byMember.set(m.memberId, t);
      }
      const members = [...byMember]
        .map(([memberId, t]) => ({ memberId, ...t }))
        .sort((a, b) => b.totalMinor - a.totalMinor || a.memberId.localeCompare(b.memberId));
      return {
        goalId,
        thisMonth: budgetMonth,
        members,
        totalMinor: members.reduce((s, m) => s + m.totalMinor, 0),
        months,
      };
    });
  }

  /**
   * Unclaimed money toward goals (G25, GOAL-10), once you've confirmed what priority suggested:
   * each adds to the goal's fixed claim on the account, or makes one, as setting the claim would
   * (owners only, never beyond what's free, and a joint account's other owners are told). All of
   * them, or none.
   */
  async allocate(
    ctx: HouseholdContext,
    add: { goalId: string; accountId: string; amountMinor: number }[],
  ): Promise<void> {
    await this.scope.run(ctx, async (tx, activity) => {
      if (ctx.role === 'viewer') throw problems.forbidden('Viewers don’t claim accounts.');
      for (const a of add) {
        const row = await findGoal(tx, a.goalId);
        if (row.archivedAt) {
          throw new Problem(
            409,
            'goal_archived',
            `${row.name} is put away`,
            'Bring it back first.',
          );
        }
        if (row.kind === 'pay_down') {
          throw new Problem(422, 'pay_down_no_claims', 'A pay-down goal is its debt, not claims');
        }
        const [existing] = await tx
          .select()
          .from(goalClaims)
          .where(and(eq(goalClaims.goalId, a.goalId), eq(goalClaims.accountId, a.accountId)));
        if (existing && existing.amountMinor === null) {
          throw new Problem(
            422,
            'percent_claim',
            `${row.name} draws on that account by a percentage`,
            'Change its percentage on the goal instead.',
          );
        }
        const amountMinor = (existing?.amountMinor ?? 0) + a.amountMinor;
        await setClaim(tx, ctx, row, a.accountId, { amountMinor });
        await record(activity, row, 'goal.claim_set', { name: row.name, amountMinor });
        await tellCoOwners(tx, activity, row, a.accountId, 'goal.joint_claim_set', { amountMinor });
      }
    });
  }

  /**
   * Takes part of a fixed claim back (the MCP's ReduceGoalAllocation, #206): what's left stays
   * claimed, and taking all of it releases the claim. Owners only, as setting a claim is; the money
   * stays in the account.
   */
  async reduce(
    ctx: HouseholdContext,
    goalId: string,
    accountId: string,
    amountMinor: number,
  ): Promise<Goal> {
    return this.scope.run(ctx, async (tx, activity) => {
      if (ctx.role === 'viewer') throw problems.forbidden('Viewers don’t claim accounts.');
      const row = await findGoal(tx, goalId);
      if (row.archivedAt) {
        throw new Problem(409, 'goal_archived', `${row.name} is put away`, 'Bring it back first.');
      }
      const [existing] = await tx
        .select()
        .from(goalClaims)
        .where(and(eq(goalClaims.goalId, goalId), eq(goalClaims.accountId, accountId)));
      if (!existing) {
        throw new Problem(404, 'no_claim', `${row.name} has nothing from that account`);
      }
      if (existing.amountMinor === null) {
        throw new Problem(
          422,
          'percent_claim',
          `${row.name} draws on that account by a percentage`,
          'Change its percentage on the goal instead.',
        );
      }
      if (amountMinor > existing.amountMinor) {
        throw new Problem(
          422,
          'more_than_claimed',
          'That’s more than the goal has from that account',
          `It has ${existing.amountMinor} (minor units) from it.`,
        );
      }
      const left = existing.amountMinor - amountMinor;
      if (left > 0) {
        await setClaim(tx, ctx, row, accountId, { amountMinor: left });
        await record(activity, row, 'goal.claim_set', { name: row.name, amountMinor: left });
        await tellCoOwners(tx, activity, row, accountId, 'goal.joint_claim_set', {
          amountMinor: left,
        });
      } else {
        const [gone] = await tx
          .delete(goalClaims)
          .where(and(eq(goalClaims.goalId, goalId), eq(goalClaims.accountId, accountId)))
          .returning();
        if (!gone) throw problems.forbidden('Only the account’s owners take its claims off.');
        await event(tx, ctx, gone, 'released', null);
        await record(activity, row, 'goal.claim_released', { name: row.name });
        await tellCoOwners(tx, activity, row, accountId, 'goal.joint_claim_released', {});
      }
      return this.#one(tx, ctx, goalId);
    });
  }

  async #one(tx: Executor, ctx: HouseholdContext, goalId: string): Promise<Goal> {
    const row = await findGoal(tx, goalId);
    const claims = await tx.select().from(goalClaims).where(eq(goalClaims.goalId, goalId));
    const owned = new Set((await ownedAccounts(tx, ctx)).map((a) => a.accountId));
    const { budgetMonth } = await householdRanges(tx, ctx.householdId);
    return present(
      ctx,
      row,
      {
        claims,
        values: await claimValues(tx),
        owned,
        banks: await banksOf(tx, claims),
        debts: row.accountId ? await debtsOf(tx, [row.accountId]) : new Map(),
        month: budgetMonth,
      },
      (await paces(tx, ctx, await householdRanges(tx, ctx.householdId), [row])).get(row.id),
    );
  }

  /**
   * A savings goal up close (#135, #137; walkthrough §3–§4): what it had at each month's end,
   * what moved in and what the market did (G11, G12), its pace (G18), where that leads, and what to
   * change. Whoever sees the goal sees this (GOAL-01/02); a newer member, from their window (#256).
   */
  async progress(ctx: HouseholdContext, goalId: string): Promise<GoalProgress> {
    return this.scope.run(ctx, async (tx) => {
      const goal = await this.#one(tx, ctx, goalId);
      const row = await findGoal(tx, goalId);
      if (goal.kind !== 'save' || goal.archivedAt) throw problems.notFound();
      const ranges = await householdRanges(tx, ctx.householdId);
      const thisMonth = ranges.budgetMonth;
      const now = monthIndex(thisMonth);
      const firstMonth = (await firstMonths(tx, ctx)).get(goalId) ?? thisMonth;
      const window = row.memberId === null ? await windowMonth(tx, ranges.budgetStartDay) : null;
      // From its first month, or the reader's window, and at most ten years back.
      const shownFrom = Math.max(
        monthIndex(firstMonth),
        window ? monthIndex(window) : -Infinity,
        now - 119,
      );
      const months = Array.from({ length: Math.max(0, now - shownFrom + 1) }, (_, i) =>
        monthOf(shownFrom + i),
      );
      const dayOf = (month: string) =>
        month === thisMonth ? ranges.today : monthEnd(month, ranges.budgetStartDay);
      const before = monthOf(shownFrom - 1);
      const known = monthIndex(firstMonth) === shownFrom;
      const claims = await claimsOn(tx, goalId, [
        ...(known ? [] : [dayOf(before)]),
        ...months.map(dayOf),
      ]);
      // Its pace reads three months back, whatever the window: accounts aren't windowed (#256).
      const moved = await movedIn(tx, ctx, ranges, monthOf(Math.min(shownFrom, now - 3)));
      const history = goalHistory({
        // Before its first month it had nothing; before a window, it isn't known.
        before: known ? [] : (claims.get(dayOf(before)) ?? null),
        ends: months.map((month) => ({ month, claims: claims.get(dayOf(month)) ?? [] })),
        moved: new Map(
          [...moved].map(([month, m]) => [
            month,
            m.byGoalAccount.get(goalId) ?? new Map<string, number>(),
          ]),
        ),
        spent: await spentFrom(tx, goalId, ranges.budgetStartDay),
      });
      return goalProgress({
        goalId,
        thisMonth,
        monthFraction: monthFraction(ranges),
        firstMonth,
        targetMinor: goal.targetMinor,
        targetDate: goal.targetDate,
        planMinor: goal.planMinor,
        shortMinor: goal.shortMinor,
        progressMinor: goal.progressMinor,
        months: history,
        moved: movedOf(moved, goalId),
        start: await startOf(tx, row, firstMonth, window, ranges),
        // Its percentage claims grow at its expected rate (G18, #140).
        growingMinor: goal.claims
          .filter((c) => c.percentBps !== null)
          .reduce((s, c) => s + c.valueMinor, 0),
        growthBps: goal.growthBps,
      });
    });
  }
}

const GOAL_IMAGE_BYTES = 200_000;

/** Whether the bytes start as their type's do: JPEG, PNG or WebP. */
function looksLike(data: Buffer, type: string): boolean {
  if (type === 'image/jpeg') return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  if (type === 'image/png') return data.subarray(0, 8).equals(PNG);
  return (
    data.subarray(0, 4).toString('latin1') === 'RIFF' &&
    data.subarray(8, 12).toString('latin1') === 'WEBP'
  );
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Claims left on a goal: ones row-level security kept from being deleted. */
/** A new goal's plan, as its budget line from this month (G16). */
async function startPlan(tx: Executor, row: GoalRow): Promise<void> {
  if (row.planMinor === null) return;
  const { budgetMonth } = await householdRanges(tx, row.householdId);
  // A goal's months are its budget's (G10, #71).
  const month = budgetMonth;
  await setGoalPlan(tx, row, month, row.planMinor, 'future', month, false);
}

async function claimCount(tx: Executor, goalId: string): Promise<number> {
  const [{ n }] = (await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(goalClaims)
    .where(eq(goalClaims.goalId, goalId))) as [{ n: number }];
  return n;
}

/** The bank each claimed account you see syncs from, for its logo (#423). */
async function banksOf(tx: Executor, claims: ClaimRow[]): Promise<Map<string, InstitutionSummary>> {
  const ids = [...new Set(claims.map((c) => c.accountId))];
  const banks = new Map<string, InstitutionSummary>();
  if (!ids.length) return banks;
  for (const b of await tx
    .select({
      accountId: accounts.id,
      id: institutions.id,
      name: institutions.name,
      color: institutions.color,
      hasLogo: sql<boolean>`${institutions.logoPng} IS NOT NULL`,
    })
    .from(accounts)
    .innerJoin(connections, eq(connections.id, accounts.connectionId))
    .innerJoin(
      institutions,
      eq(
        institutions.id,
        // The bank it's at (#613), else its connection's.
        sql`coalesce(${accounts.institutionId}, ${connections.institutionId})`,
      ),
    )
    .where(inArray(accounts.id, ids))) {
    const { accountId, ...bank } = b;
    banks.set(accountId, bank);
  }
  return banks;
}

/**
 * Loans and cards the caller sees (row-level security: someone else's private account isn't
 * there), with what's owed and what the bank says of its rate and minimum, where they see that.
 */
async function debtsOf(tx: Executor, ids?: string[]): Promise<Map<string, Debt>> {
  const rows = await tx
    .select({
      accountId: accounts.id,
      name: accounts.name,
      type: accounts.type,
      visibility: accounts.visibility,
      closedAt: accounts.closedAt,
      id: institutions.id,
      bankName: institutions.name,
      color: institutions.color,
      hasLogo: sql<boolean>`${institutions.logoPng} IS NOT NULL`,
      aprBps: accountLiabilities.aprBps,
      minimumMinor: accountLiabilities.minimumPaymentMinor,
      nextDueDate: accountLiabilities.nextDueDate,
      hasLiability: sql<boolean>`${accountLiabilities.accountId} IS NOT NULL`,
      // Owned by the caller alone: a goal on it starts as theirs (G30).
      yoursAlone: sql<boolean>`coalesce((SELECT array_agg(o.member_id) FROM account_owners o
        WHERE o.account_id = ${accounts.id}) = ARRAY[fiscus_member()], false)`,
    })
    .from(accounts)
    .leftJoin(connections, eq(connections.id, accounts.connectionId))
    .leftJoin(
      institutions,
      eq(
        institutions.id,
        // The bank it's at (#613), else its connection's.
        sql`coalesce(${accounts.institutionId}, ${connections.institutionId})`,
      ),
    )
    .leftJoin(accountLiabilities, eq(accountLiabilities.accountId, accounts.id))
    .where(
      and(inArray(accounts.type, ['credit', 'loan']), ids ? inArray(accounts.id, ids) : undefined),
    )
    .orderBy(asc(accounts.name));
  const balances = new Map<string, number>();
  if (rows.length) {
    for (const b of await tx
      .selectDistinctOn([balanceSnapshots.accountId], {
        accountId: balanceSnapshots.accountId,
        balanceMinor: balanceSnapshots.balanceMinor,
      })
      .from(balanceSnapshots)
      .where(
        inArray(
          balanceSnapshots.accountId,
          rows.map((r) => r.accountId),
        ),
      )
      .orderBy(balanceSnapshots.accountId, desc(balanceSnapshots.asOf))) {
      balances.set(b.accountId, b.balanceMinor);
    }
  }
  return new Map(
    rows.map((r) => [
      r.accountId,
      {
        accountId: r.accountId,
        name: r.name,
        type: r.type as Debt['type'],
        private: r.visibility === 'private',
        yoursAlone: r.yoursAlone,
        closed: r.closedAt !== null,
        // What's owed is negative in Fiscus's sign; a card in credit owes nothing.
        owedMinor: Math.max(0, -(balances.get(r.accountId) ?? 0)),
        institution: r.id
          ? { id: r.id, name: r.bankName!, color: r.color, hasLogo: r.hasLogo }
          : null,
        bank: r.hasLiability
          ? { aprBps: r.aprBps, minimumMinor: r.minimumMinor, nextDueDate: r.nextDueDate }
          : null,
      },
    ]),
  );
}

async function claimValues(tx: Executor): Promise<ClaimValue[]> {
  const { rows } = await tx.execute<ClaimValue & Record<string, unknown>>(
    sql`SELECT * FROM fiscus_goal_claim_values()`,
  );
  return rows;
}

async function accountClaimed(tx: Executor, accountId: string) {
  const { rows } = await tx.execute<{
    balance_minor: string;
    fixed_minor: string;
    percent_bps: number;
  }>(sql`SELECT * FROM fiscus_account_claimed(${accountId}::uuid)`);
  return rows.map((r) => ({
    balance: Number(r.balance_minor),
    fixed: Number(r.fixed_minor),
    percentBps: r.percent_bps,
  }));
}

/** What claims take of a balance: fixed amounts, then percentages of it, never more than it. */
const claimedOf = (balance: number, fixed: number, percentBps: number) =>
  Math.min(balance, fixed + Math.floor((balance * percentBps) / 10_000));

/** Accounts you own that savings goals can draw on: bank and investment accounts, open. */
async function ownedAccounts(tx: Executor, ctx: HouseholdContext): Promise<GoalAccount[]> {
  const rows = await tx
    .select({
      id: accounts.id,
      name: accounts.name,
      type: accounts.type,
      subtype: accounts.subtype,
    })
    .from(accounts)
    .innerJoin(
      accountOwners,
      and(eq(accountOwners.accountId, accounts.id), eq(accountOwners.memberId, ctx.memberId)),
    )
    .where(and(isNull(accounts.closedAt), inArray(accounts.type, ['depository', 'investment'])))
    .orderBy(asc(accounts.name));
  const out: GoalAccount[] = [];
  for (const r of rows) {
    const [c] = await accountClaimed(tx, r.id);
    if (!c) continue;
    const claimed = claimedOf(c.balance, c.fixed, c.percentBps);
    out.push({
      accountId: r.id,
      name: r.name,
      type: r.type as GoalAccount['type'],
      subtype: r.subtype,
      balanceMinor: c.balance,
      claimedMinor: claimed,
      unclaimedMinor: Math.max(0, c.balance - claimed),
    });
  }
  return out;
}

/**
 * Sets a goal's claim on an account (G2), keeping its history (G17). Only an owner can (the
 * database refuses anyone else, G7), on a bank or investment account, and never beyond the
 * balance less every other goal's claims (G3).
 */
async function setClaim(
  tx: Executor,
  ctx: HouseholdContext,
  goal: GoalRow,
  accountId: string,
  claim: ClaimInput,
): Promise<void> {
  const [own] = await accountClaimed(tx, accountId);
  const [account] = own
    ? await tx
        .select({ name: accounts.name, type: accounts.type, closedAt: accounts.closedAt })
        .from(accounts)
        .where(eq(accounts.id, accountId))
    : [];
  if (!own || !account) {
    throw problems.forbidden('Only an account’s owners can claim it for a goal.');
  }
  if ((account.type !== 'depository' && account.type !== 'investment') || account.closedAt) {
    throw new Problem(
      422,
      'not_a_savings_account',
      'A goal draws on open bank or investment accounts',
    );
  }
  const [existing] = await tx
    .select()
    .from(goalClaims)
    .where(and(eq(goalClaims.goalId, goal.id), eq(goalClaims.accountId, accountId)));
  const fixedOther = own.fixed - (existing?.amountMinor ?? 0);
  const percentOther = own.percentBps - (existing?.percentBps ?? 0);
  const free = own.balance - claimedOf(own.balance, fixedOther, percentOther);
  const wants =
    claim.amountMinor !== undefined
      ? claim.amountMinor
      : Math.floor((own.balance * claim.percentBps!) / 10_000);
  if (wants > free || percentOther + (claim.percentBps ?? 0) > 10_000) {
    const [h] = await tx
      .select({ currency: households.baseCurrency })
      .from(households)
      .where(eq(households.id, ctx.householdId));
    throw new Problem(
      422,
      'claim_too_large',
      'That’s more than the account has free',
      `${account.name} has ${formatMoney(Math.max(0, free), h!.currency)} free for this goal.`,
    );
  }
  const values = { amountMinor: claim.amountMinor ?? null, percentBps: claim.percentBps ?? null };
  const [after] = existing
    ? await tx.update(goalClaims).set(values).where(eq(goalClaims.id, existing.id)).returning()
    : await tx
        .insert(goalClaims)
        .values({ householdId: ctx.householdId, goalId: goal.id, accountId, ...values })
        .returning();
  // Raising a claim earmarks more of what's there (G11); lowering it, or switching, changes it.
  const before = existing
    ? (existing.amountMinor ?? Math.floor((own.balance * existing.percentBps!) / 10_000))
    : 0;
  await event(
    tx,
    ctx,
    existing ?? null,
    !existing || wants > before ? 'earmarked' : 'changed',
    after!,
    {
      accountId,
      goalId: goal.id,
    },
  );
}

async function event(
  tx: Executor,
  ctx: HouseholdContext,
  before: ClaimRow | null,
  reason: (typeof goalClaimEvents.$inferInsert)['reason'],
  after: ClaimRow | null,
  ids?: { accountId: string; goalId: string },
): Promise<void> {
  await tx.insert(goalClaimEvents).values({
    id: uuidv7(),
    householdId: ctx.householdId,
    goalId: ids?.goalId ?? before?.goalId ?? after!.goalId,
    accountId: ids?.accountId ?? before?.accountId ?? after!.accountId,
    reason,
    memberId: ctx.memberId,
    amountBeforeMinor: before?.amountMinor ?? null,
    amountAfterMinor: after?.amountMinor ?? null,
    percentBeforeBps: before?.percentBps ?? null,
    percentAfterBps: after?.percentBps ?? null,
  });
}

/** What presenting goals needs: claims and their worth, and the debts pay-down goals are on. */
interface Context {
  claims: ClaimRow[];
  values: ClaimValue[];
  owned: Set<string>;
  banks: Map<string, InstitutionSummary>;
  debts: Map<string, Debt>;
  month: string;
}

/** A pay-down goal's debt as the caller sees it (G9): the entered rate and minimum first. */
function debtOf(g: GoalRow, debts: Map<string, Debt>): GoalDebt {
  const d = debts.get(g.accountId!);
  const entered = { aprBps: g.aprBps, minimumMinor: g.minimumMinor, dueDay: g.dueDay };
  return {
    accountId: g.accountId!,
    accountName: d?.name ?? null,
    type: d?.type ?? null,
    institution: d?.institution ?? null,
    owedMinor: d ? d.owedMinor : null,
    bank: d?.bank ?? null,
    entered,
    aprBps: entered.aprBps ?? d?.bank?.aprBps ?? null,
    minimumMinor: entered.minimumMinor ?? d?.bank?.minimumMinor ?? null,
  };
}

/** The api's goal: its claims with what they're worth, progress, and what makes its date. */
function present(ctx: HouseholdContext, g: GoalRow, at: Context, extra?: PaceExtra): Goal {
  const { claims, values, owned, banks, month: thisMonth } = at;
  const debt = g.kind === 'pay_down' ? debtOf(g, at.debts) : null;
  const worth = new Map(values.map((v) => [v.claim_id, v]));
  const list: GoalClaim[] = claims
    .filter((c) => c.goalId === g.id)
    .map((c) => {
      const v = worth.get(c.id);
      return {
        accountId: c.accountId,
        accountName: v?.account_name ?? null,
        ownerIds: v?.owner_ids ?? [],
        amountMinor: c.amountMinor,
        percentBps: c.percentBps,
        valueMinor: Number(v?.value_minor ?? 0),
        shortMinor: Number(v?.short_minor ?? 0),
        yours: owned.has(c.accountId),
        institution: banks.get(c.accountId) ?? null,
      };
    });
  // Put away: what it had then. A debt: how far it's come down, never below where it started.
  const progress = g.archivedAt
    ? (g.archivedProgressMinor ?? 0)
    : debt
      ? debt.owedMinor === null
        ? 0
        : Math.max(0, g.targetMinor - debt.owedMinor)
      : list.reduce((s, c) => s + c.valueMinor, 0);
  const done = progress >= g.targetMinor;
  // A fixed claim on an account that's short leaves the goal short too (G3).
  const short = list
    .filter((c) => c.amountMinor !== null)
    .reduce((s, c) => s + Math.min(c.shortMinor, c.amountMinor!), 0);
  // Its percentage claims grow at its expected rate (G18, #140).
  const growth = {
    growingMinor: list.filter((c) => c.percentBps !== null).reduce((s, c) => s + c.valueMinor, 0),
    growthBps: g.growthBps,
  };
  let toMakeDate: number | null = null;
  if (g.targetDate && !done && !g.archivedAt && !debt) {
    const [y, m] = g.targetDate.split('-').map(Number) as [number, number];
    const [ty, tm] = thisMonth.split('-').map(Number) as [number, number];
    const months = (y - ty) * 12 + (m - tm) + 1;
    // Growth alone may get there: then nothing more a month is needed.
    if (months >= 1) {
      toMakeDate =
        planToMake({ ...growth, progressMinor: progress, targetMinor: g.targetMinor }, months) ?? 0;
    }
  }
  const pace: Goal['pace'] = g.archivedAt
    ? { status: done ? 'done' : null, projectedMonth: null, monthsLate: null }
    : debt
      ? debt.owedMinor === null
        ? { status: null, projectedMonth: null, monthsLate: null }
        : debtPace({
            owedMinor: debt.owedMinor,
            aprBps: debt.aprBps,
            minimumMinor: debt.minimumMinor ?? estimatedMinimum(debt.owedMinor),
            planMinor: g.planMinor,
            targetDate: g.targetDate,
            thisMonth,
          })
      : goalPace({
          progressMinor: progress,
          targetMinor: g.targetMinor,
          targetDate: g.targetDate,
          planMinor: g.planMinor,
          shortMinor: short,
          thisMonth,
          ...growth,
          ...extra,
        });
  return {
    id: g.id,
    scope: g.memberId ? 'mine' : 'household',
    kind: g.kind,
    name: g.name,
    targetMinor: g.targetMinor,
    targetDate: g.targetDate,
    planMinor: g.planMinor,
    growthBps: g.growthBps,
    position: g.position,
    progressMinor: progress,
    shortMinor: short,
    toMakeDateMinor: toMakeDate,
    done,
    pace,
    icon: g.icon as Goal['icon'],
    color: g.color,
    imageVersion: g.imageUpdatedAt ? String(g.imageUpdatedAt.getTime()) : null,
    archivedAt: g.archivedAt?.toISOString() ?? null,
    claims: list,
    debt,
    canEdit: canEdit(ctx, g),
    version: g.version,
    createdAt: g.createdAt.toISOString(),
  };
}

/** Accounts below their fixed claims (G3), with what priority suggests giving way (G19). */
function shortfalls(
  rows: GoalRow[],
  claims: ClaimRow[],
  values: ClaimValue[],
  owned: Set<string>,
): GoalShortfall[] {
  const byAccount = new Map<string, ClaimValue>();
  for (const v of values) if (Number(v.short_minor) > 0) byAccount.set(v.account_id, v);
  // Priority is the list's order: position, then the older goal first (positions are per viewer,
  // so two can share one).
  const position = new Map(rows.map((g, i) => [g.id, { ...g, position: i }]));
  return [...byAccount.values()].map((v) => {
    const short = Number(v.short_minor);
    // Lowest priority first: the highest position gives way first.
    const fixed = claims
      .filter(
        (c) => c.accountId === v.account_id && c.amountMinor !== null && position.has(c.goalId),
      )
      .sort((a, b) => position.get(b.goalId)!.position - position.get(a.goalId)!.position);
    const suggestion = takeFromLowest(
      short,
      fixed.map((c) => ({ goalId: c.goalId, amountMinor: c.amountMinor! })),
    );
    return {
      accountId: v.account_id,
      accountName: v.account_name,
      shortMinor: short,
      goals: fixed.map((c) => ({
        goalId: c.goalId,
        name: position.get(c.goalId)!.name,
        amountMinor: c.amountMinor!,
      })),
      suggestion,
      canResolve: owned.has(v.account_id),
    };
  });
}

const canEdit = (ctx: HouseholdContext, g: GoalRow) =>
  ctx.role !== 'viewer' && (g.memberId === null || g.memberId === ctx.memberId);

/** GOAL-03/04: owners and members change the household's goals, you change yours. */
function checkCanEdit(ctx: HouseholdContext, g: GoalRow): void {
  if (!canEdit(ctx, g)) throw problems.forbidden('Viewers can’t change goals.');
}

/** Row-level security hides another member's goal: it's simply not found (G15). */
async function findGoal(tx: Executor, id: string): Promise<GoalRow> {
  const [row] = await tx.select(goalColumns).from(goals).where(eq(goals.id, id));
  if (!row) throw problems.notFound();
  return row;
}

async function activeMembers(tx: Executor, householdId: string): Promise<number> {
  const [{ n }] = (await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(householdMembers)
    .where(
      and(eq(householdMembers.householdId, householdId), isNull(householdMembers.leftAt)),
    )) as [{ n: number }];
  return n;
}

/**
 * A claim on a joint account needs one owner, and the others are told (G7): in the activity of
 * those who see the account, as an account's other changes are. A goal of the claimer's own stays
 * theirs (G15): its co-owners learn only that part of the account is set aside for it.
 */
async function tellCoOwners(
  tx: Executor,
  activity: HouseholdActivity,
  goal: GoalRow,
  accountId: string,
  action: 'goal.joint_claim_set' | 'goal.joint_claim_released',
  claim: ClaimInput,
): Promise<void> {
  const [{ n }] = (await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(accountOwners)
    .where(eq(accountOwners.accountId, accountId))) as [{ n: number }];
  if (n < 2) return;
  await activity.record({
    action,
    targetType: 'account',
    targetId: accountId,
    accountId,
    metadata:
      goal.memberId === null
        ? {
            goalId: goal.id,
            name: goal.name,
            ...(claim.amountMinor !== undefined ? { amountMinor: claim.amountMinor } : {}),
            ...(claim.percentBps !== undefined ? { percentBps: claim.percentBps } : {}),
          }
        : { ownGoal: true },
    visibleToHousehold: true,
  });
}

/** Changes to the household's goals are in its activity; your own goals' are yours. */
async function record(
  activity: HouseholdActivity,
  row: GoalRow,
  action: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await activity.record({
    action,
    targetType: 'goal',
    targetId: row.id,
    metadata,
    visibleToHousehold: row.memberId === null,
  });
}

/**
 * What purchases took from a goal's claims (G6, #139), less what came back, by budget month (G10):
 * from its claims' history, which says what each change was worth (0124).
 */
async function spentFrom(
  tx: Executor,
  goalId: string,
  startDay: number,
): Promise<Map<string, number>> {
  const { rows } = await tx.execute<{ month: string; spent: string }>(sql`
    SELECT fiscus_budget_month_of((e.at AT TIME ZONE h.timezone)::date, ${startDay}::integer) AS month,
      sum(CASE WHEN e.reason = 'spent' THEN e.worth_minor ELSE -e.worth_minor END)::text AS spent
    FROM goal_claim_events e
    JOIN households h ON h.id = e.household_id
    WHERE e.goal_id = ${goalId}::uuid AND e.reason IN ('spent', 'returned')
      AND e.worth_minor IS NOT NULL
    GROUP BY 1`);
  return new Map(rows.map((r) => [r.month, Number(r.spent)]));
}

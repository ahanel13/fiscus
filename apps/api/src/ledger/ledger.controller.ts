// SPDX-License-Identifier: AGPL-3.0-or-later
import { etagFor, parseIfMatch } from '@fiscus/domain';
import {
  type BulkUpdateResult,
  bulkUpdateTransactionsSchema,
  type CashFlow,
  type CashFlowBreakdown,
  cashFlowBreakdownQuerySchema,
  cashFlowQuerySchema,
  type FlowReport,
  flowReportQuerySchema,
  type FlowTotals,
  type Category,
  type CategoryGroup,
  correctionsQuerySchema,
  createCategoryGroupSchema,
  createCategorySchema,
  createTagSchema,
  createTransactionSchema,
  decidePossibleDuplicateSchema,
  type GoalSpendPreview,
  goalSpendSchema,
  deleteCategoryQuerySchema,
  linkTransferPairsSchema,
  linkTransferSchema,
  type LinkTransfersResult,
  unlinkTransferGroupsSchema,
  moveTransactionsSchema,
  type NameCleanup,
  type NameCleanupPreview,
  type PossibleDuplicate,
  type PossibleDuplicateDecision,
  undoNameCleanupSchema,
  noteSchema,
  setAttributionSchema,
  setSplitsSchema,
  type Tag,
  type RangeMeta,
  type ReviewCount,
  type Transaction,
  type TransactionCorrection,
  type TransactionHistoryEntry,
  type TransferReview,
  type TransactionsExport,
  transactionsExportQuerySchema,
  transactionsQuerySchema,
  updateCategoryGroupSchema,
  updateCategorySchema,
  updateTagSchema,
  updateTransactionSchema,
} from '@fiscus/shared';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { Problem } from '../common/problem.js';
import { UuidPipe } from '../common/uuid-pipe.js';
import { ZodPipe } from '../common/zod-pipe.js';
import {
  Household,
  type HouseholdContext,
  HouseholdGuard,
  HouseholdRoles,
} from '../households/household-context.js';
import { CashFlowService } from './cash-flow.service.js';
import { FlowReportService } from './flow-report.service.js';
import { CategoriesService } from './categories.service.js';
import { CorrectionsService } from './corrections.service.js';
import { DuplicatesService } from './duplicates.service.js';
import { TransactionHistoryService } from './history.service.js';
import { TransactionsService } from './transactions.service.js';

const noteKind = z.enum(['shared', 'mine']);

const requireIfMatch = (header: string | undefined) => {
  const version = parseIfMatch(header);
  if (version === undefined) {
    throw new Problem(
      428,
      'precondition_required',
      'Send If-Match with the version you edited',
      'Use the ETag from GET, e.g. If-Match: "v3".',
    );
  }
  return version;
};

/** Categories and tags (CAT-01–04): everyone reads; owners and members change them. */
@Controller('api/v1/households/:householdId')
@UseGuards(HouseholdGuard)
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get('categories')
  async list(@Household() ctx: HouseholdContext): Promise<{ data: CategoryGroup[] }> {
    return { data: await this.categories.list(ctx) };
  }

  @Post('category-groups')
  @HouseholdRoles('owner', 'member')
  async createGroup(
    @Household() ctx: HouseholdContext,
    @Body(new ZodPipe(createCategoryGroupSchema)) body: z.infer<typeof createCategoryGroupSchema>,
  ): Promise<{ data: CategoryGroup }> {
    return { data: await this.categories.createGroup(ctx, body) };
  }

  @Patch('category-groups/:groupId')
  @HouseholdRoles('owner', 'member')
  @HttpCode(204)
  async updateGroup(
    @Household() ctx: HouseholdContext,
    @Param('groupId', UuidPipe) groupId: string,
    @Body(new ZodPipe(updateCategoryGroupSchema)) body: z.infer<typeof updateCategoryGroupSchema>,
  ): Promise<void> {
    await this.categories.updateGroup(ctx, groupId, body);
  }

  @Delete('category-groups/:groupId')
  @HouseholdRoles('owner', 'member')
  @HttpCode(204)
  async deleteGroup(
    @Household() ctx: HouseholdContext,
    @Param('groupId', UuidPipe) groupId: string,
  ): Promise<void> {
    await this.categories.deleteGroup(ctx, groupId);
  }

  @Post('categories')
  @HouseholdRoles('owner', 'member')
  async create(
    @Household() ctx: HouseholdContext,
    @Body(new ZodPipe(createCategorySchema)) body: z.infer<typeof createCategorySchema>,
  ): Promise<{ data: Category }> {
    return { data: await this.categories.createCategory(ctx, body) };
  }

  @Patch('categories/:categoryId')
  @HouseholdRoles('owner', 'member')
  async update(
    @Household() ctx: HouseholdContext,
    @Param('categoryId', UuidPipe) categoryId: string,
    @Body(new ZodPipe(updateCategorySchema)) body: z.infer<typeof updateCategorySchema>,
  ): Promise<{ data: Category }> {
    return { data: await this.categories.updateCategory(ctx, categoryId, body) };
  }

  @Delete('categories/:categoryId')
  @HouseholdRoles('owner', 'member')
  async remove(
    @Household() ctx: HouseholdContext,
    @Param('categoryId', UuidPipe) categoryId: string,
    @Query(new ZodPipe(deleteCategoryQuerySchema)) query: z.infer<typeof deleteCategoryQuerySchema>,
  ): Promise<{ data: { moved: number } }> {
    return { data: await this.categories.deleteCategory(ctx, categoryId, query.replaceWith) };
  }

  @Get('tags')
  async listTags(@Household() ctx: HouseholdContext): Promise<{ data: Tag[] }> {
    return { data: await this.categories.listTags(ctx) };
  }

  @Post('tags')
  @HouseholdRoles('owner', 'member')
  async createTag(
    @Household() ctx: HouseholdContext,
    @Body(new ZodPipe(createTagSchema)) body: z.infer<typeof createTagSchema>,
  ): Promise<{ data: Tag }> {
    return { data: await this.categories.createTag(ctx, body) };
  }

  @Patch('tags/:tagId')
  @HouseholdRoles('owner', 'member')
  async updateTag(
    @Household() ctx: HouseholdContext,
    @Param('tagId', UuidPipe) tagId: string,
    @Body(new ZodPipe(updateTagSchema)) body: z.infer<typeof updateTagSchema>,
  ): Promise<{ data: Tag }> {
    return { data: await this.categories.updateTag(ctx, tagId, body) };
  }

  @Delete('tags/:tagId')
  @HouseholdRoles('owner', 'member')
  @HttpCode(204)
  async deleteTag(
    @Household() ctx: HouseholdContext,
    @Param('tagId', UuidPipe) tagId: string,
  ): Promise<void> {
    await this.categories.deleteTag(ctx, tagId);
  }
}

/**
 * Transactions (permissions §4.3–4.5). Invisible transactions answer 404; visible ones you may
 * not change answer 403. Purchases shared with you through attribution never reveal the
 * account they were paid from (F1).
 */
@Controller('api/v1/households/:householdId/transactions')
@UseGuards(HouseholdGuard)
export class TransactionsController {
  constructor(
    private readonly transactions: TransactionsService,
    private readonly history: TransactionHistoryService,
    private readonly duplicates: DuplicatesService,
    private readonly corrections: CorrectionsService,
  ) {}

  @Get()
  async list(
    @Household() ctx: HouseholdContext,
    @Query(new ZodPipe(transactionsQuerySchema)) query: z.infer<typeof transactionsQuerySchema>,
  ): Promise<{
    data: Transaction[];
    meta: {
      nextCursor: string | null;
      scope: 'visible_to_you';
      range: RangeMeta | null;
      totals?: FlowTotals;
    };
  }> {
    const { data, nextCursor, range, totals } = await this.transactions.list(ctx, query);
    return {
      data,
      meta: { nextCursor, scope: 'visible_to_you', range, ...(totals ? { totals } : {}) },
    };
  }

  /** Every page of the list, with names, for a file the browser makes (#162, HH-13). */
  @Get('export')
  async export(
    @Household() ctx: HouseholdContext,
    @Query(new ZodPipe(transactionsExportQuerySchema))
    query: z.infer<typeof transactionsExportQuerySchema>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ data: TransactionsExport }> {
    void reply.header('cache-control', 'no-store');
    return { data: await this.transactions.exportRows(ctx, query) };
  }

  @Post()
  async create(
    @Household() ctx: HouseholdContext,
    @Body(new ZodPipe(createTransactionSchema)) body: z.infer<typeof createTransactionSchema>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ data: Transaction }> {
    const txn = await this.transactions.create(ctx, body);
    void reply.status(201).header('etag', etagFor(txn.version));
    return { data: txn };
  }

  /** Bulk edit: each row is allowed or refused on its own. */
  @Patch()
  async bulk(
    @Household() ctx: HouseholdContext,
    @Body(new ZodPipe(bulkUpdateTransactionsSchema))
    body: z.infer<typeof bulkUpdateTransactionsSchema>,
  ): Promise<{ data: BulkUpdateResult }> {
    return { data: await this.transactions.bulkUpdate(ctx, body) };
  }

  /** TXN-12: move to another account; each row is allowed or refused on its own. */
  @Post('move')
  @HttpCode(200)
  async move(
    @Household() ctx: HouseholdContext,
    @Body(new ZodPipe(moveTransactionsSchema)) body: z.infer<typeof moveTransactionsSchema>,
  ): Promise<{ data: BulkUpdateResult }> {
    return { data: await this.transactions.move(ctx, body) };
  }

  /** #42: names that are still the bank's text, and what cleaning them up would make them. */
  @Get('clean-names')
  async nameCleanupPreview(
    @Household() ctx: HouseholdContext,
  ): Promise<{ data: NameCleanupPreview }> {
    return { data: await this.transactions.nameCleanupPreview(ctx) };
  }

  @Post('clean-names')
  @HttpCode(200)
  async cleanNames(@Household() ctx: HouseholdContext): Promise<{ data: NameCleanup[] }> {
    return { data: await this.transactions.cleanNames(ctx) };
  }

  @Post('clean-names/undo')
  @HttpCode(200)
  async undoCleanNames(
    @Household() ctx: HouseholdContext,
    @Body(new ZodPipe(undoNameCleanupSchema)) body: z.infer<typeof undoNameCleanupSchema>,
  ): Promise<{ data: { restored: number } }> {
    return { data: await this.transactions.undoCleanNames(ctx, body) };
  }

  /**
   * What people and files chose (#528): transactions whose name, category or tags a person or a
   * file set, beside the bank's text, newest first. For suggesting rules.
   */
  @Get('corrections')
  async listCorrections(
    @Household() ctx: HouseholdContext,
    @Query(new ZodPipe(correctionsQuerySchema)) query: z.infer<typeof correctionsQuerySchema>,
  ): Promise<{ data: TransactionCorrection[]; meta: { nextCursor: string | null } }> {
    const { data, nextCursor } = await this.corrections.list(ctx, query);
    return { data, meta: { nextCursor } };
  }

  /** The review queue's size (#44), for the badge on Transactions. */
  @Get('review-count')
  async reviewCount(@Household() ctx: HouseholdContext): Promise<{ data: ReviewCount }> {
    return { data: await this.transactions.reviewCount(ctx) };
  }

  /** Suggested transfer pairs, and transfers with no other side (transfers.md §2). */
  @Get('transfer-review')
  async transferReview(@Household() ctx: HouseholdContext): Promise<{ data: TransferReview }> {
    return { data: await this.transactions.transferReview(ctx) };
  }

  @Post('transfer-review/link-all')
  @HttpCode(200)
  async linkAllTransfers(
    @Household() ctx: HouseholdContext,
  ): Promise<{ data: { linked: number; groups: string[] } }> {
    return { data: await this.transactions.linkAllTransfers(ctx) };
  }

  /** Undoes links made in the review: the transfer groups they made (#332, TXN-08). */
  @Post('transfer-review/unlink')
  @HttpCode(200)
  async unlinkTransferGroups(
    @Household() ctx: HouseholdContext,
    @Body(new ZodPipe(unlinkTransferGroupsSchema)) body: z.infer<typeof unlinkTransferGroupsSchema>,
  ): Promise<{ data: { unlinked: number } }> {
    return { data: await this.transactions.unlinkTransferGroups(ctx, body) };
  }

  /** Links pairs a person confirmed in the review, a group at a time (#332, TXN-08). */
  @Post('transfer-review/link')
  @HttpCode(200)
  async linkTransferPairs(
    @Household() ctx: HouseholdContext,
    @Body(new ZodPipe(linkTransferPairsSchema)) body: z.infer<typeof linkTransferPairsSchema>,
  ): Promise<{ data: LinkTransfersResult }> {
    return { data: await this.transactions.linkTransferPairs(ctx, body) };
  }

  /** Synced transactions that may be ones already here, in accounts you own (D7, #80). */
  @Get('possible-duplicates')
  async possibleDuplicates(
    @Household() ctx: HouseholdContext,
  ): Promise<{ data: PossibleDuplicate[] }> {
    return { data: await this.duplicates.list(ctx) };
  }

  /** "Same transaction" keeps yours, with the bank's id; "Different" adds the bank's. */
  @Post('possible-duplicates/:holdId')
  @HttpCode(200)
  async decidePossibleDuplicate(
    @Household() ctx: HouseholdContext,
    @Param('holdId', UuidPipe) holdId: string,
    @Body(new ZodPipe(decidePossibleDuplicateSchema))
    body: z.infer<typeof decidePossibleDuplicateSchema>,
  ): Promise<{ data: PossibleDuplicateDecision }> {
    return { data: await this.duplicates.decide(ctx, holdId, body) };
  }

  @Get(':transactionId')
  async get(
    @Household() ctx: HouseholdContext,
    @Param('transactionId', UuidPipe) id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ data: Transaction }> {
    const txn = await this.transactions.get(ctx, id);
    void reply.header('etag', etagFor(txn.version));
    return { data: txn };
  }

  @Patch(':transactionId')
  async update(
    @Household() ctx: HouseholdContext,
    @Param('transactionId', UuidPipe) id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body(new ZodPipe(updateTransactionSchema)) body: z.infer<typeof updateTransactionSchema>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ data: Transaction }> {
    const txn = await this.transactions.update(ctx, id, requireIfMatch(ifMatch), body);
    void reply.header('etag', etagFor(txn.version));
    return { data: txn };
  }

  @Delete(':transactionId')
  @HttpCode(204)
  async remove(
    @Household() ctx: HouseholdContext,
    @Param('transactionId', UuidPipe) id: string,
  ): Promise<void> {
    await this.transactions.remove(ctx, id);
  }

  /** Its history, newest first: what you may see of who changed what, and when (TXN-11). */
  @Get(':transactionId/history')
  async listHistory(
    @Household() ctx: HouseholdContext,
    @Param('transactionId', UuidPipe) id: string,
  ): Promise<{ data: TransactionHistoryEntry[] }> {
    return { data: await this.history.list(ctx, id) };
  }

  /** Possible other legs to link it to as a transfer, closest date first (TXN-08). */
  @Get(':transactionId/transfer-candidates')
  async transferCandidates(
    @Household() ctx: HouseholdContext,
    @Param('transactionId', UuidPipe) id: string,
  ): Promise<{ data: Transaction[] }> {
    return { data: await this.transactions.transferCandidates(ctx, id) };
  }

  @Post(':transactionId/transfer')
  @HttpCode(200)
  async linkTransfer(
    @Household() ctx: HouseholdContext,
    @Param('transactionId', UuidPipe) id: string,
    @Body(new ZodPipe(linkTransferSchema)) body: z.infer<typeof linkTransferSchema>,
  ): Promise<{ data: Transaction; meta: { settled: number; groups: string[] } }> {
    const { transaction, settled, groups } = await this.transactions.linkTransfer(ctx, id, body);
    return { data: transaction, meta: { settled, groups } };
  }

  @Delete(':transactionId/transfer')
  @HttpCode(204)
  async unlinkTransfer(
    @Household() ctx: HouseholdContext,
    @Param('transactionId', UuidPipe) id: string,
  ): Promise<void> {
    await this.transactions.unlinkTransfer(ctx, id);
  }

  /** Paid from a savings goal (goals and budgets G6, G20, #139). */
  @Put(':transactionId/goal-spend')
  async spendFromGoal(
    @Household() ctx: HouseholdContext,
    @Param('transactionId', UuidPipe) id: string,
    @Body(new ZodPipe(goalSpendSchema)) body: z.infer<typeof goalSpendSchema>,
  ): Promise<{ data: Transaction }> {
    return { data: await this.transactions.spendFromGoal(ctx, id, body) };
  }

  /** What paying it from a goal would do to the goal's claims, without doing it. */
  @Post(':transactionId/goal-spend/preview')
  @HttpCode(200)
  async previewGoalSpend(
    @Household() ctx: HouseholdContext,
    @Param('transactionId', UuidPipe) id: string,
    @Body(new ZodPipe(goalSpendSchema)) body: z.infer<typeof goalSpendSchema>,
  ): Promise<{ data: GoalSpendPreview }> {
    return { data: await this.transactions.previewGoalSpend(ctx, id, body) };
  }

  @Delete(':transactionId/goal-spend')
  @HttpCode(204)
  async undoGoalSpend(
    @Household() ctx: HouseholdContext,
    @Param('transactionId', UuidPipe) id: string,
  ): Promise<void> {
    await this.transactions.undoGoalSpend(ctx, id);
  }

  @Put(':transactionId/attribution')
  @HttpCode(204)
  async setAttribution(
    @Household() ctx: HouseholdContext,
    @Param('transactionId', UuidPipe) id: string,
    @Body(new ZodPipe(setAttributionSchema)) body: z.infer<typeof setAttributionSchema>,
  ): Promise<void> {
    await this.transactions.setAttribution(ctx, id, body.attribution);
  }

  @Put(':transactionId/splits')
  async setSplits(
    @Household() ctx: HouseholdContext,
    @Param('transactionId', UuidPipe) id: string,
    @Body(new ZodPipe(setSplitsSchema)) body: z.infer<typeof setSplitsSchema>,
  ): Promise<{ data: Transaction[] }> {
    return { data: await this.transactions.setSplits(ctx, id, body) };
  }

  @Delete(':transactionId/splits')
  @HttpCode(204)
  async removeSplits(
    @Household() ctx: HouseholdContext,
    @Param('transactionId', UuidPipe) id: string,
  ): Promise<void> {
    await this.transactions.removeSplits(ctx, id);
  }

  @Put(':transactionId/notes/:kind')
  @HttpCode(204)
  async setNote(
    @Household() ctx: HouseholdContext,
    @Param('transactionId', UuidPipe) id: string,
    @Param('kind', new ZodPipe(noteKind)) kind: 'shared' | 'mine',
    @Body(new ZodPipe(noteSchema)) body: z.infer<typeof noteSchema>,
  ): Promise<void> {
    await this.transactions.setNote(ctx, id, kind, body.body);
  }

  @Delete(':transactionId/notes/:kind')
  @HttpCode(204)
  async deleteNote(
    @Household() ctx: HouseholdContext,
    @Param('transactionId', UuidPipe) id: string,
    @Param('kind', new ZodPipe(noteKind)) kind: 'shared' | 'mine',
  ): Promise<void> {
    await this.transactions.setNote(ctx, id, kind, null);
  }
}

/** Income, spending, and net per period (ADR 0011): the numbers behind cash-flow views. */
@Controller('api/v1/households/:householdId/cash-flow')
@UseGuards(HouseholdGuard)
export class CashFlowController {
  constructor(
    private readonly cashFlow: CashFlowService,
    private readonly flowReports: FlowReportService,
  ) {}

  @Get()
  async get(
    @Household() ctx: HouseholdContext,
    @Query(new ZodPipe(cashFlowQuerySchema)) query: z.infer<typeof cashFlowQuerySchema>,
  ): Promise<{ data: CashFlow; meta: { scope: 'visible_to_you' } }> {
    return { data: await this.cashFlow.get(ctx, query), meta: { scope: 'visible_to_you' } };
  }

  /** Spending or income, by category, merchant, tag or person, and period by period. */
  @Get('report')
  async report(
    @Household() ctx: HouseholdContext,
    @Query(new ZodPipe(flowReportQuerySchema)) query: z.infer<typeof flowReportQuerySchema>,
  ): Promise<{ data: FlowReport; meta: { scope: 'visible_to_you' } }> {
    return { data: await this.flowReports.get(ctx, query), meta: { scope: 'visible_to_you' } };
  }

  /** What made it up, by category or merchant (reports walkthrough §2). */
  @Get('breakdown')
  async breakdown(
    @Household() ctx: HouseholdContext,
    @Query(new ZodPipe(cashFlowBreakdownQuerySchema))
    query: z.infer<typeof cashFlowBreakdownQuerySchema>,
  ): Promise<{ data: CashFlowBreakdown; meta: { scope: 'visible_to_you' } }> {
    return { data: await this.cashFlow.breakdown(ctx, query), meta: { scope: 'visible_to_you' } };
  }
}

// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod';

// Consent requests (ADR 0012 §Departures item 5, #265, budgeting walkthrough D34): asking another
// member to agree to something only they can agree to. Each waits 14 days for an answer; after
// that it has expired, and whoever asked can ask again.

/**
 * What can be asked. A split by income (F4, D19) is answered by agreeing under Shared costs. Taking
 * a joint account along when you move out (ADR 0012 step 3, D37, D41) needs every other owner's
 * agreement, one request each; if they don't agree, the account stays, as it would anyway.
 */
export const CONSENT_REQUEST_KINDS = ['income_split', 'joint_account_transfer'] as const;
export const consentRequestKindSchema = z.enum(CONSENT_REQUEST_KINDS);
export type ConsentRequestKind = z.infer<typeof consentRequestKindSchema>;

export const CONSENT_REQUEST_STATUSES = [
  'pending',
  'accepted',
  'declined',
  'withdrawn',
  'expired',
] as const;
export type ConsentRequestStatus = (typeof CONSENT_REQUEST_STATUSES)[number];

/** How long a request waits for an answer. */
export const CONSENT_REQUEST_DAYS = 14;

export const createConsentRequestSchema = z
  .strictObject({
    kind: consentRequestKindSchema,
    /** Who's asked: another current member who isn't a viewer. */
    memberId: z.uuid(),
    /** The joint account, for a transfer: one you both own. */
    accountId: z.uuid().optional(),
  })
  .refine((r) => (r.kind === 'joint_account_transfer') === (r.accountId !== undefined), {
    message: 'A transfer names its joint account; other requests don’t',
    path: ['accountId'],
  });
export type CreateConsentRequest = z.infer<typeof createConsentRequestSchema>;

/** A request, as everyone in the household sees it. */
export interface ConsentRequest {
  id: string;
  kind: ConsentRequestKind;
  requestedByMemberId: string;
  memberId: string;
  /** The joint account a transfer is for; null for other kinds. */
  accountId: string | null;
  /** `pending` until it's answered, withdrawn, or its 14 days are over. */
  status: ConsentRequestStatus;
  createdAt: string;
  expiresAt: string;
  /** When it stopped being pending. */
  closedAt: string | null;
}

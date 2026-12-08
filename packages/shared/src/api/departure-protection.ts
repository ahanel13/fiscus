// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod';
import { isoDateSchema } from './accounts.js';

// Departure protection (#258, ADR 0012 §Departures item 3, HH-15, budgeting walkthrough D40):
// while a departure is contested, any adult member freezes the household's shared history before
// a day. Everyone sees it; it ends when the departing members have left, when every adult agrees,
// or after 90 days.

/** POST …/departure-protection: the day before which shared history is frozen, and who's leaving. */
export const startDepartureProtectionSchema = z.object({
  frozenBefore: isoDateSchema,
  departingMemberIds: z
    .array(z.uuid())
    .min(1)
    .max(20)
    .refine((a) => new Set(a).size === a.length, 'Each member once'),
});
export type StartDepartureProtection = z.infer<typeof startDepartureProtectionSchema>;

/** GET …/departure-protection: the one in force, or null. */
export interface DepartureProtection {
  id: string;
  frozenBefore: string;
  startedBy: { memberId: string; displayName: string };
  startedAt: string;
  /** When it ends at the latest (90 days after it started). */
  endsAt: string;
  departing: { memberId: string; displayName: string }[];
  /** The adults who've agreed to end it, and those it still waits on. */
  agreed: { memberId: string; displayName: string }[];
  waitingFor: { memberId: string; displayName: string }[];
  /** You're an adult who hasn't agreed yet. */
  canAgree: boolean;
}

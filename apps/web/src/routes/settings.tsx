// SPDX-License-Identifier: AGPL-3.0-or-later
import { type HouseholdMember, MEMBER_COLORS, todayIn } from '@fiscus/shared';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { ArrowRightLeft, Monitor, Plus, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import { SourceLinks } from '../components/About.js';
import { AccessTokensCard, HouseholdTokens } from '../components/AccessTokens.js';
import { PageHeader } from '../components/PageHeader.js';
import { HistoryCheckSettings } from '../components/HistoryCheck.js';
import { OwnershipClaimCard } from '../components/OwnershipClaim.js';
import { CategoriesSettings } from './categories-settings.js';
import { HouseholdGeneral } from './household-general.js';
import { InviteButton, InviteDialog, PendingInvites } from './invites.js';
import { MakeJointOffer } from './make-joint.js';
import { MemberHistory } from './member-history.js';
import { MoveInCard, MoveOutCard } from './move-out.js';
import { DepartureProtectionCard } from '../components/DepartureProtection.js';
import { TransferRequestsCard } from '../components/JointTransfer.js';
import {
  accountsQuery,
  householdQuery,
  meQuery,
  membersQuery,
  sessionsQuery,
} from '../api/queries.js';
import {
  Avatar,
  Badge,
  Button,
  ButtonLink,
  Card,
  DateText,
  Form,
  Radio,
  RadioGroup,
  SegmentedControl,
  TextField,
  toast,
} from '../components/ui.js';
import { BackHome } from './server.js';
import { describeDevice } from '../lib/device.js';
import { visibleSections } from '../lib/nav.js';
import { applyTheme, storedTheme, type ThemePreference } from '../lib/theme.js';

const ROLE_LABELS = { owner: 'Owner', member: 'Member', viewer: 'Viewer' };

const COLOR_NAMES: Record<string, string> = {
  '#2f6fdb': 'Blue',
  '#c2410c': 'Orange',
  '#7c4dcc': 'Violet',
  '#be3d86': 'Magenta',
  '#0e7490': 'Cyan',
  '#6b7d1f': 'Olive',
  '#9a5b34': 'Brown',
  '#5d6f8a': 'Slate',
};

/**
 * How you appear in this household (#51, HH-18): your name and color, shown on everything you
 * pay for or that's for you. Each member has their own color.
 */
function YouInHousehold({
  householdId,
  members,
}: {
  householdId: string;
  members: HouseholdMember[];
}) {
  const me = members.find((m) => m.isYou)!;
  const [name, setName] = useState(me.displayName);
  const [color, setColor] = useState(me.color);
  const queryClient = useQueryClient();
  const changes = {
    ...(name.trim() !== me.displayName ? { displayName: name.trim() } : {}),
    ...(color !== me.color ? { color } : {}),
  };
  const save = useMutation({
    mutationFn: () => api('PATCH', `/api/v1/households/${householdId}/me`, { body: changes }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['households', householdId] });
      toast('Saved.');
    },
    onError: (e) => toast((e as ApiError).title, { tone: 'error' }),
  });
  const takenBy = new Map(members.filter((m) => !m.isYou).map((m) => [m.color, m.displayName]));
  return (
    <Card>
      <h2 className="mb-1 font-semibold">How you appear here</h2>
      <p className="mb-4 text-sm text-muted">
        Your name and color in this household, on what you pay for and what’s for you.
      </p>
      <Form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="flex items-end gap-3">
          <Avatar name={name || me.displayName} color={color} />
          <TextField
            label="Your name here"
            value={name}
            onChange={setName}
            isRequired
            maxLength={80}
            className="flex-1"
          />
        </div>
        <RadioGroup
          label="Your color"
          value={color}
          onChange={setColor}
          orientation="horizontal"
          className="flex-row flex-wrap gap-x-4"
        >
          {MEMBER_COLORS.map((c) => (
            <Radio key={c} value={c} isDisabled={takenBy.has(c)}>
              <span className="flex items-center gap-1.5">
                <span aria-hidden className="size-4 rounded-full" style={{ background: c }} />
                {COLOR_NAMES[c] ?? c}
                {takenBy.has(c) ? <span className="text-muted">({takenBy.get(c)})</span> : null}
              </span>
            </Radio>
          ))}
        </RadioGroup>
        <div className="flex justify-end">
          <Button
            type="submit"
            isPending={save.isPending}
            isDisabled={Object.keys(changes).length === 0 || !name.trim()}
          >
            Save
          </Button>
        </div>
      </Form>
    </Card>
  );
}

/** The sections of household settings, each at its own URL (the walkthrough's F21). */
const SETTINGS_SECTIONS = [
  { to: '/h/$householdId/settings', label: 'General' },
  { to: '/h/$householdId/settings/members', label: 'Members' },
  { to: '/h/$householdId/settings/categories', label: 'Categories' },
  { to: '/h/$householdId/settings/rules', label: 'Rules' },
  // Yours only, whatever your role (bills walkthrough §7, D15).
  { to: '/h/$householdId/settings/notifications', label: 'Notifications' },
  { to: '/h/$householdId/settings/shared-costs', label: 'Shared costs' },
  { to: '/h/$householdId/settings/connections', label: 'Connections' },
] as const;

/** Household settings: the header and the section links; each section renders below. */
export function HouseholdSettingsLayout() {
  const { householdId } = useParams({ strict: false }) as { householdId: string };
  const members = useQuery(membersQuery(householdId)).data ?? [];
  const household = useQuery(householdQuery(householdId)).data;
  // Shared costs only where the household shows them (information architecture §5).
  const shared =
    household !== undefined &&
    visibleSections(household, members.length).some((s) => s.id === 'shared');
  const sections = SETTINGS_SECTIONS.filter((s) => shared || !s.to.endsWith('/shared-costs'));
  return (
    <>
      <PageHeader title="Household settings" showLens={false} members={members} />
      {/* A left sub-nav on a computer (IA §4), a row of links on a phone. */}
      <div className="mx-auto max-w-5xl px-4 py-6 md:grid md:grid-cols-[11rem_minmax(0,1fr)] md:gap-8 md:px-8">
        <nav
          aria-label="Settings sections"
          className="-mx-4 mb-6 flex gap-1 overflow-x-auto border-b border-border px-4 md:mx-0 md:mb-0 md:flex-col md:self-start md:border-0 md:px-0"
        >
          {sections.map((s) => (
            <Link
              key={s.to}
              to={s.to}
              params={{ householdId }}
              activeOptions={{ exact: true, includeSearch: false }}
              className={
                '-mb-px flex min-h-11 shrink-0 items-center border-b-2 border-transparent px-3 text-sm whitespace-nowrap text-muted outline-none transition-colors hover:text-fg ' +
                'aria-[current=page]:border-accent aria-[current=page]:font-medium aria-[current=page]:text-fg ' +
                'md:mb-0 md:min-h-9 md:rounded-md md:border-0 md:hover:bg-surface-2 md:aria-[current=page]:bg-surface-2 ' +
                'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent'
              }
            >
              {s.label}
            </Link>
          ))}
        </nav>
        <div className="max-w-3xl min-w-0 space-y-6">
          <Outlet />
        </div>
      </div>
    </>
  );
}

/** The household's name, currency, how you handle money, and this device's history check. */
export function GeneralSettings() {
  const { householdId } = useParams({ strict: false }) as { householdId: string };
  const household = useSuspenseQuery(householdQuery(householdId)).data;
  const members = useQuery(membersQuery(householdId)).data ?? [];
  return (
    <>
      <HouseholdGeneral
        key={household.version}
        household={household}
        memberCount={members.length}
      />
      <p className="-mt-3 px-1 text-sm text-muted">Your role: {ROLE_LABELS[household.you.role]}</p>
      <MakeJointOffer householdId={householdId} />
      <HistoryCheckSettings householdId={householdId} />
      <OtherHouseholds householdId={householdId} />
    </>
  );
}

/**
 * Switching to another household you're in, or starting a new one: rare, so here rather than on a
 * phone's top bar. A computer also has them in the sidebar's household menu.
 */
function OtherHouseholds({ householdId }: { householdId: string }) {
  const me = useSuspenseQuery(meQuery).data;
  const others = me.memberships.filter((m) => m.householdId !== householdId);
  return (
    <Card>
      <h2 className="mb-1 font-semibold">Other households</h2>
      <p className="mb-4 text-sm text-muted">
        {others.length
          ? 'Switch to another household you’re in, or start a new one.'
          : 'Start another household, kept apart from this one.'}
      </p>
      {others.length ? (
        <ul className="mb-4 divide-y divide-border rounded-lg border border-border">
          {others.map((m) => (
            <li key={m.householdId} className="flex items-center gap-3 px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-medium">{m.householdName}</span>
              <span className="text-xs text-muted capitalize">{m.role}</span>
              <ButtonLink
                variant="secondary"
                size="sm"
                to="/h/$householdId"
                params={{ householdId: m.householdId }}
              >
                <ArrowRightLeft aria-hidden className="size-4" /> Switch
              </ButtonLink>
            </li>
          ))}
        </ul>
      ) : null}
      <ButtonLink variant="secondary" to="/welcome">
        <Plus aria-hidden className="size-4" /> Create household
      </ButtonLink>
    </Card>
  );
}

/** Who's in the household, how you appear to them, and invites. */
/** Requests to take a joint account along (#265, D41), named by the accounts you can see. */
function TransferRequests({ householdId }: { householdId: string }) {
  const accounts = useQuery(accountsQuery(householdId, 'all')).data ?? [];
  return (
    <TransferRequestsCard
      householdId={householdId}
      accountNames={new Map(accounts.map((a) => [a.id, a.name]))}
    />
  );
}

export function MembersSettings() {
  const { householdId } = useParams({ strict: false }) as { householdId: string };
  const household = useSuspenseQuery(householdQuery(householdId)).data;
  const members = useQuery(membersQuery(householdId)).data ?? [];
  const isOwner = household.you.role === 'owner';
  const search = useSearch({ strict: false }) as { invite?: string };
  const navigate = useNavigate();
  // "Invite someone" in the household menu opens this page with ?invite=1.
  const inviteOpen = search.invite === '1' && isOwner;

  return (
    <>
      <Card>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="mr-auto font-semibold">Members</h2>
          {isOwner ? (
            <>
              <InviteButton household={household} />
              {/* From "Invite someone" in the household menu. */}
              <InviteDialog
                household={household}
                isOpen={inviteOpen}
                onOpenChange={(open) => {
                  if (!open) void navigate({ to: '.', search: {}, replace: true });
                }}
              />
            </>
          ) : null}
        </div>
        <ul className="divide-y divide-border">
          {members.map((m) => (
            <li key={m.id} className="flex items-center gap-3 py-2 text-sm">
              <Avatar name={m.displayName} color={m.color} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">
                  {m.displayName}
                  {m.isYou ? ' (you)' : ''}
                </span>
                {m.email ? <span className="block truncate text-muted">{m.email}</span> : null}
                <MemberHistory householdId={householdId} member={m} isOwner={isOwner} />
              </span>
              <Badge tone={m.role === 'owner' ? 'accent' : 'neutral'}>{ROLE_LABELS[m.role]}</Badge>
              {isOwner && !m.isYou ? (
                <ButtonLink
                  size="sm"
                  variant="ghost"
                  to="/h/$householdId/settings/members/$memberId/remove"
                  params={{ householdId, memberId: m.id }}
                  aria-label={`Remove ${m.displayName}`}
                >
                  Remove
                </ButtonLink>
              ) : null}
            </li>
          ))}
        </ul>
        {isOwner ? <PendingInvites household={household} /> : null}
      </Card>
      {isOwner ? <HouseholdTokens householdId={householdId} members={members} /> : null}
      <MoveInCard householdId={householdId} />
      <OwnershipClaimCard householdId={householdId} />
      <DepartureProtectionCard
        householdId={householdId}
        members={members}
        canStart={household.you.role !== 'viewer'}
        today={todayIn(household.timezone)}
      />
      <TransferRequests householdId={householdId} />
      {members.some((m) => m.isYou) ? (
        <YouInHousehold
          key={members.map((m) => `${m.id}:${m.displayName}:${m.color}`).join()}
          householdId={householdId}
          members={members}
        />
      ) : null}
      {members.length > 1 ? <MoveOutCard householdId={householdId} /> : null}
    </>
  );
}

export function CategoriesSettingsPage() {
  const { householdId } = useParams({ strict: false }) as { householdId: string };
  const household = useSuspenseQuery(householdQuery(householdId)).data;
  return <CategoriesSettings householdId={householdId} canEdit={household.you.role !== 'viewer'} />;
}

export function PersonalSettingsPage() {
  const me = useSuspenseQuery(meQuery).data;
  const sessions = useQuery(sessionsQuery);
  const queryClient = useQueryClient();
  const [theme, setTheme] = useState<ThemePreference>(storedTheme);
  const revoke = useMutation({
    mutationFn: (id: string) => api('DELETE', `/api/v1/me/sessions/${id}`),
    onSuccess: () => {
      toast('Signed out that device.');
      void queryClient.invalidateQueries({ queryKey: ['me', 'sessions'] });
    },
  });

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-6 md:px-8 md:py-10">
      <div>
        <BackHome />
        <h1 className="mt-2 text-2xl font-semibold">Personal settings</h1>
      </div>
      <Card>
        <h2 className="mb-3 font-semibold">Profile</h2>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]">
          <dt className="text-muted">Name</dt>
          <dd>{me.displayName}</dd>
          <dt className="text-muted">Email</dt>
          <dd className="break-all">{me.email}</dd>
          {me.isInstanceAdmin ? (
            <>
              <dt className="text-muted">Role</dt>
              <dd>Instance admin</dd>
            </>
          ) : null}
        </dl>
      </Card>
      <Card>
        <h2 className="mb-3 font-semibold">Appearance</h2>
        <h3 className="mb-2 text-sm font-medium">Theme</h3>
        <SegmentedControl
          aria-label="Theme"
          options={[
            { value: 'system', label: 'System' },
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ]}
          value={theme}
          onChange={(t) => (setTheme(t), applyTheme(t))}
        />
      </Card>
      <Card>
        <h2 className="mb-3 font-semibold">Signed-in devices</h2>
        <ul className="divide-y divide-border">
          {(sessions.data ?? []).map((s) => (
            <li key={s.id} className="flex items-center gap-3 py-2 text-sm">
              {/(Android|iOS)$/.test(describeDevice(s.userAgent)) ? (
                <Smartphone aria-hidden className="size-4 shrink-0 text-muted" />
              ) : (
                <Monitor aria-hidden className="size-4 shrink-0 text-muted" />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate" title={s.userAgent ?? undefined}>
                  {describeDevice(s.userAgent)}
                </span>
                <span className="text-xs text-muted">
                  Last active <DateText value={s.lastSeenAt} format="datetime" />
                  {s.ip ? ` · ${s.ip}` : ''}
                </span>
              </span>
              {s.current ? (
                <Badge>This device</Badge>
              ) : (
                <Button
                  variant="danger"
                  size="sm"
                  onPress={() => revoke.mutate(s.id)}
                  isPending={revoke.isPending && revoke.variables === s.id}
                >
                  Sign out
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Card>
      <AccessTokensCard memberships={me.memberships} />
      <Card>
        <h2 className="mb-2 font-semibold">About</h2>
        <SourceLinks size="sm" />
      </Card>
    </div>
  );
}

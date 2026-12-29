// SPDX-License-Identifier: AGPL-3.0-or-later
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useParams, useRouterState } from '@tanstack/react-router';
import { clsx } from 'clsx';
import {
  Check,
  ChevronsUpDown,
  Command as CommandIcon,
  LogOut,
  Keyboard,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Server,
  Settings,
  User,
  UserPlus,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { api } from '../api/client.js';
import { householdQuery, meQuery, membersQuery, reviewCountQuery } from '../api/queries.js';
import { rememberHousehold } from '../lib/last-household.js';
import { storedSidebarOpen, storeSidebarOpen } from '../lib/sidebar.js';
import { GROUP_LABELS, phoneTabs, type Section, sectionPath, visibleSections } from '../lib/nav.js';
import { useShortcuts } from '../lib/shortcuts.js';
import { applyTheme } from '../lib/theme.js';
import { CommandPalette } from './CommandPalette.js';
import { ShellTitleContext } from './shell-title.js';
import { HistoryBanner } from './HistoryCheck.js';
import { OwnershipClaimBanner } from './OwnershipClaim.js';
import { NotificationBell } from './NotificationBell.js';
import {
  Avatar,
  Badge,
  Button,
  Dialog,
  Kbd,
  Menu as ActionMenu,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  TimeZoneProvider,
} from './ui.js';

/** Sidebar + main area on desktop, top bar + bottom tabs on phones (IA §3). */
export function AppShell() {
  const { householdId } = useParams({ strict: false }) as { householdId: string };
  const me = useSuspenseQuery(meQuery).data;
  const household = useSuspenseQuery(householdQuery(householdId)).data;
  const members = useQuery(membersQuery(householdId)).data ?? [];
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // The phone's top bar names the page (PageHeader sets it), else the section it's in.
  const [pageTitle, setPageTitle] = useState<string | null>(null);
  // What waits in the review queue (#44), shown on Transactions. Viewers can't review.
  const toReview =
    useQuery({ ...reviewCountQuery(householdId), enabled: household.you.role !== 'viewer' }).data
      ?.count ?? 0;
  const reviewBadge = (s: Section, className?: string) =>
    s.id === 'transactions' && toReview > 0 ? (
      <Badge tone="accent" className={className}>
        {toReview > 99 ? '99+' : toReview}
        <span className="sr-only"> to review</span>
      </Badge>
    ) : null;

  rememberHousehold(householdId);
  const sections = visibleSections(household, members.length);
  const href = (s: Section) => sectionPath(householdId, s);
  const isActive = (s: Section) =>
    s.path ? pathname.startsWith(href(s)) : pathname === href(s) || pathname === `${href(s)}/`;

  const actions = useMemo(
    () => ({
      go: (to: string) => void navigate({ to }),
      toggleTheme: () =>
        applyTheme(document.documentElement.classList.contains('dark') ? 'light' : 'dark'),
      showShortcuts: () => setHelpOpen(true),
      signOut: async () => {
        await api('POST', '/api/v1/auth/logout').catch(() => undefined);
        queryClient.clear();
        await navigate({ to: '/login' });
      },
    }),
    [navigate, queryClient],
  );
  const shortcutHandlers = useMemo(
    () => ({
      palette: () => setPaletteOpen((o) => !o),
      help: () => setHelpOpen(true),
      jump: (key: string) => {
        const target = sections.find((s) => s.shortcut === key);
        if (target) actions.go(href(target));
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sections, actions],
  );
  useShortcuts(shortcutHandlers);

  // The sidebar (desktop): kept open, or open while pointed at, tabbed into, or a menu from it
  // is open; else icons.
  const [pinned, setPinned] = useState(storedSidebarOpen);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const peekTimer = useRef<number | undefined>(undefined);
  const open = pinned || hovered || focused || menuOpen;

  const groups = [...new Set(sections.map((s) => s.group))];
  const tabs = phoneTabs(household, members.length)
    .map((id) => sections.find((s) => s.id === id))
    .filter((s): s is Section => Boolean(s));

  return (
    <div className="flex h-full print:block print:h-auto">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2"
      >
        Skip to content
      </a>

      {/* Desktop sidebar: icons until you point at it or tab into it, unless it's kept open. The
          space it takes is the collapsed width; opened by hovering, it lies over the page. */}
      <div
        className={clsx('relative hidden shrink-0 md:block print:hidden', pinned ? 'w-64' : 'w-16')}
      >
        <nav
          aria-label="Main"
          data-open={open || undefined}
          onMouseEnter={() => {
            window.clearTimeout(peekTimer.current);
            peekTimer.current = window.setTimeout(() => setHovered(true), 120);
          }}
          onMouseLeave={() => {
            window.clearTimeout(peekTimer.current);
            setHovered(false);
          }}
          // Keyboard focus opens it; a click's focus doesn't, or opening would re-render the link
          // between the press and the release, and the click would be lost.
          onFocus={(e) => {
            if ((e.target as HTMLElement).matches(':focus-visible')) setFocused(true);
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
          }}
          className={clsx(
            'absolute inset-y-0 left-0 z-30 flex flex-col overflow-hidden border-r border-border bg-surface transition-[width] duration-150 ease-out motion-reduce:transition-none',
            open ? 'w-64' : 'w-16',
            open && !pinned && 'shadow-xl',
          )}
        >
          <HouseholdSwitcher
            current={household.name}
            householdId={householdId}
            memberships={me.memberships}
            isOwner={household.you.role === 'owner'}
            collapsed={!open}
            onOpenChange={setMenuOpen}
          />
          {/* Every row is the same height open or not, so nothing moves when it opens. */}
          <div className="mx-3 mb-2">
            <Button
              variant="secondary"
              onPress={() => setPaletteOpen(true)}
              aria-label={open ? undefined : 'Search'}
              className={clsx(
                'font-normal text-muted',
                open ? 'w-full justify-start' : 'w-10 justify-center px-0',
              )}
            >
              <Search aria-hidden className="size-4 shrink-0" />
              {open ? (
                <>
                  Search
                  <kbd aria-hidden className="ml-auto flex items-center text-xs">
                    <CommandIcon className="size-3" />K
                  </kbd>
                </>
              ) : null}
            </Button>
          </div>
          {/* The bell (#130), a row of its own. */}
          <div className="px-3">
            <NotificationBell householdId={householdId} onNavigate={actions.go} row={{ open }} />
          </div>
          <div className="flex-1 space-y-4 overflow-y-auto overflow-x-hidden px-3 py-2">
            {groups.map((g) => (
              <div key={g}>
                {GROUP_LABELS[g] ? (
                  // The label's height either way; collapsed, a line in its place.
                  <p className="relative whitespace-nowrap px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-muted">
                    <span className={open ? undefined : 'invisible'}>{GROUP_LABELS[g]}</span>
                    {open ? null : (
                      <span aria-hidden className="absolute inset-x-2 top-2 h-px bg-border" />
                    )}
                  </p>
                ) : null}
                <ul>
                  {sections
                    .filter((s) => s.group === g)
                    .map((s) => (
                      <li key={s.id}>
                        <Link
                          to={href(s)}
                          aria-current={isActive(s) ? 'page' : undefined}
                          title={open ? undefined : s.label}
                          className={clsx(
                            'relative flex h-8 items-center gap-3 whitespace-nowrap rounded-lg px-3 text-sm',
                            isActive(s)
                              ? 'bg-surface-2 font-medium'
                              : 'text-muted hover:bg-surface-2 hover:text-fg',
                          )}
                        >
                          <s.icon aria-hidden className="size-4 shrink-0" />
                          <span className={open ? undefined : 'sr-only'}>{s.label}</span>
                          {open ? (
                            reviewBadge(s, 'ml-auto')
                          ) : reviewBadge(s, '') ? (
                            // Collapsed: a dot says there's something waiting.
                            <>
                              <span
                                aria-hidden
                                className="absolute top-1 right-1 size-2 rounded-full bg-accent"
                              />
                              <span className="sr-only">, {toReview} to review</span>
                            </>
                          ) : null}
                        </Link>
                      </li>
                    ))}
                </ul>
              </div>
            ))}
          </div>
          <div className="border-t border-border p-3">
            <Link
              to={`/h/${householdId}/settings`}
              title={open ? undefined : 'Household settings'}
              className="flex h-8 items-center gap-3 whitespace-nowrap rounded-lg px-3 text-sm text-muted hover:bg-surface-2 hover:text-fg"
            >
              <Settings aria-hidden className="size-4 shrink-0" />
              <span className={open ? undefined : 'sr-only'}>Household settings</span>
            </Link>
            <UserMenu
              name={me.displayName}
              color={members.find((m) => m.isYou)?.color ?? 'var(--accent)'}
              onSignOut={actions.signOut}
              onTheme={actions.toggleTheme}
              onShortcuts={actions.showShortcuts}
              isAdmin={me.isInstanceAdmin}
              collapsed={!open}
              onOpenChange={setMenuOpen}
            />
            <button
              type="button"
              aria-pressed={pinned}
              onClick={() => {
                storeSidebarOpen(!pinned);
                setPinned(!pinned);
              }}
              title={
                open ? undefined : pinned ? 'Let the sidebar collapse' : 'Keep the sidebar open'
              }
              className="mt-1 flex h-8 w-full items-center gap-3 whitespace-nowrap rounded-lg px-3 text-sm text-muted hover:bg-surface-2 hover:text-fg"
            >
              {pinned ? (
                <PanelLeftClose aria-hidden className="size-4 shrink-0" />
              ) : (
                <PanelLeftOpen aria-hidden className="size-4 shrink-0" />
              )}
              <span className={open ? undefined : 'sr-only'}>
                {pinned ? 'Let it collapse' : 'Keep it open'}
              </span>
            </button>
          </div>
        </nav>
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Phone top bar: the page's name, the bell and Search. Switching households is a rare thing, so
            it's in Household settings rather than taking this space. */}
        <div className="flex items-center gap-2 border-b border-border bg-surface px-4 py-2 md:hidden print:hidden">
          <p aria-hidden className="min-w-0 flex-1 truncate text-lg font-semibold">
            {pageTitle ?? sections.find(isActive)?.label ?? household.name}
          </p>
          <NotificationBell householdId={householdId} onNavigate={actions.go} />
          <Button
            variant="ghost"
            size="icon"
            aria-label="Search"
            onPress={() => setPaletteOpen(true)}
          >
            <Search aria-hidden className="size-5" />
          </Button>
        </div>

        {/* relative: the containing block for anything absolutely positioned inside, so it's
            clipped by this scroll area instead of making the whole page scroll. */}
        <main
          id="main"
          className="relative flex-1 overflow-y-auto pb-20 md:pb-0 print:overflow-visible print:pb-0"
        >
          <TimeZoneProvider timeZone={household.timezone}>
            {/* This device's check of the household's history (#264), on every page. */}
            <HistoryBanner householdId={householdId} />
            {/* A claim to ownership (#267), for the owners and the claimant while it's open. */}
            <OwnershipClaimBanner householdId={householdId} />
            <ShellTitleContext.Provider value={setPageTitle}>
              <Outlet />
            </ShellTitleContext.Provider>
          </TimeZoneProvider>
        </main>

        {/* Phone bottom tabs */}
        <nav
          aria-label="Main"
          className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-border bg-surface md:hidden print:hidden"
        >
          {tabs.map((s) => (
            <Link
              key={s.id}
              to={href(s)}
              aria-current={isActive(s) ? 'page' : undefined}
              className={clsx(
                'flex flex-col items-center gap-0.5 py-2 text-xs',
                isActive(s) ? 'text-accent' : 'text-muted',
              )}
            >
              <span className="relative">
                <s.icon aria-hidden className="size-5" />
                {reviewBadge(s, 'absolute -top-2 left-3 px-1.5 py-0 text-[10px]')}
              </span>
              {s.label.split(' ')[0]}
            </Link>
          ))}
          <Button
            variant="ghost"
            onPress={() => setMoreOpen(true)}
            className="h-auto flex-col gap-0.5 rounded-none py-2 text-xs font-normal text-muted"
          >
            <Menu aria-hidden className="size-5" /> More
          </Button>
        </nav>
      </div>

      <Dialog title="More" variant="sheet" isOpen={moreOpen} onOpenChange={setMoreOpen}>
        {(close) => (
          <ul className="grid grid-cols-3 gap-2">
            {[
              ...sections
                .filter((s) => !tabs.includes(s))
                .map((s) => ({ to: href(s), icon: s.icon, label: s.label })),
              { to: `/h/${householdId}/settings`, icon: Settings, label: 'Settings' },
              { to: '/settings', icon: User, label: 'You' },
              ...(me.isInstanceAdmin ? [{ to: '/server', icon: Server, label: 'Server' }] : []),
            ].map((item) => (
              <li key={item.to}>
                <Link
                  to={item.to}
                  onClick={close}
                  className="flex flex-col items-center gap-1 rounded-lg p-3 text-center text-xs hover:bg-surface-2"
                >
                  <item.icon aria-hidden className="size-5" /> {item.label}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Dialog>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        householdId={householdId}
        sections={sections}
        sectionHref={href}
        memberships={me.memberships}
        isAdmin={me.isInstanceAdmin}
        actions={actions}
      />
      <ShortcutsHelp sections={sections} isOpen={helpOpen} onOpenChange={setHelpOpen} />
    </div>
  );
}

/**
 * The household's name, as a menu in the sidebar: other households to switch to, inviting someone
 * (owners), and creating another household. A phone has these in Household settings.
 */
function HouseholdSwitcher({
  current,
  householdId,
  memberships,
  isOwner,
  collapsed,
  onOpenChange,
}: {
  current: string;
  householdId: string;
  memberships: { householdId: string; householdName: string; role: string }[];
  isOwner: boolean;
  /** The sidebar shows icons only: the household's initial stands in for its name. */
  collapsed: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  return (
    <div className="px-3 pb-2 pt-4">
      <MenuTrigger onOpenChange={onOpenChange}>
        <Button
          variant="ghost"
          aria-label={collapsed ? current : undefined}
          className={clsx('w-full text-left', collapsed ? 'justify-center px-0' : 'justify-start')}
        >
          {collapsed ? (
            <span
              aria-hidden
              className="flex size-7 shrink-0 items-center justify-center rounded-md bg-surface-2 text-sm font-semibold"
            >
              {current.trim().charAt(0).toUpperCase()}
            </span>
          ) : (
            <>
              <span className="flex-1 truncate whitespace-nowrap text-base font-semibold">
                {current}
              </span>
              <ChevronsUpDown aria-hidden className="size-4 shrink-0 text-muted" />
            </>
          )}
        </Button>
        <ActionMenu placement="bottom start" aria-label="Household">
          {memberships.length > 1 ? (
            <>
              {memberships.map((m) => (
                <MenuItem
                  key={m.householdId}
                  href={`/h/${m.householdId}`}
                  textValue={m.householdName}
                >
                  <span className="flex-1 truncate">{m.householdName}</span>
                  <span className="text-xs text-muted capitalize">{m.role}</span>
                  {m.householdId === householdId ? (
                    <Check aria-label="Current household" className="text-accent-text" />
                  ) : null}
                </MenuItem>
              ))}
              <MenuSeparator />
            </>
          ) : null}
          {isOwner ? (
            <MenuItem
              onAction={() =>
                void navigate({
                  to: '/h/$householdId/settings/members',
                  params: { householdId },
                  search: { invite: '1' },
                })
              }
            >
              <UserPlus aria-hidden /> Invite someone
            </MenuItem>
          ) : null}
          <MenuItem href="/welcome">
            <Plus aria-hidden /> Create household
          </MenuItem>
        </ActionMenu>
      </MenuTrigger>
    </div>
  );
}

function UserMenu({
  name,
  color,
  onSignOut,
  onTheme,
  onShortcuts,
  isAdmin,
  collapsed,
  onOpenChange,
}: {
  name: string;
  color: string;
  /** Instance admins also manage the server. */
  isAdmin: boolean;
  onSignOut: () => void;
  onTheme: () => void;
  onShortcuts: () => void;
  /** The sidebar shows icons only: the avatar stands in. */
  collapsed: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <MenuTrigger onOpenChange={onOpenChange}>
      <Button
        variant="ghost"
        aria-label={collapsed ? name : undefined}
        className={clsx(
          'mt-1 w-full font-normal',
          collapsed ? 'justify-center px-0' : 'justify-start',
        )}
      >
        <Avatar name={name} color={color} size="sm" />
        {collapsed ? null : (
          <span className="flex-1 truncate whitespace-nowrap text-left">{name}</span>
        )}
      </Button>
      <ActionMenu placement="top start" aria-label="Account">
        <MenuItem href="/settings">
          <User aria-hidden /> Personal settings
        </MenuItem>
        {isAdmin ? (
          <MenuItem href="/server">
            <Server aria-hidden /> Server
          </MenuItem>
        ) : null}
        <MenuItem onAction={onTheme}>
          <Moon aria-hidden /> Toggle dark mode
        </MenuItem>
        <MenuItem onAction={onShortcuts}>
          <Keyboard aria-hidden /> Keyboard shortcuts
        </MenuItem>
        <MenuSeparator />
        <MenuItem onAction={onSignOut} tone="danger">
          <LogOut aria-hidden /> Sign out
        </MenuItem>
      </ActionMenu>
    </MenuTrigger>
  );
}

function ShortcutsHelp({
  sections,
  isOpen,
  onOpenChange,
}: {
  sections: Section[];
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const rows: [string, string][] = [
    ['⌘K / Ctrl+K', 'Command palette'],
    ['?', 'This help'],
    ...sections
      .filter((s) => s.shortcut)
      .map((s): [string, string] => [`g ${s.shortcut}`, `Go to ${s.label}`]),
  ];
  return (
    <Dialog title="Keyboard shortcuts" size="sm" isOpen={isOpen} onOpenChange={onOpenChange}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        {rows.map(([keys, label]) => (
          <div key={keys} className="contents">
            <dt>
              <Kbd>{keys}</Kbd>
            </dt>
            <dd className="text-muted">{label}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}

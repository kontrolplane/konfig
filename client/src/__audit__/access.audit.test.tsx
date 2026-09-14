import type { ReactElement } from 'react'
import { describe, it } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { Copy } from 'lucide-react'
import { writePage, LONG, type PageCase } from './harness'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SettingsSection } from '@/components/SettingsSection'
import { ApiError, TRANSPORT_STATUS } from '@/lib/api'
import type { Account, Invitation, Member, User } from '@/lib/api/types'
import { AuthContext } from '@/lib/auth-session'
import { userKeys } from '@/features/account/queries'
import { organisationKeys } from '@/features/access/queries'
import { invitationKeys } from '@/features/access/invitations'
import { View as AccessUsers } from '@/features/access/views/users/View'
import { AgentTokenSection } from '@/features/access/components/AgentTokenSection'
import { InvitationsSection } from '@/features/access/components/InvitationsSection'
import { MembersSection } from '@/features/access/components/MembersSection'
import { View as Invite } from '@/features/access/invite/View'

// Writes the access pages to .html for a WebKit render. Not an assertion test:
// the output is looked at. See harness.tsx for why.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

// Every row on the members table holds a person's real name and a real address,
// both taken verbatim from a JWT and a signup form. These are the lengths that
// exist: a double-barrelled surname, a role-account alias, and the team
// distribution list that has a seat of its own.
const PEOPLE: Array<[string, string, string]> = [
  ['Ada', 'Lovelace-Hinterberger', LONG.email],
  ['Wilhelmina', 'Schäfer-Oyelaran', 'wilhelmina.schaefer-oyelaran@kontrolplane.example'],
  [
    'Bartholomew',
    'Abernathy-Featherstonehaugh',
    'platform-infrastructure-leads@kontrolplane.example',
  ],
  ['Levi', 'van Noort', 'levi@kontrolplane.example'],
  [
    'Jean-Baptiste',
    'Grenouille de la Fontaine',
    'jean-baptiste.grenouille-de-la-fontaine@eu-central-1.kontrolplane.example',
  ],
  ['', '', 'observability-oncall-rotation-secondary@kontrolplane.example'],
  ['Ravindranath', 'Venkataraghavan', 'ravindranath.venkataraghavan@kontrolplane.example'],
  ['Þórunn', 'Guðmundsdóttir', 'thorunn.gudmundsdottir@kontrolplane.example'],
]

// Two owners, so lockReason lets the owner rows be edited rather than every one
// of them collapsing to the locked badge - which would hide the select + remove
// pair that is the reason for rendering this table wide and narrow.
const ROLE_AT = ['owner', 'owner', 'admin', 'admin', 'member', 'member', 'member', 'member']

const ME = 'u-4' // Levi van Noort: the signed-in owner's own row ('you', no controls)

const members: Member[] = PEOPLE.map(([first, last, email], i) => ({
  user_id: `u-${i + 1}`,
  email,
  first_name: first,
  last_name: last,
  role: ROLE_AT[i] as Member['role'],
  avatar: '',
}))

const me: User = {
  id: ME,
  organisation_id: 'org-1',
  email: 'levi@kontrolplane.example',
  role: 'owner',
  first_name: 'Levi',
  last_name: 'van Noort',
  avatar: '',
}

const ORG = 'Kontrolplane Platform Engineering & Infrastructure Holding GmbH'

const FUTURE = '2026-09-21T08:14:22Z'
const PAST = '2026-09-01T08:14:22Z'

const invitation = (over: Partial<Invitation>): Invitation =>
  ({
    id: crypto.randomUUID(),
    organisation_name: ORG,
    email: LONG.email,
    role: 'member',
    team_id: null,
    team_name: '',
    token: 'inv_9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f9',
    status: 'pending',
    created_at: '2026-09-14T08:14:22Z',
    expires_at: FUTURE,
    ...over,
  }) as Invitation

// Pending, expired, accepted and a status this build has never heard of - the
// last being the one that renders the controlplane's own word inside a badge.
const invitations: Invitation[] = [
  invitation({ email: 'platform-engineering-oncall@kontrolplane.example', role: 'admin' }),
  invitation({
    email: 'jean-baptiste.grenouille-de-la-fontaine@eu-central-1.kontrolplane.example',
    expires_at: PAST,
    team_name: 'platform / observability / edge',
  }),
  invitation({
    email: 'bartholomew.abernathy-featherstonehaugh@kontrolplane.example',
    status: 'accepted',
    role: 'owner',
  }),
  invitation({
    email: 'observability-oncall-rotation-secondary@kontrolplane.example',
    status: 'pending_domain_verification',
  }),
  // And the role column's own version of that: `Role` is the console's
  // narrowing of a bare wire string, so RoleBadge's `max-w-24` cap has to hold
  // against a word this build has never heard of. Without a row like this the
  // three roles we offer are all short and the cap is never exercised.
  invitation({
    email: 'thorunn.gudmundsdottir@kontrolplane.example',
    role: 'platform_owner_delegated' as Invitation['role'],
  }),
]

const TOKEN = 'agt_9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f97c1d0b4e6a3f85d2c9b07e41'

// The users page as /access/organisation composes it: the three shared sections
// plus the agent-token card. That token row is an input and three controls in
// one flex line, which is the widest thing on either access page.
function UsersPage(): ReactElement {
  return <AccessUsers extra={<AgentTokenSection />} />
}

// The invite-link panel, which InviteSection only renders once `link` state is
// set by a successful mutation - and nothing mutates in a static render. So the
// panel is re-mounted here with the class chain copied verbatim out of
// InviteSection, purely to get its geometry in front of a renderer. It is a
// stand-in and has to be kept in step with the source by eye; the alternative
// was a prop on InviteSection that exists only for this file.
function InviteLinkPanel(): ReactElement {
  const link = `https://console.kontrolplane.example/invite/${'inv_9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f97c1d0b4e'}`
  return (
    <SettingsSection title="invite" description="stand-in for InviteSection's link panel.">
      <div className="mt-3 space-y-1.5">
        <Label htmlFor="invite_link">invite link</Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="invite_link"
            readOnly
            value={link}
            className="min-w-0 flex-1 font-mono text-ui"
          />
          <Button type="button" size="sm" variant="outline" aria-label="copy the invite link">
            <Copy aria-hidden />
            copy
          </Button>
        </div>
        <p className="max-w-3xl text-ui text-muted-foreground">
          konfig sends no email. the link <strong>is</strong> the invitation: hand it over yourself,
          on whatever you already trust. it works once, expires in seven days, and revoking it stops
          it immediately.
        </p>
      </div>
    </SettingsSection>
  )
}

const fail = (client: QueryClient, key: readonly unknown[]) =>
  client.prefetchQuery({
    queryKey: key,
    queryFn: () => Promise.reject(new ApiError(TRANSPORT_STATUS, 'unreachable')),
  })

const users: Omit<PageCase, 'name' | 'width'> = {
  path: '/access/organisation',
  component: UsersPage,
  seed: (client) => {
    client.setQueryData(userKeys.current, me)
    client.setQueryData(organisationKeys.members, members)
    client.setQueryData(invitationKeys.all, invitations)
    client.setQueryData(organisationKeys.agentToken, TOKEN)
  },
}

const usersEmpty: Omit<PageCase, 'name' | 'width'> = {
  ...users,
  seed: (client) => {
    client.setQueryData(userKeys.current, me)
    client.setQueryData(organisationKeys.members, [])
    client.setQueryData(invitationKeys.all, [])
    client.setQueryData(organisationKeys.agentToken, TOKEN)
  },
}

const usersFailed: Omit<PageCase, 'name' | 'width'> = {
  ...users,
  seed: async (client) => {
    client.setQueryData(userKeys.current, me)
    await Promise.all([
      fail(client, organisationKeys.members),
      fail(client, invitationKeys.all),
      fail(client, organisationKeys.agentToken),
    ])
  },
}

// The public page renders above the session, so the account is provided
// directly rather than through AuthProvider: there is no cookie to decode here,
// and the signed-in reading is the one holding two long addresses at once.
const account: Account = {
  id: ME,
  organisation_id: 'org-0',
  email: 'levi.van.noort@previous-organisation.kontrolplane.example',
  role: 'owner',
  first_name: 'Levi',
  last_name: 'van Noort',
  avatar: '',
  avatar_color: '',
}

const TOK = 'inv_9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f9'

// A router of its own, like agent-detail's: the page reads
// `useParams({ from: '/invite/$token' })`, a strict lookup that only resolves
// under a route of that id, and the harness's flat tree cannot give the param a
// value.
function invitePage(
  name: string,
  width: number | undefined,
  signedIn: boolean,
  seed: (client: QueryClient) => void | Promise<void>,
): PageCase {
  const rootRoute = createRootRoute()
  const inner = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/invite/$token', component: Invite }),
      createRoute({ getParentRoute: () => rootRoute, path: '/login' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/' }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/invite/${TOK}`] }),
  })

  return {
    name,
    width,
    path: '/',
    seed: async (client) => {
      await seed(client)
      await inner.load()
    },
    component: () => (
      <AuthContext.Provider
        value={{
          account: signedIn ? account : null,
          isAuthenticated: signedIn,
          logout: () => Promise.resolve(),
          refresh: () => {},
        }}
      >
        <RouterProvider router={inner} />
      </AuthContext.Provider>
    ),
  }
}

const preview = (over: Partial<Invitation>) => (client: QueryClient) =>
  client.setQueryData(
    invitationKeys.preview(TOK),
    invitation({
      email: 'jean-baptiste.grenouille-de-la-fontaine@eu-central-1.kontrolplane.example',
      team_name: 'platform / observability / edge',
      ...over,
    }),
  )

const previewFails = (error: ApiError) => (client: QueryClient) =>
  client.prefetchQuery({
    queryKey: invitationKeys.preview(TOK),
    queryFn: () => Promise.reject(error),
  })

// Both widths for every case. For the centred invite column the harness's
// `width` is the only way to squeeze it at all, since the column is `max-w-sm`
// and never claims the page's width.
const WIDTHS: Array<[string, number | undefined]> = [
  ['desktop', undefined],
  ['narrow', 560],
]

function pages(name: string, page: Omit<PageCase, 'name' | 'width'>) {
  describe(name, () => {
    it.each(WIDTHS)(`writes ${name}-%s`, async (suffix, width) => {
      await writePage({ ...page, name: `${name}-${suffix as string}`, width }, OUT)
    })
  })
}

// 360 as well, and it is the width that matters for this page: the column is
// `max-w-sm` (~345px), so a 560px container does not squeeze it at all and the
// desktop and narrow renders are the same picture. 360 minus the frame's p-6 is
// the first width at which the measure is the container rather than the cap.
const INVITE_WIDTHS: Array<[string, number | undefined]> = [...WIDTHS, ['360', 360]]

function invites(
  name: string,
  signedIn: boolean,
  seed: (client: QueryClient) => void | Promise<void>,
) {
  describe(name, () => {
    it.each(INVITE_WIDTHS)(`writes ${name}-%s`, async (suffix, width) => {
      await writePage(invitePage(`${name}-${suffix as string}`, width, signedIn, seed), OUT)
    })
  })
}

// The whole page, and then each section on its own. Both are needed because
// `qlmanage -t -s 1300` writes a 1300x1300 image: a page taller than that is
// cropped at the bottom, and the full-page render alone showed the invitations
// table and the token row as blank space that looked like nothing was there.
pages('access-users', users)
pages('access-users-empty', usersEmpty)
pages('access-users-failed', usersFailed)

pages('access-members', { ...users, component: MembersSection })
pages('access-members-empty', { ...usersEmpty, component: MembersSection })
pages('access-members-failed', { ...usersFailed, component: MembersSection })

pages('access-invitations', { ...users, component: InvitationsSection })
pages('access-invitations-empty', { ...usersEmpty, component: InvitationsSection })
pages('access-invitations-failed', { ...usersFailed, component: InvitationsSection })

pages('access-token', { ...users, component: AgentTokenSection })
pages('access-token-failed', { ...usersFailed, component: AgentTokenSection })
pages('access-invite-link', { ...users, component: InviteLinkPanel })

invites('invite-pending-out', false, preview({}))
invites('invite-pending-in', true, preview({}))
invites('invite-expired', false, preview({ expires_at: PAST }))
invites('invite-accepted', false, preview({ status: 'accepted' }))
invites('invite-revoked', false, preview({ status: 'revoked' }))
invites(
  'invite-unrecognised',
  false,
  preview({ status: 'pending_domain_verification_by_the_identity_provider' }),
)
invites('invite-not-found', false, previewFails(new ApiError(404, 'invitation not found')))
invites('invite-unreachable', false, previewFails(new ApiError(TRANSPORT_STATUS, 'unreachable')))
invites(
  'invite-unreadable',
  false,
  previewFails(
    new ApiError(422, 'the invitation token could not be decoded: unexpected end of input'),
  ),
)

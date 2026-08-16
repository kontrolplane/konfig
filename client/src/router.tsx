import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
  Outlet,
} from '@tanstack/react-router'
import { currentAccount } from '@/lib/auth'
import { Layout } from '@/components/Layout'
import { Login } from '@/pages/Login'
import { View as DashboardView } from '@/features/dashboard/views/View'
import { View as AgentsView } from '@/features/agents/views/View'
import { Layout as AgentLayout } from '@/features/agents/views/$agentId/Layout'
import { View as AgentOverview } from '@/features/agents/views/$agentId/View'
import { View as AgentTasks } from '@/features/agents/views/$agentId/tasks/View'
import { View as AgentState } from '@/features/agents/views/$agentId/state/View'
import { View as AgentSettings } from '@/features/agents/views/$agentId/settings/View'
// Profiles, values, and modules are read-only in the UI: they are managed as
// code in a git source and reconciled by the controlplane. A list view + a
// full-page detail view each.
import { View as ProfilesView } from '@/features/profiles/views/View'
import { View as ProfileDetailView } from '@/features/profiles/views/Detail'
import { View as ValuesView } from '@/features/values/views/View'
import { View as ValueDetailView } from '@/features/values/views/Detail'
import { View as ModulesView } from '@/features/modules/views/View'
import { View as ModuleDetailView } from '@/features/modules/views/Detail'
import { Layout as AutomationLayout } from '@/features/automation/views/Layout'
import { View as ReactorsView } from '@/features/reactors/views/View'
import { View as ReactorDetailView } from '@/features/reactors/views/Detail'
import { View as OrchestrationsView } from '@/features/orchestrations/views/View'
import { View as OrchestrationDetailView } from '@/features/orchestrations/views/Detail'
import { View as JobsView } from '@/features/jobs/views/View'
import { View as JobDetailView } from '@/features/jobs/views/Detail'
import { View as OrchestrationRunsView } from '@/features/orchestrations/orchestration-runs/View'
import { View as OrchestrationRunDetailView } from '@/features/orchestrations/orchestration-runs/Detail'
import { View as SchedulesView } from '@/features/schedules/views/View'
import { View as ScheduleDetailView } from '@/features/schedules/views/Detail'
import { View as EventsView } from '@/features/events/views/View'
import { View as FilesView } from '@/features/files/views/View'
import { View as SourceView } from '@/features/source/views/View'
import { View as AccessOrganisationView } from '@/features/access/views/organisation/View'
import { View as AccessUsersView } from '@/features/access/views/users/View'
import { View as AuditView } from '@/features/audit/views/View'
import { View as AccountView } from '@/features/account/views/View'
import { View as InviteView } from '@/features/access/invite/View'
import { View as SettingsView } from '@/features/settings/views/View'
import { View as LegalView } from '@/features/legal/views/View'
import { PublicLegalPage } from '@/features/legal/views/LegalDocument'
import { termsDoc, privacyDoc } from '@/features/legal/views/content'
import { NotFound } from '@/pages/NotFound'

// The root is a bare outlet; the app shell + auth gate live in the layout route
// below, so /login and /invite/$token can render outside the shell.
const rootRoute = createRootRoute({ component: () => <Outlet /> })

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: Login,
})

// Public invitation preview: viewable signed-out (prompts sign-in to accept).
const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invite/$token',
  component: InviteView,
})

// Public, pre-auth legal pages linked from the login screen; each document on
// its own standalone page outside the app shell.
const publicTermsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/legal/terms',
  component: () => <PublicLegalPage doc={termsDoc} />,
})
const publicPrivacyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/legal/privacy',
  component: () => <PublicLegalPage doc={privacyDoc} />,
})

// Pathless layout route: gates everything below it on the auth cookie and
// renders the app shell. notFoundComponent keeps the 404 inside the shell for
// signed-in users (signed-out visitors are redirected to login by beforeLoad).
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: () => {
    if (!currentAccount()) throw redirect({ to: '/login' })
  },
  component: Layout,
  notFoundComponent: NotFound,
})

const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/',
  component: DashboardView,
})
// The agents list's filter, carried in the URL.
export interface AgentSearch {
  q?: string
  status?: string
}

export const agentsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/agents',
  component: AgentsView,
  // The filter lives in the URL, so a filtered fleet view is a link: the
  // dashboard can point at the twelve agents that failed rather than at a bare
  // list of a thousand, and a saved view is a bookmark.
  // Every key optional, so a plain <Link to="/agents"> stays valid: a filter is
  // something a link may carry, never something it must.
  validateSearch: (search: Record<string, unknown>): AgentSearch => {
    const parsed: AgentSearch = {}
    if (typeof search.q === 'string' && search.q) parsed.q = search.q
    if (typeof search.status === 'string' && search.status) parsed.status = search.status
    return parsed
  },
})
// Detail is a layout (header + tabs) wrapping route-based tab children.
const agentDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/agents/$agentId',
  component: AgentLayout,
})
const agentOverviewRoute = createRoute({
  getParentRoute: () => agentDetailRoute,
  path: '/',
  component: AgentOverview,
})
const agentTasksRoute = createRoute({
  getParentRoute: () => agentDetailRoute,
  path: 'tasks',
  component: AgentTasks,
})
const agentStateRoute = createRoute({
  getParentRoute: () => agentDetailRoute,
  path: 'state',
  component: AgentState,
})
const agentSettingsRoute = createRoute({
  getParentRoute: () => agentDetailRoute,
  path: 'settings',
  component: AgentSettings,
})
const profilesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/profiles',
  component: ProfilesView,
})
const profileDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/profiles/$profileId',
  component: ProfileDetailView,
})
const valuesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/values',
  component: ValuesView,
})
const valueDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/values/$valueId',
  component: ValueDetailView,
})
const modulesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/modules',
  component: ModulesView,
})
const moduleDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/modules/$moduleId',
  component: ModuleDetailView,
})
// Automation entities keep their list under the /automation tab hub, but each
// opens its own standalone full-page detail (like agents / orchestration runs).
const reactorDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/reactors/$reactorId',
  component: ReactorDetailView,
})
const orchestrationDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/orchestrations/$orchestrationId',
  component: OrchestrationDetailView,
})
const scheduleDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/schedules/$scheduleId',
  component: ScheduleDetailView,
})
// Reactors, orchestrations, and schedules share one "automation" hub with tabs,
// mirroring that they are one runtime-behaviour section declared in git.
const automationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/automation',
  component: AutomationLayout,
})
const automationReactorsRoute = createRoute({
  getParentRoute: () => automationRoute,
  path: '/',
  component: ReactorsView,
})
const automationOrchestrationsRoute = createRoute({
  getParentRoute: () => automationRoute,
  path: 'orchestrations',
  component: OrchestrationsView,
})
const automationSchedulesRoute = createRoute({
  getParentRoute: () => automationRoute,
  path: 'schedules',
  component: SchedulesView,
})
const eventsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/events',
  component: EventsView,
})
const jobsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/jobs',
  component: JobsView,
})
const jobDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/jobs/$jobId',
  component: JobDetailView,
})
const orchestrationRunsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/orchestration-runs',
  component: OrchestrationRunsView,
})
const orchestrationRunDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/orchestration-runs/$runId',
  component: OrchestrationRunDetailView,
})
const sourceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/source',
  component: SourceView,
})
const filesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/files',
  component: FilesView,
})
const accessOrganisationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/access/organisation',
  component: AccessOrganisationView,
})
const accessUsersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/access/users',
  component: AccessUsersView,
})
const auditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/access/audit',
  component: AuditView,
})
const accountRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/account',
  component: AccountView,
})
const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/settings',
  component: SettingsView,
})
const documentationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/documentation',
  // Code-split: the docs page pulls in the syntax highlighter, so it loads in
  // its own chunk and can never take the rest of the app down with it.
  component: lazyRouteComponent(() => import('@/features/documentation/views/View'), 'View'),
})
const legalRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/legal',
  component: LegalView,
})

const routeTree = rootRoute.addChildren([
  loginRoute,
  inviteRoute,
  publicTermsRoute,
  publicPrivacyRoute,
  appRoute.addChildren([
    indexRoute,
    agentsRoute,
    agentDetailRoute.addChildren([
      agentOverviewRoute,
      agentTasksRoute,
      agentStateRoute,
      agentSettingsRoute,
    ]),
    profilesRoute,
    profileDetailRoute,
    valuesRoute,
    valueDetailRoute,
    modulesRoute,
    moduleDetailRoute,
    reactorDetailRoute,
    orchestrationDetailRoute,
    scheduleDetailRoute,
    automationRoute.addChildren([
      automationReactorsRoute,
      automationOrchestrationsRoute,
      automationSchedulesRoute,
    ]),
    jobsRoute,
    jobDetailRoute,
    orchestrationRunsRoute,
    orchestrationRunDetailRoute,
    eventsRoute,
    sourceRoute,
    filesRoute,
    accessOrganisationRoute,
    accessUsersRoute,
    auditRoute,
    accountRoute,
    settingsRoute,
    documentationRoute,
    legalRoute,
  ]),
])

export const router = createRouter({ routeTree })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

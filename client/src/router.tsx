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
import { View as DashboardView } from '@/pages/dashboard/View'
import { View as AgentsView } from '@/pages/agents/View'
import { Layout as AgentLayout } from '@/pages/agents/$agentId/Layout'
import { View as AgentOverview } from '@/pages/agents/$agentId/View'
import { View as AgentTasks } from '@/pages/agents/$agentId/tasks/View'
import { View as AgentState } from '@/pages/agents/$agentId/state/View'
import { View as AgentApply } from '@/pages/agents/$agentId/apply/View'
import { View as AgentRun } from '@/pages/agents/$agentId/run/View'
import { View as AgentSettings } from '@/pages/agents/$agentId/settings/View'
import { View as ProfilesView } from '@/pages/profiles/View'
import { View as ProfileEditView } from '@/pages/profiles/Edit'
import { View as ValuesView } from '@/pages/values/View'
import { View as ValueEditView } from '@/pages/values/Edit'
import { View as ModulesView } from '@/pages/modules/View'
import { View as ModuleEditView } from '@/pages/modules/Edit'
import { View as ReactorsView } from '@/pages/reactors/View'
import { View as ReactorEditView } from '@/pages/reactors/Edit'
import { View as OrchestrationsView } from '@/pages/orchestrations/View'
import { View as OrchestrationEditView } from '@/pages/orchestrations/Edit'
import { View as OrchestrationRunsView } from '@/pages/orchestration-runs/View'
import { View as OrchestrationRunDetailView } from '@/pages/orchestration-runs/Detail'
import { View as SchedulesView } from '@/pages/schedules/View'
import { View as ScheduleEditView } from '@/pages/schedules/Edit'
import { View as EventsView } from '@/pages/events/View'
import { View as FilesView } from '@/pages/files/View'
import { View as AccessOrganisationView } from '@/pages/access/organisation/View'
import { View as AccessTeamsView } from '@/pages/access/teams/View'
import { View as AccessUsersView } from '@/pages/access/users/View'
import { View as AccountView } from '@/pages/account/View'
import { View as InviteView } from '@/pages/invite/View'
import { View as SettingsView } from '@/pages/settings/View'
import { View as LegalView } from '@/pages/legal/View'
import { PublicLegalPage } from '@/pages/legal/LegalDocument'
import { termsDoc, privacyDoc } from '@/pages/legal/content'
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
const agentsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/agents',
  component: AgentsView,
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
const agentApplyRoute = createRoute({
  getParentRoute: () => agentDetailRoute,
  path: 'apply',
  component: AgentApply,
})
const agentRunRoute = createRoute({
  getParentRoute: () => agentDetailRoute,
  path: 'run',
  component: AgentRun,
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
const profileNewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/profiles/new',
  component: ProfileEditView,
})
const profileEditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/profiles/$profileId',
  component: ProfileEditView,
})
const valuesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/values',
  component: ValuesView,
})
const valueNewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/values/new',
  component: ValueEditView,
})
const valueEditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/values/$valueId',
  component: ValueEditView,
})
const modulesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/modules',
  component: ModulesView,
})
const moduleNewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/modules/new',
  component: ModuleEditView,
})
const moduleEditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/modules/$moduleId',
  component: ModuleEditView,
})
const reactorsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/reactors',
  component: ReactorsView,
})
const reactorNewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/reactors/new',
  component: ReactorEditView,
})
const reactorEditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/reactors/$reactorId',
  component: ReactorEditView,
})
const eventsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/events',
  component: EventsView,
})
const orchestrationsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/orchestrations',
  component: OrchestrationsView,
})
const orchestrationNewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/orchestrations/new',
  component: OrchestrationEditView,
})
const orchestrationEditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/orchestrations/$orchestrationId',
  component: OrchestrationEditView,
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
const schedulesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/schedules',
  component: SchedulesView,
})
const scheduleNewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/schedules/new',
  component: ScheduleEditView,
})
const scheduleEditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/schedules/$scheduleId',
  component: ScheduleEditView,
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
const accessTeamsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/access/teams',
  component: AccessTeamsView,
  // `?team=<id>` (e.g. from an agent's team badge) opens and highlights that team.
  validateSearch: (search: Record<string, unknown>): { team?: string } => ({
    team: typeof search.team === 'string' ? search.team : undefined,
  }),
})
const accessUsersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/access/users',
  component: AccessUsersView,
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
  component: lazyRouteComponent(() => import('@/pages/documentation/View'), 'View'),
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
      agentApplyRoute,
      agentRunRoute,
      agentSettingsRoute,
    ]),
    profilesRoute,
    profileNewRoute,
    profileEditRoute,
    valuesRoute,
    valueNewRoute,
    valueEditRoute,
    modulesRoute,
    moduleNewRoute,
    moduleEditRoute,
    reactorsRoute,
    reactorNewRoute,
    reactorEditRoute,
    orchestrationsRoute,
    orchestrationNewRoute,
    orchestrationEditRoute,
    orchestrationRunsRoute,
    orchestrationRunDetailRoute,
    schedulesRoute,
    scheduleNewRoute,
    scheduleEditRoute,
    eventsRoute,
    filesRoute,
    accessOrganisationRoute,
    accessTeamsRoute,
    accessUsersRoute,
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

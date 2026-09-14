// Shared data access for the agent detail tabs. Every tab is a descendant of
// the `/agents/$agentId` route, so it can read the param and the cached agent
// through these hooks without prop-drilling through <Outlet />. The query keys
// + options live in the feature's own factory (src/features/agents/queries.ts);
// the path in this line used to point at src/lib/queries/agents.ts, which the
// feature reorganisation moved and nobody reading this comment could find.
//
// Every hook here returns the whole query result rather than just `data`,
// because the five states are the caller's to branch on: Layout owns
// pending/error/not-found for the shell, and a hook that handed back only the
// entity would leave each tab inferring "loading" from `!data` - which is also
// what a failed request looks like.

import { useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { agentDetailQuery, agentStateQuery, agentTasksQuery } from '@/features/agents/queries'

// The detail route lives under the pathless `app` layout route (id: 'app'),
// which prefixes its children's ids with /app.
export const AGENT_DETAIL_ROUTE = '/app/agents/$agentId'

export function useAgentId() {
  return useParams({ from: AGENT_DETAIL_ROUTE }).agentId
}

export function useAgent() {
  return useQuery(agentDetailQuery(useAgentId()))
}

// Task history, newest first. Polls while the tab is open; see agentTasksQuery.
export function useAgentTasks() {
  return useQuery(agentTasksQuery(useAgentId()))
}

// The desired state currently applied to the agent.
export function useAgentState() {
  return useQuery(agentStateQuery(useAgentId()))
}

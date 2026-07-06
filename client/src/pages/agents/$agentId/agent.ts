// Shared data access for the agent detail tabs. Every tab is a descendant of
// the `/agents/$agentId` route, so it can read the param and the cached agent
// through these hooks without prop-drilling through <Outlet />. The query keys
// + options live in the shared factory (src/lib/queries/agents.ts).

import { useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  agentDetailQuery,
  agentStateQuery,
  agentTasksQuery,
  agentTeamsQuery,
} from '@/lib/queries/agents'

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

// Teams this agent is assigned to.
export function useAgentTeams() {
  return useQuery(agentTeamsQuery(useAgentId()))
}

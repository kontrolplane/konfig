-- An agent enrolment token identifies exactly one organisation: authorizeAgent
-- resolves a presented token to an org and stamps it on the agent, so two orgs
-- sharing a token would admit agents into whichever row the lookup returned
-- first. Make that impossible in the schema. Partial, because a NULL or empty
-- token means "no token issued yet" and any number of orgs may sit there.
CREATE UNIQUE INDEX IF NOT EXISTS organisations_agent_token_key
    ON organisations (agent_token)
    WHERE agent_token IS NOT NULL AND agent_token <> '';

package controlplane

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"strings"

	"github.com/google/uuid"
	"github.com/gorilla/mux"

	"github.com/kontrolplane/konfig/pkg/handlers"
	"github.com/kontrolplane/konfig/pkg/middlewares"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// Agent enrolment: turning one shared organisation token into one credential per
// agent.
//
// The org token used to be the whole story - it proved a host could join, stood
// in for which host it was, and remained the credential on every heartbeat
// afterwards. Anyone holding it could claim an agent id already in the fleet and
// receive that agent's rendered desired state, secrets opened. It is now a
// bootstrap credential: good for enrolling, and for nothing else once an agent
// has an identity of its own.
//
// Compatibility matters here more than in most places, because the alternative
// to a graceful path is a fleet that stops converging. An agent that has never
// enrolled still authorises on the org token exactly as before, so an old agent
// against a new controlplane keeps working; it simply gains an identity the
// first time it runs a version that asks for one.

// acceptanceModeEnv turns on the approval gate. Unset (or anything but
// "manual") auto-accepts, which is the behaviour a fleet already has.
const acceptanceModeEnv = "AGENT_ACCEPTANCE"

// manualAcceptance reports whether enrolments wait for an operator. Off by
// default: konfig's enrolment story is a token an operator hands out
// deliberately, and turning TOFU into a two-step by default would break every
// existing automated install.
func manualAcceptance() bool {
	return strings.EqualFold(strings.TrimSpace(os.Getenv(acceptanceModeEnv)), "manual")
}

// newCredential mints an agent credential: 32 bytes from crypto/rand, base64.
func newCredential() (string, error) {
	buffer := make([]byte, 32)
	if _, err := rand.Read(buffer); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buffer), nil
}

// handleEnrolment answers an agent asking to join.
//
// The refusals are the interesting part. An agent id already enrolled to a
// *different* public key is refused rather than re-issued: that is either a
// second host claiming an identity or an agent that lost its key, and the two
// are indistinguishable from here, so it takes an operator revoking the identity
// to resolve. A matching key is answered with a fresh credential, which is what
// makes a rebuilt-but-same-key host recoverable and a rotation possible.
// The outcome is classified from the reply rather than counted at each return:
// this path has eight exits, and a ninth would otherwise be added silently.
func (cp *Controlplane) handleEnrolment(ctx context.Context, request *types.EnrolRequest) *types.EnrolReply {
	reply := cp.decideEnrolment(ctx, request)
	cp.metrics.observeEnrolment(enrolmentOutcome(reply))
	return reply
}

// enrolmentOutcome names what an enrolment reply did, for the metric.
func enrolmentOutcome(reply *types.EnrolReply) string {
	switch {
	case reply == nil:
		return "refused"
	case reply.Error != "":
		return "refused"
	case reply.Status == types.EnrolmentPending:
		return "pending"
	default:
		return "enrolled"
	}
}

// decideEnrolment answers one enrolment request.
//
// In memory mode there are no organisations, no identities and nothing to enrol
// into, so the agent falls back to its configured token, which is what it did
// before any of this existed. A rejection is deliberately vague: a caller
// probing tokens learns only that this one did not work. An id already enrolled
// under a different key is the impersonation case, and the whole reason
// identity exists. The same key means the same host, so the credential is
// re-issued: a rebuilt host that kept its key, or an agent whose credential
// file was lost, recovers without an operator, and without the org token
// becoming a way in for anyone else.
//
// A new agent is not necessarily a new host. The keypair is generated on first
// boot, so two agent ids presenting the same public key means a golden image,
// snapshot or clone captured /etc/konfig before the agent ever ran. Nothing in
// the schema objects - agent_id is the primary key and public_key carries no
// constraint - so a whole fleet can enrol sharing one private key, which is
// exactly the property per-agent identity exists to provide and, shared,
// silently does not: revoking one host would leave every other host holding its
// key. It is reported rather than refused, deliberately. A fleet already built
// this way is enrolled and working, and refusing here would cut those hosts off
// the next time any of them lost a credential, turning a latent weakness into
// an outage. This makes it visible - in the log, the audit trail and a metric -
// and leaves the decision to revoke with the operator.
func (cp *Controlplane) decideEnrolment(ctx context.Context, request *types.EnrolRequest) *types.EnrolReply {

	if cp.authDB == nil {
		return &types.EnrolReply{Error: "enrolment requires a controlplane with a database"}
	}

	if request.AgentId == "" || request.PublicKey == "" {
		return &types.EnrolReply{Error: "enrolment needs an agent id and a public key", Terminal: true}
	}

	organisationId, err := queries.OrganisationByAgentToken(ctx, cp.authDB, request.Token)
	if err != nil || organisationId == uuid.Nil {
		slog.Warn("refusing enrolment: unrecognised token", slog.String("agent_id", request.AgentId))
		return &types.EnrolReply{Error: "enrolment token not recognised"}
	}

	existing, err := queries.GetAgentIdentity(ctx, cp.authDB, request.AgentId)
	switch {
	case err == nil && existing.PublicKey != request.PublicKey:
		slog.Warn("refusing enrolment: agent id already enrolled with a different key",
			slog.String("agent_id", request.AgentId),
			slog.String("organisation_id", existing.OrganisationId.String()))
		cp.auditor().Machine(ctx, existing.OrganisationId, types.ActorSystem, "enrolment",
			types.AuditAgentApply, request.AgentId,
			map[string]interface{}{"refused": "public key does not match the enrolled identity"})
		return &types.EnrolReply{Error: "agent id is already enrolled with a different key; revoke it first", Terminal: true}

	case err == nil:
		if existing.Status == types.EnrolmentPending {
			return &types.EnrolReply{Status: types.EnrolmentPending}
		}
		credential, err := newCredential()
		if err != nil {
			return &types.EnrolReply{Error: "could not issue a credential"}
		}
		if err := queries.AcceptAgentIdentity(ctx, cp.authDB, request.AgentId, existing.OrganisationId, queries.HashCredential(credential)); err != nil {
			slog.Error("re-issuing agent credential failed", slog.Any("error", err))
			return &types.EnrolReply{Error: "could not issue a credential"}
		}
		slog.Info("agent credential re-issued", slog.String("agent_id", request.AgentId))
		return &types.EnrolReply{Credential: credential, Status: types.EnrolmentAccepted}

	case !errors.Is(err, sql.ErrNoRows):
		slog.Error("reading agent identity failed", slog.Any("error", err))
		return &types.EnrolReply{Error: "could not read the agent identity"}
	}

	cp.reportSharedKey(ctx, organisationId, request)

	status := types.EnrolmentAccepted
	credential := ""
	if manualAcceptance() {
		status = types.EnrolmentPending
	} else {
		if credential, err = newCredential(); err != nil {
			return &types.EnrolReply{Error: "could not issue a credential"}
		}
	}

	hash := ""
	if credential != "" {
		hash = queries.HashCredential(credential)
	}

	if err := queries.EnrolAgent(ctx, cp.authDB, queries.EnrolAgentParams{
		AgentId:        request.AgentId,
		OrganisationId: organisationId,
		PublicKey:      request.PublicKey,
		CredentialHash: hash,
		Status:         status,
	}); err != nil {
		slog.Error("recording agent enrolment failed", slog.Any("error", err))
		return &types.EnrolReply{Error: "could not record the enrolment"}
	}

	cp.auditor().Machine(ctx, organisationId, types.ActorSystem, "enrolment",
		types.AuditAgentApply, request.AgentId,
		map[string]interface{}{"enrolled": status})
	slog.Info("agent enrolled", slog.String("agent_id", request.AgentId), slog.String("status", status))

	return &types.EnrolReply{Credential: credential, Status: status}
}

// identityFor resolves the organisation an agent's presented credential belongs
// to. The second return says whether the agent has an identity at all, so the
// caller can tell "wrong credential" from "never enrolled" - which decides
// whether falling back to the org token is legitimate or a downgrade.
func (cp *Controlplane) identityFor(ctx context.Context, agentId, presented string) (uuid.UUID, bool, bool) {

	if cp.authDB == nil || agentId == "" {
		return uuid.Nil, false, false
	}

	record, err := queries.GetAgentIdentity(ctx, cp.authDB, agentId)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			slog.Error("reading agent identity failed", slog.Any("error", err))
		}
		return uuid.Nil, false, false
	}

	if record.Status != types.EnrolmentAccepted {
		return uuid.Nil, true, false
	}
	if !queries.CredentialMatches(presented, record.CredentialHash) {
		return uuid.Nil, true, false
	}
	return record.OrganisationId, true, true
}

// listEnrolments lists the organisation's agent identities, optionally filtered
// by ?status=pending: the "who is waiting to join" view the acceptance gate
// needs, and the "who has an identity" view an operator reviews afterwards.
func (cp *Controlplane) listEnrolments(w http.ResponseWriter, r *http.Request) {

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())
	if organisationId == uuid.Nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	status := r.URL.Query().Get("status")
	if status != "" && status != types.EnrolmentAccepted && status != types.EnrolmentPending {
		http.Error(w, "status must be accepted or pending", http.StatusBadRequest)
		return
	}

	identities, err := queries.ListAgentIdentities(r.Context(), cp.authDB, organisationId, status)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	handlers.JSON(w, http.StatusOK, identities)
}

// acceptEnrolment approves a pending agent and issues its credential.
//
// The credential is returned **once**, in this response, and never again: only
// its hash is stored. An operator hands it to the host, or - the ordinary path -
// the agent re-enrols and is issued one automatically now that it is accepted.
func (cp *Controlplane) acceptEnrolment(w http.ResponseWriter, r *http.Request) {

	agentId := mux.Vars(r)["id"]

	if !cp.auditor().RequireManager(w, r, types.AuditAgentApply, agentId) {
		return
	}

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())
	if organisationId == uuid.Nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	credential, err := newCredential()
	if err != nil {
		http.Error(w, "could not issue a credential", http.StatusInternalServerError)
		return
	}

	if err := queries.AcceptAgent(r.Context(), cp.authDB, agentId, organisationId, queries.HashCredential(credential)); err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}

	cp.auditor().Request(r, types.AuditAgentApply, agentId, types.AuditSuccess,
		map[string]interface{}{"enrolment": "accepted"})

	handlers.JSON(w, http.StatusOK, map[string]string{
		"agent_id":   agentId,
		"status":     types.EnrolmentAccepted,
		"credential": credential,
	})
}

// revokeEnrolment forgets an agent's identity, so the host must enrol again with
// the organisation's token. This is how one compromised agent is cut off without
// rotating the credential every other agent holds, which is the whole reason the
// org token stopped being that credential.
func (cp *Controlplane) revokeEnrolment(w http.ResponseWriter, r *http.Request) {

	agentId := mux.Vars(r)["id"]

	if !cp.auditor().RequireManager(w, r, types.AuditAgentDelete, agentId) {
		return
	}

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())
	if organisationId == uuid.Nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	if err := queries.RevokeAgentIdentity(r.Context(), cp.authDB, agentId, organisationId); err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}

	cp.auditor().Request(r, types.AuditAgentDelete, agentId, types.AuditSuccess,
		map[string]interface{}{"enrolment": "revoked"})

	w.WriteHeader(http.StatusNoContent)
}

// reportSharedKey records that a host enrolled with a public key another agent
// already holds. See the call site for why this reports rather than refuses.
func (cp *Controlplane) reportSharedKey(ctx context.Context, organisationId uuid.UUID, request *types.EnrolRequest) {

	sharing, err := queries.AgentsSharingPublicKey(ctx, cp.authDB, request.PublicKey, request.AgentId, 5)
	if err != nil {
		slog.Error("checking for a shared agent key failed", slog.Any("error", err))
		return
	}
	if len(sharing) == 0 {
		return
	}

	cp.metrics.observeSharedKey()

	slog.Warn("agent enrolled with a public key another agent already holds",
		slog.String("agent_id", request.AgentId),
		slog.String("shares_with", strings.Join(sharing, ", ")),
		slog.String("cause", "an image or snapshot that captured the agent identity directory before first boot"))

	cp.auditor().Machine(ctx, organisationId, types.ActorSystem, "enrolment",
		types.AuditAgentApply, request.AgentId,
		map[string]interface{}{
			"shared_key_with": sharing,
			"detail": "this host enrolled with a keypair another agent already holds, " +
				"so revoking either one leaves the other holding its key; " +
				"clear the agent identity directory in the image and let each host generate its own",
		})
}

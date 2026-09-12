package queries

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

const orchestrationColumns = `id, organisation_id, name, steps, created_at, updated_at`

// CreateOrchestrationParams carries the fields needed to insert an orchestration.
type CreateOrchestrationParams struct {
	OrganisationId uuid.UUID
	Name           string
	Steps          []types.Step
}

// CreateOrchestration inserts an orchestration and returns its id.
func CreateOrchestration(ctx context.Context, db *sql.DB, args CreateOrchestrationParams) (uuid.UUID, error) {

	steps, err := marshalSteps(args.Steps)
	if err != nil {
		return uuid.Nil, err
	}

	var id uuid.UUID
	err = db.QueryRowContext(ctx,
		`INSERT INTO orchestrations (organisation_id, name, steps) VALUES ($1, $2, $3) RETURNING id;`,
		args.OrganisationId, args.Name, steps,
	).Scan(&id)
	if err != nil {
		return uuid.Nil, fmt.Errorf("inserting orchestration: %w", err)
	}

	return id, nil
}

func marshalSteps(steps []types.Step) ([]byte, error) {
	if steps == nil {
		steps = []types.Step{}
	}
	return json.Marshal(steps)
}

// GetOrchestration returns the orchestration with the given id within the org.
func GetOrchestration(ctx context.Context, db *sql.DB, id uuid.UUID, organisationId uuid.UUID) (types.Orchestration, error) {

	row := db.QueryRowContext(ctx, `SELECT `+orchestrationColumns+` FROM orchestrations WHERE id = $1 AND organisation_id = $2 LIMIT 1;`, id, organisationId)

	orchestration, err := scanOrchestration(row)
	if errors.Is(err, sql.ErrNoRows) {
		return types.Orchestration{}, fmt.Errorf("orchestration not found")
	}
	return orchestration, err
}

// ListOrchestrations returns the org's orchestrations ordered by name.
func ListOrchestrations(ctx context.Context, db *sql.DB, organisationId uuid.UUID) ([]types.Orchestration, error) {

	rows, err := db.QueryContext(ctx, `SELECT `+orchestrationColumns+` FROM orchestrations WHERE organisation_id = $1 ORDER BY name ASC;`, organisationId)
	if err != nil {
		return nil, fmt.Errorf("listing orchestrations: %w", err)
	}
	defer rows.Close()

	orchestrations := []types.Orchestration{}
	for rows.Next() {
		orchestration, err := scanOrchestration(rows)
		if err != nil {
			return nil, err
		}
		orchestrations = append(orchestrations, orchestration)
	}

	return orchestrations, rows.Err()
}

// UpdateOrchestration replaces an orchestration's mutable fields, scoped to the org.
func UpdateOrchestration(ctx context.Context, db *sql.DB, id uuid.UUID, organisationId uuid.UUID, name string, steps []types.Step) error {

	encodedSteps, err := marshalSteps(steps)
	if err != nil {
		return err
	}

	result, err := db.ExecContext(ctx,
		`UPDATE orchestrations SET name = $3, steps = $4, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND organisation_id = $2;`,
		id, organisationId, name, encodedSteps,
	)
	if err != nil {
		return fmt.Errorf("updating orchestration: %w", err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return fmt.Errorf("orchestration not found")
	}

	return nil
}

// DeleteOrchestration removes an orchestration from the org.
func DeleteOrchestration(ctx context.Context, db *sql.DB, id uuid.UUID, organisationId uuid.UUID) error {

	result, err := db.ExecContext(ctx, `DELETE FROM orchestrations WHERE id = $1 AND organisation_id = $2;`, id, organisationId)
	if err != nil {
		return fmt.Errorf("deleting orchestration: %w", err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return fmt.Errorf("orchestration not found")
	}

	return nil
}

func scanOrchestration(row rowScanner) (types.Orchestration, error) {

	var orchestration types.Orchestration
	var steps []byte

	err := row.Scan(
		&orchestration.Id,
		&orchestration.OrganisationId,
		&orchestration.Name,
		&steps,
		&orchestration.CreatedAt,
		&orchestration.UpdatedAt,
	)
	if err != nil {
		return types.Orchestration{}, err
	}

	if err := json.Unmarshal(steps, &orchestration.Steps); err != nil {
		return types.Orchestration{}, err
	}

	return orchestration, nil
}

const orchestrationRunColumns = `id, organisation_id, orchestration_id, name, status, steps, created_at, updated_at`

// CreateOrchestrationRun inserts a run row and returns its id.
func CreateOrchestrationRun(ctx context.Context, db *sql.DB, run types.OrchestrationRun) (uuid.UUID, error) {

	steps, err := json.Marshal(run.Steps)
	if err != nil {
		return uuid.Nil, err
	}

	var id uuid.UUID
	err = db.QueryRowContext(ctx,
		`INSERT INTO orchestration_runs (organisation_id, orchestration_id, name, status, steps) VALUES ($1, $2, $3, $4, $5) RETURNING id;`,
		run.OrganisationId, run.OrchestrationId, run.Name, run.Status, steps,
	).Scan(&id)
	if err != nil {
		return uuid.Nil, fmt.Errorf("inserting orchestration run: %w", err)
	}

	return id, nil
}

// UpdateOrchestrationRun writes the run's current status and step results.
func UpdateOrchestrationRun(ctx context.Context, db *sql.DB, id uuid.UUID, status types.OrchestrationRunStatus, steps []types.StepResult) error {

	encodedSteps, err := json.Marshal(steps)
	if err != nil {
		return err
	}

	_, err = db.ExecContext(ctx,
		`UPDATE orchestration_runs SET status = $2, steps = $3, updated_at = CURRENT_TIMESTAMP WHERE id = $1;`,
		id, status, encodedSteps,
	)
	if err != nil {
		return fmt.Errorf("updating orchestration run: %w", err)
	}

	return nil
}

// GetOrchestrationRun returns a run within the org.
func GetOrchestrationRun(ctx context.Context, db *sql.DB, id uuid.UUID, organisationId uuid.UUID) (types.OrchestrationRun, error) {

	row := db.QueryRowContext(ctx, `SELECT `+orchestrationRunColumns+` FROM orchestration_runs WHERE id = $1 AND organisation_id = $2 LIMIT 1;`, id, organisationId)

	run, err := scanOrchestrationRun(row)
	if errors.Is(err, sql.ErrNoRows) {
		return types.OrchestrationRun{}, fmt.Errorf("orchestration run not found")
	}
	return run, err
}

// MaxOrchestrationRuns bounds one read of the run history.
//
// This listing had no limit at all, which made it the last unbounded read in the
// layer after tasks and jobs were capped. The table is on the same growth curve
// as those two - 0009's header works through a schedule firing an orchestration
// every few minutes - and RETENTION_DAYS defaults to keeping everything, so
// "every run this organisation has ever recorded" is a number that only goes up.
// Each row also carries a steps blob holding every step's result, so the cost is
// not one row per run but one result set per run.
//
// Newest first and capped, which is the question the endpoint is actually asked.
// Paging it the way ListTasksByAgent is paged would change the response body
// from an array to an envelope, so that is a console change rather than
// something to do quietly here.
const MaxOrchestrationRuns = 500

// ListOrchestrationRuns returns the org's most recent runs, newest first, at
// most MaxOrchestrationRuns of them.
func ListOrchestrationRuns(ctx context.Context, db *sql.DB, organisationId uuid.UUID) ([]types.OrchestrationRun, error) {

	rows, err := db.QueryContext(ctx, `SELECT `+orchestrationRunColumns+` FROM orchestration_runs WHERE organisation_id = $1 ORDER BY created_at DESC LIMIT $2;`, organisationId, MaxOrchestrationRuns)
	if err != nil {
		return nil, fmt.Errorf("listing orchestration runs: %w", err)
	}
	defer rows.Close()

	runs := []types.OrchestrationRun{}
	for rows.Next() {
		run, err := scanOrchestrationRun(rows)
		if err != nil {
			return nil, err
		}
		runs = append(runs, run)
	}

	return runs, rows.Err()
}

func scanOrchestrationRun(row rowScanner) (types.OrchestrationRun, error) {

	var run types.OrchestrationRun
	var steps []byte

	err := row.Scan(
		&run.Id,
		&run.OrganisationId,
		&run.OrchestrationId,
		&run.Name,
		&run.Status,
		&steps,
		&run.CreatedAt,
		&run.UpdatedAt,
	)
	if err != nil {
		return types.OrchestrationRun{}, err
	}

	if err := json.Unmarshal(steps, &run.Steps); err != nil {
		return types.OrchestrationRun{}, err
	}

	return run, nil
}

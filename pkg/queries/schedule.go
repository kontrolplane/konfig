package queries

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

const scheduleColumns = `id, organisation_id, name, cron, kind, target, last_run_at, created_at, updated_at`

// CreateScheduleParams carries the fields needed to insert a schedule.
type CreateScheduleParams struct {
	OrganisationId uuid.UUID
	Name           string
	Cron           string
	Kind           string
	Target         types.ScheduleTarget
}

// CreateSchedule inserts a schedule and returns its id.
func CreateSchedule(db *sql.DB, args CreateScheduleParams) (uuid.UUID, error) {

	target, err := json.Marshal(args.Target)
	if err != nil {
		return uuid.Nil, err
	}

	var id uuid.UUID
	err = db.QueryRow(
		`INSERT INTO schedules (organisation_id, name, cron, kind, target) VALUES ($1, $2, $3, $4, $5) RETURNING id;`,
		args.OrganisationId, args.Name, args.Cron, args.Kind, target,
	).Scan(&id)
	if err != nil {
		return uuid.Nil, fmt.Errorf("inserting schedule: %w", err)
	}

	return id, nil
}

// GetSchedule returns a schedule within the org.
func GetSchedule(db *sql.DB, id uuid.UUID, organisationId uuid.UUID) (types.Schedule, error) {

	row := db.QueryRow(`SELECT `+scheduleColumns+` FROM schedules WHERE id = $1 AND organisation_id = $2 LIMIT 1;`, id, organisationId)

	schedule, err := scanSchedule(row)
	if errors.Is(err, sql.ErrNoRows) {
		return types.Schedule{}, fmt.Errorf("schedule not found")
	}
	return schedule, err
}

// ListSchedules returns the org's schedules ordered by name.
func ListSchedules(db *sql.DB, organisationId uuid.UUID) ([]types.Schedule, error) {

	rows, err := db.Query(`SELECT `+scheduleColumns+` FROM schedules WHERE organisation_id = $1 ORDER BY name ASC;`, organisationId)
	if err != nil {
		return nil, fmt.Errorf("listing schedules: %w", err)
	}
	defer rows.Close()

	return scanSchedules(rows)
}

// ListAllSchedules returns every organisation's schedules, for the scheduler loop.
func ListAllSchedules(db *sql.DB) ([]types.Schedule, error) {

	rows, err := db.Query(`SELECT ` + scheduleColumns + ` FROM schedules;`)
	if err != nil {
		return nil, fmt.Errorf("listing all schedules: %w", err)
	}
	defer rows.Close()

	return scanSchedules(rows)
}

// UpdateScheduleParams carries the fields a schedule update can change.
type UpdateScheduleParams struct {
	Name   string
	Cron   string
	Kind   string
	Target types.ScheduleTarget
}

// UpdateSchedule replaces a schedule's mutable fields, scoped to the org.
func UpdateSchedule(db *sql.DB, id uuid.UUID, organisationId uuid.UUID, args UpdateScheduleParams) error {

	target, err := json.Marshal(args.Target)
	if err != nil {
		return err
	}

	result, err := db.Exec(
		`UPDATE schedules SET name = $3, cron = $4, kind = $5, target = $6, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND organisation_id = $2;`,
		id, organisationId, args.Name, args.Cron, args.Kind, target,
	)
	if err != nil {
		return fmt.Errorf("updating schedule: %w", err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return fmt.Errorf("schedule not found")
	}

	return nil
}

// TouchScheduleLastRun records that a schedule fired at the given time.
func TouchScheduleLastRun(db *sql.DB, id uuid.UUID, when time.Time) error {
	_, err := db.Exec(`UPDATE schedules SET last_run_at = $2 WHERE id = $1;`, id, when)
	if err != nil {
		return fmt.Errorf("touching schedule last run: %w", err)
	}
	return nil
}

// DeleteSchedule removes a schedule from the org.
func DeleteSchedule(db *sql.DB, id uuid.UUID, organisationId uuid.UUID) error {

	result, err := db.Exec(`DELETE FROM schedules WHERE id = $1 AND organisation_id = $2;`, id, organisationId)
	if err != nil {
		return fmt.Errorf("deleting schedule: %w", err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return fmt.Errorf("schedule not found")
	}

	return nil
}

func scanSchedules(rows *sql.Rows) ([]types.Schedule, error) {
	schedules := []types.Schedule{}
	for rows.Next() {
		schedule, err := scanSchedule(rows)
		if err != nil {
			return nil, err
		}
		schedules = append(schedules, schedule)
	}
	return schedules, rows.Err()
}

func scanSchedule(row rowScanner) (types.Schedule, error) {

	var schedule types.Schedule
	var target []byte
	var lastRun sql.NullTime

	err := row.Scan(
		&schedule.Id,
		&schedule.OrganisationId,
		&schedule.Name,
		&schedule.Cron,
		&schedule.Kind,
		&target,
		&lastRun,
		&schedule.CreatedAt,
		&schedule.UpdatedAt,
	)
	if err != nil {
		return types.Schedule{}, err
	}

	if lastRun.Valid {
		schedule.LastRunAt = &lastRun.Time
	}
	if len(target) > 0 {
		if err := json.Unmarshal(target, &schedule.Target); err != nil {
			return types.Schedule{}, err
		}
	}

	return schedule, nil
}

// Package queries holds the SQL access functions for the authentication and
// org/teams/users/invitations backend. Each function takes a context and a
// *sql.DB, and every statement runs through the context variant: the context is
// the request's, so a client that hangs up cancels the query it was waiting on
// rather than leaving it to finish against a pool connection nobody needs.
package queries

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

const getUserQuery = `
SELECT id, organisation_id, email, role,
       COALESCE(first_name, ''), COALESCE(last_name, ''),
       COALESCE(avatar, ''), COALESCE(avatar_color, ''),
       provider, COALESCE(provider_user_id, ''),
       created_at, updated_at
FROM users
WHERE id = $1
LIMIT 1;
`

// GetUser returns the user with the given id.
//
// The error (including sql.ErrNoRows, which the handler turns into a 401)
// is wrapped and returned for the caller to log and classify.
func GetUser(ctx context.Context, db *sql.DB, userId uuid.UUID) (types.User, error) {

	row := db.QueryRowContext(ctx, getUserQuery, userId)

	var user types.User
	err := row.Scan(
		&user.Id,
		&user.OrganisationId,
		&user.Email,
		&user.Role,
		&user.FirstName,
		&user.LastName,
		&user.Avatar,
		&user.AvatarColor,
		&user.Provider,
		&user.ProviderUserId,
		&user.CreatedAt,
		&user.UpdatedAt,
	)
	if err != nil {
		return types.User{}, fmt.Errorf("scanning user: %w", err)
	}

	return user, nil
}

// UpdateUserParams is a partial profile update: a nil field is left untouched,
// so the name form, the avatar control, and the colour picker can each PATCH
// just their own.
type UpdateUserParams struct {
	FirstName   *string `json:"first_name"`
	LastName    *string `json:"last_name"`
	Avatar      *string `json:"avatar"`
	AvatarColor *string `json:"avatar_color"`
}

const updateUserQuery = `
UPDATE users
SET first_name = COALESCE($2, first_name),
    last_name = COALESCE($3, last_name),
    avatar = COALESCE($4, avatar),
    avatar_color = COALESCE($5, avatar_color),
    updated_at = CURRENT_TIMESTAMP
WHERE id = $1
RETURNING id, organisation_id, email, role,
          COALESCE(first_name, ''), COALESCE(last_name, ''),
          COALESCE(avatar, ''), COALESCE(avatar_color, ''),
          provider, COALESCE(provider_user_id, ''),
          created_at, updated_at;
`

// UpdateUser applies a partial profile update (nil fields left untouched) and
// returns the updated user.
func UpdateUser(ctx context.Context, db *sql.DB, userId uuid.UUID, args UpdateUserParams) (types.User, error) {

	row := db.QueryRowContext(ctx, updateUserQuery, userId, args.FirstName, args.LastName, args.Avatar, args.AvatarColor)

	var user types.User
	err := row.Scan(
		&user.Id,
		&user.OrganisationId,
		&user.Email,
		&user.Role,
		&user.FirstName,
		&user.LastName,
		&user.Avatar,
		&user.AvatarColor,
		&user.Provider,
		&user.ProviderUserId,
		&user.CreatedAt,
		&user.UpdatedAt,
	)
	if err != nil {
		return types.User{}, fmt.Errorf("updating user: %w", err)
	}

	return user, nil
}

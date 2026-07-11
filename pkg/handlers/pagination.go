package handlers

import (
	"net/http"
	"strconv"
	"strings"
)

// Pagination is a parsed page request: a 1-indexed page and a bounded limit.
type Pagination struct {
	Page  int
	Limit int
}

// Offset is the SQL OFFSET for this page.
func (p Pagination) Offset() int { return (p.Page - 1) * p.Limit }

// ParsePagination reads ?page= and ?limit= from the request, applying a default
// limit and clamping to sane bounds (page >= 1, 1 <= limit <= max).
func ParsePagination(r *http.Request, defaultLimit, maxLimit int) Pagination {

	pageParam := r.URL.Query().Get("page")
	page := atoiOr(pageParam, 1)
	if page < 1 {
		page = 1
	}

	limitParam := r.URL.Query().Get("limit")
	limit := atoiOr(limitParam, defaultLimit)
	if limit < 1 {
		limit = defaultLimit
	}
	if limit > maxLimit {
		limit = maxLimit
	}

	return Pagination{Page: page, Limit: limit}
}

// SearchQuery returns the trimmed ?query= search term.
func SearchQuery(r *http.Request) string {

	query := r.URL.Query().Get("query")

	return strings.TrimSpace(query)
}

// Paged wraps a page of results with the total count for the matching filter,
// so the client can render pagination controls.
func Paged(items any, total int, page Pagination) map[string]any {
	return map[string]any{
		"items": items,
		"total": total,
		"page":  page.Page,
		"limit": page.Limit,
	}
}

// atoiOr parses value as an integer, returning fallback when it is empty or
// malformed.
func atoiOr(value string, fallback int) int {

	if value == "" {
		return fallback
	}

	parsed, err := strconv.Atoi(value)
	if err != nil {
		return fallback
	}

	return parsed
}

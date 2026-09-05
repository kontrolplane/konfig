package handlers

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// Pagination is what bounds every list read in the API, so the clamping is a
// resource limit rather than a convenience: a caller asking for a million rows
// must get a page, and a caller asking for none must get the default rather than
// an empty answer that reads as "there is nothing here".
func TestParsePaginationClamps(t *testing.T) {

	cases := []struct {
		query      string
		wantPage   int
		wantLimit  int
		wantOffset int
	}{
		{"", 1, 20, 0},
		{"?page=3", 3, 20, 40},
		{"?limit=5", 1, 5, 0},
		{"?page=2&limit=5", 2, 5, 5},
		// Above the maximum is the maximum, not an error: a client asking for
		// everything gets the largest page the server will serve.
		{"?limit=100000", 1, 100, 0},
		// Nonsense falls back rather than failing: a malformed page is a typo in a
		// URL, and 400 for it would be a worse answer than the first page.
		{"?page=0", 1, 20, 0},
		{"?page=-4", 1, 20, 0},
		{"?page=abc", 1, 20, 0},
		{"?limit=0", 1, 20, 0},
		{"?limit=-1", 1, 20, 0},
		{"?limit=abc", 1, 20, 0},
	}

	for _, tc := range cases {
		request := httptest.NewRequest(http.MethodGet, "/things"+tc.query, nil)
		page := ParsePagination(request, 20, 100)

		if page.Page != tc.wantPage || page.Limit != tc.wantLimit {
			t.Errorf("%q: page/limit = %d/%d, want %d/%d", tc.query, page.Page, page.Limit, tc.wantPage, tc.wantLimit)
		}
		if page.Offset() != tc.wantOffset {
			t.Errorf("%q: offset = %d, want %d", tc.query, page.Offset(), tc.wantOffset)
		}
	}
}

// The envelope every paged endpoint answers in. Its shape is a contract with the
// console's Page<T>, so the field names matter as much as the values.
func TestPagedEnvelope(t *testing.T) {

	request := httptest.NewRequest(http.MethodGet, "/things?page=2&limit=10", nil)
	page := ParsePagination(request, 20, 100)

	envelope := Paged([]string{"a", "b"}, 42, page)

	for _, field := range []string{"items", "total", "page", "limit"} {
		if _, ok := envelope[field]; !ok {
			t.Errorf("the envelope has no %q field; the console reads it as Page<T>", field)
		}
	}
	if envelope["total"] != 42 {
		t.Errorf("total = %v, want the count behind the page", envelope["total"])
	}
	if envelope["page"] != 2 || envelope["limit"] != 10 {
		t.Errorf("page/limit = %v/%v, want what was asked for", envelope["page"], envelope["limit"])
	}
}

// SearchQuery is the other half of a list read, and trims so a stray space in a
// search box does not become a filter nothing matches.
func TestSearchQueryTrims(t *testing.T) {

	cases := map[string]string{
		"?query=web":       "web",
		"?query=%20web%20": "web",
		"?query=":          "",
		"":                 "",
	}

	for query, want := range cases {
		request := httptest.NewRequest(http.MethodGet, "/things"+query, nil)
		if got := SearchQuery(request); got != want {
			t.Errorf("%q: SearchQuery = %q, want %q", query, got, want)
		}
	}
}

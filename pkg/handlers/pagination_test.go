package handlers

import (
	"net/http/httptest"
	"testing"
)

// Guards the 1-indexed offset: page 1 must start at offset 0, not skip a page.
// The default page is 1, and anything below it clamps to 1.
func TestPaginationOffset(t *testing.T) {
	cases := []struct {
		query      string
		wantPage   int
		wantOffset int
	}{
		{"", 1, 0},
		{"?page=1&limit=100", 1, 0},
		{"?page=2&limit=20", 2, 20},
		{"?page=0", 1, 0},
		{"?page=-5", 1, 0},
	}
	for _, c := range cases {
		r := httptest.NewRequest("GET", "/"+c.query, nil)
		p := ParsePagination(r, 20, 100)
		if p.Page != c.wantPage || p.Offset() != c.wantOffset {
			t.Errorf("%q: got page=%d offset=%d, want page=%d offset=%d",
				c.query, p.Page, p.Offset(), c.wantPage, c.wantOffset)
		}
	}
}

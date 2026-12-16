package migrations_test

import (
	"context"
	"fmt"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib" // Register pgx driver
	"github.com/stretchr/testify/require"

	"github.com/crlssn/getstronger/server/testing/container"
)

const (
	// Seeded past the point where reading the whole table beats reading an
	// index, so the plan the planner picks here is the one it picks in
	// production. At this size the indexed path costs 115 against 1613 for the
	// scan it replaces, so the choice does not turn on a rounding difference.
	seededAthletes = 50000
	// The needle's handle carries the query; its name does not. So only the
	// username half of the predicate can find it, which is the half this index
	// is about.
	searchedHandle  = "zinnia_quill"
	searchedQuery   = "zinnia_q"
	searchedPattern = "%" + searchedQuery + "%"
	needleUserID    = "bbbbbbbb-0000-4000-8000-000000000601"
)

// A population large enough to price a scan, plus one athlete whose handle
// matches a query that nothing in their name does.
const fixtureSearchablePopulation = `
INSERT INTO public.auth (id, email, password)
SELECT uuid_generate_v4(), 'athlete' || g || '@getstronger.test', ''::bytea
FROM generate_series(1, %d) g;

INSERT INTO public.users (id, name, auth_id, username)
SELECT a.id,
       'Athlete ' || substr(md5(a.id::text), 1, 8),
       a.id,
       'athlete_' || substr(md5(a.id::text), 1, 10)
FROM public.auth a;

INSERT INTO public.auth (id, email, password)
VALUES ('aaaaaaaa-0000-4000-8000-000000000601', 'needle@getstronger.test', ''::bytea);

INSERT INTO public.users (id, auth_id, name, username)
VALUES ('%s', 'aaaaaaaa-0000-4000-8000-000000000601', 'Someone Else', '%s');
`

// The predicate and ranking ListUsersWithNameMatching builds, down to the
// tie-breaking ID that keeps the order total.
const userSearchQuery = `SELECT "users"."id" FROM "users" ` +
	`WHERE ("users"."full_name_search" LIKE $1 OR "users"."username" LIKE $1) ` +
	`ORDER BY greatest(similarity("users"."full_name_search", $2), ` +
	`similarity("users"."username", $2)) DESC, "users"."id" DESC LIMIT 21`

// TestUserSearchReadsBothColumnsFromAnIndex holds the schema to the rule that
// searching for people is answered by indexes rather than by reading the users
// table. Both halves of the predicate have to be indexable for that: one
// unindexable branch of an OR costs the other branch its index too, and
// Postgres scans.
func TestUserSearchReadsBothColumnsFromAnIndex(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	c := container.NewContainer(ctx)
	t.Cleanup(func() { require.NoError(t, c.Terminate(ctx)) })

	_, err := c.DB.ExecContext(ctx, fmt.Sprintf(
		fixtureSearchablePopulation, seededAthletes, needleUserID, searchedHandle,
	))
	require.NoError(t, err)

	// Separate from the fixture because VACUUM is illegal inside a transaction
	// block, and a multi-statement Exec is one. It earns the trip: a GIN index
	// holds everything just inserted in its pending list, which the planner
	// prices as a list it has to read in full, so without the flush the scan
	// wins whatever indexes exist.
	_, err = c.DB.ExecContext(ctx, `VACUUM ANALYZE public.users`)
	require.NoError(t, err)

	plan := explain(ctx, t, c.DB, userSearchQuery, searchedPattern, searchedQuery)
	require.NotContains(t, plan, "Seq Scan on users",
		"searching for people reads the whole users table:\n%s", plan)
	require.Contains(t, plan, "idx_users_username_trgm",
		"the username half of the search has no index to answer it:\n%s", plan)

	// The index path has to return the athlete the scan would have found.
	var found string
	require.NoError(t, c.DB.QueryRowContext(ctx,
		userSearchQuery, searchedPattern, searchedQuery).Scan(&found))
	require.Equal(t, needleUserID, found)
}

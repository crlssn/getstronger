package migrations_test

import (
	"context"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib" // Register pgx driver
	"github.com/stretchr/testify/require"

	"github.com/crlssn/getstronger/server/testing/container"
)

// Enough accounts that reading the table costs more than one index lookup, so
// the planner's choice here is the one it makes in production.
const fixtureAuthAccounts = `
INSERT INTO public.auth (id, email, password, refresh_token)
SELECT uuid_generate_v4(),
       'athlete' || g || '@getstronger.test',
       ''::bytea,
       md5(g::text) || md5((g + 1)::text)
FROM generate_series(1, 5000) g;

ANALYZE public.auth;
`

// TestAuthLookupsReadAnIndex holds login and token refresh to an index lookup.
// Each runs on every session, so a table scan there grows with every sign-up.
func TestAuthLookupsReadAnIndex(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	c := container.NewContainer(ctx)
	t.Cleanup(func() { require.NoError(t, c.Terminate(ctx)) })

	_, err := c.DB.ExecContext(ctx, fixtureAuthAccounts)
	require.NoError(t, err)

	// The queries are the ones the repository builds for each lookup.
	for _, tt := range []struct {
		name  string
		query string
		arg   string
	}{
		{
			name:  "by email",
			query: `SELECT "auth"."id" FROM "auth" WHERE (lower("auth"."email") = $1)`,
			arg:   "athlete42@getstronger.test",
		},
		{
			name:  "by refresh token",
			query: `SELECT "auth"."id" FROM "auth" WHERE ("auth"."refresh_token" = $1)`,
			arg:   "a1d0c6e83f027327d8461063f4ac58a6",
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			plan := explain(ctx, t, c.DB, tt.query, tt.arg)
			require.NotContains(t, plan, "Seq Scan",
				"the lookup reads the whole auth table:\n%s", plan)
		})
	}
}

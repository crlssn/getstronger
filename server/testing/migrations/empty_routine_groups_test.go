package migrations_test

import (
	"context"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib" // Register pgx driver
	"github.com/stretchr/testify/require"
)

// An interval routine whose warm-up lost its only exercise, beside the block
// that still holds one.
const fixture067EmptyGroups = `
INSERT INTO public.auth (id, email, password)
VALUES ('aaaaaaaa-0067-4000-8000-000000001879', 'emptyblock@getstronger.test', ''::bytea);

INSERT INTO public.users (id, auth_id, name, username)
VALUES ('bbbbbbbb-0067-4000-8000-000000001879', 'aaaaaaaa-0067-4000-8000-000000001879', 'Emp Ty', 'emptyblock');

INSERT INTO public.exercises (id, user_id, title)
VALUES ('00000000-0067-4000-8000-000000001879', 'bbbbbbbb-0067-4000-8000-000000001879', 'Run');

INSERT INTO public.routines (id, user_id, title)
VALUES ('cccccccc-0067-4000-8000-000000001879', 'bbbbbbbb-0067-4000-8000-000000001879', 'Intervals');

INSERT INTO public.routine_groups (id, routine_id, position, mode)
VALUES
    ('dddddddd-0067-4000-8000-000000001879', 'cccccccc-0067-4000-8000-000000001879', 0, 'straight'),
    ('dddddddd-0067-4000-8000-000000001880', 'cccccccc-0067-4000-8000-000000001879', 1, 'circuit');

INSERT INTO public.exercises_routines (routine_id, exercise_id, group_id, position)
VALUES ('cccccccc-0067-4000-8000-000000001879', '00000000-0067-4000-8000-000000001879',
        'dddddddd-0067-4000-8000-000000001880', 1);
`

func TestMigration067DropsEmptyRoutineGroups(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	db := runMigration(t, "067", "066_zz_empty_groups_fixture.sql", fixture067EmptyGroups)

	var remaining string
	require.NoError(t, db.QueryRowContext(ctx,
		`SELECT string_agg(id::text, ',') FROM public.routine_groups`).Scan(&remaining))
	require.Equal(t, "dddddddd-0067-4000-8000-000000001880", remaining)

	var links int
	require.NoError(t, db.QueryRowContext(ctx, `SELECT COUNT(*) FROM public.exercises_routines`).Scan(&links))
	require.Equal(t, 1, links)
}

package migrations_test

import (
	"context"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib" // Register pgx driver
	"github.com/stretchr/testify/require"
)

// The fixture's name places it after migration 066 and before 067.
const fixtureName067 = "066_zz_orphaned_notifications_fixture.sql"

// One athlete holding three notifications: one about a workout that still
// exists, one about a workout its owner took with them when they left, and a
// follow that names no workout at all.
const fixture067 = `
INSERT INTO public.auth (id, email, password)
VALUES ('aaaaaaaa-0067-4000-8000-000000000001', 'orphans@getstronger.test', ''::bytea);

INSERT INTO public.users (id, auth_id, name, username)
VALUES ('bbbbbbbb-0067-4000-8000-000000000001', 'aaaaaaaa-0067-4000-8000-000000000001', 'Orphan', 'orphan');

INSERT INTO public.workouts (id, user_id, name, started_at, finished_at)
VALUES ('dddddddd-0067-4000-8000-000000000001', 'bbbbbbbb-0067-4000-8000-000000000001', 'Kept',
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC');

INSERT INTO public.notifications (id, user_id, type, payload)
VALUES ('eeeeeeee-0067-4000-8000-000000000001', 'bbbbbbbb-0067-4000-8000-000000000001', 'WorkoutComment',
        '{"actorId": "bbbbbbbb-0067-4000-8000-000000000001", "workoutId": "dddddddd-0067-4000-8000-000000000001"}'),
       ('eeeeeeee-0067-4000-8000-000000000002', 'bbbbbbbb-0067-4000-8000-000000000001', 'WorkoutComment',
        '{"actorId": "bbbbbbbb-0067-4000-8000-000000000001", "workoutId": "dddddddd-0067-4000-8000-000000000002"}'),
       ('eeeeeeee-0067-4000-8000-000000000003', 'bbbbbbbb-0067-4000-8000-000000000001', 'Follow',
        '{"actorId": "bbbbbbbb-0067-4000-8000-000000000001"}');
`

func TestMigration067DeletesNotificationsAboutDeletedWorkouts(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	db := runMigration(t, "067", fixtureName067, fixture067)

	rows, err := db.QueryContext(ctx, `SELECT id::TEXT FROM public.notifications ORDER BY id`)
	require.NoError(t, err)
	defer func() { _ = rows.Close() }()

	var ids []string
	for rows.Next() {
		var id string
		require.NoError(t, rows.Scan(&id))
		ids = append(ids, id)
	}
	require.NoError(t, rows.Err())

	require.Equal(t, []string{
		"eeeeeeee-0067-4000-8000-000000000001",
		"eeeeeeee-0067-4000-8000-000000000003",
	}, ids)
}

package migrations_test

import (
	"context"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib" // Register pgx driver
	"github.com/stretchr/testify/require"

	"github.com/crlssn/getstronger/server/testing/container"
)

const (
	payloadActorID   = "bbbbbbbb-0000-4000-8000-000000000061"
	payloadWorkoutID = "cccccccc-0000-4000-8000-000000000061"
)

// Notifications spread across many workouts and actors, so a probe for one
// key matches a handful of rows and a scan reads every one of them.
const fixtureNotificationPayloads = `
INSERT INTO public.auth (id, email, password)
VALUES ('aaaaaaaa-0000-4000-8000-000000000061', 'payloads@getstronger.test', ''::bytea);

INSERT INTO public.users (id, auth_id, name, username)
VALUES ('bbbbbbbb-0000-4000-8000-000000000061', 'aaaaaaaa-0000-4000-8000-000000000061', 'Nina', 'nina');

INSERT INTO public.notifications (user_id, type, payload)
SELECT 'bbbbbbbb-0000-4000-8000-000000000061',
       'WorkoutComment',
       jsonb_build_object('actorId', uuid_generate_v4()::text, 'workoutId', uuid_generate_v4()::text)
FROM generate_series(1, 5000);

ANALYZE public.notifications;
`

// TestNotificationSweepsProbeAnIndex holds the schema to the rule that the
// sweeps deleting a workout or an account make read only the notifications
// they remove. They name no user, so without an index on the payload key each
// one scans every notification anyone has received.
func TestNotificationSweepsProbeAnIndex(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	c := container.NewContainer(ctx)
	t.Cleanup(func() { require.NoError(t, c.Terminate(ctx)) })

	_, err := c.DB.ExecContext(ctx, fixtureNotificationPayloads)
	require.NoError(t, err)

	// The queries are the ones DeleteWorkout and DeleteUser build.
	for _, tt := range []struct {
		name  string
		query string
		arg   string
	}{
		{
			name:  "notifications about a workout",
			query: `DELETE FROM "notifications" WHERE (payload ->> 'workoutId' = $1)`,
			arg:   payloadWorkoutID,
		},
		{
			name:  "notifications an account acted in",
			query: `DELETE FROM "notifications" WHERE (payload ->> 'actorId' = $1)`,
			arg:   payloadActorID,
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			plan := explain(ctx, t, c.DB, tt.query, tt.arg)
			require.NotContains(t, plan, "Seq Scan",
				"the sweep scans every notification:\n%s", plan)
		})
	}
}

package migrations_test

import (
	"context"
	"database/sql"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib" // Register pgx driver
	"github.com/stretchr/testify/require"

	"github.com/crlssn/getstronger/server/testing/container"
)

// Two athletes, so the two orderings below cannot read each other's record.
const personalBestsFixture = `
INSERT INTO public.auth (id, email, password)
VALUES ('aaaaaaaa-0059-4000-8000-000000000001', 'races1@getstronger.test', ''::bytea),
       ('aaaaaaaa-0059-4000-8000-000000000002', 'races2@getstronger.test', ''::bytea);

INSERT INTO public.users (id, auth_id, name, username)
VALUES ('bbbbbbbb-0059-4000-8000-000000000001', 'aaaaaaaa-0059-4000-8000-000000000001', 'Race One', 'raceone'),
       ('bbbbbbbb-0059-4000-8000-000000000002', 'aaaaaaaa-0059-4000-8000-000000000002', 'Race Two', 'racetwo');

INSERT INTO public.exercises (id, user_id, title, metrics)
VALUES ('cccccccc-0059-4000-8000-000000000001', 'bbbbbbbb-0059-4000-8000-000000000001', 'Squat',
        ARRAY ['weight', 'reps']),
       ('cccccccc-0059-4000-8000-000000000002', 'bbbbbbbb-0059-4000-8000-000000000002', 'Squat',
        ARRAY ['weight', 'reps']);

INSERT INTO public.workouts (id, user_id, name, started_at, finished_at)
VALUES ('dddddddd-0059-4000-8000-000000000001', 'bbbbbbbb-0059-4000-8000-000000000001', 'One',
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'),
       ('dddddddd-0059-4000-8000-000000000002', 'bbbbbbbb-0059-4000-8000-000000000002', 'Two',
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC');
`

const insertSet = `
INSERT INTO public.sets (workout_id, exercise_id, user_id, weight, reps, position)
VALUES ($1, $2, $3, $4, 5, 0)`

const storedBest = `
SELECT s.weight
FROM public.personal_bests pb
         JOIN public.sets s ON s.id = pb.set_id
WHERE pb.exercise_id = $1`

// TestPersonalBestPromotionOutlastsAnOverlappingSave saves for one pair from
// two transactions at once, in both commit orders. Each reads the stored
// record in its own snapshot, so neither sees the other's promotion, and
// whichever wrote second used to own the record whatever it held: a 120 kg set
// replacing a 150 kg record, and staying there, since only a delete or an
// update re-reads the history.
//
// A serial save cannot show it. The second transaction has to be waiting on
// the first before that one commits, which is what waitsForLock pins down.
func TestPersonalBestPromotionOutlastsAnOverlappingSave(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	c := container.NewContainer(ctx)
	t.Cleanup(func() { require.NoError(t, c.Terminate(ctx)) })

	_, err := c.DB.ExecContext(ctx, personalBestsFixture)
	require.NoError(t, err)

	for _, tt := range []struct {
		name       string
		userID     string
		exerciseID string
		workoutID  string
		first      float64
		second     float64
	}{
		{
			name:       "record set first",
			userID:     "bbbbbbbb-0059-4000-8000-000000000001",
			exerciseID: "cccccccc-0059-4000-8000-000000000001",
			workoutID:  "dddddddd-0059-4000-8000-000000000001",
			first:      150,
			second:     120,
		},
		{
			name:       "record set second",
			userID:     "bbbbbbbb-0059-4000-8000-000000000002",
			exerciseID: "cccccccc-0059-4000-8000-000000000002",
			workoutID:  "dddddddd-0059-4000-8000-000000000002",
			first:      120,
			second:     150,
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			first, err := c.DB.BeginTx(ctx, nil)
			require.NoError(t, err)
			second, err := c.DB.BeginTx(ctx, nil)
			require.NoError(t, err)

			_, err = first.ExecContext(ctx, insertSet, tt.workoutID, tt.exerciseID, tt.userID, tt.first)
			require.NoError(t, err)

			saved := make(chan error, 1)
			go func() {
				_, err := second.ExecContext(ctx, insertSet, tt.workoutID, tt.exerciseID, tt.userID, tt.second)
				saved <- err
			}()

			waitsForLock(ctx, t, c.DB)
			require.NoError(t, first.Commit())
			require.NoError(t, <-saved)
			require.NoError(t, second.Commit())

			var weight float64
			require.NoError(t, c.DB.QueryRowContext(ctx, storedBest, tt.exerciseID).Scan(&weight))
			require.InDelta(t, 150.0, weight, 0.001, "the record is the heaviest set logged")
		})
	}
}

// waitsForLock blocks until a backend is waiting on another one, which is the
// overlap the test is about: the second save has reached the promotion and the
// first has not committed it yet.
func waitsForLock(ctx context.Context, t *testing.T, db *sql.DB) {
	t.Helper()
	require.Eventually(t, func() bool {
		var waiting int
		if err := db.QueryRowContext(ctx,
			`SELECT count(*) FROM pg_stat_activity
			 WHERE wait_event_type = 'Lock' AND datname = current_database()`).Scan(&waiting); err != nil {
			return false
		}
		return waiting > 0
	}, 30*time.Second, 10*time.Millisecond, "the second save never waited on the first")
}

// One athlete and exercise per overlap below, so no case reads another's record.
const personalBestsRefreshFixture = `
INSERT INTO public.auth (id, email, password)
VALUES ('aaaaaaaa-0067-4000-8000-000000000001', 'refresh1@getstronger.test', ''::bytea),
       ('aaaaaaaa-0067-4000-8000-000000000002', 'refresh2@getstronger.test', ''::bytea),
       ('aaaaaaaa-0067-4000-8000-000000000003', 'refresh3@getstronger.test', ''::bytea);

INSERT INTO public.users (id, auth_id, name, username)
VALUES ('bbbbbbbb-0067-4000-8000-000000000001', 'aaaaaaaa-0067-4000-8000-000000000001', 'Refresh One', 'refreshone'),
       ('bbbbbbbb-0067-4000-8000-000000000002', 'aaaaaaaa-0067-4000-8000-000000000002', 'Refresh Two', 'refreshtwo'),
       ('bbbbbbbb-0067-4000-8000-000000000003', 'aaaaaaaa-0067-4000-8000-000000000003', 'Refresh Three', 'refreshthree');

INSERT INTO public.exercises (id, user_id, title, metrics)
VALUES ('cccccccc-0067-4000-8000-000000000001', 'bbbbbbbb-0067-4000-8000-000000000001', 'Squat',
        ARRAY ['weight', 'reps']),
       ('cccccccc-0067-4000-8000-000000000002', 'bbbbbbbb-0067-4000-8000-000000000002', 'Squat',
        ARRAY ['weight', 'reps']),
       ('cccccccc-0067-4000-8000-000000000003', 'bbbbbbbb-0067-4000-8000-000000000003', 'Squat',
        ARRAY ['weight', 'reps']);

INSERT INTO public.workouts (id, user_id, name, started_at, finished_at)
VALUES ('dddddddd-0067-4000-8000-000000000001', 'bbbbbbbb-0067-4000-8000-000000000001', 'One',
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'),
       ('dddddddd-0067-4000-8000-000000000002', 'bbbbbbbb-0067-4000-8000-000000000002', 'Edited',
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'),
       ('dddddddd-0067-4000-8000-000000000003', 'bbbbbbbb-0067-4000-8000-000000000002', 'Saved',
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'),
       ('dddddddd-0067-4000-8000-000000000004', 'bbbbbbbb-0067-4000-8000-000000000003', 'Kept',
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'),
       ('dddddddd-0067-4000-8000-000000000005', 'bbbbbbbb-0067-4000-8000-000000000003', 'Deleted',
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC');
`

// TestPersonalBestRefreshOutlastsAnOverlappingSave overlaps a save with the
// edits and deletes that re-derive a record. The refresh they run used to take
// no lock, so it could write a record from a snapshot missing the save's set,
// deadlock against it, or let the save promote a set the delete removed.
func TestPersonalBestRefreshOutlastsAnOverlappingSave(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	c := container.NewContainer(ctx)
	t.Cleanup(func() { require.NoError(t, c.Terminate(ctx)) })

	_, err := c.DB.ExecContext(ctx, personalBestsRefreshFixture)
	require.NoError(t, err)

	insertSetID := func(t *testing.T, q interface {
		QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
	}, workoutID, exerciseID, userID string, weight float64,
	) string {
		t.Helper()
		var id string
		require.NoError(t, q.QueryRowContext(ctx, insertSet+` RETURNING id`, workoutID, exerciseID, userID, weight).Scan(&id))
		return id
	}

	best := func(t *testing.T, exerciseID string) float64 {
		t.Helper()
		var weight float64
		require.NoError(t, c.DB.QueryRowContext(ctx, storedBest, exerciseID).Scan(&weight))
		return weight
	}

	t.Run("a delete keeps the record a concurrent save set", func(t *testing.T) {
		const (
			userID     = "bbbbbbbb-0067-4000-8000-000000000001"
			exerciseID = "cccccccc-0067-4000-8000-000000000001"
			workoutID  = "dddddddd-0067-4000-8000-000000000001"
		)
		deleted := insertSetID(t, c.DB, workoutID, exerciseID, userID, 100)
		insertSetID(t, c.DB, workoutID, exerciseID, userID, 110)

		save, err := c.DB.BeginTx(ctx, nil)
		require.NoError(t, err)
		insertSetID(t, save, workoutID, exerciseID, userID, 150)

		edit, err := c.DB.BeginTx(ctx, nil)
		require.NoError(t, err)
		done := make(chan error, 1)
		go func() {
			_, err := edit.ExecContext(ctx, `DELETE FROM public.sets WHERE id = $1`, deleted)
			done <- err
		}()

		waitsForLock(ctx, t, c.DB)
		require.NoError(t, save.Commit())
		require.NoError(t, <-done)
		require.NoError(t, edit.Commit())

		require.InDelta(t, 150.0, best(t, exerciseID), 0.001, "the record is the heaviest set logged")
	})

	t.Run("rewriting a workout's sets does not deadlock a concurrent save", func(t *testing.T) {
		const (
			userID     = "bbbbbbbb-0067-4000-8000-000000000002"
			exerciseID = "cccccccc-0067-4000-8000-000000000002"
			editedID   = "dddddddd-0067-4000-8000-000000000002"
			savedID    = "dddddddd-0067-4000-8000-000000000003"
		)
		insertSetID(t, c.DB, editedID, exerciseID, userID, 100)

		// What UpdateWorkoutSets does: delete the workout's sets, then insert them again.
		edit, err := c.DB.BeginTx(ctx, nil)
		require.NoError(t, err)
		_, err = edit.ExecContext(ctx, `DELETE FROM public.sets WHERE workout_id = $1`, editedID)
		require.NoError(t, err)

		save, err := c.DB.BeginTx(ctx, nil)
		require.NoError(t, err)
		saved := make(chan error, 1)
		go func() {
			_, err := save.ExecContext(ctx, insertSet, savedID, exerciseID, userID, 120)
			saved <- err
		}()

		waitsForLock(ctx, t, c.DB)
		insertSetID(t, edit, editedID, exerciseID, userID, 100)
		require.NoError(t, edit.Commit())
		require.NoError(t, <-saved)
		require.NoError(t, save.Commit())

		require.InDelta(t, 120.0, best(t, exerciseID), 0.001, "the record is the heaviest set logged")
	})

	t.Run("a save does not promote a set a concurrent delete removed", func(t *testing.T) {
		const (
			userID     = "bbbbbbbb-0067-4000-8000-000000000003"
			exerciseID = "cccccccc-0067-4000-8000-000000000003"
			keptID     = "dddddddd-0067-4000-8000-000000000004"
			deletedID  = "dddddddd-0067-4000-8000-000000000005"
		)
		insertSetID(t, c.DB, keptID, exerciseID, userID, 100)
		insertSetID(t, c.DB, deletedID, exerciseID, userID, 150)

		del, err := c.DB.BeginTx(ctx, nil)
		require.NoError(t, err)
		_, err = del.ExecContext(ctx, `DELETE FROM public.workouts WHERE id = $1`, deletedID)
		require.NoError(t, err)

		save, err := c.DB.BeginTx(ctx, nil)
		require.NoError(t, err)
		saved := make(chan error, 1)
		go func() {
			_, err := save.ExecContext(ctx, insertSet, keptID, exerciseID, userID, 120)
			saved <- err
		}()

		waitsForLock(ctx, t, c.DB)
		require.NoError(t, del.Commit())
		require.NoError(t, <-saved)
		require.NoError(t, save.Commit())

		require.InDelta(t, 120.0, best(t, exerciseID), 0.001, "the record is the heaviest set left")
	})
}

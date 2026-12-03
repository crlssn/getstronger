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

// One athlete, one exercise and two workouts: the record is set in the second,
// and editing the second is what has to give it back to the first.
const personalBestEditFixture = `
INSERT INTO public.auth (id, email, password)
VALUES ('aaaaaaaa-0059-4000-8000-000000000011', 'edit1@getstronger.test', ''::bytea);

INSERT INTO public.users (id, auth_id, name, username)
VALUES ('bbbbbbbb-0059-4000-8000-000000000011', 'aaaaaaaa-0059-4000-8000-000000000011', 'Edit One', 'editone');

INSERT INTO public.exercises (id, user_id, title, metrics)
VALUES ('cccccccc-0059-4000-8000-000000000011', 'bbbbbbbb-0059-4000-8000-000000000011', 'Bench',
        ARRAY ['weight', 'reps']);

INSERT INTO public.workouts (id, user_id, name, started_at, finished_at)
VALUES ('dddddddd-0059-4000-8000-000000000011', 'bbbbbbbb-0059-4000-8000-000000000011', 'Earlier',
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'),
       ('dddddddd-0059-4000-8000-000000000012', 'bbbbbbbb-0059-4000-8000-000000000011', 'Edited',
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC');
`

// One athlete and three exercises, so the two ways a pair can lose its last
// set cannot read each other's record.
const personalBestRetirementFixture = `
INSERT INTO public.auth (id, email, password)
VALUES ('aaaaaaaa-0059-4000-8000-000000000021', 'retire1@getstronger.test', ''::bytea);

INSERT INTO public.users (id, auth_id, name, username)
VALUES ('bbbbbbbb-0059-4000-8000-000000000021', 'aaaaaaaa-0059-4000-8000-000000000021', 'Retire One', 'retireone');

INSERT INTO public.exercises (id, user_id, title, metrics)
VALUES ('cccccccc-0059-4000-8000-000000000021', 'bbbbbbbb-0059-4000-8000-000000000021', 'Deadlift',
        ARRAY ['weight', 'reps']),
       ('cccccccc-0059-4000-8000-000000000022', 'bbbbbbbb-0059-4000-8000-000000000021', 'Row',
        ARRAY ['weight', 'reps']),
       ('cccccccc-0059-4000-8000-000000000023', 'bbbbbbbb-0059-4000-8000-000000000021', 'Pull-up',
        ARRAY ['weight', 'reps']);

INSERT INTO public.workouts (id, user_id, name, started_at, finished_at)
VALUES ('dddddddd-0059-4000-8000-000000000021', 'bbbbbbbb-0059-4000-8000-000000000021', 'Only',
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC');
`

const storedBestWorkout = `
SELECT s.weight, s.workout_id
FROM public.personal_bests pb
         JOIN public.sets s ON s.id = pb.set_id
WHERE pb.exercise_id = $1`

const storedBestCount = `
SELECT count(*)
FROM public.personal_bests
WHERE user_id = $1
  AND exercise_id = $2`

// TestPersonalBestFallsBackWhenAnEditedWorkoutLosesIt edits a saved workout
// the way Repo.UpdateWorkoutSets does — one transaction, every set of that
// workout deleted and the edited ones written back — so the edit runs
// personal_bests_on_set_delete's refresh over the history that is left and
// then personal_bests_on_set_insert's promotion over what was added.
//
// Lowering the weight on the set that held the record has to lower the record.
// Without the refresh half, the athlete keeps a personal best they edited away,
// and nothing fails: only a delete or an update re-reads the history, so the
// stored value stays wrong until the next one.
func TestPersonalBestFallsBackWhenAnEditedWorkoutLosesIt(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	c := container.NewContainer(ctx)
	t.Cleanup(func() { require.NoError(t, c.Terminate(ctx)) })

	_, err := c.DB.ExecContext(ctx, personalBestEditFixture)
	require.NoError(t, err)

	const (
		userID         = "bbbbbbbb-0059-4000-8000-000000000011"
		exerciseID     = "cccccccc-0059-4000-8000-000000000011"
		earlierWorkout = "dddddddd-0059-4000-8000-000000000011"
		editedWorkout  = "dddddddd-0059-4000-8000-000000000012"
	)

	for _, logged := range []struct {
		workoutID string
		weight    float64
	}{
		{workoutID: earlierWorkout, weight: 100},
		{workoutID: editedWorkout, weight: 150},
	} {
		_, err = c.DB.ExecContext(ctx, insertSet, logged.workoutID, exerciseID, userID, logged.weight)
		require.NoError(t, err)
	}

	var (
		weight    float64
		workoutID string
	)
	require.NoError(t, c.DB.QueryRowContext(ctx, storedBestWorkout, exerciseID).Scan(&weight, &workoutID))
	require.InDelta(t, 150.0, weight, 0.001, "the heavier of the two workouts holds the record")

	// The edit: 150 kg becomes 90 kg, as the one transaction the repo sends.
	tx, err := c.DB.BeginTx(ctx, nil)
	require.NoError(t, err)
	_, err = tx.ExecContext(ctx, `DELETE FROM public.sets WHERE workout_id = $1`, editedWorkout)
	require.NoError(t, err)
	_, err = tx.ExecContext(ctx, insertSet, editedWorkout, exerciseID, userID, 90)
	require.NoError(t, err)
	require.NoError(t, tx.Commit())

	require.NoError(t, c.DB.QueryRowContext(ctx, storedBestWorkout, exerciseID).Scan(&weight, &workoutID))
	require.InDelta(t, 100.0, weight, 0.001, "the record falls back to the best of the sets left")
	require.Equal(t, earlierWorkout, workoutID, "the record is the earlier workout's set")
}

// TestPersonalBestIsRetiredWhenTheLastSetGoes covers refresh_personal_bests'
// retired CTE: a pair with no sets left holds no record. An exercise the
// athlete has no sets for must not keep one, since the dashboard, every set
// list, the public profile and the feed all read it.
func TestPersonalBestIsRetiredWhenTheLastSetGoes(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	c := container.NewContainer(ctx)
	t.Cleanup(func() { require.NoError(t, c.Terminate(ctx)) })

	_, err := c.DB.ExecContext(ctx, personalBestRetirementFixture)
	require.NoError(t, err)

	const (
		userID    = "bbbbbbbb-0059-4000-8000-000000000021"
		deleted   = "cccccccc-0059-4000-8000-000000000021"
		moved     = "cccccccc-0059-4000-8000-000000000022"
		movedOnto = "cccccccc-0059-4000-8000-000000000023"
		workoutID = "dddddddd-0059-4000-8000-000000000021"
	)

	// The set holding the record is deleted. The reference from
	// personal_bests takes the row with it, so this pins the outcome rather
	// than the CTE; the subtest below is what reaches it.
	t.Run("the last set is deleted", func(t *testing.T) {
		_, err := c.DB.ExecContext(ctx, insertSet, workoutID, deleted, userID, 80)
		require.NoError(t, err)

		var stored int
		require.NoError(t, c.DB.QueryRowContext(ctx, storedBestCount, userID, deleted).Scan(&stored))
		require.Equal(t, 1, stored, "the only set logged is the record")

		_, err = c.DB.ExecContext(ctx,
			`DELETE FROM public.sets WHERE exercise_id = $1`, deleted)
		require.NoError(t, err)

		require.NoError(t, c.DB.QueryRowContext(ctx, storedBestCount, userID, deleted).Scan(&stored))
		require.Equal(t, 0, stored, "a pair with no sets left holds no record")
	})

	// Retagging a set as another exercise empties the pair it left without
	// deleting anything, so nothing cascades and the retired CTE is the only
	// thing that can drop the stale record.
	t.Run("the last set is moved to another exercise", func(t *testing.T) {
		_, err := c.DB.ExecContext(ctx, insertSet, workoutID, moved, userID, 70)
		require.NoError(t, err)

		_, err = c.DB.ExecContext(ctx,
			`UPDATE public.sets SET exercise_id = $1 WHERE exercise_id = $2`, movedOnto, moved)
		require.NoError(t, err)

		var stored int
		require.NoError(t, c.DB.QueryRowContext(ctx, storedBestCount, userID, moved).Scan(&stored))
		require.Equal(t, 0, stored, "the exercise the set left holds no record")

		var weight float64
		require.NoError(t, c.DB.QueryRowContext(ctx, storedBest, movedOnto).Scan(&weight))
		require.InDelta(t, 70.0, weight, 0.001, "the exercise it joined holds it instead")
	})
}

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

// Two more athletes, so the pace orderings below cannot read each other's
// record or the weight ones above.
const personalBestPaceFixture = `
INSERT INTO public.auth (id, email, password)
VALUES ('aaaaaaaa-0067-4000-8000-000000000001', 'pace1@getstronger.test', ''::bytea),
       ('aaaaaaaa-0067-4000-8000-000000000002', 'pace2@getstronger.test', ''::bytea);

INSERT INTO public.users (id, auth_id, name, username)
VALUES ('bbbbbbbb-0067-4000-8000-000000000001', 'aaaaaaaa-0067-4000-8000-000000000001', 'Pace One', 'paceone'),
       ('bbbbbbbb-0067-4000-8000-000000000002', 'aaaaaaaa-0067-4000-8000-000000000002', 'Pace Two', 'pacetwo');

INSERT INTO public.exercises (id, user_id, title, metrics)
VALUES ('cccccccc-0067-4000-8000-000000000001', 'bbbbbbbb-0067-4000-8000-000000000001', 'Sprint',
        ARRAY ['distance', 'time']),
       ('cccccccc-0067-4000-8000-000000000002', 'bbbbbbbb-0067-4000-8000-000000000002', 'Sprint',
        ARRAY ['distance', 'time']),
       ('cccccccc-0067-4000-8000-000000000003', 'bbbbbbbb-0067-4000-8000-000000000001', 'Repeats',
        ARRAY ['distance', 'time']),
       ('cccccccc-0067-4000-8000-000000000004', 'bbbbbbbb-0067-4000-8000-000000000001', 'Plank',
        ARRAY ['time']);

INSERT INTO public.workouts (id, user_id, name, started_at, finished_at)
VALUES ('dddddddd-0067-4000-8000-000000000001', 'bbbbbbbb-0067-4000-8000-000000000001', 'One',
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'),
       ('dddddddd-0067-4000-8000-000000000002', 'bbbbbbbb-0067-4000-8000-000000000002', 'Two',
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC');
`

const insertTimedSet = `
INSERT INTO public.sets (workout_id, exercise_id, user_id, weight, reps, distance, duration_seconds, position)
VALUES ($1, $2, $3, 0, 0, $4, $5, $6)
RETURNING id`

const storedTimedBest = `
SELECT s.distance, s.duration_seconds
FROM public.personal_bests pb
         JOIN public.sets s ON s.id = pb.set_id
WHERE pb.exercise_id = $1`

// timedSet is one logged set of an exercise measured by distance and time.
type timedSet struct {
	distance float64
	seconds  int
}

// TestPersonalBestOfADistanceAndTimeExerciseIsTheFastest pins the direction
// each metric is ranked in. The rank is one array every query sorts
// descending, so pairing distance with time read as "furthest, then slowest":
// the 20-second 100 m took the record from the 12-second one and kept it, and
// a faster run over a distance already covered could never set a record.
//
// Time measured on its own is the opposite — a longer plank is the better one —
// so both directions are asserted together.
func TestPersonalBestOfADistanceAndTimeExerciseIsTheFastest(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	c := container.NewContainer(ctx)
	t.Cleanup(func() { require.NoError(t, c.Terminate(ctx)) })

	_, err := c.DB.ExecContext(ctx, personalBestPaceFixture)
	require.NoError(t, err)

	for _, tt := range []struct {
		name       string
		userID     string
		exerciseID string
		workoutID  string
		logged     []timedSet
		want       timedSet
	}{
		{
			name:       "the faster run takes the record from the slower one",
			userID:     "bbbbbbbb-0067-4000-8000-000000000001",
			exerciseID: "cccccccc-0067-4000-8000-000000000001",
			workoutID:  "dddddddd-0067-4000-8000-000000000001",
			logged:     []timedSet{{distance: 0.1, seconds: 20}, {distance: 0.1, seconds: 12}},
			want:       timedSet{distance: 0.1, seconds: 12},
		},
		{
			name:       "a distance logged with no time on it is no record",
			userID:     "bbbbbbbb-0067-4000-8000-000000000002",
			exerciseID: "cccccccc-0067-4000-8000-000000000002",
			workoutID:  "dddddddd-0067-4000-8000-000000000002",
			// Duration ranks ascending here, so the unfinished set — a
			// distance with the time left at zero — would otherwise be the
			// fastest run ever recorded.
			logged: []timedSet{
				{distance: 0.1, seconds: 12},
				{distance: 0.1, seconds: 0},
				{distance: 0.1, seconds: 20},
			},
			want: timedSet{distance: 0.1, seconds: 12},
		},
		{
			name:       "distance still leads the ranking",
			userID:     "bbbbbbbb-0067-4000-8000-000000000001",
			exerciseID: "cccccccc-0067-4000-8000-000000000003",
			workoutID:  "dddddddd-0067-4000-8000-000000000001",
			// Furthest first: the quicker lap is not the better set when the
			// other one covered twice the ground.
			logged: []timedSet{{distance: 0.2, seconds: 50}, {distance: 0.1, seconds: 12}},
			want:   timedSet{distance: 0.2, seconds: 50},
		},
		{
			name:       "time measured alone still ranks the longest hold first",
			userID:     "bbbbbbbb-0067-4000-8000-000000000001",
			exerciseID: "cccccccc-0067-4000-8000-000000000004",
			workoutID:  "dddddddd-0067-4000-8000-000000000001",
			logged:     []timedSet{{seconds: 60}, {seconds: 30}},
			want:       timedSet{seconds: 60},
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			// One statement per set: the promotion trigger fires per statement,
			// and a session at a time is how the sets actually arrive.
			for i, set := range tt.logged {
				var id string
				require.NoError(t, c.DB.QueryRowContext(ctx, insertTimedSet,
					tt.workoutID, tt.exerciseID, tt.userID, set.distance, set.seconds, i).Scan(&id))
			}

			var got timedSet
			require.NoError(t, c.DB.QueryRowContext(ctx, storedTimedBest, tt.exerciseID).
				Scan(&got.distance, &got.seconds))
			require.InDelta(t, tt.want.distance, got.distance, 0.001, "the record's distance")
			require.Equal(t, tt.want.seconds, got.seconds, "the record's duration")
		})
	}
}

// TestPersonalBestRefreshOfADistanceAndTimeExerciseIsTheFastest covers the
// other half of the rule. Losing a set re-derives the record from the history
// through refresh_personal_bests rather than the promotion above, so the two
// orderings have to agree: the fastest of the sets left holds the record, not
// the slowest.
func TestPersonalBestRefreshOfADistanceAndTimeExerciseIsTheFastest(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	c := container.NewContainer(ctx)
	t.Cleanup(func() { require.NoError(t, c.Terminate(ctx)) })

	_, err := c.DB.ExecContext(ctx, personalBestPaceFixture)
	require.NoError(t, err)

	const (
		userID     = "bbbbbbbb-0067-4000-8000-000000000001"
		exerciseID = "cccccccc-0067-4000-8000-000000000001"
		workoutID  = "dddddddd-0067-4000-8000-000000000001"
	)

	// Three runs of the same 100 m. The fastest holds the record and is then
	// deleted, which leaves the refresh to choose between the other two.
	ids := make([]string, 0, 3)
	for i, seconds := range []int{12, 20, 30} {
		var id string
		require.NoError(t, c.DB.QueryRowContext(ctx, insertTimedSet,
			workoutID, exerciseID, userID, 0.1, seconds, i).Scan(&id))
		ids = append(ids, id)
	}

	_, err = c.DB.ExecContext(ctx, `DELETE FROM public.sets WHERE id = $1`, ids[0])
	require.NoError(t, err)

	var got timedSet
	require.NoError(t, c.DB.QueryRowContext(ctx, storedTimedBest, exerciseID).
		Scan(&got.distance, &got.seconds))
	require.Equal(t, 20, got.seconds, "the fastest of the runs left holds the record")
}

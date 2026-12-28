package migrations_test

import (
	"context"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib" // Register pgx driver
	"github.com/stretchr/testify/require"

	"github.com/crlssn/getstronger/server/weightunit"
)

// Every quarter pound up to 1,000 lb, stored at the hundredth of a kilogram the
// server used to round to. The pounds entered ride along in distance, which the
// migration leaves alone. The second exercise holds the sets it must not touch,
// told apart by their reps.
const fixture067 = `
INSERT INTO public.auth (id, email, password)
VALUES ('aaaaaaaa-0000-4000-8000-000000000671', 'pounds@getstronger.test', ''::bytea);

INSERT INTO public.users (id, auth_id, name, username)
VALUES ('bbbbbbbb-0000-4000-8000-000000000671', 'aaaaaaaa-0000-4000-8000-000000000671', 'Pound Lifter', 'pounds');

INSERT INTO public.exercises (id, user_id, title, metrics)
VALUES ('00000000-0000-4000-8000-000000000671', 'bbbbbbbb-0000-4000-8000-000000000671', 'Every plate', ARRAY ['weight', 'reps']),
       ('00000000-0000-4000-8000-000000000672', 'bbbbbbbb-0000-4000-8000-000000000671', 'Untouched', ARRAY ['weight', 'reps']),
       ('00000000-0000-4000-8000-000000000673', 'bbbbbbbb-0000-4000-8000-000000000671', 'Bench press', ARRAY ['weight', 'reps']);

INSERT INTO public.workouts (id, user_id, name, started_at, finished_at)
VALUES ('cccccccc-0000-4000-8000-000000000671', 'bbbbbbbb-0000-4000-8000-000000000671', 'Pounds', now() - INTERVAL '1 hour', now());

INSERT INTO public.sets (workout_id, exercise_id, user_id, weight, weight_unit, reps, distance)
SELECT 'cccccccc-0000-4000-8000-000000000671', '00000000-0000-4000-8000-000000000671', 'bbbbbbbb-0000-4000-8000-000000000671',
       round(quarters / 4.0 * 0.45359237, 2), 'lb', 5, quarters / 4.0
FROM generate_series(0, 4000) AS quarters;

INSERT INTO public.sets (id, workout_id, exercise_id, user_id, weight, weight_unit, reps, created_at)
VALUES ('dddddddd-0000-4000-8000-000000000671', 'cccccccc-0000-4000-8000-000000000671', '00000000-0000-4000-8000-000000000672', 'bbbbbbbb-0000-4000-8000-000000000671', 61.23, 'kg', 1, now()),
       -- 135.1 lb, which is no quarter of a pound.
       ('dddddddd-0000-4000-8000-000000000672', 'cccccccc-0000-4000-8000-000000000671', '00000000-0000-4000-8000-000000000672', 'bbbbbbbb-0000-4000-8000-000000000671', 61.28, 'lb', 2, now()),
       -- 135 lb of assistance.
       ('dddddddd-0000-4000-8000-000000000673', 'cccccccc-0000-4000-8000-000000000671', '00000000-0000-4000-8000-000000000672', 'bbbbbbbb-0000-4000-8000-000000000671', -61.23, 'lb', 3, now()),
       ('dddddddd-0000-4000-8000-000000000674', 'cccccccc-0000-4000-8000-000000000671', '00000000-0000-4000-8000-000000000673', 'bbbbbbbb-0000-4000-8000-000000000671', 61.23, 'lb', 5, now() - INTERVAL '1 day');
`

func TestMigration067RestoresPoundsToFullPrecision(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	db := runMigration(t, "067", "066_zz_pound_precision_fixture.sql", fixture067)

	rows, err := db.QueryContext(ctx, `
		SELECT distance, weight
		FROM public.sets
		WHERE exercise_id = '00000000-0000-4000-8000-000000000671'`)
	require.NoError(t, err)
	defer func() { require.NoError(t, rows.Close()) }()

	var count int
	for rows.Next() {
		var entered, stored float64
		require.NoError(t, rows.Scan(&entered, &stored))
		// Bit for bit what the server stores now, or a repeat of the weight
		// would outrank the set that reached it first.
		require.InDelta(t, weightunit.ToKilograms(entered, string(weightunit.Pounds)), stored, 0, "%v lb", entered)
		count++
	}
	require.NoError(t, rows.Err())
	require.Equal(t, 4001, count)

	weightOf := func(setID string) float64 {
		var weight float64
		require.NoError(t, db.QueryRowContext(ctx,
			`SELECT weight FROM public.sets WHERE id = $1`, setID).Scan(&weight))
		return weight
	}
	require.InDelta(t, 61.23, weightOf("dddddddd-0000-4000-8000-000000000671"), 0, "a set logged in kilograms is left alone")
	require.InDelta(t, 61.28, weightOf("dddddddd-0000-4000-8000-000000000672"), 0, "a weight that cannot be recovered is left alone")
	require.InDelta(t, weightunit.ToKilograms(-135, string(weightunit.Pounds)),
		weightOf("dddddddd-0000-4000-8000-000000000673"), 0, "assistance is recovered like any other weight")

	_, err = db.ExecContext(ctx, `
		INSERT INTO public.sets (workout_id, exercise_id, user_id, weight, weight_unit, reps)
		VALUES ('cccccccc-0000-4000-8000-000000000671', '00000000-0000-4000-8000-000000000673',
		        'bbbbbbbb-0000-4000-8000-000000000671', $1, 'lb', 5)`,
		weightunit.ToKilograms(135, string(weightunit.Pounds)))
	require.NoError(t, err)

	var record string
	require.NoError(t, db.QueryRowContext(ctx, `
		SELECT set_id
		FROM public.personal_bests
		WHERE exercise_id = '00000000-0000-4000-8000-000000000673'`).Scan(&record))
	require.Equal(t, "dddddddd-0000-4000-8000-000000000674", record, "a repeat of 135 lb is not a new record")
}

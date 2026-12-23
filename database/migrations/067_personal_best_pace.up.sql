-- personal_best_rank (059) returns one array that every query sorts DESC, so
-- every metric in it reads as "more is better". Paired with distance, time
-- does not: the array for a run was [0, 0, distance, duration_seconds], which
-- ranks the furthest run first and then the *slowest* of the runs that far.
-- The 20-second 100 m took the record from the 12-second one and kept it, and
-- logging the 12-second one again never took it back.
--
-- The app's own reading of these movements is the opposite — a session is
-- ranked by seconds per kilometre ascending, and a set row shows a pace — and
-- fourteen of the library's exercises are measured this way: run, sprint, hill
-- sprint, walk, ruck walk, treadmill run and walk among them.
--
-- So the element is negated where time is paired with distance: furthest
-- first, then quickest at that distance, out of an array the callers still
-- sort one way. Time measured on its own is untouched — a longer plank is the
-- better hold.
CREATE OR REPLACE FUNCTION public.personal_best_rank(_metrics TEXT[], _weight DOUBLE PRECISION, _reps INT,
                                                     _distance DOUBLE PRECISION, _duration_seconds INT)
    RETURNS DOUBLE PRECISION[]
    LANGUAGE sql
    IMMUTABLE
    PARALLEL SAFE
AS
$$
SELECT ARRAY [
    CASE WHEN 'weight' = ANY (_metrics) THEN _weight ELSE 0 END,
    CASE WHEN 'reps' = ANY (_metrics) THEN _reps ELSE 0 END,
    CASE WHEN 'distance' = ANY (_metrics) THEN _distance ELSE 0 END,
    CASE
        WHEN 'time' = ANY (_metrics) AND 'distance' = ANY (_metrics)
            -- duration_seconds defaults to 0 (029), so a distance saved with
            -- its time left off would negate to the fastest run on record. An
            -- unmeasured time is no pace, so it sorts last instead.
            THEN CASE
                     WHEN _duration_seconds > 0 THEN -_duration_seconds
                     ELSE '-Infinity'::DOUBLE PRECISION
                 END
        WHEN 'time' = ANY (_metrics) THEN _duration_seconds
        ELSE 0
        END
    ];
$$;

-- Every record already stored for one of these exercises was decided the old
-- way, so each is re-derived from the sets that hold it. refresh_personal_bests
-- takes the pairs pairwise, which is what the two arrays build.
WITH stale AS (SELECT pb.user_id, pb.exercise_id
               FROM public.personal_bests pb
                        JOIN public.exercises e ON e.id = pb.exercise_id
               WHERE 'time' = ANY (e.metrics)
                 AND 'distance' = ANY (e.metrics))
SELECT public.refresh_personal_bests(array_agg(user_id), array_agg(exercise_id))
FROM stale;

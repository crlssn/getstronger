-- A refresh re-derives a record from the history without the lock a promotion
-- takes (062), so the two could each decide one pair at once. A refresh that
-- read the sets before a concurrent save committed wrote a record without the
-- save's set, and kept it, since promotion never reads the history again. A
-- refresh holding the record's row lock and then inserting deadlocked against
-- a promotion holding the pair's lock. And a promotion that read a set before a
-- concurrent delete committed tried to store it after it was gone.
--
-- So a refresh takes the same lock, in the same order, before it reads the
-- sets. PL/pgSQL rather than SQL so the query after the lock takes a fresh
-- snapshot, one that includes whatever the transaction it waited on committed.
CREATE OR REPLACE FUNCTION public.refresh_personal_bests(_user_ids UUID[], _exercise_ids UUID[])
    RETURNS void
    LANGUAGE plpgsql
AS
$$
DECLARE
    _pair RECORD;
BEGIN
    FOR _pair IN SELECT DISTINCT p.user_id, p.exercise_id
                 FROM unnest(_user_ids, _exercise_ids) AS p(user_id, exercise_id)
                 ORDER BY p.user_id, p.exercise_id
        LOOP
            PERFORM pg_advisory_xact_lock(hashtext(_pair.user_id::TEXT), hashtext(_pair.exercise_id::TEXT));
        END LOOP;

    WITH pairs AS (SELECT DISTINCT p.user_id, p.exercise_id
                   FROM unnest(_user_ids, _exercise_ids) AS p(user_id, exercise_id)),
         best AS (SELECT DISTINCT ON (s.user_id, s.exercise_id) s.user_id, s.exercise_id, s.id AS set_id
                  FROM pairs p
                           JOIN public.sets s ON s.user_id = p.user_id AND s.exercise_id = p.exercise_id
                           JOIN public.exercises e ON e.id = s.exercise_id
                  ORDER BY s.user_id,
                           s.exercise_id,
                           public.personal_best_rank(e.metrics, s.weight, s.reps, s.distance, s.duration_seconds) DESC,
                           s.created_at,
                           s.position,
                           s.id),
         -- A pair whose last set is gone holds no record any more.
         retired AS (
             DELETE FROM public.personal_bests pb
                 USING pairs p
                 WHERE pb.user_id = p.user_id
                     AND pb.exercise_id = p.exercise_id
                     AND NOT EXISTS (SELECT 1
                                     FROM best b
                                     WHERE b.user_id = pb.user_id
                                       AND b.exercise_id = pb.exercise_id))
    INSERT
    INTO public.personal_bests (user_id, exercise_id, set_id)
    SELECT user_id, exercise_id, set_id
    FROM best
    ON CONFLICT (user_id, exercise_id) DO UPDATE SET set_id = EXCLUDED.set_id;
END;
$$;

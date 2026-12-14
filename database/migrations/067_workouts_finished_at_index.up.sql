-- Workout lists now page newest-first by (finished_at, id): when a session was
-- trained, not when it was saved, so a backdated or offline-queued session no
-- longer reads as the latest. 051's (user_id, created_at, id) index ordered
-- the old cursor; nothing orders workouts by created_at any more, and the new
-- index leads with user_id, so workouts_user_id_fkey's cascade still finds one.
CREATE INDEX workouts_user_id_finished_at_id_idx
    ON public.workouts (user_id, finished_at, id);

DROP INDEX public.workouts_user_id_created_at_id_idx;

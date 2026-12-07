-- Deleting an account swept notifications naming it as their actor, but not
-- those naming one of its workouts with someone else as actor. The list skips
-- a notification whose workout is gone while the unread count still counts it,
-- so each one left behind keeps a badge lit that nothing can clear.
DELETE
FROM public.notifications n
WHERE n.payload ->> 'workoutId' IS NOT NULL
  AND NOT EXISTS (SELECT 1
                  FROM public.workouts w
                  WHERE w.id::TEXT = n.payload ->> 'workoutId');

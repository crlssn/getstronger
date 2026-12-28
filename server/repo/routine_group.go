package repo

import (
	"context"
	"fmt"

	"github.com/aarondl/opt/omit"
	"github.com/aarondl/opt/omitnull"
	"github.com/gofrs/uuid/v5"
	"github.com/lib/pq"
	"github.com/stephenafamo/bob"
	"github.com/stephenafamo/bob/dialect/psql/sm"

	"github.com/crlssn/getstronger/server/gen/models"
	"github.com/crlssn/getstronger/server/safe"
	"github.com/crlssn/getstronger/server/training"
)

const (
	routineGroupFirstPosition   = 0
	routineExerciseFirstPositon = 1
)

// ListRoutineGroups returns a routine's groups in training order, each carrying
// its exercises in the order the routine works through them.
func (r *Repo) ListRoutineGroups(ctx context.Context, routineID uuid.UUID) ([]*training.RoutineGroup, error) {
	id := routineID

	groups, err := models.RoutineGroups.Query(
		models.SelectWhere.RoutineGroups.RoutineID.EQ(id),
		sm.OrderBy(models.RoutineGroups.Columns.Position),
	).All(ctx, r.bobExec())
	if err != nil {
		return nil, fmt.Errorf("routine groups fetch: %w", err)
	}

	links, err := models.ExercisesRoutines.Query(
		models.SelectWhere.ExercisesRoutines.RoutineID.EQ(id),
		sm.OrderBy(models.ExercisesRoutines.Columns.Position),
	).All(ctx, r.bobExec())
	if err != nil {
		return nil, fmt.Errorf("routine exercise links fetch: %w", err)
	}

	exercisesByID, err := r.exercisesByID(ctx, links)
	if err != nil {
		return nil, err
	}

	parsed := make([]*training.RoutineGroup, 0, len(groups))
	byID := make(map[uuid.UUID]*training.RoutineGroup, len(groups))
	for _, group := range groups {
		parsedGroup := &training.RoutineGroup{
			ID:                          group.ID,
			Mode:                        group.Mode,
			RestBetweenExercisesSeconds: group.RestBetweenExercisesSeconds,
			RestBetweenRoundsSeconds:    group.RestBetweenRoundsSeconds,
			Rounds:                      group.Rounds,
			Role:                        group.Role.GetOrZero(),
			SkipLastOnFinalRound:        group.SkipLastOnFinalRound,
			Title:                       group.Title,
			Exercises:                   make([]training.RoutineExercise, 0, len(links)),
		}
		parsed = append(parsed, parsedGroup)
		byID[group.ID] = parsedGroup
	}

	for _, link := range links {
		group, ok := byID[link.GroupID]
		if !ok {
			continue
		}
		exercise, ok := exercisesByID[link.ExerciseID]
		if !ok {
			continue
		}

		group.Exercises = append(group.Exercises, training.RoutineExercise{
			Exercise:              exercise,
			RestSeconds:           link.RestSeconds,
			TargetDurationSeconds: link.TargetDurationSeconds,
			Tracking:              link.Tracking,
			Sets:                  link.Sets,
			TargetDistanceMeters:  link.TargetDistanceMeters,
		})
	}

	return parsed, nil
}

func (r *Repo) exercisesByID(ctx context.Context, links models.ExercisesRoutineSlice) (map[uuid.UUID]*training.Exercise, error) {
	exerciseIDs := make([]uuid.UUID, 0, len(links))
	for _, link := range links {
		exerciseIDs = append(exerciseIDs, link.ExerciseID)
	}

	exercisesByID := make(map[uuid.UUID]*training.Exercise, len(exerciseIDs))
	if len(exerciseIDs) == 0 {
		return exercisesByID, nil
	}

	exercises, err := models.Exercises.Query(
		models.SelectWhere.Exercises.ID.In(exerciseIDs...),
	).All(ctx, r.bobExec())
	if err != nil {
		return nil, fmt.Errorf("routine group exercises fetch: %w", err)
	}

	for _, exercise := range exercises {
		exercisesByID[exercise.ID] = exerciseFromRow(exercise)
	}

	return exercisesByID, nil
}

// SetRoutineGroups replaces a routine's groups and the exercises in them. The
// flat exercise order follows the groups read end to end.
func (r *Repo) SetRoutineGroups(ctx context.Context, routine *training.Routine, groups []training.RoutineGroupDraft, exercises []*training.Exercise) error {
	exerciseIDs := make([]uuid.UUID, 0, len(exercises))
	for _, exercise := range exercises {
		exerciseIDs = append(exerciseIDs, exercise.ID)
	}

	if err := setRoutineGroups(
		ctx, r.bobExec(), routine.ID, training.NormalizeRoutineGroups(groups, exerciseIDs), exercises,
	); err != nil {
		return fmt.Errorf("routine groups set: %w", err)
	}

	return nil
}

// nullRole is the role column a block stores. A block outside an interval
// routine has no place in one, which the column says by holding nothing.
func nullRole(role training.RoutineGroupRole) omitnull.Val[training.RoutineGroupRole] {
	if !role.Valid() {
		var absent omitnull.Val[training.RoutineGroupRole]
		absent.Null()
		return absent
	}

	return omitnull.From(role)
}

// newOccurrenceRests is what each of these exercises rests for where a routine
// has just started training it, by exercise ID.
func newOccurrenceRests(exercises []*training.Exercise) map[uuid.UUID]int32 {
	rests := make(map[uuid.UUID]int32, len(exercises))
	for _, exercise := range exercises {
		rests[exercise.ID] = training.NewOccurrenceRestSeconds(exercise.Metrics)
	}

	return rests
}

// occurrenceRest is the rest a link row stores. Every row carries one, so a
// save that says nothing about an occurrence — an older client, or one that
// named no groups at all — takes the rest a new occurrence starts at.
func occurrenceRest(exercise training.RoutineExerciseDraft, newRests map[uuid.UUID]int32) int32 {
	if exercise.RestSeconds != nil {
		return *exercise.RestSeconds
	}
	if rest, ok := newRests[exercise.ExerciseID]; ok {
		return rest
	}

	return training.DefaultRestSeconds
}

// setRoutineGroups rewrites a routine's groups and exercise links. The groups
// are expected to be normalized: every exercise ID belongs to the routine's
// owner and appears exactly once.
func setRoutineGroups(
	ctx context.Context, exec bob.Executor, routineID uuid.UUID,
	groups []training.RoutineGroupDraft, exercises []*training.Exercise,
) error {
	newRests := newOccurrenceRests(exercises)

	if _, err := models.ExercisesRoutines.Delete(
		models.DeleteWhere.ExercisesRoutines.RoutineID.EQ(routineID),
	).Exec(ctx, exec); err != nil {
		return fmt.Errorf("routine exercises delete: %w", err)
	}

	if _, err := models.RoutineGroups.Delete(
		models.DeleteWhere.RoutineGroups.RoutineID.EQ(routineID),
	).Exec(ctx, exec); err != nil {
		return fmt.Errorf("routine groups delete: %w", err)
	}

	position := routineExerciseFirstPositon
	for index, group := range groups {
		inserted, err := models.RoutineGroups.Insert(&models.RoutineGroupSetter{
			RoutineID:                   omit.From(routineID),
			Position:                    omit.From(safe.Int32FromInt(index)),
			Mode:                        omit.From(group.Mode),
			RestBetweenExercisesSeconds: omit.From(group.RestBetweenExercisesSeconds),
			RestBetweenRoundsSeconds:    omit.From(group.RestBetweenRoundsSeconds),
			Rounds:                      omit.From(group.Rounds),
			Role:                        nullRole(group.Role),
			SkipLastOnFinalRound:        omit.From(group.SkipLastOnFinalRound),
			Title:                       omit.From(group.Title),
		}).One(ctx, exec)
		if err != nil {
			return fmt.Errorf("routine group insert: %w", err)
		}

		links := make([]*models.ExercisesRoutineSetter, 0, len(group.Exercises))
		for _, exercise := range group.Exercises {
			links = append(links, &models.ExercisesRoutineSetter{
				RoutineID:             omit.From(routineID),
				ExerciseID:            omit.From(exercise.ExerciseID),
				GroupID:               omit.From(inserted.ID),
				Position:              omit.From(safe.Int32FromInt(position)),
				RestSeconds:           omit.From(occurrenceRest(exercise, newRests)),
				TargetDurationSeconds: omit.From(exercise.TargetDurationSeconds),
				Tracking:              omit.From(exercise.Tracking),
				Sets:                  omit.From(exercise.Sets),
				TargetDistanceMeters:  omit.From(exercise.TargetDistanceMeters),
			})
			position++
		}

		if len(links) == 0 {
			continue
		}

		if _, err = models.ExercisesRoutines.Insert(bob.ToMods(links...)).Exec(ctx, exec); err != nil {
			return fmt.Errorf("routine exercises insert: %w", err)
		}
	}

	return nil
}

// ensureRoutineGroup gives a routine somewhere to put an exercise. Routines
// always have at least one group; this covers the ones that somehow do not.
func ensureRoutineGroup(ctx context.Context, exec sqlExecutor, routineID uuid.UUID) error {
	if _, err := exec.ExecContext(
		ctx, `
INSERT INTO public.routine_groups (routine_id, position, mode)
SELECT $1, $2, $3
WHERE NOT EXISTS (SELECT 1 FROM public.routine_groups WHERE routine_id = $1)`,
		routineID, routineGroupFirstPosition, training.RoutineGroupModeStraight,
	); err != nil {
		return fmt.Errorf("routine group insert: %w", err)
	}

	return nil
}

// removeExerciseFromRoutines takes an exercise out of every block it is trained
// in, and drops the blocks that leaves empty. It must run in a transaction.
func (r *Repo) removeExerciseFromRoutines(ctx context.Context, exerciseID uuid.UUID) error {
	rows, err := r.sqlExec().QueryContext(ctx, `
DELETE FROM public.exercises_routines WHERE exercise_id = $1 RETURNING group_id`, exerciseID)
	if err != nil {
		return fmt.Errorf("routine exercise links delete: %w", err)
	}

	groupIDs, err := scanIDs(rows)
	if err != nil {
		return err
	}

	// Deleting a block cascades to its exercises. The lock waits out anyone
	// adding one, and the delete is a separate statement so that it sees it.
	if _, err = r.sqlExec().ExecContext(ctx, `
SELECT 1 FROM public.routine_groups WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, pq.Array(groupIDs)); err != nil {
		return fmt.Errorf("emptied routine groups lock: %w", err)
	}

	if _, err = r.sqlExec().ExecContext(ctx, `
DELETE FROM public.routine_groups g
WHERE g.id = ANY($1::uuid[])
  AND NOT EXISTS (SELECT 1 FROM public.exercises_routines er WHERE er.group_id = g.id)`, pq.Array(groupIDs)); err != nil {
		return fmt.Errorf("emptied routine groups delete: %w", err)
	}

	return nil
}

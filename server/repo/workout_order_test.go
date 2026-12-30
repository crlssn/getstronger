package repo_test

import (
	"context"
	"math"
	"slices"
	"time"

	"github.com/aarondl/opt/omit"
	"github.com/gofrs/uuid/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/stephenafamo/bob"

	"github.com/crlssn/getstronger/server/gen/models"
	"github.com/crlssn/getstronger/server/repo"
	"github.com/crlssn/getstronger/server/testing/factory"
	"github.com/crlssn/getstronger/server/training"
)

// The workout page draws a session from its blocks, so dragging an exercise in
// the edit form has to move it there and not only in the flat list.
func (s *repoSuite) TestUpdateWorkoutSetsReordersACircuit() {
	ctx := context.Background()
	userID, exerciseIDs := s.newExercises(3)
	press, squat, row := exerciseIDs[0], exerciseIDs[1], exerciseIDs[2]
	workoutID := s.newBlockedWorkout(userID, []uuid.UUID{press, squat, row})

	s.reorderWorkout(workoutID, row, press, squat)

	s.Require().Equal([][]uuid.UUID{{row, press, squat}}, s.blockExercises(ctx, workoutID))
	s.Require().Equal([]uuid.UUID{row, press, squat}, s.readExercises(ctx, workoutID))
}

// A flat list cannot move an exercise to another block, so each block takes
// only the order of its own exercises from it.
func (s *repoSuite) TestUpdateWorkoutSetsReordersWithinEachBlock() {
	ctx := context.Background()
	userID, exerciseIDs := s.newExercises(4)
	press, squat, row, lunge := exerciseIDs[0], exerciseIDs[1], exerciseIDs[2], exerciseIDs[3]
	workoutID := s.newBlockedWorkout(userID, []uuid.UUID{press, squat}, []uuid.UUID{row, lunge})

	s.reorderWorkout(workoutID, lunge, squat, row, press)

	s.Require().Equal([][]uuid.UUID{{squat, press}, {lunge, row}}, s.blockExercises(ctx, workoutID))
	s.Require().Equal([]uuid.UUID{squat, press, lunge, row}, s.readExercises(ctx, workoutID))
}

// The walk warms up and closes each round, but the flat list names it once and
// first. Saving that list unchanged must not move the walk ahead of the run.
func (s *repoSuite) TestUpdateWorkoutSetsLeavesAnExerciseOfSeveralBlocksInPlace() {
	ctx := context.Background()
	userID, exerciseIDs := s.newExercises(3)
	walk, run, sprint := exerciseIDs[0], exerciseIDs[1], exerciseIDs[2]
	workoutID := s.newBlockedWorkout(userID, []uuid.UUID{walk}, []uuid.UUID{run, walk, sprint})

	s.Require().Equal([]uuid.UUID{walk, run, sprint}, s.readExercises(ctx, workoutID))

	s.reorderWorkout(workoutID, walk, run, sprint)
	s.Require().Equal([][]uuid.UUID{{walk}, {run, walk, sprint}}, s.blockExercises(ctx, workoutID))

	s.reorderWorkout(workoutID, walk, sprint, run)
	s.Require().Equal([][]uuid.UUID{{walk}, {sprint, walk, run}}, s.blockExercises(ctx, workoutID))
}

// An order the store cannot write fails the whole edit rather than saving the
// sets under the old one. A position at the column's limit is what refuses it.
func (s *repoSuite) TestUpdateWorkoutSetsSavesNothingWhenTheOrderIsRefused() {
	ctx := context.Background()
	userID, exerciseIDs := s.newExercises(2)
	press, squat := exerciseIDs[0], exerciseIDs[1]
	workoutID := s.newBlockedWorkout(userID, []uuid.UUID{press, squat})

	_, err := models.WorkoutGroupExercises.Update(
		models.WorkoutGroupExerciseSetter{Position: omit.From(int32(math.MaxInt32))}.UpdateMod(),
		models.UpdateWhere.WorkoutGroupExercises.ExerciseID.EQ(squat),
	).Exec(ctx, bob.NewDB(s.container.DB))
	s.Require().NoError(err)

	err = s.repo.UpdateWorkoutSets(ctx, repo.UpdateWorkoutSetsParams{
		WorkoutID: workoutID,
		ExerciseSets: []repo.ExerciseSet{
			{ExerciseID: squat, Sets: []repo.Set{{Reps: 12}}},
			{ExerciseID: press, Sets: []repo.Set{{Reps: 12}}},
		},
	})

	const numericValueOutOfRange = "22003"
	var pgErr *pgconn.PgError
	s.Require().ErrorAs(err, &pgErr)
	s.Require().Equal(numericValueOutOfRange, pgErr.Code)
	s.Require().Equal([][]uuid.UUID{{press, squat}}, s.blockExercises(ctx, workoutID))

	workout, err := s.repo.GetWorkout(ctx, repo.GetWorkoutWithID(workoutID), repo.GetWorkoutLoadSets())
	s.Require().NoError(err)
	s.Require().Len(workout.Sets, 2)
	for _, set := range workout.Sets {
		s.Require().EqualValues(5, set.Reps)
	}
}

// The rows are written against the blocks' order, which is what reused space
// in the table does to a workout nobody edited.
func (s *repoSuite) TestWorkoutSetsReadInBlockOrder() {
	ctx := context.Background()
	userID, exerciseIDs := s.newExercises(3)
	press, squat, row := exerciseIDs[0], exerciseIDs[1], exerciseIDs[2]

	workout, err := s.repo.CreateWorkout(ctx, repo.CreateWorkoutParams{
		Name:       "Shuffled",
		UserID:     userID,
		StartedAt:  time.Now(),
		FinishedAt: time.Now().Add(time.Hour),
		ExerciseSets: []repo.ExerciseSet{
			{ExerciseID: row, Sets: []repo.Set{{Reps: 1}, {Reps: 2}}},
			{ExerciseID: squat, Sets: []repo.Set{{Reps: 1}, {Reps: 2}}},
			{ExerciseID: press, Sets: []repo.Set{{Reps: 1}, {Reps: 2}}},
		},
		Groups: []training.WorkoutGroup{
			{Mode: training.RoutineGroupModeStraight, Exercises: []training.WorkoutGroupExerciseSets{
				{ExerciseID: press, SetPositions: []int{0, 1}},
				{ExerciseID: squat, SetPositions: []int{0, 1}},
			}},
			{Mode: training.RoutineGroupModeStraight, Exercises: []training.WorkoutGroupExerciseSets{
				{ExerciseID: row, SetPositions: []int{0, 1}},
			}},
		},
	})
	s.Require().NoError(err)

	s.Require().Equal([]uuid.UUID{press, squat, row}, s.readExercises(ctx, workout.ID))

	listed, err := s.repo.ListWorkouts(ctx, repo.ListWorkoutsWithUserIDs(userID), repo.ListWorkoutsLoadSets())
	s.Require().NoError(err)
	s.Require().Len(listed, 1)
	s.Require().Equal([]uuid.UUID{press, squat, row}, exercisesInOrder(listed[0].Sets))
}

// A workout logged before blocks were recorded has only the time each set was
// stored to go by.
func (s *repoSuite) TestWorkoutSetsWithoutABlockReadInTheOrderStored() {
	ctx := context.Background()
	userID, exerciseIDs := s.newExercises(2)
	press, squat := exerciseIDs[0], exerciseIDs[1]
	workout := s.factory.NewWorkout(factory.WorkoutUserID(userID))

	for index, exerciseID := range []uuid.UUID{squat, press} {
		s.factory.NewSet(
			factory.SetUserID(userID),
			factory.SetWorkoutID(workout.ID),
			factory.SetExerciseID(exerciseID),
			factory.SetCreatedAt(workout.CreatedAt.Add(-time.Duration(index)*time.Minute)),
		)
	}

	s.Require().Equal([]uuid.UUID{press, squat}, s.readExercises(ctx, workout.ID))
}

func (s *repoSuite) newExercises(count int) (uuid.UUID, []uuid.UUID) {
	user := s.factory.NewUser()

	ids := make([]uuid.UUID, 0, count)
	for range count {
		ids = append(ids, s.factory.NewExercise(factory.ExerciseUserID(user.ID)).ID)
	}

	return user.ID, ids
}

// newBlockedWorkout saves a workout trained in these blocks, one set for every
// time a block names an exercise.
func (s *repoSuite) newBlockedWorkout(userID uuid.UUID, blocks ...[]uuid.UUID) uuid.UUID {
	var exerciseSets []repo.ExerciseSet
	groups := make([]training.WorkoutGroup, 0, len(blocks))

	for _, block := range blocks {
		group := training.WorkoutGroup{Mode: training.RoutineGroupModeCircuit, Rounds: 1}
		for _, exerciseID := range block {
			index := slices.IndexFunc(exerciseSets, func(set repo.ExerciseSet) bool {
				return set.ExerciseID == exerciseID
			})
			if index < 0 {
				index = len(exerciseSets)
				exerciseSets = append(exerciseSets, repo.ExerciseSet{ExerciseID: exerciseID})
			}

			group.Exercises = append(group.Exercises, training.WorkoutGroupExerciseSets{
				ExerciseID:   exerciseID,
				SetPositions: []int{len(exerciseSets[index].Sets)},
			})
			exerciseSets[index].Sets = append(exerciseSets[index].Sets, repo.Set{Reps: 5})
		}
		groups = append(groups, group)
	}

	workout, err := s.repo.CreateWorkout(context.Background(), repo.CreateWorkoutParams{
		Name:         "Blocks",
		UserID:       userID,
		StartedAt:    time.Now(),
		FinishedAt:   time.Now().Add(time.Hour),
		ExerciseSets: exerciseSets,
		Groups:       groups,
	})
	s.Require().NoError(err)

	return workout.ID
}

// reorderWorkout submits the workout's own sets back with its exercises in
// this order, as the edit form does.
func (s *repoSuite) reorderWorkout(workoutID uuid.UUID, exerciseIDs ...uuid.UUID) {
	ctx := context.Background()
	workout, err := s.repo.GetWorkout(ctx, repo.GetWorkoutWithID(workoutID), repo.GetWorkoutLoadSets())
	s.Require().NoError(err)

	exerciseSets := make([]repo.ExerciseSet, 0, len(exerciseIDs))
	for _, exerciseID := range exerciseIDs {
		exerciseSet := repo.ExerciseSet{ExerciseID: exerciseID}
		for _, set := range workout.Sets {
			if set.ExerciseID == exerciseID {
				exerciseSet.Sets = append(exerciseSet.Sets, repo.Set{ID: set.ID, Reps: 5})
			}
		}
		exerciseSets = append(exerciseSets, exerciseSet)
	}

	s.Require().NoError(s.repo.UpdateWorkoutSets(ctx, repo.UpdateWorkoutSetsParams{
		WorkoutID:    workoutID,
		ExerciseSets: exerciseSets,
	}))
}

func (s *repoSuite) blockExercises(ctx context.Context, workoutID uuid.UUID) [][]uuid.UUID {
	groups, err := s.repo.ListWorkoutGroups(ctx, workoutID)
	s.Require().NoError(err)

	blocks := make([][]uuid.UUID, 0, len(groups[workoutID]))
	for _, group := range groups[workoutID] {
		block := make([]uuid.UUID, 0, len(group.Exercises))
		for _, occurrence := range group.Exercises {
			block = append(block, occurrence.ExerciseID)
		}
		blocks = append(blocks, block)
	}

	return blocks
}

func (s *repoSuite) readExercises(ctx context.Context, workoutID uuid.UUID) []uuid.UUID {
	workout, err := s.repo.GetWorkout(ctx, repo.GetWorkoutWithID(workoutID), repo.GetWorkoutLoadSets())
	s.Require().NoError(err)

	return exercisesInOrder(workout.Sets)
}

// exercisesInOrder is each exercise once, where its first set was read.
func exercisesInOrder(sets []*training.Set) []uuid.UUID {
	var ids []uuid.UUID
	for _, set := range sets {
		if !slices.Contains(ids, set.ExerciseID) {
			ids = append(ids, set.ExerciseID)
		}
	}

	return ids
}

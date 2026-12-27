package v1_test

import (
	"archive/zip"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io/fs"
	"log"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/gofrs/uuid/v5"
	"github.com/stretchr/testify/suite"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"
	"google.golang.org/protobuf/types/known/timestamppb"

	"github.com/stephenafamo/bob"

	"github.com/crlssn/getstronger/server/distanceunit"
	"github.com/crlssn/getstronger/server/gen/models"
	apiv1 "github.com/crlssn/getstronger/server/gen/proto/api/v1"
	"github.com/crlssn/getstronger/server/gen/proto/api/v1/apiv1connect"
	"github.com/crlssn/getstronger/server/pubsub"
	"github.com/crlssn/getstronger/server/pubsub/events"
	"github.com/crlssn/getstronger/server/repo"
	handlers "github.com/crlssn/getstronger/server/rpc/handlers/v1"
	"github.com/crlssn/getstronger/server/testing/container"
	"github.com/crlssn/getstronger/server/testing/factory"
	"github.com/crlssn/getstronger/server/training"
	"github.com/crlssn/getstronger/server/weightunit"
	"github.com/crlssn/getstronger/server/xcontext"
)

type workoutSuite struct {
	suite.Suite

	repo    *repo.Repo
	handler apiv1connect.WorkoutServiceHandler

	factory   *factory.Factory
	container *container.Container
}

func TestWorkoutSuite(t *testing.T) {
	t.Parallel()
	suite.Run(t, new(workoutSuite))
}

func (s *workoutSuite) SetupSuite() {
	ctx := context.Background()
	s.container = container.NewContainer(ctx)
	s.factory = factory.NewFactory(s.container.DB)
	s.repo = repo.New(s.container.DB)
	// PostComment publishes, so the suite needs a real bus: nothing subscribes,
	// which leaves the event persisted and buffered, exactly as a dropped one is.
	s.handler = handlers.NewWorkoutHandler(s.repo, pubsub.New(pubsub.Params{
		Log:   zap.NewExample(),
		Store: s.repo,
	}))

	s.T().Cleanup(func() {
		if err := s.container.Terminate(ctx); err != nil {
			log.Fatalf("Clean container: %s", err)
		}
	})
}

func (s *workoutSuite) TestCreateWorkout() {
	type expected struct {
		err error
	}

	type test struct {
		name     string
		req      *connect.Request[apiv1.CreateWorkoutRequest]
		init     func(test test, userID string)
		expected expected
	}

	tests := []test{
		{
			name: "ok_create_workout",
			req: &connect.Request[apiv1.CreateWorkoutRequest]{
				Msg: &apiv1.CreateWorkoutRequest{
					RoutineId: uuid.Must(uuid.NewV4()).String(),
					ExerciseSets: []*apiv1.ExerciseSets{
						{
							Exercise: &apiv1.Exercise{
								Id: uuid.Must(uuid.NewV4()).String(),
							},
							Sets: []*apiv1.Set{
								{
									Id:     uuid.Must(uuid.NewV4()).String(),
									Reps:   s.factory.Faker.Int32(),
									Weight: s.factory.Faker.Float64(),
								},
							},
						},
					},
					StartedAt:  timestamppb.Now(),
					FinishedAt: timestamppb.New(time.Now().Add(1 * time.Hour)),
					Note:       "Note",
				},
			},
			init: func(t test, userID string) {
				for _, es := range t.req.Msg.GetExerciseSets() {
					s.factory.NewExercise(
						factory.ExerciseID(es.GetExercise().GetId()),
						factory.ExerciseUserID(userID),
					)
				}

				s.factory.NewRoutine(
					factory.RoutineID(t.req.Msg.GetRoutineId()),
					factory.RoutineUserID(userID),
				)
			},
			expected: expected{
				err: nil,
			},
		},
		{
			name: "err_routine_not_found_unexpected_routine_id",
			req: &connect.Request[apiv1.CreateWorkoutRequest]{
				Msg: &apiv1.CreateWorkoutRequest{
					RoutineId: uuid.Must(uuid.NewV4()).String(),
				},
			},
			init: func(_ test, userID string) {
				s.factory.NewRoutine(
					factory.RoutineID(uuid.Must(uuid.NewV4()).String()),
					factory.RoutineUserID(userID),
				)
			},
			expected: expected{
				err: connect.NewError(connect.CodeFailedPrecondition, nil),
			},
		},
		{
			name: "err_routine_not_found_unexpected_user_id",
			req: &connect.Request[apiv1.CreateWorkoutRequest]{
				Msg: &apiv1.CreateWorkoutRequest{
					RoutineId: uuid.Must(uuid.NewV4()).String(),
				},
			},
			init: func(t test, _ string) {
				user := s.factory.NewUser()
				s.factory.NewRoutine(
					factory.RoutineID(t.req.Msg.GetRoutineId()),
					factory.RoutineUserID(user.ID),
				)
			},
			expected: expected{
				err: connect.NewError(connect.CodeFailedPrecondition, nil),
			},
		},
		{
			name: "err_invalid_timestamps",
			req: &connect.Request[apiv1.CreateWorkoutRequest]{
				Msg: &apiv1.CreateWorkoutRequest{
					StartedAt:  timestamppb.New(time.Now().Add(time.Minute)),
					FinishedAt: timestamppb.New(time.Now()),
				},
			},
			init: func(_ test, _ string) {},
			expected: expected{
				err: connect.NewError(connect.CodeInvalidArgument, training.ErrWorkoutStartsAfterFinish),
			},
		},
	}

	for _, t := range tests {
		s.Run(t.name, func() {
			user := s.factory.NewUser()
			ctx := xcontext.WithUserID(context.Background(), user.ID)
			ctx = xcontext.WithLogger(ctx, zap.NewExample())

			t.init(t, user.ID.String())
			res, err := s.handler.CreateWorkout(ctx, t.req)
			if t.expected.err != nil {
				s.Require().Nil(res)
				s.Require().Error(err)
				s.Require().Equal(t.expected.err.Error(), err.Error())
				return
			}

			s.Require().NotNil(res)
			s.Require().NoError(err)

			w, err := models.FindWorkout(ctx, bob.NewDB(s.container.DB), nativeUUID(res.Msg.GetWorkoutId()))
			s.Require().NoError(err)
			s.Require().NotNil(w)
		})
	}
}

func (s *workoutSuite) TestCreateWorkoutAdvancesActivePlan() {
	user := s.factory.NewUser()
	routine := s.factory.NewRoutine(factory.RoutineUserID(user.ID))
	nextRoutine := s.factory.NewRoutine(factory.RoutineUserID(user.ID))
	exercise := s.factory.NewExercise(factory.ExerciseUserID(user.ID))
	planRepo := repo.New(s.container.DB)
	plan, err := planRepo.CreatePlan(context.Background(), repo.CreatePlanParams{
		UserID:     user.ID,
		Name:       "Rotation",
		RoutineIDs: []uuid.UUID{routine.ID, nextRoutine.ID},
	})
	s.Require().NoError(err)
	plan, err = planRepo.SetActivePlan(context.Background(), plan.ID, user.ID)
	s.Require().NoError(err)

	ctx := xcontext.WithUserID(context.Background(), user.ID)
	ctx = xcontext.WithLogger(ctx, zap.NewExample())
	response, err := s.handler.CreateWorkout(ctx, connect.NewRequest(&apiv1.CreateWorkoutRequest{
		RoutineId: routine.ID.String(),
		PlanId:    plan.ID.String(),
		ExerciseSets: []*apiv1.ExerciseSets{{
			Exercise: &apiv1.Exercise{Id: exercise.ID.String()},
			Sets:     []*apiv1.Set{{Reps: 5, Weight: 50}},
		}},
		StartedAt:  timestamppb.Now(),
		FinishedAt: timestamppb.New(time.Now().Add(time.Hour)),
	}))
	s.Require().NoError(err)
	s.Require().NotEmpty(response.Msg.GetWorkoutId())

	advanced, err := planRepo.GetActivePlan(context.Background(), user.ID)
	s.Require().NoError(err)
	s.Require().Equal(1, advanced.CurrentPosition)
}

// A save the server committed but never answered is sent again: the offline
// queue replays it on reconnect, and a finish that timed out is pressed again.
// The key it carries makes the repeat answer with the first save rather than
// store a second one, and the plan the first advanced stays where it is.
func (s *workoutSuite) TestCreateWorkoutRepeatedWithItsKeyIsSavedOnce() {
	user := s.factory.NewUser()
	routine := s.factory.NewRoutine(factory.RoutineUserID(user.ID))
	nextRoutine := s.factory.NewRoutine(factory.RoutineUserID(user.ID))
	exercise := s.factory.NewExercise(factory.ExerciseUserID(user.ID))
	planRepo := repo.New(s.container.DB)
	plan, err := planRepo.CreatePlan(context.Background(), repo.CreatePlanParams{
		UserID:     user.ID,
		Name:       "Rotation",
		RoutineIDs: []uuid.UUID{routine.ID, nextRoutine.ID},
	})
	s.Require().NoError(err)
	plan, err = planRepo.SetActivePlan(context.Background(), plan.ID, user.ID)
	s.Require().NoError(err)

	ctx := xcontext.WithUserID(context.Background(), user.ID)
	ctx = xcontext.WithLogger(ctx, zap.NewExample())
	key := uuid.Must(uuid.NewV4()).String()
	request := func() *connect.Request[apiv1.CreateWorkoutRequest] {
		return connect.NewRequest(&apiv1.CreateWorkoutRequest{
			RoutineId: routine.ID.String(),
			PlanId:    plan.ID.String(),
			ExerciseSets: []*apiv1.ExerciseSets{{
				Exercise: &apiv1.Exercise{Id: exercise.ID.String()},
				Sets:     []*apiv1.Set{{Reps: 5, Weight: 50}},
			}},
			StartedAt:      timestamppb.Now(),
			FinishedAt:     timestamppb.New(time.Now().Add(time.Hour)),
			IdempotencyKey: &key,
		})
	}

	first, err := s.handler.CreateWorkout(ctx, request())
	s.Require().NoError(err)
	repeat, err := s.handler.CreateWorkout(ctx, request())
	s.Require().NoError(err)
	s.Require().Equal(first.Msg.GetWorkoutId(), repeat.Msg.GetWorkoutId())

	saved, err := models.Workouts.Query(models.SelectWhere.Workouts.UserID.EQ(user.ID)).
		Count(ctx, bob.NewDB(s.container.DB))
	s.Require().NoError(err)
	s.Require().EqualValues(1, saved)

	advanced, err := planRepo.GetActivePlan(context.Background(), user.ID)
	s.Require().NoError(err)
	s.Require().Equal(1, advanced.CurrentPosition)
}

// The key is the client's own, so two users may well mint the same one: each
// keeps their workout, and a new key from the same user is a new workout.
func (s *workoutSuite) TestCreateWorkoutKeyIsUniquePerUser() {
	key := uuid.Must(uuid.NewV4()).String()
	save := func(userID uuid.UUID, key string) string {
		s.T().Helper()
		exercise := s.factory.NewExercise(factory.ExerciseUserID(userID))
		ctx := xcontext.WithUserID(context.Background(), userID)
		ctx = xcontext.WithLogger(ctx, zap.NewExample())
		response, err := s.handler.CreateWorkout(ctx, connect.NewRequest(&apiv1.CreateWorkoutRequest{
			WorkoutName: "Quick Workout",
			ExerciseSets: []*apiv1.ExerciseSets{{
				Exercise: &apiv1.Exercise{Id: exercise.ID.String()},
				Sets:     []*apiv1.Set{{Reps: 5, Weight: 50}},
			}},
			StartedAt:      timestamppb.Now(),
			FinishedAt:     timestamppb.New(time.Now().Add(time.Hour)),
			IdempotencyKey: &key,
		}))
		s.Require().NoError(err)
		return response.Msg.GetWorkoutId()
	}

	one := s.factory.NewUser()
	other := s.factory.NewUser()
	s.Require().NotEqual(save(one.ID, key), save(other.ID, key))
	s.Require().NotEqual(save(one.ID, key), save(one.ID, uuid.Must(uuid.NewV4()).String()))
}

// The name the athlete gave a block, and where the block sat in the session,
// are part of what was trained: a finished workout that has lost them reads as
// "Block A" however the athlete built it.
func (s *workoutSuite) TestCreateWorkoutKeepsTheNamesAndRolesOfItsBlocks() {
	user := s.factory.NewUser()
	routine := s.factory.NewRoutine(factory.RoutineUserID(user.ID))
	walk := s.factory.NewExercise(factory.ExerciseUserID(user.ID))
	run := s.factory.NewExercise(factory.ExerciseUserID(user.ID))

	ctx := xcontext.WithUserID(context.Background(), user.ID)
	ctx = xcontext.WithLogger(ctx, zap.NewExample())
	created, err := s.handler.CreateWorkout(ctx, connect.NewRequest(&apiv1.CreateWorkoutRequest{
		RoutineId: routine.ID.String(),
		ExerciseSets: []*apiv1.ExerciseSets{
			{Exercise: &apiv1.Exercise{Id: walk.ID.String()}, Sets: []*apiv1.Set{{Reps: 1}}},
			{Exercise: &apiv1.Exercise{Id: run.ID.String()}, Sets: []*apiv1.Set{{Reps: 1}, {Reps: 1}}},
		},
		Groups: []*apiv1.WorkoutGroup{
			{
				Mode:  apiv1.RoutineGroupMode_ROUTINE_GROUP_MODE_STRAIGHT,
				Role:  apiv1.RoutineGroupRole_ROUTINE_GROUP_ROLE_WARMUP,
				Title: "Easy start",
				Exercises: []*apiv1.WorkoutGroupExercise{
					{Exercise: &apiv1.Exercise{Id: walk.ID.String()}, SetCount: 1},
				},
			},
			{
				Mode:                 apiv1.RoutineGroupMode_ROUTINE_GROUP_MODE_CIRCUIT,
				Role:                 apiv1.RoutineGroupRole_ROUTINE_GROUP_ROLE_REPEAT,
				SkipLastOnFinalRound: true,
				Rounds:               2,
				Exercises: []*apiv1.WorkoutGroupExercise{
					{Exercise: &apiv1.Exercise{Id: run.ID.String()}, SetCount: 2},
				},
			},
		},
		StartedAt:  timestamppb.Now(),
		FinishedAt: timestamppb.New(time.Now().Add(time.Hour)),
	}))
	s.Require().NoError(err)

	fetched, err := s.handler.GetWorkout(ctx, connect.NewRequest(&apiv1.GetWorkoutRequest{
		Id: created.Msg.GetWorkoutId(),
	}))
	s.Require().NoError(err)

	groups := fetched.Msg.GetWorkout().GetGroups()
	s.Require().Len(groups, 2)

	s.Require().Equal("Easy start", groups[0].GetTitle())
	s.Require().Equal(apiv1.RoutineGroupRole_ROUTINE_GROUP_ROLE_WARMUP, groups[0].GetRole())
	s.Require().False(groups[0].GetSkipLastOnFinalRound())

	// A block left unnamed reads by its position, which is what an empty title
	// has always meant.
	s.Require().Empty(groups[1].GetTitle())
	s.Require().Equal(apiv1.RoutineGroupRole_ROUTINE_GROUP_ROLE_REPEAT, groups[1].GetRole())
	s.Require().True(groups[1].GetSkipLastOnFinalRound())
}

// The whole point of the snapshot: a session trained in blocks is read back in
// them, and an exercise trained in two blocks keeps its sets apart.
func (s *workoutSuite) TestCreateWorkoutRecordsTheBlocksItWasTrainedIn() {
	user := s.factory.NewUser()
	routine := s.factory.NewRoutine(factory.RoutineUserID(user.ID))
	press := s.factory.NewExercise(factory.ExerciseUserID(user.ID))
	squat := s.factory.NewExercise(factory.ExerciseUserID(user.ID))

	ctx := xcontext.WithUserID(context.Background(), user.ID)
	ctx = xcontext.WithLogger(ctx, zap.NewExample())
	created, err := s.handler.CreateWorkout(ctx, connect.NewRequest(&apiv1.CreateWorkoutRequest{
		RoutineId: routine.ID.String(),
		ExerciseSets: []*apiv1.ExerciseSets{
			{
				Exercise: &apiv1.Exercise{Id: press.ID.String()},
				// Two in the warm-up, then two rounds of the circuit.
				Sets: []*apiv1.Set{
					{Reps: 10, Weight: 20},
					{Reps: 10, Weight: 25},
					{Reps: 8, Weight: 60},
					{Reps: 8, Weight: 60},
				},
			},
			{
				Exercise: &apiv1.Exercise{Id: squat.ID.String()},
				Sets:     []*apiv1.Set{{Reps: 5, Weight: 90}, {Reps: 5, Weight: 90}},
			},
		},
		Groups: []*apiv1.WorkoutGroup{
			{
				Mode: apiv1.RoutineGroupMode_ROUTINE_GROUP_MODE_STRAIGHT,
				Exercises: []*apiv1.WorkoutGroupExercise{
					{Exercise: &apiv1.Exercise{Id: press.ID.String()}, SetCount: 2},
				},
			},
			{
				Mode:                        apiv1.RoutineGroupMode_ROUTINE_GROUP_MODE_CIRCUIT,
				RestBetweenExercisesSeconds: 15,
				RestBetweenRoundsSeconds:    90,
				Rounds:                      2,
				Exercises: []*apiv1.WorkoutGroupExercise{
					{Exercise: &apiv1.Exercise{Id: press.ID.String()}, SetCount: 2},
					{Exercise: &apiv1.Exercise{Id: squat.ID.String()}, SetCount: 2},
				},
			},
		},
		StartedAt:  timestamppb.Now(),
		FinishedAt: timestamppb.New(time.Now().Add(time.Hour)),
	}))
	s.Require().NoError(err)

	fetched, err := s.handler.GetWorkout(ctx, connect.NewRequest(&apiv1.GetWorkoutRequest{
		Id: created.Msg.GetWorkoutId(),
	}))
	s.Require().NoError(err)

	groups := fetched.Msg.GetWorkout().GetGroups()
	s.Require().Len(groups, 2)

	warmUp := groups[0]
	s.Require().Equal(apiv1.RoutineGroupMode_ROUTINE_GROUP_MODE_STRAIGHT, warmUp.GetMode())
	s.Require().Len(warmUp.GetExercises(), 1)
	s.Require().Equal(press.ID.String(), warmUp.GetExercises()[0].GetExercise().GetId())
	s.Require().Len(warmUp.GetExercises()[0].GetSets(), 2)
	// The first two sets of the press, in the order they were logged.
	s.Require().InDelta(20, warmUp.GetExercises()[0].GetSets()[0].GetWeight(), 0.01)
	s.Require().InDelta(25, warmUp.GetExercises()[0].GetSets()[1].GetWeight(), 0.01)

	circuit := groups[1]
	s.Require().Equal(apiv1.RoutineGroupMode_ROUTINE_GROUP_MODE_CIRCUIT, circuit.GetMode())
	s.Require().Equal(int32(15), circuit.GetRestBetweenExercisesSeconds())
	s.Require().Equal(int32(90), circuit.GetRestBetweenRoundsSeconds())
	s.Require().Equal(int32(2), circuit.GetRounds())
	s.Require().Len(circuit.GetExercises(), 2)
	// The block holds its exercises in the order it worked them.
	s.Require().Equal(press.ID.String(), circuit.GetExercises()[0].GetExercise().GetId())
	s.Require().Equal(squat.ID.String(), circuit.GetExercises()[1].GetExercise().GetId())
	// The press's remaining two sets, not the warm-up's.
	s.Require().Len(circuit.GetExercises()[0].GetSets(), 2)
	s.Require().InDelta(60, circuit.GetExercises()[0].GetSets()[0].GetWeight(), 0.01)

	// The flat list stays whole: a client that does not care how the session
	// was blocked keeps reading only that.
	s.Require().Len(fetched.Msg.GetWorkout().GetExerciseSets(), 2)

	// A record is a record wherever it is read: the heaviest press is marked in
	// the block that logged it, not only in the flat list.
	s.Require().True(circuit.GetExercises()[0].GetSets()[0].GetMetadata().GetPersonalBest())
}

// Every workout logged before blocks were recorded, and every one saved by a
// client that does not send them.
func (s *workoutSuite) TestCreateWorkoutWithoutBlocksIsUngrouped() {
	user := s.factory.NewUser()
	routine := s.factory.NewRoutine(factory.RoutineUserID(user.ID))
	exercise := s.factory.NewExercise(factory.ExerciseUserID(user.ID))

	ctx := xcontext.WithUserID(context.Background(), user.ID)
	ctx = xcontext.WithLogger(ctx, zap.NewExample())
	created, err := s.handler.CreateWorkout(ctx, connect.NewRequest(&apiv1.CreateWorkoutRequest{
		RoutineId: routine.ID.String(),
		ExerciseSets: []*apiv1.ExerciseSets{{
			Exercise: &apiv1.Exercise{Id: exercise.ID.String()},
			Sets:     []*apiv1.Set{{Reps: 5, Weight: 50}},
		}},
		StartedAt:  timestamppb.Now(),
		FinishedAt: timestamppb.New(time.Now().Add(time.Hour)),
	}))
	s.Require().NoError(err)

	fetched, err := s.handler.GetWorkout(ctx, connect.NewRequest(&apiv1.GetWorkoutRequest{
		Id: created.Msg.GetWorkoutId(),
	}))
	s.Require().NoError(err)
	s.Require().Empty(fetched.Msg.GetWorkout().GetGroups())
	s.Require().Len(fetched.Msg.GetWorkout().GetExerciseSets(), 1)
}

func (s *workoutSuite) TestCreateWorkoutLinksTheRoutine() {
	user := s.factory.NewUser()
	routine := s.factory.NewRoutine(factory.RoutineUserID(user.ID))
	exercise := s.factory.NewExercise(factory.ExerciseUserID(user.ID))

	ctx := xcontext.WithUserID(context.Background(), user.ID)
	ctx = xcontext.WithLogger(ctx, zap.NewExample())
	created, err := s.handler.CreateWorkout(ctx, connect.NewRequest(&apiv1.CreateWorkoutRequest{
		RoutineId: routine.ID.String(),
		ExerciseSets: []*apiv1.ExerciseSets{{
			Exercise: &apiv1.Exercise{Id: exercise.ID.String()},
			Sets:     []*apiv1.Set{{Reps: 5, Weight: 50}},
		}},
		StartedAt:  timestamppb.Now(),
		FinishedAt: timestamppb.New(time.Now().Add(time.Hour)),
	}))
	s.Require().NoError(err)

	listed, err := s.handler.ListWorkouts(ctx, connect.NewRequest(&apiv1.ListWorkoutsRequest{
		UserIds:    []string{user.ID.String()},
		Pagination: &apiv1.PaginationRequest{PageLimit: 10},
	}))
	s.Require().NoError(err)
	s.Require().Len(listed.Msg.GetWorkouts(), 1)
	s.Require().Equal(created.Msg.GetWorkoutId(), listed.Msg.GetWorkouts()[0].GetId())
	s.Require().Equal(routine.ID.String(), listed.Msg.GetWorkouts()[0].GetRoutineId())
}

func (s *workoutSuite) TestCreateQuickWorkoutHasNoRoutine() {
	user := s.factory.NewUser()
	exercise := s.factory.NewExercise(factory.ExerciseUserID(user.ID))

	ctx := xcontext.WithUserID(context.Background(), user.ID)
	ctx = xcontext.WithLogger(ctx, zap.NewExample())
	_, err := s.handler.CreateWorkout(ctx, connect.NewRequest(&apiv1.CreateWorkoutRequest{
		WorkoutName: "Quick Workout",
		ExerciseSets: []*apiv1.ExerciseSets{{
			Exercise: &apiv1.Exercise{Id: exercise.ID.String()},
			Sets:     []*apiv1.Set{{Reps: 5, Weight: 50}},
		}},
		StartedAt:  timestamppb.Now(),
		FinishedAt: timestamppb.New(time.Now().Add(time.Hour)),
	}))
	s.Require().NoError(err)

	listed, err := s.handler.ListWorkouts(ctx, connect.NewRequest(&apiv1.ListWorkoutsRequest{
		UserIds:    []string{user.ID.String()},
		Pagination: &apiv1.PaginationRequest{PageLimit: 10},
	}))
	s.Require().NoError(err)
	s.Require().Len(listed.Msg.GetWorkouts(), 1)
	s.Require().Empty(listed.Msg.GetWorkouts()[0].GetRoutineId())
}

func (s *workoutSuite) TestCreateWorkoutSavesWhenRoutineIsNoLongerNextInPlan() {
	user := s.factory.NewUser()
	completedRoutine := s.factory.NewRoutine(factory.RoutineUserID(user.ID))
	nextRoutine := s.factory.NewRoutine(factory.RoutineUserID(user.ID))
	exercise := s.factory.NewExercise(factory.ExerciseUserID(user.ID))
	planRepo := repo.New(s.container.DB)
	plan, err := planRepo.CreatePlan(context.Background(), repo.CreatePlanParams{
		UserID:     user.ID,
		Name:       "Rotation",
		RoutineIDs: []uuid.UUID{completedRoutine.ID, nextRoutine.ID},
	})
	s.Require().NoError(err)
	plan, err = planRepo.SetActivePlan(context.Background(), plan.ID, user.ID)
	s.Require().NoError(err)
	_, err = planRepo.AdvancePlan(context.Background(), plan.ID, user.ID, completedRoutine.ID)
	s.Require().NoError(err)

	ctx := xcontext.WithUserID(context.Background(), user.ID)
	ctx = xcontext.WithLogger(ctx, zap.NewExample())
	response, err := s.handler.CreateWorkout(ctx, connect.NewRequest(&apiv1.CreateWorkoutRequest{
		RoutineId: completedRoutine.ID.String(),
		PlanId:    plan.ID.String(),
		ExerciseSets: []*apiv1.ExerciseSets{{
			Exercise: &apiv1.Exercise{Id: exercise.ID.String()},
			Sets:     []*apiv1.Set{{Reps: 5, Weight: 50}},
		}},
		StartedAt:  timestamppb.Now(),
		FinishedAt: timestamppb.New(time.Now().Add(time.Hour)),
	}))
	s.Require().NoError(err)
	s.Require().NotEmpty(response.Msg.GetWorkoutId())

	savedWorkout, err := models.FindWorkout(context.Background(), bob.NewDB(s.container.DB), nativeUUID(response.Msg.GetWorkoutId()))
	s.Require().NoError(err)
	s.Require().Equal(completedRoutine.Title, savedWorkout.Name)

	unchanged, err := planRepo.GetActivePlan(context.Background(), user.ID)
	s.Require().NoError(err)
	s.Require().Equal(1, unchanged.CurrentPosition)
	s.Require().Equal(nextRoutine.ID, unchanged.Routines[unchanged.CurrentPosition].ID)
}

func (s *workoutSuite) TestCreateQuickWorkoutWithoutRoutine() {
	user := s.factory.NewUser()
	exercise := s.factory.NewExercise(factory.ExerciseUserID(user.ID))
	ctx := xcontext.WithUserID(context.Background(), user.ID)
	ctx = xcontext.WithLogger(ctx, zap.NewExample())

	response, err := s.handler.CreateWorkout(ctx, connect.NewRequest(&apiv1.CreateWorkoutRequest{
		WorkoutName: "Quick Workout",
		ExerciseSets: []*apiv1.ExerciseSets{{
			Exercise: &apiv1.Exercise{Id: exercise.ID.String()},
			Sets:     []*apiv1.Set{{Reps: 10, Weight: 20}},
		}},
		StartedAt:  timestamppb.Now(),
		FinishedAt: timestamppb.New(time.Now().Add(time.Hour)),
	}))
	s.Require().NoError(err)

	workout, err := models.FindWorkout(context.Background(), bob.NewDB(s.container.DB), nativeUUID(response.Msg.GetWorkoutId()))
	s.Require().NoError(err)
	s.Require().Equal("Quick Workout", workout.Name)
}

func (s *workoutSuite) TestGetWorkoutNotFound() {
	ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
	ctx = xcontext.WithUserID(ctx, uuid.Must(uuid.NewV4()))

	res, err := s.handler.GetWorkout(ctx, connect.NewRequest(&apiv1.GetWorkoutRequest{
		Id: uuid.Must(uuid.NewV4()).String(),
	}))
	s.Require().Nil(res)
	s.Require().Equal(connect.NewError(connect.CodeNotFound, nil).Error(), err.Error())
}

func (s *workoutSuite) TestGetPaceReference() {
	user := s.factory.NewUser()
	routine := s.factory.NewRoutine(factory.RoutineUserID(user.ID))
	exercise := s.factory.NewExercise(factory.ExerciseUserID(user.ID))

	// Three recorded sessions of the routine: the fastest in the middle, so
	// neither reference can be the other by accident.
	sessions := []struct {
		recording string
		minutes   int
		seconds   int
	}{
		{recording: `{"first":true}`, minutes: 3, seconds: 360},
		{recording: `{"fastest":true}`, minutes: 2, seconds: 240},
		{recording: `{"latest":true}`, minutes: 1, seconds: 300},
	}
	for _, session := range sessions {
		finishedAt := time.Now().UTC().Add(-time.Duration(session.minutes) * time.Minute)
		workout := s.factory.NewWorkout(
			factory.WorkoutUserID(user.ID),
			factory.WorkoutRoutineID(routine.ID),
			factory.WorkoutFinishedAt(finishedAt),
			factory.WorkoutRecordingJSON(session.recording),
		)
		s.factory.NewSet(
			factory.SetUserID(user.ID),
			factory.SetWorkoutID(workout.ID),
			factory.SetExerciseID(exercise.ID),
			factory.SetDistance(1),
			factory.SetDurationSeconds(session.seconds),
		)
	}

	ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
	ctx = xcontext.WithUserID(ctx, user.ID)

	for name, test := range map[string]struct {
		reference apiv1.PaceReference
		expected  string
	}{
		"unspecified": {apiv1.PaceReference_PACE_REFERENCE_UNSPECIFIED, `{"latest":true}`},
		"previous":    {apiv1.PaceReference_PACE_REFERENCE_PREVIOUS, `{"latest":true}`},
		"best":        {apiv1.PaceReference_PACE_REFERENCE_BEST, `{"fastest":true}`},
	} {
		s.Run(name, func() {
			res, err := s.handler.GetPaceReference(ctx, connect.NewRequest(&apiv1.GetPaceReferenceRequest{
				RoutineId: routine.ID.String(),
				Reference: test.reference,
			}))
			s.Require().NoError(err)
			s.Require().Equal(test.expected, res.Msg.GetRecordingJson())
		})
	}
}

func (s *workoutSuite) TestGetPaceReferenceWithoutARecordedSession() {
	user := s.factory.NewUser()
	routine := s.factory.NewRoutine(factory.RoutineUserID(user.ID))
	// Logged by hand, so it carries no recording and no distance to pace against.
	s.factory.NewWorkout(
		factory.WorkoutUserID(user.ID),
		factory.WorkoutRoutineID(routine.ID),
	)

	ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
	ctx = xcontext.WithUserID(ctx, user.ID)

	for _, reference := range []apiv1.PaceReference{
		apiv1.PaceReference_PACE_REFERENCE_PREVIOUS,
		apiv1.PaceReference_PACE_REFERENCE_BEST,
	} {
		res, err := s.handler.GetPaceReference(ctx, connect.NewRequest(&apiv1.GetPaceReferenceRequest{
			RoutineId: routine.ID.String(),
			Reference: reference,
		}))
		s.Require().NoError(err)
		s.Require().Empty(res.Msg.GetRecordingJson())
	}
}

// The reference is the athlete's own history: another athlete's session of the
// same routine is not something to be paced against.
func (s *workoutSuite) TestGetPaceReferenceIgnoresAnotherAthletesSession() {
	user := s.factory.NewUser()
	other := s.factory.NewUser()
	routine := s.factory.NewRoutine(factory.RoutineUserID(other.ID))
	exercise := s.factory.NewExercise(factory.ExerciseUserID(other.ID))
	workout := s.factory.NewWorkout(
		factory.WorkoutUserID(other.ID),
		factory.WorkoutRoutineID(routine.ID),
		factory.WorkoutRecordingJSON(`{"theirs":true}`),
	)
	s.factory.NewSet(
		factory.SetUserID(other.ID),
		factory.SetWorkoutID(workout.ID),
		factory.SetExerciseID(exercise.ID),
		factory.SetDistance(1),
		factory.SetDurationSeconds(300),
	)

	ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
	ctx = xcontext.WithUserID(ctx, user.ID)

	res, err := s.handler.GetPaceReference(ctx, connect.NewRequest(&apiv1.GetPaceReferenceRequest{
		RoutineId: routine.ID.String(),
		Reference: apiv1.PaceReference_PACE_REFERENCE_BEST,
	}))
	s.Require().NoError(err)
	s.Require().Empty(res.Msg.GetRecordingJson())
}

func (s *workoutSuite) TestGetPaceReferenceRejectsAMalformedRoutineID() {
	ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
	ctx = xcontext.WithUserID(ctx, uuid.Must(uuid.NewV4()))

	res, err := s.handler.GetPaceReference(ctx, connect.NewRequest(&apiv1.GetPaceReferenceRequest{
		RoutineId: "not a routine",
	}))
	s.Require().Nil(res)
	s.Require().Equal(connect.NewError(connect.CodeInvalidArgument, nil).Error(), err.Error())
}

func (s *workoutSuite) TestListWorkoutsPaginates() {
	user := s.factory.NewUser()
	// Created a second apart so the page token, which is a timestamp, orders them.
	for i := range 3 {
		s.factory.NewWorkout(
			factory.WorkoutUserID(user.ID),
			factory.WorkoutCreatedAt(time.Now().UTC().Add(-time.Duration(i)*time.Second)),
		)
	}

	ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
	ctx = xcontext.WithUserID(ctx, user.ID)

	first, err := s.handler.ListWorkouts(ctx, connect.NewRequest(&apiv1.ListWorkoutsRequest{
		UserIds:    []string{user.ID.String()},
		Pagination: &apiv1.PaginationRequest{PageLimit: 2},
	}))
	s.Require().NoError(err)
	s.Require().Len(first.Msg.GetWorkouts(), 2)
	s.Require().NotEmpty(first.Msg.GetPagination().GetNextPageToken())

	second, err := s.handler.ListWorkouts(ctx, connect.NewRequest(&apiv1.ListWorkoutsRequest{
		UserIds: []string{user.ID.String()},
		Pagination: &apiv1.PaginationRequest{
			PageLimit: 2,
			PageToken: first.Msg.GetPagination().GetNextPageToken(),
		},
	}))
	s.Require().NoError(err)
	s.Require().Len(second.Msg.GetWorkouts(), 1)
	s.Require().Empty(second.Msg.GetPagination().GetNextPageToken())
}

func (s *workoutSuite) TestListWorkoutsRejectsAMalformedPageToken() {
	ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
	ctx = xcontext.WithUserID(ctx, uuid.Must(uuid.NewV4()))

	res, err := s.handler.ListWorkouts(ctx, connect.NewRequest(&apiv1.ListWorkoutsRequest{
		UserIds:    []string{uuid.Must(uuid.NewV4()).String()},
		Pagination: &apiv1.PaginationRequest{PageLimit: 2, PageToken: []byte("not a token")},
	}))
	s.Require().Nil(res)
	s.Require().Equal(connect.NewError(connect.CodeInternal, nil).Error(), err.Error())
}

func (s *workoutSuite) TestDeleteWorkout() {
	s.Run("ok_workout_and_its_sets_deleted", func() {
		user := s.factory.NewUser()
		workout := s.factory.NewWorkout(factory.WorkoutUserID(user.ID))
		s.factory.NewSet(factory.SetWorkoutID(workout.ID), factory.SetUserID(user.ID))

		ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
		ctx = xcontext.WithUserID(ctx, user.ID)

		_, err := s.handler.DeleteWorkout(ctx, connect.NewRequest(&apiv1.DeleteWorkoutRequest{
			Id: workout.ID.String(),
		}))
		s.Require().NoError(err)

		_, err = s.repo.GetWorkout(context.Background(), repo.GetWorkoutWithID(workout.ID))
		s.Require().ErrorIs(err, sql.ErrNoRows)
	})

	s.Run("err_another_athletes_workout_is_not_deletable", func() {
		owner := s.factory.NewUser()
		intruder := s.factory.NewUser()
		workout := s.factory.NewWorkout(factory.WorkoutUserID(owner.ID))

		ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
		ctx = xcontext.WithUserID(ctx, intruder.ID)

		res, err := s.handler.DeleteWorkout(ctx, connect.NewRequest(&apiv1.DeleteWorkoutRequest{
			Id: workout.ID.String(),
		}))
		s.Require().Nil(res)
		s.Require().Equal(connect.NewError(connect.CodeFailedPrecondition, nil).Error(), err.Error())

		// The owner still has it.
		_, err = s.repo.GetWorkout(context.Background(), repo.GetWorkoutWithID(workout.ID))
		s.Require().NoError(err)
	})

	s.Run("err_workout_not_found", func() {
		core, logs := observer.New(zap.DebugLevel)
		ctx := xcontext.WithLogger(context.Background(), zap.New(core))
		ctx = xcontext.WithUserID(ctx, uuid.Must(uuid.NewV4()))

		res, err := s.handler.DeleteWorkout(ctx, connect.NewRequest(&apiv1.DeleteWorkoutRequest{
			Id: uuid.Must(uuid.NewV4()).String(),
		}))
		s.Require().Nil(res)
		s.Require().Equal(connect.NewError(connect.CodeFailedPrecondition, nil).Error(), err.Error())

		// A missing workout is the client's mistake, logged as one rather than as a failure.
		s.Require().Empty(logs.FilterLevelExact(zap.ErrorLevel).All())
		s.Require().Len(logs.FilterMessage("Workout not found for deletion").FilterLevelExact(zap.WarnLevel).All(), 1)
	})
}

func (s *workoutSuite) TestPostComment() {
	s.Run("ok_comment_carries_its_author_and_raises_an_event", func() {
		owner := s.factory.NewUser()
		commenter := s.factory.NewUser()
		workout := s.factory.NewWorkout(factory.WorkoutUserID(owner.ID))

		ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
		ctx = xcontext.WithUserID(ctx, commenter.ID)

		res, err := s.handler.PostComment(ctx, connect.NewRequest(&apiv1.PostCommentRequest{
			WorkoutId: workout.ID.String(),
			Comment:   "Strong session.",
		}))
		s.Require().NoError(err)
		s.Require().Equal("Strong session.", res.Msg.GetComment().GetComment())
		// Loaded by the post-create option, so the client can render the
		// comment without a second round trip.
		s.Require().Equal(commenter.ID.String(), res.Msg.GetComment().GetUser().GetId())

		comment, err := s.repo.GetWorkoutComment(
			context.Background(),
			repo.GetWorkoutCommentWithID(nativeUUID(res.Msg.GetComment().GetId())),
			repo.GetWorkoutCommentWithWorkout(),
		)
		s.Require().NoError(err)
		s.Require().Equal(workout.ID, comment.Workout.ID)

		s.Require().Eventually(func() bool {
			count, countErr := models.Events.Query(
				models.SelectWhere.Events.Topic.EQ(events.TopicWorkoutCommentPosted),
			).Count(context.Background(), bob.NewDB(s.container.DB))
			return countErr == nil && count > 0
		}, 5*time.Second, 50*time.Millisecond)
	})

	s.Run("err_comment_on_a_workout_that_does_not_exist", func() {
		ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
		ctx = xcontext.WithUserID(ctx, s.factory.NewUser().ID)

		res, err := s.handler.PostComment(ctx, connect.NewRequest(&apiv1.PostCommentRequest{
			WorkoutId: uuid.Must(uuid.NewV4()).String(),
			Comment:   "Nobody's session.",
		}))
		s.Require().Nil(res)
		s.Require().Equal(connect.NewError(connect.CodeNotFound, nil).Error(), err.Error())
	})

	// Not found is reserved for the workout. A comment nobody can be the
	// author of is the account being broken, which the athlete cannot act on.
	s.Run("err_comment_from_an_account_that_is_gone", func() {
		ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
		ctx = xcontext.WithUserID(ctx, uuid.Must(uuid.NewV4()))

		res, err := s.handler.PostComment(ctx, connect.NewRequest(&apiv1.PostCommentRequest{
			WorkoutId: s.factory.NewWorkout().ID.String(),
			Comment:   "Strong session.",
		}))
		s.Require().Nil(res)
		s.Require().Equal(connect.NewError(connect.CodeInternal, nil).Error(), err.Error())
	})
}

func (s *workoutSuite) TestLikeWorkout() {
	s.Run("ok_a_rep_is_recorded_and_raises_an_event", func() {
		owner := s.factory.NewUser()
		liker := s.factory.NewUser()
		workout := s.factory.NewWorkout(factory.WorkoutUserID(owner.ID))

		ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
		ctx = xcontext.WithUserID(ctx, liker.ID)

		_, err := s.handler.LikeWorkout(ctx, connect.NewRequest(&apiv1.LikeWorkoutRequest{
			WorkoutId: workout.ID.String(),
		}))
		s.Require().NoError(err)

		count, err := models.WorkoutLikes.Query(
			models.SelectWhere.WorkoutLikes.WorkoutID.EQ(workout.ID),
		).Count(context.Background(), bob.NewDB(s.container.DB))
		s.Require().NoError(err)
		s.Require().Equal(int64(1), count)

		s.Require().Eventually(func() bool {
			raised, raisedErr := models.Events.Query(
				models.SelectWhere.Events.Topic.EQ(events.TopicWorkoutLiked),
			).Count(context.Background(), bob.NewDB(s.container.DB))
			return raisedErr == nil && raised > 0
		}, 5*time.Second, 50*time.Millisecond)
	})

	s.Run("ok_repping_twice_records_one_rep", func() {
		liker := s.factory.NewUser()
		workout := s.factory.NewWorkout()

		ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
		ctx = xcontext.WithUserID(ctx, liker.ID)
		request := connect.NewRequest(&apiv1.LikeWorkoutRequest{WorkoutId: workout.ID.String()})

		_, err := s.handler.LikeWorkout(ctx, request)
		s.Require().NoError(err)
		_, err = s.handler.LikeWorkout(ctx, connect.NewRequest(request.Msg))
		s.Require().NoError(err)

		count, err := models.WorkoutLikes.Query(
			models.SelectWhere.WorkoutLikes.WorkoutID.EQ(workout.ID),
		).Count(context.Background(), bob.NewDB(s.container.DB))
		s.Require().NoError(err)
		s.Require().Equal(int64(1), count)
	})

	s.Run("err_rep_of_a_workout_that_does_not_exist", func() {
		ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
		ctx = xcontext.WithUserID(ctx, s.factory.NewUser().ID)

		res, err := s.handler.LikeWorkout(ctx, connect.NewRequest(&apiv1.LikeWorkoutRequest{
			WorkoutId: uuid.Must(uuid.NewV4()).String(),
		}))
		s.Require().Nil(res)
		s.Require().Equal(connect.NewError(connect.CodeNotFound, nil).Error(), err.Error())
	})

	s.Run("err_malformed_workout_id", func() {
		ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
		ctx = xcontext.WithUserID(ctx, s.factory.NewUser().ID)

		res, err := s.handler.LikeWorkout(ctx, connect.NewRequest(&apiv1.LikeWorkoutRequest{
			WorkoutId: "not-a-uuid",
		}))
		s.Require().Nil(res)
		s.Require().Equal(connect.NewError(connect.CodeInvalidArgument, nil).Error(), err.Error())
	})

	// Not found is reserved for the workout. A rep nobody can be the author of
	// is the account being broken, which the athlete cannot act on.
	s.Run("err_rep_from_an_account_that_is_gone", func() {
		ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
		ctx = xcontext.WithUserID(ctx, uuid.Must(uuid.NewV4()))

		res, err := s.handler.LikeWorkout(ctx, connect.NewRequest(&apiv1.LikeWorkoutRequest{
			WorkoutId: s.factory.NewWorkout().ID.String(),
		}))
		s.Require().Nil(res)
		s.Require().Equal(connect.NewError(connect.CodeInternal, nil).Error(), err.Error())
	})
}

func (s *workoutSuite) TestUnlikeWorkout() {
	s.Run("ok_takes_the_rep_back", func() {
		like := s.factory.NewWorkoutLike()

		ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
		ctx = xcontext.WithUserID(ctx, like.UserID)

		_, err := s.handler.UnlikeWorkout(ctx, connect.NewRequest(&apiv1.UnlikeWorkoutRequest{
			WorkoutId: like.WorkoutID.String(),
		}))
		s.Require().NoError(err)

		exists, err := models.WorkoutLikes.Query(
			models.SelectWhere.WorkoutLikes.ID.EQ(like.ID),
		).Exists(context.Background(), bob.NewDB(s.container.DB))
		s.Require().NoError(err)
		s.Require().False(exists)
	})

	s.Run("ok_taking_back_a_rep_that_was_never_there", func() {
		ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
		ctx = xcontext.WithUserID(ctx, s.factory.NewUser().ID)

		_, err := s.handler.UnlikeWorkout(ctx, connect.NewRequest(&apiv1.UnlikeWorkoutRequest{
			WorkoutId: s.factory.NewWorkout().ID.String(),
		}))
		s.Require().NoError(err)
	})

	s.Run("err_malformed_workout_id", func() {
		ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
		ctx = xcontext.WithUserID(ctx, s.factory.NewUser().ID)

		res, err := s.handler.UnlikeWorkout(ctx, connect.NewRequest(&apiv1.UnlikeWorkoutRequest{
			WorkoutId: "not-a-uuid",
		}))
		s.Require().Nil(res)
		s.Require().Equal(connect.NewError(connect.CodeInvalidArgument, nil).Error(), err.Error())
	})
}

// The count is everybody's; liked_by_viewer is only ever the reader's own.
func (s *workoutSuite) TestWorkoutReadsCarryTheReps() {
	owner := s.factory.NewUser()
	viewer := s.factory.NewUser()
	workout := s.factory.NewWorkout(factory.WorkoutUserID(owner.ID))
	s.factory.NewWorkoutLike(factory.WorkoutLikeWorkoutID(workout.ID), factory.WorkoutLikeUserID(owner.ID))
	s.factory.NewWorkoutLike(factory.WorkoutLikeWorkoutID(workout.ID), factory.WorkoutLikeUserID(viewer.ID))

	ctx := xcontext.WithLogger(context.Background(), zap.NewExample())

	read, err := s.handler.GetWorkout(
		xcontext.WithUserID(ctx, viewer.ID),
		connect.NewRequest(&apiv1.GetWorkoutRequest{Id: workout.ID.String()}),
	)
	s.Require().NoError(err)
	s.Require().Equal(int32(2), read.Msg.GetWorkout().GetLikeCount())
	s.Require().True(read.Msg.GetWorkout().GetLikedByViewer())

	stranger := s.factory.NewUser()
	read, err = s.handler.GetWorkout(
		xcontext.WithUserID(ctx, stranger.ID),
		connect.NewRequest(&apiv1.GetWorkoutRequest{Id: workout.ID.String()}),
	)
	s.Require().NoError(err)
	s.Require().Equal(int32(2), read.Msg.GetWorkout().GetLikeCount())
	s.Require().False(read.Msg.GetWorkout().GetLikedByViewer())

	listed, err := s.handler.ListWorkouts(
		xcontext.WithUserID(ctx, viewer.ID),
		connect.NewRequest(&apiv1.ListWorkoutsRequest{
			UserIds:    []string{owner.ID.String()},
			Pagination: &apiv1.PaginationRequest{PageLimit: 10},
		}),
	)
	s.Require().NoError(err)
	s.Require().Len(listed.Msg.GetWorkouts(), 1)
	s.Require().Equal(int32(2), listed.Msg.GetWorkouts()[0].GetLikeCount())
	s.Require().True(listed.Msg.GetWorkouts()[0].GetLikedByViewer())
}

func (s *workoutSuite) TestUpdateWorkout() {
	startedAt := time.Now().UTC().Truncate(time.Second)
	finishedAt := startedAt.Add(time.Hour)

	s.Run("ok_name_note_period_and_sets_updated", func() {
		user := s.factory.NewUser()
		workout := s.factory.NewWorkout(factory.WorkoutUserID(user.ID))
		exercise := s.factory.NewExercise(factory.ExerciseUserID(user.ID))
		s.factory.NewSet(factory.SetWorkoutID(workout.ID), factory.SetUserID(user.ID), factory.SetExerciseID(exercise.ID))

		ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
		ctx = xcontext.WithUserID(ctx, user.ID)

		_, err := s.handler.UpdateWorkout(ctx, connect.NewRequest(&apiv1.UpdateWorkoutRequest{
			Workout: &apiv1.Workout{
				Id:         workout.ID.String(),
				Name:       "Renamed",
				Note:       "Felt heavy",
				StartedAt:  timestamppb.New(startedAt),
				FinishedAt: timestamppb.New(finishedAt),
				ExerciseSets: []*apiv1.ExerciseSets{{
					Exercise: &apiv1.Exercise{Id: exercise.ID.String()},
					Sets:     []*apiv1.Set{{Reps: 12, Weight: 42.5}},
				}},
			},
		}))
		s.Require().NoError(err)

		updated, err := s.handler.GetWorkout(ctx, connect.NewRequest(&apiv1.GetWorkoutRequest{
			Id: workout.ID.String(),
		}))
		s.Require().NoError(err)
		s.Require().Equal("Renamed", updated.Msg.GetWorkout().GetName())
		s.Require().Equal("Felt heavy", updated.Msg.GetWorkout().GetNote())
		s.Require().Equal(startedAt, updated.Msg.GetWorkout().GetStartedAt().AsTime())
		s.Require().Equal(finishedAt, updated.Msg.GetWorkout().GetFinishedAt().AsTime())
		s.Require().Len(updated.Msg.GetWorkout().GetExerciseSets(), 1)
		s.Require().Len(updated.Msg.GetWorkout().GetExerciseSets()[0].GetSets(), 1)
		s.Require().Equal(int32(12), updated.Msg.GetWorkout().GetExerciseSets()[0].GetSets()[0].GetReps())
	})

	s.Run("err_workout_cannot_start_after_it_finishes", func() {
		user := s.factory.NewUser()
		workout := s.factory.NewWorkout(factory.WorkoutUserID(user.ID))

		ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
		ctx = xcontext.WithUserID(ctx, user.ID)

		res, err := s.handler.UpdateWorkout(ctx, connect.NewRequest(&apiv1.UpdateWorkoutRequest{
			Workout: &apiv1.Workout{
				Id:         workout.ID.String(),
				StartedAt:  timestamppb.New(finishedAt),
				FinishedAt: timestamppb.New(startedAt),
			},
		}))
		s.Require().Nil(res)
		s.Require().Equal(connect.CodeInvalidArgument, connect.CodeOf(err))
	})

	s.Run("err_workout_not_found", func() {
		ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
		ctx = xcontext.WithUserID(ctx, uuid.Must(uuid.NewV4()))

		res, err := s.handler.UpdateWorkout(ctx, connect.NewRequest(&apiv1.UpdateWorkoutRequest{
			Workout: &apiv1.Workout{
				Id:         uuid.Must(uuid.NewV4()).String(),
				StartedAt:  timestamppb.New(startedAt),
				FinishedAt: timestamppb.New(finishedAt),
			},
		}))
		s.Require().Nil(res)
		s.Require().Equal(connect.NewError(connect.CodeFailedPrecondition, nil).Error(), err.Error())
	})

	s.Run("err_another_athletes_workout_is_not_editable", func() {
		owner := s.factory.NewUser()
		intruder := s.factory.NewUser()
		workout := s.factory.NewWorkout(factory.WorkoutUserID(owner.ID), factory.WorkoutName("Untouched"))

		core, logs := observer.New(zap.DebugLevel)
		ctx := xcontext.WithLogger(context.Background(), zap.New(core))
		ctx = xcontext.WithUserID(ctx, intruder.ID)

		res, err := s.handler.UpdateWorkout(ctx, connect.NewRequest(&apiv1.UpdateWorkoutRequest{
			Workout: &apiv1.Workout{
				Id:         workout.ID.String(),
				Name:       "Renamed by a stranger",
				StartedAt:  timestamppb.New(startedAt),
				FinishedAt: timestamppb.New(finishedAt),
			},
		}))
		s.Require().Nil(res)
		s.Require().Equal(connect.NewError(connect.CodePermissionDenied, nil).Error(), err.Error())

		// A refusal is the client's mistake, logged as one rather than as a failure.
		s.Require().Empty(logs.FilterLevelExact(zap.ErrorLevel).All())
		s.Require().Len(logs.FilterMessage("Workout does not belong to user").FilterLevelExact(zap.WarnLevel).All(), 1)

		unchanged, err := s.repo.GetWorkout(context.Background(), repo.GetWorkoutWithID(workout.ID))
		s.Require().NoError(err)
		s.Require().Equal("Untouched", unchanged.Name)
	})
}

// A workout trained in blocks is read as its blocks, so a set an edit adds has
// to arrive in one of them: the summary counts every set, and a set no block
// holds leaves the athlete reading a count the list below it cannot account for.
func (s *workoutSuite) TestUpdateWorkoutKeepsAnAddedSetInItsBlock() {
	user := s.factory.NewUser()
	routine := s.factory.NewRoutine(factory.RoutineUserID(user.ID))
	press := s.factory.NewExercise(factory.ExerciseUserID(user.ID))
	squat := s.factory.NewExercise(factory.ExerciseUserID(user.ID))

	ctx := xcontext.WithUserID(context.Background(), user.ID)
	ctx = xcontext.WithLogger(ctx, zap.NewExample())
	created, err := s.handler.CreateWorkout(ctx, connect.NewRequest(&apiv1.CreateWorkoutRequest{
		RoutineId: routine.ID.String(),
		ExerciseSets: []*apiv1.ExerciseSets{
			{
				Exercise: &apiv1.Exercise{Id: press.ID.String()},
				Sets:     []*apiv1.Set{{Reps: 8, Weight: 60}, {Reps: 8, Weight: 60}},
			},
			{
				Exercise: &apiv1.Exercise{Id: squat.ID.String()},
				Sets:     []*apiv1.Set{{Reps: 5, Weight: 90}, {Reps: 5, Weight: 90}},
			},
		},
		Groups: []*apiv1.WorkoutGroup{
			{
				Mode: apiv1.RoutineGroupMode_ROUTINE_GROUP_MODE_STRAIGHT,
				Exercises: []*apiv1.WorkoutGroupExercise{
					{Exercise: &apiv1.Exercise{Id: press.ID.String()}, SetCount: 2},
				},
			},
			{
				Mode: apiv1.RoutineGroupMode_ROUTINE_GROUP_MODE_STRAIGHT,
				Exercises: []*apiv1.WorkoutGroupExercise{
					{Exercise: &apiv1.Exercise{Id: squat.ID.String()}, SetCount: 2},
				},
			},
		},
		StartedAt:  timestamppb.Now(),
		FinishedAt: timestamppb.New(time.Now().Add(time.Hour)),
	}))
	s.Require().NoError(err)

	startedAt := time.Now().UTC().Truncate(time.Second)
	_, err = s.handler.UpdateWorkout(ctx, connect.NewRequest(&apiv1.UpdateWorkoutRequest{
		Workout: &apiv1.Workout{
			Id:         created.Msg.GetWorkoutId(),
			Name:       "Push and squat",
			StartedAt:  timestamppb.New(startedAt),
			FinishedAt: timestamppb.New(startedAt.Add(time.Hour)),
			ExerciseSets: []*apiv1.ExerciseSets{
				{
					Exercise: &apiv1.Exercise{Id: press.ID.String()},
					Sets:     []*apiv1.Set{{Reps: 8, Weight: 60}, {Reps: 8, Weight: 60}},
				},
				{
					// The third squat set the edit adds.
					Exercise: &apiv1.Exercise{Id: squat.ID.String()},
					Sets: []*apiv1.Set{
						{Reps: 5, Weight: 90},
						{Reps: 5, Weight: 90},
						{Reps: 5, Weight: 95},
					},
				},
			},
		},
	}))
	s.Require().NoError(err)

	fetched, err := s.handler.GetWorkout(ctx, connect.NewRequest(&apiv1.GetWorkoutRequest{
		Id: created.Msg.GetWorkoutId(),
	}))
	s.Require().NoError(err)

	groups := fetched.Msg.GetWorkout().GetGroups()
	s.Require().Len(groups, 2)
	s.Require().Len(groups[1].GetExercises(), 1)
	s.Require().Equal(squat.ID.String(), groups[1].GetExercises()[0].GetExercise().GetId())
	s.Require().Len(groups[1].GetExercises()[0].GetSets(), 3)
	s.Require().InDelta(95, groups[1].GetExercises()[0].GetSets()[2].GetWeight(), 0.01)

	// The blocks and the flat list are two readings of one session, so they hold
	// the same five sets.
	sets := 0
	for _, exerciseSet := range fetched.Msg.GetWorkout().GetExerciseSets() {
		sets += len(exerciseSet.GetSets())
	}
	s.Require().Equal(5, sets)
}

// An edit may add an exercise the session never trained, which no block of it
// has a place for. It is given a trailing block rather than disappearing from
// the only list a blocked workout shows.
func (s *workoutSuite) TestUpdateWorkoutBlocksAnExerciseTheEditAdds() {
	user := s.factory.NewUser()
	routine := s.factory.NewRoutine(factory.RoutineUserID(user.ID))
	press := s.factory.NewExercise(factory.ExerciseUserID(user.ID))
	squat := s.factory.NewExercise(factory.ExerciseUserID(user.ID))
	deadlift := s.factory.NewExercise(factory.ExerciseUserID(user.ID))

	ctx := xcontext.WithUserID(context.Background(), user.ID)
	ctx = xcontext.WithLogger(ctx, zap.NewExample())
	created, err := s.handler.CreateWorkout(ctx, connect.NewRequest(&apiv1.CreateWorkoutRequest{
		RoutineId: routine.ID.String(),
		ExerciseSets: []*apiv1.ExerciseSets{
			{
				Exercise: &apiv1.Exercise{Id: press.ID.String()},
				Sets:     []*apiv1.Set{{Reps: 8, Weight: 60}},
			},
			{
				Exercise: &apiv1.Exercise{Id: squat.ID.String()},
				Sets:     []*apiv1.Set{{Reps: 5, Weight: 90}},
			},
		},
		Groups: []*apiv1.WorkoutGroup{
			{
				Mode: apiv1.RoutineGroupMode_ROUTINE_GROUP_MODE_STRAIGHT,
				Exercises: []*apiv1.WorkoutGroupExercise{
					{Exercise: &apiv1.Exercise{Id: press.ID.String()}, SetCount: 1},
				},
			},
			{
				Mode: apiv1.RoutineGroupMode_ROUTINE_GROUP_MODE_STRAIGHT,
				Exercises: []*apiv1.WorkoutGroupExercise{
					{Exercise: &apiv1.Exercise{Id: squat.ID.String()}, SetCount: 1},
				},
			},
		},
		StartedAt:  timestamppb.Now(),
		FinishedAt: timestamppb.New(time.Now().Add(time.Hour)),
	}))
	s.Require().NoError(err)

	startedAt := time.Now().UTC().Truncate(time.Second)
	_, err = s.handler.UpdateWorkout(ctx, connect.NewRequest(&apiv1.UpdateWorkoutRequest{
		Workout: &apiv1.Workout{
			Id:         created.Msg.GetWorkoutId(),
			Name:       "Full body",
			StartedAt:  timestamppb.New(startedAt),
			FinishedAt: timestamppb.New(startedAt.Add(time.Hour)),
			ExerciseSets: []*apiv1.ExerciseSets{
				{
					Exercise: &apiv1.Exercise{Id: press.ID.String()},
					Sets:     []*apiv1.Set{{Reps: 8, Weight: 60}},
				},
				{
					Exercise: &apiv1.Exercise{Id: squat.ID.String()},
					Sets:     []*apiv1.Set{{Reps: 5, Weight: 90}},
				},
				{
					Exercise: &apiv1.Exercise{Id: deadlift.ID.String()},
					Sets:     []*apiv1.Set{{Reps: 3, Weight: 120}},
				},
			},
		},
	}))
	s.Require().NoError(err)

	fetched, err := s.handler.GetWorkout(ctx, connect.NewRequest(&apiv1.GetWorkoutRequest{
		Id: created.Msg.GetWorkoutId(),
	}))
	s.Require().NoError(err)

	groups := fetched.Msg.GetWorkout().GetGroups()
	s.Require().Len(groups, 3)

	trailing := groups[2]
	s.Require().Equal(apiv1.RoutineGroupMode_ROUTINE_GROUP_MODE_STRAIGHT, trailing.GetMode())
	s.Require().Len(trailing.GetExercises(), 1)
	s.Require().Equal(deadlift.ID.String(), trailing.GetExercises()[0].GetExercise().GetId())
	s.Require().Len(trailing.GetExercises()[0].GetSets(), 1)
}

// A plan workout is a routine's turn in a rotation, so one that names a plan
// and no routine is not a quick workout — it is a request that lost its routine.
func (s *workoutSuite) TestCreateWorkoutRejectsAPlanWithoutARoutine() {
	user := s.factory.NewUser()
	ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
	ctx = xcontext.WithUserID(ctx, user.ID)

	res, err := s.handler.CreateWorkout(ctx, connect.NewRequest(&apiv1.CreateWorkoutRequest{
		PlanId:     uuid.Must(uuid.NewV4()).String(),
		StartedAt:  timestamppb.Now(),
		FinishedAt: timestamppb.New(time.Now().Add(time.Hour)),
	}))
	s.Require().Nil(res)
	s.Require().Equal(connect.CodeInvalidArgument, connect.CodeOf(err))
}

// An exercise id is public — every workout in the feed names the exercises it
// trained — so a save that is trusted to name any of them lets one athlete write
// sets into another's exercise, where they read back as that athlete's own work.
func (s *workoutSuite) TestCreateWorkoutRejectsAnotherAthletesExercise() {
	intruder := s.factory.NewUser()
	owner := s.factory.NewUser()
	exercise := s.factory.NewExercise(factory.ExerciseUserID(owner.ID))

	ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
	ctx = xcontext.WithUserID(ctx, intruder.ID)

	res, err := s.handler.CreateWorkout(ctx, connect.NewRequest(&apiv1.CreateWorkoutRequest{
		ExerciseSets: []*apiv1.ExerciseSets{{
			Exercise: &apiv1.Exercise{Id: exercise.ID.String()},
			Sets:     []*apiv1.Set{{Reps: 1, Weight: 500}},
		}},
		StartedAt:  timestamppb.Now(),
		FinishedAt: timestamppb.New(time.Now().Add(time.Hour)),
	}))
	s.Require().Nil(res)
	s.Require().Equal(connect.NewError(connect.CodePermissionDenied, nil).Error(), err.Error())

	sets, err := s.repo.ListSets(context.Background(), repo.ListSetsWithExerciseID(exercise.ID))
	s.Require().NoError(err)
	s.Require().Empty(sets)
}

// The same boundary on the update path: a workout the athlete owns still may not
// log its sets against somebody else's exercise.
func (s *workoutSuite) TestUpdateWorkoutRejectsAnotherAthletesExercise() {
	intruder := s.factory.NewUser()
	owner := s.factory.NewUser()
	exercise := s.factory.NewExercise(factory.ExerciseUserID(owner.ID))
	workout := s.factory.NewWorkout(factory.WorkoutUserID(intruder.ID))

	startedAt := time.Now().UTC().Truncate(time.Second)
	ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
	ctx = xcontext.WithUserID(ctx, intruder.ID)

	res, err := s.handler.UpdateWorkout(ctx, connect.NewRequest(&apiv1.UpdateWorkoutRequest{
		Workout: &apiv1.Workout{
			Id:         workout.ID.String(),
			StartedAt:  timestamppb.New(startedAt),
			FinishedAt: timestamppb.New(startedAt.Add(time.Hour)),
			ExerciseSets: []*apiv1.ExerciseSets{{
				Exercise: &apiv1.Exercise{Id: exercise.ID.String()},
				Sets:     []*apiv1.Set{{Reps: 1, Weight: 500}},
			}},
		},
	}))
	s.Require().Nil(res)
	s.Require().Equal(connect.NewError(connect.CodePermissionDenied, nil).Error(), err.Error())

	sets, err := s.repo.ListSets(context.Background(), repo.ListSetsWithExerciseID(exercise.ID))
	s.Require().NoError(err)
	s.Require().Empty(sets)
}

// A session finished without logging anything is still a workout, and it names
// no exercise for the ownership check to resolve.
func (s *workoutSuite) TestCreateWorkoutWithoutSets() {
	user := s.factory.NewUser()
	ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
	ctx = xcontext.WithUserID(ctx, user.ID)

	res, err := s.handler.CreateWorkout(ctx, connect.NewRequest(&apiv1.CreateWorkoutRequest{
		StartedAt:  timestamppb.Now(),
		FinishedAt: timestamppb.New(time.Now().Add(time.Hour)),
	}))
	s.Require().NoError(err)
	s.Require().NotEmpty(res.Msg.GetWorkoutId())

	workout, err := s.repo.GetWorkout(context.Background(), repo.GetWorkoutWithID(nativeUUID(res.Msg.GetWorkoutId())))
	s.Require().NoError(err)
	s.Require().Equal(training.QuickWorkoutName, workout.Name)
}

func (s *workoutSuite) TestExportTrainingHistory() {
	user := s.factory.NewUser(
		factory.UserWeightUnit(weightunit.Pounds),
		factory.UserDistanceUnit(distanceunit.Miles),
	)
	kept := s.factory.NewExercise(factory.ExerciseUserID(user.ID), factory.ExerciseTitle("Bench Press"))
	// Retired from the library, but still what those sets were of.
	retired := s.factory.NewExercise(
		factory.ExerciseUserID(user.ID),
		factory.ExerciseTitle("Row Erg"),
		factory.ExerciseDeleted(),
	)

	// More sessions than any page of a list holds, saved newest first so the
	// order of the file cannot come from the order of the rows.
	const sessions = 120
	oldest := time.Date(2025, time.January, 1, 8, 0, 0, 0, time.UTC)
	for day := sessions - 1; day >= 0; day-- {
		startedAt := oldest.AddDate(0, 0, day)
		workout := s.factory.NewWorkout(
			factory.WorkoutUserID(user.ID),
			factory.WorkoutStartedAt(startedAt),
			factory.WorkoutFinishedAt(startedAt.Add(time.Hour)),
		)
		s.factory.NewSetBatch(
			[]factory.SetOpt{
				factory.SetUserID(user.ID), factory.SetWorkoutID(workout.ID), factory.SetExerciseID(kept.ID),
				factory.SetPosition(1), factory.SetWeight(45.36), factory.SetReps(2),
			},
			[]factory.SetOpt{
				factory.SetUserID(user.ID), factory.SetWorkoutID(workout.ID), factory.SetExerciseID(kept.ID),
				factory.SetPosition(0), factory.SetWeight(45.36), factory.SetReps(1),
			},
			[]factory.SetOpt{
				factory.SetUserID(user.ID), factory.SetWorkoutID(workout.ID), factory.SetExerciseID(retired.ID),
				factory.SetDistance(1.61), factory.SetDurationSeconds(400),
			},
		)
	}

	other := s.factory.NewUser()
	theirs := s.factory.NewWorkout(factory.WorkoutUserID(other.ID), factory.WorkoutName("Somebody else's session"))
	s.factory.NewSet(factory.SetUserID(other.ID), factory.SetWorkoutID(theirs.ID))

	sets := s.exportedSets(user.ID)

	s.Require().Len(sets, sessions*3)
	for i, set := range sets {
		s.Require().NotEqual("Somebody else's session", set.Workout)
		s.Require().Equal(oldest.AddDate(0, 0, i/3), set.StartedAt)
		s.Require().Equal("lb", set.WeightUnit)
		s.Require().Equal("mi", set.DistanceUnit)
	}
	s.Require().Equal([]string{"Bench Press", "Bench Press", "Row Erg"}, []string{sets[0].Exercise, sets[1].Exercise, sets[2].Exercise})
	s.Require().Equal([]int{1, 2, 1}, []int{sets[0].Set, sets[1].Set, sets[2].Set})
	s.Require().Equal([]int{1, 2}, []int{sets[0].Reps, sets[1].Reps})
	s.Require().InDelta(100, sets[0].Weight, 0)
	s.Require().InDelta(1, sets[2].Distance, 0)
}

func (s *workoutSuite) TestExportTrainingHistoryWithoutWorkouts() {
	s.Require().Empty(s.exportedSets(s.factory.NewUser().ID))
}

func (s *workoutSuite) TestExportTrainingHistoryOfAnUnknownUser() {
	ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
	ctx = xcontext.WithUserID(ctx, uuid.Must(uuid.NewV4()))

	_, err := s.handler.ExportTrainingHistory(ctx, connect.NewRequest(&apiv1.ExportTrainingHistoryRequest{}))
	s.Require().Equal(connect.CodeInternal, connect.CodeOf(err))
}

type exportedSet struct {
	Workout      string    `json:"workout"`
	StartedAt    time.Time `json:"startedAt"`
	Exercise     string    `json:"exercise"`
	Set          int       `json:"set"`
	Reps         int       `json:"reps"`
	Weight       float64   `json:"weight"`
	WeightUnit   string    `json:"weightUnit"`
	Distance     float64   `json:"distance"`
	DistanceUnit string    `json:"distanceUnit"`
}

// exportedSets asks for the user's export and reads the sets back out of it.
func (s *workoutSuite) exportedSets(userID uuid.UUID) []exportedSet {
	ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
	ctx = xcontext.WithUserID(ctx, userID)

	res, err := s.handler.ExportTrainingHistory(ctx, connect.NewRequest(&apiv1.ExportTrainingHistoryRequest{}))
	s.Require().NoError(err)

	archive := res.Msg.GetArchive()
	reader, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
	s.Require().NoError(err)
	content, err := fs.ReadFile(reader, "training-history.json")
	s.Require().NoError(err)

	var document struct {
		Sets []exportedSet `json:"sets"`
	}
	s.Require().NoError(json.Unmarshal(content, &document))

	return document.Sets
}

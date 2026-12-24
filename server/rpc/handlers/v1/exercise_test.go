package v1_test

import (
	"context"
	"encoding/json"
	"log"
	"sort"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/brianvoe/gofakeit/v7"
	"github.com/gofrs/uuid/v5"
	"github.com/stretchr/testify/suite"
	"go.uber.org/zap"
	"google.golang.org/protobuf/types/known/fieldmaskpb"
	"google.golang.org/protobuf/types/known/timestamppb"

	"github.com/stephenafamo/bob"

	"github.com/crlssn/getstronger/server/gen/models"
	v1 "github.com/crlssn/getstronger/server/gen/proto/api/v1"
	"github.com/crlssn/getstronger/server/gen/proto/api/v1/apiv1connect"
	"github.com/crlssn/getstronger/server/repo"
	handlers "github.com/crlssn/getstronger/server/rpc/handlers/v1"
	"github.com/crlssn/getstronger/server/testing/container"
	"github.com/crlssn/getstronger/server/testing/factory"
	"github.com/crlssn/getstronger/server/training"
	"github.com/crlssn/getstronger/server/xcontext"
)

type exerciseSuite struct {
	suite.Suite

	handler apiv1connect.ExerciseServiceHandler

	factory   *factory.Factory
	container *container.Container
}

func TestExerciseSuite(t *testing.T) {
	t.Parallel()
	suite.Run(t, new(exerciseSuite))
}

func (s *exerciseSuite) SetupSuite() {
	ctx := context.Background()
	s.container = container.NewContainer(ctx)
	s.factory = factory.NewFactory(s.container.DB)
	s.handler = handlers.NewExerciseHandler(repo.New(s.container.DB))

	s.T().Cleanup(func() {
		if err := s.container.Terminate(ctx); err != nil {
			log.Fatalf("Clean container: %s", err)
		}
	})
}

func (s *exerciseSuite) TestCreateExercise() {
	type expected struct {
		err     error
		metrics []string
	}

	type test struct {
		name     string
		req      *connect.Request[v1.CreateExerciseRequest]
		init     func(t test) context.Context
		expected expected
	}

	tests := []test{
		{
			name: "ok_exercise_created",
			req: &connect.Request[v1.CreateExerciseRequest]{
				Msg: &v1.CreateExerciseRequest{
					Name: "Name",
					Tags: []string{"Strength", "Upper body"},
				},
			},
			init: func(_ test) context.Context {
				user := s.factory.NewUser()
				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err:     nil,
				metrics: []string{"weight", "reps"},
			},
		},
		{
			name: "ok_custom_measurements",
			req: &connect.Request[v1.CreateExerciseRequest]{
				Msg: &v1.CreateExerciseRequest{
					Name:    "Loaded carry",
					Tags:    []string{},
					Metrics: []v1.ExerciseMetric{v1.ExerciseMetric_EXERCISE_METRIC_WEIGHT, v1.ExerciseMetric_EXERCISE_METRIC_DISTANCE, v1.ExerciseMetric_EXERCISE_METRIC_TIME},
				},
			},
			init: func(_ test) context.Context {
				user := s.factory.NewUser()
				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				metrics: []string{"weight", "distance", "time"},
			},
		},
		{
			name: "err_more_than_10_tags",
			req: &connect.Request[v1.CreateExerciseRequest]{
				Msg: &v1.CreateExerciseRequest{
					Name: "Name",
					Tags: make([]string, 11),
				},
			},
			init: func(_ test) context.Context {
				user := s.factory.NewUser()
				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: connect.NewError(connect.CodeInvalidArgument, training.ErrInvalidExerciseTags),
			},
		},
		{
			name: "err_duplicate_tags_are_case_insensitive",
			req: &connect.Request[v1.CreateExerciseRequest]{
				Msg: &v1.CreateExerciseRequest{
					Name: "Name",
					Tags: []string{"Strength", "strength"},
				},
			},
			init: func(_ test) context.Context {
				user := s.factory.NewUser()
				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: connect.NewError(connect.CodeInvalidArgument, training.ErrInvalidExerciseTags),
			},
		},
	}

	for _, t := range tests {
		s.Run(t.name, func() {
			ctx := t.init(t)

			res, err := s.handler.CreateExercise(ctx, t.req)
			if t.expected.err != nil {
				s.Require().Nil(res)
				s.Require().Error(err)
				s.Require().Equal(t.expected.err.Error(), err.Error())
				return
			}

			s.Require().NoError(err)
			s.Require().NotNil(res)

			_, err = uuid.FromString(res.Msg.GetId())
			s.Require().NoError(err)

			exercise, err := models.FindExercise(ctx, bob.NewDB(s.container.DB), nativeUUID(res.Msg.GetId()))
			s.Require().NoError(err)
			s.Require().NotNil(exercise)
			s.Require().Equal(t.req.Msg.GetTags(), []string(exercise.Tags))
			s.Require().Equal(t.expected.metrics, []string(exercise.Metrics))
		})
	}
}

// TestCreateExerciseWithID covers the id a client mints for itself, so an
// exercise created offline can be referenced before the create has been sent.
func (s *exerciseSuite) TestCreateExerciseWithID() {
	type expected struct {
		code connect.Code
		name string
	}

	type test struct {
		name     string
		id       string
		init     func(t test) context.Context
		expected expected
	}

	tests := []test{
		{
			name: "ok_exercise_stored_under_the_minted_id",
			id:   uuid.Must(uuid.NewV4()).String(),
			init: func(_ test) context.Context {
				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, s.factory.NewUser().ID)
			},
			expected: expected{
				name: "Sled push",
			},
		},
		{
			name: "ok_repeat_answers_with_the_stored_exercise",
			id:   uuid.Must(uuid.NewV4()).String(),
			init: func(t test) context.Context {
				user := s.factory.NewUser()
				s.factory.NewExercise(
					factory.ExerciseID(t.id),
					factory.ExerciseUserID(user.ID),
					factory.ExerciseTitle("Stored first"),
				)

				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				// The replayed create does not overwrite what the first one
				// stored: the exercise is already there under this id.
				name: "Stored first",
			},
		},
		{
			name: "err_id_is_not_a_uuid",
			id:   "sled-push",
			init: func(_ test) context.Context {
				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, s.factory.NewUser().ID)
			},
			expected: expected{
				code: connect.CodeInvalidArgument,
			},
		},
		{
			name: "err_id_owned_by_another_athlete",
			id:   uuid.Must(uuid.NewV4()).String(),
			init: func(t test) context.Context {
				s.factory.NewExercise(factory.ExerciseID(t.id))

				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, s.factory.NewUser().ID)
			},
			expected: expected{
				code: connect.CodeAlreadyExists,
			},
		},
	}

	for _, t := range tests {
		s.Run(t.name, func() {
			ctx := t.init(t)

			res, err := s.handler.CreateExercise(ctx, &connect.Request[v1.CreateExerciseRequest]{
				Msg: &v1.CreateExerciseRequest{
					Id:   &t.id,
					Name: "Sled push",
				},
			})
			if t.expected.code != 0 {
				s.Require().Nil(res)
				s.Require().Equal(t.expected.code, connect.CodeOf(err))
				return
			}

			s.Require().NoError(err)
			s.Require().Equal(t.id, res.Msg.GetId())

			exercise, err := models.FindExercise(ctx, bob.NewDB(s.container.DB), nativeUUID(t.id))
			s.Require().NoError(err)
			s.Require().Equal(t.expected.name, exercise.Title)
		})
	}
}

func (s *exerciseSuite) TestGetExercise() {
	type expected struct {
		err error
	}

	type test struct {
		name     string
		req      *connect.Request[v1.GetExerciseRequest]
		init     func(t test) context.Context
		expected expected
	}

	tests := []test{
		{
			name: "ok_exercise_found",
			req: &connect.Request[v1.GetExerciseRequest]{
				Msg: &v1.GetExerciseRequest{
					Id: uuid.Must(uuid.NewV4()).String(),
				},
			},
			init: func(t test) context.Context {
				user := s.factory.NewUser()
				exercise := s.factory.NewExercise(
					factory.ExerciseID(t.req.Msg.GetId()),
					factory.ExerciseUserID(user.ID),
				)

				s.Require().NotNil(exercise)
				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: nil,
			},
		},
		{
			name: "err_exercise_not_found",
			req: &connect.Request[v1.GetExerciseRequest]{
				Msg: &v1.GetExerciseRequest{
					Id: uuid.Must(uuid.NewV4()).String(),
				},
			},
			init: func(_ test) context.Context {
				user := s.factory.NewUser()
				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: connect.NewError(connect.CodeNotFound, nil),
			},
		},
	}

	for _, t := range tests {
		s.Run(t.name, func() {
			ctx := t.init(t)

			res, err := s.handler.GetExercise(ctx, t.req)
			if t.expected.err != nil {
				s.Require().Nil(res)
				s.Require().Error(err)
				s.Require().Equal(t.expected.err.Error(), err.Error())
				return
			}

			s.Require().NoError(err)
			s.Require().NotNil(res)

			exercise, err := models.FindExercise(ctx, bob.NewDB(s.container.DB), nativeUUID(res.Msg.GetExercise().GetId()))
			s.Require().NoError(err)
			s.Require().NotNil(exercise)
			s.Require().Equal(t.req.Msg.GetId(), exercise.ID.String())
		})
	}
}

func (s *exerciseSuite) TestUpdateExercise() {
	type expected struct {
		err error
	}

	type test struct {
		name     string
		req      *connect.Request[v1.UpdateExerciseRequest]
		init     func(t test) context.Context
		expected expected
	}

	tests := []test{
		{
			name: "ok_exercise_name_updated",
			req: &connect.Request[v1.UpdateExerciseRequest]{
				Msg: &v1.UpdateExerciseRequest{
					Exercise: &v1.Exercise{
						Id:   uuid.Must(uuid.NewV4()).String(),
						Name: "New Name",
					},
					UpdateMask: &fieldmaskpb.FieldMask{
						Paths: []string{"name"},
					},
				},
			},
			init: func(t test) context.Context {
				user := s.factory.NewUser()
				s.factory.NewExercise(
					factory.ExerciseID(t.req.Msg.GetExercise().GetId()),
					factory.ExerciseUserID(user.ID),
					factory.ExerciseTitle("Old Name"),
				)

				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: nil,
			},
		},
		{
			name: "ok_exercise_tags_updated",
			req: &connect.Request[v1.UpdateExerciseRequest]{
				Msg: &v1.UpdateExerciseRequest{
					Exercise: &v1.Exercise{
						Id:   uuid.Must(uuid.NewV4()).String(),
						Name: "Name",
						Tags: []string{"New Tag", "Accessory"},
					},
					UpdateMask: &fieldmaskpb.FieldMask{
						Paths: []string{"tags"},
					},
				},
			},
			init: func(t test) context.Context {
				user := s.factory.NewUser()
				s.factory.NewExercise(
					factory.ExerciseID(t.req.Msg.GetExercise().GetId()),
					factory.ExerciseUserID(user.ID),
					factory.ExerciseTitle(t.req.Msg.GetExercise().GetName()),
					factory.ExerciseTags("Old Tag"),
				)

				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: nil,
			},
		},
		{
			name: "ok_exercise_name_and_tags_updated",
			req: &connect.Request[v1.UpdateExerciseRequest]{
				Msg: &v1.UpdateExerciseRequest{
					Exercise: &v1.Exercise{
						Id:   uuid.Must(uuid.NewV4()).String(),
						Name: "New Name",
						Tags: []string{"New Tag"},
					},
					UpdateMask: &fieldmaskpb.FieldMask{
						Paths: []string{"name", "tags"},
					},
				},
			},
			init: func(t test) context.Context {
				user := s.factory.NewUser()
				s.factory.NewExercise(
					factory.ExerciseID(t.req.Msg.GetExercise().GetId()),
					factory.ExerciseUserID(user.ID),
					factory.ExerciseTitle("Old Name"),
					factory.ExerciseTags("Old Tag"),
				)

				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: nil,
			},
		},
		{
			name: "err_exercise_not_found",
			req: &connect.Request[v1.UpdateExerciseRequest]{
				Msg: &v1.UpdateExerciseRequest{
					Exercise: &v1.Exercise{
						Id: uuid.Must(uuid.NewV4()).String(),
					},
					UpdateMask: &fieldmaskpb.FieldMask{
						Paths: []string{"name"},
					},
				},
			},
			init: func(_ test) context.Context {
				user := s.factory.NewUser()
				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: connect.NewError(connect.CodeFailedPrecondition, nil),
			},
		},
		{
			name: "err_invalid_update_mask_path",
			req: &connect.Request[v1.UpdateExerciseRequest]{
				Msg: &v1.UpdateExerciseRequest{
					Exercise: &v1.Exercise{
						Id: uuid.Must(uuid.NewV4()).String(),
					},
					UpdateMask: &fieldmaskpb.FieldMask{
						Paths: []string{"invalid"},
					},
				},
			},
			init: func(t test) context.Context {
				user := s.factory.NewUser()
				s.factory.NewExercise(
					factory.ExerciseID(t.req.Msg.GetExercise().GetId()),
					factory.ExerciseUserID(user.ID),
				)

				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: connect.NewError(connect.CodeInvalidArgument, handlers.ErrInvalidUpdateMaskPath),
			},
		},
	}

	for _, t := range tests {
		s.Run(t.name, func() {
			ctx := t.init(t)

			res, err := s.handler.UpdateExercise(ctx, t.req)
			if t.expected.err != nil {
				s.Require().Nil(res)
				s.Require().Error(err)
				s.Require().Equal(t.expected.err.Error(), err.Error())
				return
			}

			s.Require().NoError(err)
			s.Require().NotNil(res)

			s.Require().Equal(t.req.Msg.GetExercise().GetId(), res.Msg.GetExercise().GetId())
			s.Require().Equal(t.req.Msg.GetExercise().GetName(), res.Msg.GetExercise().GetName())
			expectedTags := t.req.Msg.GetExercise().GetTags()
			if expectedTags == nil {
				expectedTags = []string{}
			}
			s.Require().Equal(expectedTags, res.Msg.GetExercise().GetTags())

			exercise, err := models.FindExercise(ctx, bob.NewDB(s.container.DB), nativeUUID(res.Msg.GetExercise().GetId()))
			s.Require().NoError(err)
			s.Require().NotNil(exercise)
			s.Require().Equal(t.req.Msg.GetExercise().GetName(), exercise.Title)
			s.Require().Equal(expectedTags, []string(exercise.Tags))
		})
	}
}

// A logged set is recorded in the columns its exercise measured by at the
// time, so changing them afterwards would restate the athlete's history rather
// than the exercise.
func (s *exerciseSuite) TestUpdateExerciseMetrics() {
	request := func(exerciseID string, metrics ...v1.ExerciseMetric) *connect.Request[v1.UpdateExerciseRequest] {
		return &connect.Request[v1.UpdateExerciseRequest]{
			Msg: &v1.UpdateExerciseRequest{
				Exercise: &v1.Exercise{
					Id:      exerciseID,
					Name:    "New Name",
					Metrics: metrics,
				},
				UpdateMask: &fieldmaskpb.FieldMask{
					Paths: []string{"name", "metrics"},
				},
			},
		}
	}

	stored := func(exerciseID string) *models.Exercise {
		exercise, err := models.FindExercise(context.Background(), bob.NewDB(s.container.DB), nativeUUID(exerciseID))
		s.Require().NoError(err)
		return exercise
	}

	s.Run("err_metrics_changed_on_logged_exercise", func() {
		user := s.factory.NewUser()
		exercise := s.factory.NewExercise(
			factory.ExerciseUserID(user.ID),
			factory.ExerciseTitle("Old Name"),
			factory.ExerciseMetrics(training.MetricStrings(training.DefaultMetrics())...),
		)
		s.factory.NewSet(factory.SetUserID(user.ID), factory.SetExerciseID(exercise.ID))

		ctx := xcontext.WithUserID(xcontext.WithLogger(context.Background(), zap.NewExample()), user.ID)
		res, err := s.handler.UpdateExercise(ctx, request(
			exercise.ID.String(),
			v1.ExerciseMetric_EXERCISE_METRIC_DISTANCE,
			v1.ExerciseMetric_EXERCISE_METRIC_TIME,
		))
		s.Require().Nil(res)
		s.Require().Equal(connect.NewError(connect.CodeFailedPrecondition, nil).Error(), err.Error())

		// The name shared the mask with the measurements, so it must not have
		// landed on its own.
		unchanged := stored(exercise.ID.String())
		s.Require().Equal("Old Name", unchanged.Title)
		s.Require().Equal(training.MetricStrings(training.DefaultMetrics()), []string(unchanged.Metrics))
	})

	s.Run("ok_metrics_unchanged_on_logged_exercise", func() {
		user := s.factory.NewUser()
		exercise := s.factory.NewExercise(
			factory.ExerciseUserID(user.ID),
			factory.ExerciseTitle("Old Name"),
			factory.ExerciseMetrics(training.MetricStrings(training.DefaultMetrics())...),
		)
		s.factory.NewSet(factory.SetUserID(user.ID), factory.SetExerciseID(exercise.ID))

		ctx := xcontext.WithUserID(xcontext.WithLogger(context.Background(), zap.NewExample()), user.ID)
		// Reordered rather than identical: the web client sends the whole
		// message back, and the order a form listed them in is not a change.
		res, err := s.handler.UpdateExercise(ctx, request(
			exercise.ID.String(),
			v1.ExerciseMetric_EXERCISE_METRIC_REPS,
			v1.ExerciseMetric_EXERCISE_METRIC_WEIGHT,
		))
		s.Require().NoError(err)
		s.Require().Equal("New Name", res.Msg.GetExercise().GetName())

		updated := stored(exercise.ID.String())
		s.Require().Equal("New Name", updated.Title)
		s.Require().Equal([]string{"reps", "weight"}, []string(updated.Metrics))
	})

	// The lock exists to protect the columns the owner's own history is stored
	// in, so a set another athlete logged against the exercise is not history
	// the owner has to keep.
	s.Run("ok_metrics_changed_when_only_a_stranger_logged_the_exercise", func() {
		user := s.factory.NewUser()
		exercise := s.factory.NewExercise(
			factory.ExerciseUserID(user.ID),
			factory.ExerciseMetrics(training.MetricStrings(training.DefaultMetrics())...),
		)
		s.factory.NewSet(factory.SetExerciseID(exercise.ID))

		ctx := xcontext.WithUserID(xcontext.WithLogger(context.Background(), zap.NewExample()), user.ID)
		res, err := s.handler.UpdateExercise(ctx, request(
			exercise.ID.String(),
			v1.ExerciseMetric_EXERCISE_METRIC_DISTANCE,
			v1.ExerciseMetric_EXERCISE_METRIC_TIME,
		))
		s.Require().NoError(err)
		s.Require().Equal([]v1.ExerciseMetric{
			v1.ExerciseMetric_EXERCISE_METRIC_DISTANCE,
			v1.ExerciseMetric_EXERCISE_METRIC_TIME,
		}, res.Msg.GetExercise().GetMetrics())

		updated := stored(exercise.ID.String())
		s.Require().Equal([]string{"distance", "time"}, []string(updated.Metrics))
	})

	s.Run("ok_metrics_changed_without_logged_sets", func() {
		user := s.factory.NewUser()
		exercise := s.factory.NewExercise(
			factory.ExerciseUserID(user.ID),
			factory.ExerciseTitle("Old Name"),
			factory.ExerciseMetrics(training.MetricStrings(training.DefaultMetrics())...),
		)

		ctx := xcontext.WithUserID(xcontext.WithLogger(context.Background(), zap.NewExample()), user.ID)
		res, err := s.handler.UpdateExercise(ctx, request(
			exercise.ID.String(),
			v1.ExerciseMetric_EXERCISE_METRIC_DISTANCE,
			v1.ExerciseMetric_EXERCISE_METRIC_TIME,
		))
		s.Require().NoError(err)
		s.Require().Equal([]v1.ExerciseMetric{
			v1.ExerciseMetric_EXERCISE_METRIC_DISTANCE,
			v1.ExerciseMetric_EXERCISE_METRIC_TIME,
		}, res.Msg.GetExercise().GetMetrics())

		updated := stored(exercise.ID.String())
		s.Require().Equal([]string{"distance", "time"}, []string(updated.Metrics))
	})

	// The guard reads the requested measurements before it counts sets, so an
	// unrecognised one is rejected as an argument rather than as a violation.
	s.Run("err_metrics_invalid", func() {
		user := s.factory.NewUser()
		exercise := s.factory.NewExercise(
			factory.ExerciseUserID(user.ID),
			factory.ExerciseMetrics(training.MetricStrings(training.DefaultMetrics())...),
		)

		ctx := xcontext.WithUserID(xcontext.WithLogger(context.Background(), zap.NewExample()), user.ID)
		res, err := s.handler.UpdateExercise(ctx, request(
			exercise.ID.String(),
			v1.ExerciseMetric_EXERCISE_METRIC_UNSPECIFIED,
		))
		s.Require().Nil(res)
		s.Require().Equal(
			connect.NewError(connect.CodeInvalidArgument, training.ErrInvalidExerciseMetric).Error(),
			err.Error(),
		)
	})

	// The measurements are what a logged set is stored in the columns of; the
	// name it is filed under is not.
	s.Run("ok_name_and_tags_stay_editable_with_history", func() {
		user := s.factory.NewUser()
		exercise := s.factory.NewExercise(
			factory.ExerciseUserID(user.ID),
			factory.ExerciseTitle("Old Name"),
			factory.ExerciseTags("Old Tag"),
			factory.ExerciseMetrics(training.MetricStrings(training.DefaultMetrics())...),
		)
		s.factory.NewSet(factory.SetUserID(user.ID), factory.SetExerciseID(exercise.ID))

		ctx := xcontext.WithUserID(xcontext.WithLogger(context.Background(), zap.NewExample()), user.ID)
		res, err := s.handler.UpdateExercise(ctx, &connect.Request[v1.UpdateExerciseRequest]{
			Msg: &v1.UpdateExerciseRequest{
				Exercise: &v1.Exercise{
					Id:   exercise.ID.String(),
					Name: "New Name",
					Tags: []string{"New Tag"},
				},
				UpdateMask: &fieldmaskpb.FieldMask{
					Paths: []string{"name", "tags"},
				},
			},
		})
		s.Require().NoError(err)
		s.Require().Equal("New Name", res.Msg.GetExercise().GetName())

		updated := stored(exercise.ID.String())
		s.Require().Equal("New Name", updated.Title)
		s.Require().Equal([]string{"New Tag"}, []string(updated.Tags))
	})

	// The library no longer carries a rest, so the path an older client still
	// sends is refused rather than quietly ignored.
	s.Run("err_rest_seconds_is_no_longer_a_path", func() {
		user := s.factory.NewUser()
		exercise := s.factory.NewExercise(factory.ExerciseUserID(user.ID))

		ctx := xcontext.WithUserID(xcontext.WithLogger(context.Background(), zap.NewExample()), user.ID)
		res, err := s.handler.UpdateExercise(ctx, &connect.Request[v1.UpdateExerciseRequest]{
			Msg: &v1.UpdateExerciseRequest{
				Exercise:   &v1.Exercise{Id: exercise.ID.String()},
				UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"rest_seconds"}},
			},
		})
		s.Require().Nil(res)
		s.Require().Equal(
			connect.NewError(connect.CodeInvalidArgument, handlers.ErrInvalidUpdateMaskPath).Error(),
			err.Error(),
		)
	})
}

func (s *exerciseSuite) TestDeleteExercise() {
	type expected struct {
		err error
	}

	type test struct {
		name     string
		req      *connect.Request[v1.DeleteExerciseRequest]
		init     func(t test) context.Context
		expected expected
	}

	tests := []test{
		{
			name: "ok_exercise_deleted",
			req: &connect.Request[v1.DeleteExerciseRequest]{
				Msg: &v1.DeleteExerciseRequest{
					Id: uuid.Must(uuid.NewV4()).String(),
				},
			},
			init: func(t test) context.Context {
				user := s.factory.NewUser()
				s.factory.NewExercise(
					factory.ExerciseID(t.req.Msg.GetId()),
					factory.ExerciseUserID(user.ID),
				)

				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: nil,
			},
		},
		{
			name: "err_exercise_not_found",
			req: &connect.Request[v1.DeleteExerciseRequest]{
				Msg: &v1.DeleteExerciseRequest{
					Id: uuid.Must(uuid.NewV4()).String(),
				},
			},
			init: func(_ test) context.Context {
				user := s.factory.NewUser()
				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: connect.NewError(connect.CodeFailedPrecondition, nil),
			},
		},
	}

	for _, t := range tests {
		s.Run(t.name, func() {
			ctx := t.init(t)

			res, err := s.handler.DeleteExercise(ctx, t.req)
			if t.expected.err != nil {
				s.Require().Nil(res)
				s.Require().Error(err)
				s.Require().Equal(t.expected.err.Error(), err.Error())
				return
			}

			s.Require().NoError(err)
			s.Require().NotNil(res)

			exists, err := models.Exercises.Query(
				models.SelectWhere.Exercises.ID.EQ(nativeUUID(t.req.Msg.GetId())),
				models.SelectWhere.Exercises.DeletedAt.IsNotNull(),
			).Exists(ctx, bob.NewDB(s.container.DB))
			s.Require().NoError(err)
			s.Require().True(exists)
		})
	}
}

// stranger returns a context authenticated as a new athlete who owns nothing.
func (s *exerciseSuite) stranger() context.Context {
	ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
	return xcontext.WithUserID(ctx, s.factory.NewUser().ID)
}

func (s *exerciseSuite) TestUpdateExerciseRefusesAnotherAthletesExercise() {
	owner := s.factory.NewUser()
	exercise := s.factory.NewExercise(factory.ExerciseUserID(owner.ID), factory.ExerciseTitle("Private"))

	_, err := s.handler.UpdateExercise(s.stranger(), connect.NewRequest(&v1.UpdateExerciseRequest{
		Exercise:   &v1.Exercise{Id: exercise.ID.String(), Name: "Taken over"},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"name"}},
	}))
	s.Require().Equal(connect.CodeFailedPrecondition, connect.CodeOf(err))

	kept, err := models.FindExercise(context.Background(), bob.NewDB(s.container.DB), exercise.ID)
	s.Require().NoError(err)
	s.Require().Equal("Private", kept.Title)
}

func (s *exerciseSuite) TestDeleteExerciseRefusesAnotherAthletesExercise() {
	owner := s.factory.NewUser()
	exercise := s.factory.NewExercise(factory.ExerciseUserID(owner.ID))

	_, err := s.handler.DeleteExercise(s.stranger(), connect.NewRequest(&v1.DeleteExerciseRequest{
		Id: exercise.ID.String(),
	}))
	s.Require().Equal(connect.CodeFailedPrecondition, connect.CodeOf(err))

	kept, err := models.FindExercise(context.Background(), bob.NewDB(s.container.DB), exercise.ID)
	s.Require().NoError(err)
	s.Require().True(kept.DeletedAt.IsNull())
}

func (s *exerciseSuite) TestListExercises() { //nolint:maintidx
	type expected struct {
		err error
		res *v1.ListExercisesResponse
	}

	type test struct {
		name     string
		req      *connect.Request[v1.ListExercisesRequest]
		init     func(t test) context.Context
		expected expected
	}

	tests := []test{
		{
			name: "ok_list_exercises_with_pagination",
			req: &connect.Request[v1.ListExercisesRequest]{
				Msg: &v1.ListExercisesRequest{
					Pagination: &v1.PaginationRequest{
						PageLimit: 2,
					},
				},
			},
			init: func(t test) context.Context {
				user := s.factory.NewUser(factory.UserID(factory.UUID(0)))

				s.factory.NewExercise(
					factory.ExerciseUserID(user.ID),
					factory.ExerciseCreatedAt(s.factory.Now()),
				)

				exercises := make(models.ExerciseSlice, 0, len(t.expected.res.GetExercises()))
				for _, exercise := range t.expected.res.GetExercises() {
					exercises = append(exercises, s.factory.NewExercise(
						factory.ExerciseID(exercise.GetId()),
						factory.ExerciseUserID(user.ID),
						factory.ExerciseTitle(exercise.GetName()),
						factory.ExerciseTags(exercise.GetTags()...),
						factory.ExerciseCreatedAt(s.factory.Now().Add(time.Second)),
					))
				}

				sort.Slice(exercises, func(i, j int) bool {
					return exercises[i].CreatedAt.Before(exercises[j].CreatedAt)
				})

				// Both of these carry the one timestamp, so the ID tie-break is what
				// decides which the page opens with. See repo.newestFirst.
				sort.Slice(t.expected.res.GetExercises(), func(i, j int) bool {
					return t.expected.res.GetExercises()[i].GetId() > t.expected.res.GetExercises()[j].GetId()
				})

				// The cursor names the page's last row: the tied exercise the
				// ID order puts second.
				pageEnd := t.expected.res.GetExercises()[len(t.expected.res.GetExercises())-1]
				token := repo.PageTokenCreatedAt(exercises[0].CreatedAt)
				token.ID = nativeUUID(pageEnd.GetId())
				nextPageToken, err := json.Marshal(token)
				s.Require().NoError(err)
				t.expected.res.Pagination.NextPageToken = nextPageToken

				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: nil,
				res: &v1.ListExercisesResponse{
					Exercises: []*v1.Exercise{
						{
							Id:     uuid.Must(uuid.NewV4()).String(),
							UserId: factory.UUID(0).String(),
							Name:   gofakeit.Name(),
							Tags:   []string{gofakeit.Word()},
						},
						{
							Id:     uuid.Must(uuid.NewV4()).String(),
							UserId: factory.UUID(0).String(),
							Name:   gofakeit.Name(),
							Tags:   []string{gofakeit.Word()},
						},
					},
					Pagination: &v1.PaginationResponse{},
				},
			},
		},
		{
			name: "ok_list_exercises_filtered_by_name",
			req: &connect.Request[v1.ListExercisesRequest]{
				Msg: &v1.ListExercisesRequest{
					Name: "Exercise Name",
					Pagination: &v1.PaginationRequest{
						PageLimit: 2,
					},
				},
			},
			init: func(t test) context.Context {
				user := s.factory.NewUser(factory.UserID(factory.UUID(1)))

				for _, exercise := range t.expected.res.GetExercises() {
					s.factory.NewExercise(
						factory.ExerciseID(exercise.GetId()),
						factory.ExerciseUserID(user.ID),
						factory.ExerciseTitle(exercise.GetName()),
						factory.ExerciseTags(exercise.GetTags()...),
					)
				}

				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: nil,
				res: &v1.ListExercisesResponse{
					Exercises: []*v1.Exercise{
						{
							Id:     uuid.Must(uuid.NewV4()).String(),
							UserId: factory.UUID(1).String(),
							Name:   "Exercise Name",
							Tags:   []string{gofakeit.Word()},
						},
					},
					Pagination: &v1.PaginationResponse{},
				},
			},
		},
		{
			name: "ok_list_exercises_filtered_by_ids",
			req: &connect.Request[v1.ListExercisesRequest]{
				Msg: &v1.ListExercisesRequest{
					ExerciseIds: []string{factory.UUID(9).String()},
					Pagination: &v1.PaginationRequest{
						PageLimit: 2,
					},
				},
			},
			init: func(t test) context.Context {
				user := s.factory.NewUser(factory.UserID(factory.UUID(2)))

				for _, exercise := range t.expected.res.GetExercises() {
					s.factory.NewExercise(
						factory.ExerciseID(exercise.GetId()),
						factory.ExerciseUserID(user.ID),
						factory.ExerciseTitle(exercise.GetName()),
						factory.ExerciseTags(exercise.GetTags()...),
					)
				}

				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: nil,
				res: &v1.ListExercisesResponse{
					Exercises: []*v1.Exercise{
						{
							Id:     factory.UUID(9).String(),
							UserId: factory.UUID(2).String(),
							Name:   gofakeit.Name(),
							Tags:   []string{gofakeit.Word()},
						},
					},
					Pagination: &v1.PaginationResponse{},
				},
			},
		},
		{
			name: "ok_list_exercises_filtered_by_name_and_id",
			req: &connect.Request[v1.ListExercisesRequest]{
				Msg: &v1.ListExercisesRequest{
					Name:        "Target",
					ExerciseIds: []string{factory.UUID(0).String()},
					Pagination: &v1.PaginationRequest{
						PageLimit: 2,
					},
				},
			},
			init: func(t test) context.Context {
				user := s.factory.NewUser(factory.UserID(factory.UUID(4)))

				for _, exercise := range t.expected.res.GetExercises() {
					s.factory.NewExercise(
						factory.ExerciseID(exercise.GetId()),
						factory.ExerciseUserID(user.ID),
						factory.ExerciseTitle(exercise.GetName()),
						factory.ExerciseTags(exercise.GetTags()...),
					)
				}

				// Non-matching exercises
				s.factory.NewExercise(
					factory.ExerciseID(uuid.Must(uuid.NewV4()).String()), // ID not matching
					factory.ExerciseTitle(t.req.Msg.GetName()),           // Name matching
					factory.ExerciseUserID(user.ID),
				)
				s.factory.NewExercise(
					factory.ExerciseID(uuid.Must(uuid.NewV4()).String()), // ID not matching
					factory.ExerciseTitle(gofakeit.Name()),               // Name not matching
					factory.ExerciseUserID(user.ID),
				)

				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: nil,
				res: &v1.ListExercisesResponse{
					Exercises: []*v1.Exercise{
						{
							Id:     factory.UUID(0).String(),
							UserId: factory.UUID(4).String(),
							Name:   "Target",
							Tags:   []string{"Label"},
						},
					},
					Pagination: &v1.PaginationResponse{},
				},
			},
		},
		{
			name: "ok_no_exercises_found",
			req: &connect.Request[v1.ListExercisesRequest]{
				Msg: &v1.ListExercisesRequest{},
			},
			init: func(_ test) context.Context {
				user := s.factory.NewUser(factory.UserID(factory.UUID(3)))

				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: nil,
				res: &v1.ListExercisesResponse{
					Exercises:  []*v1.Exercise{},
					Pagination: &v1.PaginationResponse{},
				},
			},
		},
	}

	for _, t := range tests {
		s.Run(t.name, func() {
			ctx := t.init(t)

			res, err := s.handler.ListExercises(ctx, t.req)
			if t.expected.err != nil {
				s.Require().Nil(res)
				s.Require().Error(err)
				s.Require().Equal(t.expected.err.Error(), err.Error())
				return
			}

			s.Require().NoError(err)
			s.Require().NotNil(res)

			s.Require().Len(res.Msg.GetExercises(), len(t.expected.res.GetExercises()))
			for i, exercise := range res.Msg.GetExercises() {
				s.Require().Equal(t.expected.res.GetExercises()[i].GetId(), exercise.GetId())
				s.Require().Equal(t.expected.res.GetExercises()[i].GetName(), exercise.GetName())
				s.Require().Equal(t.expected.res.GetExercises()[i].GetTags(), exercise.GetTags())
			}

			s.Require().Equal(t.expected.res.GetPagination().GetNextPageToken(), res.Msg.GetPagination().GetNextPageToken())
		})
	}
}

func (s *exerciseSuite) TestGetPreviousWorkoutSets() {
	type expected struct {
		err error
		res *v1.GetPreviousWorkoutSetsResponse
	}

	type test struct {
		name     string
		req      *connect.Request[v1.GetPreviousWorkoutSetsRequest]
		init     func(t test) context.Context
		expected expected
	}

	tests := []test{
		{
			name: "ok_previous_workout_sets_found",
			req: &connect.Request[v1.GetPreviousWorkoutSetsRequest]{
				Msg: &v1.GetPreviousWorkoutSetsRequest{
					ExerciseIds: []string{factory.UUID(0).String(), factory.UUID(1).String()},
				},
			},
			init: func(t test) context.Context {
				user := s.factory.NewUser()

				for _, exerciseSets := range t.expected.res.GetExerciseSets() {
					exercise := exerciseSets.GetExercise()
					exercise.UserId = user.ID.String()
					s.factory.NewExercise(
						factory.ExerciseID(exercise.GetId()),
						factory.ExerciseUserID(user.ID),
						factory.ExerciseTitle(exercise.GetName()),
						factory.ExerciseTags(exercise.GetTags()...),
					)

					for _, set := range exerciseSets.GetSets() {
						workout := s.factory.NewWorkout(
							factory.WorkoutID(set.GetMetadata().GetWorkoutId()),
						)
						s.factory.NewSet(
							factory.SetID(set.GetId()),
							factory.SetUserID(user.ID),
							factory.SetExerciseID(exercise.GetId()),
							factory.SetWeight(set.GetWeight()),
							factory.SetReps(int(set.GetReps())),
							factory.SetWorkoutID(workout.ID),
							factory.SetCreatedAt(set.GetMetadata().GetCreatedAt().AsTime()),
						)

						// Non-matching set.
						s.factory.NewSet(
							factory.SetUserID(user.ID),
							factory.SetExerciseID(exercise.GetId()),
							factory.SetCreatedAt(s.factory.Now().Add(-time.Hour)),
						)
					}
				}

				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: nil,
				res: &v1.GetPreviousWorkoutSetsResponse{
					ExerciseSets: []*v1.ExerciseSets{
						{
							Exercise: &v1.Exercise{
								Id:     factory.UUID(0).String(),
								UserId: uuid.Must(uuid.NewV4()).String(),
								Name:   gofakeit.Name(),
								Tags:   []string{gofakeit.Word()},
							},
							Sets: []*v1.Set{
								{
									Id:     uuid.Must(uuid.NewV4()).String(),
									Weight: 1,
									Reps:   2,
									Metadata: &v1.MetadataSet{
										WorkoutId: factory.UUID(9).String(),
										CreatedAt: timestamppb.New(s.factory.Now()),
									},
								},
								{
									Id:     uuid.Must(uuid.NewV4()).String(),
									Weight: 2,
									Reps:   3,
									Metadata: &v1.MetadataSet{
										WorkoutId: factory.UUID(9).String(),
										CreatedAt: timestamppb.New(s.factory.Now().Add(time.Second)),
									},
								},
							},
						},
						{
							Exercise: &v1.Exercise{
								Id:     factory.UUID(1).String(),
								UserId: uuid.Must(uuid.NewV4()).String(),
								Name:   gofakeit.Name(),
								Tags:   []string{gofakeit.Word()},
							},
							Sets: []*v1.Set{
								{
									Id:     uuid.Must(uuid.NewV4()).String(),
									Weight: 1,
									Reps:   2,
									Metadata: &v1.MetadataSet{
										WorkoutId: factory.UUID(8).String(),
										CreatedAt: timestamppb.New(s.factory.Now().Add(time.Minute)),
									},
								},
								{
									Id:     uuid.Must(uuid.NewV4()).String(),
									Weight: 2,
									Reps:   3,
									Metadata: &v1.MetadataSet{
										WorkoutId: factory.UUID(8).String(),
										CreatedAt: timestamppb.New(s.factory.Now().Add(time.Hour)),
									},
								},
							},
						},
					},
				},
			},
		},
		{
			name: "ok_no_previous_workout_sets",
			req: &connect.Request[v1.GetPreviousWorkoutSetsRequest]{
				Msg: &v1.GetPreviousWorkoutSetsRequest{
					ExerciseIds: []string{uuid.Must(uuid.NewV4()).String()},
				},
			},
			init: func(_ test) context.Context {
				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, s.factory.NewUser().ID)
			},
			expected: expected{
				err: nil,
				res: &v1.GetPreviousWorkoutSetsResponse{
					ExerciseSets: nil,
				},
			},
		},
	}

	for _, t := range tests {
		s.Run(t.name, func() {
			ctx := t.init(t)

			res, err := s.handler.GetPreviousWorkoutSets(ctx, t.req)
			if t.expected.err != nil {
				s.Require().Nil(res)
				s.Require().Error(err)
				s.Require().Equal(t.expected.err.Error(), err.Error())
				return
			}

			s.Require().NoError(err)
			s.Require().NotNil(res)

			s.Require().Len(res.Msg.GetExerciseSets(), len(t.expected.res.GetExerciseSets()))
			for i, exerciseSets := range res.Msg.GetExerciseSets() {
				s.Require().Equal(t.expected.res.GetExerciseSets()[i].GetExercise().GetId(), exerciseSets.GetExercise().GetId())
				s.Require().Equal(t.expected.res.GetExerciseSets()[i].GetExercise().GetName(), exerciseSets.GetExercise().GetName())
				s.Require().Equal(t.expected.res.GetExerciseSets()[i].GetExercise().GetTags(), exerciseSets.GetExercise().GetTags())
				s.Require().Equal(t.expected.res.GetExerciseSets()[i].GetExercise().GetUserId(), exerciseSets.GetExercise().GetUserId())
				for j, set := range exerciseSets.GetSets() {
					s.Require().Equal(t.expected.res.GetExerciseSets()[i].GetSets()[j].GetId(), set.GetId())
					s.Require().Equal(t.expected.res.GetExerciseSets()[i].GetSets()[j].GetReps(), set.GetReps())
					s.Require().InEpsilon(t.expected.res.GetExerciseSets()[i].GetSets()[j].GetWeight(), set.GetWeight(), 0)
					s.Require().Equal(t.expected.res.GetExerciseSets()[i].GetSets()[j].GetMetadata().GetWorkoutId(), set.GetMetadata().GetWorkoutId())
					s.Require().Equal(t.expected.res.GetExerciseSets()[i].GetSets()[j].GetMetadata().GetCreatedAt().GetSeconds(), set.GetMetadata().GetCreatedAt().GetSeconds())
				}
			}
		})
	}
}

// A set another athlete logged against the caller's exercise is the most recent
// one there is, so a lookup that asked only for the exercise would prefill the
// next session with a stranger's numbers.
func (s *exerciseSuite) TestGetPreviousWorkoutSetsIgnoresOtherAthletes() {
	user := s.factory.NewUser()
	exercise := s.factory.NewExercise(factory.ExerciseUserID(user.ID))
	workout := s.factory.NewWorkout(factory.WorkoutUserID(user.ID))

	own := s.factory.NewSet(
		factory.SetUserID(user.ID),
		factory.SetExerciseID(exercise.ID),
		factory.SetWorkoutID(workout.ID),
		factory.SetCreatedAt(s.factory.Now()),
	)
	s.factory.NewSet(
		factory.SetExerciseID(exercise.ID),
		factory.SetCreatedAt(s.factory.Now().Add(time.Hour)),
	)

	ctx := xcontext.WithUserID(xcontext.WithLogger(context.Background(), zap.NewExample()), user.ID)
	res, err := s.handler.GetPreviousWorkoutSets(ctx, &connect.Request[v1.GetPreviousWorkoutSetsRequest]{
		Msg: &v1.GetPreviousWorkoutSetsRequest{
			ExerciseIds: []string{exercise.ID.String()},
		},
	})
	s.Require().NoError(err)
	s.Require().Len(res.Msg.GetExerciseSets(), 1)
	s.Require().Len(res.Msg.GetExerciseSets()[0].GetSets(), 1)
	s.Require().Equal(own.ID.String(), res.Msg.GetExerciseSets()[0].GetSets()[0].GetId())
}

func (s *exerciseSuite) TestGetPersonalBests() {
	type expected struct {
		err error
		res *v1.GetPersonalBestsResponse
	}

	type test struct {
		name     string
		req      *connect.Request[v1.GetPersonalBestsRequest]
		init     func(t test)
		expected expected
	}

	tests := []test{
		{
			name: "ok_personal_bests_found",
			req: &connect.Request[v1.GetPersonalBestsRequest]{
				Msg: &v1.GetPersonalBestsRequest{
					UserId: factory.UUID(0).String(),
				},
			},
			init: func(t test) {
				user := s.factory.NewUser(
					factory.UserID(t.req.Msg.GetUserId()),
				)

				for _, pb := range t.expected.res.GetPersonalBests() {
					exercise := s.factory.NewExercise(
						factory.ExerciseID(pb.GetExercise().GetId()),
						factory.ExerciseUserID(user.ID),
						factory.ExerciseTitle(pb.GetExercise().GetName()),
					)
					workout := s.factory.NewWorkout(
						factory.WorkoutID(pb.GetSet().GetMetadata().GetWorkoutId()),
						factory.WorkoutUserID(user.ID),
					)
					s.factory.NewSet(
						factory.SetID(pb.GetSet().GetId()),
						factory.SetUserID(user.ID),
						factory.SetWorkoutID(workout.ID),
						factory.SetExerciseID(exercise.ID),
						factory.SetWeight(pb.GetSet().GetWeight()),
						factory.SetReps(int(pb.GetSet().GetReps())),
						factory.SetCreatedAt(pb.GetSet().GetMetadata().GetCreatedAt().AsTime()),
					)

					// Non-matching set.
					workout = s.factory.NewWorkout(
						factory.WorkoutUserID(user.ID),
					)
					s.factory.NewSet(
						factory.SetUserID(user.ID),
						factory.SetWorkoutID(workout.ID),
						factory.SetExerciseID(exercise.ID),
						factory.SetWeight(0),
						factory.SetReps(0),
					)
				}
			},
			expected: expected{
				err: nil,
				res: &v1.GetPersonalBestsResponse{
					PersonalBests: []*v1.ExerciseSet{
						{
							Exercise: &v1.Exercise{
								Id:     uuid.Must(uuid.NewV4()).String(),
								UserId: factory.UUID(0).String(),
								Name:   gofakeit.Name(),
							},
							Set: &v1.Set{
								Id:     uuid.Must(uuid.NewV4()).String(),
								Weight: 1,
								Reps:   2,
								Metadata: &v1.MetadataSet{
									WorkoutId: uuid.Must(uuid.NewV4()).String(),
									CreatedAt: timestamppb.New(s.factory.Now()),
								},
							},
						},
						{
							Exercise: &v1.Exercise{
								Id:     uuid.Must(uuid.NewV4()).String(),
								UserId: factory.UUID(0).String(),
								Name:   gofakeit.Name(),
							},
							Set: &v1.Set{
								Id:     uuid.Must(uuid.NewV4()).String(),
								Weight: 3,
								Reps:   4,
								Metadata: &v1.MetadataSet{
									WorkoutId: uuid.Must(uuid.NewV4()).String(),
									CreatedAt: timestamppb.New(s.factory.Now().Add(-time.Second)),
								},
							},
						},
					},
				},
			},
		},
		{
			name: "ok_no_personal_bests_found",
			req: &connect.Request[v1.GetPersonalBestsRequest]{
				Msg: &v1.GetPersonalBestsRequest{
					UserId: uuid.Must(uuid.NewV4()).String(),
				},
			},
			init: func(_ test) {},
			expected: expected{
				err: nil,
				res: &v1.GetPersonalBestsResponse{
					PersonalBests: nil,
				},
			},
		},
	}

	for _, t := range tests {
		s.Run(t.name, func() {
			t.init(t)

			ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
			res, err := s.handler.GetPersonalBests(ctx, t.req)
			if t.expected.err != nil {
				s.Require().Nil(res)
				s.Require().Error(err)
				s.Require().Equal(t.expected.err.Error(), err.Error())
				return
			}

			s.Require().NoError(err)
			s.Require().NotNil(res)

			s.Require().Len(res.Msg.GetPersonalBests(), len(t.expected.res.GetPersonalBests()))
			for i, pb := range res.Msg.GetPersonalBests() {
				s.Require().Equal(t.expected.res.GetPersonalBests()[i].GetExercise().GetId(), pb.GetExercise().GetId())
				s.Require().Equal(t.expected.res.GetPersonalBests()[i].GetSet().GetReps(), pb.GetSet().GetReps())
				s.Require().InEpsilon(t.expected.res.GetPersonalBests()[i].GetSet().GetWeight(), pb.GetSet().GetWeight(), 0)
				s.Require().Equal(t.expected.res.GetPersonalBests()[i].GetSet().GetMetadata().GetWorkoutId(), pb.GetSet().GetMetadata().GetWorkoutId())
				s.Require().Equal(t.expected.res.GetPersonalBests()[i].GetSet().GetMetadata().GetCreatedAt().GetSeconds(), pb.GetSet().GetMetadata().GetCreatedAt().GetSeconds())
			}
		})
	}
}

func (s *exerciseSuite) TestListSets() {
	type expected struct {
		err error
		res *v1.ListSetsResponse
	}

	type test struct {
		name     string
		req      *connect.Request[v1.ListSetsRequest]
		init     func(t test) context.Context
		expected expected
	}

	tests := []test{
		{
			name: "ok_list_sets_with_pagination",
			req: &connect.Request[v1.ListSetsRequest]{
				Msg: &v1.ListSetsRequest{
					Pagination: &v1.PaginationRequest{
						PageLimit: 2,
					},
				},
			},
			init: func(t test) context.Context {
				_, err := models.Sets.Delete().Exec(context.Background(), bob.NewDB(s.container.DB))
				s.Require().NoError(err)

				user := s.factory.NewUser()

				sets := make(models.SetSlice, 0, len(t.expected.res.GetSets()))
				for _, set := range t.expected.res.GetSets() {
					workout := s.factory.NewWorkout(
						factory.WorkoutID(set.GetMetadata().GetWorkoutId()),
						factory.WorkoutUserID(user.ID),
					)
					sets = append(sets, s.factory.NewSet(
						factory.SetID(set.GetId()),
						factory.SetUserID(user.ID),
						factory.SetWorkoutID(workout.ID),
						factory.SetWeight(set.GetWeight()),
						factory.SetReps(int(set.GetReps())),
						factory.SetCreatedAt(set.GetMetadata().GetCreatedAt().AsTime()),
					))
				}

				sort.Slice(sets, func(i, j int) bool {
					return sets[i].CreatedAt.Before(sets[j].CreatedAt)
				})

				// The cursor names the page's last row: the older of the two sets.
				token := repo.PageTokenCreatedAt(sets[0].CreatedAt)
				token.ID = sets[0].ID
				nextPageToken, err := json.Marshal(token)
				s.Require().NoError(err)
				t.expected.res.Pagination.NextPageToken = nextPageToken

				// Additional set to create pagination token.
				s.factory.NewSet(
					factory.SetUserID(user.ID),
					factory.SetCreatedAt(s.factory.Now().Add(-time.Hour)),
				)

				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, user.ID)
			},
			expected: expected{
				err: nil,
				res: &v1.ListSetsResponse{
					Sets: []*v1.Set{
						{
							Id:     uuid.Must(uuid.NewV4()).String(),
							Weight: 1,
							Reps:   2,
							Metadata: &v1.MetadataSet{
								WorkoutId: uuid.Must(uuid.NewV4()).String(),
								CreatedAt: timestamppb.New(s.factory.Now()),
							},
						},
						{
							Id:     uuid.Must(uuid.NewV4()).String(),
							Weight: 3,
							Reps:   4,
							Metadata: &v1.MetadataSet{
								WorkoutId: uuid.Must(uuid.NewV4()).String(),
								CreatedAt: timestamppb.New(s.factory.Now().Add(-time.Second)),
							},
						},
					},
					Pagination: &v1.PaginationResponse{},
				},
			},
		},
		{
			name: "ok_list_sets_filtered_by_user_ids_and_exercise_ids",
			req: &connect.Request[v1.ListSetsRequest]{
				Msg: &v1.ListSetsRequest{
					UserIds:     []string{factory.UUID(0).String()},
					ExerciseIds: []string{factory.UUID(1).String()},
					Pagination: &v1.PaginationRequest{
						PageLimit: 2,
					},
				},
			},
			init: func(t test) context.Context {
				user := s.factory.NewUser(
					factory.UserID(factory.UUID(0)),
				)

				for _, set := range t.expected.res.GetSets() {
					exercise := s.factory.NewExercise(
						factory.ExerciseID(factory.UUID(1)),
						factory.ExerciseUserID(user.ID),
					)
					workout := s.factory.NewWorkout(
						factory.WorkoutID(set.GetMetadata().GetWorkoutId()),
						factory.WorkoutUserID(user.ID),
					)
					s.factory.NewSet(
						factory.SetID(set.GetId()),
						factory.SetUserID(user.ID),
						factory.SetWorkoutID(workout.ID),
						factory.SetExerciseID(exercise.ID),
						factory.SetWeight(set.GetWeight()),
						factory.SetReps(int(set.GetReps())),
						factory.SetCreatedAt(set.GetMetadata().GetCreatedAt().AsTime()),
					)
				}

				// Non-matching set.
				s.factory.NewSet()

				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, s.factory.NewUser().ID)
			},
			expected: expected{
				err: nil,
				res: &v1.ListSetsResponse{
					Sets: []*v1.Set{
						{
							Id:     uuid.Must(uuid.NewV4()).String(),
							Weight: 1,
							Reps:   2,
							Metadata: &v1.MetadataSet{
								WorkoutId: factory.UUID(9).String(),
								CreatedAt: timestamppb.New(s.factory.Now()),
							},
						},
					},
					Pagination: &v1.PaginationResponse{
						NextPageToken: nil,
					},
				},
			},
		},
		{
			name: "ok_no_sets_found",
			req: &connect.Request[v1.ListSetsRequest]{
				Msg: &v1.ListSetsRequest{
					UserIds: []string{uuid.Must(uuid.NewV4()).String()},
					Pagination: &v1.PaginationRequest{
						PageLimit: 2,
					},
				},
			},
			init: func(_ test) context.Context {
				ctx := xcontext.WithLogger(context.Background(), zap.NewExample())
				return xcontext.WithUserID(ctx, s.factory.NewUser().ID)
			},
			expected: expected{
				err: nil,
				res: &v1.ListSetsResponse{
					Sets: []*v1.Set{},
					Pagination: &v1.PaginationResponse{
						NextPageToken: nil,
					},
				},
			},
		},
	}

	for _, t := range tests {
		s.Run(t.name, func() {
			ctx := t.init(t)

			res, err := s.handler.ListSets(ctx, t.req)
			if t.expected.err != nil {
				s.Require().Nil(res)
				s.Require().Error(err)
				s.Require().Equal(t.expected.err.Error(), err.Error())
				return
			}

			s.Require().NoError(err)
			s.Require().NotNil(res)

			s.Require().Len(res.Msg.GetSets(), len(t.expected.res.GetSets()))
			for i, set := range res.Msg.GetSets() {
				s.Require().Equal(t.expected.res.GetSets()[i].GetId(), set.GetId())
				s.Require().Equal(t.expected.res.GetSets()[i].GetReps(), set.GetReps())
				s.Require().InEpsilon(t.expected.res.GetSets()[i].GetWeight(), set.GetWeight(), 0)
				s.Require().Equal(t.expected.res.GetSets()[i].GetMetadata().GetWorkoutId(), set.GetMetadata().GetWorkoutId())
				s.Require().Equal(t.expected.res.GetSets()[i].GetMetadata().GetCreatedAt().GetSeconds(), set.GetMetadata().GetCreatedAt().GetSeconds())
			}

			s.Require().Equal(t.expected.res.GetPagination().GetNextPageToken(), res.Msg.GetPagination().GetNextPageToken())
		})
	}
}

// The exercise screen asks for one exercise and names nobody, which is the
// caller asking for their own history rather than for everybody's.
func (s *exerciseSuite) TestListSetsDefaultsToTheCaller() {
	user := s.factory.NewUser()
	exercise := s.factory.NewExercise(factory.ExerciseUserID(user.ID))

	own := s.factory.NewSet(
		factory.SetUserID(user.ID),
		factory.SetExerciseID(exercise.ID),
		factory.SetWorkoutID(s.factory.NewWorkout(factory.WorkoutUserID(user.ID)).ID),
		factory.SetCreatedAt(s.factory.Now()),
	)
	s.factory.NewSet(
		factory.SetExerciseID(exercise.ID),
		factory.SetCreatedAt(s.factory.Now().Add(time.Hour)),
	)

	ctx := xcontext.WithUserID(xcontext.WithLogger(context.Background(), zap.NewExample()), user.ID)
	res, err := s.handler.ListSets(ctx, &connect.Request[v1.ListSetsRequest]{
		Msg: &v1.ListSetsRequest{
			ExerciseIds: []string{exercise.ID.String()},
			Pagination:  &v1.PaginationRequest{PageLimit: 10},
		},
	})
	s.Require().NoError(err)
	s.Require().Len(res.Msg.GetSets(), 1)
	s.Require().Equal(own.ID.String(), res.Msg.GetSets()[0].GetId())
}

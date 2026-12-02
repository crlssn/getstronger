// Internal: reaches newValidator, which only the fx module constructs, and
// errRequestMessageNotProtoMessage.

package interceptors

import (
	"context"
	"math"
	"strings"
	"testing"

	"buf.build/go/protovalidate"
	"connectrpc.com/connect"
	"github.com/gofrs/uuid/v5"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"google.golang.org/protobuf/types/known/timestamppb"

	apiv1 "github.com/crlssn/getstronger/server/gen/proto/api/v1"
)

func TestValidatorAllowsQuickWorkoutWithoutRoutine(t *testing.T) {
	validator, err := protovalidate.New()
	require.NoError(t, err)

	called := false
	next := func(_ context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
		called = true
		return connect.NewResponse(&apiv1.CreateWorkoutResponse{}), nil
	}
	interceptor := newValidator(zap.NewNop(), validator)

	_, err = interceptor.WrapUnary(next)(context.Background(), connect.NewRequest(&apiv1.CreateWorkoutRequest{
		WorkoutName: "Quick Workout",
		ExerciseSets: []*apiv1.ExerciseSets{{
			Exercise: &apiv1.Exercise{Id: uuid.Must(uuid.NewV4()).String()},
			Sets:     []*apiv1.Set{{Reps: 10}},
		}},
		StartedAt:  timestamppb.Now(),
		FinishedAt: timestamppb.Now(),
	}))

	require.NoError(t, err)
	require.True(t, called)
}

func TestValidatorRejectsAnInvalidRequest(t *testing.T) {
	validator, err := protovalidate.New()
	require.NoError(t, err)

	reached := false
	next := func(_ context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
		reached = true
		return connect.NewResponse(&apiv1.CreateWorkoutResponse{}), nil
	}
	interceptor := newValidator(zap.NewNop(), validator)

	// An empty request fails the field constraints the schema carries.
	_, err = interceptor.WrapUnary(next)(context.Background(),
		connect.NewRequest(&apiv1.CreateWorkoutRequest{}))
	require.Equal(t, connect.CodeInvalidArgument, connect.CodeOf(err))
	require.False(t, reached)
}

// Neither streaming wrapper validates: the API is unary, so both hand the call
// straight on. The test pins that they do rather than swallowing it.
func TestValidatorPassesStreamingThrough(t *testing.T) {
	validator, err := protovalidate.New()
	require.NoError(t, err)
	interceptor := newValidator(zap.NewNop(), validator)

	clientCalled := false
	client := interceptor.WrapStreamingClient(func(_ context.Context, _ connect.Spec) connect.StreamingClientConn {
		clientCalled = true
		return nil
	})
	require.Nil(t, client(context.Background(), connect.Spec{}))
	require.True(t, clientCalled)

	handlerCalled := false
	handler := interceptor.WrapStreamingHandler(func(_ context.Context, _ connect.StreamingHandlerConn) error {
		handlerCalled = true
		return nil
	})
	require.NoError(t, handler(context.Background(), nil))
	require.True(t, handlerCalled)
}

// Connect only ever hands the interceptor proto messages, so anything else is a
// wiring fault: it is refused rather than passed on unvalidated.
func TestValidatorRefusesANonProtoRequest(t *testing.T) {
	t.Parallel()
	validator, err := protovalidate.New()
	require.NoError(t, err)

	reached := false
	next := func(_ context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
		reached = true
		return connect.NewResponse(&apiv1.CreateWorkoutResponse{}), nil
	}
	interceptor := newValidator(zap.NewNop(), validator)

	type notAMessage struct{}
	_, err = interceptor.WrapUnary(next)(context.Background(), connect.NewRequest(&notAMessage{}))
	require.Equal(t, connect.CodeInvalidArgument, connect.CodeOf(err))
	require.ErrorIs(t, err, errRequestMessageNotProtoMessage)
	require.False(t, reached)
}

// bcrypt refuses a password longer than 72 bytes, so the schema bounds one
// before a handler can hand it over and answer with an internal error.
func TestValidatorRejectsAPasswordBcryptCannotHash(t *testing.T) {
	t.Parallel()
	validator, err := protovalidate.New()
	require.NoError(t, err)

	// 72 accented characters are 144 bytes: the bound counts bytes, as bcrypt
	// does, so a character count would let this one through.
	tooLong := strings.Repeat("é", 72)
	require.Len(t, []byte(tooLong), 144)

	for name, req := range map[string]connect.AnyRequest{
		"signup": connect.NewRequest(&apiv1.SignupRequest{
			Email:    "athlete@example.com",
			Password: tooLong,
			Name:     "Athlete",
			Username: "athlete",
		}),
		"update password": connect.NewRequest(&apiv1.UpdatePasswordRequest{
			Token:    uuid.Must(uuid.NewV4()).String(),
			Password: tooLong,
		}),
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			reached := false
			next := func(_ context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
				reached = true
				return connect.NewResponse(&apiv1.SignupResponse{}), nil
			}
			interceptor := newValidator(zap.NewNop(), validator)

			_, err := interceptor.WrapUnary(next)(context.Background(), req)
			require.Equal(t, connect.CodeInvalidArgument, connect.CodeOf(err))
			require.False(t, reached)
		})
	}
}

// The longest password bcrypt does hash still reaches the handler.
func TestValidatorAllowsAPasswordOfSeventyTwoBytes(t *testing.T) {
	t.Parallel()
	validator, err := protovalidate.New()
	require.NoError(t, err)

	called := false
	next := func(_ context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
		called = true
		return connect.NewResponse(&apiv1.SignupResponse{}), nil
	}
	interceptor := newValidator(zap.NewNop(), validator)

	_, err = interceptor.WrapUnary(next)(context.Background(), connect.NewRequest(&apiv1.SignupRequest{
		Email:    "athlete@example.com",
		Password: strings.Repeat("a", 72),
		Name:     "Athlete",
		Username: "athlete",
	}))

	require.NoError(t, err)
	require.True(t, called)
}

// Every field naming a row is a UUID, and the repository turns a malformed one
// into the nil UUID rather than failing, so the schema has to refuse it here:
// otherwise a filter quietly matches nothing and a write quietly drops a row.
func TestValidatorRejectsAMalformedID(t *testing.T) {
	t.Parallel()
	validator, err := protovalidate.New()
	require.NoError(t, err)

	page := &apiv1.PaginationRequest{PageLimit: 10}
	for name, req := range map[string]connect.AnyRequest{
		"list sets by user": connect.NewRequest(&apiv1.ListSetsRequest{
			UserIds:    []string{"not-a-uuid"},
			Pagination: page,
		}),
		"list sets by exercise": connect.NewRequest(&apiv1.ListSetsRequest{
			ExerciseIds: []string{"not-a-uuid"},
			Pagination:  page,
		}),
		"create routine": connect.NewRequest(&apiv1.CreateRoutineRequest{
			Name:        "Push",
			ExerciseIds: []string{uuid.Must(uuid.NewV4()).String(), "not-a-uuid"},
		}),
		"update exercise order": connect.NewRequest(&apiv1.UpdateExerciseOrderRequest{
			RoutineId:   uuid.Must(uuid.NewV4()).String(),
			ExerciseIds: []string{"not-a-uuid"},
		}),
		"workout routine": connect.NewRequest(&apiv1.CreateWorkoutRequest{
			RoutineId: "not-a-uuid",
			ExerciseSets: []*apiv1.ExerciseSets{{
				Exercise: &apiv1.Exercise{Id: uuid.Must(uuid.NewV4()).String()},
				Sets:     []*apiv1.Set{{Reps: 10}},
			}},
			StartedAt:  timestamppb.Now(),
			FinishedAt: timestamppb.Now(),
		}),
		"workout plan": connect.NewRequest(&apiv1.CreateWorkoutRequest{
			PlanId: "not-a-uuid",
			ExerciseSets: []*apiv1.ExerciseSets{{
				Exercise: &apiv1.Exercise{Id: uuid.Must(uuid.NewV4()).String()},
				Sets:     []*apiv1.Set{{Reps: 10}},
			}},
			StartedAt:  timestamppb.Now(),
			FinishedAt: timestamppb.Now(),
		}),
		"dashboard preference": connect.NewRequest(&apiv1.GetDashboardRequest{
			PreferredRoutineId: "not-a-uuid",
		}),
		"verify email token": connect.NewRequest(&apiv1.VerifyEmailRequest{
			Token: "not-a-uuid",
		}),
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			reached := false
			next := func(_ context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
				reached = true
				return connect.NewResponse(&apiv1.ListSetsResponse{}), nil
			}
			interceptor := newValidator(zap.NewNop(), validator)

			_, err := interceptor.WrapUnary(next)(context.Background(), req)
			require.Equal(t, connect.CodeInvalidArgument, connect.CodeOf(err))
			require.False(t, reached)
		})
	}
}

// The three ids that are optional say "none" with the empty string, so the UUID
// rule has to skip an unset one rather than demand it.
func TestValidatorAllowsAnOmittedOptionalID(t *testing.T) {
	t.Parallel()
	validator, err := protovalidate.New()
	require.NoError(t, err)

	for name, req := range map[string]connect.AnyRequest{
		"quick workout": connect.NewRequest(&apiv1.CreateWorkoutRequest{
			RoutineId: "",
			PlanId:    "",
			ExerciseSets: []*apiv1.ExerciseSets{{
				Exercise: &apiv1.Exercise{Id: uuid.Must(uuid.NewV4()).String()},
				Sets:     []*apiv1.Set{{Reps: 10}},
			}},
			StartedAt:  timestamppb.Now(),
			FinishedAt: timestamppb.Now(),
		}),
		"dashboard without a preference": connect.NewRequest(&apiv1.GetDashboardRequest{}),
		"sets of one athlete, every exercise": connect.NewRequest(&apiv1.ListSetsRequest{
			UserIds:    []string{uuid.Must(uuid.NewV4()).String()},
			Pagination: &apiv1.PaginationRequest{PageLimit: 10},
		}),
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			called := false
			next := func(_ context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
				called = true
				return connect.NewResponse(&apiv1.ListSetsResponse{}), nil
			}
			interceptor := newValidator(zap.NewNop(), validator)

			_, err := interceptor.WrapUnary(next)(context.Background(), req)
			require.NoError(t, err)
			require.True(t, called)
		})
	}
}

// Every id list becomes an IN clause: one bind parameter per id, and Postgres
// refuses the query above 65,535 of them, so the schema bounds each list the
// way the page limit above it is bounded rather than answering a malformed
// request with an internal error.
func TestValidatorRejectsAnUnboundedIDList(t *testing.T) {
	t.Parallel()
	validator, err := protovalidate.New()
	require.NoError(t, err)

	for name, req := range idListRequests(101) {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			reached := false
			next := func(_ context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
				reached = true
				return connect.NewResponse(&apiv1.ListWorkoutsResponse{}), nil
			}
			interceptor := newValidator(zap.NewNop(), validator)

			_, err := interceptor.WrapUnary(next)(context.Background(), req)
			require.Equal(t, connect.CodeInvalidArgument, connect.CodeOf(err))
			require.False(t, reached)
		})
	}
}

// A list of exactly the ceiling still reaches the handler.
func TestValidatorAllowsAFullIDList(t *testing.T) {
	t.Parallel()
	validator, err := protovalidate.New()
	require.NoError(t, err)

	for name, req := range idListRequests(100) {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			called := false
			next := func(_ context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
				called = true
				return connect.NewResponse(&apiv1.ListWorkoutsResponse{}), nil
			}
			interceptor := newValidator(zap.NewNop(), validator)

			_, err := interceptor.WrapUnary(next)(context.Background(), req)
			require.NoError(t, err)
			require.True(t, called)
		})
	}
}

// One request per bounded id list, each carrying n distinct ids.
func idListRequests(n int) map[string]connect.AnyRequest {
	ids := make([]string, n)
	for i := range ids {
		ids[i] = uuid.Must(uuid.NewV4()).String()
	}

	page := &apiv1.PaginationRequest{PageLimit: 10}
	return map[string]connect.AnyRequest{
		"list sets by user": connect.NewRequest(&apiv1.ListSetsRequest{
			UserIds:    ids,
			Pagination: page,
		}),
		"list sets by exercise": connect.NewRequest(&apiv1.ListSetsRequest{
			ExerciseIds: ids,
			Pagination:  page,
		}),
		"list workouts": connect.NewRequest(&apiv1.ListWorkoutsRequest{
			UserIds:    ids,
			Pagination: page,
		}),
		"list exercises": connect.NewRequest(&apiv1.ListExercisesRequest{
			ExerciseIds: ids,
			Pagination:  page,
		}),
		"previous workout sets": connect.NewRequest(&apiv1.GetPreviousWorkoutSetsRequest{
			ExerciseIds: ids,
		}),
		"create routine": connect.NewRequest(&apiv1.CreateRoutineRequest{
			Name:        "Push",
			ExerciseIds: ids,
		}),
		"update exercise order": connect.NewRequest(&apiv1.UpdateExerciseOrderRequest{
			RoutineId:   uuid.Must(uuid.NewV4()).String(),
			ExerciseIds: ids,
		}),
		"create plan": connect.NewRequest(&apiv1.CreatePlanRequest{
			Name:       "Base",
			RoutineIds: ids,
		}),
		"update plan": connect.NewRequest(&apiv1.UpdatePlanRequest{
			Id:         uuid.Must(uuid.NewV4()).String(),
			Name:       "Base",
			RoutineIds: ids,
		}),
	}
}

// The ceilings the schema puts on free text. Restated here so a test fills a
// field to exactly what it allows, and to one character past it.
const (
	maxNameLen    = 100
	maxCommentLen = 1000
	maxNoteLen    = 2000
	// The width of auth.email, which has been VARCHAR(128) since the base
	// schema.
	maxEmailLen = 128
)

// Free text is stored as typed and read back to everyone who sees the row, so
// the schema bounds it rather than letting one oversized value into a column
// that has no width of its own.
func TestValidatorRejectsUnboundedFreeText(t *testing.T) {
	t.Parallel()
	validator, err := protovalidate.New()
	require.NoError(t, err)

	for name, req := range freeTextRequests(1) {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			reached := false
			next := func(_ context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
				reached = true
				return connect.NewResponse(&apiv1.CreateWorkoutResponse{}), nil
			}
			interceptor := newValidator(zap.NewNop(), validator)

			_, err := interceptor.WrapUnary(next)(context.Background(), req)
			require.Equal(t, connect.CodeInvalidArgument, connect.CodeOf(err))
			require.False(t, reached)
		})
	}
}

// Text of exactly the ceiling still reaches the handler.
func TestValidatorAllowsFreeTextAtItsCeiling(t *testing.T) {
	t.Parallel()
	validator, err := protovalidate.New()
	require.NoError(t, err)

	for name, req := range freeTextRequests(0) {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			called := false
			next := func(_ context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
				called = true
				return connect.NewResponse(&apiv1.CreateWorkoutResponse{}), nil
			}
			interceptor := newValidator(zap.NewNop(), validator)

			_, err := interceptor.WrapUnary(next)(context.Background(), req)
			require.NoError(t, err)
			require.True(t, called)
		})
	}
}

// One request per bounded free-text field, each filled to its ceiling plus
// delta and otherwise valid, so only the field under test decides the outcome.
func freeTextRequests(delta int) map[string]connect.AnyRequest {
	name := strings.Repeat("a", maxNameLen+delta)
	comment := strings.Repeat("a", maxCommentLen+delta)
	note := strings.Repeat("a", maxNoteLen+delta)

	page := &apiv1.PaginationRequest{PageLimit: 10}
	exerciseSets := []*apiv1.ExerciseSets{{
		Exercise: &apiv1.Exercise{Id: uuid.Must(uuid.NewV4()).String()},
		Sets:     []*apiv1.Set{{Reps: 10}},
	}}
	workout := func(mutate func(*apiv1.Workout)) connect.AnyRequest {
		w := &apiv1.Workout{
			Id:   uuid.Must(uuid.NewV4()).String(),
			Name: "Push",
			User: &apiv1.User{
				Id:   uuid.Must(uuid.NewV4()).String(),
				Name: "Athlete",
			},
			ExerciseSets: exerciseSets,
			FinishedAt:   timestamppb.Now(),
		}
		mutate(w)
		return connect.NewRequest(&apiv1.UpdateWorkoutRequest{Workout: w})
	}

	return map[string]connect.AnyRequest{
		"signup name": connect.NewRequest(&apiv1.SignupRequest{
			Email:    "athlete@example.com",
			Password: "secret1",
			Name:     name,
			Username: "athlete",
		}),
		"update user name": connect.NewRequest(&apiv1.UpdateUserNameRequest{
			Name: name,
		}),
		"search users": connect.NewRequest(&apiv1.SearchUsersRequest{
			Query:      name,
			Pagination: page,
		}),
		"create exercise": connect.NewRequest(&apiv1.CreateExerciseRequest{
			Name: name,
		}),
		"update exercise": connect.NewRequest(&apiv1.UpdateExerciseRequest{
			Exercise: &apiv1.Exercise{
				Id:   uuid.Must(uuid.NewV4()).String(),
				Name: name,
			},
		}),
		"list exercises by name": connect.NewRequest(&apiv1.ListExercisesRequest{
			Name:       name,
			Pagination: page,
		}),
		"create routine": connect.NewRequest(&apiv1.CreateRoutineRequest{
			Name:        name,
			ExerciseIds: []string{uuid.Must(uuid.NewV4()).String()},
		}),
		"update routine": connect.NewRequest(&apiv1.UpdateRoutineRequest{
			Routine: &apiv1.Routine{
				Id:        uuid.Must(uuid.NewV4()).String(),
				Name:      name,
				Exercises: []*apiv1.Exercise{{Id: uuid.Must(uuid.NewV4()).String()}},
			},
		}),
		"list routines by name": connect.NewRequest(&apiv1.ListRoutinesRequest{
			Name:       name,
			Pagination: page,
		}),
		"create plan": connect.NewRequest(&apiv1.CreatePlanRequest{
			Name:       name,
			RoutineIds: []string{uuid.Must(uuid.NewV4()).String()},
		}),
		"update plan": connect.NewRequest(&apiv1.UpdatePlanRequest{
			Id:         uuid.Must(uuid.NewV4()).String(),
			Name:       name,
			RoutineIds: []string{uuid.Must(uuid.NewV4()).String()},
		}),
		"create workout name": connect.NewRequest(&apiv1.CreateWorkoutRequest{
			WorkoutName:  name,
			ExerciseSets: exerciseSets,
			StartedAt:    timestamppb.Now(),
			FinishedAt:   timestamppb.Now(),
		}),
		"create workout note": connect.NewRequest(&apiv1.CreateWorkoutRequest{
			WorkoutName:  "Push",
			Note:         note,
			ExerciseSets: exerciseSets,
			StartedAt:    timestamppb.Now(),
			FinishedAt:   timestamppb.Now(),
		}),
		"update workout name": workout(func(w *apiv1.Workout) { w.Name = name }),
		"update workout note": workout(func(w *apiv1.Workout) { w.Note = note }),
		"post comment": connect.NewRequest(&apiv1.PostCommentRequest{
			WorkoutId: uuid.Must(uuid.NewV4()).String(),
			Comment:   comment,
		}),
		"update workout comment": workout(func(w *apiv1.Workout) {
			w.Comments = []*apiv1.WorkoutComment{{
				Id:        uuid.Must(uuid.NewV4()).String(),
				User:      w.GetUser(),
				Comment:   comment,
				CreatedAt: timestamppb.Now(),
			}}
		}),
	}
}

// An address wider than the column it is stored in reached the insert, which
// answered with an internal error naming nothing the athlete could change. The
// schema refuses it instead, as a field the signup form can highlight.
func TestValidatorRejectsAnEmailLongerThanItsColumn(t *testing.T) {
	t.Parallel()
	validator, err := protovalidate.New()
	require.NoError(t, err)

	for name, req := range emailRequests(1) {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			reached := false
			next := func(_ context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
				reached = true
				return connect.NewResponse(&apiv1.SignupResponse{}), nil
			}
			interceptor := newValidator(zap.NewNop(), validator)

			_, err := interceptor.WrapUnary(next)(context.Background(), req)
			require.Equal(t, connect.CodeInvalidArgument, connect.CodeOf(err))
			require.False(t, reached)
		})
	}
}

// An address of exactly the column width still reaches the handler.
func TestValidatorAllowsAnEmailAtItsColumnWidth(t *testing.T) {
	t.Parallel()
	validator, err := protovalidate.New()
	require.NoError(t, err)

	for name, req := range emailRequests(0) {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			called := false
			next := func(_ context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
				called = true
				return connect.NewResponse(&apiv1.SignupResponse{}), nil
			}
			interceptor := newValidator(zap.NewNop(), validator)

			_, err := interceptor.WrapUnary(next)(context.Background(), req)
			require.NoError(t, err)
			require.True(t, called)
		})
	}
}

// One request per field taking an email address, each carrying an address of
// the ceiling plus delta. Its local part and every domain label stay inside
// their own RFC limits, so the total length is the only thing under test.
func emailRequests(delta int) map[string]connect.AnyRequest {
	domain := "@" + strings.Repeat("a", 63) + ".com"
	address := strings.Repeat("b", maxEmailLen+delta-len(domain)) + domain

	return map[string]connect.AnyRequest{
		"signup": connect.NewRequest(&apiv1.SignupRequest{
			Email:    address,
			Password: "secret1",
			Name:     "Athlete",
			Username: "athlete",
		}),
		"login": connect.NewRequest(&apiv1.LoginRequest{
			Email:    address,
			Password: "secret1",
		}),
		"resend verification": connect.NewRequest(&apiv1.ResendVerificationEmailRequest{
			Email: address,
		}),
		"reset password": connect.NewRequest(&apiv1.ResetPasswordRequest{
			Email: address,
		}),
	}
}

// The idempotency key is optional, but one that is sent has to be a UUID.
func TestValidatorRejectsAMalformedIdempotencyKey(t *testing.T) {
	t.Parallel()
	validator, err := protovalidate.New()
	require.NoError(t, err)

	reached := false
	next := func(_ context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
		reached = true
		return connect.NewResponse(&apiv1.CreateWorkoutResponse{}), nil
	}
	interceptor := newValidator(zap.NewNop(), validator)

	key := "not-a-uuid"
	_, err = interceptor.WrapUnary(next)(context.Background(), connect.NewRequest(&apiv1.CreateWorkoutRequest{
		WorkoutName: "Quick Workout",
		ExerciseSets: []*apiv1.ExerciseSets{{
			Exercise: &apiv1.Exercise{Id: uuid.Must(uuid.NewV4()).String()},
			Sets:     []*apiv1.Set{{Reps: 10}},
		}},
		StartedAt:      timestamppb.Now(),
		FinishedAt:     timestamppb.Now(),
		IdempotencyKey: &key,
	}))
	require.Equal(t, connect.CodeInvalidArgument, connect.CodeOf(err))
	require.False(t, reached)
}

// Postgres sorts NaN above every other double, and the personal best is the
// set that sorts first, so one non-finite metric holds the record for good.
// The schema refuses it before the handler ever sees it.
func TestValidatorRejectsANonFiniteSetMetric(t *testing.T) {
	t.Parallel()
	validator, err := protovalidate.New()
	require.NoError(t, err)

	workout := func(set *apiv1.Set) connect.AnyRequest {
		return connect.NewRequest(&apiv1.CreateWorkoutRequest{
			WorkoutName: "Quick Workout",
			ExerciseSets: []*apiv1.ExerciseSets{{
				Exercise: &apiv1.Exercise{Id: uuid.Must(uuid.NewV4()).String()},
				Sets:     []*apiv1.Set{set},
			}},
			StartedAt:  timestamppb.Now(),
			FinishedAt: timestamppb.Now(),
		})
	}

	for name, req := range map[string]connect.AnyRequest{
		"weight not a number":   workout(&apiv1.Set{Weight: math.NaN(), Reps: 1}),
		"weight infinite":       workout(&apiv1.Set{Weight: math.Inf(1), Reps: 1}),
		"weight minus infinite": workout(&apiv1.Set{Weight: math.Inf(-1), Reps: 1}),
		// distance already refuses NaN through its gte rule, which infinity passes.
		"distance infinite": workout(&apiv1.Set{Distance: math.Inf(1), Reps: 1}),
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			reached := false
			next := func(_ context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
				reached = true
				return connect.NewResponse(&apiv1.CreateWorkoutResponse{}), nil
			}
			interceptor := newValidator(zap.NewNop(), validator)

			_, err := interceptor.WrapUnary(next)(context.Background(), req)
			require.Equal(t, connect.CodeInvalidArgument, connect.CodeOf(err))
			require.False(t, reached)
		})
	}
}

// An assisted lift is logged as a negative weight, which is why the field
// carries no bound. Refusing the non-finite values must not take it with them.
func TestValidatorAllowsANegativeSetWeight(t *testing.T) {
	t.Parallel()
	validator, err := protovalidate.New()
	require.NoError(t, err)

	called := false
	next := func(_ context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
		called = true
		return connect.NewResponse(&apiv1.CreateWorkoutResponse{}), nil
	}
	interceptor := newValidator(zap.NewNop(), validator)

	_, err = interceptor.WrapUnary(next)(context.Background(), connect.NewRequest(&apiv1.CreateWorkoutRequest{
		WorkoutName: "Quick Workout",
		ExerciseSets: []*apiv1.ExerciseSets{{
			Exercise: &apiv1.Exercise{Id: uuid.Must(uuid.NewV4()).String()},
			Sets:     []*apiv1.Set{{Weight: -20, Reps: 8}},
		}},
		StartedAt:  timestamppb.Now(),
		FinishedAt: timestamppb.Now(),
	}))

	require.NoError(t, err)
	require.True(t, called)
}

package v1_test

import (
	"context"
	"testing"

	"connectrpc.com/connect"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
	"go.uber.org/zap/zaptest/observer"

	apiv1 "github.com/crlssn/getstronger/server/gen/proto/api/v1"
	"github.com/crlssn/getstronger/server/repo"
	handlers "github.com/crlssn/getstronger/server/rpc/handlers/v1"
	"github.com/crlssn/getstronger/server/testing/container"
	"github.com/crlssn/getstronger/server/testing/factory"
	"github.com/crlssn/getstronger/server/xcontext"
)

// A client that hangs up cancels the request's query, which is nobody's error.
func TestHandlersDoNotReportADisconnectedClientAsAnError(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	c := container.NewContainer(ctx)
	t.Cleanup(func() {
		require.NoError(t, c.Terminate(ctx))
	})

	store := repo.New(c.DB)
	user := factory.NewFactory(c.DB).NewUser()
	page := &apiv1.PaginationRequest{PageLimit: 10}

	tests := []struct {
		name string
		call func(ctx context.Context) error
	}{
		{"list_feed_items", func(ctx context.Context) error {
			_, err := handlers.NewFeedHandler(store).ListFeedItems(ctx, connect.NewRequest(&apiv1.ListFeedItemsRequest{Pagination: page}))
			return err //nolint:wrapcheck // The handler's own answer is under test.
		}},
		{"list_exercises", func(ctx context.Context) error {
			_, err := handlers.NewExerciseHandler(store).ListExercises(ctx, connect.NewRequest(&apiv1.ListExercisesRequest{Pagination: page}))
			return err //nolint:wrapcheck // The handler's own answer is under test.
		}},
		{"get_unread_notification_count", func(ctx context.Context) error {
			_, err := handlers.NewNotificationHandler(store).GetUnreadNotificationCount(ctx, connect.NewRequest(&apiv1.GetUnreadNotificationCountRequest{}))
			return err //nolint:wrapcheck // The handler's own answer is under test.
		}},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			core, logs := observer.New(zapcore.DebugLevel)
			cancelled, cancel := context.WithCancel(xcontext.WithLogger(xcontext.WithUserID(ctx, user.ID), zap.New(core)))
			cancel()

			require.Equal(t, connect.CodeCanceled, connect.CodeOf(tt.call(cancelled)))
			require.Equal(t, 1, logs.Len())
			require.Equal(t, zapcore.DebugLevel, logs.All()[0].Level)
		})
	}
}

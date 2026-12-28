package rpc_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
	"go.uber.org/zap/zaptest/observer"

	v1 "github.com/crlssn/getstronger/server/gen/proto/api/v1"
	"github.com/crlssn/getstronger/server/rpc"
)

func TestError(t *testing.T) {
	t.Parallel()

	rpcError := rpc.Error(connect.CodeInvalidArgument, v1.Error_ERROR_EMAIL_NOT_VERIFIED)
	require.Error(t, rpcError)
	require.Equal(t, connect.CodeInvalidArgument, rpcError.Code())
	require.Len(t, rpcError.Details(), 1)

	value, err := rpcError.Details()[0].Value()
	require.NoError(t, err)

	detail, ok := value.(*v1.ErrorDetail)
	require.True(t, ok)
	require.Equal(t, v1.Error_ERROR_EMAIL_NOT_VERIFIED, detail.GetError())
}

var errConnectionReset = errors.New("connection reset")

func TestFail(t *testing.T) {
	t.Parallel()

	live := context.Background()
	cancelled, cancel := context.WithCancel(live)
	cancel()
	expired, cancelExpired := context.WithDeadline(live, time.Unix(0, 0))
	t.Cleanup(cancelExpired)

	tests := []struct {
		name  string
		ctx   context.Context //nolint:containedctx // The request's context is the input under test.
		err   error
		code  connect.Code
		level zapcore.Level
	}{
		{"failure", live, errConnectionReset, connect.CodeInternal, zapcore.ErrorLevel},
		{"client_disconnected", cancelled, fmt.Errorf("user fetch: %w", context.Canceled), connect.CodeCanceled, zapcore.DebugLevel},
		{"request_expired", expired, fmt.Errorf("user fetch: %w", context.DeadlineExceeded), connect.CodeDeadlineExceeded, zapcore.DebugLevel},
		// An HTTP client's own timeout is a deadline error too, and the caller is still waiting.
		{"dependency_timed_out", live, fmt.Errorf("send email: %w", context.DeadlineExceeded), connect.CodeInternal, zapcore.ErrorLevel},
		{"failure_as_client_disconnected", cancelled, errConnectionReset, connect.CodeInternal, zapcore.ErrorLevel},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			core, logs := observer.New(zapcore.DebugLevel)
			err := rpc.Fail(tt.ctx, zap.New(core, zap.AddCaller()), "Get viewer for feed", tt.err)
			require.Equal(t, tt.code, err.Code())
			require.NotContains(t, err.Error(), tt.err.Error())

			entries := logs.All()
			require.Len(t, entries, 1)
			require.Equal(t, tt.level, entries[0].Level)
			require.Contains(t, entries[0].Message, "Get viewer for feed")
			require.Equal(t, tt.err.Error(), entries[0].ContextMap()["error"])
			require.Contains(t, entries[0].Caller.File, "errors_test.go")
		})
	}
}

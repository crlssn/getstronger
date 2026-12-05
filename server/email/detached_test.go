package email_test

import (
	"context"
	"errors"
	"testing"

	"github.com/stretchr/testify/require"
	"go.uber.org/mock/gomock"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"

	"github.com/crlssn/getstronger/server/email"
)

var errSend = errors.New("send")

// The caller answers before the provider does, so a request that sends an
// email takes no longer than one that does not.
func TestDetachedReturnsBeforeTheProviderAnswers(t *testing.T) {
	t.Parallel()

	inner := email.NewMockEmail(gomock.NewController(t))
	release := make(chan struct{})
	sent := make(chan struct{}, 2)
	inner.EXPECT().SendVerification(gomock.Any(), email.SendVerification{Email: "a@example.com"}).
		DoAndReturn(func(context.Context, email.SendVerification) error {
			<-release
			sent <- struct{}{}
			return nil
		})
	inner.EXPECT().SendPasswordReset(gomock.Any(), email.SendPasswordReset{Email: "b@example.com"}).
		DoAndReturn(func(context.Context, email.SendPasswordReset) error {
			<-release
			sent <- struct{}{}
			return nil
		})

	detached := email.NewDetached(inner, zap.NewNop())
	require.NoError(t, detached.SendVerification(t.Context(), email.SendVerification{Email: "a@example.com"}))
	require.NoError(t, detached.SendPasswordReset(t.Context(), email.SendPasswordReset{Email: "b@example.com"}))
	require.Empty(t, sent)

	close(release)
	detached.Wait()
	require.Len(t, sent, 2)
}

// The request is over by the time the provider is called, so its cancellation
// must not cancel the send.
func TestDetachedOutlivesTheRequest(t *testing.T) {
	t.Parallel()

	inner := email.NewMockEmail(gomock.NewController(t))
	inner.EXPECT().SendVerification(gomock.Any(), gomock.Any()).
		DoAndReturn(func(ctx context.Context, _ email.SendVerification) error {
			return ctx.Err()
		})

	core, logs := observer.New(zap.ErrorLevel)
	detached := email.NewDetached(inner, zap.New(core))

	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	require.NoError(t, detached.SendVerification(ctx, email.SendVerification{}))
	detached.Wait()

	require.Zero(t, logs.Len())
}

// Nobody is left to return a failed send to, so it is logged.
func TestDetachedLogsAFailedSend(t *testing.T) {
	t.Parallel()

	inner := email.NewMockEmail(gomock.NewController(t))
	inner.EXPECT().SendVerification(gomock.Any(), gomock.Any()).Return(errSend)
	inner.EXPECT().SendPasswordReset(gomock.Any(), gomock.Any()).Return(errSend)

	core, logs := observer.New(zap.ErrorLevel)
	detached := email.NewDetached(inner, zap.New(core))

	require.NoError(t, detached.SendVerification(t.Context(), email.SendVerification{}))
	require.NoError(t, detached.SendPasswordReset(t.Context(), email.SendPasswordReset{}))
	detached.Wait()

	require.Equal(t, 1, logs.FilterMessage("Send verification email after reply").Len())
	require.Equal(t, 1, logs.FilterMessage("Send password reset email after reply").Len())
}

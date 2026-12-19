package repo_test

import (
	"context"
	"crypto/sha256"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gofrs/uuid/v5"
	"github.com/stretchr/testify/require"

	"github.com/crlssn/getstronger/server/repo"
	"github.com/crlssn/getstronger/server/testing/container"
)

func TestAuthRateLimitAcrossInstances(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	c := container.NewContainer(ctx)
	t.Cleanup(func() { require.NoError(t, c.Terminate(context.Background())) })
	instances := []*repo.Repo{repo.New(c.DB), repo.New(c.DB)}
	key := fmt.Sprintf("%x", sha256.Sum256([]byte("account")))
	var admitted atomic.Int32
	var workers sync.WaitGroup
	for n := range 40 {
		workers.Go(func() {
			allowed, err := instances[n%2].ConsumeAuthAttempt(ctx, key, 7, time.Minute)
			if !assertNoError(t, err) {
				return
			}
			if allowed {
				admitted.Add(1)
			}
		})
	}
	workers.Wait()
	require.EqualValues(t, 7, admitted.Load())
	var before, after time.Time
	require.NoError(t, c.DB.QueryRowContext(ctx, "SELECT expires_at FROM auth_rate_limits WHERE key = $1", key).Scan(&before))
	allowed, err := instances[0].ConsumeAuthAttempt(ctx, key, 7, time.Minute)
	require.NoError(t, err)
	require.False(t, allowed)
	require.NoError(t, c.DB.QueryRowContext(ctx, "SELECT expires_at FROM auth_rate_limits WHERE key = $1", key).Scan(&after))
	require.Equal(t, before, after, "refusals must not prolong a lockout")
	_, err = c.DB.ExecContext(ctx, "UPDATE auth_rate_limits SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE key = $1", key)
	require.NoError(t, err)
	allowed, err = instances[1].ConsumeAuthAttempt(ctx, key, 7, time.Minute)
	require.NoError(t, err)
	require.True(t, allowed, "an expired counter must recover on any instance")

	_, err = c.DB.ExecContext(ctx, "INSERT INTO auth_rate_limits (key, attempts, expires_at) VALUES ('stale', 1, CURRENT_TIMESTAMP - INTERVAL '1 day')")
	require.NoError(t, err)
	_, err = instances[0].ConsumeAuthAttempt(ctx, key, 7, time.Minute)
	require.NoError(t, err)
	var count int
	require.NoError(t, c.DB.QueryRowContext(ctx, "SELECT count(*) FROM auth_rate_limits WHERE key = 'stale'").Scan(&count))
	require.Zero(t, count, "traffic reaps expired counters")
}

func assertNoError(t *testing.T, err error) bool {
	t.Helper()
	if err != nil {
		t.Errorf("consume auth attempt: %v", err)
		return false
	}
	return true
}

func TestAuthAttemptRefundAndClear(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	c := container.NewContainer(ctx)
	t.Cleanup(func() { require.NoError(t, c.Terminate(context.Background())) })
	r := repo.New(c.DB)
	consume := func(key string) bool {
		allowed, err := r.ConsumeAuthAttempt(ctx, key, 2, time.Minute)
		require.NoError(t, err)
		return allowed
	}

	require.True(t, consume("refunded"))
	require.True(t, consume("refunded"))
	require.NoError(t, r.RefundAuthAttempt(ctx, "refunded"))
	require.True(t, consume("refunded"), "a refund returns the reservation")
	require.False(t, consume("refunded"))
	require.NoError(t, r.RefundAuthAttempt(ctx, "refunded"))
	require.NoError(t, r.RefundAuthAttempt(ctx, "refunded"))
	var count int
	require.NoError(t, c.DB.QueryRowContext(ctx, "SELECT count(*) FROM auth_rate_limits WHERE key = 'refunded'").Scan(&count))
	require.Zero(t, count, "the last refund removes the counter")
	require.NoError(t, r.RefundAuthAttempt(ctx, "refunded"), "refunding a missing counter is a no-op")

	require.True(t, consume("cleared"))
	require.True(t, consume("cleared"))
	require.False(t, consume("cleared"))
	require.NoError(t, r.ClearAuthAttempt(ctx, "cleared"))
	require.True(t, consume("cleared"), "a cleared counter starts a fresh window")

	// A query the database refuses is wrapped rather than swallowed.
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	_, err := r.ConsumeAuthAttempt(cancelled, "refunded", 2, time.Minute)
	require.ErrorIs(t, err, context.Canceled)
	require.ErrorIs(t, r.RefundAuthAttempt(cancelled, "refunded"), context.Canceled)
	require.ErrorIs(t, r.ClearAuthAttempt(cancelled, "cleared"), context.Canceled)
	_, _, err = r.PasswordResetAccount(cancelled, uuid.Must(uuid.NewV4()))
	require.ErrorIs(t, err, context.Canceled)
}

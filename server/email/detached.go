package email

import (
	"context"
	"sync"

	"go.uber.org/zap"
)

// Detached sends each email after the request that asked for it has replied,
// so a reply takes as long whether or not it sent one and the response time
// stops saying which addresses are registered. A failed send is logged, since
// the caller has already answered.
type Detached struct {
	inner Email
	log   *zap.Logger
	wg    sync.WaitGroup
}

var _ Email = (*Detached)(nil)

func NewDetached(inner Email, log *zap.Logger) *Detached {
	return &Detached{inner: inner, log: log}
}

func (d *Detached) SendVerification(ctx context.Context, req SendVerification) error {
	d.send(ctx, func(ctx context.Context) error {
		return d.inner.SendVerification(ctx, req)
	}, "Send verification email after reply")
	return nil
}

func (d *Detached) SendPasswordReset(ctx context.Context, req SendPasswordReset) error {
	d.send(ctx, func(ctx context.Context) error {
		return d.inner.SendPasswordReset(ctx, req)
	}, "Send password reset email after reply")
	return nil
}

// Wait blocks until every send in flight has finished.
func (d *Detached) Wait() {
	d.wg.Wait()
}

func (d *Detached) send(ctx context.Context, send func(context.Context) error, action string) {
	// The request's context is cancelled once it replies, which is before this runs.
	ctx = context.WithoutCancel(ctx)
	d.wg.Go(func() {
		if err := send(ctx); err != nil {
			d.log.Error(action, zap.Error(err))
		}
	})
}

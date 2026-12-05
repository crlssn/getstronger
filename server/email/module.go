package email

import (
	"go.uber.org/fx"
	"go.uber.org/zap"

	"github.com/crlssn/getstronger/server/config"
)

// Module builds the configured provider and sends through it after each reply,
// waiting on shutdown for the sends still in flight.
func Module() fx.Option {
	return fx.Module("email", fx.Provide(
		func(lc fx.Lifecycle, c *config.Config, log *zap.Logger) (Email, error) {
			provider, err := New(c)
			if err != nil {
				return nil, err
			}

			detached := NewDetached(provider, log)
			lc.Append(fx.StopHook(detached.Wait))
			return detached, nil
		},
	))
}

package email_test

import (
	"testing"

	"github.com/stretchr/testify/require"
	"go.uber.org/fx"
	"go.uber.org/zap"

	"github.com/crlssn/getstronger/server/config"
	"github.com/crlssn/getstronger/server/email"
)

// Every email the server sends leaves after the reply, so no handler can put a
// provider round trip back on the request path.
func TestModuleSendsAfterTheReply(t *testing.T) {
	t.Parallel()

	c := new(config.Config)
	c.Email.Provider = config.EmailProviderNoop

	var sender email.Email
	err := fx.New(
		email.Module(),
		fx.Supply(c),
		fx.Supply(zap.NewNop()),
		fx.Populate(&sender),
		fx.NopLogger,
	).Err()
	require.NoError(t, err)
	require.IsType(t, &email.Detached{}, sender)
}

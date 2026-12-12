package email

import (
	"context"
	"fmt"

	"github.com/crlssn/getstronger/server/config"
)

//go:generate mockgen -package email -source=email.go -destination=email_mock.go Email
type Email interface {
	SendVerification(ctx context.Context, req SendVerification) error
	SendPasswordReset(ctx context.Context, req SendPasswordReset) error
}

var ErrUnknownEmailProvider = fmt.Errorf("unknown email provider")

func New(c *config.Config) (Email, error) {
	switch c.Email.Provider {
	case config.EmailProviderScaleway:
		return NewScaleway(c)
	case config.EmailProviderNoop:
		return NewNoop(), nil
	case config.EmailProviderLocal:
		return NewLocal(c), nil
	default:
		return nil, fmt.Errorf("%w: %s", ErrUnknownEmailProvider, c.Email.Provider)
	}
}

const (
	fromEmail = "noreply@mail.getstronger.studio"
	fromName  = "GetStronger"

	subjectSendVerification  = "[GetStronger] Verify your email"
	subjectSendPasswordReset = "[GetStronger] Reset your password" //nolint:gosec
)

// senderAddress is EMAIL_FROM_ADDRESS, or the production sender when unset.
func senderAddress(c *config.Config) string {
	if c.Email.FromAddress != "" {
		return c.Email.FromAddress
	}

	return fromEmail
}

// SendVerification goes to an address nobody has proved they own, so it
// carries no name: the registrant's text must not reach someone else's inbox.
type SendVerification struct {
	Email string
	Token string
}

type SendPasswordReset struct {
	Name  string
	Email string
	Token string
}

func BodySendVerification(domain, token string) string {
	return fmt.Sprintf(`Hi,

Please verify your email address by clicking on the link below.

%s/verify-email?token=%s
`, domain, token)
}

// BodySendPasswordReset greets the athlete by name, or plainly when name is
// empty.
func BodySendPasswordReset(name, domain, token string) string {
	greeting := "Hi,"
	if name != "" {
		greeting = fmt.Sprintf("Hi %s,", name)
	}

	return fmt.Sprintf(`%s

Please click the link below within 24 hours to reset your password.

%s/reset-password?token=%s
`, greeting, domain, token)
}

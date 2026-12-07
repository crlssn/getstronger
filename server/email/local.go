package email

import (
	"context"
	"fmt"
	"net"
	"net/smtp"

	"github.com/crlssn/getstronger/server/config"
)

type local struct {
	auth   smtp.Auth
	addr   string
	from   string
	config *config.Config
}

func NewLocal(c *config.Config) Email {
	host, port := c.Email.SMTPHostPort()
	from := senderAddress(c)

	return &local{
		auth:   smtp.PlainAuth("", from, "", host),
		addr:   net.JoinHostPort(host, port),
		from:   from,
		config: c,
	}
}

func (l *local) SendVerification(_ context.Context, req SendVerification) error {
	body := BodySendVerification(req.Name, l.config.Server.AllowedOrigins[0], req.Token)
	msg := fmt.Sprintf("From: %s\r\nTo: %s\r\nSubject: %s\n\n%s", l.from, req.Email, subjectSendVerification, body)

	if err := smtp.SendMail(l.addr, l.auth, l.from, []string{req.Email}, []byte(msg)); err != nil {
		return fmt.Errorf("send verification email: %w", err)
	}

	return nil
}

func (l *local) SendPasswordReset(_ context.Context, req SendPasswordReset) error {
	body := BodySendPasswordReset(req.Name, l.config.Server.AllowedOrigins[0], req.Token)
	msg := fmt.Sprintf("From: %s\r\nTo: %s\r\nSubject: %s\n\n%s", l.from, req.Email, subjectSendPasswordReset, body)

	if err := smtp.SendMail(l.addr, l.auth, l.from, []string{req.Email}, []byte(msg)); err != nil {
		return fmt.Errorf("send password reset email: %w", err)
	}

	return nil
}

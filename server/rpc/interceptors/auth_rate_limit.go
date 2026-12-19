package interceptors

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"

	"connectrpc.com/connect"
	"github.com/gofrs/uuid/v5"
	"go.uber.org/zap"

	"github.com/crlssn/getstronger/server/account"
	"github.com/crlssn/getstronger/server/config"
	apiv1 "github.com/crlssn/getstronger/server/gen/proto/api/v1"
)

type authAttempts interface {
	ConsumeAuthAttempt(ctx context.Context, key string, limit int, window time.Duration) (bool, error)
	RefundAuthAttempt(ctx context.Context, key string) error
	ClearAuthAttempt(ctx context.Context, key string) error
	PasswordResetAccount(ctx context.Context, token uuid.UUID) (uuid.UUID, string, error)
}

type authRateLimit struct {
	log    *zap.Logger
	store  authAttempts
	policy *config.AuthRateLimit
	key    []byte
}

func newAuthRateLimit(log *zap.Logger, store authAttempts, c *config.Config, policy *config.AuthRateLimit) connect.Interceptor {
	return &authRateLimit{log: log, store: store, policy: policy, key: []byte(c.JWT.AccessTokenKey)}
}

func (a *authRateLimit) WrapUnary(next connect.UnaryFunc) connect.UnaryFunc {
	return func(ctx context.Context, req connect.AnyRequest) (connect.AnyResponse, error) {
		if requiresAuth(a.log, req.Spec()) {
			return next(ctx, req)
		}
		source := authSourceAddress(req.Peer().Addr, req.Header(), a.policy.TrustedProxies)
		if err := a.source(ctx, source); err != nil {
			return nil, err
		}
		switch msg := req.Any().(type) {
		case *apiv1.LoginRequest:
			return a.login(ctx, req, next, source, account.NormalizeEmailAddress(msg.GetEmail()))
		case *apiv1.UpdatePasswordRequest:
			return a.updatePassword(ctx, req, next, source, msg.GetToken())
		default:
			return next(ctx, req)
		}
	}
}

func (a *authRateLimit) WrapStreamingClient(next connect.StreamingClientFunc) connect.StreamingClientFunc {
	return next
}

func (a *authRateLimit) WrapStreamingHandler(next connect.StreamingHandlerFunc) connect.StreamingHandlerFunc {
	return func(ctx context.Context, conn connect.StreamingHandlerConn) error {
		if !requiresAuth(a.log, conn.Spec()) {
			if err := a.source(ctx, authSourceAddress(conn.Peer().Addr, conn.RequestHeader(), a.policy.TrustedProxies)); err != nil {
				return err
			}
		}
		return next(ctx, conn)
	}
}

func (a *authRateLimit) source(ctx context.Context, source string) error {
	return a.consume(ctx, "source:"+source, a.policy.SourceAttempts, a.policy.SourceWindow)
}

// Keying the strict allowance on the source as well keeps a guesser elsewhere
// from spending the owner's; the ceiling still stops guessing spread over many.
func loginSourceSubject(address, source string) string {
	return "login-source:" + source + "\n" + address
}

func loginAccountSubject(address string) string {
	return "login:" + address
}

// login reserves before the handler so a concurrent burst cannot slip past the
// limit, and refunds a success so only failed attempts are counted.
func (a *authRateLimit) login(ctx context.Context, req connect.AnyRequest, next connect.UnaryFunc, source, address string) (connect.AnyResponse, error) {
	if err := a.consume(ctx, loginSourceSubject(address, source), a.policy.AccountAttempts, a.policy.AccountWindow); err != nil {
		return nil, err
	}
	if err := a.consume(ctx, loginAccountSubject(address), a.policy.AccountCeilingAttempts, a.policy.AccountWindow); err != nil {
		return nil, err
	}
	res, err := next(ctx, req)
	if err == nil {
		a.release(ctx, a.store.RefundAuthAttempt, loginSourceSubject(address, source), "Refund login attempt for source")
		a.release(ctx, a.store.RefundAuthAttempt, loginAccountSubject(address), "Refund login attempt for account")
	}
	return res, err
}

// updatePassword counts per account across token rotation. A successful reset
// lifts the account's ceiling and the resetting source's own login lock.
func (a *authRateLimit) updatePassword(ctx context.Context, req connect.AnyRequest, next connect.UnaryFunc, source, rawToken string) (connect.AnyResponse, error) {
	token, err := uuid.FromString(rawToken)
	if err != nil {
		// Validation rejects it after the reservation.
		if reserveErr := a.consume(ctx, "reset:invalid", a.policy.AccountAttempts, a.policy.AccountWindow); reserveErr != nil {
			return nil, reserveErr
		}
		return next(ctx, req)
	}
	id, address, err := a.store.PasswordResetAccount(ctx, token)
	if errors.Is(err, sql.ErrNoRows) {
		if reserveErr := a.consume(ctx, "reset-token:"+token.String(), a.policy.AccountAttempts, a.policy.AccountWindow); reserveErr != nil {
			return nil, reserveErr
		}
		return next(ctx, req)
	}
	if err != nil {
		return nil, a.storageError(fmt.Errorf("resolve password reset account: %w", err))
	}
	if err := a.consume(ctx, "reset-account:"+id.String(), a.policy.AccountAttempts, a.policy.AccountWindow); err != nil {
		return nil, err
	}
	res, err := next(ctx, req)
	if err == nil {
		address = account.NormalizeEmailAddress(address)
		a.release(ctx, a.store.ClearAuthAttempt, loginAccountSubject(address), "Clear login ceiling after password reset")
		a.release(ctx, a.store.ClearAuthAttempt, loginSourceSubject(address, source), "Clear source login lock after password reset")
	}
	return res, err
}

func (a *authRateLimit) consume(ctx context.Context, subject string, attempts int, window time.Duration) error {
	allowed, err := a.store.ConsumeAuthAttempt(ctx, a.digest(subject), attempts, window)
	if err != nil {
		return a.storageError(err)
	}
	if !allowed {
		return connect.NewError(connect.CodeResourceExhausted, errAuthRateLimited)
	}
	return nil
}

// release runs after the handler has answered, so a failure costs the athlete
// one attempt at most and is logged instead of failing the response.
func (a *authRateLimit) release(ctx context.Context, store func(context.Context, string) error, subject, action string) {
	err := store(ctx, a.digest(subject))
	if err == nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return
	}
	a.log.Error(action, zap.Error(err))
}

// A domain-separated HMAC keeps low-entropy emails and IPs out of the table.
func (a *authRateLimit) digest(subject string) string {
	mac := hmac.New(sha256.New, a.key)
	_, _ = mac.Write([]byte("auth-rate-limit:" + subject))
	return hex.EncodeToString(mac.Sum(nil))
}

var errAuthRateLimited = errors.New("too many authentication attempts; try again later")

func (a *authRateLimit) storageError(err error) error {
	if errors.Is(err, context.Canceled) {
		return connect.NewError(connect.CodeCanceled, nil)
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return connect.NewError(connect.CodeDeadlineExceeded, nil)
	}
	a.log.Error("Reserve authentication attempt", zap.Error(err))
	return connect.NewError(connect.CodeUnavailable, nil)
}

const ipv6SourcePrefixBits = 64

// authSourceAddress walks from the socket toward the client, stopping at the
// first untrusted hop. Client-supplied prefixes can never override that hop.
func authSourceAddress(peer string, header http.Header, trusted []netip.Prefix) string {
	host, _, err := net.SplitHostPort(peer)
	if err != nil {
		host = peer
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return "unknown"
	}
	addr = addr.Unmap()
	chain := strings.Split(strings.Join(header.Values("X-Forwarded-For"), ","), ",")
	for n := len(chain) - 1; n >= 0 && trustedAddress(addr, trusted); n-- {
		forwarded, err := netip.ParseAddr(strings.TrimSpace(chain[n]))
		if err != nil {
			break
		}
		addr = forwarded.Unmap()
	}
	// Privacy addresses rotate inside an IPv6 subnet; one /64 shares a budget.
	if addr.Is6() {
		return netip.PrefixFrom(addr, ipv6SourcePrefixBits).Masked().String()
	}
	return addr.String()
}

func trustedAddress(addr netip.Addr, prefixes []netip.Prefix) bool {
	for _, prefix := range prefixes {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

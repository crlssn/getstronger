package rpc

import (
	"context"
	"errors"

	"connectrpc.com/connect"
	"go.uber.org/zap"

	v1 "github.com/crlssn/getstronger/server/gen/proto/api/v1"
)

func Error(code connect.Code, err v1.Error) *connect.Error {
	detail, detailErr := connect.NewErrorDetail(&v1.ErrorDetail{Error: err})
	if detailErr != nil {
		return connect.NewError(connect.CodeInternal, detailErr)
	}

	e := connect.NewError(code, nil)
	e.AddDetail(detail)

	return e
}

// Fail logs the action a request could not complete and returns its answer. A
// request that was cancelled or ran out of time is logged at debug: nobody
// needs paging for a client that hung up.
func Fail(ctx context.Context, log *zap.Logger, action string, err error) *connect.Error {
	log = log.WithOptions(zap.AddCallerSkip(1))

	// A dependency's own timeout matches DeadlineExceeded too, so the request's
	// context has to agree that it is the one that ended.
	if ended := ctx.Err(); ended != nil && errors.Is(err, ended) {
		log.Debug(action, zap.Error(err))
		if errors.Is(ended, context.DeadlineExceeded) {
			return connect.NewError(connect.CodeDeadlineExceeded, nil)
		}

		return connect.NewError(connect.CodeCanceled, nil)
	}

	log.Error(action, zap.Error(err))

	return connect.NewError(connect.CodeInternal, nil)
}

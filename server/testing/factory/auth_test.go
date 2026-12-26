//nolint:contextcheck
package factory_test

import (
	"context"
	"testing"
	"time"

	"github.com/brianvoe/gofakeit/v7"
	"github.com/gofrs/uuid/v5"
	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/bcrypt"

	"github.com/stephenafamo/bob"

	"github.com/crlssn/getstronger/server/account"
	"github.com/crlssn/getstronger/server/gen/models"
	"github.com/crlssn/getstronger/server/testing/container"
	"github.com/crlssn/getstronger/server/testing/factory"
)

func TestFactory_Auth(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	c := container.NewContainer(ctx)
	f := factory.NewFactory(c.DB)

	t.Run("Slice", func(t *testing.T) {
		t.Parallel()
		slice := f.NewAuthSlice(3)
		require.Len(t, slice, 3)
	})

	t.Run("Default", func(t *testing.T) {
		t.Parallel()
		expected := f.NewAuth()
		created, err := models.FindAuth(ctx, bob.NewDB(c.DB), expected.ID)
		require.NoError(t, err)
		require.Equal(t, expected.ID, created.ID)
		require.Equal(t, expected.Email, created.Email)
		require.Equal(t, expected.Password, created.Password)
		require.Equal(t, expected.RefreshToken, created.RefreshToken)
		require.Equal(t, expected.CreatedAt.Truncate(time.Millisecond), created.CreatedAt.Truncate(time.Millisecond))
		require.Equal(t, expected.EmailVerified, created.EmailVerified)
		require.Equal(t, expected.EmailToken, created.EmailToken)
		require.Equal(t, expected.PasswordResetToken, created.PasswordResetToken)
	})

	t.Run("AuthID", func(t *testing.T) {
		t.Parallel()
		id := uuid.Must(uuid.NewV4()).String()
		expected := f.NewAuth(factory.AuthID(id))
		created, err := models.FindAuth(ctx, bob.NewDB(c.DB), expected.ID)
		require.NoError(t, err)
		require.Equal(t, id, created.ID.String())
	})

	t.Run("AuthEmail", func(t *testing.T) {
		t.Parallel()
		email := gofakeit.Email()
		expected := f.NewAuth(factory.AuthEmail(email))
		created, err := models.FindAuth(ctx, bob.NewDB(c.DB), expected.ID)
		require.NoError(t, err)
		require.Equal(t, email, created.Email)
	})

	t.Run("AuthPassword", func(t *testing.T) {
		t.Parallel()
		refreshToken := uuid.Must(uuid.NewV4()).String()
		expected := f.NewAuth(factory.AuthRefreshToken(refreshToken))
		created, err := models.FindAuth(ctx, bob.NewDB(c.DB), expected.ID)
		require.NoError(t, err)
		require.Equal(t, refreshToken, created.RefreshToken.GetOrZero())
	})

	t.Run("AuthEmailToken", func(t *testing.T) {
		t.Parallel()
		token := uuid.Must(uuid.NewV4()).String()
		expected := f.NewAuth(factory.AuthEmailToken(token))
		created, err := models.FindAuth(ctx, bob.NewDB(c.DB), expected.ID)
		require.NoError(t, err)
		require.Equal(t, token, created.EmailToken.String())
	})

	t.Run("AuthEmailVerified", func(t *testing.T) {
		t.Parallel()
		passwordResetToken := uuid.Must(uuid.NewV4()).String()
		expected := f.NewAuth(factory.AuthPasswordResetToken(passwordResetToken, account.PasswordResetTokenTTL))
		created, err := models.FindAuth(ctx, bob.NewDB(c.DB), expected.ID)
		require.NoError(t, err)
		require.Equal(t, passwordResetToken, created.PasswordResetToken.GetOrZero().String())
		require.Equal(t, expected.PasswordResetTokenValidUntil, created.PasswordResetTokenValidUntil)
	})

	t.Run("AuthRefreshToken", func(t *testing.T) {
		t.Parallel()
		password := uuid.Must(uuid.NewV4()).String()
		expected := f.NewAuth(factory.AuthPassword(password))
		created, err := models.FindAuth(ctx, bob.NewDB(c.DB), expected.ID)
		require.NoError(t, err)
		require.NoError(t, bcrypt.CompareHashAndPassword(created.Password, []byte(password)))
	})

	t.Run("AuthEmailVerified", func(t *testing.T) {
		t.Parallel()
		expected := f.NewAuth(factory.AuthEmailVerified())
		created, err := models.FindAuth(ctx, bob.NewDB(c.DB), expected.ID)
		require.NoError(t, err)
		require.True(t, created.EmailVerified)
	})

	t.Run("AuthCreatedAt", func(t *testing.T) {
		t.Parallel()
		createdAt := time.Now().Add(-48 * time.Hour)
		expected := f.NewAuth(factory.AuthCreatedAt(createdAt))
		created, err := models.FindAuth(ctx, bob.NewDB(c.DB), expected.ID)
		require.NoError(t, err)
		require.WithinDuration(t, createdAt, created.CreatedAt, time.Millisecond)
	})

	t.Cleanup(func() {
		require.NoError(t, c.Terminate(ctx))
	})
}

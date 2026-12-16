package migrations_test

import (
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"testing"

	"github.com/stretchr/testify/require"
)

// migrationName is golang-migrate's own pattern for a migration file name.
var migrationName = regexp.MustCompile(`^([0-9]+)_(.*)\.(down|up)\.(.*)$`)

// TestMigrationVersionsAreUnique fails when two migrations claim one version,
// which golang-migrate refuses with "duplicate migration file" and so stops
// every deploy and every local migrate. Two branches that each add the next
// number merge without a git conflict, so nothing else catches it.
func TestMigrationVersionsAreUnique(t *testing.T) {
	t.Parallel()

	dir := filepath.Join(mustFindProjectRoot(t), "database/migrations")
	require.Empty(t, duplicateVersions(t, dir))
}

func TestDuplicateVersionsFindsAClash(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	for _, name := range []string{
		"001_schema.up.sql",
		"001_schema.down.sql",
		"066_a.up.sql",
		"067_a.up.sql",
		"67_b.up.sql",
		"README.md",
	} {
		require.NoError(t, os.WriteFile(filepath.Join(dir, name), nil, 0o600))
	}

	require.Equal(t, []string{"67_b.up.sql repeats version 67 of 067_a.up.sql"}, duplicateVersions(t, dir))
}

// duplicateVersions names each file in dir whose version and direction an
// earlier file already holds. Versions compare as numbers, as golang-migrate
// reads them, so 067 and 67 clash.
func duplicateVersions(t *testing.T, dir string) []string {
	t.Helper()

	entries, err := os.ReadDir(dir)
	require.NoError(t, err)

	type key struct {
		version   uint64
		direction string
	}
	seen := make(map[key]string)
	var duplicates []string
	for _, entry := range entries {
		match := migrationName.FindStringSubmatch(entry.Name())
		if match == nil {
			continue
		}
		version, err := strconv.ParseUint(match[1], 10, 64)
		require.NoError(t, err)

		k := key{version: version, direction: match[3]}
		if first, ok := seen[k]; ok {
			duplicates = append(duplicates, entry.Name()+" repeats version "+strconv.FormatUint(version, 10)+" of "+first)
			continue
		}
		seen[k] = entry.Name()
	}
	return duplicates
}

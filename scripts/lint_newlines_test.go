package scripts_test

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
)

// lint_newlines.sh is exercised against throwaway repositories, because what it
// checks is which files Git tracks and what their last byte is — neither of
// which a directory of loose files can state.

func TestATrackedFileEndingInANewlinePasses(t *testing.T) {
	repo := newRepository(t, map[string]string{"web/src/main.ts": "export {}\n"})

	result := runNewlines(t, repo)

	require.Equal(t, 0, result.exitCode, result.output)
}

func TestATrackedFileWithNoTrailingNewlineIsNamed(t *testing.T) {
	repo := newRepository(t, map[string]string{"mobile/android/variables.gradle": "ext {}"})

	result := runNewlines(t, repo)

	require.Equal(t, 1, result.exitCode, result.output)
	require.Contains(t, result.output, "mobile/android/variables.gradle")
}

func TestEveryOffenderIsNamedRatherThanTheFirst(t *testing.T) {
	repo := newRepository(t, map[string]string{
		"a.txt":     "a",
		"b.txt":     "b\n",
		"dir/c.txt": "c",
	})

	result := runNewlines(t, repo)

	require.Equal(t, 1, result.exitCode, result.output)
	require.Contains(t, result.output, "a.txt")
	require.Contains(t, result.output, "dir/c.txt")
	require.NotContains(t, result.output, "b.txt")
}

// An empty file has no last line, so there is nothing to terminate. Git tracks
// such files — '.gitkeep' and the iOS Live Activity's empty bridging header —
// and appending a newline to one would add a line nobody asked for.
func TestAnEmptyFilePasses(t *testing.T) {
	repo := newRepository(t, map[string]string{".gitkeep": ""})

	result := runNewlines(t, repo)

	require.Equal(t, 0, result.exitCode, result.output)
}

// A newline is a text convention, and Git's own binary detection is what
// decides which files it applies to — so the check agrees with what a diff
// shows rather than with a list of extensions somebody has to maintain.
func TestABinaryFileIsSkipped(t *testing.T) {
	repo := newRepository(t, map[string]string{"gradle/wrapper/gradle-wrapper.jar": "PK\x03\x04\x00\x00binary"})

	result := runNewlines(t, repo)

	require.Equal(t, 0, result.exitCode, result.output)
}

// Scratch files are nobody's business: the rule is about what the repository
// holds, and a push carries only what Git tracks.
func TestAnUntrackedFileIsNotChecked(t *testing.T) {
	repo := newRepository(t, map[string]string{"web/src/main.ts": "export {}\n"})
	require.NoError(t, os.WriteFile(filepath.Join(repo, "scratch.txt"), []byte("no newline"), 0o644))

	result := runNewlines(t, repo)

	require.Equal(t, 0, result.exitCode, result.output)
}

// Git resolves a pathspec against the current directory, so a check anchored to
// nothing would pass by looking at a subtree that happens to be clean.
func TestASubdirectoryIsCheckedAsTheWholeRepository(t *testing.T) {
	repo := newRepository(t, map[string]string{
		"scripts/ok.sh":     "echo ok\n",
		"mobile/styles.xml": "<resources/>",
	})

	result := runNewlinesFrom(t, filepath.Join(repo, "scripts"))

	require.Equal(t, 1, result.exitCode, result.output)
	require.Contains(t, result.output, "mobile/styles.xml")
}

// Outside a repository 'git grep' finds nothing, which would otherwise read as
// a tree where every file is terminated.
func TestNoRepositoryFails(t *testing.T) {
	result := runNewlinesFrom(t, t.TempDir())

	require.Equal(t, 1, result.exitCode, result.output)
	require.NotContains(t, result.output, "Every tracked text file")
}

// The repository the check exists for. 'mise run test:backend' then holds the
// rule for a push under scripts/, and CI holds it for every other push.
func TestThisRepositoryPasses(t *testing.T) {
	root, err := filepath.Abs("..")
	require.NoError(t, err)

	result := runNewlinesFrom(t, root)

	require.Equal(t, 0, result.exitCode, result.output)
}

type newlinesResult struct {
	exitCode int
	output   string
}

// newRepository commits the given contents to a throwaway repository, byte for
// byte: the fixtures are about final bytes, so nothing may normalise them.
func newRepository(t *testing.T, files map[string]string) string {
	t.Helper()

	root, err := filepath.EvalSymlinks(t.TempDir())
	require.NoError(t, err)

	git(t, root, "init", "--quiet")
	git(t, root, "config", "user.email", "newlines@test")
	git(t, root, "config", "user.name", "Newlines Test")

	for name, contents := range files {
		path := filepath.Join(root, name)
		require.NoError(t, os.MkdirAll(filepath.Dir(path), 0o755))
		require.NoError(t, os.WriteFile(path, []byte(contents), 0o644))
	}

	git(t, root, "add", "-A")
	git(t, root, "commit", "--quiet", "-m", "fixtures")

	return root
}

func runNewlines(t *testing.T, repo string) newlinesResult {
	t.Helper()

	return runNewlinesFrom(t, repo)
}

func runNewlinesFrom(t *testing.T, dir string) newlinesResult {
	t.Helper()

	script, err := filepath.Abs("lint_newlines.sh")
	require.NoError(t, err)

	cmd := exec.CommandContext(t.Context(), "bash", script)
	cmd.Dir = dir
	cmd.Env = isolatedEnv()
	out, err := cmd.CombinedOutput()

	exitCode := 0
	var exit *exec.ExitError
	if err != nil {
		require.ErrorAs(t, err, &exit, string(out))
		exitCode = exit.ExitCode()
	}

	return newlinesResult{exitCode: exitCode, output: string(out)}
}

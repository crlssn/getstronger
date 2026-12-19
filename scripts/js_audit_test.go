package scripts_test

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
)

// js_audit.sh decides what an advisory costs a build: one in what ships fails
// it, one in dev tooling is reported and passes. A stub 'bun' on PATH answers
// each audit with the exit code the test asks for and logs its arguments.

const stubAuditBun = `#!/bin/sh
echo "bun $*" >> "$STUB_LOG"
case " $* " in
  *" --prod "*) exit ${BUN_PROD_EXIT:-0} ;;
  *) exit ${BUN_ALL_EXIT:-0} ;;
esac
`

type auditResult struct {
	calls    []string
	exitCode int
	output   string
}

func TestAuditPassesALockfileWithNoAdvisories(t *testing.T) {
	result := runAudit(t)

	require.Equal(t, 0, result.exitCode, result.output)
	require.NotContains(t, result.output, "::warning")
}

func TestAuditFailsOnAHighAdvisoryInAProductionDependency(t *testing.T) {
	result := runAudit(t, "BUN_PROD_EXIT=1", "BUN_ALL_EXIT=1")

	require.Equal(t, 1, result.exitCode, result.output)
	require.Contains(t, result.calls, "bun audit --prod --audit-level=high")
}

func TestAuditReportsADevOnlyAdvisoryWithoutFailing(t *testing.T) {
	result := runAudit(t, "BUN_ALL_EXIT=1", "GITHUB_ACTIONS=true")

	require.Equal(t, 0, result.exitCode, result.output)
	require.Contains(t, result.calls, "bun audit")
	require.Contains(t, result.output, "::warning")
}

// Outside Actions the annotation is noise, so a local run says it in words.
func TestAuditReportsADevOnlyAdvisoryPlainlyOutsideActions(t *testing.T) {
	result := runAudit(t, "BUN_ALL_EXIT=1", "GITHUB_ACTIONS=")

	require.Equal(t, 0, result.exitCode, result.output)
	require.NotContains(t, result.output, "::warning")
	require.Contains(t, result.output, "Dev dependencies")
}

func runAudit(t *testing.T, env ...string) auditResult {
	t.Helper()

	bin := t.TempDir()
	log := filepath.Join(bin, "bun.log")
	require.NoError(t, os.WriteFile(filepath.Join(bin, "bun"), []byte(stubAuditBun), 0o755))

	script, err := filepath.Abs("js_audit.sh")
	require.NoError(t, err)

	cmd := exec.CommandContext(t.Context(), script)
	cmd.Dir = t.TempDir()
	cmd.Env = append([]string{
		"PATH=" + bin + string(os.PathListSeparator) + os.Getenv("PATH"),
		"STUB_LOG=" + log,
	}, env...)
	out, err := cmd.CombinedOutput()

	exitCode := 0
	var exit *exec.ExitError
	if err != nil {
		require.ErrorAs(t, err, &exit, string(out))
		exitCode = exit.ExitCode()
	}

	return auditResult{
		calls:    readLines(t, log),
		exitCode: exitCode,
		output:   string(out),
	}
}

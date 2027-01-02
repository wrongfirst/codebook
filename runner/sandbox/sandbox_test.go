package sandbox_test

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"runner/sandbox"
)

func TestSandboxWorkspaceCreationAndCleanup(t *testing.T) {
	sb := sandbox.New(sandbox.Config{
		BaseTempDir: filepath.Join(os.TempDir(), "runner-test-workspaces"),
	})

	wsDir, cleanup, err := sb.CreateWorkspace()
	if err != nil {
		t.Fatalf("failed to create workspace: %v", err)
	}

	if _, err := os.Stat(wsDir); os.IsNotExist(err) {
		t.Fatalf("expected workspace directory to exist at %s", wsDir)
	}

	testFile := filepath.Join(wsDir, "test.txt")
	if err := os.WriteFile(testFile, []byte("hello"), 0644); err != nil {
		t.Fatalf("failed to write test file: %v", err)
	}

	cleanup()

	if _, err := os.Stat(wsDir); !os.IsNotExist(err) {
		t.Fatalf("expected workspace directory to be deleted after cleanup, got %v", err)
	}
}

func TestSandboxBasicExecution(t *testing.T) {
	sb := sandbox.New(sandbox.Config{})

	wsDir, cleanup, err := sb.CreateWorkspace()
	if err != nil {
		t.Fatalf("failed to create workspace: %v", err)
	}
	defer cleanup()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	res, err := sb.Run(ctx, sandbox.ExecOptions{
		Command:      []string{"echo", "hello sandbox"},
		WorkspaceDir: wsDir,
	})
	if err != nil {
		t.Fatalf("sandbox run error: %v", err)
	}

	if !res.Success {
		t.Errorf("expected success, got false. stderr: %s", res.Stderr)
	}

	if strings.TrimSpace(res.Stdout) != "hello sandbox" {
		t.Errorf("expected output 'hello sandbox', got %q", res.Stdout)
	}
}

func TestSandboxNetworkIsolation(t *testing.T) {
	sb := sandbox.New(sandbox.Config{})

	wsDir, cleanup, err := sb.CreateWorkspace()
	if err != nil {
		t.Fatalf("failed to create workspace: %v", err)
	}
	defer cleanup()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// Attempt to connect to an external IP via python socket
	code := `import socket
s = socket.socket()
s.settimeout(2.0)
s.connect(('8.8.8.8', 53))
`
	res, err := sb.Execute(ctx, wsDir, []string{"python3", "-c", code})
	if err != nil {
		t.Fatalf("sandbox execution error: %v", err)
	}

	if res.Success {
		t.Fatalf("expected network connection to fail under --unshare-net, but it succeeded")
	}

	lowerStderr := strings.ToLower(res.Stderr)
	if !strings.Contains(lowerStderr, "unreachable") && !strings.Contains(lowerStderr, "oserror") && !strings.Contains(lowerStderr, "failed") {
		t.Logf("network failure recorded: %s", res.Stderr)
	}
}

func TestSandboxReadOnlyFileSystem(t *testing.T) {
	sb := sandbox.New(sandbox.Config{})

	wsDir, cleanup, err := sb.CreateWorkspace()
	if err != nil {
		t.Fatalf("failed to create workspace: %v", err)
	}
	defer cleanup()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// Attempt to write to /usr
	code := `open('/usr/cannot_write.txt', 'w').write('fail')`
	res, err := sb.Execute(ctx, wsDir, []string{"python3", "-c", code})
	if err != nil {
		t.Fatalf("sandbox execution error: %v", err)
	}

	if res.Success {
		t.Fatalf("expected write to /usr to fail on read-only mount, but succeeded")
	}

	if !strings.Contains(res.Stderr, "Read-only file system") {
		t.Errorf("expected 'Read-only file system' error, got: %s", res.Stderr)
	}
}

func TestSandboxTimeoutEnforcement(t *testing.T) {
	sb := sandbox.New(sandbox.Config{})

	wsDir, cleanup, err := sb.CreateWorkspace()
	if err != nil {
		t.Fatalf("failed to create workspace: %v", err)
	}
	defer cleanup()

	ctx := context.Background()

	start := time.Now()
	res, err := sb.Run(ctx, sandbox.ExecOptions{
		Command:      []string{"sleep", "5"},
		Timeout:      1 * time.Second,
		WorkspaceDir: wsDir,
	})
	duration := time.Since(start)

	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if res.Success {
		t.Fatalf("expected command to fail due to timeout, but succeeded")
	}

	if !res.TimedOut {
		t.Errorf("expected res.TimedOut to be true")
	}

	if duration > 2500*time.Millisecond {
		t.Errorf("expected process to be killed in ~1s, took %v", duration)
	}
}

func TestSandboxMemoryLimitEnforcement(t *testing.T) {
	sb := sandbox.New(sandbox.Config{})

	wsDir, cleanup, err := sb.CreateWorkspace()
	if err != nil {
		t.Fatalf("failed to create workspace: %v", err)
	}
	defer cleanup()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// Python script attempting to allocate 300MB (exceeding 256MB limit)
	code := `x = 'a' * (300 * 1024 * 1024)`
	res, err := sb.Execute(ctx, wsDir, []string{"python3", "-c", code})
	if err != nil {
		t.Fatalf("sandbox execution error: %v", err)
	}

	if res.Success {
		t.Fatalf("expected 300MB allocation to fail under 256MB prlimit, but succeeded")
	}

	// Should trigger MemoryError or non-zero exit code
	if !strings.Contains(res.Stderr, "MemoryError") && res.ExitCode == 0 {
		t.Errorf("expected MemoryError or non-zero exit code, got exit %d, stderr: %s", res.ExitCode, res.Stderr)
	}
}

func TestSandboxAsymmetricCompileVsExecuteLimits(t *testing.T) {
	sb := sandbox.New(sandbox.Config{})

	wsDir, cleanup, err := sb.CreateWorkspace()
	if err != nil {
		t.Fatalf("failed to create workspace: %v", err)
	}
	defer cleanup()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	// 300MB allocation in Compile phase should succeed because memory is uncapped
	code := `x = 'a' * (300 * 1024 * 1024); print('compile ok')`
	res, err := sb.Compile(ctx, wsDir, []string{"python3", "-c", code})
	if err != nil {
		t.Fatalf("sandbox compile error: %v", err)
	}

	if !res.Success {
		t.Fatalf("expected compile step to succeed with uncapped virtual memory, got stderr: %s", res.Stderr)
	}
	if strings.TrimSpace(res.Stdout) != "compile ok" {
		t.Errorf("expected 'compile ok', got %q", res.Stdout)
	}
}

func TestSandboxOutputCapping(t *testing.T) {
	sb := sandbox.New(sandbox.Config{})

	wsDir, cleanup, err := sb.CreateWorkspace()
	if err != nil {
		t.Fatalf("failed to create workspace: %v", err)
	}
	defer cleanup()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// Script generating 200KB of stdout
	code := `import sys; sys.stdout.write('A' * (200 * 1024))`
	res, err := sb.Run(ctx, sandbox.ExecOptions{
		Command:        []string{"python3", "-c", code},
		Timeout:        3 * time.Second,
		MaxOutputBytes: 64 * 1024,
		WorkspaceDir:   wsDir,
	})
	if err != nil {
		t.Fatalf("sandbox execution error: %v", err)
	}

	if !res.Success {
		t.Fatalf("expected command to succeed, stderr: %s", res.Stderr)
	}

	if len(res.Stdout) != 64*1024 {
		t.Errorf("expected stdout to be capped at 65536 bytes, got %d", len(res.Stdout))
	}
}

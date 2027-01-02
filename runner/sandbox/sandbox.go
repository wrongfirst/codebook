package sandbox

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

const (
	DefaultCompileTimeout = 10 * time.Second
	DefaultExecuteTimeout = 5 * time.Second
	DefaultMemoryLimit    = 256 * 1024 * 1024 // 256 MB
	DefaultCPULimit       = 5                // 5 seconds CPU time
	DefaultMaxOutputBytes = 64 * 1024        // 64 KB
)

// Config holds global configuration for the sandbox runner.
type Config struct {
	BwrapPath   string
	PrlimitPath string
	BaseTempDir string
}

// ExecOptions specifies per-execution options.
type ExecOptions struct {
	Command        []string
	Timeout        time.Duration
	MemoryLimit    int64 // bytes; if > 0 prlimit --as is applied
	CPULimit       int   // seconds; if > 0 prlimit --cpu is applied
	MaxOutputBytes int64 // maximum output bytes captured for stdout/stderr
	WorkspaceDir   string
	Env            map[string]string
}

// ExecResult contains execution outputs and metrics.
type ExecResult struct {
	Success    bool
	ExitCode   int
	Stdout     string
	Stderr     string
	DurationMs int64
	TimedOut   bool
}

// limitedBuffer captures up to limit bytes, while silently discarding
// excess bytes so child processes writing large outputs do not block.
type limitedBuffer struct {
	limit int
	buf   bytes.Buffer
	total int
}

func (l *limitedBuffer) Write(p []byte) (n int, err error) {
	n = len(p)
	l.total += n
	remain := l.limit - l.buf.Len()
	if remain > 0 {
		if len(p) > remain {
			l.buf.Write(p[:remain])
		} else {
			l.buf.Write(p)
		}
	}
	return n, nil
}

func (l *limitedBuffer) String() string {
	return l.buf.String()
}

// Sandbox manages isolated process execution inside Bubblewrap.
type Sandbox struct {
	config Config
	cgroup cgroupManager
}

// New creates a new Sandbox instance with resolved defaults.
func New(cfg Config) *Sandbox {
	if cfg.BwrapPath == "" {
		cfg.BwrapPath = "bwrap"
	}
	if cfg.PrlimitPath == "" {
		cfg.PrlimitPath = "prlimit"
	}
	if cfg.BaseTempDir == "" {
		cfg.BaseTempDir = "/tmp/runner"
	}
	return &Sandbox{config: cfg}
}

// CreateWorkspace allocates an ephemeral workspace directory and returns
// its path and a cleanup function to remove it after use.
func (s *Sandbox) CreateWorkspace() (string, func(), error) {
	if err := os.MkdirAll(s.config.BaseTempDir, 0755); err != nil {
		return "", nil, fmt.Errorf("failed to create base temp dir %s: %w", s.config.BaseTempDir, err)
	}

	randomBytes := make([]byte, 16)
	if _, err := rand.Read(randomBytes); err != nil {
		return "", nil, fmt.Errorf("failed to generate workspace id: %w", err)
	}
	uuidStr := hex.EncodeToString(randomBytes)
	wsDir := filepath.Join(s.config.BaseTempDir, uuidStr)

	if err := os.MkdirAll(wsDir, 0755); err != nil {
		return "", nil, fmt.Errorf("failed to create workspace dir %s: %w", wsDir, err)
	}

	cleanup := func() {
		_ = os.RemoveAll(wsDir)
	}

	return wsDir, cleanup, nil
}

// buildBwrapArgs constructs Bubblewrap CLI arguments for isolating commands.
func (s *Sandbox) buildBwrapArgs(workspaceDir string, env map[string]string, command []string) []string {
	args := []string{
		"--unshare-all",
		"--unshare-net",
		"--die-with-parent",
		"--ro-bind", "/usr", "/usr",
		"--ro-bind-try", "/bin", "/bin",
		"--ro-bind-try", "/lib", "/lib",
		"--ro-bind-try", "/lib64", "/lib64",
		"--ro-bind-try", "/etc/alternatives", "/etc/alternatives",
		"--ro-bind-try", "/etc/ld.so.cache", "/etc/ld.so.cache",
		"--ro-bind-try", "/home/linuxbrew/.linuxbrew", "/home/linuxbrew/.linuxbrew",
		"--proc", "/proc",
		"--dev", "/dev",
		"--tmpfs", "/tmp",
		"--bind", workspaceDir, "/workspace",
		"--chdir", "/workspace",
		"--clearenv",
		"--setenv", "PATH", "/home/linuxbrew/.linuxbrew/bin:/usr/local/bin:/usr/bin:/bin",
		"--setenv", "HOME", "/tmp",
		"--setenv", "TMPDIR", "/tmp",
		"--setenv", "GOCACHE", "/tmp/gocache",
		"--setenv", "LANG", "C.UTF-8",
		"--setenv", "GODEBUG", "madvdontneed=1",
	}

	for k, v := range env {
		args = append(args, "--setenv", k, v)
	}

	args = append(args, "--")
	args = append(args, command...)
	return args
}

// Run executes a command inside the bubblewrap sandbox with configured limits.
func (s *Sandbox) Run(ctx context.Context, opts ExecOptions) (*ExecResult, error) {
	if len(opts.Command) == 0 {
		return nil, errors.New("command cannot be empty")
	}

	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = DefaultExecuteTimeout
	}

	execCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	bwrapArgs := s.buildBwrapArgs(opts.WorkspaceDir, opts.Env, opts.Command)

	// Prefer per-job cgroups v2 (physical RAM cap) when running under a
	// delegated systemd cgroup; fall back to prlimit --as otherwise.
	cgroupFD := -1
	var cgroupCleanup func()
	if opts.MemoryLimit > 0 {
		var err error
		cgroupFD, cgroupCleanup, err = s.cgroup.createJob(opts.MemoryLimit, DefaultPidsLimit)
		if err != nil {
			return nil, err
		}
		if cgroupCleanup != nil {
			defer cgroupCleanup()
		}
	}

	var binary string
	var fullArgs []string

	usePrlimitAS := opts.MemoryLimit > 0 && cgroupFD < 0
	if usePrlimitAS || opts.CPULimit > 0 {
		binary = s.config.PrlimitPath
		if usePrlimitAS {
			fullArgs = append(fullArgs, "--as="+strconv.FormatInt(opts.MemoryLimit, 10))
		}
		if opts.CPULimit > 0 {
			fullArgs = append(fullArgs, "--cpu="+strconv.Itoa(opts.CPULimit))
		}
		fullArgs = append(fullArgs, s.config.BwrapPath)
		fullArgs = append(fullArgs, bwrapArgs...)
	} else {
		binary = s.config.BwrapPath
		fullArgs = bwrapArgs
	}

	cmd := exec.CommandContext(execCtx, binary, fullArgs...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if cgroupFD >= 0 {
		cmd.SysProcAttr.UseCgroupFD = true
		cmd.SysProcAttr.CgroupFD = cgroupFD
	}
	cmd.Cancel = func() error {
		if cmd.Process != nil {
			return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		}
		return nil
	}
	cmd.WaitDelay = 100 * time.Millisecond

	maxBytes := int(opts.MaxOutputBytes)
	if maxBytes <= 0 {
		maxBytes = DefaultMaxOutputBytes
	}

	stdoutBuf := &limitedBuffer{limit: maxBytes}
	stderrBuf := &limitedBuffer{limit: maxBytes}
	cmd.Stdout = stdoutBuf
	cmd.Stderr = stderrBuf

	start := time.Now()
	runErr := cmd.Run()
	durationMs := time.Since(start).Milliseconds()

	timedOut := execCtx.Err() == context.DeadlineExceeded

	res := &ExecResult{
		Stdout:     stdoutBuf.String(),
		Stderr:     stderrBuf.String(),
		DurationMs: durationMs,
		TimedOut:   timedOut,
	}

	if timedOut {
		res.Success = false
		res.ExitCode = -1
		if res.Stderr == "" {
			res.Stderr = "execution timed out"
		}
		return res, nil
	}

	if runErr != nil {
		res.Success = false
		var exitErr *exec.ExitError
		if errors.As(runErr, &exitErr) {
			res.ExitCode = exitErr.ExitCode()
		} else {
			res.ExitCode = -1
			if res.Stderr == "" {
				res.Stderr = runErr.Error()
			}
		}
		return res, nil
	}

	res.Success = true
	res.ExitCode = 0
	return res, nil
}

// Compile executes a build step with 10s timeout and uncapped virtual memory.
func (s *Sandbox) Compile(ctx context.Context, workspaceDir string, cmd []string) (*ExecResult, error) {
	return s.CompileWithEnv(ctx, workspaceDir, cmd, nil)
}

// CompileWithEnv executes a build step with custom environment variables.
func (s *Sandbox) CompileWithEnv(ctx context.Context, workspaceDir string, cmd []string, env map[string]string) (*ExecResult, error) {
	return s.Run(ctx, ExecOptions{
		Command:        cmd,
		Timeout:        DefaultCompileTimeout,
		MemoryLimit:    0, // Uncapped virtual memory for compilers
		CPULimit:       0,
		MaxOutputBytes: DefaultMaxOutputBytes,
		WorkspaceDir:   workspaceDir,
		Env:            env,
	})
}

// Execute executes untrusted user binary with default limits.
func (s *Sandbox) Execute(ctx context.Context, workspaceDir string, cmd []string) (*ExecResult, error) {
	return s.ExecuteWithOptions(ctx, workspaceDir, cmd, DefaultMemoryLimit, DefaultCPULimit, nil)
}

// ExecuteWithOptions executes untrusted user binary with custom memory and cpu limits and env vars.
func (s *Sandbox) ExecuteWithOptions(ctx context.Context, workspaceDir string, cmd []string, memLimit int64, cpuLimit int, env map[string]string) (*ExecResult, error) {
	if memLimit <= 0 {
		memLimit = DefaultMemoryLimit
	}
	if cpuLimit <= 0 {
		cpuLimit = DefaultCPULimit
	}
	return s.Run(ctx, ExecOptions{
		Command:        cmd,
		Timeout:        DefaultExecuteTimeout,
		MemoryLimit:    memLimit,
		CPULimit:       cpuLimit,
		MaxOutputBytes: DefaultMaxOutputBytes,
		WorkspaceDir:   workspaceDir,
		Env:            env,
	})
}

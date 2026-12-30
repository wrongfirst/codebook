package sandbox

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const DefaultPidsLimit = 64

// cgroupManager manages per-job cgroups v2 under a systemd-delegated cgroup
// (Delegate=memory pids cpu) so untrusted executions are capped by physical
// RAM (memory.max) rather than virtual address space (RLIMIT_AS).
type cgroupManager struct {
	once      sync.Once
	jobsDir   string
	available bool
	hasPids   bool
}

func (m *cgroupManager) init() {
	relPath, err := currentCgroupV2Path()
	if err != nil || relPath == "" || relPath == "/" {
		return
	}

	baseDir := filepath.Join("/sys/fs/cgroup", strings.TrimPrefix(relPath, "/"))
	controllersBytes, err := os.ReadFile(filepath.Join(baseDir, "cgroup.controllers"))
	if err != nil {
		return
	}
	controllers := strings.Fields(string(controllersBytes))
	hasMemory := false
	hasPids := false
	for _, c := range controllers {
		if c == "memory" {
			hasMemory = true
		} else if c == "pids" {
			hasPids = true
		}
	}
	if !hasMemory {
		return
	}

	// Cgroups v2 "no internal processes" rule: move this daemon into a leaf
	// sub-cgroup before enabling controllers in baseDir/cgroup.subtree_control.
	daemonDir := filepath.Join(baseDir, "runner-daemon")
	if err := os.MkdirAll(daemonDir, 0755); err != nil {
		return
	}
	if err := os.WriteFile(filepath.Join(daemonDir, "cgroup.procs"), []byte(strconv.Itoa(os.Getpid())), 0644); err != nil {
		return
	}

	subtreeSpec := "+memory"
	if hasPids {
		subtreeSpec += " +pids"
	}
	if err := os.WriteFile(filepath.Join(baseDir, "cgroup.subtree_control"), []byte(subtreeSpec), 0644); err != nil {
		return
	}

	jobsDir := filepath.Join(baseDir, "jobs")
	if err := os.MkdirAll(jobsDir, 0755); err != nil {
		return
	}
	if err := os.WriteFile(filepath.Join(jobsDir, "cgroup.subtree_control"), []byte(subtreeSpec), 0644); err != nil {
		return
	}

	m.jobsDir = jobsDir
	m.hasPids = hasPids
	m.available = true
}

func currentCgroupV2Path() (string, error) {
	data, err := os.ReadFile("/proc/self/cgroup")
	if err != nil {
		return "", err
	}
	for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
		if strings.HasPrefix(line, "0::") {
			return strings.TrimPrefix(line, "0::"), nil
		}
	}
	return "", fmt.Errorf("cgroup v2 entry not found in /proc/self/cgroup")
}

// createJob creates an isolated child cgroup with physical memory and PID limits.
// If cgroups v2 delegation is unavailable, it returns (-1, nil, nil) so the caller
// can fall back to prlimit --as.
func (m *cgroupManager) createJob(memLimit int64, pidsLimit int) (int, func(), error) {
	m.once.Do(m.init)
	if !m.available {
		return -1, nil, nil
	}

	var rnd [8]byte
	if _, err := rand.Read(rnd[:]); err != nil {
		return -1, nil, fmt.Errorf("failed to generate cgroup id: %w", err)
	}
	jobDir := filepath.Join(m.jobsDir, "job-"+hex.EncodeToString(rnd[:]))
	if err := os.Mkdir(jobDir, 0755); err != nil {
		return -1, nil, fmt.Errorf("failed to create job cgroup: %w", err)
	}

	if memLimit > 0 {
		if err := os.WriteFile(filepath.Join(jobDir, "memory.max"), []byte(strconv.FormatInt(memLimit, 10)), 0644); err != nil {
			_ = os.Remove(jobDir)
			return -1, nil, fmt.Errorf("failed to set memory.max: %w", err)
		}
		// Disable swap for the job so memory.max is a strict physical RAM cap.
		_ = os.WriteFile(filepath.Join(jobDir, "memory.swap.max"), []byte("0"), 0644)
	}

	if m.hasPids && pidsLimit > 0 {
		_ = os.WriteFile(filepath.Join(jobDir, "pids.max"), []byte(strconv.Itoa(pidsLimit)), 0644)
	}

	fd, err := syscall.Open(jobDir, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_CLOEXEC, 0)
	if err != nil {
		_ = os.Remove(jobDir)
		return -1, nil, fmt.Errorf("failed to open job cgroup fd: %w", err)
	}

	cleanup := func() {
		_ = syscall.Close(fd)
		// Ensure all processes in the cgroup are terminated before rmdir.
		_ = os.WriteFile(filepath.Join(jobDir, "cgroup.kill"), []byte("1"), 0644)
		for i := 0; i < 10; i++ {
			if err := os.Remove(jobDir); err == nil || os.IsNotExist(err) {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
	}

	return fd, cleanup, nil
}

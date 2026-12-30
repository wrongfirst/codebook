package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"runner/sandbox"
)

// ServerConfig configures the runner HTTP server.
type ServerConfig struct {
	Secret         string
	MaxSlots       int
	MaxWorkers     int
	Sandbox        *sandbox.Sandbox
	Version        string
	RateLimit      RateLimiterConfig
	CacheEnabled   bool
	CacheDir       string
	CacheMaxSizeMB int
}

// Server handles HTTP API requests for the code execution runner daemon.
type Server struct {
	secret        string
	maxWorkers    int
	semaphore     chan struct{}
	sandbox       *sandbox.Sandbox
	version       string
	limiter       *RateLimiter
	healthLimiter *RateLimiter
	cache         *BinaryCache
	mux           *http.ServeMux
}

// HealthResponse represents the payload returned by GET /api/v1/health.
type HealthResponse struct {
	Status             string           `json:"status"`
	Version            string           `json:"version"`
	SupportedLanguages []string         `json:"supportedLanguages"`
	ActiveSlots        int              `json:"activeSlots"`
	MaxSlots           int              `json:"maxSlots"`
	ActiveWorkers      int              `json:"activeWorkers"`
	MaxWorkers         int              `json:"maxWorkers"`
	Cache              CacheStats       `json:"cache"`
	RateLimit          RateLimitMetrics `json:"rateLimit"`
}

// ExecuteRequest represents the payload accepted by POST /api/v1/execute.
type ExecuteRequest struct {
	Language string `json:"language"`
	UserCode string `json:"userCode"`
	TestCode string `json:"testCode"`
}

// ExecuteResponse represents the buffered execution result.
type ExecuteResponse struct {
	Success    bool    `json:"success"`
	Output     string  `json:"output"`
	Error      *string `json:"error"`
	DurationMs int64   `json:"durationMs"`
}

// NewServer initializes a new Server with route handlers, concurrency limits, rate limiting, and caching.
func NewServer(cfg ServerConfig) *Server {
	workers := cfg.MaxSlots
	if workers <= 0 {
		workers = cfg.MaxWorkers
	}
	if workers <= 0 {
		workers = runtime.NumCPU()
	}

	version := cfg.Version
	if version == "" {
		version = "1.0.0"
	}

	sb := cfg.Sandbox
	if sb == nil {
		sb = sandbox.New(sandbox.Config{})
	}

	limiter := NewRateLimiter(cfg.RateLimit)
	healthLimiter := NewRateLimiter(RateLimiterConfig{
		GlobalRPS:   10,
		GlobalBurst: 10,
		ClientRPS:   2,
		ClientBurst: 5,
	})

	cacheDir := cfg.CacheDir
	if cacheDir == "" {
		cacheDir = "/tmp/runner/cache"
	}
	maxSizeBytes := int64(cfg.CacheMaxSizeMB) * 1024 * 1024
	if maxSizeBytes <= 0 {
		maxSizeBytes = 500 * 1024 * 1024
	}
	cache := NewBinaryCache(cacheDir, maxSizeBytes, cfg.CacheEnabled)

	s := &Server{
		secret:        cfg.Secret,
		maxWorkers:    workers,
		semaphore:     make(chan struct{}, workers),
		sandbox:       sb,
		version:       version,
		limiter:       limiter,
		healthLimiter: healthLimiter,
		cache:         cache,
		mux:           http.NewServeMux(),
	}

	s.routes()
	return s
}

// Close cleans up server resources such as background tickers.
func (s *Server) Close() {
	if s.limiter != nil {
		s.limiter.Close()
	}
	if s.healthLimiter != nil {
		s.healthLimiter.Close()
	}
}

// Handler returns the HTTP handler for the server.
func (s *Server) Handler() http.Handler {
	return s.mux
}

func (s *Server) routes() {
	s.mux.HandleFunc("/api/v1/health", s.handleHealth)
	s.mux.HandleFunc("/api/v1/execute", s.handleExecute)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	if s.healthLimiter != nil {
		clientID := ExtractClientID(r)
		if !s.healthLimiter.AllowClient(clientID) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(http.StatusTooManyRequests)
			_ = json.NewEncoder(w).Encode(map[string]string{
				"error": "Rate limit exceeded. Please wait a moment before trying again.",
			})
			return
		}
	}

	var cacheStats CacheStats
	if s.cache != nil {
		cacheStats = s.cache.Stats()
	}

	var rateLimitStats RateLimitMetrics
	if s.limiter != nil {
		rateLimitStats = s.limiter.Metrics()
	}

	resp := HealthResponse{
		Status:             "ok",
		Version:            s.version,
		SupportedLanguages: GetSupportedLanguageIDs(),
		ActiveSlots:        len(s.semaphore),
		MaxSlots:           s.maxWorkers,
		ActiveWorkers:      len(s.semaphore),
		MaxWorkers:         s.maxWorkers,
		Cache:              cacheStats,
		RateLimit:          rateLimitStats,
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func (s *Server) handleExecute(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	// 1. Auth check
	if s.secret != "" {
		incomingSecret := r.Header.Get("X-Runner-Secret")
		if incomingSecret == "" || incomingSecret != s.secret {
			log.Printf("[runner] exec rejected status=401 reason=unauthorized")
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "Unauthorized"})
			return
		}
	}

	// 2. Admission Rate Limiting (Fast reject before acquiring execution slot)
	if s.limiter != nil {
		clientID := ExtractClientID(r)
		if !s.limiter.AllowClient(clientID) {
			log.Printf("[runner] exec rejected status=429 reason=rate_limit client=%s", clientID)
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(http.StatusTooManyRequests)
			_ = json.NewEncoder(w).Encode(map[string]string{
				"error": "Rate limit exceeded. Please wait a moment before trying again.",
			})
			return
		}
	}

	// 3. Decode payload
	var req ExecuteRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "Invalid request body"})
		return
	}

	// 4. Validate language
	langKey := strings.ToLower(strings.TrimSpace(req.Language))
	langConfig, ok := SupportedLanguages[langKey]
	if !ok {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": fmt.Sprintf("Unsupported language: %s", req.Language)})
		return
	}

	// 5. Concurrency slot acquisition
	select {
	case s.semaphore <- struct{}{}:
		defer func() { <-s.semaphore }()
	case <-r.Context().Done():
		http.Error(w, "Request cancelled", http.StatusRequestTimeout)
		return
	}

	// 6. Execute code inside sandbox
	startTotal := time.Now()

	wsDir, cleanup, err := s.sandbox.CreateWorkspace()
	if err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": fmt.Sprintf("Failed to initialize workspace: %v", err)})
		return
	}
	defer cleanup()

	// Inject harness for Go if needed
	if langKey == "go" {
		harnessPath := filepath.Join(wsDir, "harness.go")
		if err := os.WriteFile(harnessPath, []byte(GoHarness), 0644); err != nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusInternalServerError)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": fmt.Sprintf("Failed to write harness: %v", err)})
			return
		}
	}

	// Prepare and write source code
	sourceContent := PrepareSourceCode(langKey, req.UserCode, req.TestCode)
	sourceFilePath := filepath.Join(wsDir, langConfig.SourceFile)
	if err := os.WriteFile(sourceFilePath, []byte(sourceContent), 0644); err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": fmt.Sprintf("Failed to write source file: %v", err)})
		return
	}

	// Phase 1: Compilation / Binary Caching
	cacheHit := false
	isCompiled := IsCompiledLanguage(langKey) && len(langConfig.CompileCmd) > 0
	if isCompiled && s.cache != nil && s.cache.Enabled() {
		var cacheKey string
		if langKey == "go" {
			cacheKey = ComputeCacheKey(s.version, langKey, langConfig.CompileCmd, sourceContent, GoHarness)
		} else {
			cacheKey = ComputeCacheKey(s.version, langKey, langConfig.CompileCmd, sourceContent)
		}

		targetBinaryPath := filepath.Join(wsDir, "app")
		hit, _ := s.cache.Get(cacheKey, targetBinaryPath)
		cacheHit = hit
		if !hit {
			// Cache miss: Singleflight compilation to coordinate concurrent identical builds
			type compileOutcome struct {
				res *sandbox.ExecResult
				err error
			}
			rawOutcome, _ := s.cache.DoSingleflight(cacheKey, func() (interface{}, error) {
				// Double-check if another in-flight compile just completed and cached
				if s.cache.Has(cacheKey) {
					return &compileOutcome{res: &sandbox.ExecResult{Success: true}}, nil
				}

				// Decouple compilation context from incoming request so cancellation
				// of one client does not abort the shared build for concurrent waiters.
				compileCtx, compileCancel := context.WithTimeout(context.Background(), 10*time.Second)
				defer compileCancel()

				compileRes, compileErr := s.sandbox.CompileWithEnv(compileCtx, wsDir, langConfig.CompileCmd, langConfig.Env)
				if compileErr == nil && compileRes != nil && compileRes.Success {
					_ = s.cache.Put(cacheKey, filepath.Join(wsDir, "app"))
				}
				return &compileOutcome{res: compileRes, err: compileErr}, nil
			})

			outcome := rawOutcome.(*compileOutcome)
			if outcome.err != nil || outcome.res == nil || !outcome.res.Success {
				errMsg := "compilation failed"
				if outcome.res != nil && strings.TrimSpace(outcome.res.Stderr) != "" {
					errMsg = outcome.res.Stderr
				} else if outcome.err != nil {
					errMsg = outcome.err.Error()
				}

				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusOK)
				_ = json.NewEncoder(w).Encode(ExecuteResponse{
					Success:    false,
					Output:     "",
					Error:      &errMsg,
					DurationMs: time.Since(startTotal).Milliseconds(),
				})
				return
			}

			// Ensure binary exists in current workspace (for singleflight followers)
			if _, statErr := os.Stat(targetBinaryPath); os.IsNotExist(statErr) {
				_, _ = s.cache.Get(cacheKey, targetBinaryPath)
			}
		}
	} else if len(langConfig.CompileCmd) > 0 {
		// Standard uncached compilation
		compileRes, err := s.sandbox.CompileWithEnv(r.Context(), wsDir, langConfig.CompileCmd, langConfig.Env)
		if err != nil || !compileRes.Success {
			errMsg := "compilation failed"
			if compileRes != nil && strings.TrimSpace(compileRes.Stderr) != "" {
				errMsg = compileRes.Stderr
			} else if err != nil {
				errMsg = err.Error()
			}

			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			_ = json.NewEncoder(w).Encode(ExecuteResponse{
				Success:    false,
				Output:     "",
				Error:      &errMsg,
				DurationMs: time.Since(startTotal).Milliseconds(),
			})
			return
		}
	}

	// Phase 2: Execute untrusted user code
	memLimit := langConfig.MemoryLimit
	if memLimit <= 0 {
		memLimit = sandbox.DefaultMemoryLimit
	}
	execRes, err := s.sandbox.ExecuteWithOptions(r.Context(), wsDir, langConfig.RunCmd, memLimit, sandbox.DefaultCPULimit, langConfig.Env)
	totalDuration := time.Since(startTotal).Milliseconds()

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)

	if err != nil {
		errMsg := err.Error()
		log.Printf("[runner] exec lang=%s ok=false duration_ms=%d cache_hit=%v phase=run_err", langKey, totalDuration, cacheHit)
		_ = json.NewEncoder(w).Encode(ExecuteResponse{
			Success:    false,
			Output:     "",
			Error:      &errMsg,
			DurationMs: totalDuration,
		})
		return
	}

	if !execRes.Success {
		errMsg := strings.TrimSpace(execRes.Stderr)
		if errMsg == "" {
			errMsg = fmt.Sprintf("Process exited with code %d", execRes.ExitCode)
		}
		log.Printf("[runner] exec lang=%s ok=false exit=%d duration_ms=%d cache_hit=%v", langKey, execRes.ExitCode, totalDuration, cacheHit)
		_ = json.NewEncoder(w).Encode(ExecuteResponse{
			Success:    false,
			Output:     execRes.Stdout,
			Error:      &errMsg,
			DurationMs: totalDuration,
		})
		return
	}

	log.Printf("[runner] exec lang=%s ok=true duration_ms=%d cache_hit=%v", langKey, totalDuration, cacheHit)
	_ = json.NewEncoder(w).Encode(ExecuteResponse{
		Success:    true,
		Output:     execRes.Stdout,
		Error:      nil,
		DurationMs: totalDuration,
	})
}

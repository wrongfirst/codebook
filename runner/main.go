package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"strconv"
	"syscall"
	"time"

	"runner/sandbox"
)

func getEnvOrDefault(key, fallback string) string {
	if val := os.Getenv(key); val != "" {
		return val
	}
	return fallback
}

func getEnvIntOrDefault(key string, fallback int) int {
	if val := os.Getenv(key); val != "" {
		if i, err := strconv.Atoi(val); err == nil && i > 0 {
			return i
		}
	}
	return fallback
}

func getEnvFloatOrDefault(key string, fallback float64) float64 {
	if val := os.Getenv(key); val != "" {
		if f, err := strconv.ParseFloat(val, 64); err == nil && f >= 0 {
			return f
		}
	}
	return fallback
}

func getEnvBoolOrDefault(key string, fallback bool) bool {
	if val := os.Getenv(key); val != "" {
		if b, err := strconv.ParseBool(val); err == nil {
			return b
		}
	}
	return fallback
}

func main() {
	defaultPort := getEnvOrDefault("PORT", "8080")
	defaultSecret := getEnvOrDefault("RUNNER_SECRET", "")
	defaultSlots := getEnvIntOrDefault("MAX_SLOTS", 0)
	if defaultSlots == 0 {
		defaultSlots = getEnvIntOrDefault("MAX_WORKERS", runtime.NumCPU())
	}
	defaultBwrap := getEnvOrDefault("BWRAP_PATH", "bwrap")
	defaultPrlimit := getEnvOrDefault("PRLIMIT_PATH", "prlimit")
	defaultTempDir := getEnvOrDefault("TEMP_DIR", "/tmp/runner")

	defaultRateLimitGlobalRPS := getEnvFloatOrDefault("RATE_LIMIT_GLOBAL_RPS", 30)
	defaultRateLimitGlobalBurst := getEnvIntOrDefault("RATE_LIMIT_GLOBAL_BURST", 10)
	defaultRateLimitClientRPS := getEnvFloatOrDefault("RATE_LIMIT_CLIENT_RPS", 5)
	defaultRateLimitClientBurst := getEnvIntOrDefault("RATE_LIMIT_CLIENT_BURST", 3)
	defaultCacheEnabled := getEnvBoolOrDefault("CACHE_ENABLED", true)
	defaultCacheDir := getEnvOrDefault("CACHE_DIR", "/tmp/runner/cache")
	defaultCacheMaxSizeMB := getEnvIntOrDefault("CACHE_MAX_SIZE_MB", 500)

	port := flag.String("port", defaultPort, "Port to listen on")
	secret := flag.String("secret", defaultSecret, "Shared secret for X-Runner-Secret authentication")
	maxSlots := flag.Int("max-slots", defaultSlots, "Maximum concurrent execution slots")
	maxWorkers := flag.Int("max-workers", 0, "Deprecated: alias for -max-slots")
	bwrapPath := flag.String("bwrap", defaultBwrap, "Path to bubblewrap binary")
	prlimitPath := flag.String("prlimit", defaultPrlimit, "Path to prlimit binary")
	tempDir := flag.String("temp-dir", defaultTempDir, "Directory for ephemeral workspaces")

	rateLimitGlobalRPS := flag.Float64("rate-limit-global-rps", defaultRateLimitGlobalRPS, "Max global requests per second (0 to disable)")
	rateLimitGlobalBurst := flag.Int("rate-limit-global-burst", defaultRateLimitGlobalBurst, "Max global burst capacity")
	rateLimitClientRPS := flag.Float64("rate-limit-client-rps", defaultRateLimitClientRPS, "Max requests per second per client (0 to disable)")
	rateLimitClientBurst := flag.Int("rate-limit-client-burst", defaultRateLimitClientBurst, "Max burst per client")
	cacheEnabled := flag.Bool("cache-enabled", defaultCacheEnabled, "Enable compiled binary caching")
	cacheDir := flag.String("cache-dir", defaultCacheDir, "Directory for caching compiled binaries")
	cacheMaxSizeMB := flag.Int("cache-max-size-mb", defaultCacheMaxSizeMB, "Max cache storage limit in megabytes")

	flag.Parse()

	slotCount := *maxSlots
	if *maxWorkers > 0 && *maxSlots == defaultSlots {
		slotCount = *maxWorkers
	}

	sb := sandbox.New(sandbox.Config{
		BwrapPath:   *bwrapPath,
		PrlimitPath: *prlimitPath,
		BaseTempDir: *tempDir,
	})

	srv := NewServer(ServerConfig{
		Secret:     *secret,
		MaxSlots:   slotCount,
		MaxWorkers: slotCount,
		Sandbox:    sb,
		Version:    "1.0.0",
		RateLimit: RateLimiterConfig{
			GlobalRPS:   *rateLimitGlobalRPS,
			GlobalBurst: *rateLimitGlobalBurst,
			ClientRPS:   *rateLimitClientRPS,
			ClientBurst: *rateLimitClientBurst,
		},
		CacheEnabled:   *cacheEnabled,
		CacheDir:       *cacheDir,
		CacheMaxSizeMB: *cacheMaxSizeMB,
	})
	defer srv.Close()

	httpServer := &http.Server{
		Addr:         ":" + *port,
		Handler:      srv.Handler(),
		ReadTimeout:  30 * time.Second,
		WriteTimeout: 30 * time.Second,
	}

	// Graceful shutdown handling
	stopChan := make(chan os.Signal, 1)
	signal.Notify(stopChan, os.Interrupt, syscall.SIGTERM)

	go func() {
		log.Printf("[runner] starting daemon on port %s (max execution slots: %d, version: 1.0.0)", *port, slotCount)
		if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("[runner] server failed: %v", err)
		}
	}()

	<-stopChan
	log.Printf("[runner] shutting down daemon...")

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	if err := httpServer.Shutdown(ctx); err != nil {
		log.Printf("[runner] forced shutdown: %v", err)
	}

	fmt.Println("[runner] shutdown complete")
}

package main

import (
	"math"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// TokenBucket implements a standard token bucket algorithm for rate limiting.
type TokenBucket struct {
	rate       float64
	capacity   float64
	tokens     float64
	lastUpdate time.Time
	mu         sync.Mutex
}

// NewTokenBucket creates a new TokenBucket with given rate (tokens/sec) and burst capacity.
func NewTokenBucket(rate float64, burst int) *TokenBucket {
	capVal := float64(burst)
	if capVal <= 0 {
		capVal = rate
	}
	if capVal <= 0 {
		capVal = 1
	}
	return &TokenBucket{
		rate:       rate,
		capacity:   capVal,
		tokens:     capVal,
		lastUpdate: time.Now(),
	}
}

// Allow attempts to consume 1 token. Returns true if allowed, false otherwise.
func (tb *TokenBucket) Allow() bool {
	return tb.AllowN(1.0)
}

// AllowN attempts to consume n tokens. Returns true if allowed, false otherwise.
func (tb *TokenBucket) AllowN(n float64) bool {
	return tb.AllowNAt(time.Now(), n)
}

// AllowNAt attempts to consume n tokens at the given timestamp. Returns true if allowed, false otherwise.
func (tb *TokenBucket) AllowNAt(now time.Time, n float64) bool {
	if tb == nil || tb.rate <= 0 {
		return true
	}

	tb.mu.Lock()
	defer tb.mu.Unlock()

	elapsed := now.Sub(tb.lastUpdate).Seconds()
	if elapsed > 0 {
		tb.tokens = math.Min(tb.capacity, tb.tokens+elapsed*tb.rate)
		tb.lastUpdate = now
	}

	if tb.tokens >= n {
		tb.tokens -= n
		return true
	}
	return false
}

// RefundN returns n tokens back to the bucket without exceeding capacity.
func (tb *TokenBucket) RefundN(n float64) {
	if tb == nil || tb.rate <= 0 || n <= 0 {
		return
	}

	tb.mu.Lock()
	defer tb.mu.Unlock()

	tb.tokens = math.Min(tb.capacity, tb.tokens+n)
}

// Refund returns 1 token back to the bucket.
func (tb *TokenBucket) Refund() {
	tb.RefundN(1.0)
}

// RateLimiterConfig configures admission and fair-share rate limiting.
type RateLimiterConfig struct {
	GlobalRPS   float64
	GlobalBurst int
	ClientRPS   float64
	ClientBurst int
	CleanupTTL  time.Duration
}

// RateLimitMetrics represents observability data for the rate limiter.
type RateLimitMetrics struct {
	GlobalRPS     float64 `json:"globalRps"`
	RejectedTotal int64   `json:"rejectedTotal"`
}

type clientEntry struct {
	bucket     *TokenBucket
	lastAccess time.Time
}

// RateLimiter coordinates global and per-client token buckets.
type RateLimiter struct {
	cfg           RateLimiterConfig
	globalBucket  *TokenBucket
	clientsMu     sync.Mutex
	clients       map[string]*clientEntry
	rejectedTotal int64
	stopChan      chan struct{}
}

// NewRateLimiter instantiates a new RateLimiter.
func NewRateLimiter(cfg RateLimiterConfig) *RateLimiter {
	if cfg.CleanupTTL <= 0 {
		cfg.CleanupTTL = 10 * time.Minute
	}

	var gb *TokenBucket
	if cfg.GlobalRPS > 0 {
		gb = NewTokenBucket(cfg.GlobalRPS, cfg.GlobalBurst)
	}

	rl := &RateLimiter{
		cfg:          cfg,
		globalBucket: gb,
		clients:      make(map[string]*clientEntry),
		stopChan:     make(chan struct{}),
	}

	// Background TTL cleanup ticker
	interval := cfg.CleanupTTL / 2
	if interval < 100*time.Millisecond {
		interval = 100 * time.Millisecond
	}
	go rl.cleanupLoop(interval)

	return rl
}

func (rl *RateLimiter) cleanupLoop(interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-ticker.C:
			rl.Prune(rl.cfg.CleanupTTL)
		case <-rl.stopChan:
			return
		}
	}
}

// Close stops background routines.
func (rl *RateLimiter) Close() {
	select {
	case <-rl.stopChan:
		// already closed
	default:
		close(rl.stopChan)
	}
}

// GlobalRPS returns the configured global requests per second limit.
func (rl *RateLimiter) GlobalRPS() float64 {
	return rl.cfg.GlobalRPS
}

// RejectedTotal returns the total count of rejected requests.
func (rl *RateLimiter) RejectedTotal() int64 {
	return atomic.LoadInt64(&rl.rejectedTotal)
}

// ClientCount returns the number of active client buckets.
func (rl *RateLimiter) ClientCount() int {
	rl.clientsMu.Lock()
	defer rl.clientsMu.Unlock()
	return len(rl.clients)
}

// Prune removes client buckets that have been idle longer than ttl.
func (rl *RateLimiter) Prune(ttl time.Duration) {
	rl.clientsMu.Lock()
	defer rl.clientsMu.Unlock()

	now := time.Now()
	for id, entry := range rl.clients {
		if now.Sub(entry.lastAccess) > ttl {
			delete(rl.clients, id)
		}
	}
}

// Allow evaluates the global rate limit.
func (rl *RateLimiter) Allow() bool {
	return rl.AllowClient("")
}

// AllowClient evaluates both client and global rate limits.
// It checks and consumes from clientBucket FIRST. If client is rate limited,
// it returns false immediately without consuming a token from globalBucket.
// If client has tokens available, it consumes from globalBucket (refunding client if global fails).
func (rl *RateLimiter) AllowClient(clientID string) bool {
	var clientBucket *TokenBucket

	// 1. Check per-client limiter FIRST if configured and clientID provided
	if rl.cfg.ClientRPS > 0 && clientID != "" {
		rl.clientsMu.Lock()
		entry, exists := rl.clients[clientID]
		now := time.Now()
		if !exists {
			entry = &clientEntry{
				bucket:     NewTokenBucket(rl.cfg.ClientRPS, rl.cfg.ClientBurst),
				lastAccess: now,
			}
			rl.clients[clientID] = entry
		} else {
			entry.lastAccess = now
		}
		rl.clientsMu.Unlock()

		clientBucket = entry.bucket
		if !clientBucket.Allow() {
			atomic.AddInt64(&rl.rejectedTotal, 1)
			return false
		}
	}

	// 2. Client is within rate limit; check global limiter if configured
	if rl.globalBucket != nil {
		if !rl.globalBucket.Allow() {
			// Refund client token if global bucket rejects request
			if clientBucket != nil {
				clientBucket.Refund()
			}
			atomic.AddInt64(&rl.rejectedTotal, 1)
			return false
		}
	}

	return true
}

// Metrics returns the observability snapshot of the rate limiter.
func (rl *RateLimiter) Metrics() RateLimitMetrics {
	return RateLimitMetrics{
		GlobalRPS:     rl.GlobalRPS(),
		RejectedTotal: rl.RejectedTotal(),
	}
}

// ExtractClientID extracts a client identifier from headers or remote address.
// Authenticated user ID (X-User-Id) takes priority to differentiate Pro users behind tunnels.
func ExtractClientID(r *http.Request) string {
	if r == nil {
		return ""
	}

	// 1. X-User-Id takes priority for authenticated users
	if uid := strings.TrimSpace(r.Header.Get("X-User-Id")); uid != "" {
		return uid
	}

	// 2. X-Forwarded-For
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		parts := strings.Split(xff, ",")
		first := strings.TrimSpace(parts[0])
		if first != "" {
			return first
		}
	}

	// 3. Remote address (strip port)
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil && host != "" {
		return host
	}
	return strings.TrimSpace(r.RemoteAddr)
}

package main

import (
	"fmt"
	"net/http"
	"sync"
	"testing"
	"time"
)

func TestTokenBucket_BurstAndRefill(t *testing.T) {
	// 10 tokens per second, burst capacity 3
	tb := NewTokenBucket(10, 3)

	// Consume burst of 3
	for i := 0; i < 3; i++ {
		if !tb.Allow() {
			t.Fatalf("expected token %d to be allowed", i+1)
		}
	}

	// 4th should be rejected
	if tb.Allow() {
		t.Fatalf("expected 4th request to be rejected")
	}

	// Wait 100ms: at 10 tokens/sec, should refill ~1 token
	time.Sleep(110 * time.Millisecond)

	if !tb.Allow() {
		t.Fatalf("expected refilled token to be allowed")
	}

	// Immediate next should be rejected
	if tb.Allow() {
		t.Fatalf("expected immediate request after single token refill to be rejected")
	}
}

func TestTokenBucket_AllowN(t *testing.T) {
	tb := NewTokenBucket(10, 5)

	// Consume 3 tokens out of 5
	if !tb.AllowN(3) {
		t.Fatalf("expected 3 tokens to be consumed")
	}

	// Consume 3 tokens out of remaining 2 (should fail)
	if tb.AllowN(3) {
		t.Fatalf("expected 3 tokens to be rejected when only 2 remain")
	}

	// Consume remaining 2 tokens (should succeed)
	if !tb.AllowN(2) {
		t.Fatalf("expected 2 tokens to be consumed")
	}

	// Test AllowNAt with custom timestamp refill
	now := time.Now()
	tb.lastUpdate = now
	future := now.Add(500 * time.Millisecond) // +5 tokens at 10 tokens/sec
	if !tb.AllowNAt(future, 4) {
		t.Fatalf("expected 4 tokens allowed at future timestamp")
	}
	if tb.AllowNAt(future, 2) {
		t.Fatalf("expected 2 tokens rejected when only 1 remains")
	}
}

func TestRateLimiter_GlobalLimit(t *testing.T) {
	rl := NewRateLimiter(RateLimiterConfig{
		GlobalRPS:   10,
		GlobalBurst: 2,
		ClientRPS:   0,
		ClientBurst: 0,
	})
	defer rl.Close()

	if !rl.Allow() {
		t.Errorf("expected 1st request allowed")
	}
	if !rl.Allow() {
		t.Errorf("expected 2nd request allowed")
	}
	if rl.Allow() {
		t.Errorf("expected 3rd request rejected")
	}

	if rl.RejectedTotal() != 1 {
		t.Errorf("expected rejectedTotal == 1, got %d", rl.RejectedTotal())
	}
	if rl.GlobalRPS() != 10 {
		t.Errorf("expected globalRPS == 10, got %f", rl.GlobalRPS())
	}
}

func TestRateLimiter_ClientLimit(t *testing.T) {
	rl := NewRateLimiter(RateLimiterConfig{
		GlobalRPS:   100,
		GlobalBurst: 100,
		ClientRPS:   5,
		ClientBurst: 2,
	})
	defer rl.Close()

	// Client 1 burst
	if !rl.AllowClient("client-1") {
		t.Errorf("client-1 req 1 should be allowed")
	}
	if !rl.AllowClient("client-1") {
		t.Errorf("client-1 req 2 should be allowed")
	}
	if rl.AllowClient("client-1") {
		t.Errorf("client-1 req 3 should be rejected")
	}

	// Client 2 should be isolated and have its own burst
	if !rl.AllowClient("client-2") {
		t.Errorf("client-2 req 1 should be allowed")
	}
	if !rl.AllowClient("client-2") {
		t.Errorf("client-2 req 2 should be allowed")
	}
	if rl.AllowClient("client-2") {
		t.Errorf("client-2 req 3 should be rejected")
	}

	if rl.RejectedTotal() != 2 {
		t.Errorf("expected rejectedTotal == 2, got %d", rl.RejectedTotal())
	}
}

func TestRateLimiter_AbusiveClientDoesNotDrainGlobal(t *testing.T) {
	// Global burst is 10, per-client burst is 2
	rl := NewRateLimiter(RateLimiterConfig{
		GlobalRPS:   10,
		GlobalBurst: 10,
		ClientRPS:   5,
		ClientBurst: 2,
	})
	defer rl.Close()

	// Abusive client sends 10 requests: first 2 allowed, next 8 rejected by per-client bucket
	for i := 0; i < 2; i++ {
		if !rl.AllowClient("abusive-client") {
			t.Fatalf("expected abusive client request %d to be allowed", i+1)
		}
	}
	for i := 0; i < 8; i++ {
		if rl.AllowClient("abusive-client") {
			t.Fatalf("expected abusive client request %d to be rejected", i+3)
		}
	}

	// Other honest clients should NOT be starved because abusive client's rejections did NOT drain global bucket!
	// Global bucket should still have 10 - 2 = 8 tokens remaining.
	// We verify 4 different honest clients each successfully consume their tokens.
	for i := 1; i <= 4; i++ {
		clientID := fmt.Sprintf("honest-client-%d", i)
		if !rl.AllowClient(clientID) {
			t.Fatalf("expected honest client %s request 1 to be allowed; global tokens should not have been drained by abusive client", clientID)
		}
		if !rl.AllowClient(clientID) {
			t.Fatalf("expected honest client %s request 2 to be allowed", clientID)
		}
	}
}

func TestRateLimiter_ExtractClientID(t *testing.T) {
	tests := []struct {
		name       string
		headers    map[string]string
		remoteAddr string
		expected   string
	}{
		{
			name: "X-User-Id takes priority over X-Forwarded-For",
			headers: map[string]string{
				"X-User-Id":       "user_pro_123",
				"X-Forwarded-For": "203.0.113.195",
			},
			remoteAddr: "10.0.0.1:1234",
			expected:   "user_pro_123",
		},
		{
			name: "X-Forwarded-For single IP when no X-User-Id",
			headers: map[string]string{
				"X-Forwarded-For": "203.0.113.195",
			},
			remoteAddr: "10.0.0.1:1234",
			expected:   "203.0.113.195",
		},
		{
			name: "X-Forwarded-For multiple comma-separated IPs when no X-User-Id",
			headers: map[string]string{
				"X-Forwarded-For": "203.0.113.195, 70.41.3.18, 150.172.238.178",
			},
			remoteAddr: "10.0.0.1:1234",
			expected:   "203.0.113.195",
		},
		{
			name: "X-User-Id alone",
			headers: map[string]string{
				"X-User-Id": "user_xyz789",
			},
			remoteAddr: "10.0.0.1:1234",
			expected:   "user_xyz789",
		},
		{
			name: "RemoteAddr host without port fallback",
			headers: map[string]string{},
			remoteAddr: "192.168.1.50:56789",
			expected:   "192.168.1.50",
		},
		{
			name: "RemoteAddr bare IP without port",
			headers: map[string]string{},
			remoteAddr: "192.168.1.50",
			expected:   "192.168.1.50",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req, _ := http.NewRequest("GET", "/api/v1/health", nil)
			for k, v := range tc.headers {
				req.Header.Set(k, v)
			}
			req.RemoteAddr = tc.remoteAddr

			clientID := ExtractClientID(req)
			if clientID != tc.expected {
				t.Errorf("expected clientID %q, got %q", tc.expected, clientID)
			}
		})
	}
}

func TestRateLimiter_TTLCleanup(t *testing.T) {
	rl := NewRateLimiter(RateLimiterConfig{
		GlobalRPS:   100,
		GlobalBurst: 100,
		ClientRPS:   10,
		ClientBurst: 5,
		CleanupTTL:  50 * time.Millisecond,
	})
	defer rl.Close()

	rl.AllowClient("stale-client")
	if rl.ClientCount() != 1 {
		t.Fatalf("expected 1 client, got %d", rl.ClientCount())
	}

	time.Sleep(70 * time.Millisecond)
	rl.Prune(50 * time.Millisecond)

	if rl.ClientCount() != 0 {
		t.Errorf("expected 0 clients after pruning stale entries, got %d", rl.ClientCount())
	}
}

func TestRateLimiter_Disabled(t *testing.T) {
	rl := NewRateLimiter(RateLimiterConfig{
		GlobalRPS:   0,
		GlobalBurst: 0,
		ClientRPS:   0,
		ClientBurst: 0,
	})
	defer rl.Close()

	for i := 0; i < 50; i++ {
		if !rl.Allow() {
			t.Fatalf("expected Allow to succeed when disabled")
		}
		if !rl.AllowClient("any-client") {
			t.Fatalf("expected AllowClient to succeed when disabled")
		}
	}
	if rl.RejectedTotal() != 0 {
		t.Errorf("expected 0 rejections when disabled, got %d", rl.RejectedTotal())
	}
}

func TestRateLimiter_ConcurrentAccess(t *testing.T) {
	rl := NewRateLimiter(RateLimiterConfig{
		GlobalRPS:   100,
		GlobalBurst: 20,
		ClientRPS:   50,
		ClientBurst: 10,
	})
	defer rl.Close()

	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for j := 0; j < 5; j++ {
				_ = rl.AllowClient("client-concurrent")
			}
		}(i)
	}
	wg.Wait()

	// Should not panic or race
	if rl.RejectedTotal() <= 0 {
		t.Errorf("expected some rejections under burst concurrency")
	}
}

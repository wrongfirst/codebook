package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestRunStep_BasicThroughput(t *testing.T) {
	var reqCount int64
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt64(&reqCount, 1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"success":true,"durationMs":5}`))
	}))
	defer ts.Close()

	workload, err := NewWorkloadGenerator([]string{"python"}, 0.5)
	if err != nil {
		t.Fatalf("unexpected error creating workload: %v", err)
	}

	cfg := GeneratorConfig{
		URL:      ts.URL + "/api/v1/execute",
		Client:   ts.Client(),
		Workload: workload,
	}

	metrics := RunStep(context.Background(), cfg, 20, 200*time.Millisecond)

	if metrics.TotalReqs < 2 {
		t.Errorf("expected at least 2 requests, got %d", metrics.TotalReqs)
	}
	if metrics.Status200 != metrics.TotalReqs {
		t.Errorf("expected all 200 OK, got %d out of %d", metrics.Status200, metrics.TotalReqs)
	}
	if metrics.OtherErrors != 0 {
		t.Errorf("expected 0 errors, got %d", metrics.OtherErrors)
	}
}

func TestRunStep_Headers(t *testing.T) {
	var receivedContentType, receivedSecret string
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		receivedContentType = r.Header.Get("Content-Type")
		receivedSecret = r.Header.Get("X-Runner-Secret")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"success":true}`))
	}))
	defer ts.Close()

	workload, _ := NewWorkloadGenerator([]string{"python"}, 0.5)
	cfg := GeneratorConfig{
		URL:      ts.URL,
		Secret:   "super-secret-token",
		Client:   ts.Client(),
		Workload: workload,
	}

	_ = RunStep(context.Background(), cfg, 5, 100*time.Millisecond)

	if receivedContentType != "application/json" {
		t.Errorf("expected Content-Type application/json, got %q", receivedContentType)
	}
	if receivedSecret != "super-secret-token" {
		t.Errorf("expected X-Runner-Secret super-secret-token, got %q", receivedSecret)
	}
}

func TestRunStep_OpenLoopNoCoordinatedOmission(t *testing.T) {
	// Server takes 100ms per request.
	// Open-loop dispatcher at 20 RPS (every 50ms) should dispatch ~4 requests in 200ms
	// without waiting for responses before firing the next request.
	var concurrentInFlight int64
	var maxConcurrent int64

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		curr := atomic.AddInt64(&concurrentInFlight, 1)
		for {
			oldMax := atomic.LoadInt64(&maxConcurrent)
			if curr <= oldMax || atomic.CompareAndSwapInt64(&maxConcurrent, oldMax, curr) {
				break
			}
		}
		time.Sleep(100 * time.Millisecond)
		atomic.AddInt64(&concurrentInFlight, -1)
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, `{"success":true}`)
	}))
	defer ts.Close()

	workload, _ := NewWorkloadGenerator([]string{"python"}, 0.5)
	cfg := GeneratorConfig{
		URL:      ts.URL,
		Client:   ts.Client(),
		Workload: workload,
	}

	metrics := RunStep(context.Background(), cfg, 20, 200*time.Millisecond)

	if metrics.TotalReqs < 3 {
		t.Errorf("open-loop failed: expected >= 3 requests despite 100ms server sleep, got %d", metrics.TotalReqs)
	}
	if atomic.LoadInt64(&maxConcurrent) < 2 {
		t.Errorf("expected concurrent in-flight requests > 1 to prove open-loop behavior, got %d", maxConcurrent)
	}
}

func TestRunStep_StatusSheddingAndErrors(t *testing.T) {
	var count int64
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		idx := atomic.AddInt64(&count, 1)
		if idx%3 == 1 {
			w.WriteHeader(http.StatusOK)
		} else if idx%3 == 2 {
			w.WriteHeader(http.StatusTooManyRequests)
		} else {
			w.WriteHeader(http.StatusInternalServerError)
		}
		_, _ = io.WriteString(w, `{}`)
	}))
	defer ts.Close()

	workload, _ := NewWorkloadGenerator([]string{"go"}, 0.5)
	cfg := GeneratorConfig{
		URL:      ts.URL,
		Client:   ts.Client(),
		Workload: workload,
	}

	metrics := RunStep(context.Background(), cfg, 30, 200*time.Millisecond)

	if metrics.Status200 == 0 {
		t.Errorf("expected some 200 OK responses")
	}
	if metrics.Status429 == 0 {
		t.Errorf("expected some 429 Too Many Requests responses")
	}
	if metrics.OtherErrors == 0 {
		t.Errorf("expected some 500 error responses")
	}
}

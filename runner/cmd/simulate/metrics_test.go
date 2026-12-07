package main

import (
	"errors"
	"math"
	"net/http"
	"sync"
	"testing"
	"time"
)

func TestMetricsCollector_RecordAndSnapshot(t *testing.T) {
	c := NewMetricsCollector()

	// Record a few requests
	c.Record(http.StatusOK, 10*time.Millisecond, 8, nil)
	c.Record(http.StatusOK, 20*time.Millisecond, 18, nil)
	c.Record(http.StatusTooManyRequests, 2*time.Millisecond, 0, nil)
	c.Record(http.StatusInternalServerError, 15*time.Millisecond, 10, errors.New("500 error"))
	c.Record(0, 30*time.Second, 0, errors.New("timeout"))

	snap := c.Snapshot(1*time.Second, 10)

	if snap.TargetRPS != 10 {
		t.Errorf("expected TargetRPS 10, got %d", snap.TargetRPS)
	}
	if snap.TotalReqs != 5 {
		t.Errorf("expected TotalReqs 5, got %d", snap.TotalReqs)
	}
	if snap.Status200 != 2 {
		t.Errorf("expected Status200 2, got %d", snap.Status200)
	}
	if snap.Status429 != 1 {
		t.Errorf("expected Status429 1, got %d", snap.Status429)
	}
	if snap.OtherErrors != 2 {
		t.Errorf("expected OtherErrors 2 (500 + timeout), got %d", snap.OtherErrors)
	}
	// ErrorPct should be (2 / 5) * 100 = 40.0%
	if math.Abs(snap.ErrorPct-40.0) > 0.01 {
		t.Errorf("expected ErrorPct 40.0, got %f", snap.ErrorPct)
	}
	if snap.ActualRPS != 5.0 {
		t.Errorf("expected ActualRPS 5.0, got %f", snap.ActualRPS)
	}
}

func TestMetricsCollector_Percentiles(t *testing.T) {
	c := NewMetricsCollector()

	// 100 requests from 1ms to 100ms
	for i := 1; i <= 100; i++ {
		c.Record(http.StatusOK, time.Duration(i)*time.Millisecond, int64(i), nil)
	}

	snap := c.Snapshot(1*time.Second, 100)

	if snap.P50Latency != 50*time.Millisecond {
		t.Errorf("expected p50 == 50ms, got %v", snap.P50Latency)
	}
	if snap.P90Latency != 90*time.Millisecond {
		t.Errorf("expected p90 == 90ms, got %v", snap.P90Latency)
	}
	if snap.P95Latency != 95*time.Millisecond {
		t.Errorf("expected p95 == 95ms, got %v", snap.P95Latency)
	}
	if snap.P99Latency != 99*time.Millisecond {
		t.Errorf("expected p99 == 99ms, got %v", snap.P99Latency)
	}
	if snap.MaxLatency != 100*time.Millisecond {
		t.Errorf("expected max == 100ms, got %v", snap.MaxLatency)
	}
}

func TestMetricsCollector_HitAndMissTracking(t *testing.T) {
	c := NewMetricsCollector()

	c.RecordWithHit(http.StatusOK, 10*time.Millisecond, 8, true, nil)
	c.RecordWithHit(http.StatusOK, 20*time.Millisecond, 18, true, nil)
	c.RecordWithHit(http.StatusOK, 100*time.Millisecond, 90, false, nil)

	snap := c.Snapshot(1*time.Second, 10)

	if snap.HitCount != 2 {
		t.Errorf("expected HitCount 2, got %d", snap.HitCount)
	}
	if snap.HitAvgLat != 15*time.Millisecond {
		t.Errorf("expected HitAvgLat 15ms, got %v", snap.HitAvgLat)
	}
	if snap.MissCount != 1 {
		t.Errorf("expected MissCount 1, got %d", snap.MissCount)
	}
	if snap.MissAvgLat != 100*time.Millisecond {
		t.Errorf("expected MissAvgLat 100ms, got %v", snap.MissAvgLat)
	}

	c.Reset()
	snapReset := c.Snapshot(1*time.Second, 10)
	if snapReset.HitCount != 0 || snapReset.MissCount != 0 {
		t.Errorf("expected HitCount and MissCount 0 after reset, got hits=%d misses=%d", snapReset.HitCount, snapReset.MissCount)
	}
}

func TestMetricsCollector_Empty(t *testing.T) {
	c := NewMetricsCollector()
	snap := c.Snapshot(1*time.Second, 5)

	if snap.TotalReqs != 0 {
		t.Errorf("expected 0 total requests, got %d", snap.TotalReqs)
	}
	if snap.P50Latency != 0 || snap.MaxLatency != 0 {
		t.Errorf("expected 0 latency on empty snapshot, got p50=%v, max=%v", snap.P50Latency, snap.MaxLatency)
	}
	if snap.ErrorPct != 0.0 {
		t.Errorf("expected 0.0 error pct on empty snapshot, got %f", snap.ErrorPct)
	}
}

func TestMetricsCollector_ConcurrentAccess(t *testing.T) {
	c := NewMetricsCollector()
	var wg sync.WaitGroup

	workers := 10
	iterations := 100
	wg.Add(workers)

	for w := 0; w < workers; w++ {
		go func(workerID int) {
			defer wg.Done()
			for i := 0; i < iterations; i++ {
				status := http.StatusOK
				if i%10 == 0 {
					status = http.StatusTooManyRequests
				}
				c.Record(status, time.Duration(i)*time.Millisecond, int64(i), nil)
			}
		}(w)
	}

	wg.Wait()
	snap := c.Snapshot(1*time.Second, 100)

	expectedTotal := workers * iterations
	if snap.TotalReqs != expectedTotal {
		t.Fatalf("expected total %d, got %d", expectedTotal, snap.TotalReqs)
	}
}

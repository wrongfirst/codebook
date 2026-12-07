package main

import (
	"math"
	"net/http"
	"sort"
	"sync"
	"time"
)

// StepMetrics contains aggregated performance and reliability metrics for a single simulation step.
type StepMetrics struct {
	TargetRPS   int           `json:"targetRps"`
	ActualRPS   float64       `json:"actualRps"`
	TotalReqs   int           `json:"totalReqs"`
	Status200   int           `json:"status200"`
	Status429   int           `json:"status429"`
	OtherErrors int           `json:"otherErrors"`
	ErrorPct    float64       `json:"errorPct"`
	P50Latency  time.Duration `json:"p50Latency"`
	P90Latency  time.Duration `json:"p90Latency"`
	P95Latency  time.Duration `json:"p95Latency"`
	P99Latency  time.Duration `json:"p99Latency"`
	MaxLatency  time.Duration `json:"maxLatency"`
	AvgLatency  time.Duration `json:"avgLatency"`
	HitCount    int           `json:"hitCount"`
	HitAvgLat   time.Duration `json:"hitAvgLat"`
	MissCount   int           `json:"missCount"`
	MissAvgLat  time.Duration `json:"missAvgLat"`
}

// MetricsCollector is a thread-safe aggregator for request outcomes and latency percentiles.
type MetricsCollector struct {
	mu          sync.Mutex
	totalReqs   int
	status200   int
	status429   int
	otherErrors int
	latencies   []time.Duration
	sumLatency  time.Duration
	hitCount    int
	hitSumLat   time.Duration
	missCount   int
	missSumLat  time.Duration
}

// NewMetricsCollector instantiates a new empty metrics collector.
func NewMetricsCollector() *MetricsCollector {
	return &MetricsCollector{
		latencies: make([]time.Duration, 0, 1024),
	}
}

// Record registers the outcome of an individual execution request (defaulting isHit to false).
func (c *MetricsCollector) Record(statusCode int, duration time.Duration, serverDurationMs int64, err error) {
	c.RecordWithHit(statusCode, duration, serverDurationMs, false, err)
}

// RecordWithHit registers request metrics including whether the request was a cache hit.
func (c *MetricsCollector) RecordWithHit(statusCode int, duration time.Duration, serverDurationMs int64, isHit bool, err error) {
	c.mu.Lock()
	defer c.mu.Unlock()

	c.totalReqs++
	c.latencies = append(c.latencies, duration)
	c.sumLatency += duration

	if err != nil {
		c.otherErrors++
		return
	}

	switch statusCode {
	case http.StatusOK:
		c.status200++
		if isHit {
			c.hitCount++
			c.hitSumLat += duration
		} else {
			c.missCount++
			c.missSumLat += duration
		}
	case http.StatusTooManyRequests:
		c.status429++
	default:
		c.otherErrors++
	}
}

// Snapshot computes percentile statistics and rates over the provided duration.
func (c *MetricsCollector) Snapshot(stepDuration time.Duration, targetRPS int) StepMetrics {
	c.mu.Lock()
	defer c.mu.Unlock()

	total := c.totalReqs
	var actualRPS float64
	if stepDuration > 0 {
		actualRPS = float64(total) / stepDuration.Seconds()
	}

	var errorPct float64
	if total > 0 {
		errorPct = (float64(c.otherErrors) / float64(total)) * 100.0
	}

	var p50, p90, p95, p99, maxLat, avgLat time.Duration
	if total > 0 {
		avgLat = c.sumLatency / time.Duration(total)

		sorted := make([]time.Duration, len(c.latencies))
		copy(sorted, c.latencies)
		sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })

		maxLat = sorted[len(sorted)-1]
		p50 = computePercentile(sorted, 0.50)
		p90 = computePercentile(sorted, 0.90)
		p95 = computePercentile(sorted, 0.95)
		p99 = computePercentile(sorted, 0.99)
	}

	var hitAvgLat, missAvgLat time.Duration
	if c.hitCount > 0 {
		hitAvgLat = c.hitSumLat / time.Duration(c.hitCount)
	}
	if c.missCount > 0 {
		missAvgLat = c.missSumLat / time.Duration(c.missCount)
	}

	return StepMetrics{
		TargetRPS:   targetRPS,
		ActualRPS:   actualRPS,
		TotalReqs:   total,
		Status200:   c.status200,
		Status429:   c.status429,
		OtherErrors: c.otherErrors,
		ErrorPct:    errorPct,
		P50Latency:  p50,
		P90Latency:  p90,
		P95Latency:  p95,
		P99Latency:  p99,
		MaxLatency:  maxLat,
		AvgLatency:  avgLat,
		HitCount:    c.hitCount,
		HitAvgLat:   hitAvgLat,
		MissCount:   c.missCount,
		MissAvgLat:  missAvgLat,
	}
}

// Reset clears the collector state for subsequent measurement runs.
func (c *MetricsCollector) Reset() {
	c.mu.Lock()
	defer c.mu.Unlock()

	c.totalReqs = 0
	c.status200 = 0
	c.status429 = 0
	c.otherErrors = 0
	c.latencies = c.latencies[:0]
	c.sumLatency = 0
	c.hitCount = 0
	c.hitSumLat = 0
	c.missCount = 0
	c.missSumLat = 0
}

func computePercentile(sorted []time.Duration, p float64) time.Duration {
	if len(sorted) == 0 {
		return 0
	}
	idx := int(math.Ceil(float64(len(sorted))*p)) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(sorted) {
		idx = len(sorted) - 1
	}
	return sorted[idx]
}

package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestReport_FormatStepRowAndHeader(t *testing.T) {
	header := FormatStepHeader()
	if !strings.Contains(header, "Target RPS") || !strings.Contains(header, "p95") {
		t.Errorf("header missing expected columns: %s", header)
	}

	step := StepMetrics{
		TargetRPS:   15,
		ActualRPS:   14.9,
		TotalReqs:   150,
		Status200:   145,
		Status429:   5,
		OtherErrors: 0,
		ErrorPct:    0.0,
		P50Latency:  120 * time.Millisecond,
		P90Latency:  200 * time.Millisecond,
		P95Latency:  350 * time.Millisecond,
		P99Latency:  450 * time.Millisecond,
		MaxLatency:  500 * time.Millisecond,
	}

	row := FormatStepRow(step)
	if !strings.Contains(row, "15") || !strings.Contains(row, "14.9") || !strings.Contains(row, "350ms") {
		t.Errorf("formatted row missing metric values: %s", row)
	}
}

func TestReport_CapacityAnalysis(t *testing.T) {
	steps := []StepMetrics{
		{
			TargetRPS:   5,
			ActualRPS:   5.0,
			TotalReqs:   50,
			Status200:   50,
			Status429:   0,
			OtherErrors: 0,
			ErrorPct:    0.0,
			P95Latency:  300 * time.Millisecond,
		},
		{
			TargetRPS:   10,
			ActualRPS:   10.0,
			TotalReqs:   100,
			Status200:   100,
			Status429:   0,
			OtherErrors: 0,
			ErrorPct:    0.0,
			P95Latency:  800 * time.Millisecond,
		},
		{
			TargetRPS:   15,
			ActualRPS:   14.8,
			TotalReqs:   150,
			Status200:   140,
			Status429:   10,
			OtherErrors: 0,
			ErrorPct:    0.0,
			P95Latency:  1800 * time.Millisecond, // < 2000ms threshold
		},
		{
			TargetRPS:   20,
			ActualRPS:   16.0,
			TotalReqs:   200,
			Status200:   150,
			Status429:   50,
			OtherErrors: 0,
			ErrorPct:    0.0,
			P95Latency:  2500 * time.Millisecond, // > 2000ms threshold (1st breach)
		},
		{
			TargetRPS:   25,
			ActualRPS:   16.0,
			TotalReqs:   200,
			Status200:   140,
			Status429:   60,
			OtherErrors: 0,
			ErrorPct:    0.0,
			P95Latency:  2700 * time.Millisecond, // > 2000ms threshold (2nd consecutive breach -> abort)
		},
	}

	report := AnalyzeCapacity(steps, 2*time.Second, 5.0, 0.6)

	if report.SafeOperatingCapacity != 15 {
		t.Errorf("expected SafeOperatingCapacity 15, got %d", report.SafeOperatingCapacity)
	}
	if report.RecommendedGlobalLimit != 15 {
		t.Errorf("expected RecommendedGlobalLimit 15, got %d", report.RecommendedGlobalLimit)
	}
	if !report.LoadSheddingVerified {
		t.Errorf("expected LoadSheddingVerified to be true due to 429 responses")
	}
	if !report.Summary.Aborted {
		t.Errorf("expected report to be aborted after 2 consecutive latency breaches")
	}

	summary := FormatSummary(report)
	if !strings.Contains(summary, "FINAL BENCHMARK SUMMARY") {
		t.Errorf("summary missing title: %s", summary)
	}
	if !strings.Contains(summary, "15 RPS") {
		t.Errorf("summary missing safe capacity: %s", summary)
	}
	// Verify unrequested user multiplier was removed
	if strings.Contains(summary, "active users") {
		t.Errorf("summary should not contain unrequested active users multiplier")
	}
}

func TestReport_EmpiricalSpeedupCalculation(t *testing.T) {
	steps := []StepMetrics{
		{
			TargetRPS:  10,
			HitCount:   50,
			HitAvgLat:  10 * time.Millisecond,
			MissCount:  50,
			MissAvgLat: 50 * time.Millisecond,
			P95Latency: 50 * time.Millisecond,
		},
	}

	report := AnalyzeCapacity(steps, 2*time.Second, 5.0, 0.5)

	// Empirical speedup: 50ms / 10ms = 5.0x
	if report.CacheHitSpeedupFactor != 5.0 {
		t.Errorf("expected CacheHitSpeedupFactor 5.0, got %f", report.CacheHitSpeedupFactor)
	}
}

func TestReport_ExportJSON(t *testing.T) {
	steps := []StepMetrics{
		{
			TargetRPS:  5,
			ActualRPS:  5.0,
			TotalReqs:  50,
			Status200:  50,
			P95Latency: 200 * time.Millisecond,
		},
	}
	report := AnalyzeCapacity(steps, 2*time.Second, 5.0, 0.6)

	var buf bytes.Buffer
	if err := ExportJSON(report, &buf); err != nil {
		t.Fatalf("failed to export JSON: %v", err)
	}

	var parsed map[string]interface{}
	if err := json.Unmarshal(buf.Bytes(), &parsed); err != nil {
		t.Fatalf("invalid json: %v", err)
	}

	if _, ok := parsed["summary"]; !ok {
		t.Errorf("expected 'summary' key in JSON")
	}
	if _, ok := parsed["steps"]; !ok {
		t.Errorf("expected 'steps' key in JSON")
	}
}

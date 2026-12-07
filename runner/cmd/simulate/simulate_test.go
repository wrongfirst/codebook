package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestSimulation_StaircaseRampUp(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"success":true,"durationMs":5}`))
	}))
	defer ts.Close()

	var out bytes.Buffer
	cfg := SimulatorConfig{
		URL:           ts.URL,
		StartRPS:      5,
		StepRPS:       5,
		StepDuration:  100 * time.Millisecond,
		MaxSteps:      2,
		MaxP95:        2 * time.Second,
		MaxErrorPct:   5.0,
		CacheHitRatio: 0.6,
		Languages:     []string{"python", "go"},
		Client:        ts.Client(),
		Stdout:        &out,
	}

	report, err := RunSimulation(context.Background(), cfg)
	if err != nil {
		t.Fatalf("unexpected simulation error: %v", err)
	}

	if len(report.Steps) != 2 {
		t.Fatalf("expected 2 steps executed, got %d", len(report.Steps))
	}
	if report.Steps[0].TargetRPS != 5 || report.Steps[1].TargetRPS != 10 {
		t.Errorf("unexpected target RPS progression: step 0 = %d, step 1 = %d",
			report.Steps[0].TargetRPS, report.Steps[1].TargetRPS)
	}
	if report.SafeOperatingCapacity != 10 {
		t.Errorf("expected SafeOperatingCapacity 10, got %d", report.SafeOperatingCapacity)
	}
	if report.Summary.Aborted {
		t.Errorf("expected simulation not to abort")
	}

	printed := out.String()
	if !strings.Contains(printed, "Target RPS") {
		t.Errorf("output missing table header: %s", printed)
	}
	if !strings.Contains(printed, "FINAL BENCHMARK SUMMARY") {
		t.Errorf("output missing summary: %s", printed)
	}
}

func TestSimulation_AutoAbortOnMaxP95(t *testing.T) {
	var currentRPS int64

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rps := atomic.LoadInt64(&currentRPS)
		if rps > 5 {
			// Inject 80ms latency on higher load
			time.Sleep(80 * time.Millisecond)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"success":true}`))
	}))
	defer ts.Close()

	var out bytes.Buffer
	cfg := SimulatorConfig{
		URL:           ts.URL,
		StartRPS:      5,
		StepRPS:       5,
		StepDuration:  150 * time.Millisecond,
		MaxSteps:      4,
		MaxP95:        50 * time.Millisecond, // Breach threshold on step 2 and 3
		MaxErrorPct:   5.0,
		CacheHitRatio: 0.6,
		Languages:     []string{"python"},
		Client:        ts.Client(),
		Stdout:        &out,
		OnStepStart: func(stepIndex int, targetRPS int) {
			atomic.StoreInt64(&currentRPS, int64(targetRPS))
		},
	}

	report, err := RunSimulation(context.Background(), cfg)
	if err != nil {
		t.Fatalf("unexpected simulation error: %v", err)
	}

	// Step 1: 5 RPS (fast, 0 breaches)
	// Step 2: 10 RPS (slow, 1st breach -> does not abort yet)
	// Step 3: 15 RPS (slow, 2nd consecutive breach -> aborts!)
	if len(report.Steps) != 3 {
		t.Fatalf("expected simulation to abort after step 3 (2 consecutive breaches), executed steps: %d", len(report.Steps))
	}
	if !report.Summary.Aborted {
		t.Errorf("expected report to indicate aborted")
	}
	if report.SafeOperatingCapacity != 5 {
		t.Errorf("expected SafeOperatingCapacity 5 before breach, got %d", report.SafeOperatingCapacity)
	}
	if !strings.Contains(report.Summary.AbortReason, "Latency threshold breached") {
		t.Errorf("unexpected abort reason: %s", report.Summary.AbortReason)
	}
}

func TestSimulation_TransientLatencySpikeDoesNotAbort(t *testing.T) {
	var currentRPS int64

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rps := atomic.LoadInt64(&currentRPS)
		if rps == 10 {
			// Transient latency spike on step 2 only
			time.Sleep(80 * time.Millisecond)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"success":true}`))
	}))
	defer ts.Close()

	var out bytes.Buffer
	cfg := SimulatorConfig{
		URL:           ts.URL,
		StartRPS:      5,
		StepRPS:       5,
		StepDuration:  150 * time.Millisecond,
		MaxSteps:      3,
		MaxP95:        50 * time.Millisecond,
		MaxErrorPct:   5.0,
		CacheHitRatio: 0.6,
		Languages:     []string{"python"},
		Client:        ts.Client(),
		Stdout:        &out,
		OnStepStart: func(stepIndex int, targetRPS int) {
			atomic.StoreInt64(&currentRPS, int64(targetRPS))
		},
	}

	report, err := RunSimulation(context.Background(), cfg)
	if err != nil {
		t.Fatalf("unexpected simulation error: %v", err)
	}

	// All 3 steps execute because step 2 had 1 breach and step 3 recovered
	if len(report.Steps) != 3 {
		t.Fatalf("expected 3 steps executed, got %d", len(report.Steps))
	}
	if report.Summary.Aborted {
		t.Errorf("expected simulation not to abort on transient spike")
	}
	if report.SafeOperatingCapacity != 15 {
		t.Errorf("expected SafeOperatingCapacity 15 after recovery, got %d", report.SafeOperatingCapacity)
	}
}

func TestSimulation_AutoAbortOnErrorPct(t *testing.T) {
	var currentRPS int64

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rps := atomic.LoadInt64(&currentRPS)
		if rps > 5 {
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = io.WriteString(w, `{"error":"server error"}`)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, `{"success":true}`)
	}))
	defer ts.Close()

	var out bytes.Buffer
	cfg := SimulatorConfig{
		URL:           ts.URL,
		StartRPS:      5,
		StepRPS:       5,
		StepDuration:  150 * time.Millisecond,
		MaxSteps:      4,
		MaxP95:        2 * time.Second,
		MaxErrorPct:   5.0,
		CacheHitRatio: 0.6,
		Languages:     []string{"python"},
		Client:        ts.Client(),
		Stdout:        &out,
		OnStepStart: func(stepIndex int, targetRPS int) {
			atomic.StoreInt64(&currentRPS, int64(targetRPS))
		},
	}

	report, err := RunSimulation(context.Background(), cfg)
	if err != nil {
		t.Fatalf("unexpected simulation error: %v", err)
	}

	if len(report.Steps) != 2 {
		t.Fatalf("expected simulation to abort after step 2, executed: %d", len(report.Steps))
	}
	if !report.Summary.Aborted {
		t.Errorf("expected report to indicate aborted")
	}
	if report.SafeOperatingCapacity != 5 {
		t.Errorf("expected SafeOperatingCapacity 5 before errors, got %d", report.SafeOperatingCapacity)
	}
	if !strings.Contains(report.Summary.AbortReason, "Error rate threshold breached") {
		t.Errorf("unexpected abort reason: %s", report.Summary.AbortReason)
	}
}

func TestSimulation_JSONExportToFile(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, `{"success":true}`)
	}))
	defer ts.Close()

	tmpDir := t.TempDir()
	jsonPath := filepath.Join(tmpDir, "report.json")

	var out bytes.Buffer
	cfg := SimulatorConfig{
		URL:            ts.URL,
		StartRPS:       5,
		StepRPS:        5,
		StepDuration:   100 * time.Millisecond,
		MaxSteps:       1,
		MaxP95:         2 * time.Second,
		MaxErrorPct:    5.0,
		CacheHitRatio:  0.6,
		Languages:      []string{"python"},
		OutputJSONPath: jsonPath,
		Client:         ts.Client(),
		Stdout:         &out,
	}

	_, err := RunSimulation(context.Background(), cfg)
	if err != nil {
		t.Fatalf("unexpected simulation error: %v", err)
	}

	data, err := os.ReadFile(jsonPath)
	if err != nil {
		t.Fatalf("failed to read exported JSON file: %v", err)
	}

	var parsed map[string]interface{}
	if err := json.Unmarshal(data, &parsed); err != nil {
		t.Fatalf("exported JSON is invalid: %v", err)
	}
	if _, ok := parsed["summary"]; !ok {
		t.Errorf("exported JSON missing 'summary' field")
	}
}

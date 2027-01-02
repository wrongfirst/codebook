package main

import (
	"encoding/json"
	"fmt"
	"io"
	"math"
	"strings"
	"time"
)

// StepReportItem stores serialized metric figures for an individual ramp-up step.
type StepReportItem struct {
	TargetRPS    int     `json:"targetRps"`
	ActualRPS    float64 `json:"actualRps"`
	TotalReqs    int     `json:"totalReqs"`
	Status200    int     `json:"status200"`
	Status429    int     `json:"status429"`
	OtherErrors  int     `json:"otherErrors"`
	ErrorPct     float64 `json:"errorPct"`
	P50LatencyMs int64   `json:"p50LatencyMs"`
	P90LatencyMs int64   `json:"p90LatencyMs"`
	P95LatencyMs int64   `json:"p95LatencyMs"`
	P99LatencyMs int64   `json:"p99LatencyMs"`
	MaxLatencyMs int64   `json:"maxLatencyMs"`
	AvgLatencyMs int64   `json:"avgLatencyMs"`
}

// SummaryReport provides end-of-run capacity guidance and safety thresholds.
type SummaryReport struct {
	SafeOperatingCapacity  int     `json:"safeOperatingCapacityRps"`
	RecommendedGlobalLimit int     `json:"recommendedGlobalLimitRps"`
	CacheHitSpeedupFactor  float64 `json:"cacheHitSpeedupFactor"`
	LoadSheddingVerified   bool    `json:"loadSheddingVerified"`
	Aborted                bool    `json:"aborted"`
	AbortReason            string  `json:"abortReason,omitempty"`
}

// RunReport encapsulates the entire benchmark output and recommendations.
type RunReport struct {
	Timestamp              time.Time        `json:"timestamp"`
	Steps                  []StepReportItem `json:"steps"`
	Summary                SummaryReport    `json:"summary"`
	SafeOperatingCapacity  int              `json:"-"`
	RecommendedGlobalLimit int              `json:"-"`
	CacheHitSpeedupFactor  float64          `json:"-"`
	LoadSheddingVerified   bool             `json:"-"`
	AbortReason            string           `json:"-"`
}

// FormatStepHeader returns the terminal table column header.
func FormatStepHeader() string {
	sep := strings.Repeat("-", 108)
	cols := fmt.Sprintf("%-10s | %-10s | %-10s | %-8s | %-9s | %-8s | %-8s | %-8s | %-8s | %-8s | %-8s",
		"Target RPS", "Actual RPS", "Total Reqs", "200 OK", "429 Shed", "Errors", "p50", "p90", "p95", "p99", "max")
	return fmt.Sprintf("%s\n%s\n%s", sep, cols, sep)
}

// FormatStepRow formats a single step metrics struct into tabular terminal output.
func FormatStepRow(s StepMetrics) string {
	return fmt.Sprintf("%-10d | %-10.1f | %-10d | %-8d | %-9d | %-8d | %-8v | %-8v | %-8v | %-8v | %-8v",
		s.TargetRPS, s.ActualRPS, s.TotalReqs, s.Status200, s.Status429, s.OtherErrors,
		roundDuration(s.P50Latency), roundDuration(s.P90Latency), roundDuration(s.P95Latency),
		roundDuration(s.P99Latency), roundDuration(s.MaxLatency))
}

func roundDuration(d time.Duration) string {
	if d == 0 {
		return "0ms"
	}
	if d < time.Millisecond {
		return fmt.Sprintf("%dµs", d.Microseconds())
	}
	return fmt.Sprintf("%dms", d.Milliseconds())
}

// AnalyzeCapacity processes all completed step results to calculate safe operating boundaries.
func AnalyzeCapacity(steps []StepMetrics, maxP95 time.Duration, maxErrorPct float64, cacheHitRatio float64) RunReport {
	var stepItems []StepReportItem
	safeRPS := 0
	has429 := false
	aborted := false
	var abortReason string
	consecutiveP95Breaches := 0

	var totalHitCount, totalMissCount int
	var totalHitLat, totalMissLat time.Duration

	for _, s := range steps {
		item := StepReportItem{
			TargetRPS:    s.TargetRPS,
			ActualRPS:    s.ActualRPS,
			TotalReqs:    s.TotalReqs,
			Status200:    s.Status200,
			Status429:    s.Status429,
			OtherErrors:  s.OtherErrors,
			ErrorPct:     s.ErrorPct,
			P50LatencyMs: s.P50Latency.Milliseconds(),
			P90LatencyMs: s.P90Latency.Milliseconds(),
			P95LatencyMs: s.P95Latency.Milliseconds(),
			P99LatencyMs: s.P99Latency.Milliseconds(),
			MaxLatencyMs: s.MaxLatency.Milliseconds(),
			AvgLatencyMs: s.AvgLatency.Milliseconds(),
		}
		stepItems = append(stepItems, item)

		if s.Status429 > 0 {
			has429 = true
		}

		totalHitCount += s.HitCount
		totalHitLat += s.HitAvgLat * time.Duration(s.HitCount)
		totalMissCount += s.MissCount
		totalMissLat += s.MissAvgLat * time.Duration(s.MissCount)

		if s.P95Latency > maxP95 {
			consecutiveP95Breaches++
			if consecutiveP95Breaches >= 2 {
				aborted = true
				abortReason = fmt.Sprintf("Latency threshold breached on 2 consecutive steps (p95: %v > limit: %v)", s.P95Latency, maxP95)
				break
			}
		} else {
			consecutiveP95Breaches = 0
		}

		if s.ErrorPct > maxErrorPct {
			aborted = true
			abortReason = fmt.Sprintf("Error rate threshold breached (errorPct: %.1f%% > limit: %.1f%%)", s.ErrorPct, maxErrorPct)
			break
		}

		if consecutiveP95Breaches == 0 {
			safeRPS = s.TargetRPS
		}
	}

	// Calculate cache speedup factor empirically from observed durations (comparing average latency of cache hits vs misses)
	speedup := 1.0
	if totalHitCount > 0 && totalMissCount > 0 && totalHitLat > 0 {
		avgHit := float64(totalHitLat) / float64(totalHitCount)
		avgMiss := float64(totalMissLat) / float64(totalMissCount)
		if avgHit > 0 {
			rawSpeedup := avgMiss / avgHit
			speedup = math.Round(rawSpeedup*10) / 10
			if speedup < 1.0 {
				speedup = 1.0
			}
		}
	}

	summary := SummaryReport{
		SafeOperatingCapacity:  safeRPS,
		RecommendedGlobalLimit: safeRPS,
		CacheHitSpeedupFactor:  speedup,
		LoadSheddingVerified:   has429,
		Aborted:                aborted,
		AbortReason:            abortReason,
	}

	return RunReport{
		Timestamp:              time.Now(),
		Steps:                  stepItems,
		Summary:                summary,
		SafeOperatingCapacity:  safeRPS,
		RecommendedGlobalLimit: safeRPS,
		CacheHitSpeedupFactor:  speedup,
		LoadSheddingVerified:   has429,
		AbortReason:            abortReason,
	}
}

// FormatSummary generates the executive capacity summary block without unrequested user multipliers.
func FormatSummary(report RunReport) string {
	var sb strings.Builder
	sep := "====================================================================="
	sb.WriteString("\n" + sep + "\n")
	sb.WriteString("                    FINAL BENCHMARK SUMMARY\n")
	sb.WriteString(sep + "\n")

	sb.WriteString(fmt.Sprintf("• Safe Operating Capacity:      %d RPS\n", report.SafeOperatingCapacity))
	sb.WriteString(fmt.Sprintf("• Recommended Global Limit:     Set -rate-limit-global-rps=%d\n",
		report.RecommendedGlobalLimit))

	if report.CacheHitSpeedupFactor > 1.0 {
		sb.WriteString(fmt.Sprintf("• Cache Hit Speedup Factor:     ~%.1fx reduction in compiled language execution time\n",
			report.CacheHitSpeedupFactor))
	} else {
		sb.WriteString("• Cache Hit Speedup Factor:     1.0x (cache disabled or 0% hit ratio)\n")
	}

	if report.LoadSheddingVerified {
		sb.WriteString("• Load Shedding Verification:   HTTP 429 correctly activated without system crash\n")
	} else {
		sb.WriteString("• Load Shedding Verification:   No load shedding triggered (load within limit)\n")
	}

	if report.AbortReason != "" {
		sb.WriteString(fmt.Sprintf("• Benchmark Abort Trigger:      %s\n", report.AbortReason))
	}

	sb.WriteString(sep + "\n")
	return sb.String()
}

// ExportJSON writes the formatted JSON benchmark report to the designated writer.
func ExportJSON(report RunReport, w io.Writer) error {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	return enc.Encode(report)
}

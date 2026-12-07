package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

// SimulatorConfig bundles parameters for orchestrating the multi-step load ramp-up.
type SimulatorConfig struct {
	URL            string
	Secret         string
	StartRPS       int
	StepRPS        int
	StepDuration   time.Duration
	MaxSteps       int
	MaxP95         time.Duration
	MaxErrorPct    float64
	CacheHitRatio  float64
	WorkloadMix    string
	Languages      []string
	OutputJSONPath string
	Verbose        bool
	Client         *http.Client
	Stdout         io.Writer
	OnStepStart    func(stepIndex int, targetRPS int)
}

// RunSimulation orchestrates the ramp-up staircases, evaluates abort conditions, and returns the report.
func RunSimulation(ctx context.Context, cfg SimulatorConfig) (RunReport, error) {
	out := cfg.Stdout
	if out == nil {
		out = os.Stdout
	}

	client := cfg.Client
	if client == nil {
		client = NewPooledClient()
	}

	workload, err := NewWorkloadGeneratorWithMix(cfg.Languages, cfg.CacheHitRatio, cfg.WorkloadMix)
	if err != nil {
		return RunReport{}, fmt.Errorf("failed to initialize workload generator: %w", err)
	}

	fmt.Fprintf(out, "=== Starting Runner Ramp-Up Benchmark ===\n")
	fmt.Fprintf(out, "Target Endpoint:  %s\n", normalizeURL(cfg.URL))
	fmt.Fprintf(out, "Workloads:        %s\n", strings.Join(cfg.Languages, ", "))
	fmt.Fprintf(out, "Cache Hit Target: %.0f%% | Max Acceptable p95: %v | Max Error: %.1f%%\n\n",
		cfg.CacheHitRatio*100, cfg.MaxP95, cfg.MaxErrorPct)

	fmt.Fprintln(out, FormatStepHeader())

	var completedSteps []StepMetrics
	var consecutiveP95Breaches int

	for stepIdx := 1; stepIdx <= cfg.MaxSteps; stepIdx++ {
		if ctx.Err() != nil {
			break
		}

		targetRPS := cfg.StartRPS + (stepIdx-1)*cfg.StepRPS
		if cfg.OnStepStart != nil {
			cfg.OnStepStart(stepIdx, targetRPS)
		}

		genCfg := GeneratorConfig{
			URL:       cfg.URL,
			Secret:    cfg.Secret,
			Client:    client,
			Workload:  workload,
			Verbose:   cfg.Verbose,
		}

		metrics := RunStep(ctx, genCfg, targetRPS, cfg.StepDuration)
		completedSteps = append(completedSteps, metrics)

		fmt.Fprintln(out, FormatStepRow(metrics))

		// Check auto-abort conditions
		if metrics.P95Latency > cfg.MaxP95 {
			consecutiveP95Breaches++
			if consecutiveP95Breaches >= 2 {
				fmt.Fprintf(out, "\n⚠️  Latency threshold breached on 2 consecutive steps! (p95: %v > limit: %v)\n",
					roundDuration(metrics.P95Latency), roundDuration(cfg.MaxP95))
				break
			} else {
				fmt.Fprintf(out, "\n⚠️  Latency threshold breached! (p95: %v > limit: %v) - step 1 of 2 before abort\n",
					roundDuration(metrics.P95Latency), roundDuration(cfg.MaxP95))
			}
		} else {
			consecutiveP95Breaches = 0
		}

		if metrics.ErrorPct > cfg.MaxErrorPct {
			fmt.Fprintf(out, "\n⚠️  Error rate threshold breached! (errorPct: %.1f%% > limit: %.1f%%)\n",
				metrics.ErrorPct, cfg.MaxErrorPct)
			break
		}
	}

	report := AnalyzeCapacity(completedSteps, cfg.MaxP95, cfg.MaxErrorPct, cfg.CacheHitRatio)
	fmt.Fprint(out, FormatSummary(report))

	if cfg.OutputJSONPath != "" {
		f, err := os.Create(cfg.OutputJSONPath)
		if err != nil {
			return report, fmt.Errorf("failed to create output json file: %w", err)
		}
		defer f.Close()

		if err := ExportJSON(report, f); err != nil {
			return report, fmt.Errorf("failed to export json: %w", err)
		}
		fmt.Fprintf(out, "Detailed benchmark report exported to %s\n", cfg.OutputJSONPath)
	}

	return report, nil
}

func main() {
	targetURL := flag.String("url", "http://localhost:8080/api/v1/execute", "Runner API execution endpoint")
	secret := flag.String("secret", "", "Shared secret for X-Runner-Secret header")
	startRPS := flag.Int("start-rps", 5, "Starting requests per second")
	stepRPS := flag.Int("step-rps", 5, "RPS increment per step")
	stepDuration := flag.Duration("step-duration", 10*time.Second, "Duration for each load step")
	maxSteps := flag.Int("max-steps", 12, "Maximum number of ramp-up steps")
	maxP95 := flag.Duration("max-p95", 2*time.Second, "Abort benchmark if p95 latency exceeds this limit")
	maxErrorPct := flag.Float64("max-error-pct", 5.0, "Abort if non-429 error percentage exceeds this limit")
	cacheHitRatio := flag.Float64("cache-hit-ratio", 0.6, "Simulated proportion of repeated cache hits (0.0 to 1.0)")
	workloadMix := flag.String("workload-mix", "mixed", "Workload mix: 'mixed' (10% corner cases), 'standard', or 'corner-cases'")
	languagesFlag := flag.String("languages", "python,go,cpp,typescript", "Comma-separated languages to include in workload")
	outputJSON := flag.String("output-json", "", "Optional path to export detailed metrics in JSON format")
	verbose := flag.Bool("verbose", false, "Print individual request errors")
	flag.Parse()

	var langs []string
	for _, l := range strings.Split(*languagesFlag, ",") {
		trimmed := strings.TrimSpace(l)
		if trimmed != "" {
			langs = append(langs, trimmed)
		}
	}

	cfg := SimulatorConfig{
		URL:            *targetURL,
		Secret:         *secret,
		StartRPS:       *startRPS,
		StepRPS:        *stepRPS,
		StepDuration:   *stepDuration,
		MaxSteps:       *maxSteps,
		MaxP95:         *maxP95,
		MaxErrorPct:    *maxErrorPct,
		CacheHitRatio:  *cacheHitRatio,
		WorkloadMix:    *workloadMix,
		Languages:      langs,
		OutputJSONPath: *outputJSON,
		Verbose:        *verbose,
		Stdout:         os.Stdout,
	}

	if _, err := RunSimulation(context.Background(), cfg); err != nil {
		fmt.Fprintf(os.Stderr, "Benchmark simulation failed: %v\n", err)
		os.Exit(1)
	}
}

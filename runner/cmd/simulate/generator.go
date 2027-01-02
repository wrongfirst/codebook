package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// GeneratorConfig defines the parameters and dependencies for load dispatching.
type GeneratorConfig struct {
	URL       string
	Secret    string
	Client    *http.Client
	Workload  *WorkloadGenerator
	Collector *MetricsCollector
	Verbose   bool
}

// NewPooledClient creates a tuned HTTP client with connection pooling to prevent socket exhaustion.
func NewPooledClient() *http.Client {
	return &http.Client{
		Timeout: 30 * time.Second,
		Transport: &http.Transport{
			MaxIdleConns:        500,
			MaxIdleConnsPerHost: 500,
			IdleConnTimeout:     90 * time.Second,
		},
	}
}

// normalizeURL ensures the execution endpoint has the full /api/v1/execute path.
func normalizeURL(rawURL string) string {
	u := strings.TrimRight(rawURL, "/")
	if strings.HasSuffix(u, "/api/v1/execute") {
		return u
	}
	return u + "/api/v1/execute"
}

// RunStep executes an open-loop load step for the specified duration and target RPS.
func RunStep(ctx context.Context, cfg GeneratorConfig, targetRPS int, duration time.Duration) StepMetrics {
	client := cfg.Client
	if client == nil {
		client = NewPooledClient()
	}

	collector := cfg.Collector
	if collector == nil {
		collector = NewMetricsCollector()
	}

	if targetRPS <= 0 {
		targetRPS = 1
	}

	endpoint := normalizeURL(cfg.URL)
	interval := time.Duration(float64(time.Second) / float64(targetRPS))
	stepDeadline := time.Now().Add(duration)

	var wg sync.WaitGroup

	sendRequest := func() {
		wg.Add(1)
		go func() {
			defer wg.Done()

			payload, isHit, err := cfg.Workload.NextItemPayload()
			if err != nil {
				collector.RecordWithHit(0, 0, 0, isHit, err)
				return
			}

			req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
			if err != nil {
				collector.RecordWithHit(0, 0, 0, isHit, err)
				return
			}

			req.Header.Set("Content-Type", "application/json")
			if cfg.Secret != "" {
				req.Header.Set("X-Runner-Secret", cfg.Secret)
			}

			reqStart := time.Now()
			resp, err := client.Do(req)
			latency := time.Since(reqStart)

			if err != nil {
				collector.RecordWithHit(0, latency, 0, isHit, err)
				if cfg.Verbose {
					fmt.Printf("[sim] request error: %v\n", err)
				}
				return
			}
			defer resp.Body.Close()

			var serverDurationMs int64
			bodyBytes, err := io.ReadAll(resp.Body)
			if err == nil && resp.StatusCode == http.StatusOK {
				var execResp struct {
					DurationMs int64 `json:"durationMs"`
				}
				if json.Unmarshal(bodyBytes, &execResp) == nil {
					serverDurationMs = execResp.DurationMs
				}
			}

			collector.RecordWithHit(resp.StatusCode, latency, serverDurationMs, isHit, nil)
		}()
	}

	// Dispatch initial request immediately
	sendRequest()

	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			wg.Wait()
			return collector.Snapshot(duration, targetRPS)
		case now := <-ticker.C:
			if now.After(stepDeadline) {
				wg.Wait()
				return collector.Snapshot(duration, targetRPS)
			}
			sendRequest()
		}
	}
}

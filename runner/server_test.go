package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"runner/sandbox"
)

const testSecret = "test-secret-123"

func newTestServer(maxWorkers int) *Server {
	sb := sandbox.New(sandbox.Config{})
	return NewServer(ServerConfig{
		Secret:     testSecret,
		MaxSlots:   maxWorkers,
		MaxWorkers: maxWorkers,
		Sandbox:    sb,
		Version:    "1.0.0",
	})
}

func TestHealthEndpoint(t *testing.T) {
	srv := newTestServer(4)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/v1/health")
	if err != nil {
		t.Fatalf("health check GET failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected status 200 OK, got %d", resp.StatusCode)
	}

	var res HealthResponse
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		t.Fatalf("failed to decode health response: %v", err)
	}

	if res.Status != "ok" {
		t.Errorf("expected status 'ok', got %q", res.Status)
	}
	if res.Version != "1.0.0" {
		t.Errorf("expected version '1.0.0', got %q", res.Version)
	}
	if res.MaxSlots != 4 {
		t.Errorf("expected maxSlots 4, got %d", res.MaxSlots)
	}
	if res.ActiveSlots != 0 {
		t.Errorf("expected activeSlots 0, got %d", res.ActiveSlots)
	}
	if res.MaxWorkers != 4 {
		t.Errorf("expected maxWorkers 4, got %d", res.MaxWorkers)
	}
	if res.ActiveWorkers != 0 {
		t.Errorf("expected activeWorkers 0, got %d", res.ActiveWorkers)
	}

	expectedLangs := []string{"python", "c", "cpp", "go", "ocaml", "typescript"}
	if len(res.SupportedLanguages) != len(expectedLangs) {
		t.Errorf("expected %d supported languages, got %d", len(expectedLangs), len(res.SupportedLanguages))
	}
}

func TestHealthEndpoint_CacheAndRateLimitMetrics(t *testing.T) {
	sb := sandbox.New(sandbox.Config{})
	srv := NewServer(ServerConfig{
		Secret:   testSecret,
		MaxSlots: 2,
		Sandbox:  sb,
		Version:  "1.1.0",
		RateLimit: RateLimiterConfig{
			GlobalRPS:   30,
			GlobalBurst: 10,
		},
		CacheEnabled: true,
		CacheDir:     t.TempDir(),
	})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/v1/health")
	if err != nil {
		t.Fatalf("health check failed: %v", err)
	}
	defer resp.Body.Close()

	var res HealthResponse
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		t.Fatalf("failed to decode health response: %v", err)
	}

	if !res.Cache.Enabled {
		t.Errorf("expected cache enabled == true")
	}
	if res.Cache.Hits != 0 || res.Cache.Misses != 0 {
		t.Errorf("expected 0 hits and misses initially")
	}
	if res.RateLimit.GlobalRPS != 30 {
		t.Errorf("expected rateLimit.globalRps == 30, got %f", res.RateLimit.GlobalRPS)
	}
	if res.RateLimit.RejectedTotal != 0 {
		t.Errorf("expected rateLimit.rejectedTotal == 0, got %d", res.RateLimit.RejectedTotal)
	}
}

func TestAuthVerification(t *testing.T) {
	srv := newTestServer(2)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// Missing header
	reqBody := `{"language":"python","userCode":"print('hello')"}`
	resp, err := http.Post(ts.URL+"/api/v1/execute", "application/json", strings.NewReader(reqBody))
	if err != nil {
		t.Fatalf("execute POST failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 Unauthorized for missing secret, got %d", resp.StatusCode)
	}

	var errResp map[string]string
	_ = json.NewDecoder(resp.Body).Decode(&errResp)
	if errResp["error"] != "Unauthorized" {
		t.Errorf("expected error 'Unauthorized', got %q", errResp["error"])
	}

	// Invalid header
	req, _ := http.NewRequest("POST", ts.URL+"/api/v1/execute", strings.NewReader(reqBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Runner-Secret", "wrong-secret")
	resp2, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("execute POST failed: %v", err)
	}
	defer resp2.Body.Close()

	if resp2.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 Unauthorized for wrong secret, got %d", resp2.StatusCode)
	}
}

func TestExecute_RateLimiting_429(t *testing.T) {
	sb := sandbox.New(sandbox.Config{})
	srv := NewServer(ServerConfig{
		Secret:   testSecret,
		MaxSlots: 2,
		Sandbox:  sb,
		Version:  "1.0.0",
		RateLimit: RateLimiterConfig{
			GlobalRPS:   1,
			GlobalBurst: 1,
		},
	})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	payload := ExecuteRequest{
		Language: "python",
		UserCode: "print('fast')",
	}
	body, _ := json.Marshal(payload)

	// 1st request succeeds
	req1, _ := http.NewRequest("POST", ts.URL+"/api/v1/execute", bytes.NewReader(body))
	req1.Header.Set("Content-Type", "application/json")
	req1.Header.Set("X-Runner-Secret", testSecret)
	resp1, err := http.DefaultClient.Do(req1)
	if err != nil {
		t.Fatalf("first execute request failed: %v", err)
	}
	defer resp1.Body.Close()

	if resp1.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 OK for first request, got %d", resp1.StatusCode)
	}

	// 2nd immediate request exceeds burst and gets 429
	req2, _ := http.NewRequest("POST", ts.URL+"/api/v1/execute", bytes.NewReader(body))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("X-Runner-Secret", testSecret)
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatalf("second execute request failed: %v", err)
	}
	defer resp2.Body.Close()

	if resp2.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("expected 429 Too Many Requests, got %d", resp2.StatusCode)
	}

	if retryAfter := resp2.Header.Get("Retry-After"); retryAfter != "1" {
		t.Errorf("expected Retry-After: 1 header, got %q", retryAfter)
	}

	var errMap map[string]string
	_ = json.NewDecoder(resp2.Body).Decode(&errMap)
	expectedErrMsg := "Rate limit exceeded. Please wait a moment before trying again."
	if errMap["error"] != expectedErrMsg {
		t.Errorf("expected error %q, got %q", expectedErrMsg, errMap["error"])
	}

	// Health check reflects rejection
	healthResp, _ := http.Get(ts.URL + "/api/v1/health")
	var health HealthResponse
	_ = json.NewDecoder(healthResp.Body).Decode(&health)
	healthResp.Body.Close()

	if health.RateLimit.RejectedTotal != 1 {
		t.Errorf("expected rejectedTotal == 1, got %d", health.RateLimit.RejectedTotal)
	}
}

func TestExecute_BinaryCache_HitBypassesCompilation(t *testing.T) {
	cacheDir := t.TempDir()
	sb := sandbox.New(sandbox.Config{})
	srv := NewServer(ServerConfig{
		Secret:       testSecret,
		MaxSlots:     2,
		Sandbox:      sb,
		Version:      "1.0.0",
		CacheEnabled: true,
		CacheDir:     cacheDir,
	})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	payload := ExecuteRequest{
		Language: "c",
		UserCode: "#include <stdio.h>\nint main() { printf(\"cached output\\n\"); return 0; }",
	}
	body, _ := json.Marshal(payload)

	// First execution (Cache Miss + Compilation)
	req1, _ := http.NewRequest("POST", ts.URL+"/api/v1/execute", bytes.NewReader(body))
	req1.Header.Set("Content-Type", "application/json")
	req1.Header.Set("X-Runner-Secret", testSecret)
	resp1, err := http.DefaultClient.Do(req1)
	if err != nil {
		t.Fatalf("first request failed: %v", err)
	}
	defer resp1.Body.Close()

	var res1 ExecuteResponse
	_ = json.NewDecoder(resp1.Body).Decode(&res1)
	if !res1.Success || !strings.Contains(res1.Output, "cached output") {
		t.Fatalf("first request failed: %+v", res1)
	}

	// Health after miss
	healthResp1, _ := http.Get(ts.URL + "/api/v1/health")
	var health1 HealthResponse
	_ = json.NewDecoder(healthResp1.Body).Decode(&health1)
	healthResp1.Body.Close()

	if health1.Cache.Misses != 1 {
		t.Errorf("expected 1 miss, got %d", health1.Cache.Misses)
	}
	if health1.Cache.Hits != 0 {
		t.Errorf("expected 0 hits after first compile, got %d", health1.Cache.Hits)
	}
	if health1.Cache.Entries != 1 {
		t.Errorf("expected 1 cached entry, got %d", health1.Cache.Entries)
	}

	// Second execution with identical code (Cache Hit -> skip compilation)
	req2, _ := http.NewRequest("POST", ts.URL+"/api/v1/execute", bytes.NewReader(body))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("X-Runner-Secret", testSecret)
	start := time.Now()
	resp2, err := http.DefaultClient.Do(req2)
	duration := time.Since(start)
	if err != nil {
		t.Fatalf("second request failed: %v", err)
	}
	defer resp2.Body.Close()

	var res2 ExecuteResponse
	_ = json.NewDecoder(resp2.Body).Decode(&res2)
	if !res2.Success || !strings.Contains(res2.Output, "cached output") {
		t.Fatalf("second request failed: %+v", res2)
	}

	// Health after hit
	healthResp2, _ := http.Get(ts.URL + "/api/v1/health")
	var health2 HealthResponse
	_ = json.NewDecoder(healthResp2.Body).Decode(&health2)
	healthResp2.Body.Close()

	if health2.Cache.Hits != 1 {
		t.Errorf("expected 1 hit, got %d", health2.Cache.Hits)
	}
	if health2.Cache.Misses != 1 {
		t.Errorf("expected 1 miss, got %d", health2.Cache.Misses)
	}

	t.Logf("Cache hit duration: %v, reported durationMs: %d", duration, res2.DurationMs)
}

func TestExecute_BinaryCache_ConcurrentIdenticalCompiles(t *testing.T) {
	cacheDir := t.TempDir()
	sb := sandbox.New(sandbox.Config{})
	srv := NewServer(ServerConfig{
		Secret:       testSecret,
		MaxSlots:     4,
		Sandbox:      sb,
		Version:      "1.0.0",
		CacheEnabled: true,
		CacheDir:     cacheDir,
	})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	concurrency := 3
	var wg sync.WaitGroup
	results := make([]ExecuteResponse, concurrency)
	errorsList := make([]error, concurrency)

	payload := ExecuteRequest{
		Language: "c",
		UserCode: "#include <stdio.h>\nint main() { printf(\"concurrent compiled\\n\"); return 0; }",
	}
	body, _ := json.Marshal(payload)

	for i := 0; i < concurrency; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			req, _ := http.NewRequest("POST", ts.URL+"/api/v1/execute", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-Runner-Secret", testSecret)
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				errorsList[idx] = err
				return
			}
			defer resp.Body.Close()
			var res ExecuteResponse
			_ = json.NewDecoder(resp.Body).Decode(&res)
			results[idx] = res
		}(i)
	}
	wg.Wait()

	for i, err := range errorsList {
		if err != nil {
			t.Fatalf("request %d failed: %v", i, err)
		}
		if !results[i].Success || !strings.Contains(results[i].Output, "concurrent compiled") {
			t.Errorf("request %d unexpected result: %+v", i, results[i])
		}
	}

	healthResp, _ := http.Get(ts.URL + "/api/v1/health")
	var health HealthResponse
	_ = json.NewDecoder(healthResp.Body).Decode(&health)
	healthResp.Body.Close()

	if health.Cache.Entries != 1 {
		t.Errorf("expected 1 cached entry, got %d", health.Cache.Entries)
	}
}

func TestExecute_BinaryCache_SingleflightContextDecoupling(t *testing.T) {
	cacheDir := t.TempDir()
	sb := sandbox.New(sandbox.Config{})
	srv := NewServer(ServerConfig{
		Secret:       testSecret,
		MaxSlots:     4,
		Sandbox:      sb,
		Version:      "1.0.0",
		CacheEnabled: true,
		CacheDir:     cacheDir,
	})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	payload := ExecuteRequest{
		Language: "c",
		UserCode: "#include <stdio.h>\nint main() { printf(\"decoupled singleflight\\n\"); return 0; }",
	}
	body, _ := json.Marshal(payload)

	// Client 1 initiates compile but aborts quickly via short timeout
	ctx1, cancel1 := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel1()
	req1, _ := http.NewRequestWithContext(ctx1, "POST", ts.URL+"/api/v1/execute", bytes.NewReader(body))
	req1.Header.Set("Content-Type", "application/json")
	req1.Header.Set("X-Runner-Secret", testSecret)

	// Client 2 sends same payload with standard timeout
	req2, _ := http.NewRequest("POST", ts.URL+"/api/v1/execute", bytes.NewReader(body))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("X-Runner-Secret", testSecret)

	var wg sync.WaitGroup
	wg.Add(2)

	go func() {
		defer wg.Done()
		resp1, err := http.DefaultClient.Do(req1)
		if err == nil {
			resp1.Body.Close()
		}
	}()

	var res2 ExecuteResponse
	var err2 error
	go func() {
		defer wg.Done()
		time.Sleep(5 * time.Millisecond) // Ensure req1 hits singleflight first
		resp2, err := http.DefaultClient.Do(req2)
		if err != nil {
			err2 = err
			return
		}
		defer resp2.Body.Close()
		err2 = json.NewDecoder(resp2.Body).Decode(&res2)
	}()

	wg.Wait()

	if err2 != nil {
		t.Fatalf("client 2 failed: %v", err2)
	}
	if !res2.Success || !strings.Contains(res2.Output, "decoupled singleflight") {
		t.Errorf("expected client 2 to succeed despite client 1 abort: %+v", res2)
	}
}

func TestExecutePythonSuccess(t *testing.T) {
	srv := newTestServer(2)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	payload := ExecuteRequest{
		Language: "python",
		UserCode: "def solution():\n    return 42",
		TestCode: "Tests.equal_check('test 42', 42, solution())",
	}
	body, _ := json.Marshal(payload)

	req, _ := http.NewRequest("POST", ts.URL+"/api/v1/execute", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Runner-Secret", testSecret)

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("execute request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", resp.StatusCode)
	}

	var res ExecuteResponse
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}

	if !res.Success {
		t.Fatalf("expected success true, got false. error: %v, output: %s", res.Error, res.Output)
	}
	if !strings.Contains(res.Output, "Test passed: test 42") {
		t.Errorf("expected output to contain 'Test passed: test 42', got %q", res.Output)
	}
	if res.Error != nil {
		t.Errorf("expected error null, got %v", *res.Error)
	}
	if res.DurationMs < 0 {
		t.Errorf("expected durationMs >= 0, got %d", res.DurationMs)
	}
}

func TestExecutePythonRuntimeError(t *testing.T) {
	srv := newTestServer(2)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	payload := ExecuteRequest{
		Language: "python",
		UserCode: "raise AssertionError('Value mismatch')",
		TestCode: "",
	}
	body, _ := json.Marshal(payload)

	req, _ := http.NewRequest("POST", ts.URL+"/api/v1/execute", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Runner-Secret", testSecret)

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("execute request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", resp.StatusCode)
	}

	var res ExecuteResponse
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}

	if res.Success {
		t.Fatalf("expected success false, got true")
	}
	if res.Error == nil || !strings.Contains(*res.Error, "AssertionError: Value mismatch") {
		t.Errorf("expected AssertionError in error, got %v", res.Error)
	}
}

func TestExecuteCCompilationSuccess(t *testing.T) {
	srv := newTestServer(2)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	payload := ExecuteRequest{
		Language: "c",
		UserCode: "#include <stdio.h>\nint add(int a, int b) { return a + b; }",
		TestCode: "int main() { printf(\"Sum: %d\\n\", add(20, 22)); return 0; }",
	}
	body, _ := json.Marshal(payload)

	req, _ := http.NewRequest("POST", ts.URL+"/api/v1/execute", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Runner-Secret", testSecret)

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("execute request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", resp.StatusCode)
	}

	var res ExecuteResponse
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}

	if !res.Success {
		errStr := ""
		if res.Error != nil {
			errStr = *res.Error
		}
		t.Fatalf("expected success true, got false. error: %s, output: %s", errStr, res.Output)
	}
	if !strings.Contains(res.Output, "Sum: 42") {
		t.Errorf("expected output to contain 'Sum: 42', got %q", res.Output)
	}
}

func TestExecuteCCompilationError(t *testing.T) {
	srv := newTestServer(2)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	payload := ExecuteRequest{
		Language: "c",
		UserCode: "int main() { syntax error here; return 0; }",
	}
	body, _ := json.Marshal(payload)

	req, _ := http.NewRequest("POST", ts.URL+"/api/v1/execute", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Runner-Secret", testSecret)

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("execute request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", resp.StatusCode)
	}

	var res ExecuteResponse
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}

	if res.Success {
		t.Fatalf("expected success false, got true")
	}
	if res.Error == nil || !strings.Contains(*res.Error, "error:") {
		t.Errorf("expected gcc error message in error, got %v", res.Error)
	}
}

func TestExecuteGoSuccess(t *testing.T) {
	srv := newTestServer(2)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	payload := ExecuteRequest{
		Language: "go",
		UserCode: `package main
import "fmt"
func main() {
    fmt.Println("Go runner online")
}`,
	}
	body, _ := json.Marshal(payload)

	req, _ := http.NewRequest("POST", ts.URL+"/api/v1/execute", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Runner-Secret", testSecret)

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("execute request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", resp.StatusCode)
	}

	var res ExecuteResponse
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}

	if !res.Success {
		errStr := ""
		if res.Error != nil {
			errStr = *res.Error
		}
		t.Fatalf("expected success true, got false. error: %s, output: %s", errStr, res.Output)
	}
	if !strings.Contains(res.Output, "Go runner online") {
		t.Errorf("expected output to contain 'Go runner online', got %q", res.Output)
	}
}

func TestExecuteGoWithHarness(t *testing.T) {
	srv := newTestServer(2)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	payload := ExecuteRequest{
		Language: "go",
		UserCode: `package main
func Solution() int {
    return 42
}`,
		TestCode: `Tests.EqualCheck("test 42", 42, Solution())`,
	}
	body, _ := json.Marshal(payload)

	req, _ := http.NewRequest("POST", ts.URL+"/api/v1/execute", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Runner-Secret", testSecret)

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("execute request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", resp.StatusCode)
	}

	var res ExecuteResponse
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}

	if !res.Success {
		errStr := ""
		if res.Error != nil {
			errStr = *res.Error
		}
		t.Fatalf("expected success true, got false. error: %s, output: %s", errStr, res.Output)
	}
	if !strings.Contains(res.Output, "Test passed: test 42") {
		t.Errorf("expected output to contain 'Test passed: test 42', got %q", res.Output)
	}
}

func TestExecuteCppSuccess(t *testing.T) {
	srv := newTestServer(2)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	payload := ExecuteRequest{
		Language: "cpp",
		UserCode: `#include <iostream>
int main() {
    std::cout << "C++ runner online\n";
    return 0;
}`,
	}
	body, _ := json.Marshal(payload)

	req, _ := http.NewRequest("POST", ts.URL+"/api/v1/execute", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Runner-Secret", testSecret)

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("execute request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", resp.StatusCode)
	}

	var res ExecuteResponse
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}

	if !res.Success {
		errStr := ""
		if res.Error != nil {
			errStr = *res.Error
		}
		t.Fatalf("expected success true, got false. error: %s, output: %s", errStr, res.Output)
	}
	if !strings.Contains(res.Output, "C++ runner online") {
		t.Errorf("expected output to contain 'C++ runner online', got %q", res.Output)
	}
}

func TestExecuteConcurrencySlots(t *testing.T) {
	// Server with 1 slot
	srv := newTestServer(1)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	concurrency := 3
	var wg sync.WaitGroup
	results := make([]ExecuteResponse, concurrency)
	errorsList := make([]error, concurrency)

	for i := 0; i < concurrency; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			payload := ExecuteRequest{
				Language: "python",
				UserCode: "import time; time.sleep(0.1); print('done')",
			}
			body, _ := json.Marshal(payload)

			req, _ := http.NewRequest("POST", ts.URL+"/api/v1/execute", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-Runner-Secret", testSecret)

			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				errorsList[idx] = err
				return
			}
			defer resp.Body.Close()

			var res ExecuteResponse
			_ = json.NewDecoder(resp.Body).Decode(&res)
			results[idx] = res
		}(i)
	}

	wg.Wait()

	for i, err := range errorsList {
		if err != nil {
			t.Fatalf("request %d failed: %v", i, err)
		}
		if !results[i].Success {
			t.Errorf("request %d failed: %v", i, results[i].Error)
		}
	}
}

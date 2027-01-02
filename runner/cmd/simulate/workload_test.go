package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestWorkloadGenerator_InvalidLanguage(t *testing.T) {
	_, err := NewWorkloadGenerator([]string{"invalid_lang"}, 0.5)
	if err == nil {
		t.Fatal("expected error for unsupported language, got nil")
	}

	_, err = NewWorkloadGenerator([]string{}, 0.5)
	if err == nil {
		t.Fatal("expected error for empty language list, got nil")
	}
}

func TestWorkloadGenerator_ValidLanguages(t *testing.T) {
	langs := []string{"python", "typescript", "go", "cpp", "c"}
	gen, err := NewWorkloadGenerator(langs, 0.6)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	seenLangs := make(map[string]bool)
	for i := 0; i < 100; i++ {
		req := gen.Next()
		if req.Language == "" || req.UserCode == "" {
			t.Fatalf("generated empty request: %+v", req)
		}
		seenLangs[req.Language] = true
	}

	for _, l := range langs {
		if !seenLangs[l] {
			t.Errorf("expected language %s to be generated in 100 requests", l)
		}
	}
}

func TestWorkloadGenerator_LanguageFilter(t *testing.T) {
	gen, err := NewWorkloadGenerator([]string{"python", "go"}, 0.5)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	for i := 0; i < 50; i++ {
		req := gen.Next()
		if req.Language != "python" && req.Language != "go" {
			t.Fatalf("unexpected language %s when only python,go configured", req.Language)
		}
	}
}

func TestWorkloadGenerator_CacheHitVsMissRatio(t *testing.T) {
	// Ratio 0.0 -> 100% cache misses (all have unique nonces)
	genMiss, err := NewWorkloadGenerator([]string{"python", "go", "cpp"}, 0.0)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	seenCodes := make(map[string]bool)
	for i := 0; i < 50; i++ {
		req := genMiss.Next()
		if !strings.Contains(req.UserCode, "nonce:") {
			t.Fatalf("expected nonce in cache-miss userCode, got: %s", req.UserCode)
		}
		if seenCodes[req.UserCode] {
			t.Fatalf("expected unique userCode for 100%% cache miss, got duplicate")
		}
		seenCodes[req.UserCode] = true
	}

	// Ratio 1.0 -> 100% cache hits (no nonces, from fixed pool)
	genHit, err := NewWorkloadGenerator([]string{"python", "go", "cpp"}, 1.0)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	hitCodes := make(map[string]bool)
	for i := 0; i < 50; i++ {
		req := genHit.Next()
		if strings.Contains(req.UserCode, "nonce:") {
			t.Fatalf("expected no nonce in 100%% cache-hit userCode, got: %s", req.UserCode)
		}
		hitCodes[req.UserCode] = true
	}
	if len(hitCodes) > 10 {
		t.Errorf("expected at most 10 unique template codes for cache hits, got %d", len(hitCodes))
	}
}

func TestWorkloadGenerator_NextPayloadJSON(t *testing.T) {
	gen, err := NewWorkloadGenerator([]string{"python"}, 0.5)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	payload, err := gen.NextPayload()
	if err != nil {
		t.Fatalf("unexpected error generating json: %v", err)
	}

	var req ExecuteRequest
	if err := json.Unmarshal(payload, &req); err != nil {
		t.Fatalf("payload is not valid ExecuteRequest JSON: %v", err)
	}
	if req.Language != "python" {
		t.Errorf("expected language python, got %s", req.Language)
	}
}

func TestWorkloadGenerator_WorkloadMix(t *testing.T) {
	// Unknown mix
	_, err := NewWorkloadGeneratorWithMix([]string{"python"}, 0.5, "invalid-mix")
	if err == nil {
		t.Fatal("expected error for invalid workload mix, got nil")
	}

	// 100% corner cases
	genCorner, err := NewWorkloadGeneratorWithMix([]string{"python", "go"}, 0.5, "corner-cases")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	for i := 0; i < 30; i++ {
		req := genCorner.Next()
		if req.Language != "python" && req.Language != "go" {
			t.Fatalf("unexpected language: %s", req.Language)
		}
		// In python or go corner cases, userCode contains syntax error or time.sleep/sleep
		isCorner := strings.Contains(req.UserCode, "syntax_error") ||
			strings.Contains(req.UserCode, "BrokenSyntax") ||
			strings.Contains(req.UserCode, "time.sleep") ||
			strings.Contains(req.UserCode, "time.Sleep")
		if !isCorner {
			t.Fatalf("expected corner case code, got: %s", req.UserCode)
		}
	}

	// Mixed workload (generates both standard and corner cases over a large sample)
	genMixed, err := NewWorkloadGeneratorWithMix([]string{"python"}, 0.5, "mixed")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	cornerCount := 0
	standardCount := 0
	for i := 0; i < 200; i++ {
		req := genMixed.Next()
		if strings.Contains(req.UserCode, "syntax_error") || strings.Contains(req.UserCode, "time.sleep") {
			cornerCount++
		} else {
			standardCount++
		}
	}
	if cornerCount == 0 {
		t.Errorf("expected some corner cases in mixed workload, got 0")
	}
	if standardCount == 0 {
		t.Errorf("expected standard cases in mixed workload, got 0")
	}
}

func TestWorkloadGenerator_NextItemPayload(t *testing.T) {
	genHit, err := NewWorkloadGenerator([]string{"python"}, 1.0)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	payload, isHit, err := genHit.NextItemPayload()
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !isHit {
		t.Errorf("expected isHit=true for 1.0 cacheHitRatio")
	}
	if len(payload) == 0 {
		t.Errorf("expected non-empty payload")
	}
}

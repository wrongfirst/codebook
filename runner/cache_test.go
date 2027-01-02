package main

import (
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestBinaryCache_KeyGeneration(t *testing.T) {
	key1 := ComputeCacheKey("1.0.0", "cpp", []string{"g++", "-O2", "main.cpp", "-o", "app"}, "int main() { return 0; }")
	key2 := ComputeCacheKey("1.0.0", "cpp", []string{"g++", "-O2", "main.cpp", "-o", "app"}, "int main() { return 0; }")
	if key1 != key2 {
		t.Fatalf("expected keys to be identical, got %s and %s", key1, key2)
	}

	// Change version
	keyVersionDiff := ComputeCacheKey("1.0.1", "cpp", []string{"g++", "-O2", "main.cpp", "-o", "app"}, "int main() { return 0; }")
	if key1 == keyVersionDiff {
		t.Errorf("keys should differ when version differs")
	}

	// Change compiler flag
	keyFlagDiff := ComputeCacheKey("1.0.0", "cpp", []string{"g++", "-O3", "main.cpp", "-o", "app"}, "int main() { return 0; }")
	if key1 == keyFlagDiff {
		t.Errorf("keys should differ when compiler flags differ")
	}

	// Change source
	keySourceDiff := ComputeCacheKey("1.0.0", "cpp", []string{"g++", "-O2", "main.cpp", "-o", "app"}, "int main() { return 1; }")
	if key1 == keySourceDiff {
		t.Errorf("keys should differ when source differs")
	}

	// Multiple sources (e.g. Go + harness)
	keyGo1 := ComputeCacheKey("1.0.0", "go", []string{"go", "build"}, "user code", "harness code")
	keyGo2 := ComputeCacheKey("1.0.0", "go", []string{"go", "build"}, "user code", "different harness")
	if keyGo1 == keyGo2 {
		t.Errorf("keys should differ when harness differs")
	}
}

func TestBinaryCache_PutAndGet(t *testing.T) {
	tmpCacheDir := t.TempDir()
	cache := NewBinaryCache(tmpCacheDir, 500*1024*1024, true)

	// Create dummy binary
	srcDir := t.TempDir()
	srcBinary := filepath.Join(srcDir, "app")
	dummyBytes := []byte("#!/bin/sh\necho test\n")
	if err := os.WriteFile(srcBinary, dummyBytes, 0755); err != nil {
		t.Fatalf("failed to write dummy binary: %v", err)
	}

	key := ComputeCacheKey("1.0.0", "c", []string{"gcc"}, string(dummyBytes))

	// Before put: miss
	destDir := t.TempDir()
	destBinary := filepath.Join(destDir, "app")
	hit, err := cache.Get(key, destBinary)
	if err != nil {
		t.Fatalf("unexpected error on cache miss: %v", err)
	}
	if hit {
		t.Fatalf("expected cache miss, got hit")
	}

	// Put into cache
	if err := cache.Put(key, srcBinary); err != nil {
		t.Fatalf("failed to put binary into cache: %v", err)
	}

	// Verify cached file exists and has 0755 permissions
	cachedFile := filepath.Join(tmpCacheDir, key+".bin")
	info, err := os.Stat(cachedFile)
	if err != nil {
		t.Fatalf("cached file does not exist: %v", err)
	}
	if info.Mode()&0111 == 0 {
		t.Errorf("cached binary should be executable (0755), got mode %v", info.Mode())
	}

	// After put: hit
	hit, err = cache.Get(key, destBinary)
	if err != nil {
		t.Fatalf("unexpected error on cache get: %v", err)
	}
	if !hit {
		t.Fatalf("expected cache hit, got miss")
	}

	// Verify dest binary exists and is executable
	destInfo, err := os.Stat(destBinary)
	if err != nil {
		t.Fatalf("destination binary was not copied: %v", err)
	}
	if destInfo.Mode()&0111 == 0 {
		t.Errorf("destination binary should be executable, got %v", destInfo.Mode())
	}

	destBytes, _ := os.ReadFile(destBinary)
	if string(destBytes) != string(dummyBytes) {
		t.Errorf("destination content mismatch: got %q, expected %q", string(destBytes), string(dummyBytes))
	}

	// Verify stats
	stats := cache.Stats()
	if !stats.Enabled {
		t.Errorf("expected stats.Enabled == true")
	}
	if stats.Hits != 1 {
		t.Errorf("expected 1 hit, got %d", stats.Hits)
	}
	if stats.Misses != 1 {
		t.Errorf("expected 1 miss, got %d", stats.Misses)
	}
	if stats.Entries != 1 {
		t.Errorf("expected 1 entry, got %d", stats.Entries)
	}
	if stats.SizeBytes != int64(len(dummyBytes)) {
		t.Errorf("expected sizeBytes == %d, got %d", len(dummyBytes), stats.SizeBytes)
	}
}

func TestBinaryCache_LRUEviction(t *testing.T) {
	tmpCacheDir := t.TempDir()
	// Set max size to 3000 bytes. 80% is 2400 bytes.
	maxSize := int64(3000)
	cache := NewBinaryCache(tmpCacheDir, maxSize, true)

	srcDir := t.TempDir()
	content1 := make([]byte, 1200)
	content2 := make([]byte, 1200)
	content3 := make([]byte, 1200)

	bin1 := filepath.Join(srcDir, "bin1")
	bin2 := filepath.Join(srcDir, "bin2")
	bin3 := filepath.Join(srcDir, "bin3")
	_ = os.WriteFile(bin1, content1, 0755)
	_ = os.WriteFile(bin2, content2, 0755)
	_ = os.WriteFile(bin3, content3, 0755)

	key1 := "key-1"
	key2 := "key-2"
	key3 := "key-3"

	// Put bin1
	_ = cache.Put(key1, bin1)
	time.Sleep(20 * time.Millisecond) // ensure distinct mtimes

	// Put bin2
	_ = cache.Put(key2, bin2)
	time.Sleep(20 * time.Millisecond)

	// Total size so far: 2400 <= 3000
	if cache.Stats().Entries != 2 {
		t.Fatalf("expected 2 entries, got %d", cache.Stats().Entries)
	}

	// Put bin3 -> total size becomes 3600 > 3000. Eviction must trigger.
	// Target is <= 80% (2400 bytes).
	// Oldest file (key1) should be evicted.
	_ = cache.Put(key3, bin3)

	stats := cache.Stats()
	if stats.SizeBytes > int64(float64(maxSize)*0.8) {
		t.Errorf("expected cache size <= 80%% (%d), got %d", int64(float64(maxSize)*0.8), stats.SizeBytes)
	}

	// key1 should be gone
	dest := filepath.Join(t.TempDir(), "out")
	hit, _ := cache.Get(key1, dest)
	if hit {
		t.Errorf("expected key1 to have been evicted")
	}

	// key2 and key3 should remain
	hit2, _ := cache.Get(key2, dest)
	if !hit2 {
		t.Errorf("expected key2 to remain in cache")
	}
	hit3, _ := cache.Get(key3, dest)
	if !hit3 {
		t.Errorf("expected key3 to remain in cache")
	}
}

func TestBinaryCache_Singleflight(t *testing.T) {
	tmpCacheDir := t.TempDir()
	cache := NewBinaryCache(tmpCacheDir, 500*1024*1024, true)

	var execCount int64
	key := "shared-singleflight-key"

	var wg sync.WaitGroup
	concurrency := 5
	results := make([]string, concurrency)

	for i := 0; i < concurrency; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			res, err := cache.DoSingleflight(key, func() (interface{}, error) {
				atomic.AddInt64(&execCount, 1)
				time.Sleep(50 * time.Millisecond) // simulate compilation
				return "compiled-binary-data", nil
			})
			if err != nil {
				t.Errorf("singleflight returned error: %v", err)
			}
			results[idx] = res.(string)
		}(i)
	}
	wg.Wait()

	if execCount != 1 {
		t.Errorf("expected compilation to execute exactly once, but ran %d times", execCount)
	}
	for i, r := range results {
		if r != "compiled-binary-data" {
			t.Errorf("result %d unexpected: %q", i, r)
		}
	}
}

func TestBinaryCache_Disabled(t *testing.T) {
	tmpCacheDir := t.TempDir()
	cache := NewBinaryCache(tmpCacheDir, 500*1024*1024, false)

	dest := filepath.Join(t.TempDir(), "app")
	hit, err := cache.Get("key", dest)
	if err != nil || hit {
		t.Errorf("expected hit=false, err=nil when disabled, got hit=%v, err=%v", hit, err)
	}

	bin := filepath.Join(t.TempDir(), "dummy")
	_ = os.WriteFile(bin, []byte("code"), 0755)
	err = cache.Put("key", bin)
	if err != nil {
		t.Errorf("put should return nil when disabled, got %v", err)
	}

	stats := cache.Stats()
	if stats.Enabled {
		t.Errorf("expected stats.Enabled == false")
	}
}

func TestIsCompiledLanguage(t *testing.T) {
	compiled := []string{"c", "cpp", "go", "ocaml"}
	for _, l := range compiled {
		if !IsCompiledLanguage(l) {
			t.Errorf("expected %s to be compiled language", l)
		}
	}

	interpreted := []string{"python", "typescript", "ruby", "bash", ""}
	for _, l := range interpreted {
		if IsCompiledLanguage(l) {
			t.Errorf("expected %s NOT to be compiled language", l)
		}
	}
}

package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// IsCompiledLanguage returns true if the language produces a standalone compiled binary.
func IsCompiledLanguage(lang string) bool {
	cfg, ok := SupportedLanguages[strings.ToLower(strings.TrimSpace(lang))]
	return ok && len(cfg.CompileCmd) > 0
}

// ComputeCacheKey generates a deterministic SHA-256 hash identifying the compilation inputs.
func ComputeCacheKey(version, langID string, compileCmd []string, sources ...string) string {
	h := sha256.New()

	h.Write([]byte(version))
	h.Write([]byte{0})

	h.Write([]byte(strings.ToLower(strings.TrimSpace(langID))))
	h.Write([]byte{0})

	for _, arg := range compileCmd {
		h.Write([]byte(arg))
		h.Write([]byte{0})
	}

	for _, src := range sources {
		h.Write([]byte(src))
		h.Write([]byte{0})
	}

	return hex.EncodeToString(h.Sum(nil))
}

// singleflightCall tracks an in-flight computation.
type singleflightCall struct {
	wg  sync.WaitGroup
	val interface{}
	err error
}

// singleflightGroup coordinates concurrent identical computations.
type singleflightGroup struct {
	mu sync.Mutex
	m  map[string]*singleflightCall
}

func (g *singleflightGroup) Do(key string, fn func() (interface{}, error)) (interface{}, error) {
	g.mu.Lock()
	if g.m == nil {
		g.m = make(map[string]*singleflightCall)
	}

	if c, ok := g.m[key]; ok {
		g.mu.Unlock()
		c.wg.Wait()
		return c.val, c.err
	}

	c := new(singleflightCall)
	c.wg.Add(1)
	g.m[key] = c
	g.mu.Unlock()

	c.val, c.err = fn()
	c.wg.Done()

	g.mu.Lock()
	delete(g.m, key)
	g.mu.Unlock()

	return c.val, c.err
}

// CacheStats provides observability into binary caching.
type CacheStats struct {
	Enabled   bool  `json:"enabled"`
	Entries   int   `json:"entries"`
	SizeBytes int64 `json:"sizeBytes"`
	Hits      int64 `json:"hits"`
	Misses    int64 `json:"misses"`
}

// BinaryCache manages disk-cached compiled binaries with singleflight coordination and LRU eviction.
type BinaryCache struct {
	dir          string
	maxSizeBytes int64
	enabled      bool
	sf           singleflightGroup
	mu           sync.Mutex
	hits         int64
	misses       int64
}

// NewBinaryCache initializes a BinaryCache.
func NewBinaryCache(dir string, maxSizeBytes int64, enabled bool) *BinaryCache {
	if dir == "" {
		dir = "/tmp/runner/cache"
	}
	if maxSizeBytes <= 0 {
		maxSizeBytes = 500 * 1024 * 1024 // 500MB default
	}

	if enabled {
		_ = os.MkdirAll(dir, 0755)
	}

	return &BinaryCache{
		dir:          dir,
		maxSizeBytes: maxSizeBytes,
		enabled:      enabled,
	}
}

// Enabled returns whether the cache is active.
func (c *BinaryCache) Enabled() bool {
	return c != nil && c.enabled
}

// Dir returns the cache directory.
func (c *BinaryCache) Dir() string {
	if c == nil {
		return ""
	}
	return c.dir
}

// Has checks if a compiled binary exists in cache.
func (c *BinaryCache) Has(key string) bool {
	if !c.Enabled() || key == "" {
		return false
	}
	cachedPath := filepath.Join(c.dir, key+".bin")
	info, err := os.Stat(cachedPath)
	return err == nil && !info.IsDir()
}

// Get checks the cache for key and copies the cached binary to destPath if found.
// Destination binary is marked executable (0755).
func (c *BinaryCache) Get(key string, destPath string) (bool, error) {
	if !c.Enabled() || key == "" {
		return false, nil
	}

	cachedPath := filepath.Join(c.dir, key+".bin")
	srcFile, err := os.Open(cachedPath)
	if err != nil {
		atomic.AddInt64(&c.misses, 1)
		return false, nil
	}
	defer srcFile.Close()

	// Update mtime to mark recently accessed for LRU
	now := time.Now()
	_ = os.Chtimes(cachedPath, now, now)

	// Ensure destination directory exists
	if err := os.MkdirAll(filepath.Dir(destPath), 0755); err != nil {
		return false, fmt.Errorf("failed to create destination directory: %w", err)
	}

	destFile, err := os.OpenFile(destPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0755)
	if err != nil {
		return false, fmt.Errorf("failed to open destination binary: %w", err)
	}
	defer destFile.Close()

	if _, err := io.Copy(destFile, srcFile); err != nil {
		return false, fmt.Errorf("failed to copy binary from cache: %w", err)
	}

	atomic.AddInt64(&c.hits, 1)
	return true, nil
}

// Put writes binaryPath into the cache under key atomically and triggers eviction if needed.
func (c *BinaryCache) Put(key string, binaryPath string) error {
	if !c.Enabled() || key == "" {
		return nil
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	// Ensure cache directory exists
	if err := os.MkdirAll(c.dir, 0755); err != nil {
		return fmt.Errorf("failed to create cache directory: %w", err)
	}

	srcFile, err := os.Open(binaryPath)
	if err != nil {
		return fmt.Errorf("failed to open source binary: %w", err)
	}
	defer srcFile.Close()

	tmpFile, err := os.CreateTemp(c.dir, key+".tmp.*")
	if err != nil {
		return fmt.Errorf("failed to create temp file for caching: %w", err)
	}
	tmpName := tmpFile.Name()
	defer func() {
		// Clean up temp file in case rename didn't happen
		_ = os.Remove(tmpName)
	}()

	if _, err := io.Copy(tmpFile, srcFile); err != nil {
		_ = tmpFile.Close()
		return fmt.Errorf("failed to write binary to temp cache: %w", err)
	}
	_ = tmpFile.Sync()
	_ = tmpFile.Close()

	if err := os.Chmod(tmpName, 0755); err != nil {
		return fmt.Errorf("failed to chmod temp cache binary: %w", err)
	}

	targetPath := filepath.Join(c.dir, key+".bin")
	if err := os.Rename(tmpName, targetPath); err != nil {
		return fmt.Errorf("failed to rename temp cache to target: %w", err)
	}

	// Evict if cache exceeds max size
	c.evictIfNeededLocked()

	return nil
}

type fileInfoItem struct {
	path    string
	size    int64
	modTime time.Time
}

// evictIfNeededLocked evicts oldest modified .bin files until size <= 80% of maxSizeBytes.
func (c *BinaryCache) evictIfNeededLocked() {
	entries, err := os.ReadDir(c.dir)
	if err != nil {
		return
	}

	var files []fileInfoItem
	var totalSize int64

	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".bin") {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		files = append(files, fileInfoItem{
			path:    filepath.Join(c.dir, entry.Name()),
			size:    info.Size(),
			modTime: info.ModTime(),
		})
		totalSize += info.Size()
	}

	if totalSize <= c.maxSizeBytes {
		return
	}

	// Sort oldest first
	sort.Slice(files, func(i, j int) bool {
		return files[i].modTime.Before(files[j].modTime)
	})

	targetSize := int64(float64(c.maxSizeBytes) * 0.8)
	for _, f := range files {
		if totalSize <= targetSize {
			break
		}
		if err := os.Remove(f.path); err == nil {
			totalSize -= f.size
		}
	}
}

// DoSingleflight coordinates concurrent compilation requests for the same key.
func (c *BinaryCache) DoSingleflight(key string, fn func() (interface{}, error)) (interface{}, error) {
	return c.sf.Do(key, fn)
}

// Stats returns the current cache statistics.
func (c *BinaryCache) Stats() CacheStats {
	if !c.Enabled() {
		return CacheStats{Enabled: false}
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	var entriesCount int
	var totalSize int64

	entries, err := os.ReadDir(c.dir)
	if err == nil {
		for _, entry := range entries {
			if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".bin") {
				continue
			}
			if info, err := entry.Info(); err == nil {
				entriesCount++
				totalSize += info.Size()
			}
		}
	}

	return CacheStats{
		Enabled:   true,
		Entries:   entriesCount,
		SizeBytes: totalSize,
		Hits:      atomic.LoadInt64(&c.hits),
		Misses:    atomic.LoadInt64(&c.misses),
	}
}

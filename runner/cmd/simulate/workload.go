package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	mrand "math/rand"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// ExecuteRequest mirrors the API payload accepted by the runner daemon.
type ExecuteRequest struct {
	Language string `json:"language"`
	UserCode string `json:"userCode"`
	TestCode string `json:"testCode"`
}

// ExerciseTemplate represents a self-contained code snippet and test verification.
type ExerciseTemplate struct {
	Language string
	UserCode string
	TestCode string
}

// StaticExercisePool holds 10 realistic code templates across all supported languages.
var StaticExercisePool = []ExerciseTemplate{
	{
		Language: "python",
		UserCode: "def add(a, b):\n    return a + b",
		TestCode: "Tests.equal_check(\"python add\", 5, add(2, 3))",
	},
	{
		Language: "python",
		UserCode: "def reverse_string(s):\n    return s[::-1]",
		TestCode: "Tests.equal_check(\"python reverse\", \"cba\", reverse_string(\"abc\"))",
	},
	{
		Language: "typescript",
		UserCode: "function multiply(a: number, b: number): number {\n  return a * b;\n}",
		TestCode: "Tests.equalCheck(\"ts multiply\", 12, multiply(3, 4));",
	},
	{
		Language: "typescript",
		UserCode: "function isEven(n: number): boolean {\n  return n % 2 === 0;\n}",
		TestCode: "Tests.boolCheck(\"ts isEven\", isEven(4));",
	},
	{
		Language: "go",
		UserCode: "package main\n\nfunc Add(a, b int) int {\n\treturn a + b\n}",
		TestCode: "func main() {\n\tTests.EqualCheck(\"go add\", 7, Add(3, 4))\n}",
	},
	{
		Language: "go",
		UserCode: "package main\n\nfunc IsPositive(n int) bool {\n\treturn n > 0\n}",
		TestCode: "func main() {\n\tTests.BoolCheck(\"go positive\", IsPositive(10))\n}",
	},
	{
		Language: "c",
		UserCode: "int square(int x) {\n    return x * x;\n}",
		TestCode: "int main() {\n    Tests.equal_check_int(\"c square\", 25, square(5));\n    return 0;\n}",
	},
	{
		Language: "c",
		UserCode: "int max2(int a, int b) {\n    return a > b ? a : b;\n}",
		TestCode: "int main() {\n    Tests.equal_check_int(\"c max\", 9, max2(3, 9));\n    return 0;\n}",
	},
	{
		Language: "cpp",
		UserCode: "int cube(int x) {\n    return x * x * x;\n}",
		TestCode: "int main() {\n    Tests.equal_check(\"cpp cube\", 27, cube(3));\n    return 0;\n}",
	},
	{
		Language: "cpp",
		UserCode: "bool is_negative(int n) {\n    return n < 0;\n}",
		TestCode: "int main() {\n    Tests.bool_check(\"cpp negative\", is_negative(-5));\n    return 0;\n}",
	},
}

// CornerCaseExercisePool contains invalid / heavy exercise templates to stress-test error handling and timeouts.
var CornerCaseExercisePool = []ExerciseTemplate{
	{
		Language: "python",
		UserCode: "def syntax_error(\n    pass",
		TestCode: "Tests.equal_check(\"python syntax err\", 42, 42)",
	},
	{
		Language: "python",
		UserCode: "import time\ntime.sleep(5)\nprint('done')",
		TestCode: "",
	},
	{
		Language: "typescript",
		UserCode: "function brokenSyntax(: number) { return 0; }",
		TestCode: "Tests.equalCheck(\"ts syntax err\", 0, 0);",
	},
	{
		Language: "typescript",
		UserCode: "while(true) {}\nconsole.log('done');",
		TestCode: "",
	},
	{
		Language: "go",
		UserCode: "package main\n\nfunc BrokenSyntax( {\n\treturn 42\n}",
		TestCode: "func main() {\n\tTests.EqualCheck(\"go syntax err\", 42, 42)\n}",
	},
	{
		Language: "go",
		UserCode: "package main\nimport \"time\"\nfunc main() {\n\ttime.Sleep(5 * time.Second)\n}",
		TestCode: "",
	},
	{
		Language: "c",
		UserCode: "int broken_syntax( { return 0; }",
		TestCode: "int main() { return 0; }",
	},
	{
		Language: "c",
		UserCode: "int main() { while(1) {} return 0; }",
		TestCode: "",
	},
	{
		Language: "cpp",
		UserCode: "int broken_syntax( { return 0; }",
		TestCode: "int main() { return 0; }",
	},
	{
		Language: "cpp",
		UserCode: "int main() { while(true) {} return 0; }",
		TestCode: "",
	},
}

var SupportedLanguageSet = map[string]bool{
	"python":     true,
	"typescript": true,
	"go":         true,
	"cpp":        true,
	"c":          true,
}

// WorkloadItem encapsulates a generated request and whether it was sampled as a cache hit.
type WorkloadItem struct {
	Request ExecuteRequest
	IsHit   bool
}

// WorkloadGenerator produces simulated code execution requests with configurable cache hit/miss behavior and error mix.
type WorkloadGenerator struct {
	templates       []ExerciseTemplate
	cornerTemplates []ExerciseTemplate
	cacheHitRatio   float64
	cornerRatio     float64
	nonceCounter    uint64
	mu              sync.Mutex
	rng             *mrand.Rand
}

// NewWorkloadGenerator constructs a new workload generator filtered by the requested languages with standard workload mix.
func NewWorkloadGenerator(languages []string, cacheHitRatio float64) (*WorkloadGenerator, error) {
	return NewWorkloadGeneratorWithMix(languages, cacheHitRatio, "standard")
}

// NewWorkloadGeneratorWithMix constructs a workload generator with configurable mix: "standard", "mixed" (~10% errors/timeouts), or "corner-cases".
func NewWorkloadGeneratorWithMix(languages []string, cacheHitRatio float64, mix string) (*WorkloadGenerator, error) {
	if len(languages) == 0 {
		return nil, fmt.Errorf("no languages specified")
	}

	var activeTemplates []ExerciseTemplate
	var activeCornerTemplates []ExerciseTemplate
	langSet := make(map[string]bool)

	for _, rawLang := range languages {
		l := strings.TrimSpace(strings.ToLower(rawLang))
		if l == "" {
			continue
		}
		if !SupportedLanguageSet[l] {
			return nil, fmt.Errorf("unsupported language: %q (supported: python, typescript, go, cpp, c)", l)
		}
		langSet[l] = true
	}

	if len(langSet) == 0 {
		return nil, fmt.Errorf("no valid languages specified")
	}

	for _, tmpl := range StaticExercisePool {
		if langSet[tmpl.Language] {
			activeTemplates = append(activeTemplates, tmpl)
		}
	}
	for _, tmpl := range CornerCaseExercisePool {
		if langSet[tmpl.Language] {
			activeCornerTemplates = append(activeCornerTemplates, tmpl)
		}
	}

	if len(activeTemplates) == 0 {
		return nil, fmt.Errorf("no templates available for selected languages: %v", languages)
	}

	var cornerRatio float64
	switch strings.ToLower(strings.TrimSpace(mix)) {
	case "", "standard":
		cornerRatio = 0.0
	case "mixed":
		cornerRatio = 0.10 // 10% corner cases per Plan 06 §3.A
	case "corner-cases":
		cornerRatio = 1.0
	default:
		return nil, fmt.Errorf("unknown workload mix: %q (supported: standard, mixed, corner-cases)", mix)
	}

	clampedRatio := math.Max(0.0, math.Min(1.0, cacheHitRatio))

	return &WorkloadGenerator{
		templates:       activeTemplates,
		cornerTemplates: activeCornerTemplates,
		cacheHitRatio:   clampedRatio,
		cornerRatio:     cornerRatio,
		rng:             mrand.New(mrand.NewSource(time.Now().UnixNano())),
	}, nil
}

// NextItem selects the next request item. For cache misses, a unique nonce is appended.
func (g *WorkloadGenerator) NextItem() WorkloadItem {
	g.mu.Lock()
	useCorner := g.cornerRatio > 0 && len(g.cornerTemplates) > 0 && g.rng.Float64() < g.cornerRatio
	var tmpl ExerciseTemplate
	if useCorner {
		idx := g.rng.Intn(len(g.cornerTemplates))
		tmpl = g.cornerTemplates[idx]
	} else {
		idx := g.rng.Intn(len(g.templates))
		tmpl = g.templates[idx]
	}
	isHit := g.rng.Float64() < g.cacheHitRatio
	g.mu.Unlock()

	req := ExecuteRequest{
		Language: tmpl.Language,
		UserCode: tmpl.UserCode,
		TestCode: tmpl.TestCode,
	}

	if !isHit {
		nonce := g.generateNonce()
		if req.Language == "python" {
			req.UserCode = fmt.Sprintf("%s\n# nonce: %s", req.UserCode, nonce)
		} else {
			req.UserCode = fmt.Sprintf("%s\n// nonce: %s", req.UserCode, nonce)
		}
	}

	return WorkloadItem{
		Request: req,
		IsHit:   isHit,
	}
}

// Next selects the next request.
func (g *WorkloadGenerator) Next() ExecuteRequest {
	return g.NextItem().Request
}

// NextPayload generates the next request serialized to JSON.
func (g *WorkloadGenerator) NextPayload() ([]byte, error) {
	item := g.NextItem()
	return json.Marshal(item.Request)
}

// NextItemPayload generates the next serialized JSON payload along with its cache hit classification.
func (g *WorkloadGenerator) NextItemPayload() ([]byte, bool, error) {
	item := g.NextItem()
	b, err := json.Marshal(item.Request)
	return b, item.IsHit, err
}

func (g *WorkloadGenerator) generateNonce() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	seq := atomic.AddUint64(&g.nonceCounter, 1)
	return fmt.Sprintf("%s-%x", hex.EncodeToString(b), seq)
}

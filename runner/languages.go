package main

import "time"

// LanguageConfig describes how a specific programming language is built and executed.
type LanguageConfig struct {
	ID          string            `json:"id"`
	SourceFile  string            `json:"sourceFile"`
	CompileCmd  []string          `json:"compileCmd,omitempty"`
	RunCmd      []string          `json:"runCmd"`
	Timeout     time.Duration     `json:"timeout,omitempty"`
	MemoryLimit int64             `json:"memoryLimit,omitempty"`
	Env         map[string]string `json:"env,omitempty"`
}

// SupportedLanguages defines the registry of compilers and runtimes.
var SupportedLanguages = map[string]LanguageConfig{
	"python": {
		ID:         "python",
		SourceFile: "main.py",
		RunCmd:     []string{"python3", "-u", "main.py"},
	},
	"c": {
		ID:         "c",
		SourceFile: "main.c",
		CompileCmd: []string{"gcc", "-O2", "-Wall", "main.c", "-o", "app"},
		RunCmd:     []string{"./app"},
	},
	"cpp": {
		ID:         "cpp",
		SourceFile: "main.cpp",
		CompileCmd: []string{"g++", "-O2", "-std=c++20", "main.cpp", "-o", "app"},
		RunCmd:     []string{"./app"},
	},
	"go": {
		ID:         "go",
		SourceFile: "main.go",
		CompileCmd: []string{"go", "build", "-o", "app", "main.go", "harness.go"},
		RunCmd:     []string{"./app"},
		Env: map[string]string{
			"CGO_ENABLED": "0",
			"GOARCH":      "386",
			"GODEBUG":     "madvdontneed=1",
		},
	},
	"ocaml": {
		ID:         "ocaml",
		SourceFile: "main.ml",
		CompileCmd: []string{"ocamlc", "-o", "app", "main.ml"},
		RunCmd:     []string{"./app"},
	},
	"typescript": {
		ID:         "typescript",
		SourceFile: "main.ts",
		RunCmd:     []string{"node", "--experimental-strip-types", "main.ts"},
	},
}

// GetSupportedLanguageIDs returns the ordered list of supported language keys.
func GetSupportedLanguageIDs() []string {
	return []string{"python", "c", "cpp", "go", "ocaml", "typescript"}
}

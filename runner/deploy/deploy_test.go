package deploy_test

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func getDeployDir(t *testing.T) string {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatalf("failed to get current working directory: %v", err)
	}
	return dir
}

func TestRunnerService(t *testing.T) {
	deployDir := getDeployDir(t)
	servicePath := filepath.Join(deployDir, "runner.service")

	contentBytes, err := os.ReadFile(servicePath)
	if err != nil {
		t.Fatalf("runner.service not found at %s: %v", servicePath, err)
	}

	content := string(contentBytes)
	lines := strings.Split(content, "\n")

	var currentSection string
	directives := make(map[string]map[string]string)

	for _, rawLine := range lines {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") {
			continue
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			currentSection = line[1 : len(line)-1]
			if directives[currentSection] == nil {
				directives[currentSection] = make(map[string]string)
			}
			continue
		}
		parts := strings.SplitN(line, "=", 2)
		if len(parts) == 2 && currentSection != "" {
			directives[currentSection][strings.TrimSpace(parts[0])] = strings.TrimSpace(parts[1])
		}
	}

	// 1. Check sections exist
	if directives["Unit"] == nil {
		t.Errorf("missing [Unit] section in runner.service")
	}
	if directives["Service"] == nil {
		t.Fatalf("missing [Service] section in runner.service")
	}
	if directives["Install"] == nil {
		t.Fatalf("missing [Install] section in runner.service")
	}

	// 2. Check Service properties
	svc := directives["Service"]
	if svc["Type"] != "simple" {
		t.Errorf("expected Type=simple, got %q", svc["Type"])
	}
	if svc["Restart"] != "always" {
		t.Errorf("expected Restart=always, got %q", svc["Restart"])
	}

	envFile := svc["EnvironmentFile"]
	if envFile != "/etc/runner/runner.env" && envFile != "-/etc/runner/runner.env" {
		t.Errorf("expected EnvironmentFile=/etc/runner/runner.env, got %q", envFile)
	}

	execStart := svc["ExecStart"]
	if !strings.Contains(execStart, "runner") {
		t.Errorf("ExecStart must run runner binary, got %q", execStart)
	}
	if !strings.Contains(execStart, "-port") {
		t.Errorf("ExecStart must specify -port flag, got %q", execStart)
	}
	if !strings.Contains(execStart, "-secret") {
		t.Errorf("ExecStart must specify -secret flag, got %q", execStart)
	}

	// 3. Check Install properties
	inst := directives["Install"]
	if inst["WantedBy"] != "multi-user.target" {
		t.Errorf("expected WantedBy=multi-user.target, got %q", inst["WantedBy"])
	}
}

func TestRunnerEnvExample(t *testing.T) {
	deployDir := getDeployDir(t)
	envPath := filepath.Join(deployDir, "runner.env.example")

	contentBytes, err := os.ReadFile(envPath)
	if err != nil {
		t.Fatalf("runner.env.example not found at %s: %v", envPath, err)
	}

	content := string(contentBytes)
	lines := strings.Split(content, "\n")
	envMap := make(map[string]string)

	for _, rawLine := range lines {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		parts := strings.SplitN(line, "=", 2)
		if len(parts) == 2 {
			envMap[strings.TrimSpace(parts[0])] = strings.TrimSpace(parts[1])
		}
	}

	if _, ok := envMap["PORT"]; !ok {
		t.Errorf("runner.env.example missing PORT variable")
	}
	if _, ok := envMap["RUNNER_SECRET"]; !ok {
		t.Errorf("runner.env.example missing RUNNER_SECRET variable")
	}
	if _, ok := envMap["MAX_SLOTS"]; !ok {
		t.Errorf("runner.env.example missing MAX_SLOTS variable")
	}
}

func TestCloudflaredConfigExample(t *testing.T) {
	deployDir := getDeployDir(t)
	cfgPath := filepath.Join(deployDir, "cloudflared.yml.example")

	contentBytes, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatalf("cloudflared.yml.example not found at %s: %v", cfgPath, err)
	}

	content := string(contentBytes)

	if !strings.Contains(content, "tunnel:") {
		t.Errorf("cloudflared.yml.example missing 'tunnel:'")
	}
	if !strings.Contains(content, "credentials-file:") {
		t.Errorf("cloudflared.yml.example missing 'credentials-file:'")
	}
	if !strings.Contains(content, "ingress:") {
		t.Errorf("cloudflared.yml.example missing 'ingress:'")
	}
	if !strings.Contains(content, "localhost:8080") && !strings.Contains(content, "127.0.0.1:8080") {
		t.Errorf("cloudflared.yml.example should map runner service to localhost:8080")
	}
	if !strings.Contains(content, "http_status:404") {
		t.Errorf("cloudflared.yml.example missing catch-all 404 rule")
	}
}

func TestTuneSystemScript(t *testing.T) {
	deployDir := getDeployDir(t)
	scriptPath := filepath.Join(deployDir, "tune-system.sh")

	info, err := os.Stat(scriptPath)
	if err != nil {
		t.Fatalf("tune-system.sh not found at %s: %v", scriptPath, err)
	}

	// Verify executable permission
	if info.Mode()&0111 == 0 {
		t.Errorf("tune-system.sh is not executable")
	}

	// Test dry run mode
	cmd := exec.Command(scriptPath, "--dry-run")
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("tune-system.sh --dry-run failed: %v, output: %s", err, string(output))
	}

	outStr := string(output)
	if !strings.Contains(outStr, "HandleLidSwitch=ignore") {
		t.Errorf("expected dry-run output to reference HandleLidSwitch=ignore, got: %s", outStr)
	}
	if !strings.Contains(outStr, "performance") {
		t.Errorf("expected dry-run output to reference performance governor, got: %s", outStr)
	}

	// Test writing to custom config directory
	tmpDir := t.TempDir()
	confDir := filepath.Join(tmpDir, "logind.conf.d")
	cmd = exec.Command(scriptPath, "--dry-run", "--config-dir", confDir)
	output, err = cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("tune-system.sh --dry-run --config-dir failed: %v, output: %s", err, string(output))
	}

	// Test non-dry-run mode into a mock directory (root-safe)
	mockEtc := filepath.Join(tmpDir, "etc-logind")
	cmd = exec.Command(scriptPath, "--config-dir", mockEtc, "--skip-governor")
	output, err = cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("tune-system.sh custom config dir failed: %v, output: %s", err, string(output))
	}

	confFile := filepath.Join(mockEtc, "runner.conf")
	confBytes, err := os.ReadFile(confFile)
	if err != nil {
		t.Fatalf("failed to read created runner.conf at %s: %v", confFile, err)
	}
	confContent := string(confBytes)
	for _, expected := range []string{
		"HandleLidSwitch=ignore",
		"HandleLidSwitchExternalPower=ignore",
		"HandleLidSwitchDocked=ignore",
	} {
		if !strings.Contains(confContent, expected) {
			t.Errorf("runner.conf missing %q, got: %s", expected, confContent)
		}
	}
}

func TestVerifyHostScript(t *testing.T) {
	deployDir := getDeployDir(t)
	scriptPath := filepath.Join(deployDir, "verify-host.sh")

	info, err := os.Stat(scriptPath)
	if err != nil {
		t.Fatalf("verify-host.sh not found at %s: %v", scriptPath, err)
	}

	if info.Mode()&0111 == 0 {
		t.Errorf("verify-host.sh is not executable")
	}

	// 1. Run standard check on host
	cmd := exec.Command(scriptPath)
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("verify-host.sh failed: %v, output: %s", err, string(output))
	}

	outStr := string(output)
	for _, tool := range []string{"bwrap", "prlimit", "python3", "gcc", "g++", "go", "ocamlc", "node"} {
		if !strings.Contains(outStr, tool) {
			t.Errorf("verify-host.sh stdout should mention tool %q, got: %s", tool, outStr)
		}
	}

	// 2. Run JSON output check
	cmdJSON := exec.Command(scriptPath, "--json")
	jsonOutput, err := cmdJSON.CombinedOutput()
	if err != nil {
		t.Fatalf("verify-host.sh --json failed: %v, output: %s", err, string(jsonOutput))
	}

	var jsonResult struct {
		Status string `json:"status"`
		Core   struct {
			Bwrap   map[string]interface{} `json:"bwrap"`
			Prlimit map[string]interface{} `json:"prlimit"`
		} `json:"core"`
		Toolchains map[string]interface{} `json:"toolchains"`
	}

	if err := json.Unmarshal(jsonOutput, &jsonResult); err != nil {
		t.Fatalf("failed to unmarshal JSON: %v", err)
	}

	if jsonResult.Status == "" {
		t.Errorf("expected jsonResult.Status not to be empty")
	}
}

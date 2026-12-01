package interleaf

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const babeldocExecutableEnv = "INTERLEAF_BABELDOC_EXECUTABLE"

var errBabelDOCRuntimeRequired = errors.New("保留版式翻译需要 Microsoft Visual C++ 运行库")

type babeldocEngine struct {
	executable string
	launcher   string
	revision   string
}

func (e babeldocEngine) checkRuntime(ctx context.Context) error {
	if e.launcher == "" {
		return nil
	}
	// Python itself may depend on these files before it can run the probe.
	if windows := os.Getenv("SystemRoot"); runtime.GOOS == "windows" && filepath.IsAbs(windows) {
		for _, library := range []string{"msvcp140.dll", "msvcp140_1.dll", "vcruntime140.dll", "vcruntime140_1.dll"} {
			if _, err := os.Stat(filepath.Join(windows, "System32", library)); os.IsNotExist(err) {
				return errBabelDOCRuntimeRequired
			}
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	work, err := os.MkdirTemp("", "interleaf-translation-runtime-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	cmd := exec.CommandContext(ctx, e.executable, "-B", e.launcher, "--interleaf-check-runtime")
	cmd.Dir = work
	cmd.Env = babeldocEnvironment(cmd.Environ())
	cmd.Env = append(cmd.Env, "HOME="+work, "USERPROFILE="+work, "TMP="+work, "TEMP="+work)
	configureBabelDOCCommand(cmd)
	if err = cmd.Run(); err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			switch uint32(exit.ExitCode()) {
			case 73, 0xc0000135, 0xc0000139:
				return errBabelDOCRuntimeRequired
			}
		}
	}
	return err
}

func resolveBabelDOCEngine() (babeldocEngine, error) {
	override := os.Getenv(babeldocExecutableEnv)
	executable := override
	if executable == "" {
		executable = "pdf2zh_next"
	} else if !filepath.IsAbs(executable) {
		return babeldocEngine{}, bilingualFailure("请为版式翻译引擎设置绝对可执行文件路径")
	}
	resolved, err := exec.LookPath(executable)
	var launcher string
	if err != nil || !filepath.IsAbs(resolved) || runtime.GOOS == "windows" && !strings.EqualFold(filepath.Ext(resolved), ".exe") {
		// An existing Windows installation may already have a working engine
		// and saved translations keyed to it.
		if override == "" {
			resolved, launcher = packagedBabelDOCPaths()
		}
		if launcher == "" {
			return babeldocEngine{}, bilingualFailure("未找到本机翻译引擎")
		}
	}
	target, err := filepath.EvalSymlinks(resolved)
	if err != nil {
		return babeldocEngine{}, bilingualFailure("无法读取版式翻译引擎")
	}
	info, err := os.Stat(target)
	if err != nil || !info.Mode().IsRegular() {
		return babeldocEngine{}, bilingualFailure("无法读取版式翻译引擎")
	}
	root := filepath.Dir(filepath.Dir(target))
	var launcherRevision string
	if launcher != "" {
		root = filepath.Dir(launcher)
		body, err := limitedBilingualRead(launcher, 1<<20)
		if err != nil {
			return babeldocEngine{}, bilingualFailure("无法读取版式翻译引擎")
		}
		launcherRevision = "\x00" + sourceKey(string(body))
	}
	revision := sourceKey(fmt.Sprintf("pdf2zh-next-cli-1\x00%s\x00%d\x00%d\x00%s%s",
		target, info.Size(), info.ModTime().UnixNano(), babeldocPackageRevision(root), launcherRevision))
	return babeldocEngine{executable: resolved, launcher: launcher, revision: revision}, nil
}

func packagedBabelDOCPaths() (python, launcher string) {
	if runtime.GOOS != "windows" {
		return "", ""
	}
	server, err := os.Executable()
	if err != nil {
		return "", ""
	}
	bundle := filepath.Join(filepath.Dir(server), "..", "babeldoc")
	python = filepath.Join(bundle, "python.exe")
	launcher = filepath.Join(bundle, "interleaf-pdf2zh.py")
	packages := filepath.Join(bundle, "Lib", "site-packages")
	for _, file := range []string{python, launcher,
		filepath.Join(packages, "pdf2zh_next", "main.py"),
		filepath.Join(packages, "babeldoc", "__init__.py")} {
		if info, err := os.Stat(file); err != nil || !info.Mode().IsRegular() {
			return "", ""
		}
	}
	return python, launcher
}

// Venv launchers do not change when their Python packages are upgraded in place.
func babeldocPackageRevision(root string) string {
	candidates := []string{filepath.Join(root, "Lib", "site-packages")}
	lib := filepath.Join(root, "lib")
	entries, _ := os.ReadDir(lib)
	for _, entry := range entries {
		if entry.IsDir() && strings.HasPrefix(entry.Name(), "python") {
			candidates = append(candidates, filepath.Join(lib, entry.Name(), "site-packages"))
		}
	}
	var revision strings.Builder
	for _, path := range candidates {
		packages, _ := os.ReadDir(path)
		for _, pkg := range packages {
			name := pkg.Name()
			if !pkg.IsDir() || !strings.HasSuffix(name, ".dist-info") ||
				(!strings.HasPrefix(name, "babeldoc-") && !strings.HasPrefix(name, "pdf2zh_next-")) {
				continue
			}
			meta, err := limitedBilingualRead(filepath.Join(path, name, "METADATA"), 1<<20)
			if err == nil {
				fmt.Fprintf(&revision, "%s\x00%s\x00", name, sourceKey(string(meta)))
			}
		}
	}
	return revision.String()
}

// translate runs the local engine in work, which contains the frozen original.pdf.
// The caller owns work and removes its intermediate files after the job.
func (e babeldocEngine) translate(ctx context.Context, work string, conn APIConnection, model, prompt string, report func(babeldocProgressSample)) ([]byte, error) {
	endpoint := resolveAPIEndpoint(conn)
	model = strings.TrimSpace(model)
	base := strings.TrimSuffix(endpoint.Base, "/chat/completions")
	if endpoint.Protocol != "openai" || model == "" || validateAPIURL(base) != nil {
		return nil, bilingualFailure("版式翻译需要可用的 OpenAI 兼容连接和翻译模型")
	}
	key := strings.TrimSpace(conn.Key)
	if key == "" {
		u, _ := url.Parse(base)
		switch u.Hostname() {
		case "localhost", "127.0.0.1", "::1":
			// The engine requires a nonempty key even for a keyless local server.
			key = "interleaf-local"
		default:
			return nil, bilingualFailure("请在 AI 设置中为 OpenAI 兼容连接配置 API 密钥")
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	cache, err := os.UserCacheDir()
	if err != nil {
		return nil, bilingualFailure("无法定位版式翻译引擎的缓存目录")
	}
	// Both pdf2zh_next configuration and BabelDOC assets resolve paths beneath
	// Python's home directory. Keep the engine home independent of operator
	// settings and reuse downloaded assets between jobs.
	home := filepath.Join(cache, "Interleaf", "BabelDOC", e.revision)
	if err := os.MkdirAll(home, 0700); err != nil {
		return nil, bilingualFailure("无法准备版式翻译引擎的缓存目录")
	}
	output := filepath.Join(work, "output")
	if err := os.Mkdir(output, 0700); err != nil {
		return nil, bilingualFailure("无法准备版式翻译输出目录")
	}
	args := []string{
		"--openai", "--lang-in", "en", "--lang-out", "zh", "--output", output,
		"--no-dual", "--watermark-output-mode", "no_watermark", "--ignore-cache",
		filepath.Join(work, "original.pdf"),
	}
	if e.launcher != "" {
		args = append([]string{"-B", e.launcher}, args...)
	}
	cmd := exec.CommandContext(ctx, e.executable, args...)
	cmd.Dir = work
	cmd.WaitDelay = 3 * time.Second
	configureBabelDOCCommand(cmd)
	cmd.Env = babeldocEnvironment(cmd.Environ())
	cmd.Env = append(cmd.Env,
		"HOME="+home, "USERPROFILE="+home,
		"TMPDIR="+work, "TMP="+work, "TEMP="+work,
		"PYTHONNOUSERSITE=1",
		"PDF2ZH_OPENAI_BASE_URL="+base,
		"PDF2ZH_OPENAI_API_KEY="+key,
		"PDF2ZH_OPENAI_MODEL="+model,
		"PDF2ZH_CUSTOM_SYSTEM_PROMPT="+prompt,
	)
	if report != nil {
		// Force Rich to advance its terminal display on the pipe, including on
		// Windows. The reader discards all but known phase names and counters.
		cmd.Env = append(cmd.Env, "TTY_COMPATIBLE=1", "TTY_INTERACTIVE=1", "TERM=xterm-256color",
			"COLUMNS=160", "LINES=60", "NO_COLOR=1", "PYTHONIOENCODING=utf-8")
		cmd.Stdout = &babeldocProgressConsole{report: report}
	}
	// Never put raw console text in job state or logs. It can include private
	// provider responses, files, and keys. Stderr goes to the null device.
	runErr := cmd.Run()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if runErr != nil {
		return nil, bilingualFailure("版式翻译引擎运行失败，请检查模型和 API 设置")
	}
	translated := filepath.Join(output, "original.no_watermark.zh.mono.pdf")
	// A PDF-level failure may leave the CLI with status zero. Require its
	// canonical mono result in this fresh work directory before publishing.
	info, err := os.Lstat(translated)
	if err != nil || !info.Mode().IsRegular() {
		return nil, bilingualFailure("版式翻译未生成单语 PDF，请检查模型和 API 设置")
	}
	data, err := limitedBilingualRead(translated, bilingualFileLimit)
	if err != nil || !bytes.HasPrefix(data, []byte("%PDF-")) || !bytes.HasSuffix(bytes.TrimSpace(data), []byte("%%EOF")) {
		return nil, bilingualFailure("版式翻译未生成有效 PDF，或文件超过大小上限")
	}
	return data, nil
}

func babeldocEnvironment(inherited []string) []string {
	environment := make([]string, 0, len(inherited))
	for _, entry := range inherited {
		name, _, _ := strings.Cut(entry, "=")
		name = strings.ToUpper(name)
		// Supply only the selected model's credentials to the translation
		// child. The Interleaf environment grants access to the library server.
		if !strings.HasPrefix(name, "PDF2ZH_") && !strings.HasPrefix(name, "OPENAI_") &&
			!strings.HasPrefix(name, "PYTHON") && !strings.HasPrefix(name, "INTERLEAF_") {
			environment = append(environment, entry)
		}
	}
	return environment
}

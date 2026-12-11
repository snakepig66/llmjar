// Command codemod applies deterministic, AST-driven source rewrites to the
// llmjar repository:
//
//   - interface{} -> any (empty interface type expressions only)
//   - reflect.Ptr -> reflect.Pointer
//   - app-layer encoding/json marshal/unmarshal/decode calls -> common wrappers
//
// The default mode is a dry run that lists every rewrite, report-only site and
// skipped site. Rewrites are driven by go/parser + go/printer + gofmt, never by
// textual substitution, so comments and strings are never touched. Running the
// tool twice in write mode is a no-op on the second run.
package main

import (
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// skipDirs are repository trees that are not Go source targets: generated
// frontend/desktop assets, tool outputs, documentation and test data.
var skipDirs = map[string]bool{
	".git":         true,
	".github":      true,
	".agents":      true,
	"node_modules": true,
	"web":          true,
	"site":         true,
	"electron":     true,
	"android":      true,
	"bin":          true,
	"assets":       true,
	"docs":         true,
	"testdata":     true,
	"vendor":       true,
}

// Options configures a codemod run.
type Options struct {
	Root  string
	Write bool
	Out   io.Writer
}

// Result summarizes what a run found.
type Result struct {
	Root         string
	Rewrites     []Site
	Reports      []Site
	Skips        []Site
	FilesChanged int
}

// Run walks Root and applies the codemod rules to every regular .go file.
func Run(opts Options) (Result, error) {
	res := Result{Root: opts.Root}
	root, err := filepath.Abs(opts.Root)
	if err != nil {
		return res, err
	}
	if info, err := os.Stat(root); err != nil {
		return res, err
	} else if !info.IsDir() {
		return res, fmt.Errorf("%s is not a directory", root)
	}

	var paths []string
	err = filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			if path != root && skipDirs[entry.Name()] {
				return fs.SkipDir
			}
			return nil
		}
		if strings.HasSuffix(entry.Name(), ".go") {
			paths = append(paths, path)
		}
		return nil
	})
	if err != nil {
		return res, err
	}

	for _, path := range paths {
		relPath, err := filepath.Rel(root, path)
		if err != nil {
			return res, err
		}
		relPath = filepath.ToSlash(relPath)
		src, err := os.ReadFile(path)
		if err != nil {
			return res, err
		}
		out, sites, changed, err := rewriteSource(relPath, src)
		if err != nil {
			return res, fmt.Errorf("%s: %w", relPath, err)
		}
		for _, site := range sites {
			switch site.Kind {
			case KindRewrite:
				res.Rewrites = append(res.Rewrites, site)
			case KindReport:
				res.Reports = append(res.Reports, site)
			case KindSkip:
				res.Skips = append(res.Skips, site)
			}
		}
		if !changed {
			continue
		}
		res.FilesChanged++
		if opts.Write {
			if err := os.WriteFile(path, out, 0o644); err != nil {
				return res, err
			}
		}
	}

	if opts.Out != nil {
		printResult(opts.Out, res, opts.Write)
	}
	return res, nil
}

func printResult(w io.Writer, res Result, write bool) {
	for _, site := range res.Rewrites {
		fmt.Fprintln(w, site.String())
	}
	for _, site := range res.Reports {
		fmt.Fprintln(w, site.String())
	}
	for _, site := range res.Skips {
		fmt.Fprintln(w, site.String())
	}
	verb := "would change"
	if write {
		verb = "changed"
	}
	fmt.Fprintf(w, "codemod: %d rewrite(s) in %d file(s) %s; %d report-only site(s); %d skipped site(s)\n",
		len(res.Rewrites), res.FilesChanged, verb, len(res.Reports), len(res.Skips))
}

func main() {
	root := flag.String("root", ".", "repository root to scan")
	write := flag.Bool("write", false, "rewrite files in place (default is a dry run)")
	check := flag.Bool("check", false, "exit 1 when rewrites are pending")
	flag.Usage = func() {
		fmt.Fprintf(flag.CommandLine.Output(), "usage: codemod [-root DIR] [-write] [-check]\n")
		flag.PrintDefaults()
	}
	flag.Parse()

	res, err := Run(Options{Root: *root, Write: *write, Out: os.Stdout})
	if err != nil {
		fmt.Fprintf(os.Stderr, "codemod: %v\n", err)
		os.Exit(2)
	}
	if *check && !*write && len(res.Rewrites) > 0 {
		os.Exit(1)
	}
}

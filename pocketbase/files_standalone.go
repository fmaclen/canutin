//go:build standalone

package main

import (
	"embed"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"ganigeorgiev.com/pocketbase/pocketbase"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/plugins/jsvm"
	"ganigeorgiev.com/pocketbase/pocketbase/plugins/migratecmd"
	"github.com/dop251/goja"
	"github.com/dop251/goja_nodejs/buffer"
	"github.com/dop251/goja_nodejs/console"
	"github.com/dop251/goja_nodejs/process"
	"github.com/dop251/goja_nodejs/require"
)

// The `all:` prefix keeps the frontend's `_app` directory, which embed skips by default.
//
//go:embed all:frontend
var embeddedFrontend embed.FS

//go:embed pb_migrations/*.js
var embeddedMigrations embed.FS

// Packaged builds carry the frontend and migrations inside the executable, and write nothing but
// user data.
func newApp() (*pocketbase.PocketBase, fs.FS, error) {
	// PocketBase derives the data directory from how the command was typed, so a binary found through
	// PATH would open a new, empty database in whatever directory it was started from.
	executable, err := os.Executable()
	if err != nil {
		return nil, nil, fmt.Errorf("locate executable: %w", err)
	}
	if executable, err = filepath.EvalSymlinks(executable); err != nil {
		return nil, nil, fmt.Errorf("resolve executable: %w", err)
	}
	app := pocketbase.NewWithConfig(pocketbase.Config{
		DefaultDataDir: filepath.Join(filepath.Dir(executable), "pb_data"),
	})

	if err := registerEmbeddedMigrations(); err != nil {
		return nil, nil, err
	}
	if err := migratecmd.Register(app, app.RootCmd, migratecmd.Config{TemplateLang: migratecmd.TemplateLangJS}); err != nil {
		return nil, nil, err
	}

	frontend, err := fs.Sub(embeddedFrontend, "frontend")
	return app, frontend, err
}

// registerEmbeddedMigrations does what the jsvm plugin does for a directory on disk, which is the only
// source it supports: same JavaScript globals, and the same file names as migration identities, so
// existing databases recognize what they already applied.
func registerEmbeddedMigrations() error {
	files, err := fs.Glob(embeddedMigrations, "pb_migrations/*.js")
	if err != nil {
		return err
	}
	registry := new(require.Registry)
	for _, file := range files {
		content, err := embeddedMigrations.ReadFile(file)
		if err != nil {
			return err
		}

		vm := goja.New()
		registry.Enable(vm)
		console.Enable(vm)
		process.Enable(vm)
		buffer.Enable(vm)
		jsvm.BindCore(vm)
		jsvm.BindDbx(vm)
		jsvm.BindSecurity(vm)
		jsvm.BindInflector(vm)
		jsvm.BindOS(vm)
		jsvm.BindFilepath(vm)
		jsvm.BindHTTP(vm)
		jsvm.BindFilesystem(vm)
		jsvm.BindForms(vm)
		jsvm.BindMails(vm)

		name := filepath.Base(file)
		if err := vm.Set("migrate", func(up, down func(txApp core.App) error) {
			core.AppMigrations.Register(up, down, name)
		}); err != nil {
			return err
		}
		if _, err := vm.RunScript(name, string(content)); err != nil {
			return fmt.Errorf("load migration %s: %w", name, err)
		}
	}
	return nil
}

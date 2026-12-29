//go:build !standalone

package main

import (
	"io/fs"
	"os"

	"ganigeorgiev.com/pocketbase/pocketbase"
	"ganigeorgiev.com/pocketbase/pocketbase/plugins/jsvm"
	"ganigeorgiev.com/pocketbase/pocketbase/plugins/migratecmd"
)

// Development builds read the frontend and migrations from the checkout, relative to pocketbase/, so
// neither needs a recompile. Schema changes made through the API are written back as migrations.
func newApp() (*pocketbase.PocketBase, fs.FS, error) {
	app := pocketbase.New()
	if err := jsvm.Register(app, jsvm.Config{MigrationsDir: "pb_migrations"}); err != nil {
		return nil, nil, err
	}
	err := migratecmd.Register(app, app.RootCmd, migratecmd.Config{
		Automigrate:  true,
		TemplateLang: migratecmd.TemplateLangJS,
		Dir:          "pb_migrations",
	})
	return app, os.DirFS("../build"), err
}

//go:build bundled

package main

import (
	"embed"
	"io/fs"
	"net/http"
)

//go:embed dist
var assets embed.FS

func staticFiles() http.FileSystem {
	web, err := fs.Sub(assets, "dist")
	if err != nil {
		panic(err)
	}
	return http.FS(web)
}

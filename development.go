//go:build !bundled

package main

import "net/http"

func staticFiles() http.FileSystem { return http.Dir("dist") }

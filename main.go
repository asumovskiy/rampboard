package main

import (
	"context"
	"errors"
	"flag"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	addr := flag.String("listen", "127.0.0.1:8844", "local HTTP address")
	demo := flag.Bool("demo", false, "seed an empty database for today's shift (UTC+3)")
	flag.Parse()
	if err := run(*addr, *demo); err != nil {
		slog.Error(err.Error())
		os.Exit(1)
	}
}

func run(addr string, demo bool) error {
	dsn := os.Getenv("RAMP_DATABASE")
	if dsn == "" {
		return errors.New("set RAMP_DATABASE to a dedicated PostgreSQL DSN")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return errors.New("invalid RAMP_DATABASE")
	}
	config.ConnConfig.ConnectTimeout = 5 * time.Second
	config.MaxConns = 12
	db, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return errors.New("could not initialize PostgreSQL pool")
	}
	defer db.Close()
	seed := ""
	if demo {
		seed = time.Now().UTC().Add(3 * time.Hour).Format(time.DateOnly)
	}
	initCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	err = migrate(initCtx, db, seed)
	cancel()
	if err != nil {
		_, code := failure(err)
		return errors.New("database setup failed (" + code + "); check the connection, migration checksums and btree_gist privileges")
	}
	s := &service{db: db}
	go listen(ctx, config.ConnConfig, &s.events)
	server := &http.Server{Addr: addr, Handler: s.routes(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
		WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10,
		BaseContext: func(net.Listener) context.Context { return ctx }}
	done := make(chan error, 1)
	go func() { done <- server.ListenAndServe() }()
	slog.Info("Rampboard", "address", addr)
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		return server.Shutdown(shutdown)
	}
}

package main

import (
	"context"
	"crypto/sha256"
	"embed"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed sql/*.sql
var migrations embed.FS

// migrate takes a transaction-scoped lock so multiple fresh instances can start together.
// A checksum prevents silently accepting a different schema under the same migration ID.
func migrate(ctx context.Context, db *pgxpool.Pool, seedDay string) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(74432791)`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `create table if not exists public.ramp_migrations (
			name text primary key, digest text not null, applied timestamptz not null default now())`); err != nil {
			return err
		}
		for _, name := range []string{"001_schedule.sql"} {
			contents, err := migrations.ReadFile("sql/" + name)
			if err != nil {
				return err
			}
			digest := fmt.Sprintf("%x", sha256.Sum256(contents))
			var stored string
			err = tx.QueryRow(ctx, "select digest from public.ramp_migrations where name=$1", name).Scan(&stored)
			switch err {
			case nil:
				if digest != stored {
					return fmt.Errorf("migration %s has changed", name)
				}
				continue
			case pgx.ErrNoRows:
			default:
				return err
			}
			if _, err := tx.Exec(ctx, string(contents)); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `insert into public.ramp_migrations(name,digest) values ($1,$2)`, name, digest); err != nil {
				return err
			}
		}
		if seedDay != "" {
			var empty bool
			if err := tx.QueryRow(ctx, "select not exists(select from ramp.slot)").Scan(&empty); err != nil {
				return err
			}
			if empty {
				seed, err := migrations.ReadFile("sql/demo.sql")
				if err != nil {
					return err
				}
				if _, err = tx.Exec(ctx, string(seed), seedDay); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

// LISTEN needs a dedicated session. Reconnects invalidate every cached view, so missing a
// notification while PostgreSQL restarts cannot permanently hide a committed change.
func listen(ctx context.Context, cfg *pgx.ConnConfig, events *hub) {
	for ctx.Err() == nil {
		conn, err := pgx.ConnectConfig(ctx, cfg)
		if err == nil {
			_, err = conn.Exec(ctx, "listen ramp_changed")
			if err == nil {
				events.broadcast()
			}
			for err == nil {
				_, err = conn.WaitForNotification(ctx)
				if err == nil {
					events.broadcast()
				}
			}
			_ = conn.Close(context.Background())
		}
		if ctx.Err() != nil {
			return
		}
		slog.Warn("PostgreSQL notifications interrupted; reconnecting")
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}

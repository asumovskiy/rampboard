package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

type service struct {
	db     *pgxpool.Pool
	events hub
}

func (s *service) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/board", s.board)
	mux.HandleFunc("GET /healthz", s.ready)
	mux.Handle("GET /api/changes", &s.events)
	mux.HandleFunc("POST /api/options", s.mutate("options"))
	mux.HandleFunc("POST /api/slots", s.mutate("create"))
	mux.HandleFunc("PUT /api/slots/{id}", s.mutate("edit"))
	mux.HandleFunc("POST /api/slots/{id}/cancel", s.mutate("cancel"))
	mux.HandleFunc("POST /api/slots/{id}/restore", s.mutate("restore"))
	mux.Handle("GET /", http.FileServer(staticFiles()))
	protected := http.NewCrossOriginProtection().Handler(mux)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host, _, err := net.SplitHostPort(r.Host)
		if err != nil {
			host = strings.Trim(r.Host, "[]")
		}
		if host != "localhost" && host != "127.0.0.1" && host != "::1" {
			http.Error(w, "Local host required", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")
		protected.ServeHTTP(w, r)
	})
}

func (s *service) ready(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := s.db.Ping(ctx); err != nil {
		problem(w, 503, "unavailable")
		return
	}
	write(w, 200, []byte(`{"ready":true}`))
}

func (s *service) board(w http.ResponseWriter, r *http.Request) {
	day := r.URL.Query().Get("day")
	date, err := time.Parse(time.DateOnly, day)
	if err != nil || date.Year() < 2000 || date.Year() > 2099 {
		problem(w, 400, "invalid_day")
		return
	}
	s.query(w, r, 200, "select ramp.board($1)", day)
}

func (s *service) mutate(op string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		content, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if content != "application/json" {
			problem(w, 415, "json_required")
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4096))
		if err != nil {
			problem(w, 413, "too_large")
			return
		}
		var object map[string]json.RawMessage
		if json.Unmarshal(body, &object) != nil || object == nil {
			problem(w, 400, "invalid_request")
			return
		}
		if op == "options" {
			s.query(w, r, 200, "select ramp.options($1)", body)
			return
		}
		var id int64
		status := 201
		if op != "create" {
			id, err = strconv.ParseInt(r.PathValue("id"), 10, 32)
			if err != nil || id < 1 {
				problem(w, 400, "invalid_request")
				return
			}
			status = 200
		}
		s.query(w, r, status, "select ramp.write_slot($1,$2,$3)", op, int32(id), body)
	}
}

func (s *service) query(w http.ResponseWriter, r *http.Request, status int, sql string, args ...any) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	var result json.RawMessage
	err := s.db.QueryRow(ctx, sql, args...).Scan(&result)
	if err != nil {
		status, code := failure(err)
		if status >= 500 {
			slog.Error("database request failed", "code", code)
		}
		problem(w, status, code)
		return
	}
	write(w, status, result)
}

func failure(err error) (int, string) {
	var e *pgconn.PgError
	if !errors.As(err, &e) {
		return 503, "unavailable"
	}
	switch e.Code {
	case "RB001":
		return 404, "missing"
	case "RB002":
		return 409, "stale"
	case "RB003":
		return 422, "incompatible_gate"
	case "23P01":
		if e.ConstraintName == "truck_busy" {
			return 409, "truck_busy"
		}
		return 409, "gate_busy"
	case "40P01", "40001":
		return 409, "retry"
	case "57014", "55P03":
		return 503, "unavailable"
	}
	if e.Code == "RB004" || strings.HasPrefix(e.Code, "22") || strings.HasPrefix(e.Code, "23") {
		return 422, "invalid_request"
	}
	return 500, "internal"
}

func problem(w http.ResponseWriter, status int, code string) {
	data, _ := json.Marshal(map[string]string{"error": code})
	write(w, status, data)
}

func write(w http.ResponseWriter, status int, data []byte) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

func request(h http.Handler, method, path, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "http://127.0.0.1:8844"+path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestRejectBeforeSQL(t *testing.T) {
	h := new(service).routes()
	for _, tc := range []struct {
		method, path, body string
		want               int
	}{
		{"GET", "/api/board?day=2026-02-29", "", 400},
		{"GET", "/api/board?day=1999-12-31", "", 400},
		{"GET", "/api/board", "", 400},
		{"PUT", "/api/slots/0", "{}", 400},
		{"POST", "/api/slots/2147483648/cancel", "{}", 400},
		{"POST", "/api/slots", "null", 400},
		{"POST", "/api/options", "[]", 400},
		{"POST", "/api/slots", "{}{}", 400},
		{"POST", "/api/slots", strings.Repeat("x", 4097), 413},
	} {
		w := request(h, tc.method, tc.path, tc.body)
		if w.Code != tc.want || !json.Valid(w.Body.Bytes()) {
			t.Errorf("%s: %d %s", tc.path, w.Code, w.Body)
		}
	}
}

func TestRequestBoundaries(t *testing.T) {
	for _, tc := range []struct {
		host, origin, content string
		want                  int
	}{
		{"localhost:8844", "https://example.invalid", "application/json", 403},
		{"other.invalid", "", "application/json", 403},
		{"127.0.0.1", "", "text/plain", 415},
	} {
		r := httptest.NewRequest("POST", "http://"+tc.host+"/api/slots", nil)
		r.Header.Set("Origin", tc.origin)
		r.Header.Set("Content-Type", tc.content)
		w := httptest.NewRecorder()
		new(service).routes().ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Errorf("got %d want %d", w.Code, tc.want)
		}
	}
}

func TestPublicErrors(t *testing.T) {
	for _, tc := range []struct {
		err    error
		status int
		code   string
	}{
		{errors.New("connection disappeared"), 503, "unavailable"},
		{&pgconn.PgError{Code: "23P01", ConstraintName: "truck_busy"}, 409, "truck_busy"},
		{&pgconn.PgError{Code: "23P01", ConstraintName: "gate_busy"}, 409, "gate_busy"},
		{&pgconn.PgError{Code: "RB002"}, 409, "stale"},
		{&pgconn.PgError{Code: "40P01"}, 409, "retry"},
		{&pgconn.PgError{Code: "23514"}, 422, "invalid_request"},
		{&pgconn.PgError{Code: "XX000", Message: "sensitive detail"}, 500, "internal"},
	} {
		if status, code := failure(tc.err); status != tc.status || code != tc.code {
			t.Errorf("%d %s", status, code)
		}
	}
}

func TestSlowEventClient(t *testing.T) {
	h := new(hub)
	a, closeA := h.subscribe()
	b, closeB := h.subscribe()
	defer closeB()
	<-a
	<-b
	for i := 0; i < 1000; i++ {
		h.broadcast()
		<-a
	}
	closeA()
	h.broadcast()
	if len(a) != 0 || len(b) != 1 {
		t.Fatal("events must coalesce and unsubscribed clients must stay empty")
	}
}

// The integration suite only drops a database it just created. No existing tables
// or rows on the test server are modified.
func isolated(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("RAMP_TEST_DATABASE")
	if dsn == "" {
		t.Skip("set RAMP_TEST_DATABASE on a disposable cluster with CREATEDB")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = admin.Close(ctx) })
	name := fmt.Sprintf("ramp_test_%d", time.Now().UnixNano())
	quoted := pgx.Identifier{name}.Sanitize()
	if _, err = admin.Exec(ctx, "create database "+quoted); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := admin.Exec(ctx, "drop database "+quoted+" with (force)"); err != nil {
			t.Error(err)
		}
	})
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.Database = name
	cfg.MaxConns = 12
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return db
}

const day = "2026-02-18"
const slot = `{"day":"2026-02-18","gate":1,"start":540,"minutes":60,"kind":"in","cargo":"dry","carrier":"Айс","plate":"а 123 мк-77"}`

func TestPostgres(t *testing.T) {
	ctx := context.Background()
	db := isolated(t)
	if err := migrate(ctx, db, ""); err != nil {
		t.Fatal(err)
	}
	s := &service{db: db}
	h := s.routes()
	expect := func(status int, method, url, body, has string) []byte {
		t.Helper()
		w := request(h, method, url, body)
		if w.Code != status || !bytes.Contains(w.Body.Bytes(), []byte(has)) {
			t.Fatalf("%s %s: got %d %s, need %d %s", method, url, w.Code, w.Body, status, has)
		}
		return w.Body.Bytes()
	}
	expect(200, "GET", "/healthz", "", "ready")
	expect(422, "POST", "/api/options", `{}`, "invalid_request")
	expect(422, "POST", "/api/slots", strings.Replace(slot, "dry", "cold", 1), "incompatible_gate")
	expect(422, "POST", "/api/slots", strings.Replace(slot, "540", "1185", 1), "invalid_request")
	expect(422, "POST", "/api/slots", strings.Replace(slot, "540", "541", 1), "invalid_request")
	expect(404, "POST", "/api/slots/100/cancel", `{"version":1}`, "missing")
	var created struct{ ID int }
	if err := json.Unmarshal(expect(201, "POST", "/api/slots", slot, "A123MK77"), &created); err != nil {
		t.Fatal(err)
	}
	url := fmt.Sprintf("/api/slots/%d", created.ID)
	expect(409, "POST", "/api/slots", strings.Replace(slot, "123", "234", 1), "gate_busy")
	expect(409, "POST", "/api/slots", strings.Replace(strings.Replace(slot, `"gate":1`, `"gate":2`, 1), "а 123 мк-77", "A123MK77", 1), "truck_busy")
	expect(201, "POST", "/api/slots", strings.Replace(slot, "540", "600", 1), "A123MK77")
	expect(409, "POST", url+"/cancel", `{"version":2}`, "stale")
	expect(200, "POST", url+"/cancel", `{"version":1}`, "true")
	expect(200, "POST", url+"/restore", `{"version":2}`, "false")
	moved := strings.Replace(slot, `"2026-02-18"`, `"2026-02-19","version":3`, 1)
	expect(200, "PUT", url, moved, "2026-02-19")
	expect(409, "PUT", url, moved, "stale")
	for _, d := range []string{day, "2026-02-19"} {
		expect(200, "GET", "/api/board?day="+d, "", "edited")
	}
	var n int
	if err := db.QueryRow(ctx, `select count(*) from ramp.change`).Scan(&n); err != nil || n != 5 {
		t.Fatalf("journal length = %d: %v", n, err)
	}
	expect(200, "POST", "/api/options", slot, "540")
}

func TestConcurrentMigrations(t *testing.T) {
	db := isolated(t)
	ctx := context.Background()
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			if err := migrate(ctx, db, day); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	var n int
	if err := db.QueryRow(ctx, `select count(*) from ramp.slot`).Scan(&n); err != nil || n != 21 {
		t.Fatalf("seed count %d: %v", n, err)
	}
	if _, err := db.Exec(ctx, `update public.ramp_migrations set digest='changed'`); err != nil {
		t.Fatal(err)
	}
	if err := migrate(ctx, db, day); err == nil {
		t.Fatal("accepted edited migration")
	}
}

func TestConcurrentBooking(t *testing.T) {
	db := isolated(t)
	ctx := context.Background()
	if err := migrate(ctx, db, ""); err != nil {
		t.Fatal(err)
	}
	h := (&service{db: db}).routes()
	const attempts = 32
	start := make(chan struct{})
	results := make(chan int, attempts)
	for i := range attempts {
		go func() {
			<-start
			body := strings.Replace(slot, "123", strconvPlate(i), 1)
			results <- request(h, "POST", "/api/slots", body).Code
		}()
	}
	close(start)
	counts := map[int]int{}
	for range attempts {
		counts[<-results]++
	}
	t.Logf("concurrent reservations: %v", counts)
	if counts[201] != 1 || counts[409] != attempts-1 {
		t.Fatal(counts)
	}
	var n int
	if err := db.QueryRow(ctx, `select count(*) from ramp.change`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("journal length %d: %v", n, err)
	}
}

func strconvPlate(i int) string { return fmt.Sprintf("%03d", i) }

func TestConcurrentEdits(t *testing.T) {
	db := isolated(t)
	ctx := context.Background()
	if err := migrate(ctx, db, ""); err != nil {
		t.Fatal(err)
	}
	h := (&service{db: db}).routes()
	if w := request(h, "POST", "/api/slots", slot); w.Code != 201 {
		t.Fatal(w.Code, w.Body)
	}
	results := make(chan *httptest.ResponseRecorder, 2)
	for _, gate := range []int{2, 3} {
		go func() {
			edit := strings.Replace(slot, `"gate":1`, fmt.Sprintf(`"version":1,"gate":%d`, gate), 1)
			results <- request(h, "PUT", "/api/slots/1", edit)
		}()
	}
	var success, stale int
	for range 2 {
		w := <-results
		switch {
		case w.Code == 200:
			success++
		case w.Code == 409 && strings.Contains(w.Body.String(), "stale"):
			stale++
		default:
			t.Fatalf("unexpected response: %s", w.Body)
		}
	}
	if success != 1 || stale != 1 {
		t.Fatalf("success=%d stale=%d", success, stale)
	}
}

func TestLiveRefresh(t *testing.T) {
	db := isolated(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := migrate(ctx, db, ""); err != nil {
		t.Fatal(err)
	}
	s := &service{db: db}
	h := s.routes()
	ready, release := s.events.subscribe()
	defer release()
	<-ready
	go listen(ctx, db.Config().ConnConfig, &s.events)
	select {
	case <-ready:
	case <-ctx.Done():
		t.Fatal("LISTEN did not start")
	}
	srv := httptest.NewServer(h)
	defer srv.Close()
	r, _ := http.NewRequestWithContext(ctx, "GET", srv.URL+"/api/changes", nil)
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	rd := bufio.NewReader(resp.Body)
	frame := func() {
		t.Helper()
		line, err := rd.ReadString('\n')
		if err != nil || line != "data: refresh\n" {
			t.Fatalf("missing SSE refresh: %q %v", line, err)
		}
		_, _ = rd.ReadString('\n')
	}
	frame()
	if w := request(h, "POST", "/api/slots", slot); w.Code != 201 {
		t.Fatal(w.Code, w.Body)
	}
	frame()
}

package main

import (
	"io"
	"net/http"
	"sync"
	"time"
)

// Each event means "read a fresh board". Duplicate pulses may safely coalesce;
// a slow browser must never block the PostgreSQL listener or other clients.
type hub struct {
	mu      sync.Mutex
	clients map[chan struct{}]struct{}
}

func (h *hub) subscribe() (chan struct{}, func()) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.clients == nil {
		h.clients = make(map[chan struct{}]struct{})
	}
	c := make(chan struct{}, 1)
	h.clients[c] = struct{}{}
	c <- struct{}{}
	return c, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		delete(h.clients, c)
	}
}

func (h *hub) broadcast() {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.clients {
		select {
		case c <- struct{}{}:
		default:
		}
	}
}

func (h *hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("X-Accel-Buffering", "no")
	c, unsubscribe := h.subscribe()
	defer unsubscribe()
	heartbeat := time.NewTicker(20 * time.Second)
	defer heartbeat.Stop()
	controller := http.NewResponseController(w)
	for {
		var frame string
		select {
		case <-r.Context().Done():
			return
		case <-c:
			frame = "data: refresh\n\n"
		case <-heartbeat.C:
			frame = ": ping\n\n"
		}
		if err := controller.SetWriteDeadline(time.Now().Add(30 * time.Second)); err != nil {
			return
		}
		if _, err := io.WriteString(w, frame); err != nil || controller.Flush() != nil {
			return
		}
	}
}

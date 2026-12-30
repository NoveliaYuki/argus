package work

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"

	"agentmonitor/internal/server"
)

// Router is what the feed registers its endpoints on (the program's server).
type Router interface {
	Handle(pattern string, h http.Handler)
	HandleAction(pattern string, h http.Handler)
}

// Register adds the feed's endpoints:
//
//	GET  /api/work          the snapshot with fresh_s, error, source (View)
//	POST /api/work/answer   the owner's answer {task, question?, option?, words?} (an option, words, or both); needs the
//	                        session token and our Origin like every action
func (s *Service) Register(r Router) {
	r.Handle("GET /api/work", http.HandlerFunc(s.handleWork))
	r.HandleAction("POST /api/work/answer", http.HandlerFunc(s.handleAnswer))
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	w.Write(b)
}

func (s *Service) handleWork(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.View(r.Context()))
}

func (s *Service) handleAnswer(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(r.Body)
	if err != nil {
		writeJSON(w, http.StatusRequestEntityTooLarge, Result{ExitCode: -1, Message: "The request is too large."})
		return
	}
	var a Answer
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&a); err != nil || dec.More() {
		writeJSON(w, http.StatusBadRequest, Result{ExitCode: -1, Message: "The request is not an answer (task, and an option or words)."})
		return
	}
	res, code := s.answer(r.Context(), a, server.IsRemote(r))
	writeJSON(w, code, res)
}
